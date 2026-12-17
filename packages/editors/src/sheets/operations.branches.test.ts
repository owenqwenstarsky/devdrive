import { describe, expect, test, vi } from 'vitest'
import * as ids from '../model/ids'
import { applyOps, type Op } from '../model/ops'
import { inspect } from '../model/validate'
import type { ChartSpec, PivotSpec, SheetFile } from '../model/v2'
import { addr, keyOf, sheetFrom, tabNamed } from './calc/testkit'
import {
  addTabOps,
  clearOps,
  collapseGroupOps,
  deleteAxisOps,
  deleteTabOps,
  duplicateTabOps,
  freezeOps,
  groupAxisOps,
  growOps,
  insertAxisOps,
  mergeOps,
  moveAxisOps,
  moveRangeOps,
  moveTabOps,
  namedRangeOps,
  nextTabName,
  renameTabOps,
  reorderRuleOps,
  resizeAxisOps,
  setCellsOps,
  setValuesOps,
  tabFieldOps,
  tabListOps,
  tabPropsOps,
  unmergeOps,
} from './operations'

vi.mock('../model/ids', async (orig) => {
  const real = await orig<typeof import('../model/ids')>()
  return { ...real, newId: vi.fn(real.newId) }
})

/** Apply ops, check the result validates and that the inverse restores the original exactly. */
function roundTrip(file: SheetFile, ops: Op[]) {
  const a = applyOps(file, ops)
  expect(a.skipped).toEqual([])
  expect(inspect(a.root, 'sheet').status).toBe('ok')
  const b = applyOps(a.root, a.inverse)
  expect(b.root).toEqual(file)
  return a.root
}
const v = (f: SheetFile, ref: string) => {
  const [t, r, c] = addr(f, ref)
  return f.tabs.find((x) => x.id === t)!.cells[r + ':' + c]?.v
}
const R = (t: string, i: number) => `${t}r${i}`
const C = (t: string, j: number) => `${t}c${j}`
const range = (t: string, r0: number, c0: number, r1: number, c1: number) => ({
  r0: R(t, r0),
  c0: C(t, c0),
  r1: R(t, r1),
  c1: C(t, c1),
})
const chart = (id: string, src: ReturnType<typeof range>, row: string, col: string): ChartSpec => ({
  id,
  type: 'line',
  source: { range: src, headers: true, series: 'columns' },
  title: '',
  colors: [],
  legend: 'none',
  position: { row, col, dx: 0, dy: 0, w: 100, h: 100 },
})
const pivot = (
  id: string,
  srcTab: string,
  src: ReturnType<typeof range>,
  row: string,
  col: string,
): PivotSpec => ({
  id,
  source: { tab: srcTab, range: src },
  target: { row, col },
  rows: [C(srcTab, 0)],
  cols: [C(srcTab, 2)],
  values: [{ col: C(srcTab, 1), fn: 'SUM' }],
  filters: [{ col: C(srcTab, 1), hidden: [] }],
})
const book = () =>
  sheetFrom({ S: { A1: '1', B1: '2', A2: '=A1+B1' }, T: { A1: '=S!A2' } }, { rows: 10, cols: 5 })

describe('unknown tabs', () => {
  test('builders throw for a tab ID that does not exist', () => {
    expect(() => setValuesOps(book(), 'nope', [])).toThrow('Unknown tab nope')
    expect(() => deleteAxisOps(book(), 'nope', 'row', 0, 1)).toThrow(/Unknown tab/)
  })
})

