// Scene resolution: theme and placeholder inheritance (explicit values win), text defaults by role
// and surface, bullets and numbering, automatic height, shrink-to-fit and overflow, natural images,
// lines, tables, charts, connectors, caching per slide and mode, labels and titles.
import { describe, expect, test } from 'vitest'
import { blankSlides, placeholderSize } from '../model/defaults'
import type { Layout, Paragraph, Slide, SlideObject, SlidesFile } from '../model/v2'
import {
  buildScene,
  DEFAULT_PADDING,
  DEFAULT_TEXT_SIZE,
  effectiveBox,
  hints,
  INDENT,
  isEmptyText,
  layoutAsSlide,
  layoutOf,
  luminance,
  measureParagraphs,
  objectLabel,
  objectText,
  overflowIssues,
  palette,
  paragraphsText,
  slideTitle,
  templateFor,
  templateStyle,
} from './scene'

const theme = {
  id: 't',
  name: 'Test',
  fonts: { heading: 'Head', body: 'Body' },
  colors: {
    background: '#ffffff',
    text: '#111111',
    heading: '#222222',
    accent: '#ff6729',
    accent2: '#2f6fdf',
    accent3: '#1f9d6b',
    muted: '#666666',
  },
}

const obj = (id: string, extra: Partial<SlideObject> = {}): SlideObject => ({
  id,
  type: 'shape',
  x: 0,
  y: 0,
  w: 400,
  h: 200,
  rotation: 0,
  ...extra,
})
const textBody = (paragraphs: Paragraph[], extra: Partial<NonNullable<SlideObject['text']>> = {}) => ({
  paragraphs,
  autoHeight: false,
  valign: 'top' as const,
  ...extra,
})
const p = (text: string, extra: Partial<Paragraph> = {}): Paragraph => ({
  runs: text ? [{ text }] : [],
  ...extra,
})

function deck(
  objects: SlideObject[],
  opts: { layout?: Layout; slide?: Partial<Slide> } = {},
): SlidesFile {
  const f = blankSlides()
  const layouts = opts.layout ? [...f.layouts, opts.layout] : f.layouts
  return {
    ...f,
    theme,
    layouts,
    slides: [{ id: 's1', layout: opts.layout?.id, objects, notes: '', animations: [], ...opts.slide }],
  }
}
const sceneOf = (f: SlidesFile, mode: Parameters<typeof buildScene>[2] = 'edit', env = {}) =>
  buildScene(f, f.slides[0], mode, env)
const one = (f: SlidesFile, id: string, env = {}) =>
  sceneOf(f, 'edit', env).objects.find((o) => o.id === id)!

describe('layouts and templates', () => {
  test('layoutOf, templateFor and templateStyle', () => {
    const f = blankSlides()
    const s = f.slides[0]
    expect(layoutOf(f, s)!.id).toBe('layout-title')
    expect(layoutOf(f, { layout: undefined })).toBeUndefined()
    expect(templateFor(f, s, s.objects[0])!.id).toBe('ph-title')
    expect(templateFor(f, s, obj('x'))).toBeUndefined()
    expect(templateFor(f, { layout: undefined }, s.objects[0])).toBeUndefined()
    expect(templateStyle(undefined)).toEqual({})
    expect(templateStyle(f.layouts[0].objects[0])).toEqual({})
    const styled = obj('t', {
      text: textBody([{ runs: [{ text: 'x', bold: true, color: '#123456' }] }]),
    })
    expect(templateStyle(styled)).toEqual({ bold: true, color: '#123456' })
  })

  test('layoutAsSlide presents a layout as a slide', () => {
    const l = blankSlides().layouts[2]
    expect(layoutAsSlide(l)).toEqual({
      id: l.id,
      layout: l.id,
      objects: l.objects,
      notes: '',
      animations: [],
    })
  })
})

