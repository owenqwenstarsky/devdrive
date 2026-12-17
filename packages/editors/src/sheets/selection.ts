// Grid selection model: one active cell, an anchor for Shift-extension and one or more (disjoint) ranges.
// Pure functions so keyboard behavior is testable without a DOM.
import { rect, rectContains, type Pos, type Rect } from './addresses'

export type Selection = {
  /** Where Shift-extension starts (the corner opposite the moving edge). */
  anchor: Pos
  /** The active (focused) cell. Always inside the last range. */
  active: Pos
  /** Selected ranges; the last one is the current range. Mod-click adds ranges. */
  ranges: Rect[]
}

export const single = (r: number, c: number): Selection => ({
  anchor: { r, c },
  active: { r, c },
  ranges: [rect(r, c)],
})

export const current = (s: Selection) => s.ranges[s.ranges.length - 1]

export type Bounds = { rows: number; cols: number }
const clamp = (p: Pos, b: Bounds): Pos => ({
  r: Math.max(0, Math.min(b.rows - 1, p.r)),
  c: Math.max(0, Math.min(b.cols - 1, p.c)),
})

/** Select a single cell (click, arrows). */
export function moveTo(p: Pos, b: Bounds): Selection {
  const q = clamp(p, b)
  return single(q.r, q.c)
}

/** Extend the current range from the anchor to `p` (Shift-click, Shift+arrows, drag). */
export function extendTo(s: Selection, p: Pos, b: Bounds): Selection {
  const q = clamp(p, b)
  const ranges = s.ranges.slice(0, -1)
  ranges.push(rect(s.anchor.r, s.anchor.c, q.r, q.c))
  return { anchor: s.anchor, active: s.anchor, ranges }
}

/** Add a new range (Mod-click). */
export function addRange(s: Selection, p: Pos, b: Bounds): Selection {
  const q = clamp(p, b)
  return { anchor: q, active: q, ranges: [...s.ranges, rect(q.r, q.c)] }
}

/** Whole rows r0..r1 (row header click/drag). */
export function selectRows(r0: number, r1: number, b: Bounds, add = false, s?: Selection): Selection {
  const range = rect(r0, 0, r1, b.cols - 1)
  const active = { r: r0, c: 0 }
  return { anchor: active, active, ranges: add && s ? [...s.ranges, range] : [range] }
}
/** Whole columns c0..c1 (column header click/drag). */
export function selectCols(c0: number, c1: number, b: Bounds, add = false, s?: Selection): Selection {
  const range = rect(0, c0, b.rows - 1, c1)
  const active = { r: 0, c: c0 }
  return { anchor: active, active, ranges: add && s ? [...s.ranges, range] : [range] }
}
export function selectAll(b: Bounds): Selection {
  return { anchor: { r: 0, c: 0 }, active: { r: 0, c: 0 }, ranges: [rect(0, 0, b.rows - 1, b.cols - 1)] }
}
export function selectRect(x: Rect): Selection {
  const p = { r: x.r0, c: x.c0 }
  return { anchor: p, active: p, ranges: [x] }
}

export const isSelected = (s: Selection, r: number, c: number) =>
  s.ranges.some((x) => rectContains(x, r, c))
export const isWholeRows = (x: Rect, b: Bounds) => x.c0 === 0 && x.c1 === b.cols - 1
export const isWholeCols = (x: Rect, b: Bounds) => x.r0 === 0 && x.r1 === b.rows - 1

/**
 * The cell reached by a jump in direction (dr, dc) from `p` (Mod+arrow): the edge of the current data
 * block, or the next populated cell, or the sheet edge. `filled(r, c)` reports non-empty cells and
 * `skip(r, c)` hidden ones.
 */
export function jump(
  p: Pos,
  dr: number,
  dc: number,
  b: Bounds,
  filled: (r: number, c: number) => boolean,
  skip: (r: number, c: number) => boolean = () => false,
): Pos {
  const inside = (r: number, c: number) => r >= 0 && c >= 0 && r < b.rows && c < b.cols
  const step = (q: Pos): Pos | null => {
    let r = q.r + dr,
      c = q.c + dc
    while (inside(r, c) && skip(r, c)) {
      r += dr
      c += dc
    }
    return inside(r, c) ? { r, c } : null
  }
  let q = step(p)
  if (!q) return p
  const here = filled(p.r, p.c)
  if (here && filled(q.r, q.c)) {
    // Run to the last filled cell of this block.
    let last = q
    for (let next = step(q); next && filled(next.r, next.c); next = step(next)) last = next
    return last
  }
  // Find the next filled cell, or the sheet edge.
  let last = q
  for (let cur: Pos | null = q; cur; cur = step(cur)) {
    last = cur
    if (filled(cur.r, cur.c)) return cur
  }
  return last
}

/** Move the active cell within the selection (Enter/Tab inside a multi-cell range wrap around). */
export function cycleWithin(s: Selection, dr: number, dc: number): Selection {
  const x = current(s)
  let { r, c } = s.active
  if (dc) {
    c += dc
    if (c > x.c1) {
      c = x.c0
      r = r + 1 > x.r1 ? x.r0 : r + 1
    } else if (c < x.c0) {
      c = x.c1
      r = r - 1 < x.r0 ? x.r1 : r - 1
    }
  } else {
    r += dr
    if (r > x.r1) {
      r = x.r0
      c = c + 1 > x.c1 ? x.c0 : c + 1
    } else if (r < x.r0) {
      r = x.r1
      c = c - 1 < x.c0 ? x.c1 : c - 1
    }
  }
  return { ...s, active: { r, c } }
}

/** The moving corner of the current range (opposite the anchor). */
export function movingCorner(s: Selection): Pos {
  const x = current(s)
  return { r: s.anchor.r === x.r0 ? x.r1 : x.r0, c: s.anchor.c === x.c0 ? x.c1 : x.c0 }
}