describe('cell builders', () => {
  test('setValuesOps skips positions outside the grid and unchanged values; later writes see earlier ones', () => {
    const f = book()
    expect(setValuesOps(f, 't0', [{ r: 99, c: 0, raw: 'x' }])).toEqual([])
    expect(setValuesOps(f, 't0', [{ r: 0, c: 99, raw: 'x' }])).toEqual([])
    expect(setValuesOps(f, 't0', [{ r: 0, c: 0, raw: '1' }])).toEqual([])
    // Clearing an empty cell is a no-op too.
    expect(setValuesOps(f, 't0', [{ r: 5, c: 4, raw: '' }])).toEqual([])
    const ops = setValuesOps(f, 't0', [
      { r: 0, c: 0, raw: '5' },
      { r: 0, c: 0, raw: '5' },
      { r: 0, c: 0, raw: '' },
    ])
    expect(ops).toHaveLength(2)
    const next = roundTrip(f, ops)
    expect(next.tabs[0].cells[keyOf(next.tabs[0], 'A1')]).toBeUndefined()
  })
  test('setCellsOps writes, deletes empty cells and skips identical ones', () => {
    const f = book()
    const t = f.tabs[0]
    const k = keyOf(t, 'A1')
    expect(setCellsOps('t0', t, [{ key: k, cell: { v: '1' } }])).toEqual([])
    expect(setCellsOps('t0', t, [{ key: keyOf(t, 'C3'), cell: {} }])).toEqual([])
    expect(setCellsOps('t0', t, [{ key: keyOf(t, 'C3'), cell: { v: undefined } }])).toEqual([])
    const ops = setCellsOps('t0', t, [
      { key: k, cell: { v: '1', s: 'st3' } },
      { key: keyOf(t, 'B1'), cell: undefined },
    ])
    const next = applyOps(f, ops).root
    expect(next.tabs[0].cells[k]).toEqual({ v: '1', s: 'st3' })
    expect(next.tabs[0].cells[keyOf(t, 'B1')]).toBeUndefined()
  })
  test('clearOps ignores orphan keys and cells that would not change', () => {
    const f = book()
    const t = f.tabs[0]
    t.cells['ghost:' + C('t0', 0)] = { v: 'x' }
    t.cells[keyOf(t, 'C1')] = { v: 'keep', s: 'st2', link: 'https://x.y' }
    t.cells[keyOf(t, 'D1')] = { s: 'st1' }
    const all = [{ r0: 0, c0: 0, r1: 9, c1: 4 }]
    // Formats: only cells with a style change; D1 (style only) disappears.
    const fmt = applyOps(f, clearOps(f, 't0', all, 'formats')).root.tabs[0]
    expect(fmt.cells[keyOf(t, 'C1')]).toEqual({ v: 'keep', link: 'https://x.y' })
    expect(fmt.cells[keyOf(t, 'D1')]).toBeUndefined()
    expect(fmt.cells['ghost:' + C('t0', 0)]).toEqual({ v: 'x' })
    expect(clearOps(f, 't0', all, 'formats')).toHaveLength(2)
    // Contents: value and link go, the style stays; style-only D1 is untouched.
    const con = applyOps(f, clearOps(f, 't0', all, 'contents')).root.tabs[0]
    expect(con.cells[keyOf(t, 'C1')]).toEqual({ s: 'st2' })
    expect(con.cells[keyOf(t, 'D1')]).toEqual({ s: 'st1' })
    expect(clearOps(f, 't0', [{ r0: 8, c0: 0, r1: 9, c1: 4 }], 'all')).toEqual([])
  })
})

describe('insertAxisOps', () => {
  test('refuses zero or too many', () => {
    expect(insertAxisOps(book(), 't0', 'row', 0, 0).error).toBe('Nothing to insert')
    expect(insertAxisOps(book(), 't0', 'row', 0, 200_000).error).toBe(
      'A tab can have at most 200,000 rows.',
    )
    expect(insertAxisOps(book(), 't0', 'col', 0, 18_278).error).toBe(
      'A tab can have at most 18,278 columns.',
    )
  })
  test('columns at the start (clamped index) shift references and grow frozen columns', () => {
    const f = book()
    f.tabs[0].frozen = { rows: 0, cols: 2 }
    const e = insertAxisOps(f, 't0', 'col', -5, 2)
    expect(e.error).toBeUndefined()
    const next = roundTrip(f, e.ops)
    const t = next.tabs[0]
    expect(t.cols).toHaveLength(7)
    expect(t.frozen.cols).toBe(4)
    expect(v(next, 'S!C2')).toBe('=C1+D1')
    expect(v(next, 'T!A1')).toBe('=S!C2')
  })
  test('rows past the end append; references beyond the grid still shift', () => {
    const f = sheetFrom({ S: { A1: '=A50', A2: '=SUM(A1:A3)' } }, { rows: 5, cols: 2 })
    const next = roundTrip(f, insertAxisOps(f, 't0', 'row', 99, 1).ops)
    expect(next.tabs[0].rows.at(-1)).not.toBe(R('t0', 4))
    expect(v(next, 'S!A1')).toBe('=A51')
    const mid = roundTrip(f, insertAxisOps(f, 't0', 'row', 1, 1).ops)
    expect(v(mid, 'S!A3')).toBe('=SUM(A1:A4)')
  })
  test('fresh IDs skip any that are already taken', () => {
    const f = book()
    vi.mocked(ids.newId).mockReturnValueOnce(R('t0', 3)).mockReturnValueOnce('rFRESH')
    const e = insertAxisOps(f, 't0', 'row', 0, 1)
    expect(e.ops[0]).toMatchObject({ t: 'ins', v: 'rFRESH', after: null, before: R('t0', 0) })
  })
})

