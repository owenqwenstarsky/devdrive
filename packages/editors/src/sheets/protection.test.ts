import { describe, expect, test } from 'vitest'
import { applyOps } from '../model/ops'
import type { SheetFile, SheetTab } from '../model/v2'
import { cellKey, parseCell } from './addresses'
import { importCsvOps } from './csv'
import {
  deleteAxisOps,
  deleteTabOps,
  insertAxisOps,
  mergeOps,
  renameTabOps,
  setValuesOps,
  tabListOps,
} from './operations'
import { protectedViolations, protectionAt } from './protection'
import { styleOps } from './format'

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

const base = () => {
  const f = book(
    tab('s', { A1: 'Rate', B1: '0.2', B2: '=B1*2', D5: 'free' }, 20, 8, 'Budget'),
    tab('t', { A1: 'x' }, 5, 5, 'Locked'),
    tab('u', { A1: '=Budget!B2' }, 5, 5, 'Other'),
  )
  f.tabs[0].protected.push({
    id: 'p1',
    range: { r0: 'sr0', c0: 'sc0', r1: 'sr2', c1: 'sc1' },
    editors: ['ed'],
    description: 'Rates',
  })
  f.tabs[1].protected.push({ id: 'p2', editors: [], description: '' })
  return f
}
const run = (f: SheetFile, ops: ReturnType<typeof setValuesOps>, user = 'bob', owner = false) =>
  protectedViolations(f, applyOps(f, ops).root, user, owner)

