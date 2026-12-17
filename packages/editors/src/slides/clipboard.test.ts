// @vitest-environment jsdom
// Slides clipboard: copy payloads (fragment, text, HTML), fragment validation, HTML to text (DOM and
// string fallback), and paste planning for slides, objects, sheet cells, charts, Docs text, images
// and plain text, including the local fallback when the shared converter has nothing.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import type { SlideObject, SlidesFile } from '../model/v2'
import {
  copyObjects,
  copySlides,
  FRAGMENT_MIME,
  htmlToText,
  parseFragment,
  planPaste,
  textBox,
  textOfParagraphs,
} from './clipboard'
import { deterministicIds } from './testkit'

const convert = vi.hoisted(() => ({ mode: 'real' as 'real' | 'throw' | 'empty' }))
vi.mock('../interop/fragments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../interop/fragments')>()
  return {
    ...mod,
    fragmentToObjects: (...args: Parameters<typeof mod.fragmentToObjects>) => {
      if (convert.mode === 'throw') throw new Error('converter failed')
      if (convert.mode === 'empty') return []
      return mod.fragmentToObjects(...args)
    },
  }
})

let restoreIds: () => void
beforeEach(() => {
  restoreIds = deterministicIds()
  convert.mode = 'real'
})
afterEach(() => {
  restoreIds()
  vi.unstubAllGlobals()
})

const text = (id: string, paragraphs: NonNullable<SlideObject['text']>['paragraphs']): SlideObject => ({
  id,
  type: 'text',
  x: 0,
  y: 0,
  w: 100,
  h: 50,
  rotation: 0,
  text: { paragraphs, autoHeight: false, valign: 'top' },
})
const table: SlideObject = {
  id: 'tb',
  type: 'table',
  x: 0,
  y: 0,
  w: 100,
  h: 50,
  rotation: 0,
  table: {
    rows: [
      ['Name', 'Q<1>'],
      ['A & B', '2'],
    ],
    header: true,
  },
}
const chart = (title: string): SlideObject => ({
  id: 'ch',
  type: 'chart',
  x: 0,
  y: 0,
  w: 100,
  h: 50,
  rotation: 0,
  chart: { type: 'column', title, labels: [], series: [] },
})
const shape: SlideObject = { id: 'sh', type: 'shape', x: 0, y: 0, w: 10, h: 10, rotation: 0 }

describe('copy', () => {
  test('copyObjects: fragment with source, text of text-bearing objects, escaped HTML with marks', () => {
    const t = text('t', [
      {
        runs: [
          { text: 'Bold', bold: true },
          { text: ' it', italic: true },
          { text: ' u', underline: true },
          { text: ' link', link: 'https://x.test/?a=1&b=2' },
        ],
      },
      { runs: [{ text: '<plain>' }] },
    ])
    const source = { item: 'deck-1', kind: 'slides' as const, name: 'Deck' }
    const p = copyObjects([t, table, chart('Sales'), chart(''), shape], source)
    expect(p.fragment.source).toEqual(source)
    expect(p.fragment.objects).toHaveLength(5)
    // Deep copy: later edits to the source don't leak into the clipboard.
    expect(p.fragment.objects![0]).not.toBe(t)
    expect(p.text).toBe('Bold it u link\n<plain>\nName\tQ<1>\nA & B\t2\nSales')
    expect(p.html).toBe(
      '<p><b>Bold</b><i> it</i><u> u</u><a href="https://x.test/?a=1&amp;b=2"> link</a></p><p>&lt;plain&gt;</p>' +
        '<table><tr><th>Name</th><th>Q&lt;1&gt;</th></tr><tr><td>A &amp; B</td><td>2</td></tr></table>' +
        '<p>Sales</p><p>Chart</p>',
    )
    expect(copyObjects([]).fragment).toEqual({ v: 1, objects: [] })
    // A table without a header row uses plain cells.
    expect(copyObjects([{ ...table, table: { ...table.table!, header: false } }]).html).not.toContain(
      '<th>',
    )
  })

  test('copySlides carries the slides and their objects, text per slide and HTML sections', () => {
    let f = blankSlides()
    const s1 = { ...f.slides[0], id: 's1', objects: [text('a', [{ runs: [{ text: 'One' }] }])] }
    const s2 = { ...f.slides[0], id: 's2', objects: [text('b', [{ runs: [{ text: 'Two' }] }]), shape] }
    f = { ...f, slides: [s1, s2] }
    const p = copySlides(f, ['s2', 's1'], { item: 'd', kind: 'slides', name: 'D' })
    expect(p.fragment.slides!.map((s) => s.id)).toEqual(['s1', 's2'])
    expect(p.fragment.objects!.map((o) => o.id)).toEqual(['a', 'b', 'sh'])
    expect(p.text).toBe('One\n\nTwo')
    expect(p.html).toBe('<section><p>One</p></section><section><p>Two</p></section>')
    expect(copySlides(f, ['s1']).fragment).not.toHaveProperty('source')
  })
})