describe('colors', () => {
  test('luminance of black, white and unparseable colors', () => {
    expect(luminance('#000000')).toBe(0)
    expect(luminance('#ffffff')).toBeCloseTo(1)
    expect(luminance('ffffff')).toBeCloseTo(1)
    expect(luminance('red')).toBe(0)
    expect(luminance('#808080')).toBeCloseTo(0.2158, 3)
  })

  test('palette starts with the theme accents', () => {
    expect(palette(theme).slice(0, 4)).toEqual(['#ff6729', '#2f6fdf', '#1f9d6b', '#666666'])
    expect(palette(theme)).toHaveLength(8)
  })
})

describe('text resolution', () => {
  test('role defaults: fonts, sizes, colors and weight; white text on dark surfaces', () => {
    const roles = ['title', 'subtitle', 'body'] as const
    const f = deck(roles.map((r) => obj(r, { type: 'text', placeholder: r, text: textBody([p('x')]) })))
    const [title, subtitle, body] = roles.map((r) => one(f, r).text!.paragraphs[0])
    expect(title).toMatchObject({
      font: 'Head',
      size: placeholderSize.title,
      color: '#222222',
      bold: true,
    })
    expect(subtitle).toMatchObject({
      font: 'Head',
      size: placeholderSize.subtitle,
      color: '#666666',
      bold: false,
    })
    expect(body).toMatchObject({
      font: 'Body',
      size: placeholderSize.body,
      color: '#111111',
      bold: false,
    })
    const plain = deck([obj('t', { type: 'text', text: textBody([p('x')]) })])
    expect(one(plain, 't').text!.paragraphs[0]).toMatchObject({ size: DEFAULT_TEXT_SIZE, font: 'Body' })
    // A dark fill or a dark slide background turns default text white.
    const darkFill = deck([obj('t', { fill: '#000000', text: textBody([p('x')]) })])
    expect(one(darkFill, 't').text!.paragraphs[0].color).toBe('#ffffff')
    const darkBg = deck([obj('t', { type: 'text', text: textBody([p('x')]) })], {
      slide: { background: { color: '#101010' } },
    })
    expect(one(darkBg, 't').text!.paragraphs[0].color).toBe('#ffffff')
    expect(sceneOf(darkBg).background).toBe('#101010')
  })

  test('bullets: numbering per level resets when the level closes; discs cycle by level; dashes', () => {
    const paras: Paragraph[] = [
      p('a', { bullet: 'number' }),
      p('b', { bullet: 'number' }),
      p('b1', { bullet: 'number', level: 1 }),
      p('b2', { bullet: 'number', level: 1 }),
      p('c', { bullet: 'number' }),
      p('c1', { bullet: 'number', level: 1 }),
      p('d', { bullet: 'disc', level: 0 }),
      p('d1', { bullet: 'disc', level: 1 }),
      p('d3', { bullet: 'disc', level: 3 }),
      p('e', { bullet: 'dash', level: 2 }),
      p('n', { bullet: 'number' }),
      p('plain'),
    ]
    const f = deck([obj('t', { type: 'text', text: textBody(paras) })])
    const out = one(f, 't').text!.paragraphs
    expect(out.map((x) => x.marker)).toEqual([
      '1.',
      '2.',
      '1.',
      '2.',
      '3.',
      '1.',
      '•',
      '◦',
      '•',
      '–',
      '1.',
      undefined,
    ])
    const size = DEFAULT_TEXT_SIZE
    expect(out[2]).toMatchObject({ level: 1, markerX: INDENT, indent: INDENT + size * 1.2 })
    expect(out[11]).toMatchObject({ bullet: 'none', indent: 0, markerX: 0 })
  })

  test('paragraph and run styling inherit from the layout placeholder unless set explicitly', () => {
    const tplRun = {
      text: '',
      bold: true,
      italic: true,
      underline: true,
      strike: true,
      color: '#abcdef',
      font: 'TplFont',
      highlight: '#ffff00',
      size: 50,
    }
    const layout: Layout = {
      id: 'lx',
      name: 'X',
      kind: 'title-body',
      objects: [
        obj('tpl', {
          type: 'text',
          placeholder: 'body',
          fill: '#00ff00',
          opacity: 0.5,
          radius: 8,
          shadow: { x: 1, y: 2, blur: 3, color: '#000000' },
          stroke: { color: '#ff0000', width: 2, dash: true },
          text: textBody(
            [{ runs: [tplRun], bullet: 'dash', align: 'right', lineHeight: 1.5, spaceAfter: 9 }],
            {
              padding: 30,
              fit: 'shrink',
            },
          ),
        }),
      ],
    }
    const f = deck(
      [
        obj('inherit', { type: 'text', placeholder: 'body', text: textBody([p('Hello')]) }),
        obj('explicit', {
          type: 'text',
          placeholder: 'body',
          fill: 'none',
          opacity: 1,
          text: textBody(
            [
              {
                runs: [
                  {
                    text: 'Hi',
                    bold: false,
                    italic: false,
                    underline: false,
                    strike: false,
                    color: '#000001',
                    font: 'Own',
                    highlight: '#00ffff',
                    size: 20,
                    link: 'https://x.test',
                    baseline: 'super',
                  },
                ],
                bullet: 'none',
                align: 'center',
                lineHeight: 1,
                spaceAfter: 0,
              },
            ],
            { padding: 4 },
          ),
        }),
      ],
      { layout },
    )
    const a = one(f, 'inherit')
    expect(a).toMatchObject({
      fill: '#00ff00',
      opacity: 0.5,
      radius: 8,
      shadow: { x: 1, y: 2, blur: 3, color: '#000000' },
      stroke: { color: '#ff0000', width: 2, dash: true },
    })
    expect(a.text!.padding).toBe(30)
    expect(a.text!.paragraphs[0]).toMatchObject({
      bullet: 'dash',
      marker: '–',
      align: 'right',
      lineHeight: 1.5,
      spaceAfter: 9,
      size: 50,
      font: 'TplFont',
      color: '#abcdef',
      bold: true,
    })
    expect(a.text!.paragraphs[0].runs[0]).toEqual({
      text: 'Hello',
      bold: true,
      italic: true,
      underline: true,
      strike: true,
      color: '#abcdef',
      size: 50,
      font: 'TplFont',
      highlight: '#ffff00',
      link: undefined,
      baseline: undefined,
    })
    const b = one(f, 'explicit')
    expect(b.fill).toBeUndefined()
    expect(b.opacity).toBe(1)
    expect(b.text!.padding).toBe(4)
    expect(b.text!.paragraphs[0]).toMatchObject({
      bullet: 'none',
      align: 'center',
      lineHeight: 1,
      spaceAfter: 0,
    })
    expect(b.text!.paragraphs[0].runs[0]).toEqual({
      text: 'Hi',
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      color: '#000001',
      size: 20,
      font: 'Own',
      highlight: '#00ffff',
      link: 'https://x.test',
      baseline: 'super',
    })
  })

  test('paragraph defaults come from the first run with text, else the first run, else the style', () => {
    const f = deck([
      obj('t', {
        type: 'text',
        text: textBody([
          {
            runs: [
              { text: '', size: 10, font: 'A' },
              { text: 'x', size: 60, font: 'B', bold: true, color: '#010101' },
            ],
          },
          { runs: [{ text: '', size: 11 }] },
          { runs: [] },
        ]),
      }),
    ])
    const [a, b, c] = one(f, 't').text!.paragraphs
    expect(a).toMatchObject({ size: 60, font: 'B', bold: true, color: '#010101' })
    expect(b.size).toBe(11)
    expect(c).toMatchObject({ size: DEFAULT_TEXT_SIZE, font: 'Body', bold: false, color: '#111111' })
  })

  test('measureParagraphs keeps what layout needs', () => {
    const f = deck([obj('t', { type: 'text', text: textBody([p('Hi', { align: 'center' })]) })])
    const m = measureParagraphs(one(f, 't').text!.paragraphs)
    expect(m).toEqual([
      {
        runs: [{ text: 'Hi', size: 32, bold: false, italic: false, font: 'Body' }],
        size: 32,
        lineHeight: 1.2,
        spaceAfter: 0,
        indent: 0,
        align: 'center',
      },
    ])
  })
})