describe('deleteAxisOps', () => {
  test('nothing to delete and props removal', () => {
    const f = book()
    expect(deleteAxisOps(f, 't0', 'row', 3, 0).error).toBe('Nothing to delete')
    expect(deleteAxisOps(f, 't0', 'col', 0, 99).error).toBe('A tab needs at least one column.')
    f.tabs[0].colProps[C('t0', 1)] = { size: 40 }
    f.tabs[0].frozen = { rows: 0, cols: 3 }
    const next = roundTrip(f, deleteAxisOps(f, 't0', 'col', 1, 1).ops)
    expect(next.tabs[0].colProps).toEqual({})
    expect(next.tabs[0].frozen.cols).toBe(2)
    expect(v(next, 'S!A2')).toBe('=A1+#REF!')
  })
  test('frozen rows shrink by the deleted part inside the frozen area', () => {
    const f = book()
    f.tabs[0].frozen = { rows: 2, cols: 0 }
    const next = roundTrip(f, deleteAxisOps(f, 't0', 'row', 1, 5).ops)
    expect(next.tabs[0].frozen.rows).toBe(1)
  })

  test('row deletion repairs every kind of anchored range', () => {
    const f = book()
    const t = f.tabs[0]
    t.merges.push(
      { id: 'm1', ...range('t0', 2, 0, 3, 0) }, // becomes 1×1 → removed
      { id: 'm2', ...range('t0', 2, 1, 5, 1) }, // shrinks
      { id: 'm3', ...range('t0', 7, 0, 8, 1) }, // untouched
    )
    t.validations.push({
      id: 'v1',
      range: range('t0', 3, 0, 3, 0),
      rule: { type: 'number' },
      strict: true,
    })
    t.conditional.push({
      id: 'cf1',
      range: range('t0', 5, 0, 3, 0), // reversed anchors: lo/hi resolved by index
      rule: { type: 'notEmpty', values: [] },
      style: { bold: true },
    })
    t.protected.push(
      { id: 'p1', editors: [], description: 'whole tab' },
      { id: 'p2', range: range('t0', 3, 0, 4, 2), editors: [], description: '' },
      { id: 'p3', range: { ...range('t0', 3, 0, 3, 0), r0: 'ghost' }, editors: [], description: '' },
    )
    t.charts.push(
      chart('ch1', range('t0', 0, 0, 1, 1), R('t0', 3), C('t0', 0)), // anchor moves to row 2 (previous)
      chart('ch2', range('t0', 3, 0, 3, 1), R('t0', 0), C('t0', 0)), // source gone → chart removed
      chart('ch3', range('t0', 0, 0, 1, 1), R('t0', 0), C('t0', 0)), // untouched
    )
    t.pivots.push(pivot('pv1', 't0', range('t0', 0, 0, 5, 2), R('t0', 3), C('t0', 3)))
    f.tabs[1].pivots.push(
      pivot('pv2', 't0', range('t0', 3, 0, 3, 2), R('t1', 0), C('t1', 0)),
      pivot('pv3', 't1', range('t1', 0, 0, 2, 2), R('t1', 5), C('t1', 0)),
    )
    t.filter = { range: range('t0', 3, 0, 3, 2), criteria: {} }
    t.filterViews.push(
      { id: 'fv1', name: 'a', owner: 'u1', range: range('t0', 0, 0, 3, 2), criteria: {} },
      { id: 'fv2', name: 'b', owner: 'u1', range: range('t0', 3, 0, 3, 2), criteria: {} },
      { id: 'fv3', name: 'c', owner: 'u1', range: range('t0', 0, 0, 1, 2), criteria: {} },
    )
    t.print = {
      range: range('t0', 3, 0, 3, 2),
      repeatRows: 0,
      scale: 'actual',
      orientation: 'portrait',
      size: 'letter',
      gridlines: false,
      breaks: [R('t0', 3), R('t0', 6)],
    }
    f.names.push(
      { id: 'n1', name: 'Shrinks', tab: 't0', range: range('t0', 2, 0, 3, 0) },
      { id: 'n2', name: 'Other', tab: 't1', range: range('t1', 3, 0, 3, 0) },
      { id: 'n3', name: 'Same', tab: 't0', range: range('t0', 0, 0, 0, 0) },
    )
    const next = roundTrip(f, deleteAxisOps(f, 't0', 'row', 3, 1).ops)
    const nt = next.tabs[0]
    expect(nt.merges.map((m) => m.id)).toEqual(['m2', 'm3'])
    expect(nt.merges[0]).toMatchObject(range('t0', 2, 1, 5, 1))
    expect(nt.validations).toEqual([])
    expect(nt.conditional[0].range).toEqual(range('t0', 4, 0, 5, 0))
    // p3's other anchor is unknown, so no survivor span exists and it is dropped.
    expect(nt.protected.map((p) => p.id)).toEqual(['p1', 'p2'])
    expect(nt.protected[1].range).toEqual(range('t0', 4, 0, 4, 2))
    expect(nt.charts.map((c) => c.id)).toEqual(['ch1', 'ch3'])
    expect(nt.charts[0].position.row).toBe(R('t0', 2))
    expect(nt.pivots[0].target.row).toBe(R('t0', 2))
    expect(nt.pivots[0].source.range).toEqual(range('t0', 0, 0, 5, 2))
    expect(next.tabs[1].pivots.map((p) => p.id)).toEqual(['pv3'])
    expect(nt.filter).toBeUndefined()
    expect(nt.filterViews.map((x) => x.id)).toEqual(['fv1', 'fv3'])
    expect(nt.filterViews[0].range).toEqual(range('t0', 0, 0, 2, 2))
    expect(nt.print!.range).toBeUndefined()
    expect(nt.print!.breaks).toEqual([R('t0', 6)])
    expect(next.names.map((n) => n.id)).toEqual(['n1', 'n2', 'n3'])
    expect(next.names[0].range).toEqual(range('t0', 2, 0, 2, 0))
  })

  test('anchors at the first row move to the next survivor; partially deleted print ranges shrink', () => {
    const f = book()
    const t = f.tabs[0]
    t.charts.push(chart('ch1', range('t0', 5, 0, 6, 1), R('t0', 0), C('t0', 0)))
    t.pivots.push(pivot('pv1', 't1', range('t1', 0, 0, 2, 2), R('t0', 0), C('t0', 4)))
    t.print = {
      range: range('t0', 0, 0, 4, 2),
      repeatRows: 0,
      scale: 'actual',
      orientation: 'portrait',
      size: 'letter',
      gridlines: false,
      breaks: [],
    }
    t.filter = {
      range: range('t0', 0, 0, 4, 2),
      criteria: { [C('t0', 0)]: { hidden: ['x'] } },
    }
    const next = roundTrip(f, deleteAxisOps(f, 't0', 'row', 0, 2).ops)
    const nt = next.tabs[0]
    expect(nt.charts[0].position.row).toBe(R('t0', 2))
    expect(nt.pivots[0].target.row).toBe(R('t0', 2))
    expect(nt.print!.range).toEqual(range('t0', 2, 0, 4, 2))
    expect(nt.filter!.range).toEqual(range('t0', 2, 0, 4, 2))
    // A print setup without a range or deleted breaks is left alone.
    const g = book()
    g.tabs[0].print = { ...t.print, range: undefined, breaks: [R('t0', 9)] }
    delete g.tabs[0].print.range
    const ops = deleteAxisOps(g, 't0', 'row', 0, 1).ops
    expect(ops.some((o) => o.p.includes('print'))).toBe(false)
  })

  test('column deletion: pivot targets move, sources shrink, filter views drop criteria', () => {
    const f = book()
    const t = f.tabs[0]
    t.pivots.push(pivot('pv1', 't0', range('t0', 0, 0, 5, 3), R('t0', 7), C('t0', 1)))
    f.tabs[1].pivots.push(pivot('pv2', 't0', range('t0', 0, 1, 5, 1), R('t1', 0), C('t1', 0)))
    t.filterViews.push({
      id: 'fv1',
      name: 'a',
      owner: 'u1',
      range: range('t0', 0, 0, 5, 3),
      criteria: { [C('t0', 1)]: { hidden: ['x'] }, [C('t0', 2)]: { hidden: ['y'] } },
    })
    t.filterViews.push({
      id: 'fv2',
      name: 'b',
      owner: 'u1',
      range: range('t0', 0, 2, 5, 3),
      criteria: { [C('t0', 2)]: {} },
      sort: [{ col: C('t0', 3), desc: false }],
    })
    const next = roundTrip(f, deleteAxisOps(f, 't0', 'col', 1, 1).ops)
    const pv = next.tabs[0].pivots[0]
    expect(pv.target.col).toBe(C('t0', 0))
    expect(pv.source.range).toEqual(range('t0', 0, 0, 5, 3))
    expect(pv.values).toEqual([])
    expect(pv.filters).toEqual([])
    expect(pv.rows).toEqual([C('t0', 0)])
    expect(next.tabs[1].pivots).toEqual([])
    expect(next.tabs[0].filterViews[0].criteria).toEqual({ [C('t0', 2)]: { hidden: ['y'] } })
    expect(next.tabs[0].filterViews[0].sort).toBeUndefined()
    // The second view does not touch the deleted column, so no op targets it.
    expect(next.tabs[0].filterViews[1]).toEqual(f.tabs[0].filterViews[1])
  })
})

