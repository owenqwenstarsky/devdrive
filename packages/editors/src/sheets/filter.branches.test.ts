import { describe, expect, test } from 'vitest'
import { applyOps } from '../model/ops'
import type { Filter, SheetFile } from '../model/v2'
import { createEngine } from './calc/graph'
import { keyOf, sheetFrom } from './calc/testkit'
import {
  columnValues,
  dataRegion,
  filteredRows,
  looksLikeHeader,
  matchesCondition,
  removeDuplicatesOps,
  sortOps,
} from './filter'

type Cond = NonNullable<Filter['criteria'][string]['condition']>
const m = (
  op: Cond['op'],
  values: string[],
  value: Parameters<typeof matchesCondition>[1],
  shown = String(value ?? ''),
) => matchesCondition({ op, values }, value, shown)

describe('matchesCondition', () => {
  test('empty / notEmpty', () => {
    expect(m('empty', [], null)).toBe(true)
    expect(m('empty', [], '')).toBe(true)
    expect(m('notEmpty', [], 0)).toBe(true)
    expect(m('notEmpty', [], null)).toBe(false)
  })
  test('eq / ne by value or by shown text', () => {
    expect(m('eq', ['5'], 5)).toBe(true)
    expect(m('eq', ['$5.00'], 5, '$5.00')).toBe(true)
    expect(m('eq', ['APPLE'], 'apple')).toBe(true)
    expect(m('eq', [], null)).toBe(true)
    expect(m('ne', ['5'], 5)).toBe(false)
    expect(m('ne', ['5'], 6)).toBe(true)
  })
  test('contains / notContains', () => {
    expect(m('contains', ['PP'], 'apple')).toBe(true)
    expect(m('notContains', ['pp'], 'apple')).toBe(false)
    expect(m('notContains', ['zz'], 'apple')).toBe(true)
    expect(m('contains', [], 'x')).toBe(true)
  })
  test('comparisons skip blanks and text when the operand is a number', () => {
    expect(m('gt', ['5'], 6)).toBe(true)
    expect(m('gt', ['5'], 5)).toBe(false)
    expect(m('gte', ['5'], 5)).toBe(true)
    expect(m('lt', ['5'], 4)).toBe(true)
    expect(m('lt', ['5'], 5)).toBe(false)
    expect(m('lte', ['5'], 5)).toBe(true)
    expect(m('lte', ['5'], 6)).toBe(false)
    expect(m('gt', ['5'], null)).toBe(false)
    expect(m('gt', ['5'], 'text')).toBe(false)
    expect(m('gt', ['b'], 'c')).toBe(true)
    expect(m('lt', ['b'], 'a')).toBe(true)
  })
  test('between', () => {
    expect(m('between', ['1', '3'], 2)).toBe(true)
    expect(m('between', ['1', '3'], 4)).toBe(false)
    expect(m('between', ['1', '3'], null)).toBe(false)
    expect(m('between', [], 0)).toBe(true)
  })
  test('unknown operators pass', () => {
    expect(matchesCondition({ op: 'zzz' as Cond['op'], values: [] }, 1, '1')).toBe(true)
  })
})

describe('filteredRows', () => {
  const book = () =>
    sheetFrom(
      { S: { A1: 'Name', B1: 'Qty', A2: 'a', B2: '1', A3: 'b', B3: '5', A4: 'c', B4: '9' } },
      { rows: 6, cols: 3 },
    )
  const range = (f: SheetFile) => ({
    r0: f.tabs[0].rows[0],
    c0: f.tabs[0].cols[0],
    r1: f.tabs[0].rows[3],
    c1: f.tabs[0].cols[1],
  })
  test('no filter, unknown tab, stale range, unknown or empty criteria', () => {
    const f = book()
    const e = createEngine(f)
    expect(filteredRows(f, e, 't0', undefined).size).toBe(0)
    expect(filteredRows(f, e, 'nope', { range: range(f), criteria: {} }).size).toBe(0)
    expect(filteredRows(f, e, 't0', { range: { ...range(f), r0: 'gone' }, criteria: {} }).size).toBe(0)
    expect(
      filteredRows(f, e, 't0', {
        range: range(f),
        criteria: { gone: { hidden: ['a'] }, [f.tabs[0].cols[0]]: { hidden: [] } },
      }).size,
    ).toBe(0)
  })
  test('hidden values and conditions combine', () => {
    const f = book()
    const e = createEngine(f)
    const [cA, cB] = f.tabs[0].cols
    const hidden = filteredRows(f, e, 't0', {
      range: range(f),
      criteria: { [cA]: { hidden: ['a'] }, [cB]: { condition: { op: 'gt', values: ['4'] } } },
    })
    expect([...hidden].sort()).toEqual([1])
    const both = filteredRows(f, e, 't0', {
      range: range(f),
      criteria: { [cB]: { condition: { op: 'lt', values: ['6'] } } },
    })
    expect([...both]).toEqual([3])
  })
})

