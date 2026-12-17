// Slide edits as ID-addressed ops: every builder is checked by applying its ops to a model and, where
// it matters, by undoing them through the inverse ops.
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { blankSlides } from '../model/defaults'
import { newId } from '../model/ids'
import { applyOps, type Op } from '../model/ops'
import type { Layout, Slide, SlideObject, SlidesFile } from '../model/v2'
import {
  addAnimation,
  alignObjects,
  applyLayout,
  applyTheme,
  cloneObjects,
  cloneSlide,
  deleteObjects,
  deleteSlides,
  derivedOps,
  distributeObjects,
  duplicateObjects,
  duplicateSlides,
  formatParagraphs,
  formatRuns,
  fromTemplate,
  groupObjects,
  insertObjects,
  insertSlide,
  instantiateLayout,
  layoutTarget,
  moveAnimation,
  moveSlides,
  moveSlidesOrder,
  nextLayout,
  nudgeObjects,
  orderObjects,
  pasteSlides,
  propagateTemplateGeometry,
  removeAnimation,
  reorderList,
  reorderOps,
  resetLayout,
  retarget,
  setGeometry,
  setParagraphs,
  setProps,
  setSkip,
  setTemplateStyle,
  shiftSlides,
  slideTarget,
  targetScene,
  ungroupObjects,
  updateAnimation,
  withDerived,
} from './edits'
import { deterministicIds } from './testkit'

let restoreIds: () => void
beforeEach(() => {
  restoreIds = deterministicIds()
})
afterEach(() => restoreIds())

const rect = (
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  extra: Partial<SlideObject> = {},
) => ({ id, type: 'shape', shape: 'rect', x, y, w, h, rotation: 0, ...extra }) as SlideObject
const textObj = (id: string, text: string, extra: Partial<SlideObject> = {}): SlideObject => ({
  id,
  type: 'text',
  x: 0,
  y: 0,
  w: 400,
  h: 100,
  rotation: 0,
  text: { paragraphs: [{ runs: text ? [{ text }] : [] }], autoHeight: false, valign: 'top' },
  ...extra,
})
const line = (
  id: string,
  from?: string,
  to?: string,
  extra: Partial<SlideObject> = {},
): SlideObject => ({
  id,
  type: 'line',
  x: 0,
  y: 0,
  w: 10,
  h: 10,
  rotation: 0,
  line: { start: 'none', end: 'arrow', ...(from ? { from } : {}), ...(to ? { to } : {}) },
  ...extra,
})

function deck(objects: SlideObject[], extra: Partial<Slide> = {}): SlidesFile {
  const f = blankSlides()
  return {
    ...f,
    slides: [{ id: 's1', layout: 'layout-blank', objects, notes: '', animations: [], ...extra }],
  }
}
const apply = <T>(f: T, ops: Op[]) => applyOps(f, ops).root
const slide0 = (f: SlidesFile) => f.slides[0]
const obj = (f: SlidesFile, id: string, s = 0) => f.slides[s].objects.find((o) => o.id === id)!
const ids = (f: SlidesFile, s = 0) => f.slides[s].objects.map((o) => o.id)
const t0 = (f: SlidesFile) => slideTarget(slide0(f))

/** Apply ops, then their inverse, and check the model returns to where it started. */
function roundTrip(f: SlidesFile, ops: Op[]) {
  const r = applyOps(f, ops)
  expect(r.skipped).toEqual([])
  expect(applyOps(r.root, r.inverse).root).toEqual(f)
  return r.root
}

describe('targets', () => {
  test('retarget re-reads slides and layouts from a newer model, or undefined when gone', () => {
    const f = deck([rect('a', 0, 0, 10, 10)])
    const next = apply(f, setGeometry(t0(f), { a: { x: 50 } }))
    expect(retarget(next, t0(f))!.objects[0].x).toBe(50)
    expect(retarget({ ...next, slides: [{ ...next.slides[0], id: 'other' }] }, t0(f))).toBeUndefined()
    const lt = layoutTarget(f.layouts[0])
    expect(retarget(f, lt)!.layout).toBe(f.layouts[0])
    expect(retarget({ ...f, layouts: [] }, lt)).toBeUndefined()
  })

  test('targetScene builds a layout as a slide for master editing', () => {
    const f = blankSlides()
    const scene = targetScene(f, layoutTarget(f.layouts[0]))
    expect(scene.slide).toBe(f.layouts[0].id)
    expect(scene.objects.map((o) => o.placeholder)).toEqual(['title', 'subtitle'])
  })
})

