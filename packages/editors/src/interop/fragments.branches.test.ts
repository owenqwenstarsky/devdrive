import { describe, expect, test } from 'vitest'
import { richTextIssues, type RichNode } from '../model/richtext'
import type { ChartSpec, SlideObject } from '../model/v2'
import {
  docToParagraphs,
  fragmentFromText,
  fragmentToCells,
  fragmentToDoc,
  fragmentToObjects,
  looksLikeHeader,
  objectsWithFreshIds,
  richToPlain,
  withFreshIds,
} from './fragments'

const base = { x: 0, y: 0, w: 100, h: 100, rotation: 0 }
const text = (t: string, marks?: RichNode['marks']): RichNode => ({
  type: 'text',
  text: t,
  ...(marks ? { marks } : {}),
})
const para = (...content: RichNode[]): RichNode => ({ type: 'paragraph', attrs: { id: 'p' }, content })
const spec: ChartSpec = {
  id: 'c1',
  type: 'bar',
  source: { range: { r0: 'r1', c0: 'c1', r1: 'r2', c1: 'c2' }, headers: true, series: 'columns' },
  title: '',
  colors: [],
  legend: 'none',
  position: { row: 'r1', col: 'c1', dx: 0, dy: 0, w: 10, h: 10 },
}

describe('richToPlain and withFreshIds', () => {
  test('inline-only nodes at the top level, nested inline containers and missing text', () => {
    expect(
      richToPlain([
        text('a'),
        { type: 'hardBreak' },
        { type: 'text' } as RichNode,
        para(text('b'), { type: 'mention', content: [text('@m')] }),
      ]),
    ).toBe('a\n\nb@m')
  })

  test('table rows flush pending inline text and cells without content are blank', () => {
    const row: RichNode = {
      type: 'tableRow',
      content: [{ type: 'tableCell', content: [para(text('x'))] }, { type: 'tableCell' }],
    }
    expect(richToPlain([text('lead'), { type: 'table', content: [row] }])).toBe('lead\nx\t')
    // Row whose cells are only inline (no nested blocks) is rendered as a plain block.
    expect(richToPlain([text('lead'), para(text('p'))])).toBe('lead\np')
  })

  test('trailing inline text at the top level is kept', () => {
    expect(richToPlain([para(text('a')), text('tail')])).toBe('a\ntail')
  })

  test('withFreshIds copies mark attributes', () => {
    const src: RichNode[] = [
      para(text('l', [{ type: 'link', attrs: { href: 'https://x.example' } }, { type: 'bold' }])),
    ]
    const out = withFreshIds(src)
    const mark = out[0].content![0].marks![0]
    expect(mark).toEqual({ type: 'link', attrs: { href: 'https://x.example' } })
    expect(mark.attrs).not.toBe(src[0].content![0].marks![0].attrs)
  })
})

