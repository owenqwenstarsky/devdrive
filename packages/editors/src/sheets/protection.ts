// Server-authoritative protected range checks (also used by the client to explain blocked edits).
//
// A change violates protection when, for a protected range or tab in `before` that the user may not
// edit (not the owner, not listed in `editors`, and not a warning-only protection), `after` differs
// in: any cell inside (value, style, note or link), the row/column sequence inside (insert, delete,
// move), row/column properties inside, merges touching it, or (for a protected tab) anything else on
// the tab including its name or existence. Removing or changing the protection itself is also a
// violation. Formula text inside a protected range may change only as the automatic consequence of a
// structural edit elsewhere (references rewritten to follow inserted, deleted or moved axes, renamed
// or deleted tabs). Comparisons are by stable IDs, so edits outside a range never count against it.
import type { Cell, ProtectedRange, RangeRef, SheetFile, SheetTab } from '../model/v2'
import {
  axisIndex,
  formatCell,
  rangeLabel,
  rectContains,
  resolveRange,
  splitKey,
  tabByName,
  type Rect,
} from './addresses'
import { removeSheetRefs, renameSheetRefs, rewriteAxes, type AxisChange } from './calc/references'
import { isFormula } from './calc/values'

const sameCell = (a: Cell | undefined, b: Cell | undefined) =>
  a === b ||
  (!!a && !!b && a.v === b.v && a.s === b.s && a.note === b.note && a.link === b.link && sameJson(a, b))
function sameJson(a: unknown, b: unknown) {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}

/** May `user` edit content governed by `p`? */
export function canEditProtected(p: ProtectedRange, user: string, owner: boolean) {
  return owner || p.editors.includes(user)
}

/** The protection covering (r, c) on a tab that `user` may not edit (strict ones first), if any. */
export function protectionAt(
  file: SheetFile,
  tabId: string,
  r: number,
  c: number,
  user: string,
  owner: boolean,
): ProtectedRange | undefined {
  if (owner) return undefined
  const tab = file.tabs.find((t) => t.id === tabId)
  if (!tab) return undefined
  const hits = tab.protected.filter((p) => {
    if (p.editors.includes(user)) return false
    if (!p.range) return true
    const x = resolveRange(tab, p.range)
    return !!x && rectContains(x, r, c)
  })
  return hits.find((p) => !p.warningOnly) ?? hits[0]
}

/** Protections on a tab that block `user` from editing anything in `rects` (whole tab when omitted). */
export function protectionsBlocking(
  file: SheetFile,
  tabId: string,
  rects: Rect[] | null,
  user: string,
  owner: boolean,
): ProtectedRange[] {
  if (owner) return []
  const tab = file.tabs.find((t) => t.id === tabId)
  if (!tab) return []
  return tab.protected.filter((p) => {
    if (p.editors.includes(user)) return false
    if (!p.range || !rects) return true
    const x = resolveRange(tab, p.range)
    return !!x && rects.some((y) => x.r0 <= y.r1 && y.r0 <= x.r1 && x.c0 <= y.c1 && y.c0 <= x.c1)
  })
}

/** Index map old → new for an axis list change (by ID). */
function axisChange(
  tabId: string,
  axis: 'row' | 'col',
  a: readonly string[],
  b: readonly string[],
): AxisChange {
  const next = new Map(b.map((id, i) => [id, i]))
  return { tab: tabId, axis, map: (i) => (i >= 0 && i < a.length ? (next.get(a[i]) ?? null) : null) }
}
const sameList = (a: readonly string[], b: readonly string[]) =>
  a === b || (a.length === b.length && a.every((x, i) => x === b[i]))

