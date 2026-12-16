// Slides editor invariants (in-memory, deterministic IDs): transforms and their inverses, snapping,
// grouping, ordering, duplication, theme inheritance, animation timeline, presenting, find/replace,
// clipboard, comments anchors, version diff and v1 migration.
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { fixtures } from '../fixtures'
import { blankSlides, defaultTheme } from '../model/defaults'
import { migrateSlides } from '../model/migrate'
import { applyOps, set, type Op } from '../model/ops'
import type { Slide, SlideObject, SlidesFile } from '../model/v2'
import { inspect } from '../model/validate'
import { badgeCounts, captureTarget, resolveTarget } from './anchors'
import { copyObjects, copySlides, FRAGMENT_MIME, parseFragment, planPaste } from './clipboard'
import { diffSlides } from './diff'
import {
  addAnimation,
  applyLayout,
  applyTheme,
  deleteObjects,
  deleteSlides,
  duplicateObjects,
  duplicateSlides,
  groupObjects,
  insertObjects,
  insertSlide,
  layoutTarget,
  moveSlides,
  orderObjects,
  propagateTemplateGeometry,
  resetLayout,
  setGeometry,
  setParagraphs,
  slideTarget,
  targetScene,
  ungroupObjects,
  withDerived,
  alignObjects,
  distributeObjects,
} from './edits'
import { sceneToSvg } from './export'
import { findMatches, replaceMatches } from './find'
import { boundsOf, boxOf, center, corners, fromLocal, type Box } from './geometry'
import { makeConnector, makeShape, makeTextBox } from './Insert'
import { audienceFrame, navigate, nextPreview, startPresenting, type PresentState } from './present'
import { buildScene, overflowIssues, type Scene } from './scene'
import { deterministicIds, mockSession } from './testkit'
import { layoutText, shrinkToFit } from './text'
import { themePresets } from './Theme'
import { finalFrame, frameAt, schedule } from './timeline'
import {
  fitArea,
  fitZoom,
  objectToScreen,
  resizeBox,
  rotateBoxes,
  scaleBoxes,
  selectionBounds,
  screenToObject,
  screenToSlide,
  slideToScreen,
  snapMove,
  viewport,
  zoomAbout,
} from './transforms'

let restore: () => void
beforeEach(() => {
  restore = deterministicIds()
})
afterEach(() => restore())

const near = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps)
const apply = (f: SlidesFile, ops: Op[]) => applyOps(f, ops).root
const valid = (f: SlidesFile) => {
  const r = inspect(f, 'slides')
  if (r.status !== 'ok') throw new Error('Invalid slides file: ' + JSON.stringify(r))
  return f
}
const rect = (
  o: SlideObject,
  x: number,
  y: number,
  w: number,
  h: number,
  rotation = 0,
): SlideObject => ({ ...o, x, y, w, h, rotation })

/** A deck with one blank-layout slide holding three shapes. */
function shapesDeck() {
  const f = blankSlides()
  const s = f.slides[0]
  const a = rect(makeShape('rect', f.size), 100, 100, 200, 100)
  const b = rect(makeShape('ellipse', f.size), 500, 300, 100, 100, 30)
  const c = rect(makeShape('rect', f.size), 900, 600, 300, 150)
  const slide: Slide = { ...s, layout: 'layout-blank', objects: [a, b, c] }
  return { file: valid({ ...f, slides: [slide] }), a, b, c }
}

/* ───────────────────────── Transforms ───────────────────────── */