describe('text sizing', () => {
  const long = 'word '.repeat(200)

  test('automatic height grows to the content and is at least one line', () => {
    const f = deck([
      obj('grow', { type: 'text', h: 10, text: textBody([p(long)], { autoHeight: true }) }),
      obj('empty', { type: 'text', h: 999, text: textBody([], { autoHeight: true }) }),
    ])
    const grow = one(f, 'grow')
    expect(grow.h).toBeGreaterThan(200)
    expect(grow.h).toBeCloseTo(grow.text!.contentHeight)
    expect(grow.text!.overflow).toBe(false)
    expect(one(f, 'empty').h).toBeCloseTo(32 * 1.2 + DEFAULT_PADDING * 2)
  })

  test('fixed boxes overflow; shrink-to-fit scales text down; empty boxes never overflow', () => {
    const f = deck([
      obj('over', { type: 'text', h: 60, text: textBody([p(long)]) }),
      obj('shrink', {
        type: 'text',
        h: 200,
        text: textBody([p('word '.repeat(40))], { fit: 'shrink' }),
      }),
      obj('hopeless', { type: 'text', h: 30, text: textBody([p(long.repeat(5))], { fit: 'shrink' }) }),
      obj('fits', { type: 'text', h: 500, text: textBody([p('short')]) }),
      obj('blank', { type: 'text', h: 1, text: textBody([p('')]) }),
    ])
    expect(one(f, 'over').text).toMatchObject({ overflow: true, scale: 1 })
    const s = one(f, 'shrink').text!
    expect(s.overflow).toBe(false)
    expect(s.scale).toBeLessThan(1)
    expect(s.scale).toBeGreaterThan(0.3)
    expect(one(f, 'hopeless').text).toMatchObject({ overflow: true, scale: 0.3 })
    expect(one(f, 'fits').text).toMatchObject({ overflow: false, scale: 1 })
    expect(one(f, 'blank').text).toMatchObject({ overflow: false, empty: true })
  })

  test('overflowIssues lists overflowing text across the deck with a label', () => {
    const f = deck([obj('over', { type: 'text', h: 60, text: textBody([p(long)]) }), obj('ok')])
    expect(overflowIssues(f)).toEqual([
      {
        slide: 's1',
        object: 'over',
        index: 0,
        label: 'Slide 1 · Text box “word word word word word word w…”',
      },
    ])
    expect(overflowIssues(blankSlides())).toEqual([])
  })
})

