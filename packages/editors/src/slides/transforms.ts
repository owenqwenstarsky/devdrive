// Pointer mapping and object transforms in logical slide coordinates: zoom/pan mapping, resize with
// aspect and center anchoring (rotation aware), rotation with snapping, group scale/rotate, snapping
// to edges, centers and equal gaps, align and distribute, and crop edge dragging.
import {
  boundsOf,
  center,
  clamp,
  fromLocal,
  normAngle,
  rotatePoint,
  toLocal,
  unionRects,
  type Box,
  type Crop,
  type Point,
  type Rect,
  type Size,
} from './geometry'

/* ───────────────────────── Viewport mapping ───────────────────────── */

/**
 * Screen = origin + pan + logical × zoom. `origin` is where the stage's logical (0, 0) sits on screen
 * before panning (for example the stage element's client rect when pan is already included in it).
 */
export type Viewport = { zoom: number; panX: number; panY: number; originX: number; originY: number }

export const viewport = (zoom: number, originX = 0, originY = 0, panX = 0, panY = 0): Viewport => ({
  zoom,
  originX,
  originY,
  panX,
  panY,
})

export function screenToSlide(v: Viewport, p: Point): Point {
  return { x: (p.x - v.originX - v.panX) / v.zoom, y: (p.y - v.originY - v.panY) / v.zoom }
}
export function slideToScreen(v: Viewport, p: Point): Point {
  return { x: v.originX + v.panX + p.x * v.zoom, y: v.originY + v.panY + p.y * v.zoom }
}
/** Screen point → a box's local (unrotated) frame. */
export const screenToObject = (v: Viewport, b: Box, p: Point) => toLocal(b, screenToSlide(v, p))
/** A box's local frame → screen point. Inverse of screenToObject. */
export const objectToScreen = (v: Viewport, b: Box, p: Point) => slideToScreen(v, fromLocal(b, p))

/** Zoom about a screen point so the logical point under it stays put. Returns the new pan. */
export function zoomAbout(v: Viewport, zoom: number, at: Point): Viewport {
  const logical = screenToSlide(v, at)
  return {
    ...v,
    zoom,
    panX: at.x - v.originX - logical.x * zoom,
    panY: at.y - v.originY - logical.y * zoom,
  }
}

/** Zoom that fits a slide inside an area with padding on each side. */
export function fitZoom(slide: Size, area: Size, padding = 24) {
  const w = Math.max(1, area.width - padding * 2),
    h = Math.max(1, area.height - padding * 2)
  return clamp(Math.min(w / slide.width, h / slide.height), 0.05, 4)
}

/**
 * The area fit zoom fills: the scrolling work area's border box. Its client box loses the width of
 * any scrollbar, and those show up exactly when the stage is still at a previous, larger zoom (just
 * after a panel opens or the window narrows); measuring them made the fit depend on stale state and
 * settle over several frames. Null while the element has no size (hidden or not laid out yet).
 */
export function fitArea(el: {
  offsetWidth: number
  offsetHeight: number
  clientWidth: number
  clientHeight: number
}): Size | null {
  const width = Math.max(el.offsetWidth, el.clientWidth),
    height = Math.max(el.offsetHeight, el.clientHeight)
  return width > 0 && height > 0 ? { width, height } : null
}

/* ───────────────────────── Resize and rotate ───────────────────────── */

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
export const handles: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

/** Local position of a handle on a w×h box. */
export function handlePoint(h: Handle, w: number, hgt: number): Point {
  return {
    x: h.includes('w') ? 0 : h.includes('e') ? w : w / 2,
    y: h.includes('n') ? 0 : h.includes('s') ? hgt : hgt / 2,
  }
}

export type ResizeOptions = { keepAspect?: boolean; fromCenter?: boolean; min?: number }

/**
 * Resize `start` by dragging `handle` to the logical `pointer`. The opposite edge (or the center with
 * `fromCenter`) stays fixed in world space, including for rotated boxes.
 */
