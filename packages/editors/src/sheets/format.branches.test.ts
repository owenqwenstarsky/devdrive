import { describe, expect, test, vi } from 'vitest'
import * as ids from '../model/ids'
import { applyOps } from '../model/ops'
import type { CellStyle, NumberFormat } from '../model/v2'
import { createEngine } from './calc/graph'
import { keyOf, sheetFrom } from './calc/testkit'
import { dateSerial, err } from './calc/values'
import {
  borderOps,
  displayAt,
  displayText,
  formatPattern,
  formatValue,
  isTextFormat,
  normalizeStyle,
  populatedIn,
  styleById,
  styleCellsOps,
  styleInterner,
  styleKey,
  styleOps,
  type BorderMode,
} from './format'

vi.mock('../model/ids', async (orig) => {
  const real = await orig<typeof import('../model/ids')>()
  return { ...real, newId: vi.fn(real.newId) }
})

const book = (cells: Record<string, string> = {}, rows = 10, cols = 5) =>
  sheetFrom({ S: cells }, { rows, cols })

describe('style helpers', () => {
  test('styleById handles missing IDs', () => {
    const f = book()
    f.styles.push({ id: 'a', bold: true })
    expect(styleById(f, undefined)).toBeUndefined()
    expect(styleById(f, 'zz')).toBeUndefined()
    expect(styleById(f, 'a')).toEqual({ id: 'a', bold: true })
  })
  test('normalizeStyle drops ids, false flags, empty borders and bare auto formats', () => {
    expect(normalizeStyle(undefined)).toEqual({})
    expect(
      normalizeStyle({
        id: 'x',
        bold: false,
        italic: true,
        color: undefined,
        borders: { top: undefined },
        format: { type: 'auto' },
      } as CellStyle),
    ).toEqual({ italic: true })
    const thin = { style: 'thin' as const, color: '#000000' }
    expect(
      normalizeStyle({ borders: { top: thin, left: undefined }, format: { type: 'auto', decimals: 2 } }),
    ).toEqual({
      borders: { top: thin },
      format: { type: 'auto', decimals: 2 },
    })
  })
  test('styleKey is independent of key order and undefined keys', () => {
    expect(styleKey({ bold: true, color: '#ff0000' })).toBe(styleKey({ color: '#ff0000', bold: true }))
    expect(styleKey({ format: { type: 'number', decimals: 2 } })).toBe(
      styleKey({ format: { decimals: 2, type: 'number', currency: undefined } }),
    )
  })
  test('styleInterner reuses existing styles and appends new ones after the last, skipping taken IDs', () => {
    const f = book()
    f.styles.push({ id: 'a', bold: true }, { id: 'b', bold: true })
    const intern = styleInterner(f)
    expect(intern.idFor(undefined)).toBeUndefined()
    expect(intern.idFor({ bold: false })).toBeUndefined()
    expect(intern.idFor({ bold: true })).toBe('a')
    vi.mocked(ids.newId).mockReturnValueOnce('a').mockReturnValueOnce('stNEW')
    expect(intern.idFor({ italic: true })).toBe('stNEW')
    expect(intern.idFor({ italic: true })).toBe('stNEW')
    expect(intern.ops).toEqual([
      { t: 'ins', p: ['styles'], v: { id: 'stNEW', italic: true }, after: 'b' },
    ])
    const empty = styleInterner(book())
    empty.idFor({ bold: true })
    expect(empty.ops[0]).toMatchObject({ after: null })
  })
  test('isTextFormat', () => {
    expect(isTextFormat(undefined)).toBe(false)
    expect(isTextFormat({ id: 'x', format: { type: 'text' } })).toBe(true)
    expect(isTextFormat({ id: 'x', format: { type: 'number' } })).toBe(false)
  })
})

