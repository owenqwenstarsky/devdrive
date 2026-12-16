import { describe, expect, test } from 'vitest'
import { applyOps } from '../model/ops'
import type { SheetFile, SheetTab } from '../model/v2'
import { cellKey, parseCell } from './addresses'
import { createEngine } from './calc/graph'
import { detectDelimiter, detectEncoding, exportCsv, importCsvOps, previewCsv } from './csv'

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

describe('preview', () => {
  test('encodings', () => {
    expect(detectEncoding(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]))).toBe('utf-8')
    expect(detectEncoding(new Uint8Array([0xff, 0xfe, 0x41, 0]))).toBe('utf-16le')
    expect(detectEncoding(new TextEncoder().encode('Café,1'))).toBe('utf-8')
    expect(detectEncoding(new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x2c, 0x31]))).toBe('windows-1252')
    const p = previewCsv(new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x2c, 0x80]))
    expect(p.rows).toEqual([['Café', '€']])
    const le = new Uint8Array([0xff, 0xfe, ...Array.from('a,b').flatMap((ch) => [ch.charCodeAt(0), 0])])
    expect(previewCsv(le).rows).toEqual([['a', 'b']])
  })
  test('delimiters', () => {
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';')
    expect(detectDelimiter('a\tb\n1\t2')).toBe('\t')
    expect(detectDelimiter('"x,y";z\n"1,2";3')).toBe(';')
    expect(detectDelimiter('a,b\n1,2')).toBe(',')
  })
  test('blank rows preserved, types inferred, header detected, formulas counted', () => {
    const p = previewCsv(
      'ID,Category,Amount,Date\n00123,Rent,1200,2024-01-31\n\n00456,=1+1,50.5,2024-02-01\n',
    )
    expect(p.rows).toHaveLength(4)
    expect(p.rows[2]).toEqual([''])
    expect(p.blankRows).toBe(1)
    expect(p.header).toBe(true)
    expect(p.types).toEqual(['id', 'text', 'number', 'date'])
    expect(p.formulaCells).toBe(1)
  })
})

describe('import and export', () => {
  const rows = [['ID', 'Name'], ['007', '=cmd()'], [], ['010', 'Bob']]
  test('new tab keeps leading zeros and blank rows; formulas literal', () => {
    const f = book(tab('s', {}))
    const r = importCsvOps(f, rows, { destination: 'new', keepLeadingZeros: true, name: 'people.csv' })
    const next = applyOps(f, r.ops).root
    const t = next.tabs[1]
    expect(t.name).toBe('people')
    expect(v(next, t.id, 'A2')).toBe('007')
    expect(v(next, t.id, 'B2')).toBe("'=cmd()")
    expect(v(next, t.id, 'A3')).toBeUndefined()
    expect(v(next, t.id, 'A4')).toBe('010')
    expect(r.warnings.join()).toMatch(/imported as text/)
    const e = createEngine(next)
    expect(e.valueAt(t.id, 1, 0)).toBe('007')
  })
  test('strip leading zeros when asked; replace and insert destinations round-trip', () => {
    const f = book(tab('s', { A1: 'old', C3: 'keep?' }, 3, 2))
    f.tabs[0].cells[cellKey('sr0', 'sc0')].s = 'st'
    const rep = importCsvOps(f, rows, { destination: 'replace', tabId: 's', keepLeadingZeros: false })
    const a = applyOps(f, rep.ops)
    expect(a.skipped).toEqual([])
    expect(v(a.root, 's', 'A2')).toBe('7')
    expect(a.root.tabs[0].cells[cellKey('sr0', 'sc0')]).toEqual({ v: 'ID', s: 'st' })
    expect(a.root.tabs[0].rows).toHaveLength(4)
    expect(applyOps(a.root, a.inverse).root).toEqual(f)
    const ins = importCsvOps(f, [['x', 'y', 'z']], {
      destination: 'insert',
      tabId: 's',
      at: { r: 2, c: 1 },
      keepLeadingZeros: true,
    })
    const b = applyOps(f, ins.ops)
    expect(v(b.root, 's', 'D3')).toBe('z')
    expect(b.root.tabs[0].cols).toHaveLength(4)
    expect(applyOps(b.root, b.inverse).root).toEqual(f)
  })
  test('export shows displayed values and escapes formula-like text', () => {
    const f = book(
      tab('s', { A1: 'Name', B1: 'Total', A2: "'=SUM(1)", B2: '=2*3', A3: '-5', B3: '@x', C1: 'a,b' }),
    )
    const csv = exportCsv(f, createEngine(f), 's')
    expect(csv.split('\r\n')).toEqual(['Name,Total,"a,b"', `"'=SUM(1)",6,`, `-5,"'@x",`])
  })
})
