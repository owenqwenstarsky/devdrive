// PPTX export edge cases: run and paragraph formatting, text bodies, every object type with and
// without optional settings, transitions, layouts, sections and the theme. Most checks re-import the
// written package so they describe what PowerPoint would be given.
import { describe, expect, test } from 'vitest'
import { blankSlides, slideFromLayout } from '../model/defaults'
import type { Slide, SlideObject, SlidesFile } from '../model/v2'
import { importOffice } from './office'
import { writePptx } from './pptx'
import type { ConversionReport } from './report'
import { writeZip } from './zip'

const UUID = '0b8f5a52-1d1e-4b39-9a4b-6f2a4a8d7c01'
const item = (report: ConversionReport, feature: string, status?: string) =>
  report.items.find((i) => i.feature === feature && (!status || i.status === status))
const part = (files: { name: string; data: string | Uint8Array }[], name: string) =>
  String(files.find((f) => f.name === name)?.data ?? '')
const obj = (o: Partial<SlideObject> & Pick<SlideObject, 'id' | 'type'>): SlideObject => ({
  x: 100,
  y: 100,
  w: 200,
  h: 100,
  rotation: 0,
  ...o,
})

function deckOf(...slides: Partial<Slide>[]): SlidesFile {
  const deck = blankSlides()
  const blank = deck.layouts.find((l) => l.kind === 'blank')
  deck.slides = slides.map((s) => ({ ...slideFromLayout(blank), ...s }))
  return deck
}
async function roundTrip(deck: SlidesFile) {
  const { files, report } = writePptx(deck, 'T')
  const back = await importOffice('x.pptx', await writeZip(files))
  const file = back.file as SlidesFile
  return { files, report, back: file, backReport: back.report, objs: file.slides[0].objects }
}
const named = (objs: SlideObject[], name: string) => objs.find((o) => o.name === name)!

describe('text', () => {
  test('run formatting, links and line breaks', async () => {
    const { files, report, objs } = await roundTrip(
      deckOf({
        objects: [
          obj({
            id: 't',
            type: 'text',
            name: 'Runs',
            text: {
              autoHeight: false,
              valign: 'top',
              paragraphs: [
                {
                  runs: [
                    { text: 'u', underline: true, strike: true },
                    {
                      text: 'sup',
                      baseline: 'super',
                      highlight: '#ffff00',
                      font: '"Fira Sans", sans-serif',
                    },
                    { text: 'sub', baseline: 'sub' },
                    { text: 'a', link: 'https://a.example' },
                    { text: 'b', link: 'https://a.example' },
                    { text: 'anchor', link: '#slide-2' },
                    { text: 'unsafe', link: 'javascript:x' },
                    { text: '\nx\n\ny' },
                  ],
                },
              ],
            },
          }),
        ],
      }),
    )
    const slide = part(files, 'ppt/slides/slide1.xml')
    expect(slide).toContain('u="sng"')
    expect(slide).toContain('strike="sngStrike"')
    expect(slide).toContain('baseline="30000"')
    expect(slide).toContain('baseline="-25000"')
    expect(slide).toContain('<a:latin typeface="Fira Sans"/>')
    expect(slide.match(/<a:hlinkClick /g)).toHaveLength(2)
    expect(part(files, 'ppt/slides/_rels/slide1.xml.rels').match(/https:\/\/a\.example/g)).toHaveLength(
      1,
    )
    expect(item(report, 'Links to other slides')!.count).toBe(2)
    const paras = named(objs, 'Runs').text!.paragraphs
    expect(paras.map((p) => p.runs.map((r) => r.text).join(''))).toEqual([
      'usupsubabanchorunsafe',
      'x',
      '',
      'y',
    ])
    expect(paras[0].runs.slice(0, 3)).toEqual([
      { text: 'u', underline: true, strike: true },
      { text: 'sup', baseline: 'super', highlight: '#ffff00', font: 'Fira Sans' },
      { text: 'sub', baseline: 'sub' },
    ])
  })

  test('bullets, levels, alignment, spacing and body settings', async () => {
    const p = (text: string, rest: object) => ({ runs: [{ text }], ...rest })
    const { objs } = await roundTrip(
      deckOf({
        objects: [
          obj({
            id: 't',
            type: 'text',
            name: 'Paras',
            text: {
              autoHeight: true,
              valign: 'middle',
              padding: 8,
              paragraphs: [
                p('disc', { bullet: 'disc', level: 1, align: 'right' }),
                p('dash', { bullet: 'dash', align: 'justify' }),
                p('num', { bullet: 'number', align: 'left' }),
                p('lvl', { level: 2, align: 'center', lineHeight: 1.5, spaceAfter: 12 }),
              ],
            },
          }),
          obj({
            id: 'u',
            type: 'text',
            name: 'Shrink',
            text: { autoHeight: false, valign: 'bottom', fit: 'shrink', paragraphs: [] },
          }),
        ],
      }),
    )
    const body = named(objs, 'Paras').text!
    expect(body).toMatchObject({ autoHeight: true, valign: 'middle', padding: 8 })
    expect(body.paragraphs.map((x) => [x.bullet, x.level, x.align])).toEqual([
      ['disc', 1, 'right'],
      ['dash', undefined, 'justify'],
      ['number', undefined, 'left'],
      ['none', 2, 'center'],
    ])
    expect(body.paragraphs[3]).toMatchObject({ lineHeight: 1.5, spaceAfter: 12 })
    expect(named(objs, 'Shrink').text).toMatchObject({
      valign: 'bottom',
      fit: 'shrink',
      paragraphs: [{ runs: [] }],
    })
  })
})