describe('transforms', () => {
  const zooms = [0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.37, 2, 4]
  const rotations = [0, 15, 45, 90, 137, 180, 270, 359.5]
  const points = [
    { x: 0, y: 0 },
    { x: 123.4, y: 567.8 },
    { x: -40, y: 2000 },
    { x: 1919, y: 1079 },
  ]

  test('screen ↔ slide mapping are inverses at every zoom, origin and pan', () => {
    for (const z of zooms)
      for (const [ox, oy, px, py] of [
        [0, 0, 0, 0],
        [212, 64, -30, 18.5],
      ]) {
        const v = viewport(z, ox, oy, px, py)
        for (const p of points) {
          const s = slideToScreen(v, p)
          const back = screenToSlide(v, s)
          near(back.x, p.x)
          near(back.y, p.y)
          const q = screenToSlide(v, p)
          const again = slideToScreen(v, q)
          near(again.x, p.x)
          near(again.y, p.y)
        }
      }
  })

  test('screen ↔ object-local mapping are inverses across zoom and rotation', () => {
    for (const z of zooms)
      for (const r of rotations) {
        const v = viewport(z, 30, 50)
        const box: Box = { x: 300, y: 200, w: 400, h: 150, rotation: r }
        for (const p of points) {
          const local = screenToObject(v, box, p)
          const s = objectToScreen(v, box, local)
          near(s.x, p.x, 1e-6)
          near(s.y, p.y, 1e-6)
        }
        // The rotated box's corners map to the local frame's corners.
        const cs = corners(box)
        const local = cs.map((c) => screenToObject(v, box, slideToScreen(v, c)))
        near(local[0].x, 0, 1e-6)
        near(local[0].y, 0, 1e-6)
        near(local[2].x, box.w, 1e-6)
        near(local[2].y, box.h, 1e-6)
      }
  })

  test('zooming about a point keeps the slide point under the pointer', () => {
    const v = viewport(0.5, 100, 40, 12, -8)
    const at = { x: 640, y: 360 }
    const before = screenToSlide(v, at)
    for (const z of zooms) {
      const after = screenToSlide(zoomAbout(v, z, at), at)
      near(after.x, before.x)
      near(after.y, before.y)
    }
  })

  test('fit zoom measures the work area with its scrollbars, so it is the same whether or not they show', () => {
    const slide = { width: 1920, height: 1080 }
    const SCROLLBAR = 15
    for (const [w, h] of [
      [1180, 640],
      [700, 900],
      [2400, 600],
      [361, 203],
    ]) {
      const plain = fitArea({ offsetWidth: w, offsetHeight: h, clientWidth: w, clientHeight: h })!
      // Scrollbars from a stage still at a previous, larger zoom take room from the client box only.
      const scrolled = fitArea({
        offsetWidth: w,
        offsetHeight: h,
        clientWidth: w - SCROLLBAR,
        clientHeight: h - SCROLLBAR,
      })!
      expect(scrolled).toEqual(plain)
      const z = fitZoom(slide, plain, 32)
      // The fitted stage plus the work area's 16px CSS padding fits even if a scrollbar shows
      // (objects on the pasteboard can still overflow and add one).
      expect(slide.width * z + 2 * 16).toBeLessThanOrEqual(w - SCROLLBAR)
      expect(slide.height * z + 2 * 16).toBeLessThanOrEqual(h - SCROLLBAR)
      // It fills one dimension up to the margin.
      expect(Math.max((slide.width * z) / (w - 64), (slide.height * z) / (h - 64))).toBeCloseTo(1, 6)
    }
    expect(fitArea({ offsetWidth: 0, offsetHeight: 0, clientWidth: 0, clientHeight: 0 })).toBeNull()
  })

  test('resizing a rotated box keeps the opposite corner fixed in slide space', () => {
    for (const r of rotations) {
      const start: Box = { x: 400, y: 300, w: 300, h: 200, rotation: r }
      const anchor = corners(start)[0] // nw stays put when dragging se
      const pointer = fromLocal(start, { x: 420, y: 260 })
      const out = resizeBox(start, 'se', pointer)
      near(out.w, 420, 1e-6)
      near(out.h, 260, 1e-6)
      const nw = corners(out)[0]
      near(nw.x, anchor.x, 1e-6)
      near(nw.y, anchor.y, 1e-6)
    }
  })

  test('keep-aspect and from-center resize', () => {
    const start: Box = { x: 0, y: 0, w: 200, h: 100, rotation: 0 }
    const a = resizeBox(start, 'se', { x: 400, y: 120 }, { keepAspect: true })
    expect(a.w / a.h).toBeCloseTo(2)
    const c = resizeBox(start, 'e', { x: 300, y: 50 }, { fromCenter: true })
    near(center(c).x, center(start).x)
    near(c.w, 400)
  })
})

/* ───────────────────────── Snapping ───────────────────────── */

describe('snapping', () => {
  const slide = { width: 1920, height: 1080 }

  test('snaps to object edges and the slide center with guides', () => {
    const others = [{ x: 100, y: 100, w: 200, h: 100 }]
    const r = snapMove({ x: 303, y: 400, w: 100, h: 50 }, others, slide, 6)
    expect(r.dx).toBe(-3) // left edge meets the other object's right edge
    expect(r.guides.some((g) => g.kind === 'line' && g.axis === 'x' && g.at === 300)).toBe(true)
    const c = snapMove({ x: 907, y: 700, w: 100, h: 50 }, [], slide, 6)
    expect(c.dx).toBe(3) // center 957 → 960
  })

  test('does not snap beyond the threshold', () => {
    const r = snapMove({ x: 320, y: 400, w: 100, h: 50 }, [{ x: 100, y: 100, w: 200, h: 100 }], slide, 6)
    expect(r.dx).toBe(0)
    expect(r.dy).toBe(0)
  })

  test('equal gaps: centered between two neighbours', () => {
    const others = [
      { x: 100, y: 500, w: 200, h: 100 },
      { x: 700, y: 500, w: 200, h: 100 },
    ]
    // Free space 300…700 for a 100-wide box → 450 centers it with 150 gaps.
    const r = snapMove({ x: 446, y: 520, w: 100, h: 60 }, others, slide, 6)
    expect(r.dx).toBe(4)
    const gap = r.guides.find((g) => g.kind === 'gap')
    expect(gap && gap.kind === 'gap' && gap.segments).toEqual([
      [300, 450],
      [550, 700],
    ])
  })

  test('equal gaps: continues the spacing of the two objects before', () => {
    const others = [
      { x: 100, y: 500, w: 100, h: 100 },
      { x: 280, y: 500, w: 100, h: 100 },
    ]
    // Spacing 80 → next object at 460.
    const r = snapMove({ x: 1463, y: 520, w: 100, h: 60 }, others, slide, 6)
    expect(r.dx).toBe(0)
    const s = snapMove({ x: 463, y: 520, w: 100, h: 60 }, others, slide, 6)
    expect(s.dx).toBe(-3)
    expect(s.guides.some((g) => g.kind === 'gap')).toBe(true)
  })
})

