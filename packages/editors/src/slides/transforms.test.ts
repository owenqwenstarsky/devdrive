// Pointer mapping and transforms: viewport mapping and zoom, fit, resize (edges, corners, aspect,
// center, flips, rotation), rotation snapping, group scale/rotate, snapping (lines, gaps, resize),
// align/distribute offsets and crop edges.
import { describe, expect, test } from 'vitest'
import { center, fromLocal } from './geometry'
import {
  alignOffsets,
  cropEdge,
  distributeOffsets,
  fitArea,
  fitZoom,
  handlePoint,
  handles,
  matchingGuides,
  mustKeepAspect,
  objectToScreen,
  resizeBox,
  rightAngle,
  rotateBoxes,
  rotationFor,
  scaleBoxes,
  screenToObject,
  screenToSlide,
  selectionBounds,
  slideToScreen,
  snapLines,
  snapMove,
  snapResize,
  snapValue,
  translateBox,
  viewport,
  zoomAbout,
  type Guide,
} from './transforms'

const slide = { width: 1000, height: 500 }
const box = (x: number, y: number, w: number, h: number, rotation = 0) => ({ x, y, w, h, rotation })
const closeBox = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => {
  expect(a.x).toBeCloseTo(b.x, 6)
  expect(a.y).toBeCloseTo(b.y, 6)
  expect(a.w).toBeCloseTo(b.w, 6)
  expect(a.h).toBeCloseTo(b.h, 6)
}

describe('viewport', () => {
  test('screen and slide coordinates map both ways through zoom, origin and pan', () => {
    const v = viewport(2, 10, 20, 5, -5)
    expect(v).toEqual({ zoom: 2, originX: 10, originY: 20, panX: 5, panY: -5 })
    expect(screenToSlide(v, { x: 115, y: 215 })).toEqual({ x: 50, y: 100 })
    expect(slideToScreen(v, { x: 50, y: 100 })).toEqual({ x: 115, y: 215 })
    expect(viewport(1)).toEqual({ zoom: 1, originX: 0, originY: 0, panX: 0, panY: 0 })
  })

  test('object frames map through rotation and back', () => {
    const v = viewport(0.5, 100, 100)
    const b = box(100, 100, 200, 100, 30)
    const local = screenToObject(v, b, objectToScreen(v, b, { x: 20, y: 40 }))
    expect(local.x).toBeCloseTo(20)
    expect(local.y).toBeCloseTo(40)
  })

  test('zoomAbout keeps the logical point under the cursor in place', () => {
    const v = viewport(1, 0, 0, 0, 0)
    const at = { x: 300, y: 200 }
    const before = screenToSlide(v, at)
    const z = zoomAbout(v, 2, at)
    expect(z.zoom).toBe(2)
    expect(screenToSlide(z, at)).toEqual(before)
  })

  test('fitZoom fits within padding and clamps to [0.05, 4]', () => {
    expect(fitZoom({ width: 1920, height: 1080 }, { width: 1008, height: 1000 })).toBeCloseTo(0.5)
    expect(fitZoom({ width: 1920, height: 1080 }, { width: 5000, height: 588 })).toBeCloseTo(0.5)
    expect(fitZoom({ width: 10, height: 10 }, { width: 5000, height: 5000 })).toBe(4)
    expect(fitZoom({ width: 1920, height: 1080 }, { width: 0, height: 0 })).toBe(0.05)
    expect(fitZoom({ width: 100, height: 100 }, { width: 100, height: 100 }, 0)).toBe(1)
  })

  test('fitArea uses the larger of the border and client boxes, null until laid out', () => {
    expect(
      fitArea({ offsetWidth: 800, offsetHeight: 600, clientWidth: 785, clientHeight: 600 }),
    ).toEqual({
      width: 800,
      height: 600,
    })
    expect(fitArea({ offsetWidth: 0, offsetHeight: 0, clientWidth: 0, clientHeight: 0 })).toBeNull()
    expect(fitArea({ offsetWidth: 10, offsetHeight: 0, clientWidth: 10, clientHeight: 0 })).toBeNull()
  })
})