export function resizeBox(start: Box, handle: Handle, pointer: Point, opts: ResizeOptions = {}): Box {
  const min = opts.min ?? 1
  const p = toLocal(start, pointer)
  let l = 0,
    t = 0,
    r = start.w,
    b = start.h
  const hx = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0
  const hy = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0
  if (hx === 1) r = p.x
  if (hx === -1) l = p.x
  if (hy === 1) b = p.y
  if (hy === -1) t = p.y
  if (opts.fromCenter) {
    if (hx === 1) l = start.w - r
    if (hx === -1) r = start.w - l
    if (hy === 1) t = start.h - b
    if (hy === -1) b = start.h - t
  }
  let w = Math.max(min, Math.abs(r - l)),
    h = Math.max(min, Math.abs(b - t))
  if (opts.keepAspect && start.w > 0 && start.h > 0) {
    const ratio = start.w / start.h
    if (hx && hy) {
      // Corner: follow whichever axis moved further, relative to the original size.
      if (w / start.w >= h / start.h) h = w / ratio
      else w = h * ratio
    } else if (hx) h = w / ratio
    else w = h * ratio
  }
  // Anchor: the fixed edge (or center) in local coordinates, then position the new box around it.
  const ax = opts.fromCenter || !hx ? start.w / 2 : hx === 1 ? 0 : start.w
  const ay = opts.fromCenter || !hy ? start.h / 2 : hy === 1 ? 0 : start.h
  // Direction the box grows from the anchor (dragging past the anchor flips the side).
  const dirX = hx === 1 ? (r >= l ? 1 : -1) : hx === -1 ? (l <= r ? -1 : 1) : 0
  const dirY = hy === 1 ? (b >= t ? 1 : -1) : hy === -1 ? (t <= b ? -1 : 1) : 0
  const cx = opts.fromCenter || !hx ? ax : ax + (dirX * w) / 2
  const cy = opts.fromCenter || !hy ? ay : ay + (dirY * h) / 2
  const c = fromLocal(start, { x: cx, y: cy })
  return { x: c.x - w / 2, y: c.y - h / 2, w, h, rotation: start.rotation }
}

/** Rotation for a rotate handle dragged to `pointer` (handle sits above the top edge). */
export function rotationFor(start: Box, pointer: Point, snap = false, step = 15) {
  const c = center(start)
  const deg = (Math.atan2(pointer.y - c.y, pointer.x - c.x) * 180) / Math.PI + 90
  const a = normAngle(deg)
  return snap ? normAngle(Math.round(a / step) * step) : a
}

/* ───────────────────────── Groups and multiple selection ───────────────────────── */

export function translateBox(b: Box, dx: number, dy: number): Box {
  return { ...b, x: b.x + dx, y: b.y + dy }
}

/** True when a rotation keeps axis-aligned rectangles axis-aligned. */
export const rightAngle = (deg: number) => normAngle(deg) % 90 === 0

/**
 * Scale member boxes from `from` to `to` (selection bounds). Member centers move proportionally.
 * Rotated members are scaled in their own frame; for arbitrary angles callers should keep the aspect
 * (uniform scale) so geometry is preserved exactly — see mustKeepAspect.
 */
export function scaleBoxes(boxes: Box[], from: Rect, to: Rect): Box[] {
  const sx = from.w ? to.w / from.w : 1,
    sy = from.h ? to.h / from.h : 1
  return boxes.map((b) => {
    const c = center(b)
    const nc = { x: to.x + (c.x - from.x) * sx, y: to.y + (c.y - from.y) * sy }
    const quarter = Math.round(normAngle(b.rotation) / 90) % 2 === 1 && rightAngle(b.rotation)
    const w = b.w * (quarter ? sy : sx),
      h = b.h * (quarter ? sx : sy)
    return { x: nc.x - w / 2, y: nc.y - h / 2, w, h, rotation: b.rotation }
  })
}

/** Non-uniform scaling of members at arbitrary angles cannot be represented; keep the aspect. */
export const mustKeepAspect = (boxes: Box[]) => boxes.some((b) => !rightAngle(b.rotation))

