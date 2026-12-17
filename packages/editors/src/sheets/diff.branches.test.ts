import { describe, expect, test } from 'vitest'
import { applyOps, type Op } from '../model/ops'
import type { SheetFile } from '../model/v2'
import { keyOf, sheetFrom } from './calc/testkit'
import { diffSheets } from './diff'
import { deleteAxisOps, insertAxisOps, moveAxisOps, moveTabOps } from './operations'

const base = () =>
  sheetFrom({ Budget: { A1: 'x', B2: '2' }, 'My tab': { A1: 'y' } }, { rows: 6, cols: 4 })
const edit = (f: SheetFile, ops: Op[]) => applyOps(f, ops).root
const setCell = (f: SheetFile, a1: string, cell: object | undefined, t = 0): Op => ({
  t: 'set',
  p: ['tabs', f.tabs[t].id, 'cells', keyOf(f.tabs[t], a1)],
  v: cell,
})

describe('diffSheets', () => {
  test('identical files', () => {
    const f = base()
    expect(diffSheets(f, f)).toEqual({ summary: 'No changes', changes: [] })
  })
  test('style, note and link changes are "changed"; descriptions fall back to note or formatting', () => {
    const f = base()
    const g = edit(f, [
      setCell(f, 'C1', { s: 'st' }),
      setCell(f, 'C2', { note: 'hello' }),
      setCell(f, 'C3', { link: 'https://x.y' }),
      setCell(f, 'B2', { v: '2', s: 'st' }),
    ])
    const d = diffSheets(f, g)
    expect(d.summary).toBe('4 cells changed')
    expect(d.changes.map((c) => [c.label, c.before, c.after])).toEqual([
      ['Budget!C1', '', '(formatting)'],
      ['Budget!B2', '2', '2'],
      ['Budget!C2', '', 'Note: hello'],
      ['Budget!C3', '', ''],
    ])
    // Reverse: identical value with removed note/style.
    expect(diffSheets(g, f).changes.map((c) => c.before)).toEqual([
      '(formatting)',
      '2',
      'Note: hello',
      '',
    ])
  })
  test('one filled and one cleared cell use singular words; quoted tab names', () => {
    const f = base()
    const g = edit(f, [setCell(f, 'A1', undefined, 1), setCell(f, 'B1', { v: 'new' }, 1)])
    const d = diffSheets(f, g)
    expect(d.summary).toBe('1 cell filled, 1 cell cleared')
    expect(d.changes.map((c) => c.label)).toEqual(["'My tab'!A1", "'My tab'!B1"])
  })
  test('cells in deleted rows are located in the old tab without a selection', () => {
    const f = base()
    const g = edit(f, deleteAxisOps(f, 't0', 'row', 1, 1).ops)
    const d = diffSheets(f, g)
    expect(d.summary).toBe('1 cell cleared, 1 row deleted in “Budget”')
    const cell = d.changes.find((c) => c.label === 'Budget!B2')!
    expect(cell.location).toEqual({ tab: 't0' })
    // Cells whose row is unknown in both versions are counted but not listed.
    const h = structuredClone(f)
    h.tabs[0].cells['ghost:' + h.tabs[0].cols[0]] = { v: 'z' }
    const dh = diffSheets(f, h)
    expect(dh.summary).toBe('1 cell filled')
    expect(dh.changes).toEqual([])
  })
  test('columns inserted and deleted together, and reordered rows', () => {
    const f = base()
    const ins = edit(f, insertAxisOps(f, 't0', 'col', 0, 2).ops)
    const both = edit(ins, deleteAxisOps(ins, 't0', 'col', 4, 1).ops)
    const d = diffSheets(f, both)
    expect(d.summary).toBe('2 columns inserted in “Budget”, 1 column deleted in “Budget”')
    const moved = edit(f, moveAxisOps(f, 't1', 'row', 0, 1, 3).ops)
    const m = diffSheets(f, moved)
    expect(m.summary).toBe('Rows reordered in “My tab”')
    expect(m.changes).toEqual([
      { kind: 'moved', label: 'My tab · rows reordered', location: { tab: 't1' } },
    ])
  })
  test('removed tabs', () => {
    const f = base()
    const g = { ...f, tabs: [f.tabs[0]] }
    expect(diffSheets(f, g)).toEqual({
      summary: 'Tab “My tab” removed',
      changes: [{ kind: 'removed', label: 'Tab “My tab”', before: 'My tab' }],
    })
  })
  test('tab reorder lists moved tabs', () => {
    const f = base()
    const g = edit(f, moveTabOps(f, 't1', 0))
    const d = diffSheets(f, g)
    expect(d.summary).toBe('Tabs reordered')
    expect(d.changes.map((c) => c.kind)).toEqual(['moved', 'moved'])
  })
  test('more than 1000 changes are truncated', () => {
    const f = sheetFrom({ S: {} }, { rows: 1100, cols: 1 })
    const g = structuredClone(f)
    g.tabs[0].rows.forEach((r, i) => (g.tabs[0].cells[r + ':' + g.tabs[0].cols[0]] = { v: String(i) }))
    const d = diffSheets(f, g)
    expect(d.summary).toBe('1100 cells filled (first 1000 changes listed)')
    expect(d.changes).toHaveLength(1000)
  })
})
