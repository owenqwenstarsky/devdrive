// Every edit is a list of ID-addressed ops (model/ops.ts). Builders here never use list positions in
// ops: rows, columns, tabs and list elements are addressed by stable ID. Structural edits rewrite
// formula references in every tab and repair ID-anchored ranges whose anchors were deleted.
import { blankTab } from '../model/defaults'
import { newId } from '../model/ids'
import type { Op } from '../model/ops'
import type { Cell, CellStyle, RangeRef, SheetFile, SheetTab } from '../model/v2'
import {
  axisIndex,
  cellKey,
  findTab,
  parseCell,
  rect,
  rectIntersects,
  resolveRange,
  splitKey,
  tabByName,
  toRangeRef,
  MAX_COLS,
  MAX_ROWS,
  type Rect,
} from './addresses'
import { isFormula } from './calc/values'
import {
  removeSheetRefs,
  renameSheetRefs,
  rewriteAxes,
  rewriteMoved,
  formulaRefs,
  type AxisChange,
} from './calc/references'
import { quoteSheet } from './addresses'

/** Result of an operation builder: ops to apply, non-blocking warnings, or a blocking error. */
export type Edit = { ops: Op[]; warnings: string[]; error?: string }

export const tabPath = (tabId: string) => ['tabs', tabId]
export const cellPath = (tabId: string, key: string) => ['tabs', tabId, 'cells', key]

const fail = (error: string): Edit => ({ ops: [], warnings: [], error })
const ok = (ops: Op[], warnings: string[] = []): Edit => ({ ops, warnings })

function mustTab(file: SheetFile, tabId: string) {
  const tab = findTab(file, tabId)
  if (!tab) throw new Error('Unknown tab ' + tabId)
  return tab
}
const axisKey = (axis: 'row' | 'col') => (axis === 'row' ? 'rows' : 'cols')
const propsKey = (axis: 'row' | 'col') => (axis === 'row' ? 'rowProps' : 'colProps')

function sameCell(a: Cell | undefined, b: Cell | undefined) {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.v === b.v &&
    a.s === b.s &&
    a.note === b.note &&
    a.link === b.link &&
    Object.keys(a).length === Object.keys(b).length
  )
}
const emptyCell = (c: Cell) => !Object.values(c).some((v) => v !== undefined)

