// Virtualized grid geometry: prefix-sum axis layouts, visible windows with overscan, frozen panes and
// the mapping between pointer positions and cells. Pure, so scrolling math is testable without a DOM.
import { DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT } from '../model/defaults'
import type { AxisProps } from '../model/v2'

/** Sizes of one axis (rows or columns) with O(log n) position lookup. Hidden entries have size 0. */
export class AxisLayout {
  /** offsets[i] = start of entry i; offsets[count] = total size. */
  readonly offsets: Float64Array
  constructor(
    readonly count: number,
    size: (i: number) => number,
  ) {
    this.offsets = new Float64Array(count + 1)
    let acc = 0
    for (let i = 0; i < count; i++) {
      this.offsets[i] = acc
      acc += Math.max(0, size(i))
    }
    this.offsets[count] = acc
  }
  get total() {
    return this.offsets[this.count]
  }
  start(i: number) {
    return this.offsets[Math.max(0, Math.min(this.count, i))]
  }
  size(i: number) {
    if (i < 0 || i >= this.count) return 0
    return this.offsets[i + 1] - this.offsets[i]
  }
  end(i: number) {
    return this.start(i) + this.size(i)
  }
  hidden(i: number) {
    return this.size(i) === 0
  }
  /** Index of the visible entry containing `px` (clamped to the axis). */
  indexAt(px: number) {
    if (this.count === 0) return 0
    if (px <= 0) return this.firstVisible(0)
    if (px >= this.total) return this.lastVisible(this.count - 1)
    let lo = 0,
      hi = this.count - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.offsets[mid] <= px) lo = mid
      else hi = mid - 1
    }
    // Skip zero-size entries sharing the same offset.
    while (lo < this.count - 1 && this.size(lo) === 0) lo++
    return lo
  }
  /** First visible index at or after i (or i when none). */
  firstVisible(i: number) {
    for (let j = Math.max(0, i); j < this.count; j++) if (this.size(j) > 0) return j
    return Math.min(i, this.count - 1)
  }
  lastVisible(i: number) {
    for (let j = Math.min(this.count - 1, i); j >= 0; j--) if (this.size(j) > 0) return j
    return Math.max(0, i)
  }
  /** Next visible index from i in direction d (+1/-1), or i at the edge. */
  step(i: number, d: number) {
    for (let j = i + d; j >= 0 && j < this.count; j += d) if (this.size(j) > 0) return j
    return i
  }
}

export type AxisOptions = {
  count: number
  ids: readonly string[]
  props: Record<string, AxisProps>
  defaultSize: number
  zoom: number
  /** Additional hidden display indices (filters). */
  hidden?: ReadonlySet<number>
}
export function axisLayout(o: AxisOptions) {
  return new AxisLayout(o.count, (i) => {
    const p = o.props[o.ids[i]]
    if (p?.hidden || o.hidden?.has(i)) return 0
    return (p?.size ?? o.defaultSize) * o.zoom
  })
}
export const rowLayout = (
  ids: readonly string[],
  props: Record<string, AxisProps>,
  zoom: number,
  hidden?: ReadonlySet<number>,
) => axisLayout({ count: ids.length, ids, props, defaultSize: DEFAULT_ROW_HEIGHT, zoom, hidden })
export const colLayout = (ids: readonly string[], props: Record<string, AxisProps>, zoom: number) =>
  axisLayout({ count: ids.length, ids, props, defaultSize: DEFAULT_COL_WIDTH, zoom })

export type Frame = {
  /** Size of the visible grid area (excluding headers). */
  width: number
  height: number
  scrollX: number
  scrollY: number
  frozenRows: number
  frozenCols: number
}

export type Window = {
  /** Frozen (always visible) index ranges; empty when nothing is frozen ([0, -1]). */
  frozenRows: [number, number]
  frozenCols: [number, number]
  /** Scrolling index ranges including overscan. */
  rows: [number, number]
  cols: [number, number]
  /** Pixel size of the frozen panes. */
  frozenHeight: number
  frozenWidth: number
}

