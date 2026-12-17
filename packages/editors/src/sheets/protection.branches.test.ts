import { describe, expect, test } from 'vitest'
import { applyOps, type Op } from '../model/ops'
import type { ProtectedRange, SheetFile } from '../model/v2'
import { keyOf, sheetFrom } from './calc/testkit'
import {
  deleteAxisOps,
  deleteTabOps,
  insertAxisOps,
  moveAxisOps,
  renameTabOps,
  resizeAxisOps,
  setValuesOps,
} from './operations'
import { canEditProtected, protectedViolations, protectionAt, protectionsBlocking } from './protection'

const range = (r0: number, c0: number, r1: number, c1: number, t = 't0') => ({
  r0: `${t}r${r0}`,
  c0: `${t}c${c0}`,
  r1: `${t}r${r1}`,
  c1: `${t}c${c1}`,
})
const prot = (id: string, extra: Partial<ProtectedRange> = {}): ProtectedRange => ({
  id,
  editors: [],
  description: '',
  ...extra,
})
function book(protections: ProtectedRange[] = []) {
  const f = sheetFrom(
    { S: { A1: '1', B2: '=A1*2', C3: '=Other!A1', D4: 'x' }, Other: { A1: '5', B1: '=S!B2' } },
    { rows: 10, cols: 6 },
  )
  f.tabs[0].protected.push(...protections)
  return f
}
const after = (f: SheetFile, ops: Op[]) => applyOps(f, ops).root
const check = (f: SheetFile, ops: Op[], user = 'u2') =>
  protectedViolations(f, after(f, ops), user, false)

describe('lookups', () => {
  test('canEditProtected', () => {
    expect(canEditProtected(prot('p'), 'u2', true)).toBe(true)
    expect(canEditProtected(prot('p', { editors: ['u2'] }), 'u2', false)).toBe(true)
    expect(canEditProtected(prot('p'), 'u2', false)).toBe(false)
  })
  test('protectionAt prefers strict protections and ignores unknown tabs and stale ranges', () => {
    const f = book([
      prot('warn', { warningOnly: true }),
      prot('strict', { range: range(0, 0, 1, 1) }),
      prot('stale', { range: { ...range(0, 0, 0, 0), r0: 'gone' } }),
    ])
    expect(protectionAt(f, 'nope', 0, 0, 'u2', false)).toBeUndefined()
    expect(protectionAt(f, 't0', 0, 0, 'u2', true)).toBeUndefined()
    expect(protectionAt(f, 't0', 0, 0, 'u2', false)?.id).toBe('strict')
    expect(protectionAt(f, 't0', 5, 5, 'u2', false)?.id).toBe('warn')
  })
  test('protectionsBlocking', () => {
    const f = book([
      prot('tab', { editors: ['u3'] }),
      prot('r', { range: range(0, 0, 1, 1) }),
      prot('stale', { range: { ...range(0, 0, 0, 0), c1: 'gone' } }),
    ])
    expect(protectionsBlocking(f, 't0', null, 'u2', true)).toEqual([])
    expect(protectionsBlocking(f, 'nope', null, 'u2', false)).toEqual([])
    expect(protectionsBlocking(f, 't0', null, 'u2', false).map((p) => p.id)).toEqual([
      'tab',
      'r',
      'stale',
    ])
    expect(
      protectionsBlocking(f, 't0', [{ r0: 1, c0: 1, r1: 3, c1: 3 }], 'u2', false).map((p) => p.id),
    ).toEqual(['tab', 'r'])
    expect(protectionsBlocking(f, 't0', [{ r0: 5, c0: 5, r1: 6, c1: 6 }], 'u3', false)).toEqual([])
  })
})

