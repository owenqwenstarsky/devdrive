// Logical slide geometry. Every coordinate here is in logical slide pixels (file.size, 1920×1080 by
// default) regardless of zoom or display size. Boxes rotate about their centers, clockwise in degrees.
import type { SlideObject } from '../model/v2'

export type Point = { x: number; y: number }
export type Rect = { x: number; y: number; w: number; h: number }
export type Box = Rect & { rotation: number }
export type Size = { width: number; height: number }
export type Crop = { l: number; t: number; r: number; b: number }

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
/** Round for storage: two decimals keeps files small and stable under repeated transforms. */
export const round = (v: number) => Math.round(v * 100) / 100
export const rad = (deg: number) => (deg * Math.PI) / 180

/** Normalize an angle to [0, 360). */
export function normAngle(deg: number) {
  const a = deg % 360
  return a < 0 ? a + 360 : a === 0 ? 0 : a
}

export const center = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })

/** Rotate `p` clockwise by `deg` about `c` (screen coordinates: y grows downward). */
export function rotatePoint(p: Point, c: Point, deg: number): Point {
  if (!deg) return { x: p.x, y: p.y }
  const a = rad(deg),
    cos = Math.cos(a),
    sin = Math.sin(a)
  const dx = p.x - c.x,
    dy = p.y - c.y
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos }
}

/** Corners of a rotated box: top-left, top-right, bottom-right, bottom-left. */
export function corners(b: Box): Point[] {
  const c = center(b)
  return [
    { x: b.x, y: b.y },
    { x: b.x + b.w, y: b.y },
    { x: b.x + b.w, y: b.y + b.h },
    { x: b.x, y: b.y + b.h },
  ].map((p) => rotatePoint(p, c, b.rotation))
}

/** Axis-aligned bounds of a (possibly rotated) box. */
export function boundsOf(b: Box): Rect {
  if (!normAngle(b.rotation)) return { x: b.x, y: b.y, w: b.w, h: b.h }
  const pts = corners(b)
  const xs = pts.map((p) => p.x),
    ys = pts.map((p) => p.y)
  const x = Math.min(...xs),
    y = Math.min(...ys)
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}

export function unionRects(rects: Rect[]): Rect | null {
  if (!rects.length) return null
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity
  for (const r of rects) {
    x0 = Math.min(x0, r.x)
    y0 = Math.min(y0, r.y)
    x1 = Math.max(x1, r.x + r.w)
    y1 = Math.max(y1, r.y + r.h)
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

export const intersects = (a: Rect, b: Rect) =>
  a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h

/** Normalize a rectangle given by two corner points. */
export function rectFromPoints(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }
}

/** World point → the box's own frame (origin at its unrotated top-left). */
export function toLocal(b: Box, p: Point): Point {
  const q = rotatePoint(p, center(b), -b.rotation)
  return { x: q.x - b.x, y: q.y - b.y }
}

/** The box's own frame → world point. Inverse of toLocal. */
export function fromLocal(b: Box, p: Point): Point {
  return rotatePoint({ x: b.x + p.x, y: b.y + p.y }, center(b), b.rotation)
}

export function pointInBox(b: Box, p: Point, pad = 0): boolean {
  const l = toLocal(b, p)
  return l.x >= -pad && l.y >= -pad && l.x <= b.w + pad && l.y <= b.h + pad
}

export function distanceToSegment(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x,
    dy = b.y - a.y
  const len = dx * dx + dy * dy
  const t = len ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len, 0, 1) : 0
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** A line object's endpoints from its box and flips (start → end). */
export function lineEndpoints(o: Pick<SlideObject, 'x' | 'y' | 'w' | 'h' | 'line'>): {
  a: Point
  b: Point
} {
  const fx = !!o.line?.flipX,
    fy = !!o.line?.flipY
  return {
    a: { x: fx ? o.x + o.w : o.x, y: fy ? o.y + o.h : o.y },
    b: { x: fx ? o.x : o.x + o.w, y: fy ? o.y : o.y + o.h },
  }
}

/** Box and flips for a line between two points. Inverse of lineEndpoints. */
export function boxFromEndpoints(a: Point, b: Point) {
  return {
    x: round(Math.min(a.x, b.x)),
    y: round(Math.min(a.y, b.y)),
    w: round(Math.abs(b.x - a.x)),
    h: round(Math.abs(b.y - a.y)),
    flipX: b.x < a.x,
    flipY: b.y < a.y,
  }
}

/**
 * Where a ray from the center of `r` toward `toward` leaves the rectangle. Used to attach connectors
 * to the edge of the objects they join.
 */
export function edgePoint(r: Rect, toward: Point): Point {
  const c = center(r)
  const dx = toward.x - c.x,
    dy = toward.y - c.y
  if (!dx && !dy) return c
  const sx = dx ? r.w / 2 / Math.abs(dx) : Infinity
  const sy = dy ? r.h / 2 / Math.abs(dy) : Infinity
  const s = Math.min(sx, sy, 1)
  return { x: c.x + dx * s, y: c.y + dy * s }
}

/**
 * Placement of the full (uncropped) source image relative to the object's box, given crop fractions
 * trimmed from each edge. The visible window is exactly the box.
 */
export function cropLayout(w: number, h: number, crop: Crop): Rect {
  const fw = w / Math.max(0.01, 1 - crop.l - crop.r)
  const fh = h / Math.max(0.01, 1 - crop.t - crop.b)
  return { x: -crop.l * fw, y: -crop.t * fh, w: fw, h: fh }
}

/** Height for a width at the source image's natural aspect, accounting for crop. */
export function naturalHeight(w: number, natural: Size, crop: Crop = { l: 0, t: 0, r: 0, b: 0 }) {
  if (!natural.width || !natural.height) return w
  const visibleW = natural.width * (1 - crop.l - crop.r)
  const visibleH = natural.height * (1 - crop.t - crop.b)
  return visibleW > 0 ? (w * visibleH) / visibleW : w
}

export const boxOf = (o: Pick<SlideObject, 'x' | 'y' | 'w' | 'h' | 'rotation'>): Box => ({
  x: o.x,
  y: o.y,
  w: o.w,
  h: o.h,
  rotation: o.rotation || 0,
})

export const sameBox = (a: Box, b: Box, eps = 1e-6) =>
  Math.abs(a.x - b.x) < eps &&
  Math.abs(a.y - b.y) < eps &&
  Math.abs(a.w - b.w) < eps &&
  Math.abs(a.h - b.h) < eps &&
  Math.abs(normAngle(a.rotation) - normAngle(b.rotation)) < eps