/** Rotate member boxes about a pivot by `delta` degrees. */
export function rotateBoxes(boxes: Box[], pivot: Point, delta: number): Box[] {
  return boxes.map((b) => {
    const c = rotatePoint(center(b), pivot, delta)
    return {
      x: c.x - b.w / 2,
      y: c.y - b.h / 2,
      w: b.w,
      h: b.h,
      rotation: normAngle(b.rotation + delta),
    }
  })
}

/** Bounds of several boxes (rotation included). */
export const selectionBounds = (boxes: Box[]) => unionRects(boxes.map(boundsOf))

/* ───────────────────────── Snapping ───────────────────────── */

export type Guide =
  | { kind: 'line'; axis: 'x' | 'y'; at: number; from: number; to: number }
  /** Equal spacing: gap segments along `axis`, drawn at cross-axis position `cross`. */
  | { kind: 'gap'; axis: 'x' | 'y'; segments: [number, number][]; cross: number }

export type SnapResult = { dx: number; dy: number; guides: Guide[] }

type Span = { lo: number; hi: number }
const spanX = (r: Rect): Span => ({ lo: r.x, hi: r.x + r.w })
const spanY = (r: Rect): Span => ({ lo: r.y, hi: r.y + r.h })
const overlap = (a: Span, b: Span) => a.lo < b.hi && b.lo < a.hi

type Candidate = { delta: number; gap?: { segments: [number, number][]; cross: number } }

/** Snap candidates along one axis: lines (edges/centers) and equal gaps. */
function axisCandidates(
  moving: Rect,
  others: Rect[],
  limit: number,
  axis: 'x' | 'y',
  threshold: number,
): Candidate[] {
  const main = axis === 'x' ? spanX : spanY,
    cross = axis === 'x' ? spanY : spanX
  const m = main(moving)
  const size = m.hi - m.lo
  const lines = [0, limit / 2, limit]
  for (const o of others) {
    const s = main(o)
    lines.push(s.lo, (s.lo + s.hi) / 2, s.hi)
  }
  const out: Candidate[] = []
  for (const at of lines)
    for (const edge of [m.lo, (m.lo + m.hi) / 2, m.hi]) {
      const d = at - edge
      if (Math.abs(d) <= threshold) out.push({ delta: d })
    }
  // Equal gaps among objects that overlap the moving object on the cross axis.
  const c = cross(moving)
  const row = others.filter((o) => overlap(cross(o), c)).map(main)
  const crossMid = (c.lo + c.hi) / 2
  const before = row.filter((s) => s.hi <= m.lo + threshold).sort((a, b) => b.hi - a.hi)
  const after = row.filter((s) => s.lo >= m.hi - threshold).sort((a, b) => a.lo - b.lo)
  const L = before[0],
    R = after[0]
  if (L && R) {
    // Centered between neighbours.
    const lo = (L.hi + R.lo - size) / 2
    const d = lo - m.lo
    if (Math.abs(d) <= threshold && lo - L.hi > 0)
      out.push({
        delta: d,
        gap: {
          segments: [
            [L.hi, lo],
            [lo + size, R.lo],
          ],
          cross: crossMid,
        },
      })
  }
  if (L && before[1]) {
    // Continue the spacing of the two objects before.
    const g = L.lo - before[1].hi
    if (g > 0) {
      const lo = L.hi + g,
        d = lo - m.lo
      if (Math.abs(d) <= threshold)
        out.push({
          delta: d,
          gap: {
            segments: [
              [before[1].hi, L.lo],
              [L.hi, lo],
            ],
            cross: crossMid,
          },
        })
    }
  }
  if (R && after[1]) {
    const g = after[1].lo - R.hi
    if (g > 0) {
      const lo = R.lo - g - size,
        d = lo - m.lo
      if (Math.abs(d) <= threshold)
        out.push({
          delta: d,
          gap: {
            segments: [
              [lo + size, R.lo],
              [R.hi, after[1].lo],
            ],
            cross: crossMid,
          },
        })
    }
  }
  return out
}

