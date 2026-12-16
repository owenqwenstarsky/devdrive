import { expect, test } from 'vitest'
import type { PivotSpec } from '../model/v2'
import { isError } from './calc/values'
import { computePivot } from './pivotTable'

const table = {
  cols: ['c0', 'c1', 'c2', 'c3'],
  header: ['Region', 'Product', 'Amount', 'Note'],
  rows: [
    ['East', 'A', 10, 'x'],
    ['West', 'A', 5, null],
    ['East', 'B', 7, 'y'],
    ['West', 'B', 'n/a', 'z'],
    [null, null, null, null],
    ['East', 'A', 3, null],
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

test('rows, values and grand total with drilldown records', () => {
  const r = computePivot(
    spec({
      rows: ['c0'],
      values: [
        { col: 'c2', fn: 'SUM' },
        { col: 'c3', fn: 'COUNTA' },
      ],
    }),
    table,
  )
  expect(r.cells).toEqual([
    ['Region', 'SUM of Amount', 'COUNTA of Note'],
    ['East', 20, 2],
    ['West', 5, 1],
    ['Grand total', 25, 3],
  ])
  expect(r.records[1][1]).toEqual([0, 2, 5])
  expect(r.records[3][1]).toEqual([0, 1, 2, 3, 5])
})

test('columns, filters, average and error-free empty groups', () => {
  const r = computePivot(
    spec({ rows: ['c0'], cols: ['c1'], values: [{ col: 'c2', fn: 'AVERAGE' }], filters: [] }),
    table,
  )
  expect(r.cells[0]).toEqual(['Region', 'A', 'B', 'Grand total'])
  expect(r.cells[1]).toEqual(['East', 6.5, 7, 20 / 3])
  expect(isError(r.cells[2][2])).toBe(true)
  const filtered = computePivot(
    spec({
      rows: ['c1'],
      values: [{ col: 'c2', fn: 'MAX' }],
      filters: [{ col: 'c0', hidden: ['West'] }],
    }),
    table,
  )
  expect(filtered.cells).toEqual([
    ['Product', 'MAX of Amount'],
    ['A', 10],
    ['B', 7],
    ['Grand total', 10],
  ])
  expect(computePivot(spec({ rows: ['zz'] }), table).error).toMatch(/no longer/)
  expect(computePivot(spec({ values: [{ col: 'c2', fn: 'COUNT' }] }), table).cells).toEqual([
    ['', 'COUNT of Amount'],
    ['Total', 4],
  ])
})