describe('placeholders and modes', () => {
  test('empty text placeholders carry hints and are dropped outside the editing stage', () => {
    const f = deck([
      obj('title', { type: 'text', placeholder: 'title', text: textBody([p('')]) }),
      obj('notext', { type: 'text', placeholder: 'body' }),
      obj('imgph', { type: 'image', placeholder: 'image', text: textBody([p('ignored')]) }),
      obj('shape', { text: textBody([]) }),
    ])
    const edit = sceneOf(f)
    const t = edit.objects.find((o) => o.id === 'title')!
    expect(t.empty).toBe(true)
    expect(t.text!.hint).toBe(hints.title)
    expect(edit.objects.find((o) => o.id === 'notext')!.empty).toBe(true)
    // Text on an image is not rendered.
    expect(edit.objects.find((o) => o.id === 'imgph')!.text).toBeUndefined()
    // An empty shape label is not a placeholder.
    const sh = edit.objects.find((o) => o.id === 'shape')!
    expect(sh.empty).toBeUndefined()
    expect(sh.text!.hint).toBeUndefined()
    for (const mode of ['thumbnail', 'present', 'export'] as const)
      expect(sceneOf(f, mode).objects.map((o) => o.id)).toEqual(['imgph', 'shape'])
  })
})

describe('object kinds', () => {
  test('shapes default to a rect with the accent fill; non-shapes have no default fill', () => {
    const f = deck([
      obj('s'),
      obj('t', { type: 'text', text: textBody([p('x')]) }),
      obj('k', { shape: 'star' }),
    ])
    expect(one(f, 's')).toMatchObject({
      shape: 'rect',
      fill: '#ff6729',
      radius: 0,
      opacity: 1,
      rotation: 0,
    })
    expect(one(f, 't')).toMatchObject({ shape: undefined, fill: undefined })
    expect(one(f, 'k').shape).toBe('star')
  })

  test('scene objects copy identity fields and normalize missing ones', () => {
    const f = deck([
      obj('o', {
        name: 'N',
        locked: true,
        group: 'g',
        alt: 'Alt',
        stroke: { color: '#000000', width: 1 },
      }),
    ])
    expect(one(f, 'o')).toMatchObject({
      name: 'N',
      locked: true,
      group: 'g',
      alt: 'Alt',
      stroke: { color: '#000000', width: 1, dash: false },
    })
    const bare = deck([{ id: 'b', type: 'shape', x: 0, y: 0, w: 1, h: 1 } as SlideObject])
    expect(one(bare, 'b')).toMatchObject({ rotation: 0, locked: false, alt: '' })
  })

  test('images: natural height from env, crop, mask and source', () => {
    const item = '00000000-0000-4000-8000-000000000001'
    const img = obj('i', {
      type: 'image',
      w: 400,
      h: 10,
      image: { item, crop: { l: 0, t: 0, r: 0.5, b: 0 }, mask: 'circle', natural: true },
    })
    const f = deck([
      img,
      obj('j', {
        type: 'image',
        h: 10,
        image: { item, crop: { l: 0, t: 0, r: 0, b: 0 }, mask: 'none' },
      }),
    ])
    const env = {
      natural: () => ({ width: 800, height: 400 }),
      src: (id: string) => 'https://img/' + id,
    }
    const i = one(f, 'i', env)
    expect(i.h).toBe(400)
    expect(i.image).toEqual({
      item,
      crop: { l: 0, t: 0, r: 0.5, b: 0 },
      mask: 'circle',
      src: 'https://img/' + item,
    })
    // Images not marked natural keep their stored height.
    expect(one(f, 'j', env).h).toBe(10)
    // Unknown natural size: stored height, no source.
    expect(one(f, 'i')).toMatchObject({ h: 10, image: { src: undefined } })
  })

  test('lines resolve endpoints, markers and stroke defaults', () => {
    const f = deck([
      obj('l', { type: 'line', w: 100, h: 50, line: { start: 'dot', end: 'arrow', flipX: true } }),
      obj('m', { type: 'line', w: 10, h: 0, stroke: { color: '#ff0000', width: 9, dash: true } }),
    ])
    expect(one(f, 'l').line).toEqual({
      a: { x: 100, y: 0 },
      b: { x: 0, y: 50 },
      start: 'dot',
      end: 'arrow',
      color: '#111111',
      width: 4,
      dash: false,
      from: undefined,
      to: undefined,
    })
    expect(one(f, 'm').line).toMatchObject({
      start: 'none',
      end: 'none',
      color: '#ff0000',
      width: 9,
      dash: true,
    })
  })

  test('tables: column widths from stored proportions, equal otherwise; header colors by contrast', () => {
    const rows = [
      ['a', 'b'],
      ['c', 'd'],
    ]
    const f = deck([
      obj('t1', {
        type: 'table',
        w: 300,
        h: 100,
        table: { rows, header: true, colWidths: [1, 2] },
        fill: '#eeeeee',
      }),
      obj('t2', { type: 'table', w: 300, h: 100, table: { rows, header: false, colWidths: [1] } }),
      obj('t3', { type: 'table', w: 300, h: 100, table: { rows, header: false, colWidths: [0, 0] } }),
      obj('t4', { type: 'table', w: 300, h: 10, table: { rows: [], header: false } }),
    ])
    const t1 = one(f, 't1').table!
    expect(t1.colWidths).toEqual([100, 200])
    expect(t1).toMatchObject({
      rowHeight: 50,
      size: 21,
      font: 'Body',
      color: '#111111',
      headerFill: '#ff6729',
      fill: '#eeeeee',
    })
    // Header text is white on the (fairly dark) orange accent.
    expect(t1.headerColor).toBe('#ffffff')
    expect(one(f, 't2').table!.colWidths).toEqual([150, 150])
    expect(one(f, 't3').table!.colWidths).toEqual([0, 0])
    const t4 = one(f, 't4').table!
    expect(t4).toMatchObject({ colWidths: [300], rowHeight: 10, size: 10 })
    const light = { ...f, theme: { ...theme, colors: { ...theme.colors, accent: '#ffff99' } } }
    expect(buildScene(light, light.slides[0]).objects[0].table!.headerColor).toBe('#222222')
  })

  test('charts carry theme styling', () => {
    const chart = { type: 'line' as const, title: 'T', labels: [], series: [] }
    const f = deck([obj('c', { type: 'chart', chart })])
    expect(one(f, 'c').chart).toEqual({
      ...chart,
      font: 'Body',
      color: '#222222',
      muted: '#666666',
      palette: palette(theme),
    })
  })
})