describe('resize', () => {
  test('handlePoint places all eight handles', () => {
    expect(handles.map((h) => handlePoint(h, 100, 50))).toEqual([
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 25 },
      { x: 100, y: 50 },
      { x: 50, y: 50 },
      { x: 0, y: 50 },
      { x: 0, y: 25 },
    ])
  })

  test('edges and corners move only their own sides', () => {
    const b = box(100, 100, 200, 100)
    closeBox(resizeBox(b, 'e', { x: 350, y: 999 }), box(100, 100, 250, 100))
    closeBox(resizeBox(b, 'w', { x: 50, y: 999 }), box(50, 100, 250, 100))
    closeBox(resizeBox(b, 's', { x: 999, y: 260 }), box(100, 100, 200, 160))
    closeBox(resizeBox(b, 'n', { x: 999, y: 60 }), box(100, 60, 200, 140))
    closeBox(resizeBox(b, 'nw', { x: 80, y: 90 }), box(80, 90, 220, 110))
  })

  test('dragging past the opposite edge flips the box to the other side', () => {
    const b = box(100, 100, 200, 100)
    closeBox(resizeBox(b, 'e', { x: 50, y: 0 }), box(50, 100, 50, 100))
    closeBox(resizeBox(b, 'w', { x: 350, y: 0 }), box(300, 100, 50, 100))
    closeBox(resizeBox(b, 's', { x: 0, y: 50 }), box(100, 50, 200, 50))
    closeBox(resizeBox(b, 'n', { x: 0, y: 250 }), box(100, 200, 200, 50))
  })

  test('minimum size, keep aspect on corners and edges, and from center', () => {
    const b = box(0, 0, 200, 100)
    expect(resizeBox(b, 'e', { x: 0.2, y: 0 }).w).toBe(1)
    expect(resizeBox(b, 'e', { x: 0.2, y: 0 }, { min: 10 }).w).toBe(10)
    // Corner: the axis that moved further (relatively) wins.
    closeBox(resizeBox(b, 'se', { x: 400, y: 120 }, { keepAspect: true }), box(0, 0, 400, 200))
    closeBox(resizeBox(b, 'se', { x: 220, y: 300 }, { keepAspect: true }), box(0, 0, 600, 300))
    // Edge with aspect: the other dimension follows, centered on the edge's axis.
    closeBox(resizeBox(b, 'e', { x: 400, y: 0 }, { keepAspect: true }), box(0, -50, 400, 200))
    closeBox(resizeBox(b, 's', { x: 0, y: 200 }, { keepAspect: true }), box(-100, 0, 400, 200))
    // From center: both sides move.
    closeBox(resizeBox(b, 'e', { x: 250, y: 0 }, { fromCenter: true }), box(-50, 0, 300, 100))
    closeBox(resizeBox(b, 'w', { x: -50, y: 0 }, { fromCenter: true }), box(-50, 0, 300, 100))
    closeBox(resizeBox(b, 's', { x: 0, y: 150 }, { fromCenter: true }), box(0, -50, 200, 200))
    closeBox(resizeBox(b, 'n', { x: 0, y: -50 }, { fromCenter: true }), box(0, -50, 200, 200))
    // Aspect needs a non-degenerate start box.
    expect(resizeBox(box(0, 0, 0, 100), 'e', { x: 50, y: 0 }, { keepAspect: true }).h).toBe(100)
  })

  test('the opposite edge of a rotated box stays fixed in world space', () => {
    const b = box(100, 100, 200, 100, 90)
    const fixedBefore = fromLocal(b, { x: 0, y: 50 })
    const r = resizeBox(b, 'e', fromLocal(b, { x: 300, y: 50 }))
    expect(r.w).toBeCloseTo(300)
    expect(r.rotation).toBe(90)
    const fixedAfter = fromLocal(r, { x: 0, y: 50 })
    expect(fixedAfter.x).toBeCloseTo(fixedBefore.x)
    expect(fixedAfter.y).toBeCloseTo(fixedBefore.y)
  })
})

