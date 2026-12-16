import { describe, expect, test } from 'vitest'
import { richTextIssues, type RichNode } from '../model/richtext'
import { slideObject, type ChartSpec, type SlideObject } from '../model/v2'
import {
  docToParagraphs,
  fragmentFromText,
  fragmentToCells,
  fragmentToDoc,
  fragmentToObjects,
  literalInput,
  looksLikeHeader,
  objectsWithFreshIds,
  parseFragment,
  richToPlain,
  serializeFragment,
  withFreshIds,
  type Fragment,
} from './fragments'

const UUID = '0b8f5a52-1d1e-4b39-9a4b-6f2a4a8d7c01'

const spec: ChartSpec = {
  id: 'chart1',
  type: 'column',
  source: { range: { r0: 'r1', c0: 'c1', r1: 'r3', c1: 'c2' }, headers: true, series: 'columns' },
  title: 'Revenue',
  colors: ['#336699'],
  legend: 'bottom',
  position: { row: 'r1', col: 'c4', dx: 0, dy: 0, w: 480, h: 300 },
}
const chartFragment: Fragment = {
  v: 1,
  source: { item: UUID, kind: 'sheet', name: 'Plan' },
  chart: {
    spec,
    data: { labels: ['Q1', 'Q2'], series: [{ name: 'Sales', values: [10, null] }] },
    source: { item: UUID, tab: 'tab1' },
  },
}

const p = (text: string, marks?: RichNode['marks']): RichNode => ({
  type: 'paragraph',
  attrs: { id: 'p-' + text },
  content: [{ type: 'text', text, ...(marks ? { marks } : {}) }],
})

const blockIds = (nodes: RichNode[]): string[] =>
  nodes.flatMap((n) => [
    ...(typeof n.attrs?.id === 'string' ? [n.attrs.id] : []),
    ...blockIds(n.content ?? []),
  ])

describe('helpers', () => {
  test('withFreshIds copies deeply and replaces block ids', () => {
    const src = [p('a', [{ type: 'bold' }])]
    const out = withFreshIds(src)
    expect(out[0].attrs!.id).not.toBe('p-a')
    out[0].content![0].text = 'changed'
    expect(src[0].content![0].text).toBe('a')
  })

  test('richToPlain separates blocks and table cells', () => {
    const table: RichNode = {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            { type: 'tableCell', content: [p('x')] },
            { type: 'tableCell', content: [p('y')] },
          ],
        },
      ],
    }
    expect(richToPlain([p('one'), table, p('two')])).toBe('one\nx\ty\ntwo')
  })

  test('looksLikeHeader detects text headers over numbers', () => {
    const cell = (display: string) => ({ display })
    expect(
      looksLikeHeader([
        [cell('Name'), cell('Qty')],
        [cell('a'), cell('3')],
      ]),
    ).toBe(true)
    expect(
      looksLikeHeader([
        [cell('1'), cell('2')],
        [cell('3'), cell('4')],
      ]),
    ).toBe(false)
    expect(looksLikeHeader([[cell('a')], [cell('b')]])).toBe(false)
    expect(looksLikeHeader([[{ display: 'a', style: { bold: true } }], [cell('b')]])).toBe(true)
  })

  test('literalInput keeps formula-looking text literal', () => {
    expect(literalInput('=SUM(A1)')).toBe("'=SUM(A1)")
    expect(literalInput('+1')).toBe("'+1")
    expect(literalInput('=')).toBe('=')
    expect(literalInput('plain')).toBe('plain')
  })
})