describe('moveAxisOps', () => {
  test('invalid moves fail; moving into itself is a no-op', () => {
    const f = book()
    expect(moveAxisOps(f, 't0', 'row', -1, 1, 3).error).toBe('Nothing to move')
    expect(moveAxisOps(f, 't0', 'row', 0, 0, 3).error).toBe('Nothing to move')
    expect(moveAxisOps(f, 't0', 'row', 9, 2, 0).error).toBe('Nothing to move')
    expect(moveAxisOps(f, 't0', 'row', 2, 2, 3)).toEqual({ ops: [], warnings: [] })
    expect(moveAxisOps(f, 't0', 'row', 2, 2, 4)).toEqual({ ops: [], warnings: [] })
  })
  test('moving rows down past the end lands at the bottom and references follow', () => {
    const f = book()
    const next = roundTrip(f, moveAxisOps(f, 't0', 'row', 0, 1, 99).ops)
    expect(next.tabs[0].rows.at(-1)).toBe(R('t0', 0))
    expect(v(next, 'S!A1')).toBe('=A10+B10')
  })
})

describe('axis props', () => {
  test('resize clamps and resets; unknown indices and unchanged props are skipped', () => {
    const f = book()
    expect(resizeAxisOps(f, 't0', 'col', [99], 40)).toEqual([])
    const big = applyOps(f, resizeAxisOps(f, 't0', 'col', [0, 0], 99999)).root
    expect(big.tabs[0].colProps[C('t0', 0)]).toEqual({ size: 5000 })
    expect(resizeAxisOps(big, 't0', 'col', [0], 6000)).toEqual([])
    const neg = applyOps(f, resizeAxisOps(f, 't0', 'row', [1], -3.6)).root
    expect(neg.tabs[0].rowProps[R('t0', 1)]).toEqual({ size: 0 })
    const reset = applyOps(big, resizeAxisOps(big, 't0', 'col', [0], undefined)).root
    expect(reset.tabs[0].colProps).toEqual({})
  })
  test('group with reversed bounds, ungroup to zero shows hidden rows, collapse ignores level 0', () => {
    const f = book()
    const g = applyOps(f, groupAxisOps(f, 't0', 'row', 3, 1, 1)).root
    expect(Object.keys(g.tabs[0].rowProps)).toEqual([R('t0', 1), R('t0', 2), R('t0', 3)])
    expect(collapseGroupOps(g, 't0', 'row', 5, true)).toEqual([])
    const collapsed = applyOps(g, collapseGroupOps(g, 't0', 'row', 2, true)).root
    expect(collapsed.tabs[0].rowProps[R('t0', 1)]).toEqual({ level: 1, hidden: true })
    const un = applyOps(collapsed, groupAxisOps(collapsed, 't0', 'row', 1, 3, -1)).root
    expect(un.tabs[0].rowProps).toEqual({})
    // Groups cap at 7 levels and never go below 0.
    expect(groupAxisOps(f, 't0', 'row', 0, 0, -1)).toEqual([])
  })
})