describe('rotation and groups', () => {
  test('rotationFor measures from the top, optionally snapping to steps', () => {
    const b = box(0, 0, 100, 100)
    expect(rotationFor(b, { x: 50, y: -100 })).toBeCloseTo(0)
    expect(rotationFor(b, { x: 200, y: 50 })).toBeCloseTo(90)
    expect(rotationFor(b, { x: -100, y: 50 })).toBeCloseTo(270)
    expect(rotationFor(b, { x: 200, y: 40 }, true)).toBe(90)
    expect(rotationFor(b, { x: 50, y: -100 }, true, 45)).toBe(0)
    // About 355° snaps to 360, which wraps to 0.
    expect(rotationFor(b, { x: 41.3, y: -49.6 })).toBeCloseTo(355, 0)
    expect(rotationFor(b, { x: 41.3, y: -49.6 }, true)).toBe(0)
  })

  test('translateBox, rightAngle and mustKeepAspect', () => {
    expect(translateBox(box(1, 2, 3, 4, 5), 10, 20)).toEqual(box(11, 22, 3, 4, 5))
    expect(rightAngle(0)).toBe(true)
    expect(rightAngle(-90)).toBe(true)
    expect(rightAngle(270)).toBe(true)
    expect(rightAngle(45)).toBe(false)
    expect(mustKeepAspect([box(0, 0, 1, 1, 90), box(0, 0, 1, 1)])).toBe(false)
    expect(mustKeepAspect([box(0, 0, 1, 1, 30)])).toBe(true)
  })

  test('scaleBoxes moves centers proportionally and swaps axes for quarter turns', () => {
    const from = { x: 0, y: 0, w: 100, h: 100 }
    const to = { x: 0, y: 0, w: 200, h: 50 }
    const [plain, quarter] = scaleBoxes([box(0, 0, 50, 50), box(50, 50, 40, 20, 90)], from, to)
    closeBox(plain, box(0, 0, 100, 25))
    // Rotated 90°: its own width runs vertically, so it takes the vertical scale.
    expect(quarter.w).toBeCloseTo(20)
    expect(quarter.h).toBeCloseTo(40)
    expect(center(quarter).x).toBeCloseTo(140)
    expect(center(quarter).y).toBeCloseTo(30)
    // A zero-size source rectangle scales by 1.
    expect(
      scaleBoxes([box(0, 0, 10, 10)], { x: 0, y: 0, w: 0, h: 0 }, { x: 5, y: 5, w: 0, h: 0 })[0],
    ).toEqual(box(5, 5, 10, 10))
  })

  test('rotateBoxes turns centers about the pivot and adds to each rotation', () => {
    const [r] = rotateBoxes([box(100, 0, 20, 20, 350)], { x: 0, y: 10 }, 90)
    expect(r.rotation).toBe(80)
    expect(center(r).x).toBeCloseTo(0)
    expect(center(r).y).toBeCloseTo(120)
  })

  test('selectionBounds includes rotation', () => {
    expect(selectionBounds([])).toBeNull()
    const r = selectionBounds([box(0, 0, 100, 20, 90), box(200, 0, 10, 10)])!
    expect(r.x).toBeCloseTo(40)
    expect(r.y).toBeCloseTo(-40)
    expect(r.x + r.w).toBeCloseTo(210)
  })
})

