// Evaluation-time values and helpers shared by the evaluator and the function library.
import {
  CalcError,
  compareValues,
  err,
  isError,
  isMatrix,
  parseLiteral,
  toBoolean,
  toNumber,
  toText,
  valuesEqual,
  type Matrix,
  type Scalar,
  type Value,
} from './values'

/** A rectangular reference into a tab (zero-based, inclusive), evaluated lazily. */
export class RefValue {
  constructor(
    readonly tab: string,
    readonly r0: number,
    readonly c0: number,
    readonly r1: number,
    readonly c1: number,
  ) {}
  get rows() {
    return this.r1 - this.r0 + 1
  }
  get cols() {
    return this.c1 - this.c0 + 1
  }
  get area() {
    return this.rows * this.cols
  }
}
export type EvalValue = Scalar | Matrix | RefValue

/** Thrown (not returned) when the recalculation time budget is exhausted. */
export class CalcAbort extends Error {}

export interface EvalContext {
  /** Tab ID, row and column of the cell being evaluated. */
  tab: string
  r: number
  c: number
  /** Tab ID for a sheet name (case-insensitive). */
  sheet(name: string): string | undefined
  /** Named range as a reference. */
  name(name: string): RefValue | undefined
  cell(tab: string, r: number, c: number): Scalar
  bounds(tab: string): { rows: number; cols: number }
  /** Non-blank cells of a reference in row-major order. */
  each(ref: RefValue, fn: (v: Scalar, r: number, c: number) => void): void
  /** A1 label of a position, qualified when on another tab. */
  label(tab: string, r: number, c: number): string
  maxCells: number
  now(): Date
  /** Account for work; throws CalcAbort when over the time budget. */
  tick(n?: number): void
}

export const fail = (code: CalcError['code'], detail?: string): never => {
  throw new CalcError(code, detail)
}

export function dims(v: EvalValue): [number, number] {
  if (v instanceof RefValue) return [v.rows, v.cols]
  if (isMatrix(v)) return [v.length, v[0]?.length ?? 0]
  return [1, 1]
}
export const isMulti = (v: EvalValue | undefined) => {
  if (v === undefined) return false
  const [r, c] = dims(v)
  return r * c > 1
}

/** Scalar for a value in a scalar position: 1×1 refs/arrays unwrap; larger refs use implicit intersection. */
export function scalarOf(v: EvalValue, ctx: EvalContext): Scalar {
  if (v instanceof RefValue) {
    if (v.area === 1) return ctx.cell(v.tab, v.r0, v.c0)
    if (v.cols === 1 && ctx.tab === v.tab && ctx.r >= v.r0 && ctx.r <= v.r1)
      return ctx.cell(v.tab, ctx.r, v.c0)
    if (v.rows === 1 && ctx.tab === v.tab && ctx.c >= v.c0 && ctx.c <= v.c1)
      return ctx.cell(v.tab, v.r0, ctx.c)
    return err('#VALUE!', 'Expected a single cell but got a range of ' + v.area + ' cells.')
  }
  if (isMatrix(v)) return v[0][0]
  return v
}

/** Materialize as a matrix (bounded by ctx.maxCells). */
export function toMatrix(v: EvalValue, ctx: EvalContext): Matrix {
  if (v instanceof RefValue) {
    if (v.area > ctx.maxCells)
      fail(
        '#NUM!',
        'The range has ' +
          v.area.toLocaleString('en-US') +
          ' cells; the limit is ' +
          ctx.maxCells.toLocaleString('en-US') +
          '.',
      )
    ctx.tick(v.area >> 4)
    const m: Matrix = new Array(v.rows)
    for (let r = 0; r < v.rows; r++) m[r] = new Array(v.cols).fill(null)
    ctx.each(v, (x, r, c) => {
      m[r - v.r0][c - v.c0] = x
    })
    return m
  }
  if (isMatrix(v)) return v
  return [[v]]
}