describe('fragmentToDoc', () => {
  test('doc content gets fresh ids every paste', () => {
    const f: Fragment = { v: 1, doc: [p('hello')] }
    const a = fragmentToDoc(f),
      b = fragmentToDoc(f)
    expect(richToPlain(a)).toBe('hello')
    expect(blockIds(a)[0]).not.toBe(blockIds(b)[0])
  })

  test('cells become a valid table with a header row', () => {
    const f: Fragment = {
      v: 1,
      cells: {
        rows: [
          [{ display: 'Item' }, { display: 'Cost', style: { align: 'right' } }],
          [{ display: 'Paper', style: { italic: true, color: '#ff0000' } }, { display: '12' }],
        ],
      },
    }
    const out = fragmentToDoc(f)
    expect(richTextIssues({ type: 'doc', content: out })).toEqual([])
    expect(out[0].type).toBe('table')
    expect(out[0].content![0].content![0].type).toBe('tableHeader')
    expect(out[0].content![1].content![0].type).toBe('tableCell')
    expect(richToPlain(out)).toBe('Item\tCost\nPaper\t12')
  })

  test('a chart becomes a title, data table and caption, not a picture', () => {
    const out = fragmentToDoc(chartFragment)
    expect(out.map((n) => n.type)).toEqual(['paragraph', 'table', 'paragraph'])
    expect(richToPlain(out)).toContain('Category\tSales')
    expect(richToPlain(out)).toContain('Q2\t')
    expect(richToPlain(out)).toMatch(/snapshot.*from Plan/)
  })

  test('slide objects become paragraphs, lists and tables', () => {
    const objects: SlideObject[] = [
      {
        id: 'o1',
        type: 'text',
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        rotation: 0,
        text: {
          paragraphs: [
            { runs: [{ text: 'Title', bold: true, link: 'javascript:alert(1)' }] },
            { runs: [{ text: 'point' }], bullet: 'disc' },
          ],
        },
      } as SlideObject,
      {
        id: 'o2',
        type: 'table',
        x: 0,
        y: 0,
        w: 10,
        h: 10,
        rotation: 0,
        table: { rows: [['a', 'b']], header: false },
      },
    ]
    const out = fragmentToDoc({ v: 1, objects })
    expect(out.map((n) => n.type)).toEqual(['paragraph', 'bulletList', 'table'])
    expect(JSON.stringify(out)).not.toContain('javascript')
    expect(richTextIssues({ type: 'doc', content: out })).toEqual([])
  })

  test('content the server would reject is dropped instead of pasted', () => {
    const bad: Fragment = { v: 1, doc: [{ type: 'script', content: [] } as RichNode] }
    expect(fragmentToDoc(bad)).toEqual([])
  })
})

describe('fragmentToCells', () => {
  test('first doc table becomes cells with literal formulas', () => {
    const table: RichNode = {
      type: 'table',
      attrs: { id: 't' },
      content: [
        {
          type: 'tableRow',
          attrs: { id: 'r' },
          content: [
            { type: 'tableHeader', attrs: { id: 'h', colspan: 2 }, content: [p('=Head')] },
            { type: 'tableCell', attrs: { id: 'c' }, content: [p('x')] },
          ],
        },
      ],
    }
    const cells = fragmentToCells({ v: 1, doc: [p('intro'), table] })!
    expect(cells.rows[0].map((c) => c.display)).toEqual(['=Head', '', 'x'])
    expect(cells.rows[0][0]).toMatchObject({ v: "'=Head", style: { bold: true } })
  })

  test('paragraphs become one column; charts become their data', () => {
    expect(fragmentToCells({ v: 1, doc: [p('a'), p('b')] })!.rows.map((r) => r[0].display)).toEqual([
      'a',
      'b',
    ])
    const c = fragmentToCells(chartFragment)!
    expect(c.rows.map((r) => r.map((x) => x.display))).toEqual([
      ['Category', 'Sales'],
      ['Q1', '10'],
      ['Q2', ''],
    ])
    expect(fragmentToCells({ v: 1 })).toBeNull()
  })

  test('cells copy is independent of the fragment', () => {
    const f: Fragment = { v: 1, cells: { rows: [[{ display: 'x' }]] } }
    const out = fragmentToCells(f)!
    out.rows[0][0].display = 'y'
    expect(f.cells!.rows[0][0].display).toBe('x')
  })
})