describe('connectors', () => {
  const line = (id: string, from?: string, to?: string, at = 0) =>
    obj(id, {
      type: 'line',
      x: at,
      y: at,
      w: 10 + at / 3,
      h: 10 + at / 3,
      line: { start: 'none', end: 'none', from, to },
    })

  test('attached ends sit on the edges of the joined objects; loose ends stay put', () => {
    const f = deck([
      obj('a', { x: 0, y: 0, w: 100, h: 100 }),
      obj('b', { x: 400, y: 0, w: 100, h: 100 }),
      line('both', 'a', 'b'),
      line('fromOnly', 'a', undefined, 300),
      line('toOnly', undefined, 'b'),
      line('self', 'self'),
      line('ghost', 'missing'),
    ])
    const s = sceneOf(f)
    const get = (id: string) => s.objects.find((o) => o.id === id)!
    expect(get('both').line).toMatchObject({ a: { x: 100, y: 50 }, b: { x: 400, y: 50 } })
    expect(get('both')).toMatchObject({ x: 100, y: 50, w: 300, h: 0, rotation: 0 })
    // From a toward the loose end (410, 410): leaves a through its bottom-right corner.
    const fo = get('fromOnly').line!
    expect(fo.b).toEqual({ x: 410, y: 410 })
    expect(fo.a.x).toBeCloseTo(100)
    expect(fo.a.y).toBeCloseTo(100)
    expect(get('toOnly').line!.a).toEqual({ x: 0, y: 0 })
    expect(get('toOnly').line!.b.x).toBe(400)
    expect(get('toOnly').line!.b.y).toBeCloseTo(50 - 50 / 9)
    // A connector attached to itself is left alone, and a missing target counts as loose.
    expect(get('self').line).toMatchObject({ a: { x: 0, y: 0 }, b: { x: 10, y: 10 } })
    expect(get('ghost').line).toMatchObject({ a: { x: 0, y: 0 }, b: { x: 10, y: 10 } })
  })
})