describe('styleOps and styleCellsOps', () => {
  test('unknown tabs produce no ops', () => {
    const f = book()
    expect(styleOps(f, 'nope', [{ r0: 0, c0: 0, r1: 0, c1: 0 }], { bold: true })).toEqual([])
    expect(styleCellsOps(f, 'nope', [{ r: 0, c: 0 }], () => ({ bold: true }))).toEqual([])
    expect(borderOps(f, 'nope', { r0: 0, c0: 0, r1: 0, c1: 0 }, 'all')).toEqual([])
  })
  test('function patches, border merging, out-of-tab rects and duplicate positions', () => {
    const f = book({ A1: '1' })
    const thin = { style: 'thin' as const, color: '#000000' }
    const thick = { style: 'thick' as const, color: '#ff0000' }
    // Rectangles fully outside the tab are dropped.
    expect(styleOps(f, 't0', [{ r0: 50, c0: 0, r1: 60, c1: 0 }], { bold: true })).toEqual([])
    const a = applyOps(
      f,
      styleOps(f, 't0', [{ r0: 0, c0: 0, r1: 0, c1: 0 }], { borders: { top: thin } }),
    ).root
    const b = applyOps(
      a,
      styleOps(a, 't0', [{ r0: 0, c0: 0, r1: 0, c1: 0 }], { borders: { left: thick } }),
    ).root
    const s = styleById(b, b.tabs[0].cells[keyOf(b.tabs[0], 'A1')].s)!
    expect(s.borders).toEqual({ top: thin, left: thick })
    const c = applyOps(
      b,
      styleOps(b, 't0', [{ r0: 0, c0: 0, r1: 0, c1: 0 }], (x) => ({
        ...x,
        borders: undefined,
        bold: true,
      })),
    ).root
    expect(styleById(c, c.tabs[0].cells[keyOf(c.tabs[0], 'A1')].s)).toMatchObject({ bold: true })
    expect(styleById(c, c.tabs[0].cells[keyOf(c.tabs[0], 'A1')].s)!.borders).toBeUndefined()
    const ops = styleCellsOps(
      f,
      't0',
      [
        { r: 0, c: 0 },
        { r: 0, c: 0 },
        { r: 99, c: 0 },
        { r: 0, c: 99 },
        { r: 1, c: 1 },
      ],
      (base, r) => (r === 1 ? null : { ...base, italic: true }),
    )
    expect(ops.filter((o) => o.p[0] === 'tabs')).toHaveLength(1)
    // Removing the only style of a value-less cell deletes the cell.
    const styled = applyOps(f, styleOps(f, 't0', [{ r0: 2, c0: 2, r1: 2, c1: 2 }], { bold: true })).root
    const cleared = styleOps(styled, 't0', [{ r0: 2, c0: 2, r1: 2, c1: 2 }], { bold: undefined })
    expect(cleared).toEqual([
      { t: 'set', p: ['tabs', 't0', 'cells', keyOf(f.tabs[0], 'C3')], v: undefined },
    ])
    // Unchanged style → no op.
    expect(styleOps(styled, 't0', [{ r0: 2, c0: 2, r1: 2, c1: 2 }], { bold: true })).toEqual([])
  })
  test('huge selections are clipped to the used rows (at least 1000 rows)', () => {
    // 84,000 × 3 cells exceed the 250,000-cell budget, so only used rows (min. 1000) are styled.
    const f = sheetFrom({ S: {} }, { rows: 84_000, cols: 3 })
    const t = f.tabs[0]
    const count = () =>
      styleOps(f, 't0', [{ r0: 0, c0: 0, r1: 83_999, c1: 2 }], { bold: true }).filter(
        (o) => o.p[0] === 'tabs',
      ).length
    expect(count()).toBe(1000 * 3)
    t.cells[keyOf(t, 'A5')] = { v: 'x' }
    expect(count()).toBe(1000 * 3)
    t.cells[keyOf(t, 'B2500')] = { v: 'x' }
    expect(count()).toBe(2500 * 3)
  })
})