describe('protectedViolations', () => {
  test('cell edits inside a protected range are blocked with a readable message', () => {
    const f = base()
    const out = run(f, setValuesOps(f, 's', [{ r: 1, c: 1, raw: '9' }]))
    expect(out).toEqual(['Budget!A1:B3 is protected (“Rates”): B2 changed'])
  })
  test('editors and the owner are allowed; edits outside are allowed', () => {
    const f = base()
    const ops = setValuesOps(f, 's', [{ r: 1, c: 1, raw: '9' }])
    expect(run(f, ops, 'ed')).toEqual([])
    expect(run(f, ops, 'bob', true)).toEqual([])
    expect(run(f, setValuesOps(f, 's', [{ r: 4, c: 3, raw: 'ok' }]))).toEqual([])
  })
  test('warning-only protections are not enforced', () => {
    const f = base()
    f.tabs[0].protected[0] = { ...f.tabs[0].protected[0], warningOnly: true }
    expect(run(f, setValuesOps(f, 's', [{ r: 0, c: 0, raw: 'x' }]))).toEqual([])
  })
  test('bulk edits, styles and imports are checked', () => {
    const f = base()
    const bulk = setValuesOps(
      f,
      's',
      Array.from({ length: 6 }, (_, i) => ({ r: i, c: 0, raw: 'v' + i })),
    )
    expect(run(f, bulk)[0]).toMatch(/A1, A2, A3 changed/)
    expect(run(f, styleOps(f, 's', [{ r0: 0, c0: 0, r1: 0, c1: 0 }], { bold: true }))).toHaveLength(1)
    const imp = importCsvOps(f, [['a', 'b']], {
      destination: 'replace',
      tabId: 's',
      keepLeadingZeros: true,
    })
    expect(run(f, imp.ops)[0]).toMatch(/A1, B1, B2 changed/)
  })
  test('row insert inside the range and row delete are blocked; insert elsewhere rewrites formulas automatically', () => {
    const f = base()
    expect(run(f, insertAxisOps(f, 's', 'row', 1, 1).ops)[0]).toMatch(/rows inside it/)
    expect(run(f, deleteAxisOps(f, 's', 'row', 2, 1).ops).join()).toMatch(/rows inside it/)
    // Inserting a column before the range moves it (by ID) and rewrites B2's formula: allowed.
    expect(run(f, insertAxisOps(f, 's', 'col', 0, 1).ops)).toEqual([])
    // Inserting rows below the range: allowed.
    expect(run(f, insertAxisOps(f, 's', 'row', 10, 2).ops)).toEqual([])
  })
  test('merges touching the range, and removing or changing the protection, are blocked', () => {
    const f = base()
    expect(run(f, mergeOps(f, 's', { r0: 2, c0: 1, r1: 3, c1: 2 }).ops).join()).toMatch(/merged cells/)
    expect(run(f, tabListOps(f, 's', 'protected', 'p1', undefined))[0]).toMatch(/protection was removed/)
    const changed = tabListOps(f, 's', 'protected', 'p1', {
      ...f.tabs[0].protected[0],
      editors: ['ed', 'bob'],
    })
    expect(run(f, changed)[0]).toMatch(/protection was changed/)
    expect(run(f, changed, 'ed')).toEqual([])
  })
  test('a protected tab blocks any change, rename and delete', () => {
    const f = base()
    expect(run(f, setValuesOps(f, 't', [{ r: 3, c: 3, raw: '1' }]))[0]).toMatch(
      /The tab “Locked” is protected: D4 changed/,
    )
    expect(run(f, renameTabOps(f, 't', 'Open').ops)[0]).toMatch(/renamed/)
    expect(run(f, deleteTabOps(f, 't').ops)[0]).toMatch(/deleted/)
    expect(run(f, insertAxisOps(f, 't', 'row', 0, 1).ops)[0]).toMatch(/rows or columns/)
    // Personal filter views of the user are allowed.
    const view = {
      id: 'v',
      name: 'Mine',
      owner: 'bob',
      range: { r0: 'tr0', c0: 'tc0', r1: 'tr4', c1: 'tc0' },
      criteria: {},
    }
    expect(run(f, tabListOps(f, 't', 'filterViews', 'v', view))).toEqual([])
    expect(run(f, tabListOps(f, 't', 'filterViews', 'v', { ...view, owner: 'eve' }))[0]).toMatch(
      /filter view/,
    )
  })
  test('renaming another tab rewrites protected formulas automatically (allowed)', () => {
    const f = base()
    f.tabs[0].cells[cellKey('sr2', 'sc0')] = { v: '=Other!A1' }
    const r = renameTabOps(f, 'u', 'Elsewhere')
    expect(applyOps(f, r.ops).root.tabs[0].cells[cellKey('sr2', 'sc0')].v).toBe('=Elsewhere!A1')
    expect(run(f, r.ops)).toEqual([])
  })
  test('protectionAt explains blocked cells', () => {
    const f = base()
    expect(protectionAt(f, 's', 1, 1, 'bob', false)?.description).toBe('Rates')
    expect(protectionAt(f, 's', 1, 1, 'ed', false)).toBeUndefined()
    expect(protectionAt(f, 's', 1, 1, 'bob', true)).toBeUndefined()
    expect(protectionAt(f, 's', 9, 5, 'bob', false)).toBeUndefined()
    expect(protectionAt(f, 't', 3, 3, 'bob', false)?.id).toBe('p2')
  })
  test('is fast on large sheets', () => {
    const cells: Record<string, string> = {}
    for (let r = 1; r <= 10000; r++) for (const c of ['A', 'B', 'C', 'D', 'E']) cells[c + r] = String(r)
    const f = book(tab('s', cells, 10000, 5))
    f.tabs[0].protected.push({
      id: 'p',
      range: { r0: 'sr0', c0: 'sc0', r1: 'sr99', c1: 'sc4' },
      editors: [],
      description: '',
    })
    // Build the edited file directly (applying 2,000 separate ops is not what is measured here).
    const cellsAfter = { ...f.tabs[0].cells }
    for (let i = 0; i < 2000; i++) cellsAfter[cellKey('sr' + (200 + i), 'sc1')] = { v: 'x' }
    const after = { ...f, tabs: [{ ...f.tabs[0], cells: cellsAfter }] }
    const inside = {
      ...f,
      tabs: [{ ...f.tabs[0], cells: { ...cellsAfter, [cellKey('sr5', 'sc1')]: { v: 'y' } } }],
    }
    const t0 = performance.now()
    expect(protectedViolations(f, after, 'bob', false)).toEqual([])
    expect(protectedViolations(f, inside, 'bob', false)).toHaveLength(1)
    expect(performance.now() - t0).toBeLessThan(500)
  })
})
