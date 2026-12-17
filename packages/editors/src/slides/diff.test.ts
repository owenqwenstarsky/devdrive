// Version comparison: slides added, removed and moved; objects added, removed and reordered; text,
// geometry and formatting changes; notes and slide settings; theme, layouts and size; the summary.
import { describe, expect, test } from 'vitest'
import { blankSlides } from '../model/defaults'
import type { Slide, SlideObject, SlidesFile } from '../model/v2'
import { diffSlides } from './diff'

const text = (id: string, t: string, extra: Partial<SlideObject> = {}): SlideObject => ({
  id,
  type: 'text',
  x: 10,
  y: 20,
  w: 300,
  h: 100,
  rotation: 0,
  text: { paragraphs: [{ runs: [{ text: t }] }], autoHeight: false, valign: 'top' },
  ...extra,
})
const slide = (id: string, objects: SlideObject[], extra: Partial<Slide> = {}): Slide => ({
  id,
  objects,
  notes: '',
  animations: [],
  ...extra,
})
const deck = (slides: Slide[]): SlidesFile => ({ ...blankSlides(), slides })
const base = () =>
  deck([
    slide('s1', [text('t1', 'Intro', { placeholder: 'title' })]),
    slide('s2', [text('a', 'Alpha'), text('b', 'Beta')]),
    slide('s3', [text('c', 'Gamma')]),
  ])
const kinds = (r: ReturnType<typeof diffSlides>) => r.changes.map((c) => `${c.kind}: ${c.label}`)

describe('diffSlides', () => {
  test('no changes', () => {
    const a = base()
    expect(diffSlides(a, a)).toEqual({ summary: 'No changes', changes: [] })
    expect(diffSlides(a, structuredClone(a))).toEqual({ summary: 'No changes', changes: [] })
  })

  test('slides added, removed and moved', () => {
    const a = base()
    const b = deck([a.slides[2], a.slides[0], slide('new', [text('n', 'Fresh')])])
    const r = diffSlides(a, b)
    expect(kinds(r)).toEqual([
      'removed: Slide 2 · Alpha',
      'moved: Slide 1 · Gamma',
      'added: Slide 3 · Fresh',
    ])
    expect(r.changes[0].before).toBe('Alpha · Beta')
    expect(r.changes[1]).toMatchObject({
      before: 'Position 3',
      after: 'Position 1',
      location: { slide: 's3' },
    })
    expect(r.changes[2]).toMatchObject({ after: 'Fresh', location: { slide: 'new' } })
    expect(r.summary).toBe('1 slide added, 1 slide removed, 1 slide moved')
  })

  test('object changes: text, geometry, formatting, order, added and removed', () => {
    const a = base()
    const s2 = a.slides[1]
    const b = deck([
      a.slides[0],
      {
        ...s2,
        objects: [
          { ...s2.objects[1], x: 50.4, rotation: 12.6 },
          {
            ...s2.objects[0],
            text: { ...s2.objects[0].text!, paragraphs: [{ runs: [{ text: 'Alpha!', bold: true }] }] },
          },
          text('new', ''),
        ],
      },
      { ...a.slides[2], objects: [] },
    ])
    const r = diffSlides(a, b)
    expect(kinds(r)).toEqual([
      // Labels use the new version's slide title (now the first text, "Beta").
      'moved: Slide 2 · Beta · Text box “Beta” · Order',
      'changed: Slide 2 · Beta · Text box “Beta” · Position and size',
      'changed: Slide 2 · Beta · Text box “Alpha!” · Text',
      'changed: Slide 2 · Beta · Text box “Alpha!” · Formatting',
      'added: Slide 2 · Beta · Text box',
      'removed: Slide 3 · Text box “Gamma”',
    ])
    expect(r.changes[1]).toMatchObject({ before: '10, 20 · 300×100', after: '50, 20 · 300×100 · 13°' })
    expect(r.changes[2]).toMatchObject({
      before: 'Alpha',
      after: 'Alpha!',
      location: { slide: 's2', selection: { objects: ['a'] } },
    })
    // Empty text gives no before/after.
    expect(r.changes[4].after).toBeUndefined()
    expect(r.changes[5].before).toBe('Gamma')
    expect(r.summary).toBe('2 slides changed')
  })

  test('removed objects without text have no before; table cells count as text', () => {
    const tbl: SlideObject = {
      id: 'tb',
      type: 'table',
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      rotation: 0,
      table: { rows: [['a']], header: false },
    }
    const shape: SlideObject = { id: 'sh', type: 'shape', x: 0, y: 0, w: 1, h: 1, rotation: 0 }
    const a = deck([slide('s', [tbl, shape])])
    const b = deck([slide('s', [{ ...tbl, table: { ...tbl.table!, rows: [['b']], header: true } }])])
    const r = diffSlides(a, b)
    expect(kinds(r)).toEqual([
      'removed: Slide 1 · Shape',
      'changed: Slide 1 · Table “b” · Text',
      'changed: Slide 1 · Table “b” · Formatting',
    ])
    expect(r.changes[0].before).toBeUndefined()
    // Changing only the chart title is a text change, not formatting.
    const ch: SlideObject = {
      id: 'c',
      type: 'chart',
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      rotation: 0,
      chart: { type: 'bar', title: 'A', labels: [], series: [] },
    }
    const c = diffSlides(
      deck([slide('s', [ch])]),
      deck([slide('s', [{ ...ch, chart: { ...ch.chart!, title: 'B' } }])]),
    )
    expect(kinds(c)).toEqual(['changed: Slide 1 · Chart “B” · Text'])
  })

  test('notes and slide settings', () => {
    const a = base()
    const long = 'n'.repeat(200)
    const b = deck([
      { ...a.slides[0], notes: long },
      { ...a.slides[1], transition: { type: 'fade', duration: 100 } },
      a.slides[2],
    ])
    const r = diffSlides(a, b)
    expect(kinds(r)).toEqual([
      'changed: Slide 1 · Intro · Speaker notes',
      'changed: Slide 2 · Alpha · Slide settings',
    ])
    expect(r.changes[0]).toMatchObject({ before: '', after: 'n'.repeat(119) + '…' })
    expect(r.summary).toBe('2 slides changed')
  })

  test('a new slide object with nothing changed inside is not counted', () => {
    const a = base()
    const b = deck([{ ...a.slides[0] }, a.slides[1], a.slides[2]])
    expect(diffSlides(a, b).summary).toBe('No changes')
  })

  test('theme, layouts and size are design changes', () => {
    const a = base()
    const b: SlidesFile = {
      ...a,
      theme: { ...a.theme, name: 'Night' },
      layouts: a.layouts.slice(1),
      size: { width: 1024, height: 768 },
    }
    const r = diffSlides(a, b)
    expect(r.changes).toEqual([
      { kind: 'changed', label: 'Theme', before: 'Paper', after: 'Night' },
      { kind: 'changed', label: 'Layouts' },
      { kind: 'changed', label: 'Slide size', before: '1920×1080', after: '1024×768' },
    ])
    expect(r.summary).toBe('Design changed')
  })

  test('long slide titles are shortened in labels', () => {
    const a = deck([slide('s', [text('t', 'T'.repeat(60), { placeholder: 'title' })])])
    const b = deck([slide('s', [text('t', 'T'.repeat(60), { placeholder: 'title', y: 0 })])])
    expect(diffSlides(a, b).changes[0].label).toMatch(new RegExp('^Slide 1 · ' + 'T'.repeat(39) + '…'))
  })
})
