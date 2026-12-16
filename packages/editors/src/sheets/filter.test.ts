import { describe, expect, test } from 'vitest'
import { applyOps } from '../model/ops'
import type { SheetFile, SheetTab } from '../model/v2'
import { cellKey, parseCell } from './addresses'
import { createEngine } from './calc/graph'
import {
  columnValues,
  dataRegion,
  filteredRows,
  looksLikeHeader,
  removeDuplicatesOps,
  sortOps,
} from './filter'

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

const data = () =>
  book(
    tab('s', {
      A1: 'Name',
      B1: 'Dept',
      C1: 'Pay',
      D1: 'Double',
      A2: 'Ann',
      B2: 'Ops',
      C2: '30',
      D2: '=C2*2',
      A3: 'Bob',
      B3: 'Eng',
      C3: '10',
      D3: '=C3*2',
      A4: 'Cy',
      B4: 'Ops',
      C4: '20',
      D4: '=C4*2',
      A5: 'Di',
      B5: 'Eng',
      C5: '',
      D5: '=C5*2',
      A6: 'Ed',
      B6: 'Eng',
      C6: '10',
      D6: '=C6*2',
      F1: 'far',
    }),
  )
const col = (f: SheetFile, c: string, n = 6) =>
  Array.from({ length: n - 1 }, (_, i) => v(f, 's', c + (i + 2)))

describe('sort', () => {
  test('stable multi-key sort of whole records, blanks last, formulas follow their row', () => {
    const f = data()
    const e = createEngine(f)
    const x = { r0: 0, c0: 0, r1: 5, c1: 3 }
    const ops = sortOps(f, e, 's', x, [{ col: 2, desc: false }], true)
    const next = applyOps(f, ops).root
    expect(col(next, 'A')).toEqual(['Bob', 'Ed', 'Cy', 'Ann', 'Di'])
    expect(col(next, 'D')).toEqual(['=C2*2', '=C3*2', '=C4*2', '=C5*2', '=C6*2'])
    expect(v(next, 's', 'A1')).toBe('Name')
    expect(v(next, 's', 'F1')).toBe('far')
    const e2 = createEngine(next)
    expect(e2.valueAt('s', 1, 3)).toBe(20)
    const multi = applyOps(
      f,
      sortOps(
        f,
        e,
        's',
        x,
        [
          { col: 1, desc: true },
          { col: 2, desc: true },
        ],
        true,
      ),
    ).root
    expect(col(multi, 'A')).toEqual(['Ann', 'Cy', 'Bob', 'Ed', 'Di'])
    const desc = applyOps(f, sortOps(f, e, 's', x, [{ col: 2, desc: true }], true)).root
    expect(col(desc, 'A')).toEqual(['Ann', 'Cy', 'Bob', 'Ed', 'Di'])
  })
  test('hidden rows stay in place', () => {
    const f = data()
    f.tabs[0].rowProps['sr2'] = { hidden: true }
    const e = createEngine(f)
    const next = applyOps(
      f,
      sortOps(f, e, 's', { r0: 0, c0: 0, r1: 5, c1: 3 }, [{ col: 0, desc: true }], true),
    ).root
    expect(col(next, 'A')).toEqual(['Ed', 'Bob', 'Di', 'Cy', 'Ann'])
  })
  test('header detection and data region', () => {
    const f = data()
    const e = createEngine(f)
    expect(looksLikeHeader(f, e, 's', { r0: 0, c0: 0, r1: 5, c1: 3 })).toBe(true)
    expect(looksLikeHeader(f, e, 's', { r0: 1, c0: 0, r1: 5, c1: 1 })).toBe(false)
    expect(dataRegion(f, e, 's', 2, 1)).toEqual({ r0: 0, c0: 0, r1: 5, c1: 3 })
  })
})

describe('filter', () => {
  test('hidden values and conditions; header never hidden', () => {
    const f = data()
    const e = createEngine(f)
    const range = { r0: 'sr0', c0: 'sc0', r1: 'sr5', c1: 'sc3' }
    expect(
      [...filteredRows(f, e, 's', { range, criteria: { sc1: { hidden: ['Eng'] } } })].sort(),
    ).toEqual([2, 4, 5])
    expect(
      [
        ...filteredRows(f, e, 's', {
          range,
          criteria: { sc2: { condition: { op: 'gt', values: ['15'] } } },
        }),
      ].sort(),
    ).toEqual([2, 4, 5])
    expect(
      [
        ...filteredRows(f, e, 's', {
          range,
          criteria: { sc2: { condition: { op: 'empty', values: [] } } },
        }),
      ].sort(),
    ).toEqual([1, 2, 3, 5])
    expect(
      [
        ...filteredRows(f, e, 's', {
          range,
          criteria: { sc0: { condition: { op: 'contains', values: ['D'] } } },
        }),
      ].sort(),
    ).toEqual([1, 2, 3])
    expect(
      [
        ...filteredRows(f, e, 's', {
          range,
          criteria: { sc2: { condition: { op: 'between', values: ['10', '20'] } } },
        }),
      ].sort(),
    ).toEqual([1, 4])
    expect(filteredRows(f, e, 's', undefined).size).toBe(0)
  })
  test('column values with counts, blanks last', () => {
    const f = data()
    const e = createEngine(f)
    expect(columnValues(f, e, 's', { r0: 0, c0: 0, r1: 5, c1: 3 }, 2)).toEqual([
      { value: '10', count: 2 },
      { value: '20', count: 1 },
      { value: '30', count: 1 },
      { value: '', count: 1 },
    ])
  })
})

test('remove duplicates keeps first occurrences and shifts records up', () => {
  const f = book(
    tab('s', {
      A1: 'k',
      B1: 'v',
      A2: 'a',
      B2: '1',
      A3: 'A',
      B3: '2',
      A4: 'b',
      B4: '3',
      A5: 'a',
      B5: '4',
    }),
  )
  const e = createEngine(f)
  const r = removeDuplicatesOps(f, e, 's', { r0: 0, c0: 0, r1: 4, c1: 1 }, [0], true)
  expect(r.removed).toBe(2)
  const next = applyOps(f, r.ops).root
  expect([v(next, 's', 'A2'), v(next, 's', 'A3'), v(next, 's', 'A4'), v(next, 's', 'B3')]).toEqual([
    'a',
    'b',
    undefined,
    '3',
  ])
})