describe('merges', () => {
  test('refusals', () => {
    const f = book()
    expect(mergeOps(f, 't0', { r0: 1, c0: 1, r1: 1, c1: 1 }).error).toMatch(/more than one cell/)
    expect(mergeOps(f, 't0', { r0: 0, c0: 0, r1: 10, c1: 1 }).error).toMatch(/outside the tab/)
    expect(mergeOps(f, 't0', { r0: 0, c0: 0, r1: 1, c1: 5 }).error).toMatch(/outside the tab/)
  })
  test('replaces overlapping merges, keeps styles of cleared cells and counts discarded values', () => {
    const f = book()
    const t = f.tabs[0]
    t.merges.push({ id: 'old', ...range('t0', 0, 0, 0, 1) }, { id: 'far', ...range('t0', 8, 0, 9, 0) })
    t.cells[keyOf(t, 'B1')] = { v: '2', s: 'st1' }
    t.cells[keyOf(t, 'C1')] = { v: '' }
    t.cells['ghost:' + C('t0', 0)] = { v: 'x' }
    const e = mergeOps(f, 't0', { r0: 0, c0: 0, r1: 0, c1: 2 })
    expect(e.warnings).toEqual(['Merging keeps only the upper-left value. 1 other value was removed.'])
    const next = applyOps(f, e.ops).root
    expect(next.tabs[0].merges.map((m) => m.id)).toEqual(['far', expect.any(String)])
    expect(next.tabs[0].cells[keyOf(t, 'B1')]).toEqual({ s: 'st1' })
    const two = mergeOps(f, 't0', { r0: 0, c0: 0, r1: 1, c1: 1 })
    expect(two.warnings[0]).toMatch(/2 other values were removed/)
    expect(mergeOps(f, 't0', { r0: 4, c0: 0, r1: 5, c1: 0 }).warnings).toEqual([])
    // Unmerge only touches merges in the area.
    expect(unmergeOps(f, 't0', { r0: 5, c0: 3, r1: 6, c1: 4 })).toEqual([])
    expect(unmergeOps(f, 't0', { r0: 9, c0: 0, r1: 9, c1: 0 })).toEqual([
      { t: 'del', p: ['tabs', 't0', 'merges'], id: 'far' },
    ])
  })
})