/** Visible index ranges for the current scroll position. */
export function visibleWindow(
  rows: AxisLayout,
  cols: AxisLayout,
  f: Frame,
  overscan = { rows: 6, cols: 3 },
): Window {
  const fr = Math.min(f.frozenRows, rows.count),
    fc = Math.min(f.frozenCols, cols.count)
  const fh = rows.start(fr),
    fw = cols.start(fc)
  const y0 = fh + f.scrollY,
    y1 = y0 + Math.max(0, f.height - fh)
  const x0 = fw + f.scrollX,
    x1 = x0 + Math.max(0, f.width - fw)
  const r0 = Math.max(fr, rows.indexAt(y0) - overscan.rows),
    r1 = Math.min(rows.count - 1, rows.indexAt(y1) + overscan.rows)
  const c0 = Math.max(fc, cols.indexAt(x0) - overscan.cols),
    c1 = Math.min(cols.count - 1, cols.indexAt(x1) + overscan.cols)
  return {
    frozenRows: [0, fr - 1],
    frozenCols: [0, fc - 1],
    rows: [r0, Math.max(r0 - 1, r1)],
    cols: [c0, Math.max(c0 - 1, c1)],
    frozenHeight: fh,
    frozenWidth: fw,
  }
}

export const sameWindow = (a: Window | null, b: Window) =>
  !!a &&
  a.rows[0] === b.rows[0] &&
  a.rows[1] === b.rows[1] &&
  a.cols[0] === b.cols[0] &&
  a.cols[1] === b.cols[1] &&
  a.frozenRows[1] === b.frozenRows[1] &&
  a.frozenCols[1] === b.frozenCols[1] &&
  a.frozenHeight === b.frozenHeight &&
  a.frozenWidth === b.frozenWidth

/**
 * Content coordinate for a position inside the cell area (relative to its top-left, below/right of the
 * headers). Frozen panes do not scroll.
 */
export function contentPoint(
  x: number,
  y: number,
  f: Frame,
  w: Pick<Window, 'frozenWidth' | 'frozenHeight'>,
) {
  return {
    x: x < w.frozenWidth ? x : x + f.scrollX,
    y: y < w.frozenHeight ? y : y + f.scrollY,
  }
}

/** Screen offset (inside the cell area) of a content coordinate, honoring frozen panes. */
export function screenPoint(
  cx: number,
  cy: number,
  f: Frame,
  w: Pick<Window, 'frozenWidth' | 'frozenHeight'>,
) {
  return {
    x: cx < w.frozenWidth ? cx : cx - f.scrollX,
    y: cy < w.frozenHeight ? cy : cy - f.scrollY,
  }
}

/**
 * Scroll position that brings the cell span [start, end) into view along one axis, keeping the current
 * scroll when it is already visible (minimal movement, so the view does not jump).
 */
export function scrollToReveal(
  start: number,
  end: number,
  scroll: number,
  viewport: number,
  frozen: number,
) {
  if (start < frozen) return scroll
  const visibleStart = frozen + scroll,
    visibleEnd = visibleStart + Math.max(0, viewport - frozen)
  if (start < visibleStart) return Math.max(0, start - frozen)
  if (end > visibleEnd) return Math.max(0, Math.min(start - frozen, end - viewport))
  return scroll
}

/** Text width estimate for autofit when canvas measurement is unavailable (jsdom, workers). */
let measureCtx: CanvasRenderingContext2D | null | undefined
export function measureText(text: string, font = '13px system-ui, sans-serif') {
  if (measureCtx === undefined) {
    try {
      measureCtx =
        typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null
    } catch {
      measureCtx = null
    }
  }
  if (measureCtx) {
    measureCtx.font = font
    return measureCtx.measureText(text).width
  }
  return text.length * 7.2
}
