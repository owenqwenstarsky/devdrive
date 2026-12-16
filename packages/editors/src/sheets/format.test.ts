import { describe, expect, test } from 'vitest'
import { applyOps } from '../model/ops'
import type { SheetFile, SheetTab } from '../model/v2'
import { cellKey, parseCell } from './addresses'
import { createEngine } from './calc/graph'
import { dateSerial } from './calc/values'
import {
  borderOps,
  defaultAlign,
  displayText,
  formatPattern,
  formatValue,
  styleById,
  styleOps,
} from './format'

function tab(id: string, cells: Record<string, string>, rows = 10, cols = 5): SheetTab {
  const t: SheetTab = {
    id,
    name: id,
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

describe('formatValue', () => {
  test.each([
    [1234.5, { type: 'number' as const }, '1,234.50'],
    [-1234.5, { type: 'number' as const, decimals: 0 }, '-1,235'],
    [1234.5, { type: 'currency' as const }, '$1,234.50'],
    [-5, { type: 'currency' as const, currency: '€' }, '-€5.00'],
    [-5, { type: 'accounting' as const }, '($5.00)'],
    [0.125, { type: 'percent' as const }, '12.50%'],
    [0.5, { type: 'percent' as const, decimals: 0 }, '50%'],
    [12345, { type: 'scientific' as const }, '1.23E+04'],
    [dateSerial(2024, 1, 31), { type: 'date' as const }, '1/31/2024'],
    [dateSerial(2024, 1, 31) + 0.75, { type: 'datetime' as const }, '1/31/2024 18:00:00'],
    [0.75, { type: 'time' as const }, '6:00:00 PM'],
    [0.1 + 0.2, undefined, '0.3'],
  ])('%s with %j → %s', (v, f, out) => expect(formatValue(v, f)).toBe(out))
  test('hints, booleans, errors, blanks', () => {
    expect(formatValue(dateSerial(2025, 3, 4), undefined, 'date')).toBe('3/4/2025')
    expect(formatValue(true)).toBe('TRUE')
    expect(formatValue(null)).toBe('')
    expect(defaultAlign(3)).toBe('right')
    expect(defaultAlign('x')).toBe('left')
    expect(defaultAlign(true)).toBe('center')
  })
})

describe('formatPattern', () => {
  test.each([
    [1234.567, '0', '1235'],
    [1234.567, '0.00', '1234.57'],
    [1234.567, '#,##0', '1,235'],
    [1234.5, '#,##0.00', '1,234.50'],
    [0.256, '0%', '26%'],
    [0.256, '0.0%', '25.6%'],
    [5, '000', '005'],
    [1.5, '#.##', '1.5'],
    [12345, '0.00E+00', '1.23E+04'],
    [-3, '0;(0)', '(3)'],
    [0, '0;-0;"zero"', 'zero'],
    [42, '"Total: "0', 'Total: 42'],
    [dateSerial(2024, 7, 4), 'yyyy-mm-dd', '2024-07-04'],
    [dateSerial(2024, 7, 4), 'dddd, mmmm d, yyyy', 'Thursday, July 4, 2024'],
    [dateSerial(2024, 7, 4), 'mmm d', 'Jul 4'],
    [dateSerial(2024, 7, 4) + 13.5 / 24, 'hh:mm:ss', '13:30:00'],
    [dateSerial(2024, 7, 4) + 13.5 / 24, 'h:mm AM/PM', '1:30 PM'],
  ])('%s with %s → %s', (v, p, out) => expect(formatPattern(v, p).text).toBe(out))
  test('text sections and colors', () => {
    expect(formatPattern('abc', '0;-0;0;"<"@">"').text).toBe('<abc>')
    expect(formatPattern(-2, '0;[Red]-0')).toEqual({ text: '-2', color: '#d93025' })
  })
})

describe('styles', () => {
  test('styleOps deduplicates shared styles and never touches raw values', () => {
    const f = book(tab('s', { A1: '1', A2: '2', B1: 'x' }))
    const ops = styleOps(f, 's', [{ r0: 0, c0: 0, r1: 1, c1: 1 }], { bold: true })
    const next = applyOps(f, ops).root
    expect(next.styles).toHaveLength(1)
    const t = next.tabs[0]
    const ids = new Set(Object.values(t.cells).map((c) => c.s))
    expect(ids.size).toBe(1)
    expect(Object.keys(t.cells)).toHaveLength(4)
    expect(t.cells[cellKey('sr0', 'sc0')].v).toBe('1')
    // Same properties again reuse the existing style.
    const again = applyOps(
      next,
      styleOps(next, 's', [{ r0: 5, c0: 0, r1: 5, c1: 0 }], { bold: true }),
    ).root
    expect(again.styles).toHaveLength(1)
    // Removing the property removes the style reference.
    const cleared = applyOps(
      again,
      styleOps(again, 's', [{ r0: 0, c0: 0, r1: 0, c1: 0 }], { bold: undefined }),
    ).root
    expect(cleared.tabs[0].cells[cellKey('sr0', 'sc0')]).toEqual({ v: '1' })
    // Inverse round trip.
    const a = applyOps(f, ops)
    expect(applyOps(a.root, a.inverse).root).toEqual(f)
  })
  test('borders outer', () => {
    const f = book(tab('s', {}))
    const next = applyOps(f, borderOps(f, 's', { r0: 0, c0: 0, r1: 1, c1: 1 }, 'outer')).root
    const s = (k: string) => styleById(next, next.tabs[0].cells[k]?.s)?.borders
    expect(Object.keys(s(cellKey('sr0', 'sc0'))!).sort()).toEqual(['left', 'top'])
    expect(Object.keys(s(cellKey('sr1', 'sc1'))!).sort()).toEqual(['bottom', 'right'])
  })
  test('displayText keeps raw literals and formats computed values', () => {
    const f = book(tab('s', { A1: '00123', A2: "'=1+1", A3: '=A4*2', A4: '0.5', A5: '1200' }))
    const pct = { id: 'p', format: { type: 'percent' as const, decimals: 0 } }
    const cur = { id: 'c', format: { type: 'currency' as const } }
    f.styles.push(pct, cur)
    f.tabs[0].cells[cellKey('sr2', 'sc0')].s = 'p'
    f.tabs[0].cells[cellKey('sr4', 'sc0')].s = 'c'
    const e = createEngine(f)
    const d = (r: number) => displayText(f, e, 's', `sr${r}`, 'sc0')
    expect(d(0)).toBe('00123')
    expect(d(1)).toBe('=1+1')
    expect(d(2)).toBe('100%')
    expect(d(4)).toBe('$1,200.00')
  })
})
