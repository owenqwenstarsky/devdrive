// regenerateIds keeps every internal reference of a workbook or presentation consistent after
// renaming: filters, sorts, protection, pivots, print setup, names, styles, groups, connectors and
// animations.
import { describe, expect, test } from 'vitest'
import { blankSheet, blankSlides } from '../model/defaults'
import type { RichNode } from '../model/richtext'
import type { DocFile, SheetFile, SlideObject, SlidesFile } from '../model/v2'
import { inspect } from '../model/validate'
import { regenerateIds } from './instantiate'

const range = (r0: string, c0: string, r1 = r0, c1 = c0) => ({ r0, c0, r1, c1 })

function workbook(): SheetFile {
  const f = blankSheet()
  const t = f.tabs[0]
  t.id = 'tab1'
  t.rows = ['r1', 'r2', 'r3']
  t.cols = ['c1', 'c2']
  t.rowProps = { r1: { h: 30 } } as SheetFile['tabs'][0]['rowProps']
  t.colProps = { c2: { w: 80 } } as SheetFile['tabs'][0]['colProps']
  t.cells = { 'r1:c1': { v: 'x', s: 'st1' }, 'r2:c2': { v: '2', s: 'unknown' }, 'r3:c1': { v: '3' } }
  t.filter = {
    range: range('r1', 'c1', 'r3', 'c2'),
    criteria: { c1: { hidden: ['a'] } },
    sort: [{ col: 'c2', desc: true }],
  } as SheetFile['tabs'][0]['filter']
  t.protected = [
    { id: 'p1', range: range('r1', 'c1'), editors: ['u1'], description: 'Header' },
    { id: 'p2', editors: ['u2'], description: 'Whole tab' },
  ]
  t.pivots = [
    {
      id: 'pv1',
      source: { tab: 'tab1', range: range('r1', 'c1', 'r3', 'c2') },
      target: { row: 'r3', col: 'c2' },
      rows: ['c1'],
      cols: ['c2'],
      values: [{ col: 'c2', fn: 'SUM' }],
      filters: [{ col: 'c1', hidden: [] }],
    },
    {
      id: 'pv2',
      source: { tab: 'elsewhere', range: range('x1', 'y1') },
      target: { row: 'r1', col: 'c1' },
      rows: [],
      cols: [],
      values: [],
      filters: [],
    },
  ]
  t.print = {
    range: range('r1', 'c1', 'r2', 'c2'),
    repeatRows: 1,
    scale: 'fit-width',
    orientation: 'portrait',
    size: 'a4',
    gridlines: false,
    breaks: ['r2'],
  }
  t.merges = [{ id: 'm1', ...range('r1', 'c1', 'r1', 'c2') }]
  f.styles = [{ id: 'st1', bold: true }]
  f.names = [
    { id: 'n1', name: 'Total', tab: 'tab1', range: range('r3', 'c2') },
    { id: 'n2', name: 'Lost', tab: 'gone', range: range('r1', 'c1') },
  ]
  // A second tab without filter or print setup.
  f.tabs.push({
    ...structuredClone(t),
    id: 'tab2',
    name: 'Two',
    filter: undefined,
    print: { ...t.print, range: undefined },
    pivots: [],
    protected: [],
  })
  return f
}