describe('caching', () => {
  test('identical inputs return the cached scene; mode, env and version make new ones', () => {
    const f = deck([obj('a')])
    const s = f.slides[0]
    const a = buildScene(f, s)
    expect(buildScene(f, s)).toBe(a)
    const env = { version: 1 }
    expect(buildScene(f, s, 'present')).not.toBe(a)
    expect(buildScene(f, s, 'edit', env)).not.toBe(a)
    // Only the six most recent variants are kept.
    for (let v = 2; v < 10; v++) buildScene(f, s, 'edit', { version: v })
    expect(buildScene(f, s)).not.toBe(a)
  })

  test('background images resolve through the env', () => {
    const image = '00000000-0000-4000-8000-000000000002'
    const f = deck([], { slide: { background: { image } } })
    expect(sceneOf(f, 'edit', { src: (id: string) => 'u:' + id }).backgroundImage).toBe('u:' + image)
    expect(sceneOf(f, 'edit', {}).backgroundImage).toBeUndefined()
    expect(sceneOf(deck([])).background).toBe('#ffffff')
  })

  test('effectiveBox reads rendered geometry', () => {
    const f = deck([obj('a', { rotation: 15 })])
    expect(effectiveBox(sceneOf(f), 'a')).toEqual({ x: 0, y: 0, w: 400, h: 200, rotation: 15 })
    expect(effectiveBox(sceneOf(f), 'zz')).toBeUndefined()
  })
})