describe('borderOps modes', () => {
  const thick = { style: 'thick' as const, color: '#ff0000' }
  const sidesAfter = (mode: BorderMode) => {
    const f = book()
    const next = applyOps(f, borderOps(f, 't0', { r0: 0, c0: 0, r1: 2, c1: 2 }, mode, thick)).root
    const out: Record<string, string[]> = {}
    for (const a1 of ['A1', 'B2', 'C3', 'A3', 'C1']) {
      const s = styleById(next, next.tabs[0].cells[keyOf(next.tabs[0], a1)]?.s)
      out[a1] = Object.keys(s?.borders ?? {}).sort()
    }
    return out
  }
  test.each<[BorderMode, Record<string, string[]>]>([
    [
      'all',
      {
        A1: ['bottom', 'left', 'right', 'top'],
        B2: ['bottom', 'left', 'right', 'top'],
        C3: ['bottom', 'left', 'right', 'top'],
        A3: ['bottom', 'left', 'right', 'top'],
        C1: ['bottom', 'left', 'right', 'top'],
      },
    ],
    [
      'inner',
      {
        A1: ['bottom', 'right'],
        B2: ['bottom', 'left', 'right', 'top'],
        C3: ['left', 'top'],
        A3: ['right', 'top'],
        C1: ['bottom', 'left'],
      },
    ],
    ['top', { A1: ['top'], B2: [], C3: [], A3: [], C1: ['top'] }],
    ['bottom', { A1: [], B2: [], C3: ['bottom'], A3: ['bottom'], C1: [] }],
    ['left', { A1: ['left'], B2: [], C3: [], A3: ['left'], C1: [] }],
    ['right', { A1: [], B2: [], C3: ['right'], A3: [], C1: ['right'] }],
  ])('%s', (mode, expected) => expect(sidesAfter(mode)).toEqual(expected))
  test('none removes borders; rects outside the tab do nothing; default border is thin black', () => {
    const f = book()
    const withB = applyOps(f, borderOps(f, 't0', { r0: 0, c0: 0, r1: 0, c1: 0 }, 'all')).root
    const s = styleById(withB, withB.tabs[0].cells[keyOf(withB.tabs[0], 'A1')].s)!
    expect(s.borders!.top).toEqual({ style: 'thin', color: '#000000' })
    const none = applyOps(withB, borderOps(withB, 't0', { r0: 0, c0: 0, r1: 0, c1: 0 }, 'none')).root
    expect(none.tabs[0].cells[keyOf(none.tabs[0], 'A1')]).toBeUndefined()
    expect(borderOps(f, 't0', { r0: 40, c0: 0, r1: 41, c1: 0 }, 'all')).toEqual([])
  })
})