/* ───────────────────────── Grouping, ordering, duplication ───────────────────────── */

describe('grouping', () => {
  const boxes = (s: Scene) => Object.fromEntries(s.objects.map((o) => [o.id, boxOf(o)]))

  test('group and ungroup preserve every object’s geometry', () => {
    const { file, a, c } = shapesDeck()
    const t = slideTarget(file.slides[0])
    const before = boxes(targetScene(file, t))
    const g = groupObjects(t, [a.id, c.id])
    expect(g.group).toBeTruthy()
    const grouped = valid(apply(file, g.ops))
    expect(boxes(targetScene(grouped, slideTarget(grouped.slides[0])))).toEqual(before)
    // Members are contiguous in z-order.
    const order = grouped.slides[0].objects.map((o) => o.id)
    expect(Math.abs(order.indexOf(a.id) - order.indexOf(c.id))).toBe(1)
    const un = apply(grouped, ungroupObjects(slideTarget(grouped.slides[0]), [a.id]))
    expect(un.slides[0].objects.every((o) => !o.group)).toBe(true)
    expect(boxes(targetScene(un, slideTarget(un.slides[0])))).toEqual(before)
  })

  test('scaling a group maps its bounds exactly and keeps relative layout', () => {
    const members: Box[] = [
      { x: 100, y: 100, w: 200, h: 100, rotation: 0 },
      { x: 400, y: 300, w: 100, h: 50, rotation: 90 },
    ]
    const from = selectionBounds(members)!
    expect(from).toEqual({ x: 100, y: 100, w: 375, h: 275 })
    const to = { x: 200, y: 50, w: 800, h: 550 }
    const out = scaleBoxes(members, from, to)
    const u = out.map(boundsOf)
    near(Math.min(...u.map((r) => r.x)), to.x)
    near(Math.min(...u.map((r) => r.y)), to.y)
    near(Math.max(...u.map((r) => r.x + r.w)), to.x + to.w)
    near(Math.max(...u.map((r) => r.y + r.h)), to.y + to.h)
  })

  test('rotating a group keeps distances between members', () => {
    const members: Box[] = [
      { x: 100, y: 100, w: 200, h: 100, rotation: 0 },
      { x: 600, y: 400, w: 100, h: 100, rotation: 20 },
    ]
    const pivot = { x: 400, y: 300 }
    const d0 = Math.hypot(
      center(members[0]).x - center(members[1]).x,
      center(members[0]).y - center(members[1]).y,
    )
    const out = rotateBoxes(members, pivot, 73)
    const d1 = Math.hypot(center(out[0]).x - center(out[1]).x, center(out[0]).y - center(out[1]).y)
    near(d0, d1, 1e-9)
    expect(out[1].rotation).toBeCloseTo(93)
  })

  test('align and distribute move whole units', () => {
    const { file, a, b, c } = shapesDeck()
    const t = slideTarget(file.slides[0])
    const scene = targetScene(file, t)
    const left = apply(file, alignObjects(t, scene, [a.id, c.id], 'left'))
    expect(left.slides[0].objects.find((o) => o.id === c.id)!.x).toBe(100)
    const spread = apply(file, distributeObjects(t, scene, [a.id, b.id, c.id], 'x'))
    const sc = targetScene(spread, slideTarget(spread.slides[0]))
    const r = [a, b, c].map((o) => boundsOf(boxOf(sc.objects.find((x) => x.id === o.id)!)))
    near(r[1].x - (r[0].x + r[0].w), r[2].x - (r[1].x + r[1].w), 0.02)
  })
})

describe('ordering preserves identity', () => {
  test('moving slides only reorders; every slide keeps its ID and content', () => {
    let f = blankSlides()
    for (let i = 0; i < 4; i++) f = apply(f, insertSlide(f, f.slides[f.slides.length - 1].id).ops)
    const before = f.slides.map((s) => s.id)
    const ops = moveSlides(f, [before[3], before[4]], 1)
    expect(ops.every((o) => o.t === 'mov')).toBe(true)
    const g = valid(apply(f, ops))
    expect(g.slides.map((s) => s.id)).toEqual([before[0], before[3], before[4], before[1], before[2]])
    for (const s of f.slides) expect(g.slides.find((x) => x.id === s.id)).toEqual(s)
  })

  test('z-order moves keep object identity and groups move as blocks', () => {
    const { file, a, b, c } = shapesDeck()
    const t = slideTarget(file.slides[0])
    const front = apply(file, orderObjects(t, [a.id], 'front'))
    expect(front.slides[0].objects.map((o) => o.id)).toEqual([b.id, c.id, a.id])
    expect(front.slides[0].objects.find((o) => o.id === a.id)).toEqual(a)
    const grouped = apply(file, groupObjects(t, [a.id, b.id]).ops)
    const t2 = slideTarget(grouped.slides[0])
    const fwd = apply(grouped, orderObjects(t2, [a.id], 'forward'))
    expect(fwd.slides[0].objects.map((o) => o.id)).toEqual([c.id, a.id, b.id])
  })
})