describe('parseFragment', () => {
  test('rejects empty, malformed and wrong-version data', () => {
    expect(parseFragment(null)).toBeNull()
    expect(parseFragment(undefined)).toBeNull()
    expect(parseFragment('')).toBeNull()
    expect(parseFragment('{not json')).toBeNull()
    expect(parseFragment('null')).toBeNull()
    expect(parseFragment('"str"')).toBeNull()
    expect(parseFragment('{"v":2}')).toBeNull()
  })

  test('drops invalid objects and slides, and non-array lists', () => {
    const f = blankSlides()
    const good = f.slides[0]
    const data = JSON.stringify({
      v: 1,
      objects: [shape, { id: 'bad', type: 'nope' }],
      slides: [good, { id: 'bad' }],
    })
    const out = parseFragment(data)!
    expect(out.objects!.map((o) => o.id)).toEqual(['sh'])
    expect(out.slides!.map((s) => s.id)).toEqual([good.id])
    const odd = parseFragment(JSON.stringify({ v: 1, objects: 'x', slides: { a: 1 } }))!
    expect(odd).toEqual({ v: 1 })
  })
})

describe('textBox and htmlToText', () => {
  test('textBox: one paragraph per line, width from the longest line, centered', () => {
    const size = { width: 1920, height: 1080 }
    const t = textBox('Hello\r\n\r\nWorld', size)
    expect(t.text!.paragraphs).toEqual([
      { runs: [{ text: 'Hello' }] },
      { runs: [] },
      { runs: [{ text: 'World' }] },
    ])
    expect(t.w).toBe(320)
    expect(t.x).toBe(800)
    expect(t.y).toBe(378)
    expect(t.text!.autoHeight).toBe(true)
    // Long lines widen the box up to 60% of the slide.
    expect(textBox('x'.repeat(30), size).w).toBe(30 * 18 + 24)
    expect(textBox('x'.repeat(500), size).w).toBe(1152)
  })

  test('DOM conversion drops scripts and styles and turns blocks and cells into line breaks and tabs', () => {
    const html =
      '<style>p{}</style><script>alert(1)</script><p>One<br>Two</p><div>Three</div>' +
      '<table><tr><td>a</td><td>b</td></tr></table><p></p><p></p><p></p><h2>End</h2>'
    expect(htmlToText(html)).toBe('One\nTwo\nThree\na\tb\n\nEnd')
  })

  test('string conversion is used where DOMParser is unavailable', () => {
    vi.stubGlobal('DOMParser', undefined)
    expect(
      htmlToText(
        '<style>x</style><p>A&nbsp;&lt;b&gt; &quot;q&quot; &#39;s&#39; &amp;</p><br/><div>C</div><script>y</script>',
      ),
    ).toBe(`A <b> "q" 's' &\n\nC`)
  })

  test('textOfParagraphs joins paragraphs with line breaks', () => {
    expect(textOfParagraphs([{ runs: [{ text: 'a' }, { text: 'b' }] }, { runs: [] }])).toBe('ab\n')
  })
})