describe('objects', () => {
  test('shapes: default names, kinds, radii, shadows, opacity and groups', async () => {
    const { files, report, objs } = await roundTrip(
      deckOf({
        objects: [
          obj({ id: 's1', type: 'shape', fill: '#ff0000', opacity: 0.5 }),
          obj({
            id: 's2',
            type: 'shape',
            name: 'Flat',
            shape: 'roundRect',
            radius: 10,
            w: 0,
            fill: '#00ff00',
          }),
          obj({
            id: 's3',
            type: 'shape',
            name: 'Shadowed',
            shape: 'star',
            fill: '#0000ff',
            shadow: { x: 3, y: 4, blur: 6, color: '#000000' },
            group: 'g1',
          }),
          obj({ id: 's4', type: 'text', name: 'Ghost', opacity: 0.4, group: 'g1' }),
          obj({ id: 's5', type: 'shape', name: 'Clear', shape: 'ellipse', fill: 'none', opacity: 0.3 }),
          obj({ id: 's6', type: 'text', placeholder: 'title' }),
          obj({
            id: 's7',
            type: 'shape',
            name: 'Rounded',
            shape: 'roundRect',
            radius: 10,
            fill: '#00ff00',
          }),
        ],
      }),
    )
    const slide = part(files, 'ppt/slides/slide1.xml')
    expect(slide).toContain('name="shape 2"')
    expect(slide).toContain('name="title 7"')
    expect(slide).toContain('<a:alpha val="50000"/>')
    expect(slide).toContain('<a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>')
    expect(objs[0]).toMatchObject({ type: 'shape', shape: 'rect', fill: '#ff0000', opacity: 0.5 })
    expect(named(objs, 'Shadowed')).toMatchObject({
      shape: 'star',
      shadow: { x: 3, y: 4, blur: 6, color: '#000000' },
    })
    expect(named(objs, 'Rounded')).toMatchObject({ shape: 'roundRect', radius: 10 })
    expect(item(report, 'Groups')!.count).toBe(2)
    expect(item(report, 'Transparent outlines and text')!.count).toBe(2)
  })

  test('lines: ends, flips, connections and default strokes', async () => {
    const { files, report, objs } = await roundTrip(
      deckOf({
        objects: [
          obj({ id: 'box', type: 'shape', name: 'Box', shape: 'rect', fill: '#000000' }),
          obj({
            id: 'l1',
            type: 'line',
            name: 'Arrowed',
            line: { start: 'dot', end: 'arrow', flipX: true, flipY: true, from: 'box', to: 'gone' },
          }),
          obj({ id: 'l2', type: 'line', name: 'Bare' }),
          obj({ id: 'l3', type: 'line', name: 'To', line: { start: 'none', end: 'none', to: 'box' } }),
        ],
      }),
    )
    const slide = part(files, 'ppt/slides/slide1.xml')
    expect(slide).toContain('flipH="1" flipV="1"')
    expect(slide).toContain('<a:stCxn id="2" idx="0"/>')
    expect(slide).not.toContain('<a:endCxn id="undefined"')
    expect(named(objs, 'Arrowed').line).toMatchObject({
      start: 'dot',
      end: 'arrow',
      flipX: true,
      flipY: true,
    })
    expect(named(objs, 'Arrowed').line!.from).toBe(named(objs, 'Box').id)
    expect(named(objs, 'Bare')).toMatchObject({
      stroke: { color: '#000000', width: 2 },
      line: { start: 'none', end: 'none' },
    })
    expect(named(objs, 'To').line!.to).toBe(named(objs, 'Box').id)
    expect(item(report, 'Connections between shapes')!.count).toBe(2)
  })

  test('tables: empty, ragged and headerless', async () => {
    const { objs } = await roundTrip(
      deckOf({
        objects: [
          obj({
            id: 't1',
            type: 'table',
            name: 'Ragged',
            table: { rows: [['a', 'b\nc'], ['d']], header: false },
          }),
          obj({ id: 't2', type: 'table', name: 'Empty', table: { rows: [], header: true } }),
        ],
      }),
    )
    expect(named(objs, 'Ragged').table).toEqual({
      rows: [
        ['a', 'b\nc'],
        ['d', ''],
      ],
      header: false,
      colWidths: [100, 100],
    })
    expect(named(objs, 'Empty').table).toEqual({ rows: [['']], header: true, colWidths: [200] })
  })

  test('charts: legends follow series count and type', async () => {
    const chart = (type: 'pie' | 'line', series: number) => ({
      type,
      title: '',
      labels: ['A'],
      series: Array.from({ length: series }, (_, i) => ({ name: 'S' + i, values: [i + 1] })),
    })
    const { files } = await roundTrip(
      deckOf({
        objects: [
          obj({ id: 'c1', type: 'chart', chart: chart('line', 1) }),
          obj({ id: 'c2', type: 'chart', chart: chart('pie', 1) }),
          obj({ id: 'c3', type: 'chart', chart: chart('line', 2) }),
        ],
      }),
    )
    expect(part(files, 'ppt/charts/chart1.xml')).not.toContain('<c:legend>')
    expect(part(files, 'ppt/charts/chart2.xml')).toContain('<c:legendPos val="r"/>')
    expect(part(files, 'ppt/charts/chart3.xml')).toContain('<c:legendPos val="r"/>')
  })

  test('images: masks, crops and alt text', async () => {
    const image = (id: string, mask: 'none' | 'circle' | 'rounded', l = 0, alt?: string) =>
      obj({
        id,
        type: 'image',
        ...(alt ? { alt } : {}),
        image: { item: UUID, crop: { l, t: 0, r: 0, b: 0 }, mask },
      })
    const { files, report, objs } = await roundTrip(
      deckOf({
        objects: [image('i1', 'none'), image('i2', 'circle', 0.25, 'Logo'), image('i3', 'rounded')],
      }),
    )
    const slide = part(files, 'ppt/slides/slide1.xml')
    expect(slide).toContain('<a:t>Image stored in DevDrive</a:t>')
    expect(slide).toContain('<a:t>Image stored in DevDrive: Logo</a:t>')
    expect(slide).toContain('prst="ellipse"')
    expect(objs.map((o) => [o.image!.mask, o.image!.crop.l, o.alt])).toEqual([
      ['none', 0, undefined],
      ['circle', 0.25, 'Logo'],
      ['rounded', 0, undefined],
    ])
    expect(item(report, 'Image cropping')!.count).toBe(1)
  })
})