/** Final cell value: refs unwrap to a scalar (1×1) or a matrix; 1×1 matrices unwrap. */
export function toValue(v: EvalValue, ctx: EvalContext): Value {
  if (v instanceof RefValue) {
    if (v.area === 1) return ctx.cell(v.tab, v.r0, v.c0)
    return toMatrix(v, ctx)
  }
  if (isMatrix(v) && v.length === 1 && v[0].length === 1) return v[0][0]
  return v
}

/** Visit every value of an argument (refs: non-blank cells only; arrays: every element). */
export function eachValue(v: EvalValue, ctx: EvalContext, fn: (x: Scalar, direct: boolean) => void) {
  if (v instanceof RefValue) ctx.each(v, (x) => fn(x, false))
  else if (isMatrix(v)) {
    for (const row of v) for (const x of row) fn(x, false)
  } else fn(v, true)
}

/**
 * Numbers for aggregates (SUM, AVERAGE, ...): in references and arrays only numbers count (text,
 * booleans and blanks are ignored); direct arguments coerce (TRUE → 1, "3" → 3, "x" → #VALUE!).
 * The first error encountered is thrown.
 */
export function collectNumbers(args: EvalValue[], ctx: EvalContext): number[] {
  const out: number[] = []
  for (const a of args) {
    eachValue(a, ctx, (x, direct) => {
      if (typeof x === 'number') out.push(x)
      else if (isError(x)) throw x
      else if (direct && x !== null) {
        const n = toNumber(x)
        if (isError(n)) throw n
        out.push(n)
      }
    })
  }
  return out
}

export function num(x: Scalar | undefined, fallback?: number): number {
  if (x === undefined) {
    if (fallback === undefined) fail('#VALUE!', 'A required number is missing.')
    return fallback!
  }
  const n = toNumber(x)
  if (isError(n)) throw n
  return n
}
export function text(x: Scalar | undefined, fallback = ''): string {
  if (x === undefined) return fallback
  const t = toText(x)
  if (isError(t)) throw t
  return t
}
export function bool(x: Scalar | undefined, fallback = false): boolean {
  if (x === undefined) return fallback
  const b = toBoolean(x)
  if (isError(b)) throw b
  return b
}
export function int(x: Scalar | undefined, fallback?: number) {
  return Math.trunc(num(x, fallback))
}

/** Run fn, converting a thrown CalcError into the returned value. */
export function guard<T>(fn: () => T): T | CalcError {
  try {
    return fn()
  } catch (e) {
    if (e instanceof CalcError) return e
    throw e
  }
}

/**
 * Apply a scalar function elementwise. Scalars and 1×1 values pass through; arrays/ranges broadcast
 * (a dimension of 1 repeats); positions outside a smaller operand produce #N/A. `undefined` marks an
 * omitted optional argument.
 */
export function lift(
  args: (EvalValue | undefined)[],
  ctx: EvalContext,
  fn: (xs: (Scalar | undefined)[]) => Scalar,
): Value {
  if (!args.some(isMulti)) {
    const xs = args.map((a) => (a === undefined ? undefined : scalarOf(a, ctx)))
    return guard(() => fn(xs))
  }
  const mats = args.map((a) => (a === undefined ? undefined : toMatrix(a, ctx)))
  let rows = 1,
    cols = 1
  for (const m of mats)
    if (m) {
      rows = Math.max(rows, m.length)
      cols = Math.max(cols, m[0].length)
    }
  if (rows * cols > ctx.maxCells) fail('#NUM!', 'The array result is too large.')
  const out: Matrix = []
  for (let r = 0; r < rows; r++) {
    const row: Scalar[] = []
    for (let c = 0; c < cols; c++) {
      const xs = mats.map((m) => {
        if (!m) return undefined
        const rr = m.length === 1 ? 0 : r,
          cc = m[0].length === 1 ? 0 : c
        return rr < m.length && cc < m[0].length
          ? m[rr][cc]
          : err('#N/A', 'The arrays have different sizes.')
      })
      row.push(guard(() => fn(xs)))
    }
    out.push(row)
    ctx.tick(cols)
  }
  return out
}

/* ───────────── Criteria (SUMIF, COUNTIF, ...) and wildcards ───────────── */

