import { describe, expect, test } from 'vitest'
import { applyOps } from '../model/ops'
import type { SheetFile, SheetTab } from '../model/v2'
import { FRAGMENT_MIME, type Fragment } from '../interop/fragments'
import { cellKey, parseCell } from './addresses'
import { createEngine } from './calc/graph'
import {
  blockFromHTML,
  blockFromText,
  clipboardPayload,
  copyBlock,
  pasteOps,
  readClipboard,
} from './clipboard'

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

describe('external paste', () => {
  test('TSV with untrusted formulas pastes them as literal text; numbers stay numbers', () => {
    const f = book(tab('s', {}))
    const read = readClipboard((m) =>
      m === 'text/plain' ? 'Name\tValue\n=HYPERLINK("x")\t-5\n+1\t@SUM(A1)\n' : '',
    )!
    expect(read.trusted).toBe(false)
    expect(read.source).toBe('text')
    const p = pasteOps(f, 's', { r: 0, c: 0 }, read.block, { mode: 'all', trusted: false })
    const next = applyOps(f, p.ops).root
    expect(v(next, 's', 'A2')).toBe('\'=HYPERLINK("x")')
    expect(v(next, 's', 'B2')).toBe('-5')
    expect(v(next, 's', 'A3')).toBe('+1')
    expect(v(next, 's', 'B3')).toBe('@SUM(A1)')
    expect(p.warnings.join(' ')).toMatch(/1 pasted value looks like a formula/)
    const e = createEngine(next)
    expect(e.valueAt('s', 1, 0)).toBe('=HYPERLINK("x")')
    expect(e.valueAt('s', 1, 1)).toBe(-5)
  })
  test('HTML table (preferred over text) with entities, spans and untrusted formula', () => {
    const html =
      '<html><body><script>alert(1)</script><table><tr><th>Item</th><th colspan="2">Cost &amp; tax</th></tr>' +
      '<tr><td><b>Rent</b></td><td>1,200</td><td>=1+1</td></tr></table></body></html>'
    const read = readClipboard((m) => (m === 'text/html' ? html : m === 'text/plain' ? 'ignored' : ''))!
    expect(read.source).toBe('html')
    expect(read.block.rows.map((r) => r.map((c) => c.display))).toEqual([
      ['Item', 'Cost & tax', ''],
      ['Rent', '1,200', '=1+1'],
    ])
    expect(read.block.rows[1][0].style?.bold).toBe(true)
    const f = book(tab('s', {}))
    const next = applyOps(
      f,
      pasteOps(f, 's', { r: 0, c: 0 }, read.block, { mode: 'all', trusted: false }).ops,
    ).root
    expect(v(next, 's', 'C2')).toBe("'=1+1")
    expect(next.styles.some((s) => s.bold)).toBe(true)
  })
  test('blockFromText single cell and quoted TSV', () => {
    expect(blockFromText('hello').rows).toEqual([[{ v: 'hello', display: 'hello' }]])
    expect(blockFromText('"a\tb"\tc').rows[0].map((c) => c.v)).toEqual(['a\tb', 'c'])
    expect(blockFromHTML('<p>no table</p>')).toBeNull()
  })
})