describe('fragmentToObjects', () => {
  test('charts paste as snapshots unless a live link is requested', () => {
    const [snap] = fragmentToObjects(chartFragment)
    expect(snap.type).toBe('chart')
    expect(snap.chart!.source).toBeUndefined()
    expect(snap.chart!.series[0]).toEqual({ name: 'Sales', values: [10, null], color: '#336699' })
    const now = new Date('2026-01-02T03:04:05Z')
    const [live] = fragmentToObjects(chartFragment, { live: true, now })
    expect(live.chart!.source).toEqual({
      item: UUID,
      tab: 'tab1',
      range: spec.source.range,
      chart: 'chart1',
      refreshed: now.toISOString(),
    })
    expect(slideObject.safeParse(live).success).toBe(true)
  })

  test('cells become an editable table object', () => {
    const [t] = fragmentToObjects({
      v: 1,
      cells: { rows: [[{ display: 'Name' }, { display: 'N' }], [{ display: 'a' }]] },
    })
    expect(t.table).toMatchObject({
      rows: [
        ['Name', 'N'],
        ['a', ''],
      ],
      header: false,
    })
    expect(slideObject.safeParse(t).success).toBe(true)
  })

  test('doc text becomes a text box and tables become table objects', () => {
    const table: RichNode = {
      type: 'table',
      attrs: { id: 't' },
      content: [
        {
          type: 'tableRow',
          attrs: { id: 'r' },
          content: [{ type: 'tableHeader', attrs: { id: 'h' }, content: [p('H')] }],
        },
      ],
    }
    const heading: RichNode = {
      type: 'heading',
      attrs: { id: 'h1', level: 1 },
      content: [{ type: 'text', text: 'Big' }],
    }
    const out = fragmentToObjects({ v: 1, doc: [heading, p('body'), table] })
    expect(out.map((o) => o.type)).toEqual(['text', 'table'])
    expect(out[0].text!.paragraphs[0].runs[0]).toMatchObject({ text: 'Big', bold: true, size: 56 })
    expect(out[1].table!.header).toBe(true)
    for (const o of out) expect(slideObject.safeParse(o).success).toBe(true)
  })

  test('objects get fresh ids with group and connector references remapped', () => {
    const base = { x: 0, y: 0, w: 10, h: 10, rotation: 0 }
    const objects: SlideObject[] = [
      { id: 'a', type: 'shape', group: 'g', ...base },
      { id: 'b', type: 'shape', group: 'g', ...base },
      {
        id: 'l',
        type: 'line',
        ...base,
        line: { start: 'none', end: 'arrow', from: 'a', to: 'missing' },
      },
    ]
    const out = objectsWithFreshIds(objects)
    expect(out.map((o) => o.id)).not.toContain('a')
    expect(out[0].group).toBe(out[1].group)
    expect(out[0].group).not.toBe('g')
    expect(out[2].line!.from).toBe(out[0].id)
    expect(out[2].line!.to).toBeUndefined()
    expect(fragmentToObjects({ v: 1, objects })[0].id).not.toBe(out[0].id)
  })

  test('docToParagraphs splits hard breaks and maps lists', () => {
    const paras = docToParagraphs([
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }],
      },
      { type: 'orderedList', content: [{ type: 'listItem', content: [p('one')] }] },
    ])
    expect(paras.map((x) => x.runs.map((r) => r.text).join(''))).toEqual(['a', 'b', 'one'])
    expect(paras[2].bullet).toBe('number')
  })
})

describe('text, parsing and serialization', () => {
  test('fragmentFromText produces doc and cell forms', () => {
    const f = fragmentFromText('a\tb\r\n=1\t2\n')
    expect(f.cells!.rows.map((r) => r.map((c) => c.v))).toEqual([
      ['a', 'b'],
      ["'=1", '2'],
    ])
    expect(richToPlain(f.doc)).toBe('a b\n=1 2')
    expect(richTextIssues({ type: 'doc', content: f.doc })).toEqual([])
  })

  test('serialize and parse round trip', () => {
    const f: Fragment = {
      ...chartFragment,
      doc: [p('x')],
      cells: { rows: [[{ v: '1', display: '1' }]] },
    }
    expect(parseFragment(serializeFragment(f))).toEqual(f)
  })

  test('parseFragment rejects malformed, unsafe and oversized input', () => {
    expect(parseFragment('not json')).toBeNull()
    expect(parseFragment('{"v":2}')).toBeNull()
    expect(parseFragment(JSON.stringify({ v: 1, doc: [{ type: 'script' }] }))).toBeNull()
    const unsafeLink = {
      v: 1,
      doc: [p('x', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])],
    }
    expect(parseFragment(JSON.stringify(unsafeLink))).toBeNull()
    expect(parseFragment(JSON.stringify({ v: 1, objects: [{ id: 'x' }] }))).toBeNull()
    expect(parseFragment('"' + 'x'.repeat(5_000_001) + '"')).toBeNull()
    expect(parseFragment(42 as unknown as string)).toBeNull()
  })
})
