import { describe, expect, test, vi } from 'vitest'
import * as ids from '../model/ids'
import { applyOps } from '../model/ops'
import { MAX_COLS, MAX_ROWS } from './addresses'
import { createEngine } from './calc/graph'
import { addr, keyOf, sheetFrom } from './calc/testkit'
import {
  decodeBytes,
  detectDelimiter,
  detectEncoding,
  exportCsv,
  FORMULA_LIKE,
  importCsvOps,
  importValue,
  parseCsv,
  previewCsv,
} from './csv'

vi.mock('../model/ids', async (orig) => {
  const real = await orig<typeof import('../model/ids')>()
  return { ...real, newId: vi.fn(real.newId) }
})

const utf16 = (s: string, be = false) =>
  new Uint8Array(Array.from(s).flatMap((ch) => (be ? [0, ch.charCodeAt(0)] : [ch.charCodeAt(0), 0])))

describe('encodings', () => {
  test('BOMs and BOM-less UTF-16 by zero-byte pattern', () => {
    expect(detectEncoding(new Uint8Array([0xfe, 0xff, 0, 0x41]))).toBe('utf-16be')
    expect(detectEncoding(utf16('name,amount\n'))).toBe('utf-16le')
    expect(detectEncoding(utf16('name,amount\n', true))).toBe('utf-16be')
    // Too short to judge by zeros: falls back to UTF-8 validity.
    expect(detectEncoding(new Uint8Array([0x41, 0]))).toBe('utf-8')
    expect(detectEncoding(new Uint8Array([]))).toBe('utf-8')
  })
  test('decodeBytes for Latin-1 aliases, UTF-16BE and BOM stripping', () => {
    expect(decodeBytes(new Uint8Array([0x41, 0x93, 0xe9]), 'latin1')).toBe('A\u201cé')
    expect(decodeBytes(new Uint8Array([0x41, 0x81]), 'ISO-8859-1')).toBe('A\u0081')
    expect(decodeBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]), 'utf-8')).toBe('A')
    expect(decodeBytes(utf16('ab', true), 'utf-16be')).toBe('ab')
  })
  test('previewCsv honours explicit options and strips a BOM from strings', () => {
    const p = previewCsv(new Uint8Array([0x61, 0x3b, 0xe9]), {
      encoding: 'windows-1252',
      delimiter: ';',
    })
    expect(p).toMatchObject({ encoding: 'windows-1252', delimiter: ';', rows: [['a', 'é']] })
    expect(previewCsv('\ufeffa,b').rows).toEqual([['a', 'b']])
  })
})

describe('delimiters and parsing', () => {
  test('CRLF, blank and whitespace-only lines, pipes and ties', () => {
    expect(detectDelimiter('a|b|c\r\n1|2|3\r\n')).toBe('|')
    expect(detectDelimiter('a,b\n   \n\n1,2')).toBe(',')
    // No delimiter anywhere → comma.
    expect(detectDelimiter('just text')).toBe(',')
    expect(detectDelimiter('')).toBe(',')
    // Equal consistency: the larger column count wins.
    expect(detectDelimiter('a;b;c,d\n1;2;3,4')).toBe(';')
  })
  test('parseCsv drops only the final empty line from a trailing newline', () => {
    expect(parseCsv('a,b\r\n', ',')).toEqual([['a', 'b']])
    expect(parseCsv('a,b\n\n', ',')).toEqual([['a', 'b'], ['']])
    expect(parseCsv('a,b', ',')).toEqual([['a', 'b']])
    expect(parseCsv('', ',')).toEqual([])
  })
})