describe('formatValue', () => {
  test('errors, strings, non-finite numbers', () => {
    expect(formatValue(err('#DIV/0!'))).toBe('#DIV/0!')
    expect(formatValue(err('#REF!'), { type: 'number' })).toBe('#REF!')
    expect(formatValue(false)).toBe('FALSE')
    expect(formatValue('abc', { type: 'number' })).toBe('abc')
    expect(formatValue('abc', { type: 'custom' })).toBe('abc')
    expect(formatValue('abc', { type: 'custom', pattern: '"[" @ "]"' })).toBe('[ abc ]')
    expect(formatValue(Infinity)).toBe('#NUM!')
    expect(formatValue(NaN, { type: 'number' })).toBe('#NUM!')
  })
  test('auto hints', () => {
    const d = dateSerial(2024, 2, 29)
    expect(formatValue(d + 0.5, undefined, 'datetime')).toBe('2/29/2024 12:00:00')
    expect(formatValue(0.25, undefined, 'time')).toBe('6:00:00 AM')
    expect(formatValue(0.125, undefined, 'percent')).toBe('12.5%')
    expect(formatValue(7, { type: 'auto' }, undefined)).toBe('7')
  })
  test.each<[number, NumberFormat, string]>([
    [1234.5, { type: 'text' }, '1234.5'],
    [1234.5, { type: 'number', thousands: false }, '1234.50'],
    [-0.001, { type: 'number' }, '0.00'],
    [-0.001, { type: 'currency' }, '$0.00'],
    [1234, { type: 'currency', decimals: 0, thousands: false }, '$1234'],
    [1234.5, { type: 'accounting' }, '$ 1,234.50'],
    [0.001, { type: 'accounting' }, '$ -'],
    [-1234.5, { type: 'accounting', currency: '€', decimals: 1 }, '(€1,234.5)'],
    [1000, { type: 'accounting', thousands: false, decimals: 0 }, '$ 1000'],
    [-0.0001, { type: 'percent' }, '-0.01%'],
    [-0.000001, { type: 'percent' }, '0.00%'],
    [-0.5, { type: 'percent', decimals: 1 }, '-50.0%'],
    [123.4, { type: 'percent', thousands: true, decimals: 0 }, '12,340%'],
    [0.00012, { type: 'scientific', decimals: 1 }, '1.2E-04'],
    [5, { type: 'scientific', decimals: 0 }, '5E+00'],
    [0.5, { type: 'time', pattern: 'h "o\'clock"' }, "12 o'clock"],
    [dateSerial(2024, 1, 2), { type: 'date', pattern: 'd-mmm' }, '2-Jan'],
    [dateSerial(2024, 1, 2) + 0.5, { type: 'datetime', pattern: 'yy hh' }, '24 12'],
    [42.5, { type: 'custom' }, '42.5'],
    [42.5, { type: 'custom', pattern: '0.0 "kg"' }, '42.5 kg'],
    [7, { type: 'mystery' } as unknown as NumberFormat, '7'],
  ])('%s with %j → %s', (v, f, out) => expect(formatValue(v, f)).toBe(out))
})

describe('formatPattern', () => {
  const at = (h: number, m = 0, s = 0) => dateSerial(2024, 7, 4) + (h * 3600 + m * 60 + s) / 86400
  test.each<[number | string, string, string]>([
    [5, 'General', '5'],
    ['x', ' general ', 'x'],
    // Strings without a text section show as-is.
    ['plain', '0.00', 'plain'],
    ['abc', '@" units"', 'abc units'],
    ['abc', '0;0;0;[Blue]"t:"@', 't:abc'],
    // Escapes and quoted semicolons are not section breaks.
    [5, '0\\;', '5;'],
    [5, '"a;b"0', 'a;b5'],
    // Underscore pads, asterisk fill is dropped, unterminated quote runs to the end.
    [5, '0_)', '5 '],
    [5, '*-0', '5'],
    [5, '0"abc', '5abc'],
    // Trailing commas scale by thousands; percent multiplies.
    [1234567, '0,,', '1'],
    [1234567, '#,##0,', '1,235'],
    [0.5, '0%%', '5000%%'],
    // Optional and space placeholders.
    [0.5, '#.##', '.5'],
    [0, '#', ''],
    [1.5, '0.0?', '1.5 '],
    [1.25, '0.0#', '1.25'],
    [12, '?0', '12'],
    // Exponents: negative, no sign, overflow while rounding, zero.
    [0.000123, '0.0E+0', '1.2E-4'],
    [12345, '0.0E-00', '1.2E04'],
    [9.99, '0.0E+00', '1.0E+01'],
    [0, '0.0E+00', '0.0E+00'],
    [123456, '##0.0E+0', '123.5E+3'],
    // Literal-only sections and sign handling.
    [5, '"Total"', 'Total'],
    [-5, '"neg"', 'neg'],
    [-5, '0', '-5'],
    [-0.0001, '0.00', '0.00'],
    [-5, '0;"minus "0', 'minus 5'],
    [0, '0;-0', '0'],
    [-1, '0;0;"z"', '1'],
    // Color names: unknown colors are stripped without a color.
    [5, '[Orange]0', '5'],
    // Dates and times.
    [at(0, 5, 9), 'h:m:s', '0:5:9'],
    [at(0, 5, 9), 'hh:mm:ss', '00:05:09'],
    [at(15, 7), 'h:mm a/p', '3:07 p'],
    [at(9, 7), 'h:mm A/P', '9:07 A'],
    [at(15, 7), 'h:mm A/P', '3:07 P'],
    [at(9, 7), 'h:mm a/p', '9:07 a'],
    [at(0, 0), 'h am/pm', '12 am'],
    [at(23, 0), 'hh AM/PM', '11 PM'],
    [at(10, 30), 'mm:ss', '30:00'],
    [at(10, 30), 'm "min"', '7 min'],
    [dateSerial(2024, 7, 4), 'mmmmm yy', 'J 24'],
    [dateSerial(2024, 7, 4), 'ddd dd mm', 'Thu 04 07'],
    [dateSerial(2024, 7, 4), 'd\\-m', '4-7'],
    [dateSerial(2024, 7, 4), '[Green]d', '4'],
    [dateSerial(2024, 7, 4), 'dd "at" hh', '04 at 00'],
  ])('%s with %s → %s', (v, p, out) => expect(formatPattern(v, p).text).toBe(out))
  test('section colors', () => {
    expect(formatPattern(5, '[Blue]0;[Red]0')).toEqual({ text: '5', color: '#1155cc' })
    expect(formatPattern(-5, '[Blue]0;[Red]0')).toEqual({ text: '5', color: '#d93025' })
    expect(formatPattern(0, '0;0;[Cyan]0')).toEqual({ text: '0', color: '#00a3a3' })
    expect(formatPattern('x', '[Magenta]@').color).toBe('#a61c99')
    expect(formatPattern(1, '[Yellow][White]0').color).toBe('#ffffff')
  })
})

