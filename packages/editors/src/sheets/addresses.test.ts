import { describe, expect, test } from 'vitest'
import {
  axisIndex,
  formatCell,
  formatRect,
  keyAt,
  parseCell,
  parseRange,
  posOfKey,
  quoteSheet,
  rangeLabel,
  rect,
  rectArea,
  rectContains,
  rectEquals,
  rectIntersection,
  rectOf,
  rectUnion,
  resolveRange,
  splitKey,
  tabByName,
  toRangeRef,
  usedRect,
} from './addresses'
import { keyOf, sheetFrom } from './calc/testkit'

const bounds = { rows: 100, cols: 26 }

describe('rectangles', () => {
  test('rect normalizes corners and defaults to a single cell', () => {
    expect(rect(5, 4, 1, 2)).toEqual({ r0: 1, c0: 2, r1: 5, c1: 4 })
    expect(rect(3, 7)).toEqual({ r0: 3, c0: 7, r1: 3, c1: 7 })
    expect(rectOf({ r: 2, c: 2 })).toEqual(rect(2, 2))
    expect(rectOf({ r: 2, c: 9 }, { r: 0, c: 1 })).toEqual({ r0: 0, c0: 1, r1: 2, c1: 9 })
  })
  test('contains, intersects, area, equals, union', () => {
    const a = rect(0, 0, 3, 3),
      b = rect(2, 2, 5, 5),
      c = rect(10, 10)
    expect(rectContains(a, 3, 3)).toBe(true)
    expect(rectContains(a, 4, 0)).toBe(false)
    expect(rectIntersection(a, b)).toEqual(rect(2, 2, 3, 3))
    expect(rectIntersection(a, c)).toBeNull()
    expect(rectArea(a)).toBe(16)
    expect(rectEquals(a, rect(0, 0, 3, 3))).toBe(true)
    expect(rectEquals(a, rect(0, 0, 3, 4))).toBe(false)
    expect(rectEquals(a, rect(0, 1, 3, 3))).toBe(false)
    expect(rectUnion(a, c)).toEqual(rect(0, 0, 10, 10))
  })
})

describe('A1 formatting and parsing', () => {
  test('formatCell / formatRect', () => {
    expect(formatCell(3, 1)).toBe('B4')
    expect(formatCell(3, 1, true, true)).toBe('$B$4')
    expect(formatCell(0, 27, true)).toBe('AB$1')
    expect(formatRect(rect(0, 0))).toBe('A1')
    expect(formatRect(rect(0, 0, 4, 2))).toBe('A1:C5')
  })
  test('parseCell accepts absolute markers and rejects junk or out-of-bounds', () => {
    expect(parseCell(' b$4 ')).toEqual({ r: 3, c: 1, absR: true, absC: false })
    expect(parseCell('$A1')).toEqual({ r: 0, c: 0, absR: false, absC: true })
    expect(parseCell('A0')).toBeNull()
    expect(parseCell('ABCD1')).toBeNull()
    // ZZZ is the last column (index 18,277).
    expect(parseCell('ZZZ1')?.c).toBe(18_277)
    expect(parseCell('A200001')).toBeNull()
    expect(parseCell('A200000')).toEqual({ r: 199_999, c: 0, absR: false, absC: false })
  })
  test('quoteSheet', () => {
    expect(quoteSheet('Budget')).toBe('Budget')
    expect(quoteSheet('_data.v2')).toBe('_data.v2')
    expect(quoteSheet('My tab')).toBe("'My tab'")
    expect(quoteSheet("Bob's")).toBe("'Bob''s'")
    expect(quoteSheet('A1')).toBe("'A1'")
    expect(quoteSheet('true')).toBe("'true'")
    expect(quoteSheet('Q1x')).toBe("'Q1x'")
    expect(quoteSheet('2024')).toBe("'2024'")
  })
  test('rangeLabel', () => {
    expect(rangeLabel(undefined, rect(0, 0, 1, 1))).toBe('A1:B2')
    expect(rangeLabel('My tab', rect(1, 1))).toBe("'My tab'!B2")
  })
})