describe('snapping', () => {
  const lines = (g: Guide[], axis: 'x' | 'y') =>
    g
      .filter((x): x is Extract<Guide, { kind: 'line' }> => x.kind === 'line' && x.axis === axis)
      .map((x) => x.at)

  test('snaps to the slide center and edges within the threshold and reports guides', () => {
    // Center of a 100-wide box at 447 → slide center 500 is 3 away.
    const r = snapMove({ x: 397, y: 10, w: 100, h: 50 }, [], slide, 5)
    expect(r.dx).toBe(3)
    expect(r.dy).toBe(0)
    // The snapped box (400…500) ends on the slide's center line.
    expect(lines(r.guides, 'x')).toContain(500)
    const none = snapMove({ x: 300, y: 100, w: 10, h: 10 }, [], slide, 5)
    expect(none).toEqual({ dx: 0, dy: 0, guides: [] })
    const top = snapMove({ x: 300, y: 3, w: 10, h: 10 }, [], slide, 5)
    expect(top.dy).toBe(-3)
    expect(lines(top.guides, 'y')).toContain(0)
  })

  test('snaps to other objects and draws guides spanning both', () => {
    const other = { x: 600, y: 300, w: 100, h: 100 }
    const r = snapMove({ x: 602, y: 100, w: 50, h: 50 }, [other], slide, 4)
    expect(r.dx).toBe(-2)
    const g = r.guides.find((x) => x.kind === 'line' && x.axis === 'x' && x.at === 600)!
    expect(g).toMatchObject({ from: 100, to: 400 })
  })

  test('equal gaps: centered between neighbours', () => {
    const L = { x: 0, y: 100, w: 100, h: 50 },
      R = { x: 400, y: 100, w: 100, h: 50 }
    const r = snapMove({ x: 196, y: 300 - 190, w: 100, h: 30 }, [L, R], { width: 5000, height: 5000 }, 5)
    expect(r.dx).toBe(4)
    const gap = r.guides.find((g) => g.kind === 'gap' && g.axis === 'x')!
    expect(gap).toMatchObject({
      segments: [
        [100, 200],
        [300, 400],
      ],
    })
  })

  test('equal gaps: continue the spacing of the two objects before or after', () => {
    const A = { x: 0, y: 0, w: 100, h: 50 },
      B = { x: 150, y: 0, w: 100, h: 50 }
    const big = { width: 5000, height: 5000 }
    // After A and B (gap 50): the next one wants x = 300.
    const after = snapMove({ x: 303, y: 10, w: 100, h: 30 }, [A, B], big, 5)
    expect(after.dx).toBe(-3)
    expect(after.guides.some((g) => g.kind === 'gap' && g.segments[1][0] === 250)).toBe(true)
    // Before C and D (gap 50): the previous one wants x = 1000 - 50 - 100 = 850... mirrored.
    const C = { x: 1000, y: 0, w: 100, h: 50 },
      D = { x: 1150, y: 0, w: 100, h: 50 }
    const before = snapMove({ x: 848, y: 10, w: 100, h: 30 }, [C, D], big, 5)
    expect(before.dx).toBe(2)
    expect(before.guides.some((g) => g.kind === 'gap' && g.segments[1][0] === 1100)).toBe(true)
    // Vertical gaps report on the y axis, shifted by the x snap.
    const V1 = { x: 0, y: 0, w: 50, h: 100 },
      V2 = { x: 0, y: 150, w: 50, h: 100 }
    const down = snapMove({ x: 20, y: 302, w: 30, h: 100 }, [V1, V2], big, 5)
    expect(down.dy).toBe(-2)
    expect(down.guides.some((g) => g.kind === 'gap' && g.axis === 'y')).toBe(true)
  })

  test('touching or overlapping neighbours never form a gap', () => {
    const A = { x: 0, y: 0, w: 100, h: 50 },
      B = { x: 100, y: 0, w: 100, h: 50 }
    const r = snapMove({ x: 2000, y: 10, w: 100, h: 30 }, [A, B], { width: 5000, height: 5000 }, 5)
    expect(r.guides.filter((g) => g.kind === 'gap')).toEqual([])
    const C = { x: 1000, y: 0, w: 100, h: 50 },
      D = { x: 1100, y: 0, w: 100, h: 50 }
    expect(
      snapMove({ x: 500, y: 10, w: 100, h: 30 }, [C, D], { width: 5000, height: 5000 }, 5).guides.filter(
        (g) => g.kind === 'gap',
      ),
    ).toEqual([])
    // Neighbours too close to center between.
    const E = { x: 0, y: 0, w: 100, h: 50 },
      F = { x: 150, y: 0, w: 100, h: 50 }
    const squeezed = snapMove({ x: 98, y: 10, w: 60, h: 30 }, [E, F], { width: 5000, height: 5000 }, 5)
    expect(squeezed.guides.filter((g) => g.kind === 'gap')).toEqual([])
  })

  test('gap positions farther than the threshold are not candidates', () => {
    const big = { width: 5000, height: 5000 }
    const L = { x: 0, y: 0, w: 100, h: 50 },
      R = { x: 400, y: 0, w: 100, h: 50 }
    // Centered between L and R would be x = 200; continuing L's spacing with M would be x = 250.
    const M = { x: -150, y: 0, w: 100, h: 50 }
    const N = { x: 550, y: 0, w: 100, h: 50 }
    const r = snapMove({ x: 140, y: 3000, w: 100, h: 30 }, [M, L, R, N], big, 5)
    expect(r.dx).toBe(0)
    const near = snapMove({ x: 140, y: 10, w: 100, h: 30 }, [M, L, R, N], big, 5)
    expect(near.guides.filter((g) => g.kind === 'gap')).toEqual([])
  })

  test('a zero-width box emits one guide per position', () => {
    const g = matchingGuides({ x: 500, y: 100, w: 0, h: 10 }, [], slide)
    expect(lines(g, 'x')).toEqual([500])
  })

  test('matchingGuides deduplicates lines at the same position', () => {
    const g = matchingGuides({ x: 0, y: 0, w: 100, h: 100 }, [{ x: 0, y: 200, w: 100, h: 50 }], slide)
    const xs = lines(g, 'x')
    expect(xs.filter((x) => x === 0)).toHaveLength(1)
    expect(g.find((x) => x.kind === 'line' && x.axis === 'x' && x.at === 0)).toMatchObject({
      from: 0,
      to: 500,
    })
  })

  test('snapValue picks the closest target within the threshold', () => {
    expect(snapValue(10, [0, 12, 9], 5)).toEqual({ v: 9, snapped: true })
    expect(snapValue(10, [100], 5)).toEqual({ v: 10, snapped: false })
  })

  test('snapLines lists slide and object edges and centers', () => {
    expect(snapLines([{ x: 10, y: 20, w: 30, h: 40 }], slide)).toEqual({
      x: [0, 500, 1000, 10, 25, 40],
      y: [0, 250, 500, 20, 40, 60],
    })
  })

  test('snapResize snaps the moving edges of unrotated boxes only', () => {
    const others = [{ x: 600, y: 300, w: 100, h: 100 }]
    const se = snapResize(box(100, 100, 497, 197), 'se', others, slide, 5)
    expect(se.box).toEqual(box(100, 100, 500, 200))
    expect(se.guides.length).toBeGreaterThan(0)
    const nw = snapResize(box(603, 302, 100, 100), 'nw', others, slide, 5)
    expect(nw.box).toEqual(box(600, 300, 103, 102))
    // A tiny box never collapses below 1.
    expect(snapResize(box(0, 0, 2, 2), 'e', [], slide, 5).box.w).toBe(1)
    const rotated = box(0, 0, 10, 10, 15)
    expect(snapResize(rotated, 'e', others, slide, 5)).toEqual({ box: rotated, guides: [] })
  })
})