/** Ids not already present, with a prefix. */
function freshAxisIds(count: number, taken: readonly string[], prefix: string) {
  const seen = new Set(taken),
    out: string[] = []
  while (out.length < count) {
    const id = newId(prefix)
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

/* ───────────── Cells ───────────── */

/** Set raw input at display positions, keeping each cell's style, note and link. '' clears the value. */
export function setValuesOps(
  file: SheetFile,
  tabId: string,
  values: { r: number; c: number; raw: string }[],
): Op[] {
  const tab = mustTab(file, tabId)
  const ops: Op[] = []
  const seen = new Map<string, Cell | undefined>()
  for (const { r, c, raw } of values) {
    const row = tab.rows[r],
      col = tab.cols[c]
    if (row === undefined || col === undefined) continue
    const key = cellKey(row, col)
    const cur = seen.has(key) ? seen.get(key) : tab.cells[key]
    const next: Cell = { ...cur }
    if (raw === '') delete next.v
    else next.v = raw
    const value = emptyCell(next) ? undefined : next
    if (sameCell(cur, value)) continue
    seen.set(key, value)
    ops.push({ t: 'set', p: cellPath(tabId, key), v: value })
  }
  return ops
}

/** Replace whole cell objects at keys (undefined deletes). */
export function setCellsOps(
  tabId: string,
  tab: SheetTab,
  cells: { key: string; cell: Cell | undefined }[],
): Op[] {
  const ops: Op[] = []
  for (const { key, cell } of cells) {
    const next = cell && !emptyCell(cell) ? cell : undefined
    if (sameCell(tab.cells[key], next)) continue
    ops.push({ t: 'set', p: cellPath(tabId, key), v: next })
  }
  return ops
}

/** Clear contents ('contents'), styles ('formats') or both ('all') in the rectangles. */
export function clearOps(
  file: SheetFile,
  tabId: string,
  rects: Rect[],
  what: 'contents' | 'formats' | 'all',
): Op[] {
  const tab = mustTab(file, tabId)
  const { row, col } = axisIndex(tab)
  const ops: Op[] = []
  for (const key in tab.cells) {
    const [rowId, colId] = splitKey(key)
    const r = row.get(rowId),
      c = col.get(colId)
    if (r === undefined || c === undefined) continue
    if (!rects.some((x) => r >= x.r0 && r <= x.r1 && c >= x.c0 && c <= x.c1)) continue
    const cell = tab.cells[key]
    let next: Cell | undefined
    if (what === 'all') next = undefined
    else {
      next = { ...cell }
      if (what === 'contents') {
        delete next.v
        delete next.link
      } else delete next.s
      if (emptyCell(next)) next = undefined
    }
    if (!sameCell(cell, next)) ops.push({ t: 'set', p: cellPath(tabId, key), v: next })
  }
  return ops
}

/* ───────────── Formula rewriting across the workbook ───────────── */

export function rewriteContext(file: SheetFile, selfTab: string) {
  return {
    selfTab,
    tabIdByName: (name: string) => tabByName(file, name)?.id,
    tabNameById: (id: string) => findTab(file, id)?.name,
  }
}

/** set ops for every formula cell whose text `fn` changes (cells in `skip` keys are ignored). */
export function rewriteFormulasOps(
  file: SheetFile,
  fn: (formula: string, tabId: string) => string,
  skip?: (tabId: string, key: string) => boolean,
): Op[] {
  const ops: Op[] = []
  for (const tab of file.tabs) {
    for (const key in tab.cells) {
      const cell = tab.cells[key]
      if (!isFormula(cell?.v)) continue
      if (skip?.(tab.id, key)) continue
      const next = fn(cell.v!, tab.id)
      if (next !== cell.v) ops.push({ t: 'set', p: cellPath(tab.id, key), v: { ...cell, v: next } })
    }
  }
  return ops
}

/* ───────────── Anchored ranges ───────────── */

type AxisFix = {
  tabId: string
  axis: 'row' | 'col'
  /** The axis ID list before the edit. */
  list: readonly string[]
  deleted: Set<string>
}

/** Survivor IDs for an anchored span [a, b] on an axis (by old index), or null when all were deleted. */
function survivors(
  fix: AxisFix,
  idA: string,
  idB: string,
  index: Map<string, number>,
): [string, string] | null {
  const a = index.get(idA),
    b = index.get(idB)
  if (a === undefined || b === undefined) return null
  const lo = Math.min(a, b),
    hi = Math.max(a, b)
  if (!fix.deleted.has(fix.list[lo]) && !fix.deleted.has(fix.list[hi]))
    return [fix.list[lo], fix.list[hi]]
  let first = -1,
    last = -1
  for (let i = lo; i <= hi; i++)
    if (!fix.deleted.has(fix.list[i])) {
      if (first < 0) first = i
      last = i
    }
  return first < 0 ? null : [fix.list[first], fix.list[last]]
}

function fixRef(ref: RangeRef, fix: AxisFix, index: Map<string, number>): RangeRef | null | undefined {
  if (fix.axis === 'row') {
    if (!fix.deleted.has(ref.r0) && !fix.deleted.has(ref.r1)) return undefined
    const s = survivors(fix, ref.r0, ref.r1, index)
    return s ? { ...ref, r0: s[0], r1: s[1] } : null
  }
  if (!fix.deleted.has(ref.c0) && !fix.deleted.has(ref.c1)) return undefined
  const s = survivors(fix, ref.c0, ref.c1, index)
  return s ? { ...ref, c0: s[0], c1: s[1] } : null
}

/** Nearest surviving ID to `id` (previous first, then next). */
function nearest(fix: AxisFix, id: string, index: Map<string, number>) {
  const i = index.get(id)
  if (i === undefined) return id
  for (let j = i - 1; j >= 0; j--) if (!fix.deleted.has(fix.list[j])) return fix.list[j]
  for (let j = i + 1; j < fix.list.length; j++) if (!fix.deleted.has(fix.list[j])) return fix.list[j]
  return id
}

/** Ops repairing every ID-anchored structure that referenced deleted rows/columns. */
function fixAnchorsOps(file: SheetFile, fix: AxisFix): Op[] {
  const ops: Op[] = []
  const index = new Map(fix.list.map((id, i) => [id, i]))
  const tab = mustTab(file, fix.tabId)
  const base = ['tabs', fix.tabId]
  const listFix = <T extends { id: string }>(
    key: string,
    items: T[],
    get: (x: T) => RangeRef | undefined,
    put: (x: T, r: RangeRef | undefined) => T | null,
  ) => {
    for (const item of items) {
      const ref = get(item)
      if (!ref) continue
      const next = fixRef(ref, fix, index)
      if (next === undefined) continue
      const out = put(item, next ?? undefined)
      if (next === null || !out) ops.push({ t: 'del', p: [...base, key], id: item.id })
      else ops.push({ t: 'set', p: [...base, key, item.id], v: out })
    }
  }
  listFix(
    'merges',
    tab.merges,
    (m) => m,
    (m, r) => {
      if (!r) return null
      const x = resolveRange(tab, r)
      if (x && x.r0 === x.r1 && x.c0 === x.c1) return null
      // Single-survivor merges would be 1×1 after deletion; check by IDs.
      if (r.r0 === r.r1 && r.c0 === r.c1) return null
      return { ...m, ...r }
    },
  )
  listFix(
    'validations',
    tab.validations,
    (v) => v.range,
    (v, r) => (r ? { ...v, range: r } : null),
  )
  listFix(
    'conditional',
    tab.conditional,
    (v) => v.range,
    (v, r) => (r ? { ...v, range: r } : null),
  )
  listFix(
    'protected',
    tab.protected,
    (v) => v.range,
    (v, r) => (r ? { ...v, range: r } : null),
  )
  for (const chart of tab.charts) {
    const next = fixRef(chart.source.range, fix, index)
    const anchor = fix.axis === 'row' ? chart.position.row : chart.position.col
    const moved = fix.deleted.has(anchor) ? nearest(fix, anchor, index) : anchor
    if (next === undefined && moved === anchor) continue
    if (next === null) {
      ops.push({ t: 'del', p: [...base, 'charts'], id: chart.id })
      continue
    }
    const position =
      fix.axis === 'row' ? { ...chart.position, row: moved } : { ...chart.position, col: moved }
    ops.push({
      t: 'set',
      p: [...base, 'charts', chart.id],
      v: { ...chart, source: { ...chart.source, range: next ?? chart.source.range }, position },
    })
  }
  // Pivots on any tab may read this tab; targets live on their own tab.
  for (const t of file.tabs) {
    for (const pivot of t.pivots) {
      let next = pivot
      let remove = false
      if (pivot.source.tab === fix.tabId) {
        const r = fixRef(pivot.source.range, fix, index)
        if (r === null) remove = true
        else if (r) next = { ...next, source: { ...next.source, range: r } }
        if (fix.axis === 'col' && !remove) {
          const keep = (id: string) => !fix.deleted.has(id)
          next = {
            ...next,
            rows: next.rows.filter(keep),
            cols: next.cols.filter(keep),
            values: next.values.filter((v) => keep(v.col)),
            filters: next.filters.filter((f) => keep(f.col)),
          }
        }
      }
      if (t.id === fix.tabId) {
        const anchor = fix.axis === 'row' ? pivot.target.row : pivot.target.col
        if (fix.deleted.has(anchor)) {
          const moved = nearest(fix, anchor, index)
          next = {
            ...next,
            target: fix.axis === 'row' ? { ...next.target, row: moved } : { ...next.target, col: moved },
          }
        }
      }
      if (remove) ops.push({ t: 'del', p: ['tabs', t.id, 'pivots'], id: pivot.id })
      else if (JSON.stringify(next) !== JSON.stringify(pivot))
        ops.push({ t: 'set', p: ['tabs', t.id, 'pivots', pivot.id], v: next })
    }
  }
  const fixFilter = <F extends SheetTab['filter'] & object>(f: F): F | null | undefined => {
    const r = fixRef(f.range, fix, index)
    if (r === null) return null
    let out: F = r ? { ...f, range: r } : f
    if (fix.axis === 'col') {
      const criteria = Object.fromEntries(
        Object.entries(out.criteria).filter(([k]) => !fix.deleted.has(k)),
      )
      const sort = out.sort?.filter((s) => !fix.deleted.has(s.col))
      if (
        Object.keys(criteria).length !== Object.keys(out.criteria).length ||
        sort?.length !== out.sort?.length
      )
        out = { ...out, criteria, ...(out.sort ? { sort } : {}) }
    }
    return out === f ? undefined : out
  }
  if (tab.filter) {
    const f = fixFilter(tab.filter)
    if (f === null) ops.push({ t: 'set', p: [...base, 'filter'], v: undefined })
    else if (f) ops.push({ t: 'set', p: [...base, 'filter'], v: f })
  }
  for (const view of tab.filterViews) {
    const f = fixFilter(view)
    if (f === null) ops.push({ t: 'del', p: [...base, 'filterViews'], id: view.id })
    else if (f) ops.push({ t: 'set', p: [...base, 'filterViews', view.id], v: f })
  }
  if (tab.print) {
    let print = tab.print
    if (print.range) {
      const r = fixRef(print.range, fix, index)
      if (r === null) {
        print = { ...print }
        delete print.range
      } else if (r) print = { ...print, range: r }
    }
    if (fix.axis === 'row' && print.breaks.some((b) => fix.deleted.has(b)))
      print = { ...print, breaks: print.breaks.filter((b) => !fix.deleted.has(b)) }
    if (print !== tab.print) ops.push({ t: 'set', p: [...base, 'print'], v: print })
  }
  for (const name of file.names) {
    if (name.tab !== fix.tabId) continue
    const r = fixRef(name.range, fix, index)
    if (r === null) ops.push({ t: 'del', p: ['names'], id: name.id })
    else if (r) ops.push({ t: 'set', p: ['names', name.id], v: { ...name, range: r } })
  }
  return ops
}

/* ───────────── Axes ───────────── */

function axisChange(
  tabId: string,
  axis: 'row' | 'col',
  oldList: readonly string[],
  newList: readonly string[],
): AxisChange {
  const next = new Map(newList.map((id, i) => [id, i]))
  return {
    tab: tabId,
    axis,
    map: (i: number) => {
      if (i < 0) return null
      if (i >= oldList.length) return i + (newList.length - oldList.length)
      return next.get(oldList[i]) ?? null
    },
  }
}

/** Rewrite formulas in every tab for a change of one axis list (old → new order). */
function axisRewriteOps(
  file: SheetFile,
  tabId: string,
  axis: 'row' | 'col',
  oldList: readonly string[],
  newList: readonly string[],
  skip?: (tabId: string, key: string) => boolean,
): Op[] {
  const change = axisChange(tabId, axis, oldList, newList)
  return rewriteFormulasOps(
    file,
    (f, self) => rewriteAxes(f, rewriteContext(file, self), [change]),
    skip,
  )
}

/** Insert `count` rows/columns before display index `at`, rewriting formula references in every tab. */
export function insertAxisOps(
  file: SheetFile,
  tabId: string,
  axis: 'row' | 'col',
  at: number,
  count: number,
): Edit {
  const tab = mustTab(file, tabId)
  const list = tab[axisKey(axis)]
  const max = axis === 'row' ? MAX_ROWS : MAX_COLS
  if (count < 1) return fail('Nothing to insert')
  if (list.length + count > max)
    return fail(
      `A tab can have at most ${max.toLocaleString('en-US')} ${axis === 'row' ? 'rows' : 'columns'}.`,
    )
  at = Math.max(0, Math.min(list.length, at))
  const ids = freshAxisIds(count, list, axis === 'row' ? 'r' : 'c')
  const path = ['tabs', tabId, axisKey(axis)]
  const ops: Op[] = []
  let after = at > 0 ? list[at - 1] : null
  const before = list[at] ?? null
  for (const id of ids) {
    ops.push({ t: 'ins', p: path, v: id, after, before })
    after = id
  }
  const newList = [...list.slice(0, at), ...ids, ...list.slice(at)]
  ops.push(...axisRewriteOps(file, tabId, axis, list, newList))
  const frozen = axis === 'row' ? tab.frozen.rows : tab.frozen.cols
  if (at < frozen) {
    const next = Math.min(axis === 'row' ? 1000 : 100, frozen + count)
    ops.push({
      t: 'set',
      p: ['tabs', tabId, 'frozen'],
      v: axis === 'row' ? { ...tab.frozen, rows: next } : { ...tab.frozen, cols: next },
    })
  }
  return ok(ops)
}

/** Delete rows/columns: removes their cells and props, shrinks or removes anchored ranges, rewrites references (#REF!). */
export function deleteAxisOps(
  file: SheetFile,
  tabId: string,
  axis: 'row' | 'col',
  at: number,
  count: number,
): Edit {
  const tab = mustTab(file, tabId)
  const list = tab[axisKey(axis)]
  at = Math.max(0, Math.min(list.length - 1, at))
  count = Math.max(0, Math.min(list.length - at, count))
  if (!count) return fail('Nothing to delete')
  if (count >= list.length) return fail(`A tab needs at least one ${axis === 'row' ? 'row' : 'column'}.`)
  const gone = list.slice(at, at + count)
  const deleted = new Set(gone)
  const ops: Op[] = []
  // Cells in deleted rows/columns.
  for (const key in tab.cells) {
    const [rowId, colId] = splitKey(key)
    if (deleted.has(axis === 'row' ? rowId : colId))
      ops.push({ t: 'set', p: cellPath(tabId, key), v: undefined })
  }
  const props = tab[propsKey(axis)]
  for (const id of gone)
    if (props[id]) ops.push({ t: 'set', p: ['tabs', tabId, propsKey(axis), id], v: undefined })
  ops.push(...fixAnchorsOps(file, { tabId, axis, list, deleted }))
  const newList = [...list.slice(0, at), ...list.slice(at + count)]
  ops.push(
    ...axisRewriteOps(file, tabId, axis, list, newList, (t, key) => {
      if (t !== tabId) return false
      const [rowId, colId] = splitKey(key)
      return deleted.has(axis === 'row' ? rowId : colId)
    }),
  )
  const frozen = axis === 'row' ? tab.frozen.rows : tab.frozen.cols
  if (at < frozen) {
    const next = frozen - Math.max(0, Math.min(frozen, at + count) - at)
    ops.push({
      t: 'set',
      p: ['tabs', tabId, 'frozen'],
      v: axis === 'row' ? { ...tab.frozen, rows: next } : { ...tab.frozen, cols: next },
    })
  }
  const path = ['tabs', tabId, axisKey(axis)]
  for (const id of gone) ops.push({ t: 'del', p: path, id })
  return ok(ops)
}

/**
 * Move `count` rows/columns starting at `from` so they are inserted before original index `to`
 * (0..length). `to` inside the moved block is a no-op. References to moved cells follow them.
 */
export function moveAxisOps(
  file: SheetFile,
  tabId: string,
  axis: 'row' | 'col',
  from: number,
  count: number,
  to: number,
): Edit {
  const tab = mustTab(file, tabId)
  const list = tab[axisKey(axis)]
  if (from < 0 || count < 1 || from + count > list.length) return fail('Nothing to move')
  to = Math.max(0, Math.min(list.length, to))
  if (to >= from && to <= from + count) return ok([])
  const block = list.slice(from, from + count)
  const rest = [...list.slice(0, from), ...list.slice(from + count)]
  const insertAt = to > from ? to - count : to
  const newList = [...rest.slice(0, insertAt), ...block, ...rest.slice(insertAt)]
  const path = ['tabs', tabId, axisKey(axis)]
  const ops: Op[] = []
  let after = insertAt > 0 ? rest[insertAt - 1] : null
  for (const id of block) {
    ops.push({ t: 'mov', p: path, id, after, before: rest[insertAt] ?? null })
    after = id
  }
  ops.push(...axisRewriteOps(file, tabId, axis, list, newList))
  return ok(ops)
}

function propsOps(
  file: SheetFile,
  tabId: string,
  axis: 'row' | 'col',
  indices: number[],
  patch: (p: { size?: number; hidden?: boolean; level?: number }) => {
    size?: number
    hidden?: boolean
    level?: number
  },
): Op[] {
  const tab = mustTab(file, tabId)
  const list = tab[axisKey(axis)]
  const props = tab[propsKey(axis)]
  const ops: Op[] = []
  for (const i of new Set(indices)) {
    const id = list[i]
    if (id === undefined) continue
    const cur = props[id]
    const next: Record<string, unknown> = { ...patch({ ...cur }) }
    for (const k of Object.keys(next))
      if (next[k] === undefined || next[k] === false || (k === 'level' && next[k] === 0)) delete next[k]
    const value = Object.keys(next).length ? next : undefined
    if (JSON.stringify(value) === JSON.stringify(cur)) continue
    ops.push({ t: 'set', p: ['tabs', tabId, propsKey(axis), id], v: value })
  }
  return ops
}

/** Set (or reset with undefined) the size in px of rows/columns at display indices. */
export function resizeAxisOps(
  file: SheetFile,
  tabId: string,
  axis: 'row' | 'col',
  indices: number[],
  size: number | undefined,
): Op[] {
  const s = size === undefined ? undefined : Math.max(0, Math.min(5000, Math.round(size)))
  return propsOps(file, tabId, axis, indices, (p) => ({ ...p, size: s }))
}

export function hideAxisOps(
  file: SheetFile,
  tabId: string,
  axis: 'row' | 'col',
  indices: number[],
  hidden: boolean,
): Op[] {
  return propsOps(file, tabId, axis, indices, (p) => ({ ...p, hidden }))
}

/** Change outline level of rows/columns from..to (inclusive) by +1 (group) or -1 (ungroup). */
export function groupAxisOps(
  file: SheetFile,
  tabId: string,
  axis: 'row' | 'col',
  from: number,
  to: number,
  delta: 1 | -1,
): Op[] {
  const indices: number[] = []
  for (let i = Math.min(from, to); i <= Math.max(from, to); i++) indices.push(i)
  return propsOps(file, tabId, axis, indices, (p) => {
    const level = Math.max(0, Math.min(7, (p.level ?? 0) + delta))
    // Ungrouping to level 0 also shows rows hidden by a collapsed group.
    return { ...p, level, hidden: level === 0 && delta < 0 ? undefined : p.hidden }
  })
}

/** Collapse (hide) or expand (show) the group containing display index `at` at its deepest level. */
export function collapseGroupOps(
  file: SheetFile,
  tabId: string,
  axis: 'row' | 'col',
  at: number,
  collapse: boolean,
): Op[] {
  const tab = mustTab(file, tabId)
  const list = tab[axisKey(axis)]
  const props = tab[propsKey(axis)]
  const level = (i: number) => props[list[i]]?.level ?? 0
  const L = level(at)
  if (!L) return []
  let a = at,
    b = at
  while (a > 0 && level(a - 1) >= L) a--
  while (b < list.length - 1 && level(b + 1) >= L) b++
  const indices: number[] = []
  for (let i = a; i <= b; i++) indices.push(i)
  return propsOps(file, tabId, axis, indices, (p) => ({ ...p, hidden: collapse }))
}

/* ───────────── Merges ───────────── */

/** Merge a rectangle. Warning when values other than the top-left would be discarded (they are cleared). */
export function mergeOps(file: SheetFile, tabId: string, x: Rect): Edit {
  const tab = mustTab(file, tabId)
  if (x.r0 === x.r1 && x.c0 === x.c1) return fail('Select more than one cell to merge.')
  if (x.r1 >= tab.rows.length || x.c1 >= tab.cols.length) return fail('The range is outside the tab.')
  const ops: Op[] = []
  for (const m of tab.merges) {
    const mr = resolveRange(tab, m)
    if (mr && rectIntersects(mr, x)) ops.push({ t: 'del', p: ['tabs', tabId, 'merges'], id: m.id })
  }
  const { row, col } = axisIndex(tab)
  let discarded = 0
  for (const key in tab.cells) {
    const cell = tab.cells[key]
    if (cell.v === undefined || cell.v === '') continue
    const [rowId, colId] = splitKey(key)
    const r = row.get(rowId),
      c = col.get(colId)
    if (r === undefined || c === undefined) continue
    if (r < x.r0 || r > x.r1 || c < x.c0 || c > x.c1 || (r === x.r0 && c === x.c0)) continue
    discarded++
    const next: Cell = { ...cell }
    delete next.v
    ops.push({ t: 'set', p: cellPath(tabId, key), v: emptyCell(next) ? undefined : next })
  }
  const merges = tab.merges
  ops.push({
    t: 'ins',
    p: ['tabs', tabId, 'merges'],
    v: { id: newId('m'), ...toRangeRef(tab, x) },
    after: merges.length ? merges[merges.length - 1].id : null,
  })
  const warnings = discarded
    ? [
        `Merging keeps only the upper-left value. ${discarded} other ${discarded === 1 ? 'value was' : 'values were'} removed.`,
      ]
    : []
  return ok(ops, warnings)
}

export function unmergeOps(file: SheetFile, tabId: string, x: Rect): Op[] {
  const tab = mustTab(file, tabId)
  const ops: Op[] = []
  for (const m of tab.merges) {
    const mr = resolveRange(tab, m)
    if (mr && rectIntersects(mr, x)) ops.push({ t: 'del', p: ['tabs', tabId, 'merges'], id: m.id })
  }
  return ops
}

/* ───────────── Cut / move ───────────── */

/** Qualify unqualified references so a formula keeps pointing at `tabName` after moving to another tab. */
function qualify(formula: string, tabName: string) {
  const refs = formulaRefs(formula).filter((r) => !r.sheet && !r.name)
  let out = formula
  for (let i = refs.length - 1; i >= 0; i--)
    out = out.slice(0, refs[i].start) + quoteSheet(tabName) + '!' + out.slice(refs[i].start)
  return out
}

/** Cut/paste: move cells (values, styles, notes) and make every reference to them follow. */
export function moveRangeOps(
  file: SheetFile,
  fromTab: string,
  x: Rect,
  toTab: string,
  r: number,
  c: number,
): Edit {
  const src = mustTab(file, fromTab)
  const dst = mustTab(file, toTab)
  const h = x.r1 - x.r0 + 1,
    w = x.c1 - x.c0 + 1
  if (r + h > dst.rows.length || c + w > dst.cols.length)
    return fail('The destination does not fit on the tab.')
  if (fromTab === toTab && r === x.r0 && c === x.c0) return ok([])
  const ctx = (self: string) => rewriteContext(file, self)
  const from = { tab: fromTab, rect: x },
    to = { tab: toTab, r, c }
  const inSource = (tabId: string, key: string) => {
    if (tabId !== fromTab) return false
    const [rowId, colId] = splitKey(key)
    const { row, col } = axisIndex(src)
    const rr = row.get(rowId),
      cc = col.get(colId)
    return rr !== undefined && cc !== undefined && rr >= x.r0 && rr <= x.r1 && cc >= x.c0 && cc <= x.c1
  }
  // Final contents: start from rewrites elsewhere, then clear source, then place moved cells.
  const final = new Map<string, { tab: string; key: string; cell: Cell | undefined }>()
  const put = (tab: string, key: string, cell: Cell | undefined) =>
    final.set(tab + '\u0000' + key, { tab, key, cell })
  for (const op of rewriteFormulasOps(file, (f, self) => rewriteMoved(f, ctx(self), from, to), inSource))
    put(op.p[1], op.p[3], (op as { v: Cell }).v)
  const moved: { key: string; cell: Cell | undefined }[] = []
  for (let i = 0; i < h; i++)
    for (let j = 0; j < w; j++) {
      const key = cellKey(src.rows[x.r0 + i], src.cols[x.c0 + j])
      let cell = src.cells[key]
      if (cell && isFormula(cell.v)) {
        let f = cell.v!
        if (fromTab !== toTab) f = qualify(f, src.name)
        f = rewriteMoved(f, ctx(fromTab), from, to)
        cell = { ...cell, v: f }
      }
      moved.push({ key: cellKey(dst.rows[r + i], dst.cols[c + j]), cell })
      put(fromTab, key, undefined)
    }
  for (const m of moved) put(toTab, m.key, m.cell)
  const ops: Op[] = []
  for (const { tab, key, cell } of final.values()) {
    const cur = findTab(file, tab)!.cells[key]
    if (!sameCell(cur, cell)) ops.push({ t: 'set', p: cellPath(tab, key), v: cell })
  }
  // Merges entirely inside the source move with it.
  const target = rect(r, c, r + h - 1, c + w - 1)
  for (const m of src.merges) {
    const mr = resolveRange(src, m)
    if (!mr || mr.r0 < x.r0 || mr.r1 > x.r1 || mr.c0 < x.c0 || mr.c1 > x.c1) continue
    const moved = toRangeRef(dst, {
      r0: mr.r0 - x.r0 + r,
      c0: mr.c0 - x.c0 + c,
      r1: mr.r1 - x.r0 + r,
      c1: mr.c1 - x.c0 + c,
    })
    if (fromTab === toTab)
      ops.push({ t: 'set', p: ['tabs', toTab, 'merges', m.id], v: { ...m, ...moved } })
    else {
      ops.push({ t: 'del', p: ['tabs', fromTab, 'merges'], id: m.id })
      ops.push({
        t: 'ins',
        p: ['tabs', toTab, 'merges'],
        v: { ...m, ...moved },
        after: dst.merges.at(-1)?.id ?? null,
      })
    }
  }
  const warnings: string[] = []
  for (const m of dst.merges) {
    const mr = resolveRange(dst, m)
    if (mr && rectIntersects(mr, target) && !(fromTab === toTab && rectIntersects(mr, x)))
      warnings.push('The destination overlaps merged cells.')
  }
  return ok(ops, warnings.slice(0, 1))
}

/* ───────────── Tabs ───────────── */

function uniqueTabName(file: SheetFile, base: string) {
  const taken = new Set(file.tabs.map((t) => t.name.toLowerCase()))
  const clean = base.trim().slice(0, 90) || 'Sheet'
  if (!taken.has(clean.toLowerCase())) return clean
  for (let n = 2; ; n++) {
    const name = clean + ' ' + n
    if (!taken.has(name.toLowerCase())) return name
  }
}

export function nextTabName(file: SheetFile) {
  const taken = new Set(file.tabs.map((t) => t.name.toLowerCase()))
  for (let n = file.tabs.length + 1; ; n++)
    if (!taken.has(('sheet ' + n).toLowerCase())) return 'Sheet ' + n
}

export function addTabOps(
  file: SheetFile,
  name?: string,
  afterTabId?: string,
): { ops: Op[]; tabId: string } {
  const tab = blankTab(name ? uniqueTabName(file, name) : nextTabName(file))
  while (file.tabs.some((t) => t.id === tab.id)) tab.id = newId('s')
  const after = afterTabId ?? file.tabs[file.tabs.length - 1]?.id ?? null
  return { ops: [{ t: 'ins', p: ['tabs'], v: tab, after }], tabId: tab.id }
}

/** Copy a tab with fresh tab/row/column/object IDs; formulas referring to itself keep working. */
export function duplicateTabOps(file: SheetFile, tabId: string): { ops: Op[]; tabId: string } {
  const src = mustTab(file, tabId)
  const id = freshAxisIds(
    1,
    file.tabs.map((t) => t.id),
    's',
  )[0]
  const rows = freshAxisIds(src.rows.length, [], 'r')
  const cols = freshAxisIds(src.cols.length, [], 'c')
  const rmap = new Map(src.rows.map((r, i) => [r, rows[i]]))
  const cmap = new Map(src.cols.map((c, i) => [c, cols[i]]))
  const R = (x: string) => rmap.get(x) ?? x
  const C = (x: string) => cmap.get(x) ?? x
  const ref = (x: RangeRef): RangeRef => ({ r0: R(x.r0), c0: C(x.c0), r1: R(x.r1), c1: C(x.c1) })
  const cells: SheetTab['cells'] = {}
  for (const key in src.cells) {
    const [r, c] = splitKey(key)
    cells[cellKey(R(r), C(c))] = { ...src.cells[key] }
  }
  const remapProps = (p: SheetTab['rowProps'], f: (x: string) => string) =>
    Object.fromEntries(Object.entries(p).map(([k, v]) => [f(k), { ...v }]))
  const remapFilter = <F extends NonNullable<SheetTab['filter']>>(f: F): F => ({
    ...f,
    range: ref(f.range),
    criteria: Object.fromEntries(Object.entries(f.criteria).map(([k, v]) => [C(k), v])),
    ...(f.sort ? { sort: f.sort.map((s) => ({ ...s, col: C(s.col) })) } : {}),
  })
  const tab: SheetTab = {
    ...structuredClone(src),
    id,
    name: uniqueTabName(file, 'Copy of ' + src.name),
    hidden: undefined,
    rows,
    cols,
    rowProps: remapProps(src.rowProps, R),
    colProps: remapProps(src.colProps, C),
    cells,
    merges: src.merges.map((m) => ({ ...m, id: newId('m'), ...ref(m) })),
    filter: src.filter ? remapFilter(src.filter) : undefined,
    filterViews: src.filterViews.map((v) => ({ ...remapFilter(v), id: newId('fv') })),
    validations: src.validations.map((v) => ({
      ...structuredClone(v),
      id: newId('dv'),
      range: ref(v.range),
    })),
    conditional: src.conditional.map((v) => ({
      ...structuredClone(v),
      id: newId('cf'),
      range: ref(v.range),
    })),
    protected: src.protected.map((v) => ({
      ...structuredClone(v),
      id: newId('p'),
      ...(v.range ? { range: ref(v.range) } : {}),
    })),
    charts: src.charts.map((v) => ({
      ...structuredClone(v),
      id: newId('ch'),
      source: { ...v.source, range: ref(v.source.range) },
      position: { ...v.position, row: R(v.position.row), col: C(v.position.col) },
    })),
    pivots: src.pivots.map((v) => {
      const self = v.source.tab === tabId
      const f = self ? C : (x: string) => x
      return {
        ...structuredClone(v),
        id: newId('pv'),
        source: self ? { tab: id, range: ref(v.source.range) } : { ...v.source },
        target: { row: R(v.target.row), col: C(v.target.col) },
        rows: v.rows.map(f),
        cols: v.cols.map(f),
        values: v.values.map((x) => ({ ...x, col: f(x.col) })),
        filters: v.filters.map((x) => ({ ...x, col: f(x.col) })),
      }
    }),
    print: src.print
      ? {
          ...src.print,
          ...(src.print.range ? { range: ref(src.print.range) } : {}),
          breaks: src.print.breaks.map(R),
        }
      : undefined,
  }
  for (const k of ['hidden', 'filter', 'print'] as const) if (tab[k] === undefined) delete tab[k]
  return { ops: [{ t: 'ins', p: ['tabs'], v: tab, after: tabId }], tabId: id }
}

/** Rename (unique, case-insensitive, 1–100 chars, no []*?/\\:) and rewrite sheet prefixes in all formulas. */
export function renameTabOps(file: SheetFile, tabId: string, name: string): Edit {
  const tab = mustTab(file, tabId)
  const next = name.trim()
  if (!next) return fail('Enter a tab name.')
  if (next.length > 100) return fail('Tab names can have at most 100 characters.')
  if (/[[\]*?/\\:]/.test(next)) return fail('Tab names can’t contain [ ] * ? / \\ or :')
  if (next === tab.name) return ok([])
  const clash = file.tabs.find((t) => t.id !== tabId && t.name.toLowerCase() === next.toLowerCase())
  if (clash) return fail(`A tab named “${clash.name}” already exists.`)
  const ops: Op[] = [{ t: 'set', p: ['tabs', tabId, 'name'], v: next }]
  ops.push(...rewriteFormulasOps(file, (f) => renameSheetRefs(f, tab.name, next)))
  return ok(ops)
}

/** Delete a tab (refused for the last visible tab); references to it become #REF!; names on it are removed. */
export function deleteTabOps(file: SheetFile, tabId: string): Edit {
  const tab = mustTab(file, tabId)
  if (!file.tabs.some((t) => t.id !== tabId && !t.hidden))
    return fail('A spreadsheet needs at least one visible tab.')
  const ops: Op[] = []
  ops.push(
    ...rewriteFormulasOps(
      file,
      (f) => removeSheetRefs(f, tab.name),
      (t) => t === tabId,
    ),
  )
  for (const n of file.names) if (n.tab === tabId) ops.push({ t: 'del', p: ['names'], id: n.id })
  for (const t of file.tabs) {
    if (t.id === tabId) continue
    for (const p of t.pivots)
      if (p.source.tab === tabId) ops.push({ t: 'del', p: ['tabs', t.id, 'pivots'], id: p.id })
  }
  ops.push({ t: 'del', p: ['tabs'], id: tabId })
  return ok(ops)
}

export function moveTabOps(file: SheetFile, tabId: string, toIndex: number): Op[] {
  const ids = file.tabs.map((t) => t.id)
  const from = ids.indexOf(tabId)
  if (from < 0) return []
  const rest = ids.filter((x) => x !== tabId)
  const at = Math.max(0, Math.min(rest.length, toIndex))
  if (at === from) return []
  return [
    { t: 'mov', p: ['tabs'], id: tabId, after: at > 0 ? rest[at - 1] : null, before: rest[at] ?? null },
  ]
}

/** Color or hide/unhide a tab. Hiding the last visible tab is refused. */
export function tabPropsOps(
  file: SheetFile,
  tabId: string,
  patch: { color?: string | null; hidden?: boolean },
): Edit {
  const tab = mustTab(file, tabId)
  const ops: Op[] = []
  if (patch.hidden !== undefined && !!patch.hidden !== !!tab.hidden) {
    if (patch.hidden && !file.tabs.some((t) => t.id !== tabId && !t.hidden))
      return fail('A spreadsheet needs at least one visible tab.')
    ops.push({ t: 'set', p: ['tabs', tabId, 'hidden'], v: patch.hidden || undefined })
  }
  if (patch.color !== undefined && (patch.color ?? undefined) !== tab.color)
    ops.push({ t: 'set', p: ['tabs', tabId, 'color'], v: patch.color ?? undefined })
  return ok(ops)
}

export function freezeOps(file: SheetFile, tabId: string, rows: number, cols: number): Op[] {
  const tab = mustTab(file, tabId)
  const next = {
    rows: Math.max(0, Math.min(1000, tab.rows.length - 1, Math.floor(rows))),
    cols: Math.max(0, Math.min(100, tab.cols.length - 1, Math.floor(cols))),
  }
  if (next.rows === tab.frozen.rows && next.cols === tab.frozen.cols) return []
  return [{ t: 'set', p: ['tabs', tabId, 'frozen'], v: next }]
}

/** Add or replace (by id) an element of a tab list; `item` undefined removes `id`. */
export function tabListOps<
  K extends 'validations' | 'conditional' | 'protected' | 'charts' | 'pivots' | 'filterViews' | 'merges',
>(file: SheetFile, tabId: string, key: K, id: string, item: SheetTab[K][number] | undefined): Op[] {
  const tab = mustTab(file, tabId)
  const list = tab[key] as { id: string }[]
  const exists = list.some((x) => x.id === id)
  const path = ['tabs', tabId, key]
  if (item === undefined) return exists ? [{ t: 'del', p: path, id }] : []
  const value = { ...(item as object), id }
  if (exists) return [{ t: 'set', p: [...path, id], v: value }]
  return [{ t: 'ins', p: path, v: value, after: list.length ? list[list.length - 1].id : null }]
}

/** Set or clear the tab's shared filter or print setup. */
export function tabFieldOps(
  file: SheetFile,
  tabId: string,
  key: 'filter' | 'print' | 'gridlines',
  value: unknown,
): Op[] {
  const tab = mustTab(file, tabId)
  if (JSON.stringify(tab[key]) === JSON.stringify(value)) return []
  return [{ t: 'set', p: ['tabs', tabId, key], v: value }]
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_.]{0,254}$/
/** Add/replace (by id) or remove a named range. Validates the name (unique, not a cell reference). */
export function namedRangeOps(
  file: SheetFile,
  id: string,
  value: { name: string; tab: string; rect: Rect } | undefined,
): Edit {
  const exists = file.names.some((n) => n.id === id)
  if (!value) return ok(exists ? [{ t: 'del', p: ['names'], id }] : [])
  const name = value.name.trim()
  if (!NAME_RE.test(name))
    return fail('Names start with a letter or underscore and use letters, numbers, _ or .')
  if (
    parseCell(name) ||
    /^[A-Za-z]{1,3}\d+$/.test(name) ||
    /^R\d*C\d*$/i.test(name) ||
    /^(TRUE|FALSE)$/i.test(name)
  )
    return fail(`“${name}” looks like a cell reference. Choose another name.`)
  const clash = file.names.find((n) => n.id !== id && n.name.toLowerCase() === name.toLowerCase())
  if (clash) return fail(`The name “${clash.name}” is already used.`)
  const tab = findTab(file, value.tab)
  if (!tab) return fail('Unknown tab.')
  const item = { id, name, tab: value.tab, range: toRangeRef(tab, value.rect) }
  if (exists) return ok([{ t: 'set', p: ['names', id], v: item }])
  return ok([{ t: 'ins', p: ['names'], v: item, after: file.names.at(-1)?.id ?? null }])
}

/** Reorder conditional rules within a tab. */
export function reorderRuleOps(file: SheetFile, tabId: string, id: string, toIndex: number): Op[] {
  const tab = mustTab(file, tabId)
  const ids = tab.conditional.map((r) => r.id)
  const from = ids.indexOf(id)
  if (from < 0) return []
  const rest = ids.filter((x) => x !== id)
  const at = Math.max(0, Math.min(rest.length, toIndex))
  if (at === from) return []
  return [
    {
      t: 'mov',
      p: ['tabs', tabId, 'conditional'],
      id,
      after: at > 0 ? rest[at - 1] : null,
      before: rest[at] ?? null,
    },
  ]
}

/** Append rows/columns at the end of a tab (no reference rewriting needed). Returns ops and the new IDs. */
export function growOps(
  tab: SheetTab,
  axis: 'row' | 'col',
  count: number,
): { ops: Op[]; ids: string[] } {
  if (count <= 0) return { ops: [], ids: [] }
  const list = tab[axisKey(axis)]
  const ids = freshAxisIds(count, list, axis === 'row' ? 'r' : 'c')
  const ops: Op[] = []
  let after = list[list.length - 1] ?? null
  for (const id of ids) {
    ops.push({ t: 'ins', p: ['tabs', tab.id, axisKey(axis)], v: id, after })
    after = id
  }
  return { ops, ids }
}

export type { CellStyle }
