import { describe, expect, test } from 'vitest'
import {
  CalcError,
  compareValues,
  dateSerial,
  displayScalar,
  err,
  ERROR_HELP,
  errorFromText,
  explainError,
  formatGeneral,
  isFormula,
  parseDateText,
  parseLiteral,
  roundSig,
  serialFromDate,
  serialParts,
  sortCompare,
  toBoolean,
  toNumber,
  toText,
  truncate,
  valuesEqual,
} from './values'

describe('errors', () => {
  test('CalcError prints its code and explains itself', () => {
    const e = err('#DIV/0!')
    expect(String(e)).toBe('#DIV/0!')
    expect(explainError(e)).toBe(ERROR_HELP['#DIV/0!'])
    expect(explainError(err('#REF!', 'gone'))).toBe('gone')
  })
  test('errorFromText recognises codes case-insensitively', () => {
    expect(errorFromText(' #n/a ')?.code).toBe('#N/A')
    expect(errorFromText('#nope')).toBeNull()
  })
})

describe('formatGeneral', () => {
  test.each([
    [NaN, '#NUM!'],
    [Infinity, '#NUM!'],
    [-Infinity, '#NUM!'],
    [0, '0'],
    [1.5, '1.5'],
    [0.1 + 0.2, '0.3'],
    [1e15, '1E+15'],
    [-1.234567e20, '-1.23457E+20'],
    [1e-10, '1E-10'],
    [2.5e-12, '2.5E-12'],
    [1e-7, '0.0000001'],
    [1.23e-8, '0.0000000123'],
  ])('%s → %s', (n, s) => expect(formatGeneral(n)).toBe(s))
  test('roundSig leaves zero and non-finite values alone', () => {
    expect(roundSig(0)).toBe(0)
    expect(roundSig(Infinity)).toBe(Infinity)
    expect(roundSig(1.23456, 3)).toBe(1.23)
  })
})

describe('valuesEqual', () => {
  test('blank equals empty text, FALSE and 0', () => {
    expect(valuesEqual(null, '')).toBe(true)
    expect(valuesEqual('', null)).toBe(true)
    expect(valuesEqual(null, false)).toBe(true)
    expect(valuesEqual(false, null)).toBe(true)
    expect(valuesEqual(null, 0)).toBe(true)
    expect(valuesEqual(0, null)).toBe(true)
    expect(valuesEqual(null, null)).toBe(true)
  })
  test('numbers at 15 digits, text case-insensitively, errors by code, mixed types never', () => {
    expect(valuesEqual(0.1 + 0.2, 0.3)).toBe(true)
    expect(valuesEqual('ABC', 'abc')).toBe(true)
    expect(valuesEqual(err('#N/A'), err('#N/A', 'x'))).toBe(true)
    expect(valuesEqual(err('#N/A'), err('#REF!'))).toBe(false)
    expect(valuesEqual(1, '1')).toBe(false)
    expect(valuesEqual(true, true)).toBe(true)
    expect(valuesEqual(true, 1)).toBe(false)
  })
})

describe('compareValues and sortCompare', () => {
  test('type order numbers < text < booleans < errors', () => {
    expect(compareValues(5, 'a')).toBeLessThan(0)
    expect(compareValues('a', true)).toBeLessThan(0)
    expect(compareValues(true, err('#N/A'))).toBeLessThan(0)
    expect(compareValues(err('#N/A'), 1)).toBeGreaterThan(0)
  })
  test('within a type', () => {
    expect(compareValues(1, 2)).toBe(-1)
    expect(compareValues(2, 1)).toBe(1)
    expect(compareValues(0.1 + 0.2, 0.3)).toBe(0)
    expect(compareValues('a', 'B')).toBe(-1)
    expect(compareValues('b', 'A')).toBe(1)
    expect(compareValues('A', 'a')).toBe(0)
    expect(compareValues(true, false)).toBe(1)
    expect(compareValues(err('#DIV/0!'), err('#REF!'))).toBeLessThan(0)
  })
  test('blank compares as the other operand’s zero value', () => {
    expect(compareValues(null, 'a')).toBeLessThan(0)
    expect(compareValues('a', null)).toBeGreaterThan(0)
    expect(compareValues(null, true)).toBeLessThan(0)
    expect(compareValues(false, null)).toBe(0)
    expect(compareValues(null, -1)).toBe(1)
    expect(compareValues(1, null)).toBe(1)
  })
  test('sortCompare puts blanks and empty text last, either direction', () => {
    expect(sortCompare(null, '')).toBe(0)
    expect(sortCompare(null, 1)).toBe(1)
    expect(sortCompare(1, '')).toBe(-1)
    expect(sortCompare(1, 2)).toBe(-1)
    expect(sortCompare(1, 2, true)).toBe(1)
    expect(sortCompare(null, 1, true)).toBe(1)
  })
})

