import { describe, expect, test } from 'vitest'
import {
  callAtCaret,
  canPickReference,
  formulaRefs,
  refAtCaret,
  removeSheetRefs,
  renameSheetRefs,
  rewriteAxes,
  rewriteMoved,
  shiftFormula,
  wordAtCaret,
  type RewriteContext,
} from './references'

const ctx: RewriteContext & { tabNameById: (id: string) => string | undefined } = {
  selfTab: 't0',
  tabIdByName: (n) => ({ budget: 't0', notes: 't1', 'my tab': 't2' })[n.toLowerCase()],
  tabNameById: (id) => ({ t0: 'Budget', t1: 'Notes', t2: 'My tab' })[id],
}

describe('formulaRefs', () => {
  test('non-formulas have no references', () => {
    expect(formulaRefs('A1')).toEqual([])
    expect(formulaRefs('=')).toEqual([])
  })
  test('whole rows and columns use the given bounds', () => {
    const [rows, cols] = formulaRefs('=SUM(2:3)+SUM(B:C)', { rows: 10, cols: 5 })
    expect(rows).toMatchObject({ text: '2:3', whole: 'rows', rect: { r0: 1, c0: 0, r1: 2, c1: 4 } })
    expect(cols).toMatchObject({ text: 'B:C', whole: 'cols', rect: { r0: 0, c0: 1, r1: 9, c1: 2 } })
    expect(formulaRefs('=Rate*2')).toMatchObject([{ name: 'Rate', start: 1, end: 5 }])
  })
})

describe('shiftFormula', () => {
  test.each([
    ['=A1', 0, 0, '=A1'],
    ['=A1+$B$2', 1, 1, '=B2+$B$2'],
    ['=A$1+$A1', 2, 3, '=D$1+$A3'],
    ['=SUM(A:B)', 5, 1, '=SUM(B:C)'],
    ['=SUM($A:B)', 0, 1, '=SUM($A:C)'],
    ['=SUM(1:2)', 1, 9, '=SUM(2:3)'],
    ['=SUM($1:2)', 1, 0, '=SUM($1:3)'],
    ['=A1', -1, 0, '=#REF!'],
    ['=A1', 0, -1, '=#REF!'],
    ['="A1"', 1, 1, '="A1"'],
  ])('%s by (%i, %i) → %s', (f, dr, dc, out) => expect(shiftFormula(f, dr, dc)).toBe(out))
  test('limits cap the sheet size', () => {
    expect(shiftFormula('=A9', 1, 0, { rows: 10, cols: 5 })).toBe('=A10')
    expect(shiftFormula('=A10', 1, 0, { rows: 10, cols: 5 })).toBe('=#REF!')
    expect(shiftFormula('=E1', 0, 1, { rows: 10, cols: 5 })).toBe('=#REF!')
  })
  test('non-formulas are unchanged', () => expect(shiftFormula('A1', 1, 1)).toBe('A1'))
})

describe('rewriteAxes', () => {
  const deleteRow = (i: number) => ({
    tab: 't0',
    axis: 'row' as const,
    map: (x: number) => (x === i ? null : x > i ? x - 1 : x),
  })
  test('no changes, unknown tabs and other tabs leave the formula alone', () => {
    expect(rewriteAxes('=A5', ctx, [])).toBe('=A5')
    expect(rewriteAxes('=Nope!A5', ctx, [deleteRow(0)])).toBe('=Nope!A5')
    expect(rewriteAxes('=Notes!A5', ctx, [deleteRow(0)])).toBe('=Notes!A5')
    expect(rewriteAxes('=SUM(A:A)', ctx, [deleteRow(0)])).toBe('=SUM(A:A)')
  })
  test('cells follow or become #REF!', () => {
    expect(rewriteAxes('=A5+Budget!A1', ctx, [deleteRow(0)])).toBe('=A4+#REF!')
  })
  test('ranges shrink, keep their written orientation, or disappear', () => {
    expect(rewriteAxes('=SUM(A5:B1)', ctx, [deleteRow(0)])).toBe('=SUM(A4:B1)')
    expect(rewriteAxes('=SUM(A1:A1)', ctx, [deleteRow(0)])).toBe('=SUM(#REF!)')
    expect(rewriteAxes('=SUM(1:3)', ctx, [deleteRow(1)])).toBe('=SUM(1:2)')
    // A move that reverses the order of the ends keeps the range ascending.
    const reverse = { tab: 't0', axis: 'row' as const, map: (x: number) => 9 - x }
    expect(rewriteAxes('=SUM(A1:A3)', ctx, [reverse])).toBe('=SUM(A8:A10)')
    expect(rewriteAxes('=SUM(A3:A1)', ctx, [reverse])).toBe('=SUM(A10:A8)')
  })
})