describe('object properties and geometry', () => {
  test('setProps skips unknown objects, the id key and unchanged values; undefined removes a key', () => {
    const f = deck([rect('a', 0, 0, 10, 10, { fill: '#ff0000', opacity: 0.5 })])
    expect(setProps(t0(f), 'zzz', { fill: '#000000' })).toEqual([])
    const ops = setProps(t0(f), 'a', { id: 'b', fill: '#ff0000', opacity: undefined, name: 'Box' })
    expect(ops.map((o) => (o as { p: string[] }).p.at(-1))).toEqual(['opacity', 'name'])
    const next = roundTrip(f, ops)
    expect(obj(next, 'a')).not.toHaveProperty('opacity')
    expect(obj(next, 'a').name).toBe('Box')
  })

  test('setGeometry rounds, normalizes rotation, clamps size and skips unchanged values', () => {
    const f = deck([rect('a', 10, 10, 100, 100)])
    expect(setGeometry(t0(f), { zzz: { x: 1 }, a: { x: 10, y: 10.001 } })).toEqual([])
    const next = roundTrip(f, setGeometry(t0(f), { a: { x: 1.234, w: -5, h: 20.555, rotation: -30 } }))
    expect(obj(next, 'a')).toMatchObject({ x: 1.23, w: 0, h: 20.56, rotation: 330 })
    expect(obj(apply(f, setGeometry(t0(f), { a: { rotation: 725 } })), 'a').rotation).toBe(5)
  })

  test('resizing ends natural image sizing and automatic text height, but small or move-only edits do not', () => {
    const img: SlideObject = {
      ...rect('img', 0, 0, 100, 75),
      type: 'image',
      shape: undefined,
      image: {
        item: '00000000-0000-4000-8000-000000000001',
        crop: { l: 0, t: 0, r: 0, b: 0 },
        mask: 'none',
        natural: true,
      },
    }
    const txt = textObj('t', 'Hi', {
      text: { paragraphs: [{ runs: [{ text: 'Hi' }] }], autoHeight: true, valign: 'top' },
    })
    const f = deck([img, txt])
    const ops = setGeometry(t0(f), { img: { w: 200 }, t: { h: 300 } }, { resized: true })
    const next = apply(f, ops)
    expect(obj(next, 'img').image!.natural).toBe(false)
    expect(obj(next, 't').text!.autoHeight).toBe(false)
    // A sub-pixel height change, a move, or no resize flag keep the automatic sizing.
    const small = apply(f, setGeometry(t0(f), { t: { h: 100.3 }, img: { x: 5 } }, { resized: true }))
    expect(obj(small, 't').text!.autoHeight).toBe(true)
    expect(obj(small, 'img').image!.natural).toBe(true)
    expect(obj(apply(f, setGeometry(t0(f), { t: { h: 300 } })), 't').text!.autoHeight).toBe(true)
  })
})

describe('inserting, deleting and cloning objects', () => {
  test('insertObjects stacks on top in order, or after an explicit anchor', () => {
    const f = deck([rect('a', 0, 0, 1, 1), rect('b', 0, 0, 1, 1)])
    expect(ids(apply(f, insertObjects(t0(f), [rect('c', 0, 0, 1, 1), rect('d', 0, 0, 1, 1)])))).toEqual([
      'a',
      'b',
      'c',
      'd',
    ])
    expect(ids(apply(f, insertObjects(t0(f), [rect('c', 0, 0, 1, 1)], null)))).toEqual(['c', 'a', 'b'])
    expect(ids(apply(f, insertObjects(t0(f), [rect('c', 0, 0, 1, 1)], 'a')))).toEqual(['a', 'c', 'b'])
    const empty = deck([])
    expect(ids(apply(empty, insertObjects(t0(empty), [rect('c', 0, 0, 1, 1)])))).toEqual(['c'])
  })

  test('deleteObjects drops unknown IDs, removes animations and detaches connectors in place', () => {
    const f = deck(
      [
        rect('a', 0, 0, 100, 100),
        rect('b', 400, 300, 100, 100),
        line('l1', 'a', 'b'),
        line('l2', undefined, 'a'),
        line('free'),
        rect('c', 0, 0, 1, 1),
      ],
      {
        animations: [
          {
            id: 'an1',
            object: 'a',
            kind: 'entrance',
            effect: 'fade',
            trigger: 'click',
            delay: 0,
            duration: 500,
          },
          {
            id: 'an2',
            object: 'c',
            kind: 'entrance',
            effect: 'fade',
            trigger: 'click',
            delay: 0,
            duration: 500,
          },
        ],
      },
    )
    const scene = targetScene(f, t0(f))
    const ops = deleteObjects(t0(f), ['a', 'ghost'], scene)
    const next = roundTrip(f, ops)
    expect(ids(next)).toEqual(['b', 'l1', 'l2', 'free', 'c'])
    expect(slide0(next).animations.map((a) => a.id)).toEqual(['an2'])
    // l1 keeps its rendered geometry from the scene and only its `to` end stays attached.
    const l1 = obj(next, 'l1')
    const s1 = scene.objects.find((o) => o.id === 'l1')!
    expect([l1.x, l1.y, l1.w, l1.h]).toEqual(
      [s1.x, s1.y, s1.w, s1.h].map((v) => Math.round(v * 100) / 100),
    )
    expect(l1.line).toMatchObject({ to: 'b', flipX: false, flipY: false })
    expect(l1.line!.from).toBeUndefined()
    // l2 pointed into the deleted object (from b's edge back toward a): flipped endpoints recorded.
    expect(obj(next, 'l2').line!.to).toBeUndefined()
    // The unattached line is untouched.
    expect(obj(next, 'free')).toEqual(obj(f, 'free'))
  })

  test('deleteObjects without a scene only detaches; on a layout no animations are touched', () => {
    const f = deck([rect('a', 0, 0, 100, 100), line('l', 'a', 'a')])
    const next = apply(f, deleteObjects(t0(f), ['a']))
    expect(obj(next, 'l')).toMatchObject({ x: 0, y: 0, w: 10, h: 10 })
    expect(obj(next, 'l').line).toEqual({ start: 'none', end: 'arrow' })
    const lf = blankSlides()
    const lt = layoutTarget(lf.layouts[0])
    expect(deleteObjects(lt, ['ph-title'])).toEqual([
      { t: 'del', p: ['layouts', 'layout-title', 'objects'], id: 'ph-title' },
    ])
  })

  test('cloneObjects gives fresh IDs, offsets, regroups whole groups and remaps connectors', () => {
    const src = [
      rect('a', 0, 0, 10, 10, { group: 'g1' }),
      rect('b', 5, 5, 10, 10, { group: 'g1' }),
      rect('lone', 5, 5, 10, 10, { group: 'g2' }),
      line('l', 'a', 'missing'),
    ]
    const out = cloneObjects(src, 20.004)
    const [a, b, lone, l] = out
    expect(new Set(out.map((o) => o.id)).size).toBe(4)
    for (const o of out) expect(src.some((s) => s.id === o.id)).toBe(false)
    expect([a.x, a.y]).toEqual([20, 20])
    expect(a.group).toBeTruthy()
    expect(a.group).toBe(b.group)
    expect(a.group).not.toBe('g1')
    // A single copied member of a group isn't grouped on its own.
    expect(lone).not.toHaveProperty('group')
    expect(l.line!.from).toBe(a.id)
    expect(l.line).not.toHaveProperty('to')
    // The source is not mutated.
    expect(src[3].line!.to).toBe('missing')
  })

  test('cloneObjects avoids IDs that are already taken', () => {
    restoreIds()
    restoreIds = deterministicIds()
    const first = newId('o')
    restoreIds()
    restoreIds = deterministicIds()
    const [c] = cloneObjects([rect('a', 0, 0, 1, 1)], 0, [first])
    expect(c.id).not.toBe(first)
    expect(c.id).toMatch(/^o/)
  })

  test('duplicateObjects copies the whole group on top, offset, and reports the new IDs', () => {
    const f = deck([
      rect('a', 0, 0, 10, 10, { group: 'g' }),
      rect('b', 0, 0, 10, 10, { group: 'g' }),
      rect('c', 0, 0, 1, 1),
    ])
    const d = duplicateObjects(t0(f), ['a'])
    expect(d.ids).toHaveLength(2)
    expect(d.objects.map((o) => o.x)).toEqual([20, 20])
    const next = roundTrip(f, d.ops)
    expect(ids(next)).toEqual(['a', 'b', 'c', ...d.ids])
  })
})