describe('planPaste', () => {
  const deck = (): SlidesFile => blankSlides()
  const frag = (v: object) => JSON.stringify({ v: 1, ...v })

  test('whole slides paste as slides unless objects are preferred', () => {
    const f = deck()
    const s = f.slides[0]
    const both = frag({ slides: [s], objects: s.objects })
    expect(planPaste(f, { fragment: frag({ slides: [s] }) })).toEqual({ kind: 'slides', slides: [s] })
    expect(planPaste(f, { fragment: both }, { preferSlides: true }).kind).toBe('slides')
    const objs = planPaste(f, { fragment: both })
    expect(objs.kind).toBe('objects')
  })

  test('objects get fresh IDs and an offset only when pasted onto their own slide', () => {
    const f = deck()
    const s = { ...f.slides[0], objects: [shape] }
    const elsewhere = planPaste(f, { fragment: frag({ objects: [shape] }) })
    expect(elsewhere).toMatchObject({ kind: 'objects', objects: [{ x: 0, y: 0 }] })
    if (elsewhere.kind !== 'objects') throw new Error()
    expect(elsewhere.objects[0].id).not.toBe('sh')
    const same = planPaste(f, { fragment: frag({ objects: [shape] }) }, { slide: s })
    expect(same).toMatchObject({ objects: [{ x: 20, y: 20 }] })
    expect(
      planPaste(f, { fragment: frag({ objects: [shape] }) }, { slide: s, offset: 7 }),
    ).toMatchObject({
      objects: [{ x: 7, y: 7 }],
    })
    // A different slide: no offset.
    expect(planPaste(f, { fragment: frag({ objects: [shape] }) }, { slide: f.slides[0] })).toMatchObject(
      {
        objects: [{ x: 0 }],
      },
    )
  })

  test('sheet cells become an editable table with a note', () => {
    const f = deck()
    const cells = { rows: [[{ v: 'Name', display: 'Name' }], [{ v: 1, display: '1' }]] }
    const p = planPaste(f, { fragment: frag({ cells }) })
    expect(p).toMatchObject({ kind: 'objects', note: 'Pasted cells as an editable table' })
    if (p.kind !== 'objects') throw new Error()
    expect(p.objects[0].table!.rows).toEqual([['Name'], ['1']])
  })

  test('charts become snapshots with a note', () => {
    const f = deck()
    const chartFrag = {
      spec: { type: 'line', title: 'Rev', colors: ['#112233'] },
      data: { labels: ['a'], series: [{ name: 'S', values: [1] }] },
    }
    const p = planPaste(f, { fragment: frag({ chart: chartFrag }) })
    expect(p).toMatchObject({
      kind: 'objects',
      note: 'Pasted a chart snapshot. Values won’t update from the sheet.',
    })
  })

  test('Docs text pastes without a note; a fragment with nothing usable falls through to text', () => {
    const f = deck()
    const doc = [{ type: 'paragraph', content: [{ type: 'text', text: 'From Docs' }] }]
    const p = planPaste(f, { fragment: frag({ doc }) })
    expect(p.kind).toBe('objects')
    if (p.kind !== 'objects') throw new Error()
    expect(p.note).toBeUndefined()
    expect(p.objects[0].text!.paragraphs[0].runs[0].text).toBe('From Docs')
    expect(planPaste(f, { fragment: frag({}), text: 'plain' })).toMatchObject({
      kind: 'objects',
      objects: [{ text: { paragraphs: [{ runs: [{ text: 'plain' }] }] } }],
    })
  })

  test('images alone get guidance; with text the text wins; nothing gives none', () => {
    const f = deck()
    const note = 'To add an image, upload it to Drive and use Insert › Image from Drive.'
    expect(planPaste(f, { images: 1 })).toEqual({ kind: 'image', note })
    expect(planPaste(f, { images: 1, text: 'caption' }).kind).toBe('objects')
    expect(planPaste(f, { images: 1, html: '<p></p>' })).toEqual({ kind: 'image', note })
    expect(planPaste(f, { html: '<p>  </p>', text: '  ' })).toEqual({ kind: 'none' })
    expect(planPaste(f, {})).toEqual({ kind: 'none' })
  })

  test('HTML text is preferred over plain text, plain text is the fallback', () => {
    const f = deck()
    const html = planPaste(f, { html: '<p>Rich</p>', text: 'Plain' })
    expect(html).toMatchObject({ objects: [{ text: { paragraphs: [{ runs: [{ text: 'Rich' }] }] } }] })
    const plain = planPaste(f, { html: '<p></p>', text: 'Plain' })
    expect(plain).toMatchObject({ objects: [{ text: { paragraphs: [{ runs: [{ text: 'Plain' }] }] } }] })
  })
})

