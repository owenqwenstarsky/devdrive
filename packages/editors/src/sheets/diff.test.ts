import { expect, test } from 'vitest'
import { applyOps } from '../model/ops'
import type { SheetFile, SheetTab } from '../model/v2'
import { cellKey, parseCell } from './addresses'
import { diffSheets } from './diff'
import { addTabOps, deleteAxisOps, insertAxisOps, renameTabOps, setValuesOps } from './operations'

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

test('cell changes by stable IDs with A1 labels, tabs and axes', () => {
  const a = book(tab('s', { A1: 'Item', B4: '10', C2: 'x' }, 20, 8, 'Budget'), tab('t', {}, 5, 5, 'Old'))
  let b = applyOps(a, insertAxisOps(a, 's', 'row', 0, 1).ops).root
  b = applyOps(
    b,
    setValuesOps(b, 's', [
      { r: 4, c: 1, raw: '12' },
      { r: 2, c: 2, raw: '' },
      { r: 0, c: 0, raw: 'new' },
    ]),
  ).root
  b = applyOps(b, renameTabOps(b, 't', 'Notes').ops).root
  b = applyOps(b, addTabOps(b, 'Extra').ops).root
  const d = diffSheets(a, b)
  const labels = d.changes.map((c) => c.kind + ' ' + c.label)
  expect(labels).toContain('changed Budget!B5')
  expect(labels).toContain('removed Budget!C3')
  expect(labels).toContain('added Budget!A1')
  expect(labels).toContain('added Tab “Extra”')
  expect(labels).toContain('changed Tab “Old”')
  expect(labels).toContain('added Budget · 1 row inserted')
  const b5 = d.changes.find((c) => c.label === 'Budget!B5')!
  expect([b5.before, b5.after]).toEqual(['10', '12'])
  expect(b5.location).toEqual({ tab: 's', selection: { r0: 4, c0: 1, r1: 4, c1: 1 } })
  expect(d.summary).toMatch(/^1 cell changed, 1 cell filled, 1 cell cleared/)
  expect(d.summary).toMatch(/renamed to “Notes”/)
})

test('deleted rows report removed cells at their old positions; identical files have no changes', () => {
  const a = book(tab('s', { A3: 'gone', A4: 'stays' }, 10, 3, 'S'))
  const b = applyOps(a, deleteAxisOps(a, 's', 'row', 2, 1).ops).root
  const d = diffSheets(a, b)
  expect(d.changes.map((c) => c.kind + ' ' + c.label)).toEqual([
    'removed S · 1 row deleted',
    'removed S!A3',
  ])
  expect(diffSheets(a, a)).toEqual({ summary: 'No changes', changes: [] })
})
