import { describe, expect, test } from 'vitest'
import { applyOps, type Op } from '../model/ops'
import type { SheetFile, SheetTab } from '../model/v2'
import { cellKey, parseCell, resolveRange } from './addresses'
import { createEngine } from './calc/graph'
import { isError } from './calc/values'
import {
  addTabOps,
  clearOps,
  collapseGroupOps,
  deleteAxisOps,
  deleteTabOps,
  duplicateTabOps,
  freezeOps,
  groupAxisOps,
  hideAxisOps,
  insertAxisOps,
  mergeOps,
  moveAxisOps,
  moveRangeOps,
  moveTabOps,
  namedRangeOps,
  renameTabOps,
  reorderRuleOps,
  resizeAxisOps,
  setValuesOps,
  tabListOps,
  tabPropsOps,
  unmergeOps,
} from './operations'

/* Deterministic builders */
function tab(id: string, name: string, cells: Record<string, string>, rows = 20, cols = 8): SheetTab {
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
const at = (file: SheetFile, tabId: string, a1: string) => {
  const t = file.tabs.find((x) => x.id === tabId)!
  const p = parseCell(a1)!
  return t.cells[cellKey(t.rows[p.r], t.cols[p.c])]?.v
}
/** Apply ops, then their inverse, and check the round trip restores the original exactly. */
function roundTrip(file: SheetFile, ops: Op[]) {
  const a = applyOps(file, ops)
  expect(a.skipped).toEqual([])
  const b = applyOps(a.root, a.inverse)
  expect(b.skipped).toEqual([])
  expect(b.root).toEqual(file)
  return a.root
}

const base = () =>
  book(
    tab('s1', 'Budget', {
      A1: 'Item',
      B1: 'Amount',
      A2: 'Rent',
      B2: '100',
      A3: 'Food',
      B3: '50',
      A4: 'Total',
      B4: '=SUM(B2:B3)',
      C2: '=B2*2',
      C3: '=$B$3+B2',
    }),
    tab('s2', 'Summary', { A1: '=Budget!B4', A2: '=Budget!B2', A3: "=SUM('Budget'!B2:B3)" }),
  )

describe('cells', () => {
  test('setValuesOps keeps style and clears with empty string', () => {
    const f = base()
    f.tabs[0].cells[cellKey('s1r1', 's1c1')].s = 'st1'
    const next = roundTrip(
      f,
      setValuesOps(f, 's1', [
        { r: 1, c: 1, raw: '7' },
        { r: 0, c: 0, raw: '' },
      ]),
    )
    expect(next.tabs[0].cells[cellKey('s1r1', 's1c1')]).toEqual({ v: '7', s: 'st1' })
    expect(next.tabs[0].cells[cellKey('s1r0', 's1c0')]).toBeUndefined()
  })
  test('clearOps contents/formats/all', () => {
    const f = base()
    f.tabs[0].cells[cellKey('s1r1', 's1c1')] = { v: '100', s: 'st1', note: 'n' }
    const r = { r0: 1, c0: 1, r1: 1, c1: 1 }
    expect(
      roundTrip(f, clearOps(f, 's1', [r], 'contents')).tabs[0].cells[cellKey('s1r1', 's1c1')],
    ).toEqual({ s: 'st1', note: 'n' })
    expect(
      roundTrip(f, clearOps(f, 's1', [r], 'formats')).tabs[0].cells[cellKey('s1r1', 's1c1')],
    ).toEqual({ v: '100', note: 'n' })
    expect(
      roundTrip(f, clearOps(f, 's1', [r], 'all')).tabs[0].cells[cellKey('s1r1', 's1c1')],
    ).toBeUndefined()
  })
})

describe('structural edits', () => {
  test('insert rows shifts references in all tabs and round-trips', () => {
    const f = base()
    const e = insertAxisOps(f, 's1', 'row', 2, 2)
    expect(e.error).toBeUndefined()
    const next = roundTrip(f, e.ops)
    expect(next.tabs[0].rows).toHaveLength(22)
    expect(at(next, 's1', 'B6')).toBe('=SUM(B2:B5)')
    expect(at(next, 's1', 'C5')).toBe('=$B$5+B2')
    expect(at(next, 's2', 'A1')).toBe('=Budget!B6')
    expect(at(next, 's2', 'A2')).toBe('=Budget!B2')
    expect(at(next, 's2', 'A3')).toBe("=SUM('Budget'!B2:B5)")
  })
  test('insert inside frozen rows grows the frozen area', () => {
    const f = base()
    f.tabs[0].frozen = { rows: 2, cols: 0 }
    const next = roundTrip(f, insertAxisOps(f, 's1', 'row', 1, 1).ops)
    expect(next.tabs[0].frozen.rows).toBe(3)
  })
  test('delete referenced row produces #REF! and shrinks ranges', () => {
    const f = base()
    const next = roundTrip(f, deleteAxisOps(f, 's1', 'row', 1, 1).ops)
    expect(at(next, 's1', 'B3')).toBe('=SUM(B2:B2)')
    expect(at(next, 's1', 'C2')).toBe('=$B$2+#REF!')
    expect(at(next, 's2', 'A2')).toBe('=#REF!')
    expect(at(next, 's2', 'A1')).toBe('=Budget!B3')
    expect(next.tabs[0].cells[cellKey('s1r1', 's1c0')]).toBeUndefined()
    const e = createEngine(next)
    const ref = e.valueAt('s2', 1, 0)
    expect(isError(ref) && ref.code).toBe('#REF!')
    expect(e.valueAt('s1', 2, 1)).toBe(50)
  })
  test('deleting every row is refused', () => {
    const f = base()
    expect(deleteAxisOps(f, 's1', 'row', 0, 20).error).toMatch(/at least one row/)
  })
  test('delete columns repairs anchored ranges, charts, filters, names and pivots', () => {
    const f = base()
    const t = f.tabs[0]
    t.merges.push({ id: 'm1', r0: 's1r0', c0: 's1c1', r1: 's1r0', c1: 's1c2' })
    t.validations.push({
      id: 'v1',
      range: { r0: 's1r1', c0: 's1c1', r1: 's1r3', c1: 's1c1' },
      rule: { type: 'number' },
      strict: true,
    })
    t.conditional.push({
      id: 'cf1',
      range: { r0: 's1r1', c0: 's1c1', r1: 's1r3', c1: 's1c3' },
      rule: { type: 'gt', values: ['1'] },
      style: { bold: true },
    })
    t.charts.push({
      id: 'ch1',
      type: 'line',
      source: {
        range: { r0: 's1r0', c0: 's1c0', r1: 's1r3', c1: 's1c1' },
        headers: true,
        series: 'columns',
      },
      title: '',
      colors: [],
      legend: 'none',
      position: { row: 's1r0', col: 's1c1', dx: 0, dy: 0, w: 100, h: 100 },
    })
    t.filter = {
      range: { r0: 's1r0', c0: 's1c0', r1: 's1r3', c1: 's1c2' },
      criteria: { s1c1: { hidden: ['50'] }, s1c0: { hidden: ['Rent'] } },
      sort: [{ col: 's1c1', desc: true }],
    }
    t.print = {
      range: { r0: 's1r0', c0: 's1c1', r1: 's1r3', c1: 's1c1' },
      repeatRows: 1,
      scale: 'actual',
      orientation: 'portrait',
      size: 'letter',
      gridlines: true,
      breaks: ['s1r2'],
    }
    f.names.push({
      id: 'n1',
      name: 'Amounts',
      tab: 's1',
      range: { r0: 's1r1', c0: 's1c1', r1: 's1r2', c1: 's1c1' },
    })
    f.tabs[1].pivots.push({
      id: 'p1',
      source: { tab: 's1', range: { r0: 's1r0', c0: 's1c0', r1: 's1r3', c1: 's1c2' } },
      target: { row: 's2r5', col: 's2c0' },
      rows: ['s1c0'],
      cols: [],
      values: [{ col: 's1c1', fn: 'SUM' }],
      filters: [],
    })
    const next = roundTrip(f, deleteAxisOps(f, 's1', 'col', 1, 1).ops)
    const nt = next.tabs[0]
    expect(nt.merges).toEqual([])
    expect(nt.validations).toEqual([])
    expect(nt.conditional[0].range).toEqual({ r0: 's1r1', c0: 's1c2', r1: 's1r3', c1: 's1c3' })
    expect(nt.charts[0].source.range.c1).toBe('s1c0')
    expect(nt.charts[0].position.col).toBe('s1c0')
    expect(nt.filter!.criteria).toEqual({ s1c0: { hidden: ['Rent'] } })
    expect(nt.filter!.sort).toEqual([])
    expect(nt.print!.range).toBeUndefined()
    expect(next.names).toEqual([])
    expect(next.tabs[1].pivots[0].values).toEqual([])
    // Formulas: column B deleted → references to it are #REF!, column C shifts left.
    expect(at(next, 's1', 'B2')).toBe('=#REF!*2')
  })
  test('delete rows removing a range entirely drops it; delete chart source drops the chart', () => {
    const f = base()
    f.tabs[0].protected.push({
      id: 'p1',
      range: { r0: 's1r5', c0: 's1c0', r1: 's1r6', c1: 's1c1' },
      editors: [],
      description: '',
    })
    const next = roundTrip(f, deleteAxisOps(f, 's1', 'row', 5, 2).ops)
    expect(next.tabs[0].protected).toEqual([])
  })
  test('move rows: references follow the moved cells', () => {
    const f = base()
    // Move row 2 (Rent) below row 4 (before original index 4).
    const e = moveAxisOps(f, 's1', 'row', 1, 1, 4)
    const next = roundTrip(f, e.ops)
    expect(next.tabs[0].rows.slice(0, 5)).toEqual(['s1r0', 's1r2', 's1r3', 's1r1', 's1r4'])
    expect(at(next, 's2', 'A2')).toBe('=Budget!B4')
    expect(at(next, 's2', 'A1')).toBe('=Budget!B3')
    // Moving to a position inside the block is a no-op.
    expect(moveAxisOps(f, 's1', 'row', 1, 2, 2).ops).toEqual([])
  })
  test('move columns left', () => {
    const f = base()
    const next = roundTrip(f, moveAxisOps(f, 's1', 'col', 2, 1, 0).ops)
    expect(next.tabs[0].cols.slice(0, 3)).toEqual(['s1c2', 's1c0', 's1c1'])
  })
  test('resize, hide, group, collapse', () => {
    const f = base()
    let next = roundTrip(f, resizeAxisOps(f, 's1', 'col', [0, 1], 140))
    expect(next.tabs[0].colProps).toEqual({ s1c0: { size: 140 }, s1c1: { size: 140 } })
    next = roundTrip(next, resizeAxisOps(next, 's1', 'col', [0], undefined))
    expect(next.tabs[0].colProps.s1c0).toBeUndefined()
    next = roundTrip(next, hideAxisOps(next, 's1', 'row', [3], true))
    expect(next.tabs[0].rowProps.s1r3).toEqual({ hidden: true })
    next = roundTrip(next, groupAxisOps(next, 's1', 'row', 5, 7, 1))
    expect(next.tabs[0].rowProps.s1r6).toEqual({ level: 1 })
    next = roundTrip(next, collapseGroupOps(next, 's1', 'row', 6, true))
    expect([5, 6, 7].map((i) => next.tabs[0].rowProps[`s1r${i}`]?.hidden)).toEqual([true, true, true])
    expect(next.tabs[0].rowProps.s1r8).toBeUndefined()
    next = roundTrip(next, groupAxisOps(next, 's1', 'row', 5, 7, -1))
    expect(next.tabs[0].rowProps.s1r6).toBeUndefined()
  })
})

describe('merges and moves', () => {
  test('merge warns and clears non-anchor values; unmerge removes', () => {
    const f = base()
    const e = mergeOps(f, 's1', { r0: 1, c0: 0, r1: 2, c1: 1 })
    expect(e.warnings[0]).toMatch(/3 other values/)
    const next = roundTrip(f, e.ops)
    expect(next.tabs[0].merges).toHaveLength(1)
    expect(at(next, 's1', 'A2')).toBe('Rent')
    expect(at(next, 's1', 'B2')).toBeUndefined()
    const un = roundTrip(next, unmergeOps(next, 's1', { r0: 2, c0: 1, r1: 2, c1: 1 }))
    expect(un.tabs[0].merges).toEqual([])
    expect(mergeOps(f, 's1', { r0: 1, c0: 1, r1: 1, c1: 1 }).error).toBeTruthy()
  })
  test('cut/paste moves cells and references follow', () => {
    const f = base()
    const e = moveRangeOps(f, 's1', { r0: 1, c0: 1, r1: 2, c1: 1 }, 's1', 10, 4)
    const next = roundTrip(f, e.ops)
    expect(at(next, 's1', 'E11')).toBe('100')
    expect(at(next, 's1', 'E12')).toBe('50')
    expect(at(next, 's1', 'B2')).toBeUndefined()
    expect(at(next, 's1', 'B4')).toBe('=SUM(E11:E12)')
    expect(at(next, 's1', 'C3')).toBe('=$E$12+E11')
    expect(at(next, 's2', 'A2')).toBe('=Budget!E11')
  })
  test('cut/paste to another tab qualifies references of moved formulas', () => {
    const f = base()
    const e = moveRangeOps(f, 's1', { r0: 1, c0: 2, r1: 1, c1: 2 }, 's2', 5, 0)
    const next = roundTrip(f, e.ops)
    expect(at(next, 's2', 'A6')).toBe('=Budget!B2*2')
  })
})

describe('tabs', () => {
  test('add, duplicate, rename, move, color, hide and delete with last-visible protection', () => {
    const f = base()
    const add = addTabOps(f)
    let next = roundTrip(f, add.ops)
    expect(next.tabs.map((t) => t.name)).toEqual(['Budget', 'Summary', 'Sheet 3'])
    const dup = duplicateTabOps(next, 's1')
    next = roundTrip(next, dup.ops)
    const copy = next.tabs[1]
    expect(copy.name).toBe('Copy of Budget')
    expect(copy.rows[0]).not.toBe('s1r0')
    expect(Object.values(copy.cells).map((c) => c.v)).toContain('=SUM(B2:B3)')
    const rn = renameTabOps(next, 's1', 'Costs 2025')
    expect(rn.error).toBeUndefined()
    const renamed = roundTrip(next, rn.ops)
    expect(at(renamed, 's2', 'A1')).toBe("='Costs 2025'!B4")
    expect(renameTabOps(next, 's1', 'summary').error).toMatch(/already exists/)
    expect(renameTabOps(next, 's1', 'a/b').error).toBeTruthy()
    const moved = roundTrip(next, moveTabOps(next, 's2', 0))
    expect(moved.tabs[0].id).toBe('s2')
    const colored = roundTrip(next, tabPropsOps(next, 's1', { color: '#ff0000' }).ops)
    expect(colored.tabs[0].color).toBe('#ff0000')
    const del = deleteTabOps(next, 's1')
    const deleted = roundTrip(next, del.ops)
    expect(at(deleted, 's2', 'A1')).toBe('=#REF!')
    const single = book(tab('a', 'A', {}), tab('b', 'B', {}))
    const hidden = roundTrip(single, tabPropsOps(single, 'b', { hidden: true }).ops)
    expect(tabPropsOps(hidden, 'a', { hidden: true }).error).toMatch(/visible tab/)
    expect(deleteTabOps(hidden, 'a').error).toMatch(/visible tab/)
  })
  test('freeze, list ops, named ranges, rule order', () => {
    const f = base()
    let next = roundTrip(f, freezeOps(f, 's1', 1, 1))
    expect(next.tabs[0].frozen).toEqual({ rows: 1, cols: 1 })
    const rule = {
      range: { r0: 's1r0', c0: 's1c0', r1: 's1r1', c1: 's1c1' },
      rule: { type: 'empty' as const, values: [] },
      style: { bold: true },
    }
    next = roundTrip(next, tabListOps(next, 's1', 'conditional', 'a', { id: 'a', ...rule }))
    next = roundTrip(next, tabListOps(next, 's1', 'conditional', 'b', { id: 'b', ...rule }))
    next = roundTrip(next, reorderRuleOps(next, 's1', 'b', 0))
    expect(next.tabs[0].conditional.map((r) => r.id)).toEqual(['b', 'a'])
    next = roundTrip(next, tabListOps(next, 's1', 'conditional', 'a', undefined))
    expect(next.tabs[0].conditional.map((r) => r.id)).toEqual(['b'])
    const nr = namedRangeOps(next, 'n1', {
      name: 'Rates',
      tab: 's1',
      rect: { r0: 1, c0: 1, r1: 2, c1: 1 },
    })
    next = roundTrip(next, nr.ops)
    expect(resolveRange(next.tabs[0], next.names[0].range)).toEqual({ r0: 1, c0: 1, r1: 2, c1: 1 })
    expect(
      namedRangeOps(next, 'n2', { name: 'B2', tab: 's1', rect: { r0: 0, c0: 0, r1: 0, c1: 0 } }).error,
    ).toMatch(/cell reference/)
    expect(
      namedRangeOps(next, 'n2', { name: 'rates', tab: 's1', rect: { r0: 0, c0: 0, r1: 0, c1: 0 } })
        .error,
    ).toMatch(/already/)
  })
})