describe('duplicate and paste produce fresh IDs', () => {
  test('duplicated objects get fresh IDs, remapped groups and connectors', () => {
    const { file, a, b, c } = shapesDeck()
    let f = apply(file, groupObjects(slideTarget(file.slides[0]), [a.id, b.id]).ops)
    const sc = targetScene(f, slideTarget(f.slides[0]))
    const conn = makeConnector(
      sc.objects.find((o) => o.id === a.id)!,
      sc.objects.find((o) => o.id === b.id)!,
    )
    conn.line = { ...conn.line!, from: a.id, to: b.id }
    f = apply(f, insertObjects(slideTarget(f.slides[0]), [conn]))
    const t = slideTarget(f.slides[0])
    const d = duplicateObjects(t, [a.id, conn.id])
    const g = valid(apply(f, d.ops))
    const ids = g.slides[0].objects.map((o) => o.id)
    expect(new Set(ids).size).toBe(ids.length)
    const copies = g.slides[0].objects.filter((o) => d.ids.includes(o.id))
    expect(copies).toHaveLength(3) // a's group pulls in b, plus the connector
    for (const o of copies) expect([a.id, b.id, c.id, conn.id]).not.toContain(o.id)
    const groupA = g.slides[0].objects.find((o) => o.id === a.id)!.group
    expect(new Set(copies.filter((o) => !o.line).map((o) => o.group)).size).toBe(1)
    expect(copies.find((o) => !o.line)!.group).not.toBe(groupA)
    const copyConn = copies.find((o) => o.line)!
    expect(d.ids).toContain(copyConn.line!.from)
    expect(d.ids).toContain(copyConn.line!.to)
  })

  test('duplicated slides get fresh slide, object and animation IDs', () => {
    const { file, a } = shapesDeck()
    const s = file.slides[0]
    const withAnim = apply(
      file,
      addAnimation(s, {
        object: a.id,
        kind: 'entrance',
        effect: 'fade',
        trigger: 'click',
        delay: 0,
        duration: 500,
      }).ops,
    )
    const r = duplicateSlides(withAnim, [s.id])
    const g = valid(apply(withAnim, r.ops))
    const copy = g.slides.find((x) => x.id === r.ids[0])!
    expect(copy.id).not.toBe(s.id)
    expect(copy.objects.map((o) => o.id).some((id) => s.objects.some((o) => o.id === id))).toBe(false)
    expect(copy.animations[0].id).not.toBe(withAnim.slides[0].animations[0].id)
    expect(copy.objects.some((o) => o.id === copy.animations[0].object)).toBe(true)
  })

  test('pasting copied objects back onto their slide gets fresh IDs and an offset', () => {
    const { file, a } = shapesDeck()
    const labelled = {
      ...a,
      text: { ...makeTextBox(file.size).text!, paragraphs: [{ runs: [{ text: 'Label & more' }] }] },
    }
    expect(copyObjects([labelled]).text).toBe('Label & more')
    expect(copyObjects([labelled]).html).toContain('Label &amp; more')
    const payload = copyObjects([a], { item: 'x', kind: 'slides', name: 'Deck', head: 1 })
    const fragment = JSON.stringify(payload.fragment)
    const plan = planPaste(file, { fragment }, { slide: file.slides[0], offset: 20 })
    expect(plan.kind).toBe('objects')
    if (plan.kind !== 'objects') return
    expect(plan.objects[0].id).not.toBe(a.id)
    expect(plan.objects[0].x).toBe(a.x + 20)
  })
})

/* ───────────────────────── Clipboard ───────────────────────── */

describe('clipboard', () => {
  test('copied slides paste as slides from the filmstrip and validate', () => {
    const { file } = shapesDeck()
    const p = copySlides(file, [file.slides[0].id])
    const parsed = parseFragment(JSON.stringify(p.fragment))
    expect(parsed?.slides).toHaveLength(1)
    const plan = planPaste(file, { fragment: JSON.stringify(p.fragment) }, { preferSlides: true })
    expect(plan.kind).toBe('slides')
  })

  test('malformed fragments are rejected; text and HTML become a text box; images get guidance', () => {
    const { file } = shapesDeck()
    expect(parseFragment('not json')).toBeNull()
    expect(parseFragment('{"v":2}')).toBeNull()
    // Invalid objects are dropped rather than pasted.
    expect(parseFragment('{"v":1,"objects":[{"id":"bad id!"}]}')?.objects ?? []).toEqual([])
    const t = planPaste(file, { text: 'Hello\nworld' }, { slide: file.slides[0] })
    expect(t.kind === 'objects' && t.objects[0].text?.paragraphs.length).toBe(2)
    const h = planPaste(file, { html: '<p>One</p><p>Two</p>' }, { slide: file.slides[0] })
    expect(h.kind).toBe('objects')
    const i = planPaste(file, { images: 1 }, { slide: file.slides[0] })
    expect(i.kind).toBe('image')
    expect(FRAGMENT_MIME).toMatch(/fragment/)
  })

  test('a sheet range fragment pastes as an editable table', () => {
    const { file } = shapesDeck()
    const rows = [
      ['Region', 'Total'],
      ['North', '12'],
    ].map((r) => r.map((display) => ({ display })))
    const fragment = JSON.stringify({ v: 1, cells: { rows } })
    const plan = planPaste(file, { fragment }, { slide: file.slides[0] })
    expect(plan.kind === 'objects' && plan.objects[0].type).toBe('table')
  })
})

