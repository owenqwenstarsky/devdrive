import { describe, expect, test } from 'vitest'
import { tokenize, parseRefToken } from './lexer'
import {
  callAtCaret,
  canPickReference,
  formulaRefs,
  refAtCaret,
  rewriteMoved,
  shiftFormula,
  wordAtCaret,
} from './references'

describe('lexer', () => {
  test.each([
    'SUM(A1:B2, \'My Tab\'!$C$3, Sheet2!A:A, 1:3) & "x""y"',
    'LOG10(5)+rate*2%<>TRUE',
    '  IF( A1 >= 2 , {1,2;3,4} , #N/A )',
    '"unterminated',
  ])('lossless: %s', (f) =>
    expect(
      tokenize(f)
        .map((t) => t.text)
        .join(''),
    ).toBe(f),
  )

  test('distinguishes references, functions and names', () => {
    const types = tokenize("LOG10(A1)+TAX_RATE+AA10+'Q1 data'!B2:C3+$A:$B+3:5")
      .filter((t) => t.type !== 'op' && t.type !== 'lparen' && t.type !== 'rparen')
      .map((t) => t.type + ' ' + t.text)
    expect(types).toEqual([
      'func LOG10',
      'ref A1',
      'name TAX_RATE',
      'ref AA10',
      "ref 'Q1 data'!B2:C3",
      'ref $A:$B',
      'ref 3:5',
    ])
    expect(parseRefToken("'It''s'!A1")).toMatchObject({ sheet: "It's", kind: 'cell', a: { r: 0, c: 0 } })
  })
})

describe('fill and copy adjust references', () => {
  test.each([
    ['=A1', 1, 0, '=A2'],
    ['=A1', 0, 1, '=B1'],
    ['=$A1', 3, 3, '=$A4'],
    ['=A$1', 3, 3, '=D$1'],
    ['=$A$1', 3, 3, '=$A$1'],
    ['=SUM(A1:B2)*$C$1', 1, 1, '=SUM(B2:C3)*$C$1'],
    ['=SUM(A:A)', 5, 1, '=SUM(B:B)'],
    ['=SUM(2:2)', 1, 5, '=SUM(3:3)'],
    ['=Z1', 0, 1, '=AA1'],
    ['=Tax!B2*"A1"', 1, 0, '=Tax!B3*"A1"'],
    ['=A1', -1, 0, '=#REF!'],
    ['plain A1', 1, 1, 'plain A1'],
  ])('%s shifted by (%i, %i) → %s', (f, dr, dc, out) =>
    expect(shiftFormula(f as string, dr as number, dc as number)).toBe(out),
  )

  test('mixed-reference tax formula filled across a block', () => {
    // =$B2*C$1: price column fixed, rate row fixed.
    const grid = [0, 1, 2].map((dr) => [0, 1].map((dc) => shiftFormula('=$B2*C$1', dr, dc)))
    expect(grid).toEqual([
      ['=$B2*C$1', '=$B2*D$1'],
      ['=$B3*C$1', '=$B3*D$1'],
      ['=$B4*C$1', '=$B4*D$1'],
    ])
  })
})

describe('cut and paste moves references', () => {
  const ctx = {
    selfTab: 'a',
    tabIdByName: (n: string) => ({ one: 'a', two: 'b' })[n.toLowerCase()],
    tabNameById: (id: string) => ({ a: 'One', b: 'Two' })[id],
  }
  test('within a tab and to another tab', () => {
    const from = { tab: 'a', rect: { r0: 0, c0: 0, r1: 1, c1: 1 } }
    expect(rewriteMoved('=A1+B2+C3+SUM(A1:B2)+SUM(A1:C3)', ctx, from, { tab: 'a', r: 4, c: 4 })).toBe(
      '=E5+F6+C3+SUM(E5:F6)+SUM(A1:C3)',
    )
    expect(rewriteMoved('=A1+$B$2', ctx, from, { tab: 'b', r: 0, c: 2 })).toBe('=Two!C1+Two!$D$2')
    expect(
      rewriteMoved(
        '=Two!A1',
        { ...ctx, selfTab: 'a' },
        { tab: 'b', rect: from.rect },
        { tab: 'a', r: 2, c: 0 },
      ),
    ).toBe('=A3')
  })
})

describe('editing helpers', () => {
  test('formulaRefs lists references with offsets', () => {
    const refs = formulaRefs("=SUM(A1:B2)+'My Tab'!C3+Rate", { rows: 100, cols: 26 })
    expect(refs.map((r) => [r.text, r.start, r.end, r.sheet, r.name])).toEqual([
      ['A1:B2', 5, 10, undefined, undefined],
      ["'My Tab'!C3", 12, 23, 'My Tab', undefined],
      ['Rate', 24, 28, undefined, 'Rate'],
    ])
    expect(refs[0].rect).toEqual({ r0: 0, c0: 0, r1: 1, c1: 1 })
    expect(formulaRefs('=A:A', { rows: 50, cols: 26 })[0]).toMatchObject({
      whole: 'cols',
      rect: { r0: 0, r1: 49 },
    })
  })
  test('reference picking positions', () => {
    expect(canPickReference('=', 1)).toBe(true)
    expect(canPickReference('=SUM(', 5)).toBe(true)
    expect(canPickReference('=SUM(A1,', 8)).toBe(true)
    expect(canPickReference('=A1+', 4)).toBe(true)
    expect(canPickReference('=SUM(A1', 7)).toBe(true) // replace the ref being picked
    expect(canPickReference('=SUM(A1)', 8)).toBe(false)
    expect(canPickReference('=12', 3)).toBe(false)
    expect(canPickReference('="ab', 4)).toBe(false)
    expect(canPickReference('hello', 2)).toBe(false)
    expect(refAtCaret('=SUM(A1:B2)', 8)?.text).toBe('A1:B2')
  })
  test('argument hints and autocomplete words', () => {
    expect(callAtCaret('=IF(A1>2, SUM(1,', 16)).toEqual({ name: 'SUM', argIndex: 1 })
    expect(callAtCaret('=IF(A1>2, SUM(1,2), ', 20)).toEqual({ name: 'IF', argIndex: 2 })
    expect(callAtCaret('=1+2', 4)).toBeNull()
    expect(wordAtCaret('=1+vlo', 6)).toEqual({ text: 'vlo', start: 3, end: 6 })
    expect(wordAtCaret('="vlo', 5)).toBeNull()
    expect(wordAtCaret('=Sheet1!A', 9)).toBeNull()
  })
})
