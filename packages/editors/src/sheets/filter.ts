// Sorting, filtering and duplicate removal (pure).
import type { Op } from '../model/ops'
import type { Cell, Filter, SheetFile, SheetTab } from '../model/v2'
import { axisIndex, cellKey, findTab, resolveRange, type Rect } from './addresses'
import type { SheetEngine } from './calc/graph'
import { shiftFormula } from './calc/references'
import {
  compareValues,
  isError,
  isFormula,
  parseLiteral,
  roundSig,
  sortCompare,
  valuesEqual,
  type Scalar,
} from './calc/values'
import { displayText, styleById } from './format'
import { cellPath } from './operations'

function tabOf(file: SheetFile, tabId: string): SheetTab {
  const t = findTab(file, tabId)
  if (!t) throw new Error('Unknown tab ' + tabId)
  return t
}

const display = (file: SheetFile, engine: SheetEngine, tab: SheetTab, r: number, c: number) => {
  const row = tab.rows[r],
    col = tab.cols[c]
  return row === undefined || col === undefined ? '' : displayText(file, engine, tab.id, row, col)
}

/** Parse a criterion operand typed by a person (number, date, boolean or text). */
function operand(s: string): Scalar {
  return parseLiteral(s).value
}

/** True when a cell passes one filter condition. */
export function matchesCondition(
  cond: NonNullable<Filter['criteria'][string]['condition']>,
  value: Scalar,
  shown: string,
): boolean {
  const blank = value === null || value === ''
  const a = cond.values[0] ?? '',
    b = cond.values[1] ?? ''
  const lower = shown.toLowerCase()
  switch (cond.op) {
    case 'empty':
      return blank
    case 'notEmpty':
      return !blank
    case 'eq':
      return valuesEqual(value, operand(a)) || lower === a.toLowerCase()
    case 'ne':
      return !(valuesEqual(value, operand(a)) || lower === a.toLowerCase())
    case 'contains':
      return lower.includes(a.toLowerCase())
    case 'notContains':
      return !lower.includes(a.toLowerCase())
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (blank) return false
      const x = operand(a)
      if (typeof x === 'number' && typeof value !== 'number') return false
      const c = compareValues(value, x)
      return cond.op === 'gt' ? c > 0 : cond.op === 'gte' ? c >= 0 : cond.op === 'lt' ? c < 0 : c <= 0
    }
    case 'between': {
      if (blank) return false
      const lo = operand(a),
        hi = operand(b)
      return compareValues(value, lo) >= 0 && compareValues(value, hi) <= 0
    }
  }
  return true
}

/** Display row indices hidden by a filter (the header row, first row of the range, is never hidden). */
export function filteredRows(
  file: SheetFile,
  engine: SheetEngine,
  tabId: string,
  filter: Filter | undefined,
): Set<number> {
  const hidden = new Set<number>()
  if (!filter) return hidden
  const tab = findTab(file, tabId)
  if (!tab) return hidden
  const x = resolveRange(tab, filter.range)
  if (!x) return hidden
  const { col } = axisIndex(tab)
  const criteria = Object.entries(filter.criteria)
    .map(([colId, crit]) => ({
      c: col.get(colId),
      crit,
      values: crit.hidden ? new Set(crit.hidden) : null,
    }))
    .filter(
      (k): k is { c: number; crit: (typeof filter.criteria)[string]; values: Set<string> | null } =>
        k.c !== undefined,
    )
    .filter((k) => k.values?.size || k.crit.condition)
  if (!criteria.length) return hidden
  for (let r = x.r0 + 1; r <= x.r1; r++) {
    for (const { c, crit, values } of criteria) {
      const shown = display(file, engine, tab, r, c)
      if (values && values.has(shown)) {
        hidden.add(r)
        break
      }
      if (crit.condition && !matchesCondition(crit.condition, engine.valueAt(tabId, r, c), shown)) {
        hidden.add(r)
        break
      }
    }
  }
  return hidden
}