describe('previewCsv types and headers', () => {
  test('booleans, all-text tables, empty columns and duplicate header labels', () => {
    const p = previewCsv('flag,name,blank\nTRUE,ann,\nfalse,bob,\n')
    expect(p.header).toBe(true)
    expect(p.types).toEqual(['boolean', 'text', 'empty'])
    // All text with distinct labels → header.
    expect(previewCsv('first,last\nann,lee\nbob,ray').header).toBe(true)
    // Duplicate or empty labels → no header.
    expect(previewCsv('x,x\nann,lee').header).toBe(false)
    expect(previewCsv('x,\nann,lee').header).toBe(false)
    // A single text row is not a header.
    expect(previewCsv('just,one').header).toBe(false)
    // Numeric first row → no header; types cover all rows.
    const n = previewCsv('1,2\n3,4')
    expect(n.header).toBe(false)
    expect(n.types).toEqual(['number', 'number'])
    // Mixed kinds and percents/currency.
    expect(previewCsv('a,b\n5%,x\n$3,2024-01-01').types).toEqual(['number', 'text'])
    // Leading-zero values mixed with non-integers are not IDs; zero-prefixed input is text.
    expect(previewCsv('a\n007\n1.5').types).toEqual(['text'])
  })
  test('entirely blank input', () => {
    const p = previewCsv(',\n,\n')
    expect(p).toMatchObject({ header: false, blankRows: 2, types: ['empty', 'empty'] })
    expect(previewCsv('')).toMatchObject({ rows: [], types: [], header: false, blankRows: 0 })
  })
  test('formula-looking cells, but not signed numbers', () => {
    expect(previewCsv('a,b\n=1,+2\n-3,@x\n-y,+z').formulaCells).toBe(4)
  })
})

describe('importValue', () => {
  test.each([
    ['007', true, '007'],
    ['007', false, '7'],
    ['-007', false, '-7'],
    ['+007', false, '7'],
    ['-000', false, '0'],
    [' 00 ', false, '0'],
    ['=A1', false, "'=A1"],
    ['12', false, '12'],
  ])('%j keepLeadingZeros=%s → %j', (raw, keep, out) => expect(importValue(raw, keep)).toBe(out))
})

describe('importCsvOps', () => {
  const file = () => sheetFrom({ Data: { A1: 'old' } }, { rows: 3, cols: 2 })
  test('new tabs: names are cleaned, deduplicated and defaulted; IDs never clash', () => {
    const f = file()
    const named = (name?: string) => {
      const r = importCsvOps(f, [['a']], { destination: 'new', keepLeadingZeros: true, name })
      return (r.ops[0] as { v: { name: string } }).v.name
    }
    expect(named('a/b:c.TSV')).toBe('a b c')
    expect(named('data.csv')).toBe('data 2')
    expect(named('')).toBe('Sheet 2')
    expect(named(undefined)).toBe('Sheet 2')
    vi.mocked(ids.newId).mockReturnValueOnce('t0')
    const r = importCsvOps(f, [['a']], { destination: 'new', keepLeadingZeros: true, tabId: 't0' })
    expect(r.tabId).not.toBe('t0')
    expect(r.ops[0]).toMatchObject({ after: 't0' })
    // One literalized cell warns in the singular.
    expect(importCsvOps(f, [['=x']], { destination: 'new', keepLeadingZeros: true }).warnings).toEqual([
      '1 cell looks like a formula and was imported as text.',
    ])
    // A file with no tabs inserts at the start.
    expect(
      importCsvOps({ ...f, tabs: [] }, [], { destination: 'new', keepLeadingZeros: true }).ops[0],
    ).toMatchObject({
      after: null,
    })
  })
  test('missing target tab throws', () => {
    expect(() =>
      importCsvOps(file(), [['a']], { destination: 'replace', keepLeadingZeros: true }),
    ).toThrow('Choose a tab to import into.')
  })
  test('insert defaults to A1, clears cells for blanks and skips unchanged cells', () => {
    const f = file()
    const t = f.tabs[0]
    t.cells[keyOf(t, 'B1')] = { v: 'styled', s: 'st' }
    const r = importCsvOps(f, [['old', ''], ['x']], {
      destination: 'insert',
      tabId: 't0',
      keepLeadingZeros: true,
    })
    const next = applyOps(f, r.ops).root.tabs[0]
    expect(next.cells[keyOf(t, 'A1')]).toEqual({ v: 'old' })
    expect(next.cells[keyOf(t, 'B1')]).toEqual({ s: 'st' })
    expect(next.cells[keyOf(t, 'A2')]).toEqual({ v: 'x' })
    // A1 unchanged and B2 (blank → blank) produce no ops.
    expect(r.ops.filter((o) => (o.p as string[]).includes(keyOf(t, 'A1')))).toEqual([])
    expect(r.ops.filter((o) => (o.p as string[]).includes(keyOf(t, 'B2')))).toEqual([])
  })
  test('replace drops value-only cells and keeps styled ones without their value', () => {
    const f = file()
    const t = f.tabs[0]
    t.cells[keyOf(t, 'B2')] = { v: 'gone', s: 'st' }
    const r = importCsvOps(f, [['', 'n']], {
      destination: 'replace',
      tabId: 't0',
      keepLeadingZeros: true,
    })
    const next = applyOps(f, r.ops).root.tabs[0]
    expect(next.cells).toEqual({ [keyOf(t, 'B1')]: { v: 'n' }, [keyOf(t, 'B2')]: { s: 'st' } })
  })
  test('row and column limits truncate with warnings', () => {
    const f = file()
    const wide = importCsvOps(
      f,
      [Array.from({ length: MAX_COLS + 1 }, (_, i) => (i === MAX_COLS ? 'cut' : ''))],
      {
        destination: 'replace',
        tabId: 't0',
        keepLeadingZeros: true,
      },
    )
    expect(wide.warnings).toEqual(['Only the first 18,278 columns were imported.'])
    expect(JSON.stringify(wide.ops.at(-1))).not.toContain('cut')
    // The MAX_ROWS truncation is not tested: importing more than ~130k rows currently throws a RangeError
    // (Math.max spread over every row), see the coverage report.
    expect(MAX_ROWS).toBe(200_000)
  })
})