/** Regex for a wildcard pattern: * any run, ? one character, ~ escapes. Case-insensitive, whole string. */
export function wildcard(pattern: string): RegExp {
  let src = ''
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '~' && i + 1 < pattern.length) src += escapeRe(pattern[++i])
    else if (ch === '*') src += '[\\s\\S]*'
    else if (ch === '?') src += '[\\s\\S]'
    else src += escapeRe(ch)
  }
  return new RegExp('^' + src + '$', 'i')
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const hasWildcard = (s: string) => /(^|[^~])[*?]/.test(s)

/** Predicate for a criterion: 5, TRUE, "apple", ">10", "<>x", "a*", "=" (blank), "<>" (non-blank). */
export function criterion(crit: Scalar): (v: Scalar) => boolean {
  if (isError(crit)) return (v) => isError(v) && v.code === crit.code
  if (typeof crit === 'number') return (v) => typeof v === 'number' && valuesEqual(v, crit)
  if (typeof crit === 'boolean') return (v) => v === crit
  const s = crit === null ? '' : crit
  const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(s)!
  const op = m[1] ?? '='
  const rest = m[2]
  const lit = parseLiteral(rest)
  const numeric = typeof lit.value === 'number' && rest.trim() !== ''
  const blank = (v: Scalar) => v === null || v === ''
  if (rest === '') {
    if (op === '=') return blank
    if (op === '<>') return (v) => !blank(v)
  }
  if (numeric) {
    const n = lit.value as number
    const cmp = (v: Scalar) => {
      if (typeof v !== 'number') return null
      return compareValues(v, n)
    }
    switch (op) {
      case '=':
        return (v) => cmp(v) === 0
      case '<>':
        return (v) => cmp(v) !== 0
      case '<':
        return (v) => (cmp(v) ?? 0) < 0 && typeof v === 'number'
      case '<=':
        return (v) => typeof v === 'number' && cmp(v)! <= 0
      case '>':
        return (v) => typeof v === 'number' && cmp(v)! > 0
      case '>=':
        return (v) => typeof v === 'number' && cmp(v)! >= 0
    }
  }
  if (typeof lit.value === 'boolean') {
    const b = lit.value
    if (op === '=') return (v) => v === b
    if (op === '<>') return (v) => v !== b
  }
  if (op === '=' || op === '<>') {
    const re = hasWildcard(rest) ? wildcard(rest) : null
    const lower = rest.toLowerCase()
    const eq = (v: Scalar) => {
      if (typeof v !== 'string') return false
      return re ? re.test(v) : v.toLowerCase() === lower
    }
    return op === '=' ? eq : (v) => !eq(v)
  }
  return (v) => {
    if (typeof v !== 'string') return false
    const c = compareValues(v, rest)
    return op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0
  }
}

/** Lookup equality honoring wildcards in a text key (exact-match lookups). */
export function matcher(key: Scalar, wild = true): (v: Scalar) => boolean {
  if (typeof key === 'string' && wild && hasWildcard(key)) {
    const re = wildcard(key)
    return (v) => typeof v === 'string' && re.test(v)
  }
  return (v) => {
    if (v === null) return key === null || key === ''
    if (typeof key !== typeof v) return false
    return valuesEqual(v, key)
  }
}

/** Resize a reference anchored at its top-left to rows × cols (SUMIF's sum_range rule). */
export function resizeRef(v: EvalValue, rows: number, cols: number, ctx: EvalContext): Matrix {
  if (v instanceof RefValue)
    return toMatrix(new RefValue(v.tab, v.r0, v.c0, v.r0 + rows - 1, v.c0 + cols - 1), ctx)
  const m = toMatrix(v, ctx)
  if (m.length !== rows || m[0].length !== cols) fail('#VALUE!', 'The ranges must be the same size.')
  return m
}

export const flatten = (m: Matrix): Scalar[] => {
  const out: Scalar[] = []
  for (const row of m) for (const x of row) out.push(x)
  return out
}
export function transpose(m: Matrix): Matrix {
  const out: Matrix = []
  for (let c = 0; c < m[0].length; c++) out.push(m.map((row) => row[c]))
  return out
}