describe('parseRange', () => {
  test('cells and rectangles, with sheets', () => {
    expect(parseRange('a1:b5', bounds)).toEqual({ sheet: undefined, rect: rect(0, 0, 4, 1) })
    expect(parseRange('$C$3', bounds)).toEqual({ sheet: undefined, rect: rect(2, 2) })
    expect(parseRange('B5:A1', bounds)!.rect).toEqual(rect(0, 0, 4, 1))
    expect(parseRange('Sheet1!A1', bounds)!.sheet).toBe('Sheet1')
    expect(parseRange("'My ''tab'''!B2:C3", bounds)).toEqual({
      sheet: "My 'tab'",
      rect: rect(1, 1, 2, 2),
    })
    // A lone quote is kept as-is.
    expect(parseRange("'!A1", bounds)!.sheet).toBe("'")
    // A leading "!" has no sheet name and is not a valid reference.
    expect(parseRange('!A1', bounds)).toBeNull()
  })
  test('whole rows and columns expand to the bounds', () => {
    expect(parseRange('3:5', bounds)).toEqual({
      sheet: undefined,
      rect: rect(2, 0, 4, 25),
      whole: 'rows',
    })
    expect(parseRange('7', bounds)).toEqual({ sheet: undefined, rect: rect(6, 0, 6, 25), whole: 'rows' })
    expect(parseRange('C:a', bounds)).toEqual({
      sheet: undefined,
      rect: rect(0, 0, 99, 2),
      whole: 'cols',
    })
    expect(parseRange('$B:$B', bounds)!.whole).toBe('cols')
  })
  test('invalid or out-of-bounds input', () => {
    for (const s of [
      '',
      ':A1',
      'A1:B2:C3',
      'A1:',
      '0:3',
      '3:0',
      '3:101',
      '101:3',
      'AA:A',
      'A:AA',
      'foo bar',
      'A1:B999',
      'AA1',
      'A1:Z1x',
    ])
      expect(parseRange(s, bounds), s).toBeNull()
  })
})

describe('stable IDs ↔ positions', () => {
  const f = sheetFrom({ S: { A1: '1', C4: 'x', B2: '' } }, { rows: 5, cols: 4 })
  const t = f.tabs[0]
  test('axisIndex is cached per array identity', () => {
    expect(axisIndex(t).row).toBe(axisIndex(t).row)
    expect(axisIndex(t).col.get(t.cols[2])).toBe(2)
  })
  test('resolveRange fails for any missing anchor', () => {
    const ref = toRangeRef(t, rect(1, 1, 2, 2))
    expect(resolveRange(t, ref)).toEqual(rect(1, 1, 2, 2))
    for (const k of ['r0', 'r1', 'c0', 'c1'] as const)
      expect(resolveRange(t, { ...ref, [k]: 'gone' }), k).toBeNull()
  })
  test('toRangeRef clamps to the tab', () => {
    expect(toRangeRef(t, { r0: -3, c0: -1, r1: 99, c1: 99 })).toEqual({
      r0: t.rows[0],
      c0: t.cols[0],
      r1: t.rows[4],
      c1: t.cols[3],
    })
  })
  test('keyAt and posOfKey', () => {
    expect(keyAt(t, 0, 0)).toBe(keyOf(t, 'A1'))
    expect(keyAt(t, 9, 0)).toBeUndefined()
    expect(keyAt(t, 0, 9)).toBeUndefined()
    expect(posOfKey(t, keyOf(t, 'C4'))).toEqual({ r: 3, c: 2 })
    expect(posOfKey(t, 'gone:' + t.cols[0])).toBeUndefined()
    expect(posOfKey(t, t.rows[0] + ':gone')).toBeUndefined()
    expect(splitKey('a:b:c')).toEqual(['a', 'b:c'])
  })
  test('tabByName is case-insensitive', () => {
    expect(tabByName(f, 's')?.id).toBe('t0')
    expect(tabByName(f, 'x')).toBeUndefined()
  })
  test('usedRect ignores blanks and orphan keys', () => {
    expect(usedRect(t)).toEqual(rect(0, 0, 3, 2))
    const g = sheetFrom({ S: {} }, { rows: 5, cols: 4 })
    expect(usedRect(g.tabs[0])).toBeNull()
    g.tabs[0].cells['gone:' + g.tabs[0].cols[0]] = { v: 'x' }
    g.tabs[0].cells[keyOf(g.tabs[0], 'B3')] = { s: 'st' }
    expect(usedRect(g.tabs[0])).toBeNull()
    g.tabs[0].cells[keyOf(g.tabs[0], 'D2')] = { v: '1' }
    g.tabs[0].cells[keyOf(g.tabs[0], 'B5')] = { v: '1' }
    expect(usedRect(g.tabs[0])).toEqual(rect(1, 1, 4, 3))
  })
})