describe('displayText and displayAt', () => {
  test('formatted literals, text formats and blanks', () => {
    const f = book({ A1: '1234', A2: 'abc', A3: '42', A4: '=A9', A5: '=A1*2', A6: '=DATE(2024,1,2)' })
    f.styles.push(
      { id: 'n', format: { type: 'number', decimals: 0 } },
      { id: 't', format: { type: 'text' } },
    )
    const t = f.tabs[0]
    t.cells[keyOf(t, 'A1')].s = 'n'
    t.cells[keyOf(t, 'A2')].s = 'n'
    t.cells[keyOf(t, 'A3')].s = 't'
    t.cells[keyOf(t, 'A5')].s = 'n'
    t.cells[keyOf(t, 'B1')] = { s: 'n' }
    const e = createEngine(f)
    const d = (a1: string) => {
      const k = keyOf(t, a1).split(':')
      return displayText(f, e, 't0', k[0], k[1])
    }
    expect(d('A1')).toBe('1,234')
    expect(d('A2')).toBe('abc')
    expect(d('A3')).toBe('42')
    // A direct reference to a blank cell shows blank (as in Google Sheets).
    expect(d('A4')).toBe('')
    expect(d('A5')).toBe('2,468')
    expect(d('A6')).toBe('1/2/2024')
    expect(d('B1')).toBe('')
    expect(displayText(f, e, 'nope', 'x', 'y')).toBe('')
    expect(displayAt(f, e, 't0', 0, 0)).toBe('1,234')
    expect(displayAt(f, e, 't0', 99, 0)).toBe('')
    expect(displayAt(f, e, 't0', 0, 99)).toBe('')
    expect(displayAt(f, e, 'nope', 0, 0)).toBe('')
  })
})

describe('populatedIn', () => {
  test('lists populated cells inside the rects and skips orphan keys', () => {
    const f = book({ A1: '1', B2: '2', E5: '3' })
    const t = f.tabs[0]
    t.cells['ghost:' + t.cols[0]] = { v: 'x' }
    expect(populatedIn(t, [{ r0: 0, c0: 0, r1: 1, c1: 1 }]).map((p) => [p.r, p.c])).toEqual([
      [0, 0],
      [1, 1],
    ])
    expect(populatedIn(t, [])).toEqual([])
  })
})
