import { expect, test } from 'vitest'
import type { ChartSpec, SheetFile, SheetTab } from '../model/v2'
import { cellKey, parseCell } from './addresses'
import { chartData } from './chartData'

function tab(id: string, cells: Record<string, string>, rows = 20, cols = 8, name = id): SheetTab {
  const t: SheetTab = {
    id,
    name,
    rows: Array.from({ length: rows }, (_, i) => `${id}r${i}`),
    cols: Array.from({ length: cols }, (_, i) => `${id}c${i}`),
    rowProps: {},
    colProps: {},
    cells: {},
    frozen: { rows: 0, cols: 0 },
    merges: [],
    filterViews: [],
    validations: [],
    conditional: [],
    protected: [],
    charts: [],
    pivots: [],
  }
  for (const [a1, v] of Object.entries(cells)) {
    const p = parseCell(a1)!
    t.cells[cellKey(t.rows[p.r], t.cols[p.c])] = { v }
  }
  return t
}
const book = (...tabs: SheetTab[]): SheetFile => ({
  version: 2,
  kind: 'sheet',
  tabs,
  names: [],
  styles: [],
  settings: { locale: 'en-US', iterative: false },
})
const v = (f: SheetFile, tabId: string, a1: string) => {
  const p = parseCell(a1)!
  const t = f.tabs.find((x) => x.id === tabId)!
  return t.cells[cellKey(t.rows[p.r], t.cols[p.c])]?.v
}

const spec = (
  range: ChartSpec['source']['range'],
  over: Partial<ChartSpec['source']> = {},
): ChartSpec => ({
  id: 'ch',
  type: 'column',
  source: { range, headers: true, series: 'columns', ...over },
  title: '',
  colors: [],
  legend: 'bottom',
  position: { row: 'sr0', col: 'sc5', dx: 0, dy: 0, w: 400, h: 300 },
})

test('columns with headers and labels, hidden and filtered rows skipped, text → null', () => {
  const f = book(
    tab('s', {
      A1: 'Month',
      B1: 'Sales',
      C1: 'Cost',
      A2: 'Jan',
      B2: '10',
      C2: '=B2/2',
      A3: 'Feb',
      B3: 'n/a',
      C3: '4',
      A4: 'Mar',
      B4: '30',
      C4: '6',
      A5: 'Apr',
      B5: '40',
      C5: '8',
    }),
  )
  const s = spec({ r0: 'sr0', c0: 'sc0', r1: 'sr4', c1: 'sc2' })
  expect(chartData(f, 's', s)).toEqual({
    labels: ['Jan', 'Feb', 'Mar', 'Apr'],
    series: [
      { name: 'Sales', values: [10, null, 30, 40] },
      { name: 'Cost', values: [5, 4, 6, 8] },
    ],
  })
  f.tabs[0].rowProps['sr3'] = { hidden: true }
  f.tabs[0].filter = {
    range: { r0: 'sr0', c0: 'sc0', r1: 'sr4', c1: 'sc2' },
    criteria: { sc0: { hidden: ['Feb'] } },
  }
  expect(chartData(f, 's', s).labels).toEqual(['Jan', 'Apr'])
})

test('rows orientation, single column without headers', () => {
  const f = book(
    tab('s', {
      A1: '',
      B1: 'Q1',
      C1: 'Q2',
      A2: 'North',
      B2: '1',
      C2: '2',
      A3: 'South',
      B3: '3',
      C3: '4',
      E1: '5',
      E2: '6',
    }),
  )
  expect(
    chartData(f, 's', spec({ r0: 'sr0', c0: 'sc0', r1: 'sr2', c1: 'sc2' }, { series: 'rows' })),
  ).toEqual({
    labels: ['Q1', 'Q2'],
    series: [
      { name: 'North', values: [1, 2] },
      { name: 'South', values: [3, 4] },
    ],
  })
  expect(
    chartData(f, 's', spec({ r0: 'sr0', c0: 'sc4', r1: 'sr1', c1: 'sc4' }, { headers: false })),
  ).toEqual({
    labels: ['1', '2'],
    series: [{ name: 'Series 1', values: [5, 6] }],
  })
  expect(chartData(f, 's', spec({ r0: 'gone', c0: 'sc4', r1: 'sr1', c1: 'sc4' }))).toEqual({
    labels: [],
    series: [],
  })
})