/** Expected automatic rewrite of a formula for the structural differences between two files. */
function automaticRewrite(before: SheetFile, after: SheetFile) {
  const changes: AxisChange[] = []
  const renames: [string, string][] = []
  const removed: string[] = []
  for (const bt of before.tabs) {
    const at = after.tabs.find((t) => t.id === bt.id)
    if (!at) {
      removed.push(bt.name)
      continue
    }
    if (!sameList(bt.rows, at.rows)) changes.push(axisChange(bt.id, 'row', bt.rows, at.rows))
    if (!sameList(bt.cols, at.cols)) changes.push(axisChange(bt.id, 'col', bt.cols, at.cols))
    if (bt.name !== at.name) renames.push([bt.name, at.name])
  }
  return (formula: string, selfTab: string) => {
    try {
      let f = formula
      if (changes.length)
        f = rewriteAxes(f, { selfTab, tabIdByName: (n) => tabByName(before, n)?.id }, changes)
      // Rename through unique placeholders so swaps (A↔B) resolve correctly.
      renames.forEach(([from], i) => (f = renameSheetRefs(f, from, '__rename_' + i)))
      renames.forEach(([, to], i) => (f = renameSheetRefs(f, '__rename_' + i, to)))
      for (const name of removed) f = removeSheetRefs(f, name)
      return f
    } catch {
      return undefined
    }
  }
}

/** Keys whose cell objects differ between two tabs' cell maps. */
function changedKeys(a: SheetTab['cells'], b: SheetTab['cells']): string[] {
  if (a === b) return []
  const out: string[] = []
  for (const key in a) if (!sameCell(a[key], b[key])) out.push(key)
  for (const key in b) if (!(key in a) && b[key] !== undefined) out.push(key)
  return out
}

function propsChanged(a: SheetTab['rowProps'], b: SheetTab['rowProps'], ids: Set<string>) {
  if (a === b) return false
  for (const id of ids) if (!sameJson(a[id], b[id])) return true
  return false
}

function spanIds(list: readonly string[], idA: string, idB: string): string[] | null {
  const ia = list.indexOf(idA),
    ib = list.indexOf(idB)
  if (ia < 0 || ib < 0) return null
  return list.slice(Math.min(ia, ib), Math.max(ia, ib) + 1)
}

function mergeTouches(tab: SheetTab, m: RangeRef, x: Rect | null) {
  if (!x) return true
  const mr = resolveRange(tab, m)
  return !mr || (mr.r0 <= x.r1 && x.r0 <= mr.r1 && mr.c0 <= x.c1 && x.c0 <= mr.c1)
}

function listLabels(labels: string[]) {
  const shown = labels.slice(0, 3).join(', ')
  return labels.length > 3 ? `${shown} and ${labels.length - 3} more` : shown
}

/**
 * Human-readable violations when `after` changes content protected against `user` in `before`.
 * Owners may edit everything. Empty array means the change is allowed.
 */