describe('align and distribute', () => {
  const ref = { x: 0, y: 0, w: 100, h: 100 }
  const u = { x: 10, y: 20, w: 30, h: 40 }
  test('alignOffsets for each mode', () => {
    expect(alignOffsets([u], 'left', ref)).toEqual([{ x: -10, y: 0 }])
    expect(alignOffsets([u], 'center', ref)).toEqual([{ x: 25, y: 0 }])
    expect(alignOffsets([u], 'right', ref)).toEqual([{ x: 60, y: 0 }])
    expect(alignOffsets([u], 'top', ref)).toEqual([{ x: 0, y: -20 }])
    expect(alignOffsets([u], 'middle', ref)).toEqual([{ x: 0, y: 10 }])
    expect(alignOffsets([u], 'bottom', ref)).toEqual([{ x: 0, y: 40 }])
  })

  test('distributeOffsets keeps the ends and equalizes gaps on either axis', () => {
    expect(distributeOffsets([u, u], 'x')).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ])
    const rects = [
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 100, y: 100, w: 10, h: 10 },
      { x: 20, y: 30, w: 10, h: 10 },
    ]
    expect(distributeOffsets(rects, 'x')).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 30, y: 0 },
    ])
    expect(distributeOffsets(rects, 'y')).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 20 },
    ])
    // Ties keep their original order.
    const tie = distributeOffsets(
      [
        { x: 0, y: 0, w: 10, h: 10 },
        { x: 0, y: 0, w: 10, h: 10 },
        { x: 100, y: 0, w: 10, h: 10 },
      ],
      'x',
    )
    expect(tie.map((d) => d.x)).toEqual([0, 50, 0])
  })
})

