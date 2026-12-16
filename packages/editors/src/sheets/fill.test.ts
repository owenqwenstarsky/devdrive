import { describe, expect, test } from 'vitest'
import { applyOps } from '../model/ops'
import type { SheetFile, SheetTab } from '../model/v2'
import { cellKey, parseCell } from './addresses'
import { fillOps, fillPreview, seriesValues } from './fill'

function tab(id: string, cells: Record<string, string>, rows = 30, cols = 30): SheetTab {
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
const v = (f: SheetFile, a1: string) => {
  const p = parseCell(a1)!
  const t = f.tabs[0]
  return t.cells[cellKey(t.rows[p.r], t.cols[p.c])]?.v
}

describe('seriesValues', () => {
  test.each([
    [['1'], 3, ['1', '1', '1']],
    [['1', '2'], 3, ['3', '4', '5']],
    [['2', '4', '6'], 2, ['8', '10']],
    [['1.5', '2'], 2, ['2.5', '3.0']],
    [['10%', '20%'], 2, ['30%', '40%']],
    [['2024-01-30'], 3, ['2024-01-31', '2024-02-01', '2024-02-02']],
    [['1/15/2024', '2/15/2024'], 2, ['3/15/2024', '4/15/2024']],
    [['Mon'], 3, ['Tue', 'Wed', 'Thu']],
    [['Friday', 'Saturday'], 2, ['Sunday', 'Monday']],
    [['JAN'], 2, ['FEB', 'MAR']],
    [['November'], 3, ['December', 'January', 'February']],
    [['Item 1'], 2, ['Item 2', 'Item 3']],
    [['Q1', 'Q3'], 2, ['Q5', 'Q7']],
    [['ID-007'], 2, ['ID-008', 'ID-009']],
    [['a', 'b'], 3, ['a', 'b', 'a']],
    [['x', ''], 2, ['x', '']],
  ] as [string[], number, string[]][])('%j × %i', (raws, n, out) =>
    expect(seriesValues(raws, n)).toEqual(out),
  )
})

describe('fillOps', () => {
  test('relative/absolute/mixed references adjust while filling down and right', () => {
    const f = book(tab('s', { A1: '1', A2: '2', B1: '=A1*$D$1+A$1+$A1' }))
    const down = applyOps(
      f,
      fillOps(f, 's', { r0: 0, c0: 1, r1: 0, c1: 1 }, { r0: 0, c0: 1, r1: 3, c1: 1 }),
    ).root
    expect(v(down, 'B2')).toBe('=A2*$D$1+A$1+$A2')
    expect(v(down, 'B4')).toBe('=A4*$D$1+A$1+$A4')
    const right = applyOps(
      f,
      fillOps(f, 's', { r0: 0, c0: 1, r1: 0, c1: 1 }, { r0: 0, c0: 1, r1: 0, c1: 3 }),
    ).root
    expect(v(right, 'C1')).toBe('=B1*$D$1+B$1+$A1')
    expect(v(right, 'D1')).toBe('=C1*$D$1+C$1+$A1')
  })
  test('number series down, series up, styles follow, inverse restores', () => {
    const f = book(tab('s', { A3: '1', A4: '2' }))
    f.tabs[0].cells[cellKey('sr2', 'sc0')].s = 'st1'
    const ops = fillOps(f, 's', { r0: 2, c0: 0, r1: 3, c1: 0 }, { r0: 2, c0: 0, r1: 6, c1: 0 })
    const a = applyOps(f, ops)
    expect(['A5', 'A6', 'A7'].map((k) => v(a.root, k))).toEqual(['3', '4', '5'])
    expect(a.root.tabs[0].cells[cellKey('sr4', 'sc0')].s).toBe('st1')
    expect(applyOps(a.root, a.inverse).root).toEqual(f)
    const up = applyOps(
      f,
      fillOps(f, 's', { r0: 2, c0: 0, r1: 3, c1: 0 }, { r0: 0, c0: 0, r1: 3, c1: 0 }),
    ).root
    expect([v(up, 'A1'), v(up, 'A2')]).toEqual(['-1', '0'])
  })
  test('preview lists generated values', () => {
    const f = book(tab('s', { A1: 'Mon' }))
    expect(
      fillPreview(f, 's', { r0: 0, c0: 0, r1: 0, c1: 0 }, { r0: 0, c0: 0, r1: 2, c1: 0 }).map(
        (p) => p.raw,
      ),
    ).toEqual(['Tue', 'Wed'])
  })
  test('formula fill past the sheet edge becomes #REF!', () => {
    const f = book(tab('s', { B2: '=A1' }))
    const up = applyOps(
      f,
      fillOps(f, 's', { r0: 1, c0: 1, r1: 1, c1: 1 }, { r0: 0, c0: 1, r1: 1, c1: 1 }),
    ).root
    expect(v(up, 'B1')).toBe('=#REF!')
  })
})
