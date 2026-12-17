// Branch coverage for the small pure modules: chartData, printLayout and pivotTable.
import { describe, expect, test } from 'vitest'
import type { ChartSpec, PivotSpec, PrintSetup } from '../model/v2'
import { sheetFrom } from './calc/testkit'
import { isError } from './calc/values'
import { chartData } from './chartData'
import { aggregate, computePivot } from './pivotTable'
import { paginate, printableSize } from './printLayout'

const range = (r0: number, c0: number, r1: number, c1: number) => ({
  r0: `t0r${r0}`,
  c0: `t0c${c0}`,
  r1: `t0r${r1}`,
  c1: `t0c${c1}`,
})

describe('chartData', () => {
  const spec = (src: Partial<ChartSpec['source']>): ChartSpec => ({
    id: 'c',
    type: 'line',
    source: { range: range(0, 0, 2, 2), headers: true, series: 'columns', ...src },
    title: '',
    colors: [],
    legend: 'none',
    position: { row: 't0r0', col: 't0c0', dx: 0, dy: 0, w: 100, h: 100 },
  })
  const f = sheetFrom(
    { S: { A1: 'L', B1: '', C1: 'Two', A2: 'a', B2: '1', C2: '2', A3: 'b', B3: 'x', C3: '4' } },
    {
      rows: 4,
      cols: 3,
    },
  )
  test('unknown tab, stale range and fully hidden sources are empty', () => {
    expect(chartData(f, 'nope', spec({}))).toEqual({ labels: [], series: [] })
    expect(chartData(f, 't0', spec({ range: { ...range(0, 0, 0, 0), r0: 'gone' } }))).toEqual({
      labels: [],
      series: [],
    })
    const g = structuredClone(f)
    for (const c of g.tabs[0].cols) g.tabs[0].colProps[c] = { hidden: true }
    expect(chartData(g, 't0', spec({}))).toEqual({ labels: [], series: [] })
  })
  test('blank header names fall back to "Series n"; hidden columns are skipped', () => {
    expect(chartData(f, 't0', spec({ range: range(0, 0, 3, 2) }))).toEqual({
      labels: ['a', 'b', ''],
      series: [
        { name: 'Series 1', values: [1, null, null] },
        { name: 'Two', values: [2, 4, null] },
      ],
    })
    const g = structuredClone(f)
    g.tabs[0].colProps['t0c1'] = { hidden: true }
    expect(chartData(g, 't0', spec({})).series.map((s) => s.name)).toEqual(['Two'])
  })
})

describe('printLayout', () => {
  const setup = (over: Partial<PrintSetup> = {}): PrintSetup => ({
    repeatRows: 0,
    scale: 'actual',
    orientation: 'portrait',
    size: 'letter',
    gridlines: false,
    breaks: [],
    ...over,
  })
  const sizes = { rowHeight: () => 100, colWidth: () => 300 }
  test('printable sizes', () => {
    expect(printableSize({ size: 'a4', orientation: 'landscape' })).toEqual({
      width: (11.69 - 1) * 96,
      height: (8.27 - 1) * 96,
    })
  })
  test('unknown tab, empty tab, all hidden', () => {
    const f = sheetFrom({ S: {} }, { rows: 5, cols: 3 })
    expect(paginate(f, 'nope', setup(), sizes)).toEqual({ pages: [], area: null, scale: 1 })
    expect(paginate(f, 't0', setup(), sizes)).toEqual({ pages: [], area: null, scale: 1 })
    const sel = { r0: 0, c0: 0, r1: 1, c1: 0 }
    f.tabs[0].rowProps['t0r0'] = { hidden: true }
    f.tabs[0].rowProps['t0r1'] = { hidden: true }
    expect(paginate(f, 't0', setup(), { ...sizes, selection: sel })).toEqual({
      pages: [],
      area: sel,
      scale: 1,
    })
  })
  test('a stale print range falls back; fit-width and fit-height scale; hidden columns skipped', () => {
    const f = sheetFrom({ S: { A1: 'a', C9: 'z' } }, { rows: 10, cols: 4 })
    f.tabs[0].colProps['t0c1'] = { hidden: true }
    const stale = setup({ range: { ...range(0, 0, 0, 0), r0: 'gone' }, scale: 'fit-width' })
    const big = { rowHeight: () => 200, colWidth: () => 500 }
    const res = paginate(f, 't0', stale, big)
    expect(res.area).toEqual({ r0: 0, c0: 0, r1: 8, c1: 2 })
    expect(res.scale).toBeCloseTo((7.5 * 96) / 1000)
    expect(res.pages.every((p) => p.cols.join() === '0,2')).toBe(true)
    const tall = paginate(f, 't0', setup({ scale: 'fit-height' }), big)
    expect(tall.scale).toBeCloseTo((10 * 96) / 1800)
    expect(tall.pages).toHaveLength(1)
    // Narrow content needs no scaling.
    expect(
      paginate(f, 't0', setup({ scale: 'fit-height' }), { rowHeight: () => 1, colWidth: () => 1 }).scale,
    ).toBe(1)
  })
  test('a page that starts with a repeated header row does not repeat it again', () => {
    const f = sheetFrom({ S: { A1: 'h', A12: 'z' } }, { rows: 12, cols: 1 })
    // Manual break before row 1 is ignored (nothing on the page yet).
    const res = paginate(f, 't0', setup({ repeatRows: 2, breaks: ['t0r0', 't0r1'] }), sizes)
    expect(res.pages[0].rows).toEqual([0])
    expect(res.pages[1].rows[0]).toBe(1)
    expect(res.pages[1].repeatRows).toEqual([])
    expect(res.pages[2].repeatRows).toEqual([0, 1])
  })
})

