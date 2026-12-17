import { describe, expect, test, vi } from 'vitest'
import {
  bool,
  collectNumbers,
  criterion,
  dims,
  eachValue,
  fail,
  flatten,
  guard,
  hasWildcard,
  int,
  isMulti,
  lift,
  matcher,
  num,
  RefValue,
  resizeRef,
  scalarOf,
  text,
  toMatrix,
  toValue,
  transpose,
  wildcard,
  type EvalContext,
} from './runtime'
import { CalcError, err, type Scalar } from './values'

/** A 5×5 grid on tab "t" where cell (r, c) = r*10 + c, except row 4 which is blank. */
function ctxAt(r = 0, c = 0, maxCells = 1000): EvalContext {
  const cell = (_tab: string, rr: number, cc: number): Scalar => (rr === 4 ? null : rr * 10 + cc)
  return {
    tab: 't',
    r,
    c,
    sheet: () => undefined,
    name: () => undefined,
    cell,
    bounds: () => ({ rows: 5, cols: 5 }),
    each: (ref, fn) => {
      for (let rr = ref.r0; rr <= ref.r1; rr++)
        for (let cc = ref.c0; cc <= ref.c1; cc++) {
          const v = cell(ref.tab, rr, cc)
          if (v !== null) fn(v, rr, cc)
        }
    },
    label: () => 'A1',
    maxCells,
    now: () => new Date(0),
    tick: vi.fn(),
  }
}
const code = (v: unknown) => (v as CalcError).code

describe('shapes', () => {
  test('RefValue geometry and dims/isMulti', () => {
    const ref = new RefValue('t', 1, 1, 2, 3)
    expect([ref.rows, ref.cols, ref.area]).toEqual([2, 3, 6])
    expect(dims(ref)).toEqual([2, 3])
    expect(dims([[1, 2]])).toEqual([1, 2])
    expect(dims([] as never)).toEqual([0, 0])
    expect(dims(5)).toEqual([1, 1])
    expect(isMulti(undefined)).toBe(false)
    expect(isMulti(5)).toBe(false)
    expect(isMulti([[1], [2]])).toBe(true)
  })
  test('scalarOf: single cells, implicit intersection, errors', () => {
    expect(scalarOf(new RefValue('t', 2, 3, 2, 3), ctxAt())).toBe(23)
    // Column range: the row of the formula cell.
    expect(scalarOf(new RefValue('t', 0, 1, 3, 1), ctxAt(2, 4))).toBe(21)
    // Row range: the column of the formula cell.
    expect(scalarOf(new RefValue('t', 1, 0, 1, 3), ctxAt(4, 2))).toBe(12)
    // Outside the range, on another tab, or 2-D: #VALUE!.
    expect(code(scalarOf(new RefValue('t', 0, 1, 3, 1), ctxAt(4, 4)))).toBe('#VALUE!')
    expect(code(scalarOf(new RefValue('u', 0, 1, 3, 1), ctxAt(2, 4)))).toBe('#VALUE!')
    expect(code(scalarOf(new RefValue('t', 1, 0, 1, 3), ctxAt(4, 4)))).toBe('#VALUE!')
    expect(code(scalarOf(new RefValue('u', 1, 0, 1, 3), ctxAt(4, 2)))).toBe('#VALUE!')
    const two = scalarOf(new RefValue('t', 0, 0, 1, 1), ctxAt()) as CalcError
    expect(two.detail).toMatch(/range of 4 cells/)
    expect(scalarOf([[7, 8]], ctxAt())).toBe(7)
    expect(scalarOf('x', ctxAt())).toBe('x')
  })
  test('toMatrix fills blanks, enforces the cell limit and ticks', () => {
    const ctx = ctxAt(0, 0, 6)
    expect(toMatrix(new RefValue('t', 3, 0, 4, 1), ctx)).toEqual([
      [30, 31],
      [null, null],
    ])
    expect(ctx.tick).toHaveBeenCalled()
    const e = guard(() => toMatrix(new RefValue('t', 0, 0, 2, 2), ctx)) as CalcError
    expect(e.code).toBe('#NUM!')
    expect(e.detail).toMatch(/9 cells; the limit is 6/)
    expect(toMatrix([[1]], ctx)).toEqual([[1]])
    expect(toMatrix(true, ctx)).toEqual([[true]])
  })
  test('toValue unwraps single cells and 1×1 arrays', () => {
    const ctx = ctxAt()
    expect(toValue(new RefValue('t', 1, 1, 1, 1), ctx)).toBe(11)
    expect(toValue(new RefValue('t', 1, 1, 1, 2), ctx)).toEqual([[11, 12]])
    expect(toValue([[5]], ctx)).toBe(5)
    expect(toValue([[5, 6]], ctx)).toEqual([[5, 6]])
    expect(toValue('a', ctx)).toBe('a')
  })
  test('flatten and transpose', () => {
    expect(
      flatten([
        [1, 2],
        [3, 4],
      ]),
    ).toEqual([1, 2, 3, 4])
    expect(transpose([[1, 2, 3]])).toEqual([[1], [2], [3]])
  })
})

