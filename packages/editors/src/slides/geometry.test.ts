// Logical slide geometry: angles, rotation about centers, bounds, local frames, hit distances, line
// endpoints, connector edge points, crop placement and natural image height.
import { describe, expect, test } from 'vitest'
import {
  boundsOf,
  boxFromEndpoints,
  boxOf,
  center,
  clamp,
  corners,
  cropLayout,
  distanceToSegment,
  edgePoint,
  fromLocal,
  intersects,
  lineEndpoints,
  naturalHeight,
  normAngle,
  pointInBox,
  rad,
  rectFromPoints,
  rotatePoint,
  round,
  sameBox,
  toLocal,
  unionRects,
} from './geometry'

const close = (p: { x: number; y: number }, x: number, y: number) => {
  expect(p.x).toBeCloseTo(x, 6)
  expect(p.y).toBeCloseTo(y, 6)
}

describe('numbers and angles', () => {
  test('clamp, round and rad', () => {
    expect(clamp(5, 0, 3)).toBe(3)
    expect(clamp(-1, 0, 3)).toBe(0)
    expect(clamp(2, 0, 3)).toBe(2)
    expect(round(1.005)).toBe(1)
    expect(round(2.345)).toBe(2.35)
    expect(rad(180)).toBeCloseTo(Math.PI)
  })

  test('normAngle wraps into [0, 360) and never returns -0', () => {
    expect(normAngle(370)).toBe(10)
    expect(normAngle(-90)).toBe(270)
    expect(Object.is(normAngle(-360), 0)).toBe(true)
    expect(Object.is(normAngle(0), 0)).toBe(true)
    expect(normAngle(359.5)).toBe(359.5)
  })
})

describe('rotation and frames', () => {
  test('rotatePoint turns clockwise in screen coordinates and is exact for zero', () => {
    close(rotatePoint({ x: 10, y: 0 }, { x: 0, y: 0 }, 90), 0, 10)
    const p = { x: 3, y: 4 }
    const same = rotatePoint(p, { x: 0, y: 0 }, 0)
    expect(same).toEqual(p)
    expect(same).not.toBe(p)
  })

  test('corners and bounds of rotated boxes', () => {
    const b = { x: 0, y: 0, w: 100, h: 50, rotation: 90 }
    const c = corners(b)
    close(c[0], 75, -25)
    close(c[2], 25, 75)
    const r = boundsOf(b)
    expect(r.x).toBeCloseTo(25)
    expect(r.y).toBeCloseTo(-25)
    expect(r.w).toBeCloseTo(50)
    expect(r.h).toBeCloseTo(100)
    // Full turns are treated as unrotated (exact copy).
    expect(boundsOf({ ...b, rotation: 360 })).toEqual({ x: 0, y: 0, w: 100, h: 50 })
  })

  test('toLocal and fromLocal are inverses and pointInBox honours rotation and padding', () => {
    const b = { x: 100, y: 100, w: 200, h: 100, rotation: 30 }
    const local = { x: 20, y: 70 }
    close(toLocal(b, fromLocal(b, local)), 20, 70)
    expect(pointInBox(b, center(b))).toBe(true)
    // A point inside the unrotated box but outside the rotated one.
    const corner = { x: 101, y: 101 }
    expect(pointInBox({ ...b, rotation: 0 }, corner)).toBe(true)
    expect(pointInBox(b, corner)).toBe(false)
    expect(pointInBox({ ...b, rotation: 0 }, { x: 95, y: 150 })).toBe(false)
    expect(pointInBox({ ...b, rotation: 0 }, { x: 95, y: 150 }, 6)).toBe(true)
  })
})