describe('ordering and grouping', () => {
  test('reorderOps produces the fewest moves that reach the target order', () => {
    const f = deck(['a', 'b', 'c', 'd'].map((id) => rect(id, 0, 0, 1, 1)))
    const path = ['slides', 's1', 'objects']
    const ops = reorderOps(path, ['a', 'b', 'c', 'd'], ['d', 'a', 'b', 'c'])
    expect(ops).toEqual([{ t: 'mov', p: path, id: 'd', after: null, before: 'a' }])
    expect(ids(roundTrip(f, ops))).toEqual(['d', 'a', 'b', 'c'])
    expect(reorderOps(path, ['a', 'b'], ['a', 'b'])).toEqual([])
    expect(reorderOps(path, [], [])).toEqual([])
    const rev = reorderOps(path, ['a', 'b', 'c', 'd'], ['d', 'c', 'b', 'a'])
    expect(rev).toHaveLength(3)
    expect(ids(apply(f, rev))).toEqual(['d', 'c', 'b', 'a'])
  })

  test('reorderList: front, back, forward and backward move groups as blocks', () => {
    const objs = [
      { id: 'a' },
      { id: 'g1', group: 'G' },
      { id: 'g2', group: 'G' },
      { id: 'b' },
      { id: 'c' },
    ]
    expect(reorderList(objs, ['a'], 'front')).toEqual(['g1', 'g2', 'b', 'c', 'a'])
    expect(reorderList(objs, ['c'], 'back')).toEqual(['c', 'a', 'g1', 'g2', 'b'])
    expect(reorderList(objs, ['g1'], 'forward')).toEqual(['a', 'b', 'g1', 'g2', 'c'])
    expect(reorderList(objs, ['g2'], 'backward')).toEqual(['g1', 'g2', 'a', 'b', 'c'])
    // Already at the edge: nothing moves.
    expect(reorderList(objs, ['c'], 'forward')).toEqual(['a', 'g1', 'g2', 'b', 'c'])
    expect(reorderList(objs, ['a'], 'backward')).toEqual(['a', 'g1', 'g2', 'b', 'c'])
    // Two adjacent selected blocks move together.
    expect(reorderList(objs, ['a', 'b'], 'forward')).toEqual(['g1', 'g2', 'a', 'c', 'b'])
  })

  test('orderObjects turns a z-order change into moves', () => {
    const f = deck(['a', 'b', 'c'].map((id) => rect(id, 0, 0, 1, 1)))
    expect(ids(roundTrip(f, orderObjects(t0(f), ['a'], 'front')))).toEqual(['b', 'c', 'a'])
  })

  test('groupObjects needs two units and gathers members just below the topmost one', () => {
    const f = deck(['a', 'x', 'b', 'y'].map((id) => rect(id, 0, 0, 1, 1)))
    expect(groupObjects(t0(f), ['a'])).toEqual({ ops: [], group: undefined })
    const { ops, group } = groupObjects(t0(f), ['a', 'b'])
    expect(group).toBeTruthy()
    const next = roundTrip(f, ops)
    expect(ids(next)).toEqual(['x', 'a', 'b', 'y'])
    expect(obj(next, 'a').group).toBe(group)
    expect(obj(next, 'b').group).toBe(group)
    // Ungrouping one member clears the whole group; ungrouped objects are ignored.
    const un = ungroupObjects(t0(next), ['a', 'x'])
    expect(un).toHaveLength(2)
    const after = apply(next, un)
    expect(obj(after, 'a').group).toBeUndefined()
    expect(obj(after, 'b').group).toBeUndefined()
  })
})

describe('align, distribute and nudge', () => {
  test('one unit aligns to the slide; several align to their union; locked objects stay', () => {
    const f = deck([
      rect('a', 100, 100, 200, 100),
      rect('b', 500, 300, 100, 100),
      rect('c', 50, 700, 10, 10, { locked: true }),
    ])
    const scene = targetScene(f, t0(f))
    expect(alignObjects(t0(f), scene, [], 'left')).toEqual([])
    const one = apply(f, alignObjects(t0(f), scene, ['a'], 'right'))
    expect(obj(one, 'a').x).toBe(f.size.width - 200)
    const both = apply(f, alignObjects(t0(f), scene, ['a', 'b', 'c'], 'top'))
    expect(obj(both, 'a').y).toBe(100)
    expect(obj(both, 'b').y).toBe(100)
    expect(obj(both, 'c').y).toBe(700)
    const mid = apply(f, alignObjects(t0(f), scene, ['a', 'b'], 'middle'))
    expect(obj(mid, 'a').y + 50).toBe(obj(mid, 'b').y + 50)
  })

  test('distribute needs three units and equalizes gaps', () => {
    const f = deck([rect('a', 0, 0, 100, 10), rect('b', 150, 0, 100, 10), rect('c', 600, 0, 100, 10)])
    const scene = targetScene(f, t0(f))
    expect(distributeObjects(t0(f), scene, ['a', 'b'], 'x')).toEqual([])
    const next = roundTrip(f, distributeObjects(t0(f), scene, ['a', 'b', 'c'], 'x'))
    expect(obj(next, 'b').x).toBe(300)
  })

  test('nudge moves the whole group except locked members', () => {
    const f = deck([
      rect('a', 0, 0, 10, 10, { group: 'g' }),
      rect('b', 20, 0, 10, 10, { group: 'g', locked: true }),
    ])
    const next = apply(f, nudgeObjects(t0(f), ['a', 'ghost'], 5, -2))
    expect([obj(next, 'a').x, obj(next, 'a').y]).toEqual([5, -2])
    expect(obj(next, 'b').x).toBe(20)
  })
})