describe('protectedViolations: ranges', () => {
  test('identical files, owners and unguarded tabs are fine', () => {
    const f = book([prot('r', { range: range(0, 0, 3, 3) })])
    expect(protectedViolations(f, f, 'u2', false)).toEqual([])
    expect(
      protectedViolations(f, after(f, setValuesOps(f, 't0', [{ r: 0, c: 0, raw: '9' }])), 'u2', true),
    ).toEqual([])
    // Edits only on an unprotected tab.
    expect(check(f, setValuesOps(f, 't1', [{ r: 5, c: 5, raw: '9' }]))).toEqual([])
  })
  test('column moves and deletes inside the range', () => {
    const f = book([prot('r', { range: range(0, 0, 3, 3), description: 'Totals' })])
    expect(check(f, moveAxisOps(f, 't0', 'col', 1, 1, 0).ops)).toEqual([
      'S!A1:D4 is protected (“Totals”): columns inside it were inserted, deleted or moved',
    ])
    const del = check(f, deleteAxisOps(f, 't0', 'col', 3, 1).ops)
    expect(del).toEqual([
      'S!A1:D4 is protected (“Totals”): the protection was changed',
      'S!A1:D4 is protected (“Totals”): columns inside it were inserted, deleted or moved; D4 changed',
    ])
  })
  test('row and column property changes inside the range', () => {
    const f = book([prot('r', { range: range(0, 0, 3, 3) })])
    expect(check(f, resizeAxisOps(f, 't0', 'row', [1], 50))).toEqual([
      'S!A1:D4 is protected: row sizes or visibility changed',
    ])
    expect(check(f, resizeAxisOps(f, 't0', 'col', [2], 50))).toEqual([
      'S!A1:D4 is protected: column sizes or visibility changed',
    ])
    expect(check(f, resizeAxisOps(f, 't0', 'col', [5], 50))).toEqual([])
  })
  test('many changed cells are summarised; style or note changes on formulas are not automatic', () => {
    const f = book([prot('r', { range: range(0, 0, 3, 3) })])
    const ops = setValuesOps(
      f,
      't0',
      [0, 1, 2, 3, 4].map((i) => ({ r: i % 4, c: Math.floor(i / 4), raw: 'v' + i })),
    )
    expect(check(f, ops)).toEqual(['S!A1:D4 is protected: A1, A2, A3 and 2 more changed'])
    const g = book([prot('r', { range: range(0, 0, 3, 3) })])
    const k = keyOf(g.tabs[0], 'B2')
    expect(
      check(g, [{ t: 'set', p: ['tabs', 't0', 'cells', k], v: { v: '=A1*2', note: 'hi' } }]),
    ).toEqual(['S!A1:D4 is protected: B2 changed'])
  })
  test('stale protections are skipped; merges added or removed around the range count', () => {
    const stale = book([prot('s', { range: { ...range(0, 0, 0, 0), r1: 'gone' } })])
    expect(check(stale, setValuesOps(stale, 't0', [{ r: 0, c: 0, raw: '9' }]))).toEqual([])
    const f = book([prot('r', { range: range(0, 0, 1, 1) })])
    f.tabs[0].merges.push(
      { id: 'far', ...range(8, 0, 9, 0) },
      { id: 'broken', ...range(0, 0, 0, 1), c1: 'gone' },
    )
    const add: Op = {
      t: 'ins',
      p: ['tabs', 't0', 'merges'],
      v: { id: 'new', ...range(1, 1, 2, 2) },
      after: null,
    }
    expect(check(f, [add])).toEqual(['S!A1:B2 is protected: merged cells changed'])
    const addFar: Op = {
      t: 'ins',
      p: ['tabs', 't0', 'merges'],
      v: { id: 'n2', ...range(5, 5, 6, 5) },
      after: null,
    }
    expect(check(f, [addFar])).toEqual([])
    // Removing a merge whose anchors no longer resolve counts as touching (cannot prove otherwise).
    expect(check(f, [{ t: 'del', p: ['tabs', 't0', 'merges'], id: 'broken' }])).toEqual([
      'S!A1:B2 is protected: merged cells changed',
    ])
    expect(check(f, [{ t: 'del', p: ['tabs', 't0', 'merges'], id: 'far' }])).toEqual([])
  })
  test('ranges whose anchors were deleted in "before" are described generically when removed', () => {
    const f = book([prot('s', { range: { ...range(0, 0, 0, 0), r0: 'gone' } })])
    expect(check(f, [{ t: 'del', p: ['tabs', 't0', 'protected'], id: 's' }])).toEqual([
      'A range on “S” is protected: the protection was removed',
    ])
  })
})

describe('protectedViolations: automatic rewrites', () => {
  test('inserting rows/columns elsewhere and renaming or deleting other tabs rewrite formulas', () => {
    const f = book([prot('tab')])
    // Inserting rows on the other tab rewrites C3 (=Other!A1 → =Other!A2) automatically.
    expect(check(f, insertAxisOps(f, 't1', 'row', 0, 1).ops)).toEqual([])
    expect(check(f, insertAxisOps(f, 't1', 'col', 0, 1).ops)).toEqual([])
    expect(check(f, renameTabOps(f, 't1', 'Renamed').ops)).toEqual([])
    expect(check(f, deleteTabOps(f, 't1').ops)).toEqual([])
  })
  test('a hand-written formula edit is not automatic', () => {
    const f = book([prot('tab')])
    const k = keyOf(f.tabs[0], 'C3')
    const ops = [
      ...insertAxisOps(f, 't1', 'row', 0, 1).ops,
      { t: 'set', p: ['tabs', 't0', 'cells', k], v: { v: '=Other!A9' } } as Op,
    ]
    expect(check(f, ops)).toEqual(['The tab “S” is protected: C3 changed'])
  })
})

describe('protectedViolations: whole tabs', () => {
  test('tab settings, other people’s filter views and own filter views', () => {
    const f = book([prot('tab')])
    f.tabs[0].filterViews.push(
      { id: 'mine', name: 'm', owner: 'u2', range: range(0, 0, 1, 1), criteria: {} },
      { id: 'theirs', name: 't', owner: 'u9', range: range(0, 0, 1, 1), criteria: {} },
    )
    expect(check(f, [{ t: 'set', p: ['tabs', 't0', 'frozen'], v: { rows: 1, cols: 0 } }])).toEqual([
      'The tab “S” is protected: tab settings were changed',
    ])
    expect(
      check(f, [{ t: 'set', p: ['tabs', 't0', 'filterViews', 'mine', 'name'], v: 'renamed' }]),
    ).toEqual([])
    expect(check(f, [{ t: 'del', p: ['tabs', 't0', 'filterViews'], id: 'theirs' }])).toEqual([
      'The tab “S” is protected: another person’s filter view was changed',
    ])
  })
  test('cells keyed by unknown axes are labelled generically', () => {
    const f = book([prot('tab')])
    expect(check(f, [{ t: 'set', p: ['tabs', 't0', 'cells', 'ghost:t0c0'], v: { v: '1' } }])).toEqual([
      'The tab “S” is protected: a cell changed',
    ])
  })
  test('warning-only protections cannot be removed by others but do not block edits', () => {
    const f = book([prot('w', { warningOnly: true, range: range(0, 0, 1, 1) })])
    expect(check(f, setValuesOps(f, 't0', [{ r: 0, c: 0, raw: '2' }]))).toEqual([])
    expect(check(f, [{ t: 'set', p: ['tabs', 't0', 'protected', 'w', 'description'], v: 'x' }])).toEqual(
      ['S!A1:B2 is protected: the protection was changed'],
    )
    // Deleting the tab with only a warning protection is allowed.
    expect(check(f, deleteTabOps(f, 't0').ops)).toEqual([])
  })
})