describe('fragmentToDoc', () => {
  test('cell styles become marks and alignment', () => {
    const out = fragmentToDoc({
      v: 1,
      cells: {
        rows: [
          [
            {
              display: 'H',
              style: {
                bold: true,
                italic: true,
                underline: true,
                strike: true,
                color: '#112233',
                font: 'Inter',
                align: 'center',
              },
            },
            { display: 'Plain' },
          ],
          [{ display: '' }],
        ],
      },
    })
    expect(out).toHaveLength(1)
    const cells = out[0].content!
    // The header row is detected only when every first-row cell has text; a blank cell disables it.
    const first = cells[0].content![0]
    expect(first.type).toBe('tableCell')
    expect(first.content![0].attrs!.textAlign).toBe('center')
    expect(first.content![0].content![0].marks!.map((m) => m.type)).toEqual([
      'bold',
      'italic',
      'underline',
      'strike',
      'textStyle',
    ])
    expect(first.content![0].content![0].marks![4].attrs).toEqual({
      color: '#112233',
      fontFamily: 'Inter',
    })
    // Short rows are padded with empty cells.
    expect(cells[1].content).toHaveLength(2)
  })

  test('a chart fragment without title, series names or source', () => {
    const out = fragmentToDoc({
      v: 1,
      chart: { spec, data: { labels: ['a'], series: [{ name: '', values: [1, 2] }] } },
    })
    expect(out.map((n) => n.type)).toEqual(['table', 'paragraph'])
    expect(richToPlain(out)).toBe(
      'Category\tSeries\na\t1\n\t2\nChart snapshot (bar). Values as of copying.',
    )
  })

  test('slide objects: charts, images, rich runs, list changes and unknown objects', () => {
    const objects: SlideObject[] = [
      {
        id: 'c',
        type: 'chart',
        ...base,
        chart: { type: 'line', title: 'Trend', labels: ['x'], series: [{ name: 'S', values: [1] }] },
      },
      {
        id: 'i',
        type: 'image',
        ...base,
        image: { item: '11111111-1111-4111-8111-111111111111' },
      } as SlideObject,
      {
        id: 'i2',
        type: 'image',
        ...base,
        image: { item: '22222222-2222-4222-8222-222222222222' },
        alt: 'Logo',
      } as SlideObject,
      {
        id: 't',
        type: 'text',
        ...base,
        text: {
          paragraphs: [
            {
              runs: [
                { text: '' },
                {
                  text: 'a\nb',
                  italic: true,
                  underline: true,
                  strike: true,
                  baseline: 'sub',
                  highlight: '#ffff00',
                  link: 'https://x.example',
                  color: '#ff0000',
                  font: 'Inter',
                  size: 32,
                },
                { text: 'sup', baseline: 'super' },
              ],
              align: 'center',
            },
            { runs: [{ text: 'one' }], bullet: 'disc' },
            { runs: [{ text: 'two' }], bullet: 'number' },
            { runs: [{ text: 'three' }], bullet: 'number' },
            { runs: [], align: 'left', bullet: 'none' },
          ],
        },
      } as SlideObject,
      { id: 's', type: 'shape', ...base },
    ]
    const out = fragmentToDoc({ v: 1, objects })
    expect(out.map((n) => n.type)).toEqual([
      'paragraph',
      'table',
      'paragraph',
      'image',
      'image',
      'paragraph',
      'bulletList',
      'orderedList',
      'paragraph',
    ])
    expect(out[3].attrs).toMatchObject({ item: '11111111-1111-4111-8111-111111111111', alt: '' })
    expect(out[4].attrs).toMatchObject({ item: '22222222-2222-4222-8222-222222222222', alt: 'Logo' })
    const rich = out[5]
    expect(rich.attrs!.textAlign).toBe('center')
    expect(rich.content!.map((n) => n.type)).toEqual(['text', 'hardBreak', 'text', 'text'])
    expect(rich.content![0].marks!.map((m) => m.type)).toEqual([
      'italic',
      'underline',
      'strike',
      'subscript',
      'highlight',
      'link',
      'textStyle',
    ])
    expect(rich.content![3].marks).toEqual([{ type: 'superscript' }])
    expect(out[7].content).toHaveLength(2)
    expect(out[8].content).toBeUndefined()
    expect(richTextIssues({ type: 'doc', content: out })).toEqual([])
  })

  test('an empty fragment converts to nothing', () => {
    expect(fragmentToDoc({ v: 1 })).toEqual([])
  })
})