describe('derived geometry', () => {
  test('connectors follow the objects they join and record their flips', () => {
    // b is to the upper left of a, so the connector from a to b runs up and left.
    const f = deck([rect('a', 800, 600, 100, 100), rect('b', 100, 100, 100, 100), line('l', 'a', 'b')])
    const ops = derivedOps(f, t0(f))
    const next = apply(f, ops)
    const l = obj(next, 'l')
    expect(l.line).toMatchObject({ flipX: true, flipY: true })
    expect(l.x).toBeCloseTo(200, 0)
    expect(l.x + l.w).toBeCloseTo(800, 0)
    // Once in step, nothing more to derive; moving b back below clears the flips.
    expect(derivedOps(next, t0(next))).toEqual([])
    const moved = apply(next, setGeometry(t0(next), { b: { x: 1500, y: 900 } }))
    const cleared = apply(moved, derivedOps(moved, t0(moved)))
    expect(obj(cleared, 'l').line!.flipX).toBeUndefined()
    expect(obj(cleared, 'l').line!.flipY).toBeUndefined()
  })

  test('automatic-height text and natural images store their rendered height', () => {
    const txt = textObj('t', 'Hello', {
      h: 999,
      text: { paragraphs: [{ runs: [{ text: 'Hello' }] }], autoHeight: true, valign: 'top' },
    })
    const img: SlideObject = {
      ...rect('img', 0, 0, 400, 10),
      type: 'image',
      shape: undefined,
      image: {
        item: '00000000-0000-4000-8000-000000000001',
        crop: { l: 0, t: 0, r: 0, b: 0 },
        mask: 'none',
        natural: true,
      },
    }
    const f = deck([txt, img])
    const next = apply(f, derivedOps(f, t0(f), { natural: () => ({ width: 800, height: 600 }) }))
    expect(obj(next, 't').h).toBeLessThan(200)
    expect(obj(next, 'img').h).toBe(300)
    // Without a known natural size the image keeps its height.
    expect(obj(apply(f, derivedOps(f, t0(f))), 'img').h).toBe(10)
  })

  test('derivedOps is empty when the target is gone; withDerived passes empty edits through', () => {
    const f = deck([rect('a', 0, 0, 1, 1)])
    expect(derivedOps({ ...f, slides: [{ ...f.slides[0], id: 'other' }] }, t0(f))).toEqual([])
    const none: Op[] = []
    expect(withDerived(f, t0(f), none)).toBe(none)
    const g = deck([rect('a', 0, 0, 100, 100), rect('b', 500, 0, 100, 100), line('l', 'a', 'b')])
    const ops = withDerived(g, t0(g), setGeometry(t0(g), { b: { y: 500 } }))
    expect(ops.length).toBeGreaterThan(1)
    expect(obj(apply(g, ops), 'l').h).toBeGreaterThan(0)
  })
})

describe('text', () => {
  test('setParagraphs: missing → none, no text body → a new body, unchanged → none', () => {
    const f = deck([rect('a', 0, 0, 1, 1), textObj('t', 'x')])
    expect(setParagraphs(t0(f), 'ghost', [])).toEqual([])
    const p = [{ runs: [{ text: 'Shape label' }] }]
    expect(obj(apply(f, setParagraphs(t0(f), 'a', p)), 'a').text).toEqual({
      paragraphs: p,
      autoHeight: false,
      valign: 'middle',
    })
    expect(setParagraphs(t0(f), 't', [{ runs: [{ text: 'x' }] }])).toEqual([])
    expect(obj(apply(f, setParagraphs(t0(f), 't', p)), 't').text!.paragraphs).toEqual(p)
  })

  test('formatRuns and formatParagraphs patch every run/paragraph and drop undefined keys', () => {
    const t = textObj('t', '', {
      text: {
        paragraphs: [
          { runs: [{ text: 'a', bold: true }, { text: 'b' }], align: 'left' },
          { runs: [{ text: 'c', italic: true }] },
        ],
        autoHeight: false,
        valign: 'top',
      },
    })
    const f = deck([t, rect('r', 0, 0, 1, 1)])
    const bold = apply(
      f,
      formatRuns(t0(f), ['t', 'r', 'ghost'], (r) => ({ bold: r.bold ? undefined : true })),
    )
    expect(obj(bold, 't').text!.paragraphs.map((p) => p.runs)).toEqual([
      [{ text: 'a' }, { text: 'b', bold: true }],
      [{ text: 'c', italic: true, bold: true }],
    ])
    const centered = apply(
      f,
      formatParagraphs(t0(f), ['t', 'r'], (p) => ({ align: p.align ? undefined : 'center' })),
    )
    expect(obj(centered, 't').text!.paragraphs.map((p) => p.align)).toEqual([undefined, 'center'])
    expect(obj(centered, 't').text!.paragraphs[0]).not.toHaveProperty('align')
  })
})