describe('moveRangeOps', () => {
  test('refusals and no-op', () => {
    const f = book()
    expect(moveRangeOps(f, 't0', { r0: 0, c0: 0, r1: 1, c1: 1 }, 't0', 9, 0).error).toMatch(
      /does not fit/,
    )
    expect(moveRangeOps(f, 't0', { r0: 0, c0: 0, r1: 1, c1: 1 }, 't0', 0, 4).error).toMatch(
      /does not fit/,
    )
    expect(moveRangeOps(f, 't0', { r0: 0, c0: 0, r1: 1, c1: 1 }, 't0', 0, 0)).toEqual({
      ops: [],
      warnings: [],
    })
  })
  test('merges inside the source move with it on the same tab; partial merges stay and warn', () => {
    const f = book()
    const t = f.tabs[0]
    t.merges.push({ id: 'in', ...range('t0', 0, 0, 0, 1) }, { id: 'dst', ...range('t0', 5, 3, 6, 4) })
    t.merges.push({ id: 'bad', r0: 'x', c0: 'x', r1: 'x', c1: 'x' })
    const e = moveRangeOps(f, 't0', { r0: 0, c0: 0, r1: 1, c1: 1 }, 't0', 5, 2)
    expect(e.warnings).toEqual(['The destination overlaps merged cells.'])
    const next = applyOps(f, e.ops).root
    expect(next.tabs[0].merges.find((m) => m.id === 'in')).toMatchObject(range('t0', 5, 2, 5, 3))
    expect(v(next, 'S!C7')).toBe('=C6+D6')
  })
  test('moving to another tab moves merges across and qualifies references', () => {
    const f = book()
    f.tabs[0].merges.push({ id: 'in', ...range('t0', 0, 0, 0, 1) })
    f.tabs[1].merges.push({ id: 'tm', ...range('t1', 8, 0, 9, 0) })
    const e = moveRangeOps(f, 't0', { r0: 0, c0: 0, r1: 1, c1: 1 }, 't1', 2, 2)
    expect(e.warnings).toEqual([])
    const next = roundTrip(f, e.ops)
    expect(next.tabs[0].merges).toEqual([])
    expect(next.tabs[1].merges.map((m) => m.id)).toEqual(['tm', 'in'])
    expect(v(next, 'T!C4')).toBe('=T!C3+T!D3')
    // The formula lives on T, so the moved reference needs no sheet prefix.
    expect(v(next, 'T!A1')).toBe('=C4')
    // A merge straddling the source edge stays put.
    const g = book()
    g.tabs[0].merges.push({ id: 'edge', ...range('t0', 1, 1, 2, 1) })
    expect(
      moveRangeOps(g, 't0', { r0: 0, c0: 0, r1: 1, c1: 1 }, 't1', 0, 0).ops.some((o) =>
        o.p.includes('merges'),
      ),
    ).toBe(false)
  })
})