/* ───────────────────────── Theme and layouts ───────────────────────── */

describe('theme and layouts', () => {
  test('applying a theme keeps explicit overrides and restyles inherited values', () => {
    const f = blankSlides()
    const s = f.slides[0]
    const title = s.objects.find((o) => o.placeholder === 'title')!
    const sub = s.objects.find((o) => o.placeholder === 'subtitle')!
    let g = apply(f, [
      ...setParagraphs(slideTarget(s), title.id, [{ runs: [{ text: 'Plain title' }] }]),
      ...setParagraphs(slideTarget(s), sub.id, [
        { runs: [{ text: 'Custom', color: '#123456', font: 'Georgia' }] },
      ]),
    ])
    const midnight = themePresets().find((t) => t.name === 'Midnight')!
    g = valid(apply(g, applyTheme(g, midnight)))
    const scene = buildScene(g, g.slides[0], 'edit')
    const runOf = (id: string) => scene.objects.find((o) => o.id === id)!.text!.paragraphs[0].runs[0]
    expect(runOf(sub.id).color).toBe('#123456')
    expect(runOf(sub.id).font).toBe('Georgia')
    expect(runOf(title.id).color.toLowerCase()).toBe(midnight.colors.heading.toLowerCase())
    expect(runOf(title.id).font).toBe(midnight.fonts.heading)
    expect(scene.background.toLowerCase()).toBe(midnight.colors.background.toLowerCase())
  })

  test('changing layout keeps text; reset layout restores placeholder geometry but keeps text', () => {
    let f = blankSlides()
    const s = f.slides[0]
    const title = s.objects.find((o) => o.placeholder === 'title')!
    f = apply(
      f,
      setParagraphs(slideTarget(s), title.id, [
        { runs: [{ text: 'Quarterly review', bold: true, size: 99 }] },
      ]),
    )
    f = valid(apply(f, applyLayout(f, s.id, 'layout-title-body')))
    const t2 = f.slides[0].objects.find((o) => o.placeholder === 'title')!
    expect(t2.text!.paragraphs[0].runs[0].text).toBe('Quarterly review')
    f = apply(f, setGeometry(slideTarget(f.slides[0]), { [t2.id]: { x: 999, y: 10 } }))
    f = valid(apply(f, resetLayout(f, s.id)))
    const t3 = f.slides[0].objects.find((o) => o.placeholder === 'title')!
    const tpl = f.layouts
      .find((l) => l.id === 'layout-title-body')!
      .objects.find((o) => o.placeholder === 'title')!
    expect([t3.x, t3.y]).toEqual([tpl.x, tpl.y])
    expect(t3.text!.paragraphs[0].runs[0]).toMatchObject({ text: 'Quarterly review', bold: true })
    expect(t3.text!.paragraphs[0].runs[0].size).toBeUndefined()
  })

  test('editing a layout moves unmoved placeholders on slides that use it', () => {
    let f = blankSlides()
    f = apply(f, insertSlide(f, f.slides[0].id, 'layout-title-body').ops)
    f = apply(f, insertSlide(f, f.slides[1].id, 'layout-title-body').ops)
    const moved = f.slides[2].objects.find((o) => o.placeholder === 'title')!
    f = apply(f, setGeometry(slideTarget(f.slides[2]), { [moved.id]: { x: 500 } }))
    const layout = f.layouts.find((l) => l.id === 'layout-title-body')!
    const tpl = layout.objects.find((o) => o.placeholder === 'title')!
    const after = apply(f, setGeometry(layoutTarget(layout), { [tpl.id]: { y: 40 } }))
    const g = apply(after, propagateTemplateGeometry(f, after, layout.id))
    expect(g.slides[1].objects.find((o) => o.placeholder === 'title')!.y).toBe(40)
    expect(g.slides[2].objects.find((o) => o.placeholder === 'title')!.y).toBe(moved.y)
  })
})

/* ───────────────────────── Timeline and presenting ───────────────────────── */