describe('slides', () => {
  test('fromTemplate and instantiateLayout copy placeholders without content', () => {
    const f = blankSlides()
    const tpl = {
      ...f.layouts[0].objects[0],
      text: { ...f.layouts[0].objects[0].text!, paragraphs: [{ runs: [{ text: 'X' }] }] },
    }
    const o = fromTemplate(tpl, 'new')
    expect(o.id).toBe('new')
    expect(o.text!.paragraphs).toEqual([{ runs: [] }])
    expect(fromTemplate(rect('r', 0, 0, 1, 1)).id).not.toBe('r')
    const s = instantiateLayout(f.layouts[2])
    expect(s.layout).toBe('layout-title-body')
    expect(s.objects.map((x) => x.placeholder)).toEqual(['title', 'body'])
    const blank = instantiateLayout(undefined)
    expect(blank).not.toHaveProperty('layout')
    expect(blank.objects).toEqual([])
  })

  test('nextLayout: title slides are followed by title-and-body; other layouts repeat', () => {
    const f = blankSlides()
    expect(nextLayout(f, f.slides[0])!.kind).toBe('title-body')
    expect(nextLayout(f, undefined)!.kind).toBe('title-body')
    const section = { ...f.slides[0], layout: 'layout-section' }
    expect(nextLayout(f, section)!.kind).toBe('section')
    const noBody = { ...f, layouts: f.layouts.filter((l) => l.kind !== 'title-body') }
    expect(nextLayout(noBody, f.slides[0])!.kind).toBe('title')
    expect(nextLayout(noBody, { ...f.slides[0], layout: undefined })!.kind).toBe('title')
  })

  test('insertSlide uses a given layout and keeps the section of the slide it follows', () => {
    const f = blankSlides()
    const sec = { ...f, slides: [{ ...f.slides[0], section: 'Intro' }] }
    const r = insertSlide(sec, sec.slides[0].id, 'layout-blank')
    expect(r.slide.layout).toBe('layout-blank')
    expect(r.slide.section).toBe('Intro')
    const next = roundTrip(sec, r.ops)
    expect(next.slides.map((s) => s.id)).toEqual([sec.slides[0].id, r.slide.id])
    expect(insertSlide(f, null).slide.section).toBeUndefined()
  })

  test('cloneSlide remaps object and animation IDs and drops animations of missing objects', () => {
    const s: Slide = {
      id: 's1',
      objects: [rect('a', 0, 0, 1, 1)],
      notes: 'n',
      animations: [
        {
          id: 'an1',
          object: 'a',
          kind: 'entrance',
          effect: 'fade',
          trigger: 'click',
          delay: 0,
          duration: 1,
        },
        {
          id: 'an2',
          object: 'gone',
          kind: 'exit',
          effect: 'fade',
          trigger: 'click',
          delay: 0,
          duration: 1,
        },
      ],
    }
    const c = cloneSlide(s)
    expect(c.id).not.toBe('s1')
    expect(c.notes).toBe('n')
    expect(c.animations).toHaveLength(1)
    expect(c.animations[0].object).toBe(c.objects[0].id)
    expect(c.animations[0].id).not.toBe('an1')
  })

  test('duplicateSlides copies a block after the last picked slide; pasteSlides inserts copies', () => {
    let f = blankSlides()
    f = apply(f, insertSlide(f, f.slides[0].id).ops)
    f = apply(f, insertSlide(f, f.slides[1].id).ops)
    const [a, b, c] = f.slides.map((s) => s.id)
    expect(duplicateSlides(f, ['nope'])).toEqual({ ops: [], ids: [] })
    const d = duplicateSlides(f, [a, b])
    const next = roundTrip(f, d.ops)
    expect(next.slides.map((s) => s.id)).toEqual([a, b, ...d.ids, c])
    const p = pasteSlides([f.slides[2]], null)
    expect(apply(f, p.ops).slides.map((s) => s.id)).toEqual([...p.ids, a, b, c])
    expect(pasteSlides([], a)).toEqual({ ops: [], ids: [] })
  })

  test('deleteSlides picks the next active slide and never leaves the deck empty', () => {
    let f = blankSlides()
    f = apply(f, insertSlide(f, f.slides[0].id).ops)
    f = apply(f, insertSlide(f, f.slides[1].id).ops)
    const [a, b, c] = f.slides.map((s) => s.id)
    expect(deleteSlides(f, [b]).next).toBe(c)
    expect(deleteSlides(f, [c]).next).toBe(b)
    const all = deleteSlides(f, [a, b, c])
    const left = roundTrip(f, all.ops)
    expect(left.slides).toHaveLength(1)
    expect(left.slides[0].id).toBe(all.next)
    expect(left.slides[0].layout).toBe('layout-title')
    // Without a title layout the first layout is used.
    const noTitle = { ...f, layouts: f.layouts.filter((l) => l.kind !== 'title') }
    const r = deleteSlides(noTitle, [a, b, c])
    expect(apply(noTitle, r.ops).slides[0].layout).toBe(noTitle.layouts[0].id)
  })

  test('moving slides as a block, by index or by keyboard step', () => {
    let f = blankSlides()
    for (let i = 0; i < 3; i++) f = apply(f, insertSlide(f, f.slides[f.slides.length - 1].id).ops)
    const [a, b, c, d] = f.slides.map((s) => s.id)
    expect(moveSlidesOrder([a, b, c, d], [a, c], 4)).toEqual([b, d, a, c])
    expect(moveSlidesOrder([a, b, c, d], [d], -3)).toEqual([d, a, b, c])
    expect(moveSlidesOrder([a, b, c, d], [b], 99)).toEqual([a, c, d, b])
    const order = (ops: Op[]) => apply(f, ops).slides.map((s) => s.id)
    expect(order(moveSlides(f, [c], 0))).toEqual([c, a, b, d])
    expect(order(shiftSlides(f, [b], 'up'))).toEqual([b, a, c, d])
    expect(order(shiftSlides(f, [a], 'up'))).toEqual([a, b, c, d])
    expect(order(shiftSlides(f, [b, c], 'down'))).toEqual([a, d, b, c])
    expect(order(shiftSlides(f, [d], 'down'))).toEqual([a, b, c, d])
    expect(order(shiftSlides(f, [c], 'start'))).toEqual([c, a, b, d])
    expect(order(shiftSlides(f, [a], 'end'))).toEqual([b, c, d, a])
    expect(shiftSlides(f, ['ghost'], 'up')).toEqual([])
  })

  test('setSkip only touches slides whose flag changes and stores false as absent', () => {
    let f = blankSlides()
    f = apply(f, insertSlide(f, f.slides[0].id).ops)
    const [a, b] = f.slides.map((s) => s.id)
    const skipped = apply(f, setSkip(f, [a], true))
    expect(skipped.slides[0].skip).toBe(true)
    expect(setSkip(skipped, [a], true)).toEqual([])
    const back = apply(skipped, setSkip(skipped, [a, b], false))
    expect(back.slides[0]).not.toHaveProperty('skip')
  })
})