/** Distinct display values in a filter column (data rows), with counts, sorted, '' for blanks. */
export function columnValues(
  file: SheetFile,
  engine: SheetEngine,
  tabId: string,
  x: Rect,
  c: number,
): { value: string; count: number }[] {
  const tab = tabOf(file, tabId)
  const counts = new Map<string, { count: number; value: Scalar }>()
  for (let r = x.r0 + 1; r <= Math.min(x.r1, tab.rows.length - 1); r++) {
    const shown = display(file, engine, tab, r, c)
    const e = counts.get(shown)
    if (e) e.count++
    else counts.set(shown, { count: 1, value: shown === '' ? null : engine.valueAt(tabId, r, c) })
  }
  return [...counts.entries()]
    .sort((a, b) => sortCompare(a[1].value, b[1].value) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([value, e]) => ({ value, count: e.count }))
}

const filled = (engine: SheetEngine, tabId: string, r: number, c: number) => {
  const v = engine.valueAt(tabId, r, c)
  return v !== null && v !== ''
}

/** Contiguous non-empty region around (r, c) (for "expand selection" before sorting/filtering). */
export function dataRegion(
  file: SheetFile,
  engine: SheetEngine,
  tabId: string,
  r: number,
  c: number,
): Rect {
  const tab = tabOf(file, tabId)
  const rows = tab.rows.length,
    cols = tab.cols.length
  const x = { r0: r, c0: c, r1: r, c1: c }
  const any = (r0: number, c0: number, r1: number, c1: number) => {
    for (let i = Math.max(0, r0); i <= Math.min(rows - 1, r1); i++)
      for (let j = Math.max(0, c0); j <= Math.min(cols - 1, c1); j++)
        if (filled(engine, tabId, i, j)) return true
    return false
  }
  for (let guard = 0; guard < rows + cols; guard++) {
    let grew = false
    if (x.r0 > 0 && any(x.r0 - 1, x.c0 - 1, x.r0 - 1, x.c1 + 1)) (x.r0--, (grew = true))
    if (x.r1 < rows - 1 && any(x.r1 + 1, x.c0 - 1, x.r1 + 1, x.c1 + 1)) (x.r1++, (grew = true))
    if (x.c0 > 0 && any(x.r0, x.c0 - 1, x.r1, x.c0 - 1)) (x.c0--, (grew = true))
    if (x.c1 < cols - 1 && any(x.r0, x.c1 + 1, x.r1, x.c1 + 1)) (x.c1++, (grew = true))
    if (!grew) break
  }
  return x
}

/** Heuristic: first row is text over a column containing numbers/dates, or all distinct text labels. */
export function looksLikeHeader(file: SheetFile, engine: SheetEngine, tabId: string, x: Rect): boolean {
  if (x.r1 <= x.r0) return false
  const tab = tabOf(file, tabId)
  const first: Scalar[] = []
  for (let c = x.c0; c <= x.c1; c++) first.push(engine.valueAt(tabId, x.r0, c))
  const nonBlank = first.filter((v) => v !== null && v !== '')
  if (!nonBlank.length || !nonBlank.every((v) => typeof v === 'string')) return false
  const key = (c: number) => {
    const row = tab.rows[x.r0],
      col = tab.cols[c]
    return row && col ? tab.cells[cellKey(row, col)] : undefined
  }
  const bold = [...Array(x.c1 - x.c0 + 1).keys()].some((i) => styleById(file, key(x.c0 + i)?.s)?.bold)
  if (bold) return true
  const limit = Math.min(x.r1, x.r0 + 50)
  for (let c = x.c0; c <= x.c1; c++) {
    if (typeof first[c - x.c0] !== 'string') continue
    for (let r = x.r0 + 1; r <= limit; r++) {
      const v = engine.valueAt(tabId, r, c)
      if (typeof v === 'number' || typeof v === 'boolean') return true
    }
  }
  return false
}

/** Rows hidden on the tab by row props or its shared filter. */
function hiddenRows(file: SheetFile, engine: SheetEngine, tab: SheetTab): Set<number> {
  const out = filteredRows(file, engine, tab.id, tab.filter)
  tab.rows.forEach((id, i) => {
    if (tab.rowProps[id]?.hidden) out.add(i)
  })
  return out
}

