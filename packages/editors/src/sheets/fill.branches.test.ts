import { describe, expect, test } from 'vitest'
import { applyOps } from '../model/ops'
import { keyOf, sheetFrom } from './calc/testkit'
import { fillOps, fillPreview, seriesValues } from './fill'

describe('seriesValues edge cases', () => {
  test.each([
    // Counts and empty input.
    [['1'], 0, []],
    [[], 2, ['', '']],
    // Apostrophe-prefixed text repeats.
    [["'1", "'2"], 3, ["'1", "'2", "'1"]],
    // Constant numbers stay constant (zero slope).
    [['5', '5'], 2, ['5', '5']],
    // Mixing percent and plain numbers is not a series.
    [['10%', '2'], 2, ['10%', '2']],
    // Decreasing series and decimals.
    [['3', '1'], 2, ['-1', '-3']],
    [['0.25', '0.5'], 2, ['0.75', '1.00']],
    // Dates: two-digit year US style, ISO with a day step, monthly with a negative step, mixed styles.
    [['1/30/24'], 2, ['1/31/24', '2/1/24']],
    [['2024-01-01', '2024-01-03'], 2, ['2024-01-05', '2024-01-07']],
    [['2024-03-15', '2024-01-15'], 2, ['2023-11-15', '2023-09-15']],
    [['2024-01-01', '1/2/2024'], 2, ['1/3/2024', '1/4/2024']],
    // Same day of month but zero month step → day trend.
    [['2024-01-05', '2024-01-05'], 1, ['2024-01-05']],
    // Plain text without numbers or names repeats.
    [['Room A', 'Room B'], 3, ['Room A', 'Room B', 'Room A']],
    // Names: lower case, step of two, wrapping, full vs short mismatch.
    [['mon', 'wed'], 2, ['fri', 'sun']],
    [['Sunday'], 1, ['Monday']],
    [['Mon', 'Tuesday'], 2, ['Mon', 'Tuesday']],
    [['Mon', 'Mon'], 2, ['Mon', 'Mon']],
    // Text + number: different prefixes, no prefix/suffix, suffix only, negative trend.
    [['a1', 'b2'], 2, ['a1', 'b2']],
    [['1st'], 2, ['2st', '3st']],
    [['Week 2', 'Week 1'], 3, ['Week 0', 'Week -1', 'Week -2']],
    [['x', 'y1'], 2, ['x', 'y1']],
  ] as [string[], number, string[]][])('%j × %i', (raws, n, out) =>
    expect(seriesValues(raws, n)).toEqual(out),
  )
})

describe('fillOps / fillPreview', () => {
  const book = () => {
    const f = sheetFrom({ S: { A1: '1', A2: '2', B1: '=A1', C1: 'x' } }, { rows: 6, cols: 5 })
    f.tabs[0].cells[keyOf(f.tabs[0], 'C1')].s = 'st'
    return f
  }
  test('unknown tabs and targets that do not extend the source', () => {
    const f = book()
    expect(fillOps(f, 'nope', { r0: 0, c0: 0, r1: 0, c1: 0 }, { r0: 0, c0: 0, r1: 3, c1: 0 })).toEqual(
      [],
    )
    expect(
      fillPreview(f, 'nope', { r0: 0, c0: 0, r1: 0, c1: 0 }, { r0: 0, c0: 0, r1: 3, c1: 0 }),
    ).toEqual([])
    expect(fillOps(f, 't0', { r0: 0, c0: 0, r1: 1, c1: 0 }, { r0: 0, c0: 0, r1: 1, c1: 0 })).toEqual([])
    expect(fillOps(f, 't0', { r0: 0, c0: 0, r1: 1, c1: 0 }, { r0: 0, c0: 0, r1: 3, c1: 2 })).toEqual([])
  })
  test('filling left reverses the series and shifts formulas', () => {
    const f = sheetFrom({ S: { C1: '3', D1: '4', C2: '=D2+1' } }, { rows: 3, cols: 5 })
    expect(fillPreview(f, 't0', { r0: 0, c0: 2, r1: 0, c1: 3 }, { r0: 0, c0: 0, r1: 0, c1: 3 })).toEqual(
      [
        { r: 0, c: 1, raw: '2' },
        { r: 0, c: 0, raw: '1' },
      ],
    )
    expect(fillPreview(f, 't0', { r0: 1, c0: 2, r1: 1, c1: 2 }, { r0: 1, c0: 1, r1: 1, c1: 2 })).toEqual(
      [{ r: 1, c: 1, raw: '=C2+1' }],
    )
  })
  test('blank source cells clear targets and drop styles; styled cells copy their style', () => {
    const f = book()
    const t = f.tabs[0]
    t.cells[keyOf(t, 'D2')] = { v: 'old', s: 'q' }
    // Fill C1:D1 (x, blank) down to row 3.
    const ops = fillOps(f, 't0', { r0: 0, c0: 2, r1: 0, c1: 3 }, { r0: 0, c0: 2, r1: 2, c1: 3 })
    const next = applyOps(f, ops).root.tabs[0]
    expect(next.cells[keyOf(t, 'C2')]).toEqual({ v: 'x', s: 'st' })
    expect(next.cells[keyOf(t, 'C3')]).toEqual({ v: 'x', s: 'st' })
    expect(next.cells[keyOf(t, 'D2')]).toBeUndefined()
    // Filling a blank over blanks is a no-op.
    expect(fillOps(f, 't0', { r0: 4, c0: 4, r1: 4, c1: 4 }, { r0: 4, c0: 4, r1: 5, c1: 4 })).toEqual([])
  })
  test('positions outside the tab are ignored when reading sources', () => {
    const f = book()
    expect(fillPreview(f, 't0', { r0: 0, c0: 9, r1: 0, c1: 9 }, { r0: 0, c0: 9, r1: 1, c1: 9 })).toEqual(
      [{ r: 1, c: 9, raw: '' }],
    )
  })
})