describe('theme and layouts', () => {
  test('applyTheme is a no-op for an identical theme', () => {
    const f = blankSlides()
    expect(applyTheme(f, structuredClone(f.theme))).toEqual([])
    const dark = { ...f.theme, name: 'Dark' }
    expect(apply(f, applyTheme(f, dark)).theme.name).toBe('Dark')
  })

  test('applyLayout moves matching placeholders, adds missing ones and removes empty extras', () => {
    const f = blankSlides()
    const s = f.slides[0]
    const title = s.objects.find((o) => o.placeholder === 'title')!
    const filled = apply(f, setParagraphs(slideTarget(s), title.id, [{ runs: [{ text: 'Keep me' }] }]))
    expect(applyLayout(filled, 'ghost', 'layout-blank')).toEqual([])
    expect(applyLayout(filled, s.id, 'ghost')).toEqual([])
    const next = roundTrip(filled, applyLayout(filled, s.id, 'layout-title-body'))
    const ns = next.slides[0]
    expect(ns.layout).toBe('layout-title-body')
    const t = ns.objects.find((o) => o.placeholder === 'title')!
    const tpl = f.layouts[2].objects[0]
    expect([t.x, t.y, t.w, t.h]).toEqual([tpl.x, tpl.y, tpl.w, tpl.h])
    expect(t.text!.paragraphs[0].runs[0].text).toBe('Keep me')
    expect(t.text!.valign).toBe('top')
    // The empty subtitle is gone and an empty body was added.
    expect(ns.objects.map((o) => o.placeholder).sort()).toEqual(['body', 'title'])
  })

  test('applyLayout keeps non-empty placeholders the new layout lacks and skips non-placeholders', () => {
    const f = blankSlides()
    const s = f.slides[0]
    const sub = s.objects.find((o) => o.placeholder === 'subtitle')!
    const layouts: Layout[] = f.layouts.map((l) =>
      l.id === 'layout-section' ? { ...l, objects: [...l.objects, rect('deco', 0, 0, 10, 10)] } : l,
    )
    const g = apply(
      { ...f, layouts },
      setParagraphs(slideTarget(s), sub.id, [{ runs: [{ text: 'Sub' }] }]),
    )
    const next = apply(g, applyLayout(g, s.id, 'layout-section'))
    expect(next.slides[0].objects.map((o) => o.placeholder)).toEqual(['title', 'subtitle'])
    // Re-applying the same layout changes nothing about the layout id.
    expect(
      applyLayout(next, s.id, 'layout-section').some((o) => o.t === 'set' && o.p.at(-1) === 'layout'),
    ).toBe(false)
  })

  test('applyLayout carries a template fit setting onto matched text', () => {
    const f = blankSlides()
    const s = f.slides[0]
    const next = apply(f, applyLayout(f, s.id, 'layout-section'))
    expect(next.slides[0].objects[0].text!.fit).toBe('shrink')
    const noFit = {
      ...f,
      layouts: f.layouts.map((l) => ({
        ...l,
        objects: l.objects.map((o) => (o.text ? { ...o, text: { ...o.text, fit: undefined } } : o)),
      })),
    }
    const ops = applyLayout(noFit, s.id, 'layout-section')
    expect(apply(noFit, ops).slides[0].objects[0].text!.fit).toBe('shrink')
  })

  test('resetLayout restores geometry and styling but keeps content and emphasis', () => {
    const f = blankSlides()
    const s = f.slides[0]
    const title = s.objects.find((o) => o.placeholder === 'title')!
    const t = slideTarget(s)
    const styled = apply(f, [
      ...setGeometry(t, { [title.id]: { x: 5, y: 5, rotation: 10 } }),
      ...setProps(t, title.id, {
        fill: '#ff0000',
        opacity: 0.5,
        text: {
          paragraphs: [
            {
              runs: [{ text: 'Hi', bold: true, size: 99, color: '#00ff00', font: 'Comic' }],
              align: 'right',
              lineHeight: 2,
            },
          ],
          autoHeight: true,
          valign: 'middle',
          padding: 40,
        },
      }),
    ])
    expect(resetLayout(styled, 'ghost')).toEqual([])
    expect(
      resetLayout({ ...styled, slides: [{ ...styled.slides[0], layout: undefined }] }, s.id),
    ).toEqual([])
    const next = roundTrip(styled, resetLayout(styled, s.id))
    const o = next.slides[0].objects.find((x) => x.id === title.id)!
    const tpl = f.layouts[0].objects[0]
    expect([o.x, o.y, o.rotation]).toEqual([tpl.x, tpl.y, 0])
    expect(o).not.toHaveProperty('fill')
    expect(o).not.toHaveProperty('opacity')
    expect(o.text).toEqual({
      paragraphs: [{ runs: [{ text: 'Hi', bold: true }] }],
      autoHeight: false,
      valign: 'bottom',
      fit: 'shrink',
    })
  })

  test('resetLayout: duplicate roles reset once, unknown roles and missing template text are skipped', () => {
    const f = blankSlides()
    const s = f.slides[0]
    const extra = { ...s.objects[0], id: 'dup', x: 1 }
    const body = textObj('b', 'x', { placeholder: 'body', x: 3 })
    const noFitLayouts = f.layouts.map((l) =>
      l.id === 'layout-title'
        ? {
            ...l,
            objects: l.objects.map((o) =>
              o.placeholder === 'subtitle' ? { ...o, text: { ...o.text!, fit: undefined } } : o,
            ),
          }
        : l,
    )
    const g: SlidesFile = {
      ...f,
      layouts: noFitLayouts,
      slides: [{ ...s, objects: [...s.objects, extra, body, rect('plain', 0, 0, 1, 1)] }],
    }
    const sub = s.objects.find((o) => o.placeholder === 'subtitle')!
    const withFit = apply(
      g,
      setProps(slideTarget(g.slides[0]), sub.id, { text: { ...sub.text!, fit: 'shrink' } }),
    )
    const next = apply(withFit, resetLayout(withFit, s.id))
    expect(next.slides[0].objects.find((o) => o.id === 'dup')!.x).toBe(1)
    expect(next.slides[0].objects.find((o) => o.id === 'b')!.x).toBe(3)
    expect(next.slides[0].objects.find((o) => o.id === sub.id)!.text).not.toHaveProperty('fit')
  })

  test('setTemplateStyle sets the default run of a layout placeholder', () => {
    const f = blankSlides()
    const layout = f.layouts[0]
    expect(setTemplateStyle(layout, 'ghost', { bold: true })).toEqual([])
    const withShape = { ...layout, objects: [...layout.objects, rect('r', 0, 0, 1, 1)] }
    expect(setTemplateStyle(withShape, 'r', { bold: true })).toEqual([])
    const next = apply(f, setTemplateStyle(layout, 'ph-title', { color: '#123456', size: undefined }))
    expect(next.layouts[0].objects[0].text!.paragraphs).toEqual([
      { runs: [{ text: '', color: '#123456' }], align: 'center' },
    ])
    const again = apply(next, setTemplateStyle(next.layouts[0], 'ph-title', { bold: true }))
    expect(again.layouts[0].objects[0].text!.paragraphs[0].runs[0]).toEqual({
      text: '',
      color: '#123456',
      bold: true,
    })
    // A placeholder with no paragraphs gets one.
    const bare = {
      ...layout,
      objects: [{ ...layout.objects[0], text: { ...layout.objects[0].text!, paragraphs: [] } }],
    }
    const ops = setTemplateStyle(bare, 'ph-title', { italic: true })
    expect((ops[0] as { v: unknown }).v).toEqual([{ runs: [{ text: '', italic: true }] }])
  })

  test('propagateTemplateGeometry moves untouched placeholders on slides using the layout', () => {
    let f = blankSlides()
    f = apply(f, insertSlide(f, f.slides[0].id, 'layout-title').ops)
    f = apply(f, insertSlide(f, f.slides[1].id, 'layout-blank').ops)
    // Slide 2's title was moved by hand.
    const moved = f.slides[1].objects.find((o) => o.placeholder === 'title')!
    f = apply(f, setGeometry(slideTarget(f.slides[1]), { [moved.id]: { x: 1 } }))
    const lt = layoutTarget(f.layouts[0])
    const after = apply(f, [
      ...setGeometry(lt, { 'ph-title': { y: 100 } }),
      ...setProps(lt, 'ph-subtitle', { name: 'renamed' }),
    ])
    expect(propagateTemplateGeometry(f, after, 'ghost')).toEqual([])
    const ops = propagateTemplateGeometry(f, after, 'layout-title')
    const next = apply(after, ops)
    expect(next.slides[0].objects.find((o) => o.placeholder === 'title')!.y).toBe(100)
    expect(next.slides[1].objects.find((o) => o.placeholder === 'title')!.y).toBe(340)
    // Geometry of the subtitle didn't change, so nothing follows for it.
    expect(ops).toHaveLength(1)
    // A layout without placeholders in common does nothing; neither does a template-less object.
    const withShape = apply(f, insertObjects(lt, [rect('deco', 0, 0, 1, 1)]))
    const shapeMoved = apply(
      withShape,
      setGeometry(layoutTarget(withShape.layouts[0]), { deco: { x: 9 } }),
    )
    expect(propagateTemplateGeometry(withShape, shapeMoved, 'layout-title')).toEqual([])
    // A slide on the layout without that placeholder is skipped.
    const noTitle = apply(f, deleteObjects(slideTarget(f.slides[0]), [f.slides[0].objects[0].id]))
    const noTitleAfter = apply(
      noTitle,
      setGeometry(layoutTarget(noTitle.layouts[0]), { 'ph-title': { y: 50 } }),
    )
    expect(propagateTemplateGeometry(noTitle, noTitleAfter, 'layout-title')).toHaveLength(0)
  })
})