/** Ops writing `records` (cells per source row) into the visible target rows, shifting formulas. */
function placeRecords(
  tab: SheetTab,
  tabId: string,
  x: Rect,
  targets: number[],
  sources: number[],
  extraClear: number[] = [],
): Op[] {
  const limits = { rows: tab.rows.length, cols: tab.cols.length }
  const next = new Map<string, Cell | undefined>()
  targets.forEach((tr, i) => {
    const sr = sources[i]
    for (let c = x.c0; c <= x.c1; c++) {
      const dst = cellKey(tab.rows[tr], tab.cols[c])
      let cell = tab.cells[cellKey(tab.rows[sr], tab.cols[c])]
      if (cell && isFormula(cell.v) && sr !== tr)
        cell = { ...cell, v: shiftFormula(cell.v!, tr - sr, 0, limits) }
      next.set(dst, cell)
    }
  })
  for (const r of extraClear)
    for (let c = x.c0; c <= x.c1; c++) next.set(cellKey(tab.rows[r], tab.cols[c]), undefined)
  const ops: Op[] = []
  for (const [key, cell] of next) {
    const cur = tab.cells[key]
    if (cur === cell) continue
    if (
      cur &&
      cell &&
      cur.v === cell.v &&
      cur.s === cell.s &&
      cur.note === cell.note &&
      cur.link === cell.link
    )
      continue
    ops.push({ t: 'set', p: cellPath(tabId, key), v: cell })
  }
  return ops
}

/** Stable multi-key sort of whole records in `rect` (header row kept when `header`). Keys use absolute column
 *  indices. Formulas move with their record and keep relative references to their own row. Blanks last.
 *  Rows hidden by row props or the shared filter stay in place; visible records are sorted among visible rows. */
export function sortOps(
  file: SheetFile,
  engine: SheetEngine,
  tabId: string,
  x: Rect,
  keys: { col: number; desc: boolean }[],
  header: boolean,
): Op[] {
  const tab = tabOf(file, tabId)
  const r1 = Math.min(x.r1, tab.rows.length - 1)
  const hidden = hiddenRows(file, engine, tab)
  const rows: number[] = []
  for (let r = x.r0 + (header ? 1 : 0); r <= r1; r++) if (!hidden.has(r)) rows.push(r)
  if (rows.length < 2 || !keys.length) return []
  const records = rows.map((r, i) => ({ r, i, keys: keys.map((k) => engine.valueAt(tabId, r, k.col)) }))
  records.sort((a, b) => {
    for (let k = 0; k < keys.length; k++) {
      const c = sortCompare(a.keys[k], b.keys[k], keys[k].desc)
      if (c) return c
    }
    return a.i - b.i
  })
  return placeRecords(
    tab,
    tabId,
    { ...x, r1 },
    rows,
    records.map((rec) => rec.r),
  )
}

function dupKey(v: Scalar) {
  if (v === null) return 'b:'
  if (typeof v === 'number') return 'n:' + roundSig(v)
  if (typeof v === 'string') return v === '' ? 'b:' : 's:' + v.toLowerCase()
  if (typeof v === 'boolean') return 'l:' + v
  return 'e:' + (isError(v) ? v.code : '')
}

/** Remove rows in `rect` whose values in `cols` duplicate an earlier row (shifting remaining records up). */
export function removeDuplicatesOps(
  file: SheetFile,
  engine: SheetEngine,
  tabId: string,
  x: Rect,
  cols: number[],
  header: boolean,
): { ops: Op[]; removed: number } {
  const tab = tabOf(file, tabId)
  const r1 = Math.min(x.r1, tab.rows.length - 1)
  const keyCols = cols.length ? cols : Array.from({ length: x.c1 - x.c0 + 1 }, (_, i) => x.c0 + i)
  const seen = new Set<string>()
  const keep: number[] = [],
    rows: number[] = []
  for (let r = x.r0 + (header ? 1 : 0); r <= r1; r++) {
    rows.push(r)
    const k = keyCols.map((c) => dupKey(engine.valueAt(tabId, r, c))).join('\u0000')
    if (seen.has(k)) continue
    seen.add(k)
    keep.push(r)
  }
  const removed = rows.length - keep.length
  if (!removed) return { ops: [], removed: 0 }
  const targets = rows.slice(0, keep.length)
  const clear = rows.slice(keep.length)
  return { ops: placeRecords(tab, tabId, { ...x, r1 }, targets, keep, clear), removed }
}