describe('columnValues', () => {
  test('counts and sorts values, blanks last; unknown tab throws', () => {
    const f = sheetFrom(
      { S: { A1: 'H', A2: 'b', A3: '2', A4: 'b', A6: '10', A7: 'TRUE' } },
      { rows: 8, cols: 1 },
    )
    const e = createEngine(f)
    expect(columnValues(f, e, 't0', { r0: 0, c0: 0, r1: 99, c1: 0 }, 0)).toEqual([
      { value: '2', count: 1 },
      { value: '10', count: 1 },
      { value: 'b', count: 2 },
      { value: 'TRUE', count: 1 },
      { value: '', count: 2 },
    ])
    expect(() => columnValues(f, e, 'nope', { r0: 0, c0: 0, r1: 1, c1: 0 }, 0)).toThrow(
      'Unknown tab nope',
    )
    // Column outside the tab: everything is blank.
    expect(columnValues(f, e, 't0', { r0: 0, c0: 0, r1: 2, c1: 0 }, 9)).toEqual([
      { value: '', count: 2 },
    ])
  })
  test('equal sort values fall back to the displayed text', () => {
    const f = sheetFrom({ S: { A2: '1', A3: '=1', A4: '1.0' } }, { rows: 4, cols: 1 })
    f.styles.push({ id: 'p', format: { type: 'number', decimals: 1 } })
    f.tabs[0].cells[keyOf(f.tabs[0], 'A3')].s = 'p'
    const e = createEngine(f)
    expect(columnValues(f, e, 't0', { r0: 0, c0: 0, r1: 3, c1: 0 }, 0)).toEqual([
      { value: '1', count: 1 },
      { value: '1.0', count: 2 },
    ])
  })
})

describe('dataRegion', () => {
  test('expands in every direction, including diagonals, and stops at blanks', () => {
    const f = sheetFrom({ S: { B2: '1', C3: '2', D3: '3', A5: 'far' } }, { rows: 6, cols: 5 })
    const e = createEngine(f)
    expect(dataRegion(f, e, 't0', 2, 3)).toEqual({ r0: 1, c0: 1, r1: 2, c1: 3 })
    expect(dataRegion(f, e, 't0', 4, 0)).toEqual({ r0: 4, c0: 0, r1: 4, c1: 0 })
  })
  test('full sheet', () => {
    const f = sheetFrom({ S: { A1: '1', B1: '1', A2: '1', B2: '1' } }, { rows: 2, cols: 2 })
    expect(dataRegion(f, createEngine(f), 't0', 0, 0)).toEqual({ r0: 0, c0: 0, r1: 1, c1: 1 })
  })
})

describe('looksLikeHeader', () => {
  const at = (
    cells: Record<string, string>,
    x = { r0: 0, c0: 0, r1: 3, c1: 1 },
    f = sheetFrom({ S: cells }, { rows: 5, cols: 3 }),
  ) => looksLikeHeader(f, createEngine(f), 't0', x)
  test('single rows, blank or non-text first rows are not headers', () => {
    expect(at({ A1: 'a' }, { r0: 0, c0: 0, r1: 0, c1: 1 })).toBe(false)
    expect(at({ A2: '1' })).toBe(false)
    expect(at({ A1: '1', B1: 'x', A2: '2' })).toBe(false)
  })
  test('bold labels, numbers or booleans below text labels', () => {
    const f = sheetFrom({ S: { A1: 'a', B1: 'b', A2: 'x', B2: 'y' } }, { rows: 5, cols: 3 })
    expect(looksLikeHeader(f, createEngine(f), 't0', { r0: 0, c0: 0, r1: 3, c1: 1 })).toBe(false)
    f.styles.push({ id: 'b', bold: true })
    f.tabs[0].cells[keyOf(f.tabs[0], 'B1')].s = 'b'
    expect(looksLikeHeader(f, createEngine(f), 't0', { r0: 0, c0: 0, r1: 3, c1: 1 })).toBe(true)
    expect(at({ A1: 'a', B1: '', A2: 'x', B2: 'TRUE' })).toBe(false)
    expect(at({ A1: 'a', B1: 'b', A2: 'x', B3: 'TRUE' })).toBe(true)
    // A range extending past the tab edge has no cell objects there.
    expect(at({ A1: 'a', A2: '3' }, { r0: 0, c0: 0, r1: 3, c1: 9 })).toBe(true)
  })
})