describe('animation timeline', () => {
  function animatedSlide() {
    const { file, a, b, c } = shapesDeck()
    let f = file
    const add = (x: Parameters<typeof addAnimation>[1]) => {
      f = apply(f, addAnimation(f.slides[0], x).ops)
    }
    add({ object: a.id, kind: 'entrance', effect: 'fade', trigger: 'click', delay: 0, duration: 500 })
    add({
      object: b.id,
      kind: 'entrance',
      effect: 'fly',
      direction: 'left',
      trigger: 'with',
      delay: 100,
      duration: 400,
    })
    add({ object: c.id, kind: 'emphasis', effect: 'pulse', trigger: 'after', delay: 200, duration: 300 })
    add({ object: a.id, kind: 'exit', effect: 'fade', trigger: 'click', delay: 0, duration: 250 })
    return { file: valid(f), a, b, c }
  }

  test('schedules steps and times deterministically', () => {
    const { file, a, b, c } = animatedSlide()
    const s = file.slides[0]
    const one = schedule(s)
    expect(schedule(s)).toEqual(one)
    expect(one.steps).toBe(2)
    expect(one.items.map((i) => [i.object, i.group, i.start, i.end])).toEqual([
      [a.id, 1, 0, 500],
      [b.id, 1, 100, 500],
      [c.id, 1, 700, 1000],
      [a.id, 2, 0, 250],
    ])
  })

  test('frames are pure functions of slide and step', () => {
    const { file, a, b, c } = animatedSlide()
    const s = file.slides[0]
    const f0 = frameAt(s, 0)
    expect(f0.objects[a.id].state).toBe('hidden')
    expect(f0.objects[b.id].state).toBe('hidden')
    expect(f0.objects[c.id].state).toBe('visible')
    const f1 = frameAt(s, 1)
    expect(f1.objects[a.id]).toMatchObject({
      state: 'entering',
      effect: 'fade',
      start: 0,
      duration: 500,
    })
    expect(f1.objects[b.id]).toMatchObject({ state: 'entering', direction: 'left', start: 100 })
    expect(f1.objects[c.id]).toMatchObject({ state: 'emphasis', start: 700 })
    expect(f1.length).toBe(1000)
    expect(frameAt(s, 2).objects[a.id].state).toBe('exiting')
    expect(finalFrame(s).objects[a.id].state).toBe('gone')
    expect(finalFrame(s).objects[b.id].state).toBe('visible')
    expect(frameAt(s, 1)).toEqual(f1)
    expect(frameAt(s, 99)).toEqual(frameAt(s, 2))
  })

  test('deleting an object removes its animations', () => {
    const { file, a } = animatedSlide()
    const t = slideTarget(file.slides[0])
    const g = valid(apply(file, deleteObjects(t, [a.id])))
    expect(g.slides[0].animations.some((x) => x.object === a.id)).toBe(false)
  })
})

describe('presenting', () => {
  function deck() {
    let f = blankSlides()
    for (let i = 0; i < 5; i++) f = apply(f, insertSlide(f, f.slides[f.slides.length - 1].id).ops)
    f = apply(f, [set(['slides', f.slides[1].id, 'skip'], true)])
    f = apply(f, [set(['slides', f.slides[0].id, 'notes'], 'SECRET NOTE')])
    return valid(f)
  }

  test('starts at the requested slide, skips skipped slides and ends with an end screen', () => {
    const f = deck()
    const s = startPresenting(f, f.slides[2].id)!
    expect(s.order).not.toContain(f.slides[1].id)
    expect(s.order[s.index]).toBe(f.slides[2].id)
    let st: PresentState | 'exit' = s
    const seen: string[] = []
    while (st !== 'exit' && !st.ended) {
      seen.push(st.order[st.index])
      st = navigate(f, st, { type: 'next' })
    }
    expect(seen).toEqual([f.slides[2].id, f.slides[3].id, f.slides[4].id, f.slides[5].id])
    expect(st !== 'exit' && st.ended).toBe(true)
    expect(navigate(f, st as PresentState, { type: 'next' })).toBe('exit')
    const back = navigate(f, st as PresentState, { type: 'prev' })
    expect(back !== 'exit' && back.order[back.index]).toBe(f.slides[5].id)
    const jump = navigate(f, s, { type: 'goto', number: 1 })
    expect(jump !== 'exit' && jump.order[jump.index]).toBe(f.slides[0].id)
  })

  test('audience data excludes notes and edit-only hints', () => {
    const f = deck()
    const frame = audienceFrame(f, f.slides[0].id, 0)!
    const json = JSON.stringify(frame)
    expect(json).not.toContain('SECRET NOTE')
    expect(json).not.toMatch(/notes/i)
    expect(json).not.toContain('Click to add')
    // Empty placeholders are not shown to the audience.
    expect(frame.scene.objects.some((o) => o.empty)).toBe(false)
    const next = nextPreview(f, startPresenting(f)!)
    expect(JSON.stringify(next)).not.toContain('SECRET NOTE')
  })

  test('a deck where every slide is skipped cannot start', () => {
    const f = blankSlides()
    const g = apply(f, [set(['slides', f.slides[0].id, 'skip'], true)])
    expect(startPresenting(g)).toBeNull()
  })
})

/* ───────────────────────── Find, anchors, diff ───────────────────────── */

describe('find and replace', () => {
  test('finds across runs, tables and notes and replaces as one op per object', () => {
    let f = blankSlides()
    const s = f.slides[0]
    const title = s.objects.find((o) => o.placeholder === 'title')!
    f = apply(
      f,
      setParagraphs(slideTarget(s), title.id, [
        { runs: [{ text: 'Rev' }, { text: 'enue', bold: true }, { text: ' and revenue' }] },
      ]),
    )
    f = apply(f, [set(['slides', s.id, 'notes'], 'Revenue grew')])
    const m = findMatches(f, 'revenue', { caseSensitive: false, wholeWord: true })
    expect(m).toHaveLength(3)
    const ops = replaceMatches(f, m, 'Sales')
    expect(ops).toHaveLength(2)
    const g = valid(apply(f, ops))
    const runs = g.slides[0].objects.find((o) => o.id === title.id)!.text!.paragraphs[0].runs
    expect(runs.map((r) => r.text).join('')).toBe('Sales and Sales')
    expect(runs[0].bold).toBeFalsy()
    expect(g.slides[0].notes).toBe('Sales grew')
    expect(findMatches(f, '(', { caseSensitive: false, wholeWord: false, regex: true })).toEqual([])
  })
})