describe('planPaste local fallback (shared converter fails or returns nothing)', () => {
  const f = blankSlides()
  const frag = (v: object) => JSON.stringify({ v: 1, ...v })

  test('cells: values fill in for missing display text, rows are padded and capped', () => {
    convert.mode = 'throw'
    const cells = {
      rows: [[{ display: 'H1' }, { v: 'H2' }, {}], [{ v: 'only' }]],
    }
    const p = planPaste(f, { fragment: frag({ cells }) })
    expect(p).toMatchObject({ kind: 'objects', note: 'Pasted cells as an editable table' })
    if (p.kind !== 'objects') throw new Error()
    const t = p.objects[0]
    expect(t.type).toBe('table')
    expect(t.table).toEqual({
      rows: [
        ['H1', 'H2', ''],
        ['only', '', ''],
      ],
      header: true,
    })
    expect([t.w, t.h]).toEqual([660, 120])
    expect([t.x, t.y]).toEqual([630, 480])
  })

  test('chart: a centered snapshot with series colors and alt text', () => {
    convert.mode = 'empty'
    const chart = {
      spec: { type: 'pie', title: 'Mix', colors: ['#aa0000'] },
      data: {
        labels: ['a', 'b'],
        series: [
          { name: 'S1', values: [1, 2] },
          { name: 'S2', values: [3, null] },
        ],
      },
    }
    const p = planPaste(f, { fragment: frag({ chart }) })
    expect(p).toMatchObject({
      kind: 'objects',
      note: 'Pasted a chart snapshot. Values won’t update from the sheet.',
    })
    if (p.kind !== 'objects') throw new Error()
    const o = p.objects[0]
    expect(o).toMatchObject({ type: 'chart', alt: 'Chart: Mix', w: 1152, h: 648, x: 384, y: 216 })
    expect(o.chart!.series).toEqual([
      { name: 'S1', values: [1, 2], color: '#aa0000' },
      { name: 'S2', values: [3, null] },
    ])
    const untitled = planPaste(f, {
      fragment: frag({ chart: { ...chart, spec: { ...chart.spec, title: '' } } }),
    })
    if (untitled.kind !== 'objects') throw new Error()
    expect(untitled.objects[0].alt).toBe('Chart')
  })

  test('Docs nodes: nested text with paragraph and heading breaks; blank docs paste nothing', () => {
    convert.mode = 'empty'
    const doc = [
      { type: 'heading', content: [{ type: 'text', text: 'Title' }] },
      {
        type: 'bulletList',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item' }] }],
      },
      { type: 'horizontalRule' },
    ]
    const p = planPaste(f, { fragment: frag({ doc }) })
    if (p.kind !== 'objects') throw new Error(p.kind)
    expect(p.note).toBeUndefined()
    expect(p.objects[0].text!.paragraphs.map((x) => x.runs.map((r) => r.text).join(''))).toEqual([
      'Title',
      'item',
    ])
    expect(planPaste(f, { fragment: frag({ doc: [{ type: 'paragraph' }] }) })).toEqual({ kind: 'none' })
    expect(planPaste(f, { fragment: frag({ cells: { rows: [] } }) })).toEqual({ kind: 'none' })
  })
})

describe('fragment MIME', () => {
  test('is re-exported for the editor', () => {
    expect(FRAGMENT_MIME).toMatch(/fragment/)
  })
})