describe('animations', () => {
  const base = () =>
    deck([rect('a', 0, 0, 1, 1)], {
      animations: [
        {
          id: 'x',
          object: 'a',
          kind: 'entrance',
          effect: 'fade',
          trigger: 'click',
          delay: 0,
          duration: 500,
        },
        {
          id: 'y',
          object: 'a',
          kind: 'exit',
          effect: 'fade',
          trigger: 'click',
          delay: 0,
          duration: 500,
        },
      ],
    })
  const anim = {
    object: 'a',
    kind: 'emphasis',
    effect: 'pulse',
    trigger: 'with',
    delay: 0,
    duration: 300,
  } as const

  test('addAnimation appends by default or after an explicit anchor', () => {
    const f = base()
    const r = addAnimation(f.slides[0], anim)
    expect(apply(f, r.ops).slides[0].animations.map((a) => a.id)).toEqual(['x', 'y', r.id])
    const r2 = addAnimation(f.slides[0], anim, null)
    expect(apply(f, r2.ops).slides[0].animations[0].id).toBe(r2.id)
    const empty = deck([rect('a', 0, 0, 1, 1)])
    const r3 = addAnimation(empty.slides[0], anim)
    expect(apply(empty, r3.ops).slides[0].animations.map((a) => a.id)).toEqual([r3.id])
  })

  test('updateAnimation changes only differing keys; remove and move are bounded', () => {
    const f = base()
    const s = f.slides[0]
    expect(updateAnimation(s, 'ghost', { delay: 1 })).toEqual([])
    const ops = updateAnimation(s, 'x', { id: 'zz', delay: 0, duration: 900, direction: 'left' })
    expect(ops.map((o) => (o as { p: string[] }).p.at(-1))).toEqual(['duration', 'direction'])
    expect(apply(f, ops).slides[0].animations[0]).toMatchObject({
      id: 'x',
      duration: 900,
      direction: 'left',
    })
    expect(removeAnimation(s, 'ghost')).toEqual([])
    expect(apply(f, removeAnimation(s, 'x')).slides[0].animations.map((a) => a.id)).toEqual(['y'])
    expect(moveAnimation(s, 'x', -1)).toEqual([])
    expect(moveAnimation(s, 'y', 1)).toEqual([])
    expect(moveAnimation(s, 'ghost', 1)).toEqual([])
    expect(roundTrip(f, moveAnimation(s, 'x', 1)).slides[0].animations.map((a) => a.id)).toEqual([
      'y',
      'x',
    ])
  })
})