export function protectedViolations(
  before: SheetFile,
  after: SheetFile,
  user: string,
  owner: boolean,
): string[] {
  if (owner || before === after) return []
  const out: string[] = []
  let rewrite: ((f: string, self: string) => string | undefined) | undefined
  const expected = (f: string, self: string) => (rewrite ??= automaticRewrite(before, after))(f, self)
  for (const bt of before.tabs) {
    const strict = bt.protected.filter((p) => !p.warningOnly && !p.editors.includes(user))
    // Protections that the user may not edit, including warning-only ones, cannot be removed or changed.
    const guarded = bt.protected.filter((p) => !p.editors.includes(user))
    if (!guarded.length) continue
    const at = after.tabs.find((t) => t.id === bt.id)
    const describe = (p: ProtectedRange) => {
      const x = p.range ? resolveRange(bt, p.range) : null
      const where = p.range
        ? x
          ? rangeLabel(bt.name, x)
          : `A range on “${bt.name}”`
        : `The tab “${bt.name}”`
      return where + ' is protected' + (p.description ? ` (“${p.description}”)` : '')
    }
    for (const p of guarded) {
      if (!at) continue
      const ap = at.protected.find((q) => q.id === p.id)
      if (!ap) out.push(describe(p) + ': the protection was removed')
      else if (!sameJson(ap, p)) out.push(describe(p) + ': the protection was changed')
    }
    if (!strict.length) continue
    if (!at) {
      for (const p of strict) out.push(describe(p) + ': the tab was deleted')
      continue
    }
    if (bt === at) continue
    const changed = changedKeys(bt.cells, at.cells)
    const { row, col } = axisIndex(bt)
    const label = (key: string) => {
      const [r, c] = splitKey(key)
      const ri = row.get(r),
        ci = col.get(c)
      return ri === undefined || ci === undefined ? 'a cell' : formatCell(ri, ci)
    }
    /** A changed formula that is exactly the automatic rewrite of the old one is allowed. */
    const automatic = (key: string) => {
      const a = bt.cells[key],
        b = at.cells[key]
      if (!a || !b || !isFormula(a.v) || !isFormula(b.v)) return false
      if (a.s !== b.s || a.note !== b.note || a.link !== b.link) return false
      return expected(a.v!, bt.id) === b.v
    }
    for (const p of strict) {
      const msgs: string[] = []
      if (!p.range) {
        if (bt.name !== at.name) msgs.push('the tab was renamed')
        const cells = changed.filter((k) => !automatic(k))
        if (cells.length) msgs.push(listLabels(cells.map(label)) + ' changed')
        if (!sameList(bt.rows, at.rows) || !sameList(bt.cols, at.cols))
          msgs.push('rows or columns were changed')
        const {
          cells: _c1,
          protected: _p1,
          filterViews: fv1,
          name: _n1,
          rows: _r1,
          cols: _co1,
          ...restB
        } = bt
        const {
          cells: _c2,
          protected: _p2,
          filterViews: fv2,
          name: _n2,
          rows: _r2,
          cols: _co2,
          ...restA
        } = at
        if (!sameJson(restB, restA)) msgs.push('tab settings were changed')
        // Personal filter views of the user may change; others' may not.
        const others = (list: typeof fv1) => list.filter((v) => v.owner !== user)
        if (!sameJson(others(fv1), others(fv2))) msgs.push('another person’s filter view was changed')
      } else {
        const x = resolveRange(bt, p.range)
        const rows = spanIds(bt.rows, p.range.r0, p.range.r1)
        const cols = spanIds(bt.cols, p.range.c0, p.range.c1)
        if (!x || !rows || !cols) continue
        const rowsAfter = spanIds(at.rows, p.range.r0, p.range.r1)
        const colsAfter = spanIds(at.cols, p.range.c0, p.range.c1)
        if (!rowsAfter || !sameList(rows, rowsAfter))
          msgs.push('rows inside it were inserted, deleted or moved')
        if (!colsAfter || !sameList(cols, colsAfter))
          msgs.push('columns inside it were inserted, deleted or moved')
        const rowSet = new Set(rows),
          colSet = new Set(cols)
        const cells = changed.filter((k) => {
          const [r, c] = splitKey(k)
          return rowSet.has(r) && colSet.has(c) && !automatic(k)
        })
        if (cells.length) msgs.push(listLabels(cells.map(label)) + ' changed')
        if (propsChanged(bt.rowProps, at.rowProps, rowSet)) msgs.push('row sizes or visibility changed')
        if (propsChanged(bt.colProps, at.colProps, colSet))
          msgs.push('column sizes or visibility changed')
        const bm = new Map(bt.merges.map((m) => [m.id, m]))
        const am = new Map(at.merges.map((m) => [m.id, m]))
        let merges = false
        for (const [id, m] of bm) if (!sameJson(m, am.get(id)) && mergeTouches(bt, m, x)) merges = true
        for (const [id, m] of am)
          if (!bm.has(id) && mergeTouches(at, m, resolveRange(at, p.range))) merges = true
        if (merges) msgs.push('merged cells changed')
      }
      if (msgs.length) out.push(describe(p) + ': ' + msgs.join('; '))
    }
  }
  return [...new Set(out)]
}