describe('argument helpers', () => {
  test('eachValue marks only direct scalars as direct', () => {
    const seen: [Scalar, boolean][] = []
    const ctx = ctxAt()
    eachValue(new RefValue('t', 3, 0, 4, 0), ctx, (x, d) => seen.push([x, d]))
    eachValue([[1, null]], ctx, (x, d) => seen.push([x, d]))
    eachValue('z', ctx, (x, d) => seen.push([x, d]))
    expect(seen).toEqual([
      [30, false],
      [1, false],
      [null, false],
      ['z', true],
    ])
  })
  test('collectNumbers ignores text/booleans in ranges but coerces direct arguments', () => {
    const ctx = ctxAt()
    expect(collectNumbers([[[1, 'x', true, null]], '3', true, null, 2], ctx)).toEqual([1, 3, 1, 2])
    expect(code(guard(() => collectNumbers(['abc'], ctx)))).toBe('#VALUE!')
    expect(code(guard(() => collectNumbers([[[1, err('#DIV/0!')]]], ctx)))).toBe('#DIV/0!')
  })
  test('num/text/bool/int with fallbacks and errors', () => {
    expect(num(undefined, 4)).toBe(4)
    expect(code(guard(() => num(undefined)))).toBe('#VALUE!')
    expect(num('2.5')).toBe(2.5)
    expect(code(guard(() => num('x')))).toBe('#VALUE!')
    expect(text(undefined, 'd')).toBe('d')
    expect(text(1.5)).toBe('1.5')
    expect(code(guard(() => text(err('#N/A'))))).toBe('#N/A')
    expect(bool(undefined, true)).toBe(true)
    expect(bool(1)).toBe(true)
    expect(code(guard(() => bool('maybe')))).toBe('#VALUE!')
    expect(int(-2.7)).toBe(-2)
    expect(int(undefined, 3.9)).toBe(3)
  })
  test('guard returns CalcErrors and rethrows anything else', () => {
    expect(code(guard(() => fail('#NUM!')))).toBe('#NUM!')
    expect(() =>
      guard(() => {
        throw new Error('boom')
      }),
    ).toThrow('boom')
  })
})

describe('lift', () => {
  const add = (xs: (Scalar | undefined)[]) => (xs[0] as number) + ((xs[1] as number | undefined) ?? 100)
  test('scalars call once; omitted arguments stay undefined', () => {
    const ctx = ctxAt()
    expect(lift([1, 2], ctx, add)).toBe(3)
    expect(lift([1, undefined], ctx, add)).toBe(101)
    expect(lift([new RefValue('t', 1, 1, 1, 1)], ctx, add)).toBe(111)
  })
  test('broadcasts a row against a column and pads mismatched sizes with #N/A', () => {
    const ctx = ctxAt()
    expect(lift([[[1, 2]], [[10], [20]]], ctx, add)).toEqual([
      [11, 12],
      [21, 22],
    ])
    const out = lift([[[1, 2, 3]], [[1, 2]]], ctx, (xs) =>
      xs[1] instanceof CalcError ? xs[1] : 0,
    ) as Scalar[][]
    expect(out[0].slice(0, 2)).toEqual([0, 0])
    expect(code(out[0][2])).toBe('#N/A')
    expect(lift([[[1, 2]], undefined], ctx, add)).toEqual([[101, 102]])
  })
  test('errors thrown by fn become cell values; oversized results fail', () => {
    const ctx = ctxAt(0, 0, 3)
    expect(lift([[[1, 2]]], ctx, () => fail('#DIV/0!'))).toEqual([[err('#DIV/0!'), err('#DIV/0!')]])
    expect(code(guard(() => lift([[[1, 2]], [[1], [2]]], ctx, add)))).toBe('#NUM!')
  })
})