describe('rewriteMoved', () => {
  const from = { tab: 't0', rect: { r0: 0, c0: 0, r1: 1, c1: 1 } }
  test('only references fully inside the moved block follow it', () => {
    expect(
      rewriteMoved('=A1+SUM(A1:B2)+A3+SUM(A1:A3)+SUM(A:A)', ctx, from, { tab: 't0', r: 4, c: 2 }),
    ).toBe('=C5+SUM(C5:D6)+A3+SUM(A1:A3)+SUM(A:A)')
    expect(rewriteMoved('=Notes!A1', ctx, from, { tab: 't0', r: 4, c: 2 })).toBe('=Notes!A1')
  })
  test('moving to another tab adds, drops or breaks the sheet prefix', () => {
    expect(rewriteMoved('=A1', ctx, from, { tab: 't2', r: 0, c: 0 })).toBe("='My tab'!A1")
    expect(rewriteMoved('=A1', ctx, from, { tab: 'gone', r: 0, c: 0 })).toBe('=#REF!')
    const other = { ...ctx, selfTab: 't2' }
    expect(rewriteMoved('=Budget!B2', other, from, { tab: 't2', r: 0, c: 0 })).toBe('=B2')
  })
})

describe('sheet renames and removals', () => {
  test('renameSheetRefs', () => {
    expect(renameSheetRefs('=A1+budget!A1:B2+Notes!1:2', 'Budget', 'Q1 plan')).toBe(
      "=A1+'Q1 plan'!A1:B2+Notes!1:2",
    )
  })
  test('removeSheetRefs', () => {
    expect(removeSheetRefs('=A1+Notes!A1+Budget!B:B', 'notes')).toBe('=A1+#REF!+Budget!B:B')
  })
})

describe('reference picking', () => {
  test.each([
    ['A1', 1, false],
    ['=A1', 0, false],
    ['=A1', 9, false],
    ['=A1', 3, true],
    ['=SUM(A1', 7, true],
    ['=A1+B1', 6, true],
    ['=SUM(A10', 7, false],
    ['=5%B1', 5, false],
    ['=SUM(', 5, true],
    ['=5%', 3, false],
    ['=5', 2, false],
    ['= ', 2, true],
    ['=SUM(A1 ', 8, false],
    ['=1% ', 4, false],
    ['=1+ ', 4, true],
  ])('%j at %i → %s', (f, caret, ok) => expect(canPickReference(f, caret)).toBe(ok))
  test('refAtCaret ignores names', () => {
    expect(refAtCaret('=A1+Rate', 2)?.text).toBe('A1')
    expect(refAtCaret('=A1+Rate', 6)).toBeUndefined()
  })
})

describe('callAtCaret', () => {
  test.each([
    ['SUM(1', 4, null],
    ['=SUM(1,IF(', 11, { name: 'IF', argIndex: 0 }],
    ['=SUM(1,IF(2),', 14, { name: 'SUM', argIndex: 2 }],
    ['=SUM(1,(2,', 11, { name: 'SUM', argIndex: 1 }],
    ['=(1,2', 5, null],
    ['=SUM("a,b")', 8, null],
    ['=SUM("a,b', 8, { name: 'SUM', argIndex: 0 }],
    ['=SUM(1)', 7, null],
  ])('%j at %i', (f, caret, out) => expect(callAtCaret(f, caret)).toEqual(out))
})

describe('wordAtCaret', () => {
  test.each([
    ['su', 2, null],
    ['=su', 3, { text: 'su', start: 1, end: 3 }],
    ['=SUM(ab+1', 7, { text: 'ab', start: 5, end: 7 }],
    ['="sum"', 4, null],
    ['="sum', 5, null],
    ['="a"&su', 7, { text: 'su', start: 5, end: 7 }],
    ['=Notes!ab', 9, null],
    ['=$ab', 4, null],
    ["='ab", 4, null],
    ['=12', 3, null],
    ['=1+', 3, null],
  ])('%j at %i', (f, caret, out) => expect(wordAtCaret(f, caret)).toEqual(out))
})