describe('native copy/paste', () => {
  const src = () => book(tab('s', { A1: '1', A2: '2', B1: '=A1*10', B2: '=$A$1+A2' }))
  test('copy writes fragment, HTML and TSV; paste adjusts relative references', () => {
    const f = src()
    const e = createEngine(f)
    const block = copyBlock(f, e, 's', { r0: 0, c0: 0, r1: 1, c1: 1 })
    expect(block.rows[0][1]).toEqual({ v: '=A1*10', display: '10' })
    const payload = clipboardPayload({ v: 1, cells: block }, block)
    expect(payload['text/plain']).toBe('1\t10\n2\t3')
    expect(payload['text/html']).toContain('<td>10</td>')
    const read = readClipboard((m) => payload[m] ?? '')!
    expect(read.source).toBe('fragment')
    expect(read.trusted).toBe(true)
    const p = pasteOps(f, 's', { r: 4, c: 2 }, read.block, { mode: 'all', trusted: true })
    const next = applyOps(f, p.ops).root
    expect(v(next, 's', 'D5')).toBe('=C5*10')
    expect(v(next, 's', 'D6')).toBe('=$A$1+C6')
    expect(p.rect).toEqual({ r0: 4, c0: 2, r1: 5, c1: 3 })
  })
  test('paste special: values, formulas, formats, transpose and tiling', () => {
    const f = src()
    f.styles.push({ id: 'b', bold: true })
    f.tabs[0].cells[cellKey('sr0', 'sc1')].s = 'b'
    const e = createEngine(f)
    const block = copyBlock(f, e, 's', { r0: 0, c0: 0, r1: 1, c1: 1 })
    const values = applyOps(
      f,
      pasteOps(f, 's', { r: 5, c: 0 }, block, { mode: 'values', trusted: true }).ops,
    ).root
    expect(v(values, 's', 'B6')).toBe('10')
    expect(values.tabs[0].cells[cellKey('sr5', 'sc1')].s).toBeUndefined()
    const formats = applyOps(
      f,
      pasteOps(f, 's', { r: 5, c: 0 }, block, { mode: 'formats', trusted: true }).ops,
    ).root
    expect(v(formats, 's', 'B6')).toBeUndefined()
    expect(formats.tabs[0].cells[cellKey('sr5', 'sc1')].s).toBe('b')
    const formulas = applyOps(
      f,
      pasteOps(f, 's', { r: 5, c: 0 }, block, { mode: 'formulas', trusted: true }).ops,
    ).root
    expect(v(formulas, 's', 'B6')).toBe('=A6*10')
    expect(formulas.tabs[0].cells[cellKey('sr5', 'sc1')].s).toBeUndefined()
    const t = applyOps(
      f,
      pasteOps(f, 's', { r: 5, c: 0 }, block, { mode: 'values', transpose: true, trusted: true }).ops,
    ).root
    expect([v(t, 's', 'A6'), v(t, 's', 'B6'), v(t, 's', 'A7'), v(t, 's', 'B7')]).toEqual([
      '1',
      '2',
      '10',
      '3',
    ])
    const one = copyBlock(f, e, 's', { r0: 0, c0: 0, r1: 0, c1: 0 })
    const tiled = pasteOps(f, 's', { r: 9, c: 0 }, one, {
      mode: 'all',
      trusted: true,
      fillRect: { r0: 9, c0: 0, r1: 10, c1: 2 },
    })
    expect(tiled.rect).toEqual({ r0: 9, c0: 0, r1: 10, c1: 2 })
    expect(v(applyOps(f, tiled.ops).root, 's', 'C11')).toBe('1')
  })
  test('paste grows the tab, warns about merges and round-trips', () => {
    const f = book(tab('s', {}, 3, 3))
    f.tabs[0].merges.push({ id: 'm', r0: 'sr1', c0: 'sc1', r1: 'sr2', c1: 'sc2' })
    const block = blockFromText('a\tb\nc\td\ne\tf')
    const p = pasteOps(f, 's', { r: 2, c: 2 }, block, { mode: 'all', trusted: false })
    expect(p.warnings.join(' ')).toMatch(/Added 2 rows and 1 columns/)
    expect(p.warnings.join(' ')).toMatch(/merged/)
    const a = applyOps(f, p.ops)
    expect(a.skipped).toEqual([])
    expect(a.root.tabs[0].rows).toHaveLength(5)
    expect(applyOps(a.root, a.inverse).root).toEqual(f)
  })
  test('a chart-only fragment is read as a fragment', () => {
    const fragment = {
      v: 1,
      chart: { spec: {}, data: { labels: [], series: [] } },
    } as unknown as Fragment
    const r = readClipboard((m) => (m === FRAGMENT_MIME ? JSON.stringify(fragment) : ''))!
    expect(r.source).toBe('fragment')
    expect(r.fragment?.chart).toBeTruthy()
  })
})