describe('tab builders', () => {
  test('nextTabName and addTabOps naming, placement and ID collisions', () => {
    const f = book()
    f.tabs[1].name = 'Sheet 3'
    expect(nextTabName(f)).toBe('Sheet 4')
    const blank = addTabOps(f, '   ')
    expect((blank.ops[0] as { v: { name: string } }).v.name).toBe('Sheet')
    const dup = addTabOps(f, ' s ', 't0')
    expect((dup.ops[0] as { v: { name: string } }).v.name).toBe('s 2')
    expect(dup.ops[0]).toMatchObject({ after: 't0' })
    vi.mocked(ids.newId).mockReturnValueOnce('t0')
    const clash = addTabOps(f)
    expect(clash.tabId).not.toBe('t0')
    const empty = { ...f, tabs: [] }
    expect(addTabOps(empty).ops[0]).toMatchObject({ after: null })
  })
  test('duplicateTabOps remaps every ID-anchored structure', () => {
    const f = book()
    const t = f.tabs[0]
    t.hidden = true
    t.rowProps[R('t0', 1)] = { size: 30 }
    t.colProps[C('t0', 1)] = { hidden: true }
    t.merges.push({ id: 'm', ...range('t0', 4, 0, 4, 1) })
    t.filter = {
      range: range('t0', 0, 0, 3, 2),
      criteria: { [C('t0', 1)]: { hidden: ['2'] } },
      sort: [{ col: C('t0', 1), desc: true }],
    }
    t.filterViews.push({ id: 'fv', name: 'v', owner: 'u', range: range('t0', 0, 0, 1, 1), criteria: {} })
    t.validations.push({
      id: 'dv',
      range: range('t0', 0, 0, 0, 0),
      rule: { type: 'checkbox' },
      strict: true,
    })
    t.conditional.push({
      id: 'cf',
      range: range('t0', 0, 0, 0, 0),
      rule: { type: 'empty', values: [] },
      style: {},
    })
    t.protected.push(
      { id: 'pa', editors: [], description: '' },
      { id: 'pb', range: range('t0', 1, 1, 1, 1), editors: [], description: '' },
    )
    t.charts.push(chart('ch', range('t0', 0, 0, 1, 1), R('t0', 2), C('t0', 2)))
    t.pivots.push(
      pivot('own', 't0', range('t0', 0, 0, 2, 2), R('t0', 6), C('t0', 0)),
      pivot('ext', 't1', range('t1', 0, 0, 2, 2), R('t0', 6), C('t0', 3)),
    )
    t.print = {
      range: range('t0', 0, 0, 2, 2),
      repeatRows: 0,
      scale: 'actual',
      orientation: 'portrait',
      size: 'letter',
      gridlines: false,
      breaks: [R('t0', 2)],
    }
    const { ops, tabId } = duplicateTabOps(f, 't0')
    const next = roundTrip(f, ops)
    const copy = next.tabs.find((x) => x.id === tabId)!
    expect(next.tabs.map((x) => x.id)).toEqual(['t0', tabId, 't1'])
    expect(copy.name).toBe('Copy of S')
    expect(copy.hidden).toBeUndefined()
    const r = (i: number) => copy.rows[i],
      c = (j: number) => copy.cols[j]
    expect(copy.rowProps).toEqual({ [r(1)]: { size: 30 } })
    expect(copy.colProps).toEqual({ [c(1)]: { hidden: true } })
    expect(copy.merges[0]).toMatchObject({ r0: r(4), c0: c(0), r1: r(4), c1: c(1) })
    expect(copy.filter!.criteria).toEqual({ [c(1)]: { hidden: ['2'] } })
    expect(copy.filter!.sort).toEqual([{ col: c(1), desc: true }])
    expect(copy.filterViews[0].range.r1).toBe(r(1))
    expect(copy.filterViews[0].id).not.toBe('fv')
    expect(copy.protected[0].range).toBeUndefined()
    expect(copy.protected[1].range!.c0).toBe(c(1))
    expect(copy.charts[0].position).toMatchObject({ row: r(2), col: c(2) })
    expect(copy.pivots[0].source).toEqual({
      tab: tabId,
      range: { r0: r(0), c0: c(0), r1: r(2), c1: c(2) },
    })
    expect(copy.pivots[0].values[0].col).toBe(c(1))
    expect(copy.pivots[1].source.tab).toBe('t1')
    expect(copy.pivots[1].values[0].col).toBe(C('t1', 1))
    expect(copy.print!.breaks).toEqual([r(2)])
    expect(copy.print!.range!.r1).toBe(r(2))
    // Without optional structures nothing undefined is written.
    const plain = duplicateTabOps(book(), 't1')
    const pv = (plain.ops[0] as { v: Record<string, unknown> }).v
    expect('filter' in pv || 'print' in pv || 'hidden' in pv).toBe(false)
    // Print setup without a range.
    const g = book()
    g.tabs[0].print = { ...t.print }
    delete g.tabs[0].print.range
    const gp = (duplicateTabOps(g, 't0').ops[0] as { v: { print: object } }).v.print
    expect('range' in gp).toBe(false)
  })
  test('renameTabOps validation and rewrite', () => {
    const f = book()
    expect(renameTabOps(f, 't0', '  ').error).toBe('Enter a tab name.')
    expect(renameTabOps(f, 't0', 'x'.repeat(101)).error).toMatch(/at most 100/)
    expect(renameTabOps(f, 't0', 'a/b').error).toMatch(/can’t contain/)
    expect(renameTabOps(f, 't0', ' S ')).toEqual({ ops: [], warnings: [] })
    expect(renameTabOps(f, 't0', 't').error).toBe('A tab named “T” already exists.')
    const next = roundTrip(f, renameTabOps(f, 't0', 'Data 1').ops)
    expect(v(next, 'T!A1')).toBe("='Data 1'!A2")
  })
  test('deleteTabOps removes names and pivots that depend on the tab', () => {
    const f = book()
    f.names.push(
      { id: 'n1', name: 'OnS', tab: 't0', range: range('t0', 0, 0, 0, 0) },
      { id: 'n2', name: 'OnT', tab: 't1', range: range('t1', 0, 0, 0, 0) },
    )
    f.tabs[1].pivots.push(
      pivot('p1', 't0', range('t0', 0, 0, 2, 2), R('t1', 5), C('t1', 0)),
      pivot('p2', 't1', range('t1', 0, 0, 2, 2), R('t1', 8), C('t1', 0)),
    )
    const next = roundTrip(f, deleteTabOps(f, 't0').ops)
    expect(next.names.map((n) => n.id)).toEqual(['n2'])
    expect(next.tabs[0].pivots.map((p) => p.id)).toEqual(['p2'])
    expect(v(next, 'T!A1')).toBe('=#REF!')
    f.tabs[1].hidden = true
    expect(deleteTabOps(f, 't0').error).toMatch(/at least one visible tab/)
  })
  test('moveTabOps edge cases', () => {
    const f = book()
    expect(moveTabOps(f, 'nope', 0)).toEqual([])
    expect(moveTabOps(f, 't0', 0)).toEqual([])
    expect(moveTabOps(f, 't1', -3)).toEqual([
      { t: 'mov', p: ['tabs'], id: 't1', after: null, before: 't0' },
    ])
    expect(moveTabOps(f, 't0', 9)).toEqual([
      { t: 'mov', p: ['tabs'], id: 't0', after: 't1', before: null },
    ])
  })
  test('tabPropsOps hides, unhides, colors and clears color', () => {
    const f = book()
    expect(tabPropsOps(f, 't0', {})).toEqual({ ops: [], warnings: [] })
    const hidden = applyOps(f, tabPropsOps(f, 't0', { hidden: true, color: '#ff0000' }).ops).root
    expect(hidden.tabs[0]).toMatchObject({ hidden: true, color: '#ff0000' })
    expect(tabPropsOps(hidden, 't1', { hidden: true }).error).toMatch(/at least one visible tab/)
    expect(tabPropsOps(hidden, 't0', { hidden: true, color: '#ff0000' }).ops).toEqual([])
    const shown = applyOps(hidden, tabPropsOps(hidden, 't0', { hidden: false, color: null }).ops).root
    expect(shown.tabs[0].hidden).toBeUndefined()
    expect(shown.tabs[0].color).toBeUndefined()
    expect(tabPropsOps(f, 't0', { color: null }).ops).toEqual([])
  })
  test('freezeOps clamps and skips unchanged', () => {
    const f = book()
    expect(freezeOps(f, 't0', 0, 0)).toEqual([])
    expect(freezeOps(f, 't0', 99.7, -3)).toEqual([
      { t: 'set', p: ['tabs', 't0', 'frozen'], v: { rows: 9, cols: 0 } },
    ])
  })
})