describe('comment anchors', () => {
  test('capture, resolve and badge counts', () => {
    const { file, a } = shapesDeck()
    const t = captureTarget(file, file.slides[0].id, [a.id])!
    expect(t).toMatchObject({ v: 1, kind: 'slides', slide: file.slides[0].id, object: a.id })
    expect(resolveTarget(file, t).placed).toBe(true)
    const gone = apply(file, deleteObjects(slideTarget(file.slides[0]), [a.id]))
    expect(resolveTarget(gone, t).placed).toBe(false)
    const counts = badgeCounts([
      { target: t, active: false },
      { target: { ...t, object: undefined }, active: true },
    ])
    expect(counts.objects.get(a.id)?.count).toBe(1)
    expect(counts.slides.get(file.slides[0].id)?.active).toBe(true)
  })
})

describe('diffSlides', () => {
  test('reports added, removed, moved slides and object changes with locations', () => {
    let a = blankSlides()
    for (let i = 0; i < 3; i++) a = apply(a, insertSlide(a, a.slides[a.slides.length - 1].id).ops)
    const [s0, s1, s2, s3] = a.slides
    const title = s1.objects.find((o) => o.placeholder === 'title')!
    let b = apply(a, setParagraphs(slideTarget(s1), title.id, [{ runs: [{ text: 'New title' }] }]))
    b = apply(b, moveSlides(b, [s3.id], 0))
    b = apply(b, deleteSlides(b, [s2.id]).ops)
    const ins = insertSlide(b, s0.id)
    b = apply(b, ins.ops)
    b = apply(b, [set(['slides', s0.id, 'notes'], 'Remember the demo')])
    const d = diffSlides(a, b)
    const kinds = d.changes.map((c) => c.kind)
    expect(kinds).toContain('added')
    expect(kinds).toContain('removed')
    expect(kinds).toContain('moved')
    const text = d.changes.find((c) => c.label.endsWith('· Text'))
    expect(text?.after).toBe('New title')
    expect(text?.location).toMatchObject({ slide: s1.id, selection: { objects: [title.id] } })
    expect(
      d.changes.some((c) => c.label.includes('Speaker notes') && c.after === 'Remember the demo'),
    ).toBe(true)
    expect(d.summary).toMatch(/added/)
    expect(diffSlides(a, a)).toEqual({ summary: 'No changes', changes: [] })
  })

  test('theme changes are reported', () => {
    const a = blankSlides()
    const b = apply(a, applyTheme(a, themePresets()[1]))
    expect(diffSlides(a, b).changes.some((c) => /theme/i.test(c.label))).toBe(true)
  })
})

/* ───────────────────────── Text and migration ───────────────────────── */

describe('text layout', () => {
  const para = (text: string, size = 40) => ({
    runs: [{ text, size }],
    size,
    lineHeight: 1.2,
    spaceAfter: 0,
    indent: 0,
    align: 'left' as const,
  })

  test('wraps deterministically and shrinks to fit', () => {
    const long = para('The quick brown fox jumps over the lazy dog '.repeat(8))
    const a = layoutText([long], 600, 1)
    expect(a.lines.length).toBeGreaterThan(3)
    expect(layoutText([long], 600, 1)).toEqual(a)
    const r = shrinkToFit([long], 600, 120)
    expect(r.scale).toBeLessThan(1)
    expect(layoutText([long], 600, r.scale).height).toBeLessThanOrEqual(120 + 1e-6)
  })

  test('overflow is reported before export', () => {
    let f = blankSlides()
    const s = f.slides[0]
    const sub = s.objects.find((o) => o.placeholder === 'subtitle')!
    f = apply(
      f,
      setParagraphs(slideTarget(s), sub.id, [
        { runs: [{ text: 'Too much text for a subtitle. '.repeat(400) }] },
      ]),
    )
    expect(overflowIssues(f).some((i) => i.object === sub.id)).toBe(true)
  })
})