describe('sortOps', () => {
  test('no keys or fewer than two visible rows do nothing; unknown tab throws', () => {
    const f = sheetFrom({ S: { A1: '2', A2: '1' } }, { rows: 3, cols: 1 })
    const e = createEngine(f)
    expect(sortOps(f, e, 't0', { r0: 0, c0: 0, r1: 1, c1: 0 }, [], false)).toEqual([])
    expect(sortOps(f, e, 't0', { r0: 0, c0: 0, r1: 1, c1: 0 }, [{ col: 0, desc: false }], true)).toEqual(
      [],
    )
    expect(() => sortOps(f, e, 'nope', { r0: 0, c0: 0, r1: 1, c1: 0 }, [], false)).toThrow()
  })
  test('rows hidden by props or the shared filter stay put; ties use later keys then order', () => {
    const f = sheetFrom(
      {
        S: {
          A1: 'b',
          B1: '2',
          A2: 'a',
          B2: '9',
          A3: 'b',
          B3: '1',
          A4: 'z',
          B4: '0',
          A5: 'a',
          B5: '9',
          C5: '=B5*2',
        },
      },
      { rows: 6, cols: 3 },
    )
    const t = f.tabs[0]
    t.rowProps[t.rows[3]] = { hidden: true }
    t.filter = { range: { r0: t.rows[0], c0: t.cols[0], r1: t.rows[5], c1: t.cols[2] }, criteria: {} }
    const e = createEngine(f)
    const ops = sortOps(
      f,
      e,
      't0',
      { r0: 0, c0: 0, r1: 99, c1: 2 },
      [
        { col: 0, desc: false },
        { col: 1, desc: true },
      ],
      false,
    )
    const next = applyOps(f, ops).root.tabs[0]
    const col = (c: number) => next.rows.map((r) => next.cells[r + ':' + next.cols[c]]?.v)
    expect(col(0)).toEqual(['a', 'a', 'b', 'z', 'b', undefined])
    expect(col(1)).toEqual(['9', '9', '2', '0', '1', undefined])
    // The formula moved from row 5 to row 1 and still points at its own row.
    expect(col(2)).toEqual([undefined, '=B2*2', undefined, undefined, undefined, undefined])
  })
})

describe('removeDuplicatesOps', () => {
  test('all columns by default, typed keys, nothing to remove', () => {
    const f = sheetFrom(
      {
        S: {
          A1: 'x',
          A2: 'X',
          A3: '1',
          A4: '1.0',
          A5: 'TRUE',
          A6: 'true',
          A7: '=1/0',
          A8: '=1/0',
          B9: 'q',
        },
      },
      { rows: 10, cols: 2 },
    )
    const e = createEngine(f)
    const res = removeDuplicatesOps(f, e, 't0', { r0: 0, c0: 0, r1: 8, c1: 0 }, [], false)
    expect(res.removed).toBe(4)
    const next = applyOps(f, res.ops).root.tabs[0]
    const vals = next.rows.map((r) => next.cells[r + ':' + next.cols[0]]?.v)
    expect(vals.slice(0, 9)).toEqual([
      'x',
      '1',
      'TRUE',
      '=1/0',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ])
    expect(removeDuplicatesOps(f, e, 't0', { r0: 1, c0: 0, r1: 2, c1: 1 }, [0, 1], false)).toEqual({
      ops: [],
      removed: 0,
    })
  })
  test('blank and empty-string values are the same key', () => {
    const f = sheetFrom({ S: { A1: 'h', B2: '1', A3: '=""', B3: '1' } }, { rows: 4, cols: 2 })
    const res = removeDuplicatesOps(f, createEngine(f), 't0', { r0: 0, c0: 0, r1: 2, c1: 1 }, [], true)
    expect(res.removed).toBe(1)
  })
})