function best(list: Candidate[]): Candidate | null {
  let b: Candidate | null = null
  for (const c of list) if (!b || Math.abs(c.delta) < Math.abs(b.delta) - 1e-9) b = c
  return b
}

/** Guide lines that coincide with the (snapped) rectangle's edges and centers. */
export function matchingGuides(r: Rect, others: Rect[], slide: Size, eps = 0.5): Guide[] {
  const guides: Guide[] = []
  const all: Rect[] = [{ x: 0, y: 0, w: slide.width, h: slide.height }, ...others]
  const emit = (axis: 'x' | 'y', at: number, rects: Rect[]) => {
    const lo = Math.min(...rects.map((q) => (axis === 'x' ? q.y : q.x)))
    const hi = Math.max(...rects.map((q) => (axis === 'x' ? q.y + q.h : q.x + q.w)))
    if (!guides.some((g) => g.kind === 'line' && g.axis === axis && Math.abs(g.at - at) < eps))
      guides.push({ kind: 'line', axis, at, from: lo, to: hi })
  }
  for (const axis of ['x', 'y'] as const) {
    const main = axis === 'x' ? spanX : spanY
    const m = main(r)
    for (const edge of [m.lo, (m.lo + m.hi) / 2, m.hi]) {
      const hits: Rect[] = []
      for (const o of all) {
        const s = main(o)
        const pts = [s.lo, (s.lo + s.hi) / 2, s.hi]
        if (pts.some((p) => Math.abs(p - edge) < eps)) hits.push(o)
      }
      if (hits.length) emit(axis, edge, [r, ...hits])
    }
  }
  return guides
}

/**
 * Snap a moving rectangle (selection bounds) to the slide's edges and center, other objects' edges
 * and centers, and equal gaps. `threshold` is in logical units (screen pixels ÷ zoom).
 */
export function snapMove(moving: Rect, others: Rect[], slide: Size, threshold: number): SnapResult {
  const bx = best(axisCandidates(moving, others, slide.width, 'x', threshold))
  const by = best(axisCandidates(moving, others, slide.height, 'y', threshold))
  const dx = bx?.delta ?? 0,
    dy = by?.delta ?? 0
  const snapped = { ...moving, x: moving.x + dx, y: moving.y + dy }
  const guides = matchingGuides(snapped, others, slide)
  if (bx?.gap) guides.push({ kind: 'gap', axis: 'x', ...bx.gap, cross: bx.gap.cross + dy })
  if (by?.gap) guides.push({ kind: 'gap', axis: 'y', ...by.gap, cross: by.gap.cross + dx })
  return { dx, dy, guides }
}

/** Snap a single coordinate to the closest target within the threshold. */
export function snapValue(v: number, targets: number[], threshold: number) {
  let bestT: number | undefined,
    bestD = threshold
  for (const t of targets) {
    const d = Math.abs(t - v)
    if (d <= bestD) {
      bestD = d
      bestT = t
    }
  }
  return bestT === undefined ? { v, snapped: false } : { v: bestT, snapped: true }
}

/** Edge and center lines of the slide and other objects. */
export function snapLines(others: Rect[], slide: Size) {
  const x = [0, slide.width / 2, slide.width],
    y = [0, slide.height / 2, slide.height]
  for (const o of others) {
    x.push(o.x, o.x + o.w / 2, o.x + o.w)
    y.push(o.y, o.y + o.h / 2, o.y + o.h)
  }
  return { x, y }
}

/** Snap the moving edges of an unrotated box being resized (without aspect lock). */
export function snapResize(box: Box, handle: Handle, others: Rect[], slide: Size, threshold: number) {
  if (normAngle(box.rotation)) return { box, guides: [] as Guide[] }
  const lines = snapLines(others, slide)
  let { x, y, w, h } = box
  if (handle.includes('e')) w = snapValue(x + w, lines.x, threshold).v - x
  if (handle.includes('w')) {
    const nx = snapValue(x, lines.x, threshold).v
    w += x - nx
    x = nx
  }
  if (handle.includes('s')) h = snapValue(y + h, lines.y, threshold).v - y
  if (handle.includes('n')) {
    const ny = snapValue(y, lines.y, threshold).v
    h += y - ny
    y = ny
  }
  const out = { x, y, w: Math.max(1, w), h: Math.max(1, h), rotation: box.rotation }
  return { box: out, guides: matchingGuides(out, others, slide) }
}