describe('regenerating workbooks', () => {
  test('renames tabs, axes and styles and remaps every reference', () => {
    const src = workbook()
    const out = regenerateIds(src)
    expect(inspect(out, 'sheet').status).toBe('ok')
    const t = out.tabs[0]
    const [r1, r2, r3] = t.rows
    const [c1, c2] = t.cols
    expect([r1, r2, r3, c1, c2]).not.toContain('r1')
    expect(t.id).not.toBe('tab1')
    expect(t.rowProps).toEqual({ [r1]: { h: 30 } })
    expect(t.merges).toEqual([{ id: expect.not.stringMatching(/^m1$/), ...range(r1, c1, r1, c2) }])
    expect(t.colProps).toEqual({ [c2]: { w: 80 } })
    const st = out.styles[0].id
    expect(st).not.toBe('st1')
    expect(t.cells).toEqual({
      [r1 + ':' + c1]: { v: 'x', s: st },
      // Unknown styles are kept as they were.
      [r2 + ':' + c2]: { v: '2', s: 'unknown' },
      [r3 + ':' + c1]: { v: '3' },
    })
    expect(t.filter).toEqual({
      range: range(r1, c1, r3, c2),
      criteria: { [c1]: { hidden: ['a'] } },
      sort: [{ col: c2, desc: true }],
    })
    expect(t.protected.map((p) => [p.range, p.editors])).toEqual([
      [range(r1, c1), []],
      [undefined, []],
    ])
    expect(t.pivots[0]).toMatchObject({
      source: { tab: t.id, range: range(r1, c1, r3, c2) },
      target: { row: r3, col: c2 },
      rows: [c1],
      cols: [c2],
      values: [{ col: c2 }],
      filters: [{ col: c1 }],
    })
    // References to tabs that do not exist are kept unchanged.
    expect(t.pivots[1].source).toEqual({ tab: 'elsewhere', range: range('x1', 'y1') })
    expect(t.print).toMatchObject({ range: range(r1, c1, r2, c2), breaks: [r2] })
    expect(out.names[0]).toMatchObject({ tab: t.id, range: range(r3, c2) })
    expect(out.names[1]).toMatchObject({ tab: 'gone', range: range('r1', 'c1') })
    // The second tab has its own axis IDs and keeps a print setup without a range.
    const two = out.tabs[1]
    expect(two.rows.some((r) => t.rows.includes(r))).toBe(false)
    expect(two.filter).toBeUndefined()
    expect(two.print?.range).toBeUndefined()
    // The source is not changed.
    expect(src.tabs[0].rows).toEqual(['r1', 'r2', 'r3'])
  })

  test('a filter without a sort stays without one', () => {
    const src = workbook()
    delete src.tabs[0].filter!.sort
    expect(regenerateIds(src).tabs[0].filter).not.toHaveProperty('sort')
  })
})

describe('regenerating presentations', () => {
  test('groups, connectors and animations follow their objects', () => {
    const f = blankSlides()
    const shape = (id: string, extra: Partial<SlideObject> = {}): SlideObject =>
      ({
        id,
        type: 'shape',
        shape: 'rect',
        x: 0,
        y: 0,
        w: 10,
        h: 10,
        rotation: 0,
        ...extra,
      }) as SlideObject
    f.slides[0].objects = [
      shape('a', { group: 'g1' }),
      shape('b', { group: 'g1' }),
      shape('c', { group: 'g2' }),
      shape('line', { type: 'line', line: { from: 'a', to: 'gone' } } as Partial<SlideObject>),
      shape('free', { type: 'line', line: {} } as Partial<SlideObject>),
    ]
    f.slides[0].animations = [
      { id: 'an1', object: 'a', effect: 'fade' },
      { id: 'an2', object: 'missing', effect: 'fade' },
    ] as SlidesFile['slides'][0]['animations']
    const out = regenerateIds(f)
    const [a, b, c, line, free] = out.slides[0].objects
    expect(a.id).not.toBe('a')
    expect(a.group).toBe(b.group)
    expect(a.group).not.toBe('g1')
    expect(c.group).not.toBe(a.group)
    expect(line.line).toEqual({ from: a.id })
    expect(free.line).toEqual({})
    expect(out.slides[0].animations).toEqual([
      { id: expect.not.stringMatching(/^an1$/), object: a.id, effect: 'fade' },
    ])
    expect(out.slides[0].id).not.toBe(f.slides[0].id)
  })
})

describe('regenerating documents', () => {
  test('blocks without IDs get none; a fully deleted document becomes empty', () => {
    const doc: DocFile = {
      version: 2,
      kind: 'doc',
      tabs: [
        {
          id: 't1',
          title: 'One',
          doc: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'plain', marks: [{ type: 'bold' }] }],
              },
              { type: 'image', attrs: { ref: 'b9' } },
            ],
          },
        },
        {
          id: 't2',
          title: 'Two',
          doc: { type: 'text', text: 'x', marks: [{ type: 'deletion' }] } as RichNode,
        },
      ],
    } as DocFile
    const out = regenerateIds(doc)
    expect(out.tabs[0].doc.content![0]).toEqual({
      type: 'paragraph',
      content: [{ type: 'text', text: 'plain', marks: [{ type: 'bold' }] }],
    })
    expect(out.tabs[0].doc.content![1]).toEqual({ type: 'image', attrs: { ref: 'b9' } })
    expect(out.tabs[1].doc).toEqual({ type: 'doc', content: [] })
  })
})