describe('fragmentToCells', () => {
  test('tables skip non-row children and handle cells without content', () => {
    const table: RichNode = {
      type: 'table',
      content: [
        { type: 'paragraph' },
        { type: 'tableRow', content: [{ type: 'tableCell' }] },
        { type: 'tableRow' },
      ],
    }
    expect(fragmentToCells({ v: 1, doc: [table] })).toEqual({ rows: [[{ v: '', display: '' }], []] })
    expect(fragmentToCells({ v: 1, doc: [{ type: 'table' }] })).toEqual({ rows: [] })
  })

  test('finds a table nested inside another block', () => {
    const table: RichNode = {
      type: 'table',
      content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [para(text('In'))] }] }],
    }
    expect(
      fragmentToCells({ v: 1, doc: [para(text('x')), { type: 'blockquote', content: [table] }] }),
    ).toEqual({
      rows: [[{ v: 'In', display: 'In', style: { bold: true } }]],
    })
  })

  test('blank documents produce no cells', () => {
    expect(fragmentToCells({ v: 1, doc: [para(text('  ')), { type: 'paragraph' }] })).toBeNull()
  })

  test('slide tables, charts and text become cells', () => {
    const table: SlideObject = {
      id: 't',
      type: 'table',
      ...base,
      table: {
        rows: [
          ['H', '=x'],
          ['1', '2'],
        ],
        header: true,
      },
    }
    expect(fragmentToCells({ v: 1, objects: [table] })!.rows).toEqual([
      [
        { v: 'H', display: 'H', style: { bold: true } },
        { v: "'=x", display: '=x', style: { bold: true } },
      ],
      [
        { v: '1', display: '1' },
        { v: '2', display: '2' },
      ],
    ])
    const plain = { ...table, table: { rows: [['a']], header: false } }
    expect(fragmentToCells({ v: 1, objects: [plain] })!.rows).toEqual([[{ v: 'a', display: 'a' }]])

    const chart: SlideObject = {
      id: 'c',
      type: 'chart',
      ...base,
      chart: { type: 'bar', title: 'T', labels: ['q'], series: [{ name: 'S', values: [3] }] },
    }
    expect(
      fragmentToCells({ v: 1, objects: [chart] })!.rows.map((r) => r.map((c) => c.display)),
    ).toEqual([
      ['Category', 'S'],
      ['q', '3'],
    ])

    const words: SlideObject = {
      id: 'w',
      type: 'text',
      ...base,
      text: { paragraphs: [{ runs: [{ text: '=' }, { text: 'sum' }] }] },
    } as SlideObject
    expect(fragmentToCells({ v: 1, objects: [words] })!.rows).toEqual([
      [{ v: "'=sum", display: '=sum' }],
    ])

    const shape: SlideObject = { id: 's', type: 'shape', ...base }
    expect(fragmentToCells({ v: 1, objects: [shape] })).toBeNull()
    expect(fragmentToCells({ v: 1 })).toBeNull()
  })
})