describe('criteria and wildcards', () => {
  test('wildcard patterns', () => {
    expect(wildcard('a*c').test('ABBC')).toBe(true)
    expect(wildcard('a?c').test('abc')).toBe(true)
    expect(wildcard('a?c').test('ac')).toBe(false)
    expect(wildcard('~*').test('*')).toBe(true)
    expect(wildcard('~*').test('x')).toBe(false)
    expect(wildcard('a~').test('a~')).toBe(true)
    expect(wildcard('(1.0)').test('(1.0)')).toBe(true)
    expect(hasWildcard('a~*')).toBe(false)
    expect(hasWildcard('*a')).toBe(true)
  })
  const pick = (crit: Scalar, values: Scalar[]) => values.filter(criterion(crit))
  const vals: Scalar[] = [1, 5, 10, 'apple', 'Banana', '', null, true, false, err('#N/A')]
  test.each<[Scalar, Scalar[]]>([
    [5, [5]],
    [true, [true]],
    [err('#N/A'), [err('#N/A')]],
    ['=', ['', null]],
    [null, ['', null]],
    ['<>', [1, 5, 10, 'apple', 'Banana', true, false, err('#N/A')]],
    ['5', [5]],
    ['=5', [5]],
    ['<>5', [1, 10, 'apple', 'Banana', '', null, true, false, err('#N/A')]],
    ['<5', [1]],
    ['<=5', [1, 5]],
    ['>5', [10]],
    ['>=5', [5, 10]],
    ['TRUE', [true]],
    ['<>false', [1, 5, 10, 'apple', 'Banana', '', null, true, err('#N/A')]],
    ['apple', ['apple']],
    ['a*', ['apple']],
    ['<>b*', [1, 5, 10, 'apple', '', null, true, false, err('#N/A')]],
    ['>b', ['Banana']],
    ['>=banana', ['Banana']],
    ['<b', ['apple', '']],
    ['<=apple', ['apple', '']],
    ['>TRUE', []],
  ])('%j', (crit, expected) => expect(pick(crit, vals)).toEqual(expected))
  test('matcher: wildcard keys, blanks, type-strict equality', () => {
    expect(matcher('a*')('Abc')).toBe(true)
    expect(matcher('a*')(1)).toBe(false)
    expect(matcher('a*', false)('a*')).toBe(true)
    expect(matcher('a*', false)('abc')).toBe(false)
    expect(matcher('')(null)).toBe(true)
    expect(matcher(null)(null)).toBe(true)
    expect(matcher(0)(null)).toBe(false)
    expect(matcher(1)('1')).toBe(false)
    expect(matcher('X')('x')).toBe(true)
  })
  test('resizeRef anchors refs and checks array sizes', () => {
    const ctx = ctxAt()
    expect(resizeRef(new RefValue('t', 1, 1, 1, 1), 2, 2, ctx)).toEqual([
      [11, 12],
      [21, 22],
    ])
    expect(resizeRef([[1, 2]], 1, 2, ctx)).toEqual([[1, 2]])
    expect(code(guard(() => resizeRef([[1, 2]], 2, 1, ctx)))).toBe('#VALUE!')
    expect(code(guard(() => resizeRef([[1, 2]], 1, 3, ctx)))).toBe('#VALUE!')
  })
})