describe('rectangles', () => {
  test('unionRects, intersects and rectFromPoints', () => {
    expect(unionRects([])).toBeNull()
    expect(
      unionRects([
        { x: 0, y: 10, w: 5, h: 5 },
        { x: -5, y: 0, w: 2, h: 30 },
      ]),
    ).toEqual({ x: -5, y: 0, w: 10, h: 30 })
    const a = { x: 0, y: 0, w: 10, h: 10 }
    expect(intersects(a, { x: 10, y: 10, w: 1, h: 1 })).toBe(true)
    expect(intersects(a, { x: 11, y: 0, w: 1, h: 1 })).toBe(false)
    expect(intersects(a, { x: 0, y: 11, w: 1, h: 1 })).toBe(false)
    expect(intersects(a, { x: -5, y: -5, w: 4, h: 4 })).toBe(false)
    expect(rectFromPoints({ x: 10, y: 2 }, { x: 4, y: 8 })).toEqual({ x: 4, y: 2, w: 6, h: 6 })
  })

  test('boxOf defaults rotation and sameBox compares within epsilon modulo 360', () => {
    const b = boxOf({ x: 1, y: 2, w: 3, h: 4 } as never)
    expect(b).toEqual({ x: 1, y: 2, w: 3, h: 4, rotation: 0 })
    expect(sameBox(b, { ...b, rotation: 360 })).toBe(true)
    expect(sameBox(b, { ...b, x: 1 + 1e-9 })).toBe(true)
    expect(sameBox(b, { ...b, y: 2.1 })).toBe(false)
    expect(sameBox(b, { ...b, w: 3.1 })).toBe(false)
    expect(sameBox(b, { ...b, h: 4.1 })).toBe(false)
    expect(sameBox(b, { ...b, rotation: 1 })).toBe(false)
    expect(sameBox(b, { ...b, x: 1.05 }, 0.1)).toBe(true)
  })
})

describe('lines and connectors', () => {
  test('distanceToSegment clamps to the ends and handles zero-length segments', () => {
    const a = { x: 0, y: 0 },
      b = { x: 10, y: 0 }
    expect(distanceToSegment({ x: 5, y: 3 }, a, b)).toBeCloseTo(3)
    expect(distanceToSegment({ x: -3, y: 4 }, a, b)).toBeCloseTo(5)
    expect(distanceToSegment({ x: 13, y: 4 }, a, b)).toBeCloseTo(5)
    expect(distanceToSegment({ x: 3, y: 4 }, a, a)).toBeCloseTo(5)
  })

  test('lineEndpoints follows flips and boxFromEndpoints inverts it', () => {
    const o = { x: 10, y: 20, w: 100, h: 50 }
    expect(lineEndpoints(o)).toEqual({ a: { x: 10, y: 20 }, b: { x: 110, y: 70 } })
    const flipped = { ...o, line: { start: 'none', end: 'none', flipX: true, flipY: true } as const }
    const e = lineEndpoints(flipped)
    expect(e).toEqual({ a: { x: 110, y: 70 }, b: { x: 10, y: 20 } })
    expect(boxFromEndpoints(e.a, e.b)).toEqual({ x: 10, y: 20, w: 100, h: 50, flipX: true, flipY: true })
    expect(boxFromEndpoints({ x: 0.004, y: 0 }, { x: 1.006, y: 2 })).toEqual({
      x: 0,
      y: 0,
      w: 1,
      h: 2,
      flipX: false,
      flipY: false,
    })
  })

  test('edgePoint leaves a rectangle toward the target, through the nearer side', () => {
    const r = { x: 0, y: 0, w: 100, h: 50 }
    expect(edgePoint(r, { x: 50, y: 25 })).toEqual({ x: 50, y: 25 })
    close(edgePoint(r, { x: 500, y: 25 }), 100, 25)
    close(edgePoint(r, { x: 50, y: -500 }), 50, 0)
    close(edgePoint(r, { x: 150, y: 125 }), 75, 50)
    // A target inside the box: the point itself (scale capped at 1).
    close(edgePoint(r, { x: 60, y: 30 }), 60, 30)
  })
})

describe('images', () => {
  test('cropLayout places the full image around the visible window', () => {
    expect(cropLayout(100, 50, { l: 0, t: 0, r: 0, b: 0 })).toEqual({ x: -0, y: -0, w: 100, h: 50 })
    const r = cropLayout(50, 50, { l: 0.25, t: 0.5, r: 0.25, b: 0 })
    expect(r).toEqual({ x: -25, y: -50, w: 100, h: 100 })
    // Crops that leave nothing are clamped so sizes stay finite.
    expect(cropLayout(10, 10, { l: 0.5, t: 0, r: 0.5, b: 0 }).w).toBe(1000)
  })

  test('naturalHeight keeps the visible aspect ratio', () => {
    expect(naturalHeight(400, { width: 800, height: 600 })).toBe(300)
    expect(naturalHeight(400, { width: 800, height: 600 }, { l: 0.5, t: 0, r: 0, b: 0 })).toBe(600)
    expect(naturalHeight(400, { width: 0, height: 600 })).toBe(400)
    expect(naturalHeight(400, { width: 800, height: 0 })).toBe(400)
    expect(naturalHeight(400, { width: 800, height: 600 }, { l: 0.5, t: 0, r: 0.5, b: 0 })).toBe(400)
  })
})