describe('crop', () => {
  const none = { l: 0, t: 0, r: 0, b: 0 }
  test('each edge trims the image and shrinks the box on that side', () => {
    const b = box(100, 100, 200, 100)
    const l = cropEdge(b, none, 'l', 50)
    expect(l.crop).toEqual({ ...none, l: 0.25 })
    closeBox(l.box, box(150, 100, 150, 100))
    const r = cropEdge(b, none, 'r', 50)
    closeBox(r.box, box(100, 100, 150, 100))
    const t = cropEdge(b, none, 't', 25)
    expect(t.crop.t).toBe(0.25)
    closeBox(t.box, box(100, 125, 200, 75))
    const bt = cropEdge(b, none, 'b', 25)
    closeBox(bt.box, box(100, 100, 200, 75))
  })

  test('crop never goes negative or leaves less than 2% visible', () => {
    const b = box(0, 0, 100, 100)
    const out = cropEdge(b, none, 'l', -50)
    expect(out.crop.l).toBe(0)
    expect(out.box).toEqual(b)
    const most = cropEdge(b, { ...none, r: 0.5 }, 'l', 1000)
    expect(most.crop.l).toBeCloseTo(0.48)
    const tb = cropEdge(b, { ...none, b: 0.5 }, 't', 1000)
    expect(tb.crop.t).toBeCloseTo(0.48)
    const bb = cropEdge(b, { ...none, t: 0.5 }, 'b', 1000)
    expect(bb.crop.b).toBeCloseTo(0.48)
    const rr = cropEdge(b, { ...none, l: 0.5 }, 'r', 1000)
    expect(rr.crop.r).toBeCloseTo(0.48)
    // Uncropping restores the trimmed part.
    const back = cropEdge(l2(), { ...none, l: 0.25 }, 'l', -50)
    expect(back.crop.l).toBeCloseTo(0)
    closeBox(back.box, box(100, 100, 200, 100))
    function l2() {
      return box(150, 100, 150, 100)
    }
  })

  test('cropping a rotated image keeps the opposite edge fixed', () => {
    const b = box(0, 0, 200, 100, 90)
    const keep = fromLocal(b, { x: 200, y: 50 })
    const r = cropEdge(b, none, 'l', 50)
    const after = fromLocal(r.box, { x: r.box.w, y: 50 })
    expect(after.x).toBeCloseTo(keep.x)
    expect(after.y).toBeCloseTo(keep.y)
  })
})