describe('slides and presentation', () => {
  test.each([
    [{ type: 'fade', duration: 400 }, 'spd="fast"', '<p:fade/>', { type: 'fade', duration: 500 }],
    [{ type: 'push', duration: 750 }, 'spd="med"', '<p:push/>', { type: 'push', duration: 750 }],
    [{ type: 'zoom', duration: 2000 }, 'spd="slow"', '<p:zoom/>', { type: 'zoom', duration: 1000 }],
    [{ type: 'slide', duration: 600 }, 'spd="med"', '<p:cover/>', { type: 'slide', duration: 750 }],
  ] as const)('transition %o', async (transition, spd, tag, back) => {
    const { files, back: file } = await roundTrip(deckOf({ transition: { ...transition } }))
    const slide = part(files, 'ppt/slides/slide1.xml')
    expect(slide).toContain(spd)
    expect(slide).toContain(tag)
    expect(file.slides[0].transition).toEqual(back)
  })

  test('no transition, background images, unknown layouts and a default section', async () => {
    const deck = deckOf(
      { transition: { type: 'none', duration: 500 }, background: { image: UUID }, layout: 'missing' },
      { section: 'Later', layout: undefined },
    )
    const { files, report, back } = await roundTrip(deck)
    expect(part(files, 'ppt/slides/slide1.xml')).not.toContain('p:transition')
    const blank = deck.layouts.findIndex((l) => l.kind === 'blank') + 1
    expect(part(files, 'ppt/slides/_rels/slide1.xml.rels')).toContain(`slideLayout${blank}.xml`)
    expect(part(files, 'ppt/slides/_rels/slide2.xml.rels')).toContain(`slideLayout${blank}.xml`)
    expect(back.slides.map((s) => s.section)).toEqual(['Default Section', 'Later'])
    expect(item(report, 'Background images')!.count).toBe(1)
    expect(item(report, 'Text boxes and placeholders')).toBeUndefined()
  })

  test('without layouts a blank layout is written; a theme without names or fonts uses defaults', async () => {
    const deck = deckOf({ layout: 'layout-title' })
    deck.layouts = []
    deck.theme = { ...deck.theme, name: '', fonts: { heading: '', body: '' } }
    const { files } = writePptx(deck)
    expect(
      files.filter((f) => f.name.startsWith('ppt/slideLayouts/slideLayout')).map((f) => f.name),
    ).toEqual(['ppt/slideLayouts/slideLayout1.xml'])
    expect(part(files, 'ppt/slideLayouts/slideLayout1.xml')).toContain('type="blank"')
    const theme = part(files, 'ppt/theme/theme1.xml')
    expect(theme).toContain('name="DevDrive"')
    expect(theme).toContain('<a:latin typeface="Calibri"/>')
  })

  test('layouts without a blank layout fall back to the first one', async () => {
    const deck = deckOf({ layout: 'nope' })
    deck.layouts = deck.layouts.filter((l) => l.kind !== 'blank')
    const { files } = writePptx(deck)
    expect(part(files, 'ppt/slides/_rels/slide1.xml.rels')).toContain('slideLayout1.xml')
  })
})