describe('slides conversions', () => {
  test('objectsWithFreshIds keeps lines without endpoints', () => {
    const objects: SlideObject[] = [
      { id: 'l', type: 'line', ...base, line: { start: 'none', end: 'none', to: 'gone' } },
    ]
    const out = objectsWithFreshIds(objects)
    expect(out[0].line).toEqual({ start: 'none', end: 'none' })
  })

  test('docToParagraphs maps marks, headings, nested lists and skipped blocks', () => {
    const marks: RichNode['marks'] = [
      { type: 'bold' },
      { type: 'italic' },
      { type: 'underline' },
      { type: 'strike' },
      { type: 'subscript' },
      { type: 'superscript' },
      { type: 'link', attrs: { href: 'https://x.example' } },
      { type: 'link', attrs: { href: 'javascript:void 0' } },
      { type: 'highlight', attrs: { color: '#00ff00' } },
      { type: 'highlight', attrs: { color: 'red' } },
      { type: 'textStyle', attrs: { color: '#0000ff', fontFamily: 'Inter', fontSize: '12pt' } },
      { type: 'textStyle' },
      { type: 'code' },
    ]
    const nested: RichNode = {
      type: 'bulletList',
      content: [
        {
          type: 'listItem',
          content: [
            para(text('outer')),
            { type: 'taskList', content: [{ type: 'listItem', content: [para(text('inner'))] }] },
          ],
        },
        { type: 'listItem' },
      ],
    }
    const paras = docToParagraphs([
      text('loose'),
      { type: 'hardBreak' },
      {
        type: 'paragraph',
        attrs: { textAlign: 'right' },
        content: [text('m', marks), { type: 'text' } as RichNode],
      },
      para(text('x'), { type: 'mention', content: [text('@who')] }),
      { type: 'heading', attrs: { level: 2, textAlign: 'justify' }, content: [text('H2')] },
      { type: 'heading', attrs: { level: 9 }, content: [text('H9')] },
      { type: 'heading', content: [text('H?')] },
      { type: 'title', content: [text('T')] },
      { type: 'subtitle', content: [text('S')] },
      { type: 'bulletList' },
      nested,
      { type: 'table', content: [para(text('skip'))] },
      { type: 'image' },
      { type: 'horizontalRule' },
      { type: 'pageBreak' },
      { type: 'sectionBreak' },
      { type: 'blockquote', content: [para(text('quoted'))] },
      { type: 'unknownBlock' },
    ])
    const texts = paras.map((p) => p.runs.map((r) => r.text).join(''))
    expect(texts).toEqual([
      'loose',
      '',
      '',
      'm',
      'x@who',
      'H2',
      'H9',
      'H?',
      'T',
      'S',
      'outer',
      'inner',
      'quoted',
    ])
    const m = paras[3].runs[0]
    expect(m).toEqual({
      text: 'm',
      bold: true,
      italic: true,
      underline: true,
      strike: true,
      baseline: 'super',
      link: 'https://x.example',
      highlight: '#00ff00',
      color: '#0000ff',
      font: 'Inter',
      size: m.size,
    })
    expect(m.size).toBeGreaterThan(0)
    expect(paras[3].align).toBe('right')
    expect(paras[5]).toMatchObject({ align: 'justify', runs: [{ bold: true, size: 48 }] })
    expect(paras[6].runs[0].size).toBe(40)
    expect(paras[7].runs[0].size).toBe(56)
    expect(paras[8].runs[0]).toMatchObject({ bold: true, size: 72 })
    expect(paras[9].runs[0]).toMatchObject({ bold: false, size: 40 })
    expect(paras[10]).toMatchObject({ bullet: 'disc', level: 0 })
    expect(paras[11]).toMatchObject({ bullet: 'disc', level: 1 })
  })

  test('fragmentToObjects: live chart links, defaults and empty fragments', () => {
    const now = new Date('2026-01-01T00:00:00Z')
    const fragment = {
      v: 1 as const,
      chart: {
        spec: { ...spec, colors: ['#123456'] },
        data: {
          labels: ['a'],
          series: [
            { name: 'S', values: [1, Number.NaN] },
            { name: 'T', values: [2] },
          ],
        },
        source: { item: '0b8f5a52-1d1e-4b39-9a4b-6f2a4a8d7c01', tab: 'tab1' },
      },
    }
    const [live] = fragmentToObjects(fragment, { live: true, now })
    expect(live.name).toBe('Chart')
    expect(live.chart!.series).toEqual([
      { name: 'S', values: [1, null], color: '#123456' },
      { name: 'T', values: [2] },
    ])
    expect(live.chart!.source).toEqual({
      item: '0b8f5a52-1d1e-4b39-9a4b-6f2a4a8d7c01',
      tab: 'tab1',
      range: spec.source.range,
      chart: 'c1',
      refreshed: now.toISOString(),
    })
    const [defaultNow] = fragmentToObjects(fragment, { live: true })
    expect(Date.parse(defaultNow.chart!.source!.refreshed)).not.toBeNaN()
    const bad = { ...fragment, chart: { ...fragment.chart, source: { item: 'nope', tab: 't' } } }
    expect(fragmentToObjects(bad, { live: true })[0].chart!.source).toBeUndefined()
    expect(fragmentToObjects({ v: 1 })).toEqual([])
  })

  test('a doc of only tables makes table objects without an empty text box', () => {
    const table: RichNode = {
      type: 'table',
      content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [para(text('1'))] }] }],
    }
    const out = fragmentToObjects({ v: 1, doc: [table, { type: 'table' }] })
    expect(out.map((o) => o.type)).toEqual(['table'])
    expect(out[0].table!.header).toBe(false)
  })
})

describe('fragmentFromText and looksLikeHeader', () => {
  test('a single line keeps its trailing empty line handling', () => {
    expect(fragmentFromText('').cells!.rows).toEqual([[{ v: '', display: '' }]])
    expect(fragmentFromText('a\tb\n').cells!.rows).toEqual([
      [
        { v: 'a', display: 'a' },
        { v: 'b', display: 'b' },
      ],
    ])
  })

  test('an empty first row is never a header', () => {
    expect(looksLikeHeader([[], [{ display: '1' }]])).toBe(false)
  })
})