describe('dates', () => {
  test('serials round-trip through serialParts', () => {
    const s = dateSerial(2025, 1, 1)
    expect(s).toBe(45658)
    expect(serialParts(s + 0.5)).toMatchObject({ y: 2025, m: 1, d: 1, hh: 12, mm: 0, ss: 0, weekday: 3 })
    expect(serialFromDate(new Date(2025, 0, 1, 6, 0, 0))).toBe(45658.25)
    expect(serialFromDate(new Date(2025, 0, 1, 6, 0, 0), false)).toBe(45658)
  })
  test.each([
    ['2024-01-31', 'date', dateSerial(2024, 1, 31)],
    ['1/31/2024', 'date', dateSerial(2024, 1, 31)],
    ['1/31/24', 'date', dateSerial(2024, 1, 31)],
    ['1/31/95', 'date', dateSerial(1995, 1, 31)],
    ['Jan 31 2024', 'date', dateSerial(2024, 1, 31)],
    ['Jan. 31, 2024', 'date', dateSerial(2024, 1, 31)],
    ['January 31, 2024', 'date', dateSerial(2024, 1, 31)],
    ['31 Jan 2024', 'date', dateSerial(2024, 1, 31)],
    ['31 Sept. 2024', null, 0],
    ['13:45', 'time', (13 * 60 + 45) / 1440],
    ['1:45 PM', 'time', (13 * 60 + 45) / 1440],
    ['12:00 am', 'time', 0],
    ['12:30:30.5 p.m.', 'time', (12 * 3600 + 30 * 60 + 30.5) / 86400],
    ['2024-01-31 13:45', 'datetime', dateSerial(2024, 1, 31) + (13 * 60 + 45) / 1440],
    ['2024-01-31T06:00:00', 'datetime', dateSerial(2024, 1, 31) + 0.25],
  ] as const)('%s', (text, kind, serial) => {
    const r = parseDateText(text)
    if (kind === null) expect(r).toBeNull()
    else {
      expect(r?.kind).toBe(kind)
      expect(r!.serial).toBeCloseTo(serial, 9)
    }
  })
  test.each([
    '',
    '   ',
    'x'.repeat(41),
    '2024-02-30',
    '2024-13-01',
    '2024-00-10',
    '2024-01-32',
    '1899-12-31',
    '10000-01-01',
    'Foo 1 2024',
    'Ja 1 2024',
    '13:00 PM',
    '0:30 am',
    '24:00',
    '12:60',
    '12:00:60',
    '2024-01-31 25:00',
    'hello',
  ])('rejects %j', (text) => expect(parseDateText(text)).toBeNull())
})

describe('parseLiteral', () => {
  test.each([
    [undefined, null, 'blank'],
    ['', null, 'blank'],
    ["'123", '123', 'text'],
    ['   ', '   ', 'text'],
    ['00123', '00123', 'text'],
    ['-007', '-007', 'text'],
    ['true', true, 'boolean'],
    ['FALSE', false, 'boolean'],
    ['#div/0!', '#DIV/0!', 'error'],
    ['1,234.5', 1234.5, 'number'],
    ['-1e3', -1000, 'number'],
    ['.5', 0.5, 'number'],
    ['12%', 0.12, 'percent'],
    ['12 %', 0.12, 'percent'],
    ['abc%', 'abc%', 'text'],
    ['$1,200.50', 1200.5, 'currency'],
    ['-$5', -5, 'currency'],
    ['$ 7', 7, 'currency'],
    ['$--5', '$--5', 'text'],
    ['$x', '$x', 'text'],
    ['1e999', '1e999', 'text'],
    ['e5', 'e5', 'text'],
    ['.', '.', 'text'],
    ['2024-01-31', dateSerial(2024, 1, 31), 'date'],
    ['hello', 'hello', 'text'],
  ] as const)('%j', (raw, value, kind) => {
    const r = parseLiteral(raw)
    expect(r.kind).toBe(kind)
    if (kind === 'error') expect((r.value as CalcError).code).toBe(value)
    else expect(r.value).toBe(value)
  })
  test('asText keeps the raw text', () => {
    expect(parseLiteral('12', true)).toEqual({ value: '12', kind: 'text' })
  })
  test('isFormula needs "=" plus something', () => {
    expect(isFormula('=1')).toBe(true)
    expect(isFormula('=')).toBe(false)
    expect(isFormula(undefined)).toBe(false)
    expect(isFormula('1=1')).toBe(false)
  })
})

describe('coercion', () => {
  test('toNumber', () => {
    expect(toNumber(3)).toBe(3)
    expect(toNumber(null)).toBe(0)
    expect(toNumber(true)).toBe(1)
    expect(toNumber(false)).toBe(0)
    const e = err('#REF!')
    expect(toNumber(e)).toBe(e)
    expect(toNumber('12%')).toBe(0.12)
    expect(toNumber('2024-01-31')).toBe(dateSerial(2024, 1, 31))
    const blank = toNumber('  ') as CalcError
    expect(blank.code).toBe('#VALUE!')
    expect(blank.detail).toMatch(/empty text/)
    const text = toNumber('abc') as CalcError
    expect(text.code).toBe('#VALUE!')
    expect(text.detail).toContain('“abc”')
    expect(toNumber('TRUE')).toMatchObject({ code: '#VALUE!' })
  })
  test('toText', () => {
    expect(toText('a')).toBe('a')
    expect(toText(null)).toBe('')
    expect(toText(1.5)).toBe('1.5')
    expect(toText(true)).toBe('TRUE')
    expect(toText(false)).toBe('FALSE')
    const e = err('#N/A')
    expect(toText(e)).toBe(e)
  })
  test('toBoolean', () => {
    expect(toBoolean(true)).toBe(true)
    expect(toBoolean(null)).toBe(false)
    expect(toBoolean(0)).toBe(false)
    expect(toBoolean(-2)).toBe(true)
    const e = err('#NUM!')
    expect(toBoolean(e)).toBe(e)
    expect(toBoolean(' true ')).toBe(true)
    expect(toBoolean('False')).toBe(false)
    expect(toBoolean('yes')).toMatchObject({ code: '#VALUE!' })
  })
  test('truncate and displayScalar', () => {
    expect(truncate('abcdef', 4)).toBe('abc…')
    expect(truncate('abc', 4)).toBe('abc')
    expect(displayScalar(null)).toBe('')
    expect(displayScalar(2)).toBe('2')
    expect(displayScalar(true)).toBe('TRUE')
    expect(displayScalar(false)).toBe('FALSE')
    expect(displayScalar(err('#NAME?'))).toBe('#NAME?')
    expect(displayScalar('x')).toBe('x')
  })
})
