// The spreadsheet journey from docs/editor-overhaul.md: import a budget with blank lines and
// zero-prefixed IDs, freeze headers, fill a mixed-reference tax formula across tabs, filter by
// category, sort whole records, build a pivot and chart, then change one source value and verify
// totals, chart data, fixed references and one-step undo.
import { expect, test } from 'vitest'
import { applyOps, type Op } from '../model/ops'
import type { ChartSpec, PivotSpec, SheetFile, SheetTab } from '../model/v2'
import { cellKey, parseCell, toRangeRef } from './addresses'
import { createEngine } from './calc/graph'
import { chartData } from './chartData'
import { importCsvOps, previewCsv } from './csv'
import { fillOps } from './fill'
import { filteredRows, sortOps } from './filter'
import { displayText } from './format'
import { addTabOps, freezeOps, setValuesOps, tabListOps } from './operations'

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

test('budget journey', () => {
  // A workbook with a Rates tab holding the tax rate.
  let file = book(tab('rates', { A1: 'Tax rate', B1: '10%' }, 10, 4, 'Rates'))
  const engine = createEngine(file)
  const history: { ops: Op[]; inverse: Op[] }[] = []
  const apply = (ops: Op[]) => {
    const r = applyOps(file, ops)
    expect(r.skipped).toEqual([])
    history.push({ ops, inverse: r.inverse })
    file = r.root
    engine.update(file)
  }

  // 1. Import a budget CSV with blank lines and zero-prefixed IDs.
  const csv =
    'ID,Category,Item,Amount\n001,Rent,Office,1200\n\n002,Travel,Flight,450\n003,Rent,Storage,300\n\n004,Food,Lunch,80\n'
  const preview = previewCsv(new TextEncoder().encode(csv))
  expect(preview.header).toBe(true)
  expect(preview.blankRows).toBe(2)
  expect(preview.types).toEqual(['id', 'text', 'text', 'number'])
  const imported = importCsvOps(file, preview.rows, {
    destination: 'new',
    keepLeadingZeros: true,
    name: 'Budget.csv',
  })
  apply(imported.ops)
  const B = imported.tabId
  const budget = () => file.tabs.find((t) => t.id === B)!
  expect(budget().name).toBe('Budget')
  expect(v(file, B, 'A2')).toBe('001')
  expect(engine.valueAt(B, 1, 0)).toBe('001')
  expect(v(file, B, 'A3')).toBeUndefined()
  expect(v(file, B, 'A4')).toBe('002')
  const lastRow = preview.rows.length // 7 rows: header + 6 (two blank)

  // 2. Freeze the header row.
  apply(freezeOps(file, B, 1, 0))
  expect(budget().frozen).toEqual({ rows: 1, cols: 0 })

  // 3. Mixed-reference tax formula, filled down: column fixed, row relative; rate fixed on another tab.
  apply(
    setValuesOps(file, B, [
      { r: 0, c: 4, raw: 'Tax' },
      { r: 1, c: 4, raw: '=$D2*Rates!$B$1' },
    ]),
  )
  apply(fillOps(file, B, { r0: 1, c0: 4, r1: 1, c1: 4 }, { r0: 1, c0: 4, r1: lastRow - 1, c1: 4 }))
  expect(v(file, B, 'E7')).toBe('=$D7*Rates!$B$1')
  expect(engine.valueAt(B, 1, 4)).toBeCloseTo(120)
  expect(engine.valueAt(B, 2, 4)).toBe(0)

  // 4. Filter by category with a personal filter view (does not change what others see).
  const range = toRangeRef(budget(), { r0: 0, c0: 0, r1: lastRow - 1, c1: 4 })
  const catCol = budget().cols[1]
  const view = {
    id: 'view1',
    name: 'Rent only',
    owner: 'u1',
    range,
    criteria: { [catCol]: { hidden: ['Travel', 'Food', ''] } },
  }
  apply(tabListOps(file, B, 'filterViews', view.id, view))
  expect(budget().filter).toBeUndefined()
  const hidden = filteredRows(file, engine, B, budget().filterViews[0])
  expect([...hidden].sort()).toEqual([2, 3, 5, 6])

  // 5. Sort whole records by amount, descending (blank records last).
  const sortRect = { r0: 0, c0: 0, r1: lastRow - 1, c1: 4 }
  apply(sortOps(file, engine, B, sortRect, [{ col: 3, desc: true }], true))
  const ids = [2, 3, 4, 5, 6, 7].map((r) => v(file, B, 'A' + r))
  expect(ids).toEqual(['001', '002', '003', '004', undefined, undefined])
  expect([2, 3, 4, 5].map((r) => engine.valueAt(B, r - 1, 4))).toEqual([120, 45, 30, 8])
  expect(v(file, B, 'E3')).toBe('=$D3*Rates!$B$1')

  // 6. Pivot on a new tab: categories × total amount and tax.
  const added = addTabOps(file, 'Summary')
  apply(added.ops)
  const S = added.tabId
  const summary = () => file.tabs.find((t) => t.id === S)!
  const cols = budget().cols
  const pivot: PivotSpec = {
    id: 'pv1',
    source: { tab: B, range },
    target: { row: summary().rows[0], col: summary().cols[0] },
    rows: [cols[1]],
    cols: [],
    values: [
      { col: cols[3], fn: 'SUM' },
      { col: cols[4], fn: 'SUM' },
    ],
    filters: [],
  }
  apply(tabListOps(file, S, 'pivots', pivot.id, pivot))
  expect(engine.pivot(S, 'pv1')?.cells).toEqual([
    ['Category', 'SUM of Amount', 'SUM of Tax'],
    ['Food', 80, 8],
    ['Rent', 1500, 150],
    ['Travel', 450, 45],
    // The two blank CSV lines carry the filled tax formula (0), so they form a (blank) group.
    ['(blank)', 0, 0],
    ['Grand total', 2030, 203],
  ])
  expect(engine.valueAt(S, 2, 1)).toBe(1500)
  expect(engine.virtualCells(S).size).toBeGreaterThan(0)

  // 7. Chart of the pivot's amounts.
  const chart: ChartSpec = {
    id: 'ch1',
    type: 'column',
    source: {
      range: toRangeRef(summary(), { r0: 0, c0: 0, r1: 3, c1: 1 }),
      headers: true,
      series: 'columns',
    },
    title: 'Spend by category',
    colors: ['#2f6fdf'],
    legend: 'none',
    position: { row: summary().rows[0], col: summary().cols[4], dx: 0, dy: 0, w: 480, h: 300 },
  }
  apply(tabListOps(file, S, 'charts', chart.id, chart))
  expect(chartData(file, S, chart, engine)).toEqual({
    labels: ['Food', 'Rent', 'Travel'],
    series: [{ name: 'SUM of Amount', values: [80, 1500, 450] }],
  })

  // 8. Change one source value (Travel 450 → 550).
  const before = file
  const travelRow = [1, 2, 3, 4].find((r) => engine.valueAt(B, r, 1) === 'Travel')!
  apply(setValuesOps(file, B, [{ r: travelRow, c: 3, raw: '550' }]))
  expect(engine.valueAt(B, travelRow, 4)).toBeCloseTo(55)
  expect(engine.pivot(S, 'pv1')?.cells[3]).toEqual(['Travel', 550, 55])
  expect(engine.pivot(S, 'pv1')?.cells[5]).toEqual(['Grand total', 2130, 213])
  expect(chartData(file, S, chart, engine).series[0].values).toEqual([80, 1500, 550])
  expect(chartData(file, S, chart).series[0].values).toEqual([80, 1500, 550])
  // Fixed references are untouched; the chart source is unchanged by anything but its own edits.
  expect(v(file, B, 'E' + (travelRow + 1))).toBe('=$D' + (travelRow + 1) + '*Rates!$B$1')
  expect(summary().charts[0].source).toEqual(chart.source)
  expect(displayText(file, engine, S, summary().rows[5], summary().cols[1])).toBe('2130')

  // 9. One-step undo restores the previous file and every computed value.
  const last = history[history.length - 1]
  file = applyOps(file, last.inverse).root
  engine.update(file)
  expect(file).toEqual(before)
  expect(engine.valueAt(B, travelRow, 4)).toBeCloseTo(45)
  expect(engine.pivot(S, 'pv1')?.cells[5]).toEqual(['Grand total', 2030, 203])
  expect(chartData(file, S, chart, engine).series[0].values).toEqual([80, 1500, 450])
  // A fresh engine agrees with the incrementally updated one.
  const fresh = createEngine(file)
  for (let r = 0; r < lastRow; r++)
    for (let c = 0; c < 5; c++) expect(fresh.valueAt(B, r, c)).toEqual(engine.valueAt(B, r, c))
})