describe('labels and text', () => {
  test('paragraphsText, isEmptyText and objectText', () => {
    expect(paragraphsText([p('a'), p(''), p('b')])).toBe('a\n\nb')
    expect(isEmptyText(undefined)).toBe(true)
    expect(isEmptyText([p(''), { runs: [{ text: '' }] }])).toBe(true)
    expect(isEmptyText([p('x')])).toBe(false)
    expect(objectText(obj('t', { text: textBody([p('hi')]) }))).toBe('hi')
    expect(objectText(obj('t', { table: { rows: [['a', 'b'], ['c']], header: false } }))).toBe('a\tb\nc')
    expect(objectText(obj('c', { chart: { type: 'pie', title: 'Pie', labels: [], series: [] } }))).toBe(
      'Pie',
    )
    expect(objectText(obj('s'))).toBe('')
  })

  test('objectLabel names kinds and placeholders and quotes a short excerpt', () => {
    const lab = (o: Partial<SlideObject>) => objectLabel(obj('x', o))
    expect(lab({ type: 'text' })).toBe('Text box')
    expect(lab({})).toBe('Shape')
    expect(lab({ type: 'image' })).toBe('Image')
    expect(lab({ type: 'line' })).toBe('Line')
    expect(lab({ type: 'line', line: { start: 'none', end: 'none', to: 'a' } })).toBe('Connector')
    expect(lab({ type: 'line', line: { start: 'none', end: 'none', from: 'a' } })).toBe('Connector')
    expect(lab({ type: 'table' })).toBe('Table')
    expect(lab({ type: 'chart' })).toBe('Chart')
    expect(lab({ name: 'Logo' })).toBe('Logo')
    const roles = {
      title: 'Title',
      subtitle: 'Subtitle',
      body: 'Body',
      body2: 'Body',
      image: 'Image placeholder',
      chart: 'Chart placeholder',
      footer: 'Footer',
    } as const
    for (const [role, label] of Object.entries(roles))
      expect(lab({ type: 'text', placeholder: role as keyof typeof roles, name: 'ignored' })).toBe(label)
    expect(lab({ type: 'text', text: textBody([p('  Quarterly plan'), p('second')]) })).toBe(
      'Text box “Quarterly plan”',
    )
    expect(lab({ type: 'text', text: textBody([p('x'.repeat(40))]) })).toBe(
      'Text box “' + 'x'.repeat(31) + '…”',
    )
  })

  test('slideTitle prefers a filled title, then any text, and caps at 80 characters', () => {
    const title = obj('t', {
      type: 'text',
      placeholder: 'title',
      text: textBody([p('  The title\nline two')]),
    })
    const emptyTitle = obj('e', { type: 'text', placeholder: 'title', text: textBody([p('')]) })
    const body = obj('b', { type: 'text', text: textBody([p('Body text')]) })
    const s = (objects: SlideObject[]): Slide => ({ id: 's', objects, notes: '', animations: [] })
    expect(slideTitle(s([body, title]))).toBe('The title')
    expect(slideTitle(s([emptyTitle, body]))).toBe('Body text')
    expect(slideTitle(s([emptyTitle, obj('x')]))).toBe('')
    expect(
      slideTitle(s([obj('l', { type: 'text', text: textBody([p('y'.repeat(100))]) })])),
    ).toHaveLength(80)
  })
})