describe('edge cases', () => {
  test('objects stored without a rotation are treated as unrotated', () => {
    const bare = { id: 'a', type: 'shape', x: 0, y: 0, w: 10, h: 10 } as SlideObject
    const f = deck([bare])
    expect(setGeometry(t0(f), { a: { rotation: 0 } })).toEqual([])
    expect(obj(apply(f, setGeometry(t0(f), { a: { rotation: 45 } })), 'a').rotation).toBe(45)
  })

  test('deleting one end of a connector without a scene keeps the other end attached', () => {
    const f = deck([
      rect('a', 0, 0, 1, 1),
      rect('b', 0, 0, 1, 1),
      line('ab', 'a', 'b'),
      line('ba', 'b', 'a'),
    ])
    const next = apply(f, deleteObjects(t0(f), ['a']))
    expect(obj(next, 'ab').line).toEqual({ start: 'none', end: 'arrow', from: undefined, to: 'b' })
    expect(obj(next, 'ba').line).toEqual({ start: 'none', end: 'arrow', from: 'b', to: undefined })
  })

  test('cloned connectors: unattached lines stay unattached; a missing start detaches, a copied end follows', () => {
    const [b, plain, l] = cloneObjects([rect('b', 0, 0, 1, 1), line('plain'), line('l', 'missing', 'b')])
    expect(plain.line).toEqual({ start: 'none', end: 'arrow' })
    expect(l.line).not.toHaveProperty('from')
    expect(l.line!.to).toBe(b.id)
  })

  test('reorderOps ranks IDs missing from the old order first (they are not in the list to move)', () => {
    expect(reorderOps(['x'], ['a'], ['n', 'a'])).toEqual([])
    expect(reorderOps(['x'], ['a', 'b'], ['b', 'n', 'a'])).toEqual([
      { t: 'mov', p: ['x'], id: 'b', after: null, before: 'n' },
    ])
  })

  test('derivedOps leaves a non-line object that carries stale attachment data alone', () => {
    const odd = rect('o', 0, 0, 10, 10, { line: { start: 'none', end: 'none', from: 'a' } })
    const f = deck([rect('a', 0, 0, 1, 1), odd])
    expect(derivedOps(f, t0(f))).toEqual([])
  })

  test('applyLayout and resetLayout move non-text placeholders without touching text', () => {
    const f = blankSlides()
    const imgPh: SlideObject = {
      id: 'ip',
      type: 'image',
      placeholder: 'image',
      x: 1,
      y: 1,
      w: 10,
      h: 10,
      rotation: 0,
      fill: '#ff0000',
    }
    const g: SlidesFile = {
      ...f,
      slides: [{ id: 's1', layout: 'layout-image', objects: [imgPh], notes: '', animations: [] }],
    }
    const tpl = f.layouts
      .find((l) => l.id === 'layout-image')!
      .objects.find((o) => o.placeholder === 'image')!
    const reset = apply(g, resetLayout(g, 's1'))
    expect(obj(reset, 'ip')).toMatchObject({ x: tpl.x, y: tpl.y, w: tpl.w, h: tpl.h })
    expect(obj(reset, 'ip')).not.toHaveProperty('fill')
    expect(obj(reset, 'ip')).not.toHaveProperty('text')
    const moved = apply(g, applyLayout(g, 's1', 'layout-image'))
    expect(obj(moved, 'ip')).toMatchObject({ x: tpl.x, y: tpl.y })
    expect(obj(moved, 'ip')).not.toHaveProperty('text')
  })

  test('propagateTemplateGeometry compares placeholders stored without a rotation', () => {
    const f = blankSlides()
    const noRot = (o: SlideObject) => {
      const { rotation: _r, ...rest } = o
      return rest as SlideObject
    }
    const g: SlidesFile = {
      ...f,
      layouts: f.layouts.map((l) => ({ ...l, objects: l.objects.map(noRot) })),
      slides: f.slides.map((s) => ({ ...s, objects: s.objects.map(noRot) })),
    }
    const after = apply(g, setGeometry(layoutTarget(g.layouts[0]), { 'ph-title': { x: 0 } }))
    const next = apply(after, propagateTemplateGeometry(g, after, 'layout-title'))
    expect(next.slides[0].objects.find((o) => o.placeholder === 'title')!.x).toBe(0)
  })
})
