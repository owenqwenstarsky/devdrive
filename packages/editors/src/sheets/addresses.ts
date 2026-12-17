// A1 addressing, display-position rectangles and stable-ID ↔ position resolution for sheet tabs.
// Display positions are zero-based (row 0 = "1", column 0 = "A"). Rectangles are inclusive and
// normalized (r0 <= r1, c0 <= c1). Persisted ranges use stable axis IDs (RangeRef) instead.
import { columnIndex, columnName } from '../model/migrate'
import type { RangeRef, SheetFile, SheetTab } from '../model/v2'

export { columnIndex, columnName }

export type Pos = { r: number; c: number }
export type Rect = { r0: number; c0: number; r1: number; c1: number }

export const MAX_ROWS = 200_000
export const MAX_COLS = 18_278

export const cellKey = (rowId: string, colId: string) => rowId + ':' + colId
export function splitKey(key: string): [string, string] {
  const i = key.indexOf(':')
  return [key.slice(0, i), key.slice(i + 1)]
}

export const rect = (r0: number, c0: number, r1 = r0, c1 = c0): Rect => ({
  r0: Math.min(r0, r1),
  c0: Math.min(c0, c1),
  r1: Math.max(r0, r1),
  c1: Math.max(c0, c1),
})
export const rectOf = (a: Pos, b: Pos = a) => rect(a.r, a.c, b.r, b.c)
export const rectContains = (x: Rect, r: number, c: number) =>
  r >= x.r0 && r <= x.r1 && c >= x.c0 && c <= x.c1
export const rectIntersects = (a: Rect, b: Rect) =>
  a.r0 <= b.r1 && b.r0 <= a.r1 && a.c0 <= b.c1 && b.c0 <= a.c1
export const rectArea = (x: Rect) => (x.r1 - x.r0 + 1) * (x.c1 - x.c0 + 1)
export const rectEquals = (a: Rect, b: Rect) =>
  a.r0 === b.r0 && a.c0 === b.c0 && a.r1 === b.r1 && a.c1 === b.c1
export function rectIntersection(a: Rect, b: Rect): Rect | null {
  if (!rectIntersects(a, b)) return null
  return {
    r0: Math.max(a.r0, b.r0),
    c0: Math.max(a.c0, b.c0),
    r1: Math.min(a.r1, b.r1),
    c1: Math.min(a.c1, b.c1),
  }
}
export const rectUnion = (a: Rect, b: Rect): Rect => ({
  r0: Math.min(a.r0, b.r0),
  c0: Math.min(a.c0, b.c0),
  r1: Math.max(a.r1, b.r1),
  c1: Math.max(a.c1, b.c1),
})

/** "B4" (zero-based input). Optional `$` markers for absolute parts. */
export function formatCell(r: number, c: number, absR = false, absC = false) {
  return (absC ? '$' : '') + columnName(c) + (absR ? '$' : '') + (r + 1)
}

/** "B4" or "B4:C9" (single cell collapses). */
export function formatRect(x: Rect) {
  const a = formatCell(x.r0, x.c0)
  return x.r0 === x.r1 && x.c0 === x.c1 ? a : a + ':' + formatCell(x.r1, x.c1)
}

const CELL = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d{0,6})$/
export type ParsedCell = { r: number; c: number; absR: boolean; absC: boolean }
/** Parse "B4", "$B$4", "b$4". Returns null for anything else or out-of-bounds positions. */
export function parseCell(text: string): ParsedCell | null {
  const m = CELL.exec(text.trim())
  if (!m) return null
  const c = columnIndex(m[2]),
    r = Number(m[4]) - 1
  if (c >= MAX_COLS || r >= MAX_ROWS) return null
  return { r, c, absR: m[3] === '$', absC: m[1] === '$' }
}

const SHEET_PLAIN = /^[A-Za-z_][A-Za-z0-9_.]*$/
/** Sheet name as written in a formula: quoted when it contains spaces, punctuation or looks like a reference. */
export function quoteSheet(name: string) {
  if (
    SHEET_PLAIN.test(name) &&
    !CELL.test(name) &&
    !/^(TRUE|FALSE)$/i.test(name) &&
    !/^[A-Za-z]{1,3}\d/.test(name)
  )
    return name
  return "'" + name.replace(/'/g, "''") + "'"
}

export type ParsedRange = {
  sheet?: string
  rect: Rect
  /** 'rows' for "3:5" (whole rows), 'cols' for "A:C" (whole columns). */
  whole?: 'rows' | 'cols'
}

/**
 * Parse a reference typed in the name box or a dialog: "A1", "a1:b5", "A:C", "3:5",
 * "Sheet1!A1", "'My tab'!B2:C3". Whole rows/columns expand to the given bounds.
 */
export function parseRange(text: string, bounds: { rows: number; cols: number }): ParsedRange | null {
  let s = text.trim()
  let sheet: string | undefined
  const bang = s.lastIndexOf('!')
  if (bang > 0) {
    let name = s.slice(0, bang)
    if (name.startsWith("'") && name.endsWith("'") && name.length >= 2)
      name = name.slice(1, -1).replace(/''/g, "'")
    sheet = name
    s = s.slice(bang + 1)
  }
  const parts = s.replace(/\$/g, '').split(':')
  if (parts.length > 2 || !parts[0]) return null
  const [a, b = a] = parts
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const r0 = Number(a) - 1,
      r1 = Number(b) - 1
    if (r0 < 0 || r1 < 0 || r0 >= bounds.rows || r1 >= bounds.rows) return null
    return { sheet, rect: rect(r0, 0, r1, bounds.cols - 1), whole: 'rows' }
  }
  if (/^[A-Za-z]{1,3}$/.test(a) && /^[A-Za-z]{1,3}$/.test(b)) {
    const c0 = columnIndex(a),
      c1 = columnIndex(b)
    if (c0 >= bounds.cols || c1 >= bounds.cols) return null
    return { sheet, rect: rect(0, c0, bounds.rows - 1, c1), whole: 'cols' }
  }
  const p = parseCell(a),
    q = parseCell(b)
  if (!p || !q) return null
  if (Math.max(p.r, q.r) >= bounds.rows || Math.max(p.c, q.c) >= bounds.cols) return null
  return { sheet, rect: rect(p.r, p.c, q.r, q.c) }
}