describe('list, field and name builders', () => {
  test('tabListOps add/replace/remove', () => {
    const f = book()
    const rule = { range: range('t0', 0, 0, 0, 0), rule: { type: 'checkbox' as const }, strict: true }
    expect(tabListOps(f, 't0', 'validations', 'x', undefined)).toEqual([])
    const added = applyOps(f, tabListOps(f, 't0', 'validations', 'a', { ...rule, id: 'ignored' })).root
    expect(added.tabs[0].validations[0].id).toBe('a')
    expect(tabListOps(added, 't0', 'validations', 'b', { ...rule, id: 'b' })[0]).toMatchObject({
      after: 'a',
    })
    expect(
      tabListOps(added, 't0', 'validations', 'a', { ...rule, id: 'a', strict: false })[0],
    ).toMatchObject({
      t: 'set',
      p: ['tabs', 't0', 'validations', 'a'],
    })
    expect(tabListOps(added, 't0', 'validations', 'a', undefined)).toEqual([
      { t: 'del', p: ['tabs', 't0', 'validations'], id: 'a' },
    ])
  })
  test('tabFieldOps skips unchanged values', () => {
    const f = book()
    expect(tabFieldOps(f, 't0', 'gridlines', undefined)).toEqual([])
    expect(tabFieldOps(f, 't0', 'gridlines', true)).toEqual([
      { t: 'set', p: ['tabs', 't0', 'gridlines'], v: true },
    ])
  })
  test('namedRangeOps validation', () => {
    const f = book()
    const rect = { r0: 0, c0: 0, r1: 1, c1: 0 }
    expect(namedRangeOps(f, 'n', undefined).ops).toEqual([])
    expect(namedRangeOps(f, 'n', { name: '1abc', tab: 't0', rect }).error).toMatch(/start with a letter/)
    for (const name of ['B12', 'ABC123', 'R1C1', 'rc', 'true', 'False'])
      expect(namedRangeOps(f, 'n', { name, tab: 't0', rect }).error).toMatch(
        /looks like a cell reference/,
      )
    expect(namedRangeOps(f, 'n', { name: 'Tax', tab: 'nope', rect }).error).toBe('Unknown tab.')
    const one = applyOps(f, namedRangeOps(f, 'n1', { name: ' Tax ', tab: 't0', rect }).ops).root
    expect(one.names[0]).toEqual({ id: 'n1', name: 'Tax', tab: 't0', range: range('t0', 0, 0, 1, 0) })
    expect(namedRangeOps(one, 'n2', { name: 'TAX', tab: 't0', rect }).error).toBe(
      'The name “Tax” is already used.',
    )
    expect(namedRangeOps(one, 'n2', { name: 'Rate', tab: 't0', rect }).ops[0]).toMatchObject({
      after: 'n1',
    })
    expect(namedRangeOps(one, 'n1', { name: 'tax', tab: 't1', rect }).ops[0]).toMatchObject({
      t: 'set',
      p: ['names', 'n1'],
    })
    expect(namedRangeOps(one, 'n1', undefined).ops).toEqual([{ t: 'del', p: ['names'], id: 'n1' }])
  })
  test('reorderRuleOps', () => {
    const f = book()
    for (const id of ['a', 'b', 'c'])
      f.tabs[0].conditional.push({
        id,
        range: range('t0', 0, 0, 0, 0),
        rule: { type: 'empty', values: [] },
        style: {},
      })
    expect(reorderRuleOps(f, 't0', 'zz', 0)).toEqual([])
    expect(reorderRuleOps(f, 't0', 'b', 1)).toEqual([])
    expect(reorderRuleOps(f, 't0', 'c', -1)[0]).toMatchObject({ after: null, before: 'a' })
    expect(reorderRuleOps(f, 't0', 'a', 99)[0]).toMatchObject({ after: 'c', before: null })
  })
  test('growOps appends fresh IDs', () => {
    const f = book()
    expect(growOps(f.tabs[0], 'col', 0)).toEqual({ ops: [], ids: [] })
    const g = growOps(tabNamed(f, 'S'), 'col', 2)
    expect(g.ops[0]).toMatchObject({ after: C('t0', 4) })
    expect(g.ops[1]).toMatchObject({ after: g.ids[0] })
    expect(applyOps(f, g.ops).root.tabs[0].cols).toHaveLength(7)
  })
})