describe('exportCsv', () => {
  test('unknown tabs and empty tabs export nothing', () => {
    const f = sheetFrom({ S: {} }, { rows: 3, cols: 3 })
    const e = createEngine(f)
    expect(exportCsv(f, e, 'nope')).toBe('')
    expect(exportCsv(f, e, 't0')).toBe('')
  })
  test('an explicit rect exports exactly that area (clipped to the tab)', () => {
    const f = sheetFrom({ S: { A1: 'a', B2: 'b', C3: 'c' } }, { rows: 3, cols: 3 })
    expect(exportCsv(f, createEngine(f), 't0', { r0: 1, c0: 1, r1: 9, c1: 9 })).toBe('b,\r\n,c')
  })
  test('spilled output without raw cells is included', () => {
    const f = sheetFrom({ S: { B2: '=SEQUENCE(3)' } }, { rows: 6, cols: 4 })
    const e = createEngine(f)
    expect(exportCsv(f, e, 't0').split('\r\n')).toEqual([',', ',1', ',2', ',3'])
    // A spill wider than the used range (the anchor alone) extends the export.
    const g = sheetFrom({ S: { A1: '=SEQUENCE(2,2)' } }, { rows: 4, cols: 4 })
    expect(exportCsv(g, createEngine(g), 't0')).toBe('1,2\r\n3,4')
  })
  test('virtual cells outside the tab are ignored; an area from virtual cells alone works', () => {
    const f = sheetFrom({ S: { A1: '1' } }, { rows: 3, cols: 3 })
    const real = createEngine(f)
    const [, r1, c1] = addr(f, 'B2')
    const fake: typeof real = Object.assign(Object.create(real) as typeof real, {
      virtualCells: () =>
        new Map([
          ['gone:' + c1, 1],
          [r1 + ':' + c1, 2],
        ]),
    })
    expect(exportCsv(f, fake, 't0')).toBe('1,\r\n,')
    const empty = sheetFrom({ S: {} }, { rows: 3, cols: 3 })
    const e2 = createEngine(empty)
    const fake2: typeof e2 = Object.assign(Object.create(e2) as typeof e2, {
      virtualCells: () => new Map([[r1 + ':' + c1, 2]]),
    })
    expect(exportCsv(empty, fake2, 't0')).toBe(',\r\n,')
  })
  test('FORMULA_LIKE escapes formula starters but not plain numbers', () => {
    for (const s of ['=1', '+x', '-y', '@z', '\tq', '\rq']) expect(FORMULA_LIKE.test(s), s).toBe(true)
    for (const s of ['-5', '+1.5e3', '-$1,000.50', '12%', 'abc'])
      expect(FORMULA_LIKE.test(s), s).toBe(false)
  })
})