/* ───────────────────────── Align and distribute ───────────────────────── */

export type AlignMode = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'

/** Offsets that align each unit's bounds to the reference rectangle. */
export function alignOffsets(units: Rect[], mode: AlignMode, ref: Rect): Point[] {
  return units.map((u) => {
    switch (mode) {
      case 'left':
        return { x: ref.x - u.x, y: 0 }
      case 'center':
        return { x: ref.x + ref.w / 2 - (u.x + u.w / 2), y: 0 }
      case 'right':
        return { x: ref.x + ref.w - (u.x + u.w), y: 0 }
      case 'top':
        return { x: 0, y: ref.y - u.y }
      case 'middle':
        return { x: 0, y: ref.y + ref.h / 2 - (u.y + u.h / 2) }
      case 'bottom':
        return { x: 0, y: ref.y + ref.h - (u.y + u.h) }
    }
  })
}

/** Offsets giving equal gaps between units along an axis. The outermost units stay put. */
export function distributeOffsets(units: Rect[], axis: 'x' | 'y'): Point[] {
  const out: Point[] = units.map(() => ({ x: 0, y: 0 }))
  if (units.length < 3) return out
  const lo = (r: Rect) => (axis === 'x' ? r.x : r.y)
  const size = (r: Rect) => (axis === 'x' ? r.w : r.h)
  const order = units.map((u, i) => i).sort((a, b) => lo(units[a]) - lo(units[b]) || a - b)
  const first = units[order[0]],
    last = units[order[order.length - 1]]
  const span = lo(last) + size(last) - lo(first)
  const total = order.reduce((s, i) => s + size(units[i]), 0)
  const gap = (span - total) / (order.length - 1)
  let at = lo(first)
  for (const i of order) {
    const d = at - lo(units[i])
    out[i] = axis === 'x' ? { x: d, y: 0 } : { x: 0, y: d }
    at += size(units[i]) + gap
  }
  return out
}

/* ───────────────────────── Crop ───────────────────────── */

export type CropEdge = 'l' | 't' | 'r' | 'b'
const MIN_VISIBLE = 0.02

/**
 * Drag a crop edge of an (unrotated-frame) image box by `delta` logical px along the edge's normal
 * (positive = inward). The visible content stays in place: the box shrinks or grows with the crop.
 */
export function cropEdge(box: Box, crop: Crop, edge: CropEdge, delta: number): { box: Box; crop: Crop } {
  const fullW = box.w / Math.max(0.01, 1 - crop.l - crop.r)
  const fullH = box.h / Math.max(0.01, 1 - crop.t - crop.b)
  const next = { ...crop }
  const horizontal = edge === 'l' || edge === 'r'
  const full = horizontal ? fullW : fullH
  const other = horizontal ? (edge === 'l' ? crop.r : crop.l) : edge === 't' ? crop.b : crop.t
  const frac = clamp(crop[edge] + delta / full, 0, 1 - other - MIN_VISIBLE)
  const applied = (frac - crop[edge]) * full
  next[edge] = frac
  // Shrink the box on the cropped side; keep the opposite side fixed in the local frame.
  let lx = 0,
    ly = 0,
    w = box.w,
    h = box.h
  if (edge === 'l') {
    lx = applied
    w -= applied
  } else if (edge === 'r') w -= applied
  else if (edge === 't') {
    ly = applied
    h -= applied
  } else h -= applied
  const c = fromLocal(box, { x: lx + w / 2, y: ly + h / 2 })
  return { box: { x: c.x - w / 2, y: c.y - h / 2, w, h, rotation: box.rotation }, crop: next }
}