describe('v1 migration', () => {
  test('migrated decks validate, render in every mode and export SVG', () => {
    const f = valid(migrateSlides(fixtures.slides.existing, { file: 'deck', revision: 3 }))
    expect(f.slides).toHaveLength(9)
    for (const s of f.slides)
      for (const mode of ['edit', 'thumbnail', 'present', 'export'] as const) {
        const scene = buildScene(f, s, mode, { src: () => undefined })
        expect(scene.objects.length).toBe(s.objects.length)
        for (const o of scene.objects) {
          expect(Number.isFinite(o.x + o.y + o.w + o.h)).toBe(true)
          expect(o.h).toBeGreaterThan(0)
        }
      }
    const svg = sceneToSvg(buildScene(f, f.slides[0], 'export'))
    expect(svg.startsWith('<svg')).toBe(true)
    expect(svg).toContain('Slide 1')
    expect(svg).not.toContain('Speaker notes')
  })

  test('legacy auto-height text grows with its content and natural images follow their aspect', () => {
    const f = migrateSlides(fixtures.slides.existing, { file: 'deck', revision: 3 })
    const s = f.slides[2]
    const body = s.objects[1]
    const scene = buildScene(f, s, 'edit')
    const sb = scene.objects.find((o) => o.id === body.id)!
    expect(sb.text?.autoHeight).toBe(true)
    expect(sb.h).toBeGreaterThan(0)
    const img = s.objects.find((o) => o.image)!
    const withNatural = buildScene(f, s, 'edit', {
      natural: () => ({ width: 400, height: 400 }),
      version: 1,
    })
    const si = withNatural.objects.find((o) => o.id === img.id)!
    near(si.h, si.w, 1e-6)
    // Resizing the image ends the natural mode.
    const t = slideTarget(s)
    const ops = setGeometry(t, { [img.id]: { h: 300 } }, { resized: true })
    const g = apply(f, ops)
    expect(g.slides[2].objects.find((o) => o.id === img.id)!.image!.natural).toBeFalsy()
  })
})

/* ───────────────────────── Session: one undo step per edit ───────────────────────── */

describe('session transactions', () => {
  test('each edit is one undo step; grouped nudges merge; undo restores location', () => {
    const { file, a } = shapesDeck()
    const session = mockSession(file)
    const t = slideTarget(file.slides[0])
    const loc = { slide: file.slides[0].id, selection: { objects: [a.id] } }
    session.apply({
      ops: withDerived(file, t, setGeometry(t, { [a.id]: { x: 150 } })),
      label: 'Move',
      before: loc,
      after: loc,
    })
    for (let i = 0; i < 5; i++) {
      const tt = slideTarget(session.model.slides[0])
      const o = tt.objects.find((x) => x.id === a.id)!
      session.apply({
        ops: setGeometry(tt, { [a.id]: { x: o.x + 1 } }),
        label: 'Move',
        group: 'nudge:' + a.id,
        before: loc,
        after: loc,
      })
    }
    expect(session.steps()).toBe(2)
    expect(session.model.slides[0].objects[0].x).toBe(155)
    expect(session.undo()).toEqual(loc)
    expect(session.model.slides[0].objects[0].x).toBe(150)
    session.undo()
    expect(session.model).toEqual(file)
  })

  test('text box defaults validate', () => {
    const f = blankSlides()
    const o = makeTextBox(f.size)
    valid(apply(f, insertObjects(slideTarget(f.slides[0]), [o])))
    expect(defaultTheme().id).toBeTruthy()
  })
})

/* ───────────────────────── Stylesheet vs the app's element rules ───────────────────────── */

// The app stylesheet (packages/ui/src/tokens.css) styles bare elements globally and tests have no
// layout, so these checks pin the resets that keep those rules off slides markup.
describe('slides styles vs the app’s global element rules', () => {
  const css = readFileSync(new URL('./slides.css', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
  const rule = (selector: string) => {
    const at = css.indexOf(selector + ' {')
    expect(at, selector).toBeGreaterThanOrEqual(0)
    return css.slice(at + selector.length + 2, css.indexOf('}', at))
  }
  const E = ".editor-root[data-kind='slides']"

  test('shapes fill their object even inside buttons (`button svg` is 17px app-wide)', () => {
    const r = rule(
      ":is(.editor-root[data-kind='slides'], .sl-present, .sl-presenter-doc, .sl-print-root) .sl-shape",
    )
    expect(r).toContain('width: 100%;')
    expect(r).toContain('height: 100%;')
  })

  test('sections, forms and labelled controls drop the app’s form spacing', () => {
    for (const s of [E + ' .sl-section', E + ' .sl-notes', E + ' .sl-form'])
      expect(rule(s), s).toContain('margin: 0;')
    expect(rule(E + ' label :is(input, select, textarea)')).toContain('margin-top: 0;')
    expect(rule('.sl-presenter-doc .sl-presenter-main section, .sl-presenter-doc .sl-jump')).toContain(
      'margin: 0;',
    )
    expect(rule('.sl-print-root .sl-print-page')).toContain('margin: 0;')
  })

  test('narrow presenter windows stack the panes; measured preview boxes never grow with content', () => {
    const narrow = /@media \(max-width: 760px\) \{(.*?\}) \}/.exec(css)?.[1] ?? ''
    expect(narrow).toContain(
      '.sl-presenter-doc .sl-presenter-main { grid-template-rows: minmax(0, 3fr) minmax(0, 2fr); grid-template-columns: minmax(0, 1fr);',
    )
    expect(narrow).toContain('.sl-presenter-doc .sl-presenter-side { flex-direction: row;')
    expect(rule('.sl-presenter-doc .sl-presenter-frame')).toContain('min-height: 0;')
    expect(
      rule('.sl-presenter-doc .sl-presenter-next, .sl-presenter-doc .sl-presenter-next-frame'),
    ).toContain('min-width: 0;')
    expect(rule(E + ' .sl-layout-thumb')).toContain('min-width: 0;')
  })
})