describe('pivotTable', () => {
  test('aggregate on empty groups', () => {
    expect(aggregate('MIN', ['x', null])).toBe(0)
    expect(aggregate('MAX', [])).toBe(0)
    expect(aggregate('MIN', [3, 1, 'a'])).toBe(1)
    expect(aggregate('MAX', [3, 1, Infinity])).toBe(3)
    expect(isError(aggregate('AVERAGE', ['a']))).toBe(true)
    expect(aggregate('COUNT', [1, 'a', null, 2])).toBe(2)
    expect(aggregate('COUNTA', [1, 'a', null, ''])).toBe(2)
  })
  const table = {
    cols: ['a', 'b', 'v'],
    header: ['', null, 'Amount'] as (string | null)[],
    rows: [
      ['x', 'p', 1],
      ['x', 'q', 2],
      ['y', 'p', 3],
      [null, 'p', 4],
    ],
  }
  const spec = (over: Partial<PivotSpec>): PivotSpec => ({
    id: 'p',
    source: { tab: 's', range: { r0: 'a', c0: 'b', r1: 'c', c1: 'd' } },
    target: { row: 'r', col: 'c' },
    rows: [],
    cols: [],
    values: [],
    filters: [],
    ...over,
  })
  test('missing fields are reported', () => {
    expect(computePivot(spec({ rows: ['zz'] }), table).error).toMatch(/no longer in the source range/)
  })
  test('unnamed headers, row fields without values, no grand total line', () => {
    const r = computePivot(spec({ rows: ['a', 'b'] }), table)
    expect(r.cells).toEqual([
      ['Column 1', 'Column 2'],
      ['x', 'p'],
      ['x', 'q'],
      ['y', 'p'],
      ['(blank)', 'p'],
    ])
  })
  test('several values with column groups label each column and total', () => {
    const r = computePivot(
      spec({
        cols: ['b'],
        values: [
          { col: 'v', fn: 'SUM' },
          { col: 'v', fn: 'MAX' },
        ],
      }),
      table,
    )
    expect(r.cells[0]).toEqual([
      '',
      'p · SUM of Amount',
      'p · MAX of Amount',
      'q · SUM of Amount',
      'q · MAX of Amount',
      'Total SUM of Amount',
      'Total MAX of Amount',
    ])
    expect(r.cells[1]).toEqual(['Total', 8, 4, 2, 2, 10, 4])
  })
  test('a short source row reads missing cells as blank; too many groups is an error', () => {
    const short = { ...table, rows: [['x'], ['y', 'p', 1]] }
    const r = computePivot(spec({ rows: ['b'], values: [{ col: 'v', fn: 'COUNTA' }] }), short)
    expect(r.cells).toEqual([
      ['Column 2', 'COUNTA of Amount'],
      ['p', 1],
      ['(blank)', 0],
      ['Grand total', 1],
    ])
    const wide = {
      cols: ['a'],
      header: ['k'],
      rows: Array.from({ length: 1001 }, (_, i) => [i]),
    }
    expect(computePivot(spec({ cols: ['a'] }), wide).error).toMatch(/too large/)
  })
})
