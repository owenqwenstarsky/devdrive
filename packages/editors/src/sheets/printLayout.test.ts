import { expect, test } from 'vitest'
import type { PrintSetup, SheetFile, SheetTab } from '../model/v2'
import { cellKey, parseCell } from './addresses'
import { paginate, printableSize } from './printLayout'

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

const setup = (over: Partial<PrintSetup> = {}): PrintSetup => ({
  repeatRows: 0,
  scale: 'actual',
  orientation: 'portrait',
  size: 'letter',
  gridlines: true,
  breaks: [],
  ...over,
})
const opts = { rowHeight: () => 100, colWidth: () => 300 }

test('pages split down then across, with repeated header rows', () => {
  const cells: Record<string, string> = {}
  for (let r = 1; r <= 25; r++) cells['A' + r] = cells['D' + r] = String(r)
  const f = book(tab('s', cells, 30, 5))
  expect(printableSize(setup())).toEqual({ width: 720, height: 960 })
  const { pages, area } = paginate(f, 's', setup({ repeatRows: 1 }), opts)
  expect(area).toEqual({ r0: 0, c0: 0, r1: 24, c1: 3 })
  // 960 px / 100 px rows = 9 rows on page 1, then 8 (+1 repeated) per page; 720 px / 300 = 2 columns.
  expect(pages.map((p) => p.rows.length)).toEqual([9, 8, 8, 9, 8, 8])
  expect(pages[0].repeatRows).toEqual([])
  expect(pages[1].repeatRows).toEqual([0])
  expect(pages[0].cols).toEqual([0, 1])
  expect(pages[3].cols).toEqual([2, 3])
})

test('scale, manual breaks, hidden rows, selection and fit to page', () => {
  const cells: Record<string, string> = {}
  for (let r = 1; r <= 10; r++) cells['A' + r] = String(r)
  const f = book(tab('s', cells, 20, 3))
  f.tabs[0].rowProps['sr1'] = { hidden: true }
  const brk = paginate(f, 's', setup({ breaks: ['sr4'] }), opts)
  expect(brk.pages.map((p) => p.rows)).toEqual([
    [0, 2, 3],
    [4, 5, 6, 7, 8, 9],
  ])
  const fit = paginate(f, 's', setup({ scale: 'fit-page' }), opts)
  expect(fit.pages).toHaveLength(1)
  expect(fit.scale).toBe(1) // fitting never enlarges
  const tall = paginate(f, 's', setup({ scale: 'fit-height' }), { ...opts, rowHeight: () => 200 })
  expect(tall.scale).toBeCloseTo(960 / 1800)
  expect(tall.pages).toHaveLength(1)
  expect(paginate(f, 's', setup({ scale: 50 }), opts).pages).toHaveLength(1)
  const sel = paginate(f, 's', setup(), { ...opts, selection: { r0: 2, c0: 0, r1: 3, c1: 0 } })
  expect(sel.pages).toEqual([{ rows: [2, 3], cols: [0], repeatRows: [] }])
  expect(paginate(book(tab('e', {})), 'e', setup(), opts).pages).toEqual([])
})