/* ───────────── Stable IDs ↔ positions ───────────── */

export type AxisIndex = { row: Map<string, number>; col: Map<string, number> }
const rowCache = new WeakMap<readonly string[], Map<string, number>>()
function indexOf(list: readonly string[]) {
  let m = rowCache.get(list)
  if (!m) {
    m = new Map()
    for (let i = 0; i < list.length; i++) m.set(list[i], i)
    rowCache.set(list, m)
  }
  return m
}
/** Position lookup for a tab's row and column IDs (cached per array identity). */
export function axisIndex(tab: Pick<SheetTab, 'rows' | 'cols'>): AxisIndex {
  return { row: indexOf(tab.rows), col: indexOf(tab.cols) }
}

/** Display rectangle for a persisted range, or null when an anchor axis no longer exists. */
export function resolveRange(tab: Pick<SheetTab, 'rows' | 'cols'>, ref: RangeRef): Rect | null {
  const { row, col } = axisIndex(tab)
  const r0 = row.get(ref.r0),
    r1 = row.get(ref.r1),
    c0 = col.get(ref.c0),
    c1 = col.get(ref.c1)
  if (r0 === undefined || r1 === undefined || c0 === undefined || c1 === undefined) return null
  return rect(r0, c0, r1, c1)
}

/** Persisted range for a display rectangle (clamped to the tab). */
export function toRangeRef(tab: Pick<SheetTab, 'rows' | 'cols'>, x: Rect): RangeRef {
  const cr = (i: number) => tab.rows[Math.max(0, Math.min(tab.rows.length - 1, i))]
  const cc = (i: number) => tab.cols[Math.max(0, Math.min(tab.cols.length - 1, i))]
  return { r0: cr(x.r0), c0: cc(x.c0), r1: cr(x.r1), c1: cc(x.c1) }
}

/** Cell key at a display position, or undefined outside the tab. */
export function keyAt(tab: Pick<SheetTab, 'rows' | 'cols'>, r: number, c: number) {
  const row = tab.rows[r],
    col = tab.cols[c]
  return row === undefined || col === undefined ? undefined : cellKey(row, col)
}

/** Display position of a cell key, or undefined when its row or column was removed. */
export function posOfKey(tab: Pick<SheetTab, 'rows' | 'cols'>, key: string): Pos | undefined {
  const [rowId, colId] = splitKey(key)
  const { row, col } = axisIndex(tab)
  const r = row.get(rowId),
    c = col.get(colId)
  return r === undefined || c === undefined ? undefined : { r, c }
}

export const findTab = (file: SheetFile, id: string) => file.tabs.find((t) => t.id === id)
/** Tab by name, case-insensitive like spreadsheet formulas. */
export function tabByName(file: SheetFile, name: string) {
  const lower = name.toLowerCase()
  return file.tabs.find((t) => t.name.toLowerCase() === lower)
}

/** "Budget!B4" or "'My tab'!A1:C3". */
export function rangeLabel(tabName: string | undefined, x: Rect) {
  return (tabName === undefined ? '' : quoteSheet(tabName) + '!') + formatRect(x)
}

/** Bounding box of populated cells on a tab, or null when empty. */
export function usedRect(tab: SheetTab): Rect | null {
  const { row, col } = axisIndex(tab)
  let r0 = Infinity,
    c0 = Infinity,
    r1 = -1,
    c1 = -1
  for (const key in tab.cells) {
    const cell = tab.cells[key]
    if (!cell || cell.v === undefined || cell.v === '') continue
    const [rowId, colId] = splitKey(key)
    const r = row.get(rowId),
      c = col.get(colId)
    if (r === undefined || c === undefined) continue
    if (r < r0) r0 = r
    if (r > r1) r1 = r
    if (c < c0) c0 = c
    if (c > c1) c1 = c
  }
  return r1 < 0 ? null : { r0, c0, r1, c1 }
}
