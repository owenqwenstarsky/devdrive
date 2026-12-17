// Function registry: metadata for autocomplete, argument hints and the generated compatibility table
// (FUNCTIONS.md), plus the implementations. Each function's `examples` are its tested behaviors —
// functions.test.ts evaluates every one of them.
import { formatPattern } from '../format'
import type { Node } from './parser'
import {
  bool,
  collectNumbers,
  criterion,
  dims,
  eachValue,
  fail,
  flatten,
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
  transpose,
  wildcard,
  type EvalContext,
  type EvalValue,
} from './runtime'
import {
  CalcError,
  compareValues,
  dateSerial,
  displayScalar,
  err,
  isError,
  isMatrix,
  parseDateText,
  parseLiteral,
  roundSig,
  serialFromDate,
  serialParts,
  sortCompare,
  timeFraction,
  toBoolean,
  type Matrix,
  type Scalar,
  type Value,
} from './values'

export type FunctionCategory =
  'Math' | 'Logical' | 'Lookup' | 'Text' | 'Date' | 'Array' | 'Financial' | 'Statistical' | 'Info'
export type FunctionArg = { name: string; description: string; optional?: boolean; repeat?: boolean }
export type FunctionSpec = {
  name: string
  category: FunctionCategory
  /** e.g. "SUMIF(range, criterion, [sum_range])" */
  syntax: string
  description: string
  args: FunctionArg[]
  /** Tested behaviors: [formula, expected display] pairs run by functions.test.ts and listed in FUNCTIONS.md. */
  examples: [string, string][]
  /** Compatibility notes versus Google Sheets / Excel. */
  notes?: string
}

/** Arguments handed to an implementation. Evaluation is lazy (IF evaluates one branch). */
export type Args = {
  n: number
  ctx: EvalContext
  node: (i: number) => Node
  /** Present and not an omitted (empty) argument. */
  has: (i: number) => boolean
  get: (i: number) => EvalValue
}
export type FunctionDef = FunctionSpec & {
  min: number
  max: number
  volatile?: boolean
  impl: (a: Args) => EvalValue
}

const ARG_HELP: Record<string, string> = {
  value: 'A number, cell or range.',
  value1: 'A number, cell or range.',
  value2: 'More numbers, cells or ranges.',
  range: 'The cells to check.',
  criterion: 'Condition such as 5, ">10", "<>done" or "a*".',
  criterion1: 'Condition for the first range.',
  criterion2: 'Condition for the next range.',
  criteria_range1: 'First range to test.',
  criteria_range2: 'Next range to test.',
  sum_range: 'Cells to add (defaults to range).',
  average_range: 'Cells to average (defaults to range).',
  logical_test: 'A condition that is TRUE or FALSE.',
  value_if_true: 'Result when the condition is TRUE.',
  value_if_false: 'Result when the condition is FALSE.',
  search_key: 'The value to look for.',
  index: 'Column (or row) number to return, starting at 1.',
  is_sorted: 'TRUE (default) for an approximate match in sorted data, FALSE for an exact match.',
  text: 'Text or a cell holding text.',
  num_chars: 'Number of characters.',
  number: 'A number.',
  places: 'Number of decimal places.',
  date: 'A date or date serial number.',
  start_date: 'The first date.',
  end_date: 'The last date.',
  months: 'Months to add (negative to subtract).',
  rate: 'Interest rate per period.',
  nper: 'Number of payment periods.',
  pmt: 'Payment each period.',
  pv: 'Present value.',
  fv: 'Future value (default 0).',
  type: '0 = payments at period end (default), 1 = at start.',
  k: 'Position from the largest (or smallest), starting at 1.',
  array: 'A range or array.',
}

function parseSyntax(syntax: string): { args: FunctionArg[]; min: number; max: number } {
  const inner = syntax.slice(syntax.indexOf('(') + 1, syntax.lastIndexOf(')')).trim()
  const args: FunctionArg[] = []
  let inBracket = false,
    repeat = false
  if (inner) {
    for (let raw of inner.split(',')) {
      raw = raw.trim()
      const opens = raw.startsWith('[')
      if (opens) inBracket = true
      const closes = raw.endsWith(']')
      const name = raw.replace(/[[\]]/g, '').trim()
      if (name === '...') repeat = true
      else
        args.push({
          name,
          description:
            ARG_HELP[name] ?? ARG_HELP[name.replace(/\d+$/, '')] ?? name.replace(/_/g, ' ') + '.',
          optional: inBracket || undefined,
        })
      if (closes) inBracket = false
    }
  }
  if (repeat && args.length) args[args.length - 1].repeat = true
  const min = args.filter((a) => !a.optional).length
  return { args, min, max: repeat ? 255 : args.length }
}

const defs = new Map<string, FunctionDef>()
function def(
  category: FunctionCategory,
  syntax: string,
  description: string,
  impl: (a: Args) => EvalValue,
  examples: [string, string][],
  extra: { notes?: string; volatile?: boolean } = {},
) {
  const name = syntax.slice(0, syntax.indexOf('('))
  const { args, min, max } = parseSyntax(syntax)
  defs.set(name, { name, category, syntax, description, args, examples, min, max, impl, ...extra })
}
function alias(name: string, target: string, examples: [string, string][] = []) {
  const t = defs.get(target)!
  defs.set(name, {
    ...t,
    name,
    syntax: name + t.syntax.slice(t.name.length),
    examples,
    notes: 'Same as ' + target + '.' + (t.notes ? ' ' + t.notes : ''),
  })
}

/* ───────────── Helpers ───────────── */

/** Scalar function lifted over arrays; error arguments propagate unless `errors` is set. */
function S(fn: (...xs: (Scalar | undefined)[]) => Scalar, errors = false) {
  return (a: Args): EvalValue => {
    const vals: (EvalValue | undefined)[] = []
    for (let i = 0; i < a.n; i++) vals.push(a.has(i) ? a.get(i) : undefined)
    return lift(vals, a.ctx, (xs) => {
      if (!errors) for (const x of xs) if (isError(x)) return x
      return fn(...xs)
    })
  }
}
const all = (a: Args) => Array.from({ length: a.n }, (_, i) => a.get(i))
const nums = (a: Args, from = 0) => collectNumbers(all(a).slice(from), a.ctx)
const scalar = (a: Args, i: number) => scalarOf(a.get(i), a.ctx)
const opt = (a: Args, i: number) => (a.has(i) ? scalar(a, i) : undefined)
const finite = (n: number) =>
  Number.isFinite(n) ? n : fail('#NUM!', 'The result is too large or not a number.')

/** Round half away from zero at `places` decimals, correcting binary representation error. */
function roundTo(n: number, places: number, mode: 'round' | 'up' | 'down') {
  const f = Math.pow(10, places)
  const x = roundSig(Math.abs(n) * f, 15)
  const r = mode === 'round' ? Math.round(x) : mode === 'up' ? Math.ceil(x) : Math.floor(x)
  return (Math.sign(n) * r) / f
}

/** A one-dimensional lookup vector from a range or array. */
function vector(v: EvalValue, ctx: EvalContext, fn: string): { values: Scalar[]; vertical: boolean } {
  const m = toMatrix(v, ctx)
  if (m[0].length === 1) return { values: m.map((r) => r[0]), vertical: true }
  if (m.length === 1) return { values: m[0], vertical: false }
  return fail('#VALUE!', fn + ' needs a single row or column to search.')
}

/** Approximate match: last position whose value is <= key (same type), assuming ascending order. */
function approxAscending(values: Scalar[], key: Scalar) {
  let best = -1
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    if (v === null || typeof v !== typeof key) continue
    if (compareValues(v, key) <= 0) best = i
    else break
  }
  return best
}

function notFound(fn: string, key: Scalar) {
  return err(
    '#N/A',
    fn + ' did not find ' + (typeof key === 'string' ? '“' + key + '”' : displayScalar(key)) + '.',
  )
}

/** Pairs of (range, criterion) to a predicate per position. */
function criteriaMask(a: Args, from: number, rows: number, cols: number): boolean[] {
  const mask = new Array(rows * cols).fill(true)
  for (let i = from; i + 1 < a.n; i += 2) {
    const m = resizeOrCheck(a.get(i), rows, cols, a.ctx)
    const test = criterion(scalar(a, i + 1))
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) if (!test(m[r][c])) mask[r * cols + c] = false
  }
  return mask
}
function resizeOrCheck(v: EvalValue, rows: number, cols: number, ctx: EvalContext) {
  const [r, c] = dims(v)
  if (r !== rows || c !== cols)
    fail('#VALUE!', 'Every range must be the same size (' + rows + '×' + cols + ').')
  return toMatrix(v, ctx)
}

function stats(xs: number[]) {
  const n = xs.length
  const mean = xs.reduce((s, x) => s + x, 0) / n
  const ss = xs.reduce((s, x) => s + (x - mean) * (x - mean), 0)
  return { n, mean, ss }
}
function percentile(xs: number[], p: number) {
  if (!xs.length) fail('#NUM!', 'There are no numbers.')
  if (p < 0 || p > 1) fail('#NUM!', 'The percentile must be between 0 and 1.')
  const s = xs.slice().sort((x, y) => x - y)
  const h = (s.length - 1) * p
  const lo = Math.floor(h)
  return s[lo] + (h - lo) * ((s[Math.min(lo + 1, s.length - 1)] ?? s[lo]) - s[lo])
}

function dateOf(x: Scalar | undefined): number {
  const n = Math.floor(num(x))
  if (n < 0) fail('#NUM!', 'Dates before 1899-12-30 are not supported.')
  return n
}
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()

function serialFromParts(y: number, m: number, d: number) {
  return dateSerial(y, m, d)
}

/** Key for UNIQUE/duplicate detection (case-insensitive text, 15-digit numbers). */
function valueKey(v: Scalar) {
  if (v === null) return 'b'
  if (typeof v === 'number') return 'n' + roundSig(v)
  if (typeof v === 'string') return 's' + v.toLowerCase()
  if (typeof v === 'boolean') return 'l' + v
  return 'e' + v.code
}

function newton(f: (x: number) => number, guess: number) {
  let x = guess
  for (let i = 0; i < 100; i++) {
    const y = f(x)
    if (Math.abs(y) < 1e-10) return x
    const h = 1e-6 * Math.max(1, Math.abs(x))
    const d = (f(x + h) - y) / h
    if (!Number.isFinite(d) || d === 0) break
    const next = x - y / d
    if (!Number.isFinite(next)) break
    if (Math.abs(next - x) < 1e-12) return next
    x = next
  }
  return Math.abs(f(x)) < 1e-7 ? x : NaN
}

/* ───────────── Math ───────────── */

def(
  'Math',
  'SUM(value1, [value2, ...])',
  'Adds numbers. Text and blanks in ranges are ignored.',
  (a) => nums(a).reduce((s, x) => s + x, 0),
  [
    ['=SUM(1,2,3)', '6'],
    ['=SUM({1,2;3,4})', '10'],
    ['=SUM({1,"x",TRUE})', '1'],
    ['=SUM("2",TRUE)', '3'],
    ['=SUM(0.1,0.2)', '0.3'],
  ],
  {
    notes: 'Text typed directly as an argument is converted; text inside ranges and arrays is ignored.',
  },
)
def(
  'Math',
  'PRODUCT(value1, [value2, ...])',
  'Multiplies numbers.',
  (a) => finite(nums(a).reduce((s, x) => s * x, 1)),
  [['=PRODUCT(2,3,4)', '24']],
)
def(
  'Math',
  'SUMPRODUCT(array1, [array2, ...])',
  'Multiplies corresponding entries of equal-size arrays and adds the products.',
  (a) => {
    const ms = all(a).map((v) => toMatrix(v, a.ctx))
    const [r, c] = [ms[0].length, ms[0][0].length]
    if (ms.some((m) => m.length !== r || m[0].length !== c))
      fail('#VALUE!', 'SUMPRODUCT arrays must be the same size.')
    let total = 0
    for (let i = 0; i < r; i++)
      for (let j = 0; j < c; j++) {
        let p = 1
        for (const m of ms) {
          const x = m[i][j]
          if (isError(x)) throw x
          p *= typeof x === 'number' ? x : 0
        }
        total += p
      }
    return total
  },
  [['=SUMPRODUCT({1,2,3},{4,5,6})', '32']],
)
def(
  'Math',
  'ROUND(value, [places])',
  'Rounds half away from zero to a number of decimal places (negative places round to tens, hundreds…).',
  S((x, p) => roundTo(num(x), int(p, 0), 'round')),
  [
    ['=ROUND(2.5)', '3'],
    ['=ROUND(-2.5)', '-3'],
    ['=ROUND(1.005,2)', '1.01'],
    ['=ROUND(1234,-2)', '1200'],
  ],
)
def(
  'Math',
  'ROUNDUP(value, [places])',
  'Rounds away from zero.',
  S((x, p) => roundTo(num(x), int(p, 0), 'up')),
  [
    ['=ROUNDUP(1.21,1)', '1.3'],
    ['=ROUNDUP(-1.21,1)', '-1.3'],
  ],
)
def(
  'Math',
  'ROUNDDOWN(value, [places])',
  'Rounds toward zero.',
  S((x, p) => roundTo(num(x), int(p, 0), 'down')),
  [
    ['=ROUNDDOWN(1.29,1)', '1.2'],
    ['=ROUNDDOWN(-1.29,1)', '-1.2'],
  ],
)
def(
  'Math',
  'ABS(value)',
  'Absolute value.',
  S((x) => Math.abs(num(x))),
  [['=ABS(-4)', '4']],
)
def(
  'Math',
  'INT(value)',
  'Rounds down to the nearest integer.',
  S((x) => Math.floor(num(x))),
  [
    ['=INT(3.7)', '3'],
    ['=INT(-3.2)', '-4'],
  ],
)
def(
  'Math',
  'MOD(dividend, divisor)',
  'Remainder after division, with the sign of the divisor.',
  S((x, y) => {
    const d = num(y)
    if (d === 0) return err('#DIV/0!', 'MOD divisor is 0.')
    const n = num(x)
    return roundSig(n - d * Math.floor(n / d))
  }),
  [
    ['=MOD(10,3)', '1'],
    ['=MOD(-10,3)', '2'],
    ['=MOD(5,0)', '#DIV/0!'],
  ],
)
def(
  'Math',
  'POWER(base, exponent)',
  'Raises a number to a power.',
  S((x, y) => finite(Math.pow(num(x), num(y)))),
  [
    ['=POWER(2,10)', '1024'],
    ['=POWER(-1,0.5)', '#NUM!'],
  ],
)
def(
  'Math',
  'SQRT(value)',
  'Square root.',
  S((x) => {
    const n = num(x)
    return n < 0 ? err('#NUM!', 'SQRT of a negative number.') : Math.sqrt(n)
  }),
  [
    ['=SQRT(16)', '4'],
    ['=SQRT(-1)', '#NUM!'],
  ],
)
def(
  'Math',
  'SUMIF(range, criterion, [sum_range])',
  'Adds cells that meet a condition.',
  (a) => {
    const range = a.get(0)
    const [rows, cols] = dims(range)
    const m = toMatrix(range, a.ctx)
    const test = criterion(scalar(a, 1))
    const sum = a.has(2) ? resizeRef(a.get(2), rows, cols, a.ctx) : m
    let total = 0
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++)
        if (test(m[r][c])) {
          const x = sum[r][c]
          if (isError(x)) throw x
          if (typeof x === 'number') total += x
        }
    return total
  },
  [
    ['=SUMIF({1,5,10},">4")', '15'],
    ['=SUMIF({"a","b","a"},"a",{1,2,3})', '4'],
    ['=SUMIF({"apple","avocado","kiwi"},"a*",{1,2,4})', '3'],
    ['=SUMIF({1,2,3},"<>2")', '4'],
  ],
  { notes: 'sum_range is resized from its top-left cell to the size of range, like Excel.' },
)
def(
  'Math',
  'SUMIFS(sum_range, criteria_range1, criterion1, [criteria_range2, criterion2, ...])',
  'Adds cells that meet all conditions.',
  (a) => {
    if (a.n % 2 === 0) fail('#N/A', 'SUMIFS needs pairs of criteria_range and criterion.')
    const [rows, cols] = dims(a.get(0))
    const sum = toMatrix(a.get(0), a.ctx)
    const mask = criteriaMask(a, 1, rows, cols)
    let total = 0
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++)
        if (mask[r * cols + c]) {
          const x = sum[r][c]
          if (isError(x)) throw x
          if (typeof x === 'number') total += x
        }
    return total
  },
  [
    ['=SUMIFS({1,2,3},{"a","b","a"},"a",{5,5,6},">5")', '3'],
    ['=SUMIFS({1,2},{1,2},">0")', '3'],
  ],
)
def(
  'Math',
  'COUNTIF(range, criterion)',
  'Counts cells that meet a condition.',
  (a) => {
    const m = toMatrix(a.get(0), a.ctx)
    const test = criterion(scalar(a, 1))
    let n = 0
    for (const row of m) for (const x of row) if (test(x)) n++
    return n
  },
  [
    ['=COUNTIF({1,2,3,4},">2")', '2'],
    ['=COUNTIF({"Yes","no","YES"},"yes")', '2'],
    ['=COUNTIF({"a","","b"},"")', '1'],
    ['=COUNTIF({"a","","b"},"<>")', '2'],
  ],
)
def(
  'Math',
  'COUNTIFS(criteria_range1, criterion1, [criteria_range2, criterion2, ...])',
  'Counts positions meeting all conditions.',
  (a) => {
    if (a.n % 2) fail('#N/A', 'COUNTIFS needs pairs of criteria_range and criterion.')
    const [rows, cols] = dims(a.get(0))
    return criteriaMask(a, 0, rows, cols).filter(Boolean).length
  },
  [['=COUNTIFS({1,2,3},">1",{"a","b","b"},"b")', '2']],
)
def(
  'Math',
  'AVERAGEIF(range, criterion, [average_range])',
  'Averages cells that meet a condition.',
  (a) => {
    const range = a.get(0)
    const [rows, cols] = dims(range)
    const m = toMatrix(range, a.ctx)
    const test = criterion(scalar(a, 1))
    const src = a.has(2) ? resizeRef(a.get(2), rows, cols, a.ctx) : m
    let total = 0,
      n = 0
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++)
        if (test(m[r][c])) {
          const x = src[r][c]
          if (isError(x)) throw x
          if (typeof x === 'number') {
            total += x
            n++
          }
        }
    return n ? total / n : err('#DIV/0!', 'AVERAGEIF found no matching numbers.')
  },
  [
    ['=AVERAGEIF({1,5,10},">4")', '7.5'],
    ['=AVERAGEIF({1,2},">5")', '#DIV/0!'],
  ],
)
def(
  'Math',
  'AVERAGEIFS(average_range, criteria_range1, criterion1, [criteria_range2, criterion2, ...])',
  'Averages cells meeting all conditions.',
  (a) => {
    if (a.n % 2 === 0) fail('#N/A', 'AVERAGEIFS needs pairs of criteria_range and criterion.')
    const [rows, cols] = dims(a.get(0))
    const src = toMatrix(a.get(0), a.ctx)
    const mask = criteriaMask(a, 1, rows, cols)
    let total = 0,
      n = 0
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++)
        if (mask[r * cols + c] && typeof src[r][c] === 'number') {
          total += src[r][c] as number
          n++
        }
    return n ? total / n : err('#DIV/0!', 'AVERAGEIFS found no matching numbers.')
  },
  [['=AVERAGEIFS({10,20,30},{"a","b","a"},"a")', '20']],
)

/* ───────────── Statistical (aggregates) ───────────── */

def(
  'Statistical',
  'AVERAGE(value1, [value2, ...])',
  'Arithmetic mean of numbers.',
  (a) => {
    const xs = nums(a)
    return xs.length
      ? xs.reduce((s, x) => s + x, 0) / xs.length
      : err('#DIV/0!', 'AVERAGE has no numbers to average.')
  },
  [
    ['=AVERAGE(1,2,3)', '2'],
    ['=AVERAGE({1,"x",3})', '2'],
    ['=AVERAGE({"x"})', '#DIV/0!'],
  ],
)
def(
  'Statistical',
  'MIN(value1, [value2, ...])',
  'Smallest number (0 when there are none).',
  (a) => {
    const xs = nums(a)
    return xs.length ? xs.reduce((m, x) => (x < m ? x : m), Infinity) : 0
  },
  [
    ['=MIN(4,-1,7)', '-1'],
    ['=MIN({"a"})', '0'],
  ],
)
def(
  'Statistical',
  'MAX(value1, [value2, ...])',
  'Largest number (0 when there are none).',
  (a) => {
    const xs = nums(a)
    return xs.length ? xs.reduce((m, x) => (x > m ? x : m), -Infinity) : 0
  },
  [['=MAX(4,-1,7)', '7']],
)
def(
  'Statistical',
  'COUNT(value1, [value2, ...])',
  'Counts numbers.',
  (a) => {
    let n = 0
    for (const v of all(a))
      eachValue(v, a.ctx, (x, direct) => {
        if (typeof x === 'number') n++
        else if (direct && x !== null && !isError(x) && typeof toNumberSafe(x) === 'number') n++
      })
    return n
  },
  [
    ['=COUNT({1,"a",TRUE,3})', '2'],
    ['=COUNT(1,"2","x")', '2'],
  ],
)
function toNumberSafe(x: Scalar) {
  if (typeof x === 'boolean') return 1
  const lit = parseLiteral(String(x))
  return typeof lit.value === 'number' ? lit.value : null
}
def(
  'Statistical',
  'COUNTA(value1, [value2, ...])',
  'Counts non-empty values (including text, booleans and errors).',
  (a) => {
    let n = 0
    for (let i = 0; i < a.n; i++) {
      if (!a.has(i)) continue
      eachValue(a.get(i), a.ctx, (x, direct) => {
        if (x !== null || direct) n++
      })
    }
    return n
  },
  [['=COUNTA({1,"a",TRUE,""})', '4']],
  { notes: 'Empty text ("") returned by a formula is counted, as in Excel and Sheets.' },
)
def(
  'Statistical',
  'COUNTBLANK(range)',
  'Counts empty cells, including cells with empty text.',
  (a) => {
    const v = a.get(0)
    const [r, c] = dims(v)
    let filled = 0
    eachValue(v, a.ctx, (x) => {
      if (x !== null && x !== '') filled++
    })
    return r * c - filled
  },
  [['=COUNTBLANK({1,"",3})', '1']],
)
def(
  'Statistical',
  'MEDIAN(value1, [value2, ...])',
  'Middle number.',
  (a) => {
    const xs = nums(a)
    return xs.length ? percentile(xs, 0.5) : err('#NUM!', 'MEDIAN has no numbers.')
  },
  [
    ['=MEDIAN(3,1,2)', '2'],
    ['=MEDIAN(1,2,3,4)', '2.5'],
  ],
)
def(
  'Statistical',
  'MODE(value1, [value2, ...])',
  'Most frequent number (the first one when tied).',
  (a) => {
    const xs = nums(a)
    const counts = new Map<number, number>()
    for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1)
    let top = 1
    for (const n of counts.values()) if (n > top) top = n
    // Ties go to the value that appears first.
    const best = top > 1 ? xs.find((x) => counts.get(x) === top) : undefined
    return best === undefined ? err('#N/A', 'MODE found no repeated number.') : best
  },
  [
    ['=MODE(1,2,2,3,3)', '2'],
    ['=MODE(1,2,3)', '#N/A'],
  ],
)
alias('MODE.SNGL', 'MODE', [['=MODE.SNGL(4,4,5)', '4']])
function stdevImpl(sample: boolean, root: boolean, name: string) {
  return (a: Args) => {
    const xs = nums(a)
    if (xs.length < (sample ? 2 : 1))
      return err('#DIV/0!', name + ' needs at least ' + (sample ? 2 : 1) + ' numbers.')
    const { n, ss } = stats(xs)
    const v = ss / (sample ? n - 1 : n)
    return root ? Math.sqrt(v) : v
  }
}
def(
  'Statistical',
  'STDEV(value1, [value2, ...])',
  'Sample standard deviation.',
  stdevImpl(true, true, 'STDEV'),
  [
    ['=ROUND(STDEV(2,4,4,4,5,5,7,9),4)', '2.1381'],
    ['=STDEV(1)', '#DIV/0!'],
  ],
)
alias('STDEV.S', 'STDEV', [['=ROUND(STDEV.S(1,2,3,4),4)', '1.291']])
def(
  'Statistical',
  'STDEV.P(value1, [value2, ...])',
  'Population standard deviation.',
  stdevImpl(false, true, 'STDEV.P'),
  [['=STDEV.P(2,4,4,4,5,5,7,9)', '2']],
)
def('Statistical', 'VAR(value1, [value2, ...])', 'Sample variance.', stdevImpl(true, false, 'VAR'), [
  ['=VAR(1,2,3,4)', '1.66666666666667'],
])
alias('VAR.S', 'VAR', [['=VAR.S(2,4)', '2']])
def(
  'Statistical',
  'VAR.P(value1, [value2, ...])',
  'Population variance.',
  stdevImpl(false, false, 'VAR.P'),
  [['=VAR.P(1,2,3,4)', '1.25']],
)
def(
  'Statistical',
  'PERCENTILE(array, percentile)',
  'Value at a percentile (0–1), interpolating inclusively.',
  (a) => percentile(collectNumbers([a.get(0)], a.ctx), num(scalar(a, 1))),
  [
    ['=PERCENTILE({1,2,3,4},0.25)', '1.75'],
    ['=PERCENTILE({1,2,3},1.5)', '#NUM!'],
  ],
)
alias('PERCENTILE.INC', 'PERCENTILE', [['=PERCENTILE.INC({10,20},0.5)', '15']])
def(
  'Statistical',
  'QUARTILE(array, quart)',
  'Quartile 0–4 (minimum, Q1, median, Q3, maximum).',
  (a) => {
    const q = int(scalar(a, 1))
    if (q < 0 || q > 4) return err('#NUM!', 'QUARTILE quart must be 0 to 4.')
    return percentile(collectNumbers([a.get(0)], a.ctx), q / 4)
  },
  [
    ['=QUARTILE({1,2,3,4,5},1)', '2'],
    ['=QUARTILE({1,2,3,4,5},4)', '5'],
  ],
)
alias('QUARTILE.INC', 'QUARTILE')
def(
  'Statistical',
  'RANK(value, data, [is_ascending])',
  'Rank of a number in a list (1 = largest unless is_ascending is 1).',
  (a) => {
    const x = num(scalar(a, 0))
    const xs = collectNumbers([a.get(1)], a.ctx)
    const asc = a.has(2) ? bool(scalar(a, 2)) : false
    if (!xs.some((y) => roundSig(y) === roundSig(x)))
      return err('#N/A', 'RANK: the value is not in the data.')
    return 1 + xs.filter((y) => (asc ? y < x : y > x)).length
  },
  [
    ['=RANK(3,{1,3,5})', '2'],
    ['=RANK(3,{1,3,5},1)', '2'],
    ['=RANK(5,{5,5,1})', '1'],
    ['=RANK(9,{1,2})', '#N/A'],
  ],
)
alias('RANK.EQ', 'RANK')
function kth(largest: boolean) {
  return (a: Args) => {
    const xs = collectNumbers([a.get(0)], a.ctx).sort((x, y) => (largest ? y - x : x - y))
    const k = int(scalar(a, 1))
    if (k < 1 || k > xs.length)
      return err('#NUM!', 'k must be between 1 and the count of numbers (' + xs.length + ').')
    return xs[k - 1]
  }
}
def('Statistical', 'LARGE(data, k)', 'k-th largest number.', kth(true), [
  ['=LARGE({3,9,4},2)', '4'],
  ['=LARGE({1},2)', '#NUM!'],
])
def('Statistical', 'SMALL(data, k)', 'k-th smallest number.', kth(false), [['=SMALL({3,9,4},1)', '3']])
def(
  'Statistical',
  'CORREL(data_y, data_x)',
  'Pearson correlation of two equal-size ranges (pairs where both are numbers).',
  (a) => {
    const ys = flatten(toMatrix(a.get(0), a.ctx)),
      xs = flatten(toMatrix(a.get(1), a.ctx))
    if (ys.length !== xs.length) return err('#N/A', 'CORREL ranges must be the same size.')
    const px: number[] = [],
      py: number[] = []
    for (let i = 0; i < xs.length; i++)
      if (typeof xs[i] === 'number' && typeof ys[i] === 'number') {
        px.push(xs[i] as number)
        py.push(ys[i] as number)
      }
    if (px.length < 2) return err('#DIV/0!', 'CORREL needs at least two pairs of numbers.')
    const mx = stats(px).mean,
      my = stats(py).mean
    let sxy = 0,
      sxx = 0,
      syy = 0
    for (let i = 0; i < px.length; i++) {
      sxy += (px[i] - mx) * (py[i] - my)
      sxx += (px[i] - mx) ** 2
      syy += (py[i] - my) ** 2
    }
    if (!sxx || !syy) return err('#DIV/0!', 'CORREL: one of the ranges has no variation.')
    return sxy / Math.sqrt(sxx * syy)
  },
  [
    ['=CORREL({1,2,3},{2,4,6})', '1'],
    ['=CORREL({1,2,3},{3,2,1})', '-1'],
  ],
)

/* ───────────── Logical ───────────── */

def(
  'Logical',
  'IF(logical_test, [value_if_true], [value_if_false])',
  'Chooses a result by a condition. Only the chosen branch is calculated.',
  (a) => {
    const cond = a.get(0)
    const then = () => (a.n > 1 ? a.get(1) : true)
    const otherwise = () => (a.n > 2 ? a.get(2) : false)
    if (isMulti(cond))
      return lift([cond, then(), otherwise()], a.ctx, ([c, t, f]) => {
        const b = toBoolean(c!)
        return isError(b) ? b : b ? t! : f!
      })
    const b = toBoolean(scalarOf(cond, a.ctx))
    if (isError(b)) return b
    return b ? then() : otherwise()
  },
  [
    ['=IF(1>2,"yes","no")', 'no'],
    ['=IF(TRUE,5)', '5'],
    ['=IF(FALSE,5)', 'FALSE'],
    ['=IF(TRUE,1,1/0)', '1'],
    ['=IF({1,0},"a","b")', '{a,b}'],
  ],
)
def(
  'Logical',
  'IFS(condition1, value1, [condition2, value2, ...])',
  'Returns the value for the first TRUE condition.',
  (a) => {
    if (a.n % 2) fail('#N/A', 'IFS needs pairs of condition and value.')
    for (let i = 0; i < a.n; i += 2) if (bool(scalar(a, i))) return a.get(i + 1)
    return err('#N/A', 'IFS: no condition was TRUE. Add TRUE as a final condition for a default.')
  },
  [
    ['=IFS(1>2,"a",2>1,"b")', 'b'],
    ['=IFS(FALSE,1)', '#N/A'],
  ],
)
function errorSwap(test: (e: CalcError) => boolean) {
  return (a: Args) => {
    const v = a.get(0)
    if (isMulti(v)) {
      const fallback = scalarOf(a.get(1), a.ctx)
      return toMatrix(v, a.ctx).map((row) => row.map((x) => (isError(x) && test(x) ? fallback : x)))
    }
    const x = scalarOf(v, a.ctx)
    return isError(x) && test(x) ? a.get(1) : v
  }
}
def(
  'Logical',
  'IFERROR(value, value_if_error)',
  'Replaces any error with a fallback.',
  errorSwap(() => true),
  [
    ['=IFERROR(1/0,"none")', 'none'],
    ['=IFERROR(5,0)', '5'],
  ],
)
def(
  'Logical',
  'IFNA(value, value_if_na)',
  'Replaces #N/A with a fallback.',
  errorSwap((e) => e.code === '#N/A'),
  [
    ['=IFNA(NA(),"missing")', 'missing'],
    ['=IFNA(1/0,"x")', '#DIV/0!'],
  ],
)
function logical(name: string, combine: (xs: boolean[]) => boolean) {
  return (a: Args) => {
    const xs: boolean[] = []
    for (const v of all(a))
      eachValue(v, a.ctx, (x, direct) => {
        if (isError(x)) throw x
        if (typeof x === 'boolean') xs.push(x)
        else if (typeof x === 'number') xs.push(x !== 0)
        else if (direct && x !== null) {
          const b = toBoolean(x)
          if (isError(b)) throw b
          xs.push(b)
        }
      })
    if (!xs.length) return err('#VALUE!', name + ' has no TRUE/FALSE values to test.')
    return combine(xs)
  }
}
def(
  'Logical',
  'AND(logical1, [logical2, ...])',
  'TRUE when all are TRUE.',
  logical('AND', (xs) => xs.every(Boolean)),
  [
    ['=AND(TRUE,1>0)', 'TRUE'],
    ['=AND(TRUE,FALSE)', 'FALSE'],
  ],
)
def(
  'Logical',
  'OR(logical1, [logical2, ...])',
  'TRUE when any is TRUE.',
  logical('OR', (xs) => xs.some(Boolean)),
  [
    ['=OR(FALSE,1>0)', 'TRUE'],
    ['=OR({0,0})', 'FALSE'],
  ],
)
def(
  'Logical',
  'XOR(logical1, [logical2, ...])',
  'TRUE when an odd number are TRUE.',
  logical('XOR', (xs) => xs.filter(Boolean).length % 2 === 1),
  [
    ['=XOR(TRUE,FALSE)', 'TRUE'],
    ['=XOR(TRUE,TRUE)', 'FALSE'],
  ],
)
def(
  'Logical',
  'NOT(logical)',
  'Reverses TRUE and FALSE.',
  S((x) => !bool(x)),
  [['=NOT(1>2)', 'TRUE']],
)

/* ───────────── Lookup ───────────── */

function tableLookup(horizontal: boolean, name: string) {
  return (a: Args) => {
    const key = scalar(a, 0)
    if (isError(key)) return key
    let m = toMatrix(a.get(1), a.ctx)
    if (horizontal) m = transpose(m)
    const idx = int(scalar(a, 2))
    const sorted = a.has(3) ? bool(scalar(a, 3)) : true
    if (idx < 1) return err('#VALUE!', name + ' index must be 1 or more.')
    if (idx > m[0].length)
      return err(
        '#REF!',
        name +
          ' index ' +
          idx +
          ' is outside the range (' +
          m[0].length +
          (horizontal ? ' rows).' : ' columns).'),
      )
    const first = m.map((r) => r[0])
    let i = -1
    if (sorted) i = approxAscending(first, key)
    else {
      const eq = matcher(key)
      i = first.findIndex((v) => eq(v))
    }
    return i < 0 ? notFound(name, key) : m[i][idx - 1]
  }
}
def(
  'Lookup',
  'VLOOKUP(search_key, range, index, [is_sorted])',
  'Finds a key in the first column and returns a value from the same row.',
  tableLookup(false, 'VLOOKUP'),
  [
    ['=VLOOKUP("b",{"a",1;"b",2},2,FALSE)', '2'],
    ['=VLOOKUP(25,{10,"low";20,"mid";30,"high"},2)', 'mid'],
    ['=VLOOKUP("z",{"a",1},2,FALSE)', '#N/A'],
    ['=VLOOKUP("a",{"a",1},3,FALSE)', '#REF!'],
    ['=VLOOKUP("b*",{"apple",1;"banana",2},2,FALSE)', '2'],
  ],
  {
    notes:
      'is_sorted defaults to TRUE (approximate match) as in Excel and Sheets. Exact matches support * and ? wildcards.',
  },
)
def(
  'Lookup',
  'HLOOKUP(search_key, range, index, [is_sorted])',
  'Finds a key in the first row and returns a value from the same column.',
  tableLookup(true, 'HLOOKUP'),
  [['=HLOOKUP("b",{"a","b";1,2},2,FALSE)', '2']],
)
function findIndex(values: Scalar[], key: Scalar, mode: number, reverse: boolean): number {
  const order = values.map((_, i) => i)
  if (reverse) order.reverse()
  if (mode === 2 || mode === 0) {
    const eq = matcher(key, mode === 2)
    for (const i of order) if (eq(values[i])) return i
    return -1
  }
  let best = -1
  for (const i of order) {
    const v = values[i]
    if (v === null || typeof v !== typeof key) continue
    const c = compareValues(v, key)
    if (c === 0) return i
    if (mode === -1 && c < 0 && (best < 0 || compareValues(v, values[best]) > 0)) best = i
    if (mode === 1 && c > 0 && (best < 0 || compareValues(v, values[best]) < 0)) best = i
  }
  return best
}
def(
  'Lookup',
  'XLOOKUP(search_key, lookup_range, result_range, [missing_value], [match_mode], [search_mode])',
  'Finds a key in one row or column and returns the matching item (or row/column) of another.',
  (a) => {
    const key = scalar(a, 0)
    if (isError(key)) return key
    const { values, vertical } = vector(a.get(1), a.ctx, 'XLOOKUP')
    const ret = toMatrix(a.get(2), a.ctx)
    const mode = a.has(4) ? int(scalar(a, 4)) : 0
    const search = a.has(5) ? int(scalar(a, 5)) : 1
    if (![0, -1, 1, 2].includes(mode)) return err('#VALUE!', 'XLOOKUP match_mode must be 0, -1, 1 or 2.')
    const i = findIndex(values, key, mode, search < 0)
    if (i < 0) return a.has(3) ? a.get(3) : notFound('XLOOKUP', key)
    if (vertical) {
      if (ret.length !== values.length)
        return err('#VALUE!', 'XLOOKUP lookup and result ranges must have the same number of rows.')
      return [ret[i]]
    }
    if (ret[0].length !== values.length)
      return err('#VALUE!', 'XLOOKUP lookup and result ranges must have the same number of columns.')
    return ret.map((row) => [row[i]])
  },
  [
    ['=XLOOKUP("b",{"a";"b"},{1;2})', '2'],
    ['=XLOOKUP("z",{"a";"b"},{1;2},"none")', 'none'],
    ['=XLOOKUP(25,{10;20;30},{"x";"y";"z"},,-1)', 'y'],
    ['=XLOOKUP(25,{10;20;30},{"x";"y";"z"},,1)', 'z'],
    ['=XLOOKUP("a",{"a";"b";"a"},{1;2;3},,0,-1)', '3'],
    ['=XLOOKUP("b",{"a";"b"},{1,10;2,20})', '{2,20}'],
  ],
  { notes: 'Binary search modes (±2) are treated as linear search in the same direction.' },
)
def(
  'Lookup',
  'INDEX(reference, [row], [column])',
  'Value (or row/column when 0) at a position within a range.',
  (a) => {
    const v = a.get(0)
    const [rows, cols] = dims(v)
    let r = a.has(1) ? int(scalar(a, 1)) : 0
    let c = a.has(2) ? int(scalar(a, 2)) : 0
    if (rows === 1 && a.n === 2) {
      c = r
      r = 1
    }
    if (r < 0 || c < 0) return err('#VALUE!', 'INDEX row and column must be 0 or more.')
    if (r > rows) return err('#REF!', 'INDEX row ' + r + ' is outside the range (' + rows + ' rows).')
    if (c > cols)
      return err('#REF!', 'INDEX column ' + c + ' is outside the range (' + cols + ' columns).')
    if (cols === 1 && c === 0 && r > 0) c = 1
    if (v instanceof RefValue) {
      const r0 = r ? v.r0 + r - 1 : v.r0,
        r1 = r ? r0 : v.r1
      const c0 = c ? v.c0 + c - 1 : v.c0,
        c1 = c ? c0 : v.c1
      return new RefValue(v.tab, r0, c0, r1, c1)
    }
    const m = toMatrix(v, a.ctx)
    const rowsSel = r ? [m[r - 1]] : m
    return rowsSel.map((row) => (c ? [row[c - 1]] : row))
  },
  [
    ['=INDEX({1,2;3,4},2,1)', '3'],
    ['=INDEX({1,2;3,4},0,2)', '{2;4}'],
    ['=INDEX({1,2,3},2)', '2'],
    ['=INDEX({1,2;3,4},3,1)', '#REF!'],
  ],
)
def(
  'Lookup',
  'MATCH(search_key, range, [search_type])',
  'Position of a key in a row or column (1 = sorted ascending, 0 = exact, -1 = sorted descending).',
  (a) => {
    const key = scalar(a, 0)
    if (isError(key)) return key
    const { values } = vector(a.get(1), a.ctx, 'MATCH')
    const type = a.has(2) ? int(scalar(a, 2)) : 1
    let i = -1
    if (type === 0) {
      const eq = matcher(key)
      i = values.findIndex((v) => eq(v))
    } else if (type > 0) i = approxAscending(values, key)
    else {
      for (let j = 0; j < values.length; j++) {
        const v = values[j]
        if (v === null || typeof v !== typeof key) continue
        if (compareValues(v, key) >= 0) i = j
        else break
      }
    }
    return i < 0 ? notFound('MATCH', key) : i + 1
  },
  [
    ['=MATCH("b",{"a","b","c"},0)', '2'],
    ['=MATCH(25,{10,20,30})', '2'],
    ['=MATCH(25,{30,20,10},-1)', '1'],
    ['=MATCH("q",{"a"},0)', '#N/A'],
  ],
)
def(
  'Lookup',
  'XMATCH(search_key, lookup_range, [match_mode], [search_mode])',
  'Position of a key (exact by default) with optional next smaller/larger or wildcard match.',
  (a) => {
    const key = scalar(a, 0)
    if (isError(key)) return key
    const { values } = vector(a.get(1), a.ctx, 'XMATCH')
    const mode = a.has(2) ? int(scalar(a, 2)) : 0
    const search = a.has(3) ? int(scalar(a, 3)) : 1
    const i = findIndex(values, key, mode, search < 0)
    return i < 0 ? notFound('XMATCH', key) : i + 1
  },
  [
    ['=XMATCH("c",{"a","b","c"})', '3'],
    ['=XMATCH(15,{10,20,30},1)', '2'],
    ['=XMATCH("b?",{"a","bx"},2)', '2'],
  ],
)
def(
  'Lookup',
  'CHOOSE(index, choice1, [choice2, ...])',
  'Returns the choice at a position (only that choice is calculated).',
  (a) => {
    const i = int(scalar(a, 0))
    if (i < 1 || i >= a.n)
      return err('#VALUE!', 'CHOOSE index ' + i + ' is outside 1–' + (a.n - 1) + '.')
    return a.get(i)
  },
  [
    ['=CHOOSE(2,"a","b","c")', 'b'],
    ['=CHOOSE(4,"a")', '#VALUE!'],
  ],
)

/* ───────────── Text ───────────── */

function joinAll(a: Args, from: number, delim: string, ignoreEmpty: boolean) {
  const parts: string[] = []
  for (let i = from; i < a.n; i++) {
    const v = a.get(i)
    const values = v instanceof RefValue || isMatrix(v) ? flatten(toMatrix(v, a.ctx)) : [v as Scalar]
    for (const x of values) {
      if (isError(x)) throw x
      const t = text(x)
      if (ignoreEmpty && t === '') continue
      parts.push(t)
    }
  }
  const out = parts.join(delim)
  if (out.length > 32767) fail('#VALUE!', 'The text result is longer than 32,767 characters.')
  return out
}
def(
  'Text',
  'CONCAT(value1, [value2, ...])',
  'Joins text, including every cell of ranges.',
  (a) => joinAll(a, 0, '', false),
  [
    ['=CONCAT("a",1,TRUE)', 'a1TRUE'],
    ['=CONCAT({"x","y"})', 'xy'],
  ],
)
def(
  'Text',
  'CONCATENATE(value1, [value2, ...])',
  'Joins text values.',
  (a) => joinAll(a, 0, '', false),
  [['=CONCATENATE("Total: ",12.5)', 'Total: 12.5']],
  { notes: 'Ranges are joined cell by cell (Sheets behavior).' },
)
def(
  'Text',
  'TEXTJOIN(delimiter, ignore_empty, text1, [text2, ...])',
  'Joins text with a delimiter, optionally skipping empty values.',
  (a) => joinAll(a, 2, text(scalar(a, 0)), bool(scalar(a, 1))),
  [
    ['=TEXTJOIN(", ",TRUE,{"a","","b"})', 'a, b'],
    ['=TEXTJOIN("-",FALSE,{"a","","b"})', 'a--b'],
  ],
)
const chars = (s: string) => Array.from(s)
def(
  'Text',
  'LEFT(text, [num_chars])',
  'First characters of text.',
  S((t, n) => {
    const k = int(n, 1)
    if (k < 0) return err('#VALUE!', 'LEFT num_chars cannot be negative.')
    return chars(text(t)).slice(0, k).join('')
  }),
  [
    ['=LEFT("Budget",3)', 'Bud'],
    ['=LEFT("x")', 'x'],
    ['=LEFT("x",-1)', '#VALUE!'],
  ],
)
def(
  'Text',
  'RIGHT(text, [num_chars])',
  'Last characters of text.',
  S((t, n) => {
    const k = int(n, 1)
    if (k < 0) return err('#VALUE!', 'RIGHT num_chars cannot be negative.')
    const cs = chars(text(t))
    return k ? cs.slice(Math.max(0, cs.length - k)).join('') : ''
  }),
  [['=RIGHT("Budget",3)', 'get']],
)
def(
  'Text',
  'MID(text, start, num_chars)',
  'Characters from the middle of text (start at 1).',
  S((t, s, n) => {
    const start = int(s),
      k = int(n)
    if (start < 1 || k < 0) return err('#VALUE!', 'MID start must be 1 or more and num_chars 0 or more.')
    return chars(text(t))
      .slice(start - 1, start - 1 + k)
      .join('')
  }),
  [['=MID("spreadsheet",7,5)', 'sheet']],
)
def(
  'Text',
  'LEN(text)',
  'Number of characters.',
  S((t) => chars(text(t)).length),
  [
    ['=LEN("héllo")', '5'],
    ['=LEN(123.5)', '5'],
  ],
)
def(
  'Text',
  'LOWER(text)',
  'Lowercase.',
  S((t) => text(t).toLowerCase()),
  [['=LOWER("ABC")', 'abc']],
)
def(
  'Text',
  'UPPER(text)',
  'Uppercase.',
  S((t) => text(t).toUpperCase()),
  [['=UPPER("abc")', 'ABC']],
)
def(
  'Text',
  'PROPER(text)',
  'Capitalizes the first letter of each word.',
  S((t) =>
    text(t)
      .toLowerCase()
      .replace(/(^|[^\p{L}])(\p{L})/gu, (_, p, l) => p + l.toUpperCase()),
  ),
  [['=PROPER("hello wORLD-wide")', 'Hello World-Wide']],
)
def(
  'Text',
  'TRIM(text)',
  'Removes leading and trailing spaces and collapses inner runs of spaces.',
  S((t) => text(t).replace(/ +/g, ' ').trim()),
  [['=TRIM("  a   b ")', 'a b']],
)
def(
  'Text',
  'SUBSTITUTE(text, search_for, replace_with, [occurrence])',
  'Replaces occurrences of text (all, or only the n-th).',
  S((t, f, r, n) => {
    const s = text(t),
      find = text(f),
      rep = text(r)
    if (!find) return s
    if (n === undefined) return s.split(find).join(rep)
    const k = int(n)
    if (k < 1) return err('#VALUE!', 'SUBSTITUTE occurrence must be 1 or more.')
    let idx = -1
    for (let i = 0; i < k; i++) {
      idx = s.indexOf(find, idx + 1)
      if (idx < 0) return s
    }
    return s.slice(0, idx) + rep + s.slice(idx + find.length)
  }),
  [
    ['=SUBSTITUTE("a-b-c","-","+")', 'a+b+c'],
    ['=SUBSTITUTE("a-b-c","-","+",2)', 'a-b+c'],
  ],
)
def(
  'Text',
  'REPLACE(text, position, length, new_text)',
  'Replaces part of text by position.',
  S((t, p, l, n) => {
    const pos = int(p),
      len = int(l)
    if (pos < 1 || len < 0)
      return err('#VALUE!', 'REPLACE position must be 1 or more and length 0 or more.')
    const cs = chars(text(t))
    return cs.slice(0, pos - 1).join('') + text(n) + cs.slice(pos - 1 + len).join('')
  }),
  [['=REPLACE("abcdef",2,3,"X")', 'aXef']],
)
def(
  'Text',
  'FIND(search_for, text_to_search, [starting_at])',
  'Position of text (case-sensitive).',
  S((f, t, s) => {
    const find = text(f),
      hay = text(t),
      start = int(s, 1)
    if (start < 1 || start > hay.length + 1)
      return err('#VALUE!', 'FIND starting_at is outside the text.')
    const i = hay.indexOf(find, start - 1)
    return i < 0 ? err('#VALUE!', 'FIND did not find “' + find + '”.') : i + 1
  }),
  [
    ['=FIND("b","abcb")', '2'],
    ['=FIND("b","abcb",3)', '4'],
    ['=FIND("B","abc")', '#VALUE!'],
  ],
)
def(
  'Text',
  'SEARCH(search_for, text_to_search, [starting_at])',
  'Position of text (case-insensitive, * and ? wildcards).',
  S((f, t, s) => {
    const find = text(f),
      hay = text(t),
      start = int(s, 1)
    if (start < 1 || start > hay.length + 1)
      return err('#VALUE!', 'SEARCH starting_at is outside the text.')
    let i: number
    if (hasWildcard(find)) {
      const re = new RegExp(
        wildcard(find)
          .source.slice(1, -1)
          .replace(/\[\\s\\S\]\*/g, '[\\s\\S]*?'),
        'i',
      )
      const m = re.exec(hay.slice(start - 1))
      i = m ? m.index + start - 1 : -1
    } else i = hay.toLowerCase().indexOf(find.toLowerCase(), start - 1)
    return i < 0 ? err('#VALUE!', 'SEARCH did not find “' + find + '”.') : i + 1
  }),
  [
    ['=SEARCH("B","abc")', '2'],
    ['=SEARCH("c?","abcde")', '3'],
  ],
)
def(
  'Text',
  'TEXT(number, format)',
  'Formats a number as text with a pattern such as "0.00", "#,##0", "0%" or "yyyy-mm-dd".',
  S((v, f) => {
    const pattern = text(f)
    const n = typeof v === 'number' ? v : typeof v === 'string' ? toNumberOrText(v) : num(v)
    return formatPattern(n, pattern).text
  }),
  [
    ['=TEXT(1234.5,"#,##0.00")', '1,234.50'],
    ['=TEXT(0.25,"0%")', '25%'],
    ['=TEXT(45322,"yyyy-mm-dd")', '2024-01-31'],
  ],
  { notes: 'Supports the custom pattern subset described in the number format docs.' },
)
function toNumberOrText(s: string): number | string {
  const lit = parseLiteral(s)
  return typeof lit.value === 'number' ? lit.value : s
}
def(
  'Text',
  'VALUE(text)',
  'Converts text that looks like a number, percent, currency or date to a number.',
  S((v) => {
    if (typeof v === 'number') return v
    if (typeof v === 'boolean') return err('#VALUE!', 'VALUE expects text, not TRUE/FALSE.')
    const lit = parseLiteral(text(v).trim())
    return typeof lit.value === 'number'
      ? lit.value
      : err('#VALUE!', 'VALUE could not read “' + text(v) + '” as a number.')
  }),
  [
    ['=VALUE("1,234.5")', '1234.5'],
    ['=VALUE("12%")', '0.12'],
    ['=VALUE("abc")', '#VALUE!'],
  ],
)
def(
  'Text',
  'REPT(text, number_of_times)',
  'Repeats text.',
  S((t, n) => {
    const k = int(n)
    const s = text(t)
    if (k < 0) return err('#VALUE!', 'REPT count cannot be negative.')
    if (s.length * k > 32767) return err('#VALUE!', 'REPT result is longer than 32,767 characters.')
    return s.repeat(k)
  }),
  [['=REPT("ab",3)', 'ababab']],
)
def(
  'Text',
  'EXACT(text1, text2)',
  'TRUE when two texts are identical (case-sensitive).',
  S((x, y) => text(x) === text(y)),
  [
    ['=EXACT("a","A")', 'FALSE'],
    ['=EXACT("a","a")', 'TRUE'],
  ],
)

/* ───────────── Date ───────────── */

def(
  'Date',
  'DATE(year, month, day)',
  'Date serial from year, month and day (months and days overflow into the next month or year).',
  S((y, m, d) => {
    let year = int(y)
    if (year >= 0 && year < 1900) year += 1900
    if (year < 0 || year > 9999) return err('#NUM!', 'DATE year must be between 0 and 9999.')
    const s = serialFromParts(year, int(m), int(d))
    return s < 0 ? err('#NUM!', 'The date is before 1899-12-30.') : s
  }),
  [
    ['=DATE(2024,1,31)', '45322'],
    ['=DATE(2024,13,1)', '45658'],
    ['=DATE(124,1,1)', '45292'],
  ],
  {
    notes:
      'Serials count days from 1899-12-30, matching Excel and Sheets for dates after February 1900.',
  },
)
def(
  'Date',
  'TIME(hour, minute, second)',
  'Time of day as a fraction of a day.',
  S((h, m, s) => {
    const t = timeFraction(int(h), int(m), int(s))
    return t < 0 ? err('#NUM!', 'TIME cannot be negative.') : t - Math.floor(t)
  }),
  [['=TIME(12,0,0)', '0.5']],
)
def(
  'Date',
  'DATEVALUE(date_text)',
  'Date serial from text such as "2024-01-31" or "1/31/2024".',
  S((t) => {
    const d = parseDateText(text(t))
    return d
      ? Math.floor(d.serial)
      : err('#VALUE!', 'DATEVALUE could not read “' + text(t) + '” as a date.')
  }),
  [['=DATEVALUE("2024-01-31")', '45322']],
)
def(
  'Date',
  'TODAY()',
  'Today’s date (recalculates).',
  (a) => serialFromDate(a.ctx.now(), false),
  [['=TODAY()', '45657']],
  { volatile: true, notes: 'Tests use a fixed clock of 2024-12-31 10:30 local time.' },
)
def(
  'Date',
  'NOW()',
  'Current date and time (recalculates).',
  (a) => serialFromDate(a.ctx.now(), true),
  [['=NOW()', '45657.4375']],
  { volatile: true },
)
def(
  'Date',
  'YEAR(date)',
  'Year of a date.',
  S((d) => serialParts(dateOf(d)).y),
  [
    ['=YEAR(45322)', '2024'],
    ['=YEAR("2023-06-15")', '2023'],
  ],
)
def(
  'Date',
  'MONTH(date)',
  'Month (1–12) of a date.',
  S((d) => serialParts(dateOf(d)).m),
  [['=MONTH(45322)', '1']],
)
def(
  'Date',
  'DAY(date)',
  'Day of the month of a date.',
  S((d) => serialParts(dateOf(d)).d),
  [['=DAY(45322)', '31']],
)
def(
  'Date',
  'WEEKDAY(date, [type])',
  'Day of the week: type 1 (default) Sunday = 1; type 2 Monday = 1; type 3 Monday = 0.',
  S((d, t) => {
    const w = serialParts(dateOf(d)).weekday
    const type = int(t, 1)
    if (type === 1) return w + 1
    if (type === 2) return ((w + 6) % 7) + 1
    if (type === 3) return (w + 6) % 7
    return err('#NUM!', 'WEEKDAY type must be 1, 2 or 3.')
  }),
  [
    ['=WEEKDAY(45322)', '4'],
    ['=WEEKDAY(45322,2)', '3'],
  ],
)
def(
  'Date',
  'EDATE(start_date, months)',
  'Same day a number of months away (clamped to the month’s last day).',
  S((d, m) => {
    const p = serialParts(dateOf(d))
    const target = new Date(Date.UTC(p.y, p.m - 1 + int(m), 1))
    const y = target.getUTCFullYear(),
      mo = target.getUTCMonth() + 1
    return serialFromParts(y, mo, Math.min(p.d, daysInMonth(y, mo)))
  }),
  [
    ['=EDATE(45322,1)', '45351'],
    ['=TEXT(EDATE(DATE(2024,3,31),-1),"yyyy-mm-dd")', '2024-02-29'],
  ],
)
def(
  'Date',
  'EOMONTH(start_date, months)',
  'Last day of the month a number of months away.',
  S((d, m) => {
    const p = serialParts(dateOf(d))
    return serialFromParts(p.y, p.m + int(m) + 1, 0)
  }),
  [['=TEXT(EOMONTH(DATE(2024,1,15),1),"yyyy-mm-dd")', '2024-02-29']],
)
def(
  'Date',
  'DATEDIF(start_date, end_date, unit)',
  'Difference between dates in "Y", "M", "D", "MD", "YM" or "YD".',
  S((s, e, u) => {
    const a = dateOf(s),
      b = dateOf(e)
    if (a > b) return err('#NUM!', 'DATEDIF start_date is after end_date.')
    const p = serialParts(a),
      q = serialParts(b)
    let months = (q.y - p.y) * 12 + (q.m - p.m)
    if (q.d < p.d) months--
    const unit = text(u).toUpperCase()
    switch (unit) {
      case 'Y':
        return Math.floor(months / 12)
      case 'M':
        return months
      case 'D':
        return b - a
      case 'MD': {
        let d = q.d - p.d
        if (d < 0) d += daysInMonth(q.m === 1 ? q.y - 1 : q.y, q.m === 1 ? 12 : q.m - 1)
        return d
      }
      case 'YM':
        return months % 12
      case 'YD': {
        let start = serialFromParts(q.y, p.m, p.d)
        if (start > b) start = serialFromParts(q.y - 1, p.m, p.d)
        return b - start
      }
    }
    return err('#NUM!', 'DATEDIF unit must be Y, M, D, MD, YM or YD.')
  }),
  [
    ['=DATEDIF(DATE(2020,1,15),DATE(2024,1,14),"Y")', '3'],
    ['=DATEDIF(DATE(2024,1,31),DATE(2024,3,1),"M")', '1'],
    ['=DATEDIF(DATE(2024,1,1),DATE(2024,3,1),"D")', '60'],
  ],
)
def(
  'Date',
  'NETWORKDAYS(start_date, end_date, [holidays])',
  'Working days (Monday–Friday) between two dates inclusive, excluding holidays.',
  (a) => {
    const s = dateOf(scalar(a, 0)),
      e = dateOf(scalar(a, 1))
    const holidays = new Set(a.has(2) ? collectNumbers([a.get(2)], a.ctx).map(Math.floor) : [])
    const [lo, hi] = s <= e ? [s, e] : [e, s]
    if (hi - lo > 1_000_000) return err('#NUM!', 'NETWORKDAYS span is too long.')
    let n = 0
    for (let d = lo; d <= hi; d++) {
      const w = serialParts(d).weekday
      if (w !== 0 && w !== 6 && !holidays.has(d)) n++
    }
    return s <= e ? n : -n
  },
  [
    ['=NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,7))', '5'],
    ['=NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,7),DATE(2024,1,1))', '4'],
  ],
)
def(
  'Date',
  'DAYS(end_date, start_date)',
  'Number of days between two dates.',
  S((e, s) => dateOf(e) - dateOf(s)),
  [['=DAYS(DATE(2024,3,1),DATE(2024,2,1))', '29']],
)

/* ───────────── Arrays ───────────── */

def(
  'Array',
  'FILTER(range, condition, [if_empty])',
  'Rows (or columns) of a range where the condition is TRUE. Spills.',
  (a) => {
    const m = toMatrix(a.get(0), a.ctx)
    const cond = toMatrix(a.get(1), a.ctx)
    const keep = (x: Scalar) => {
      if (isError(x)) throw x
      return bool(x)
    }
    let out: Matrix
    if (cond[0].length === 1 && cond.length === m.length) out = m.filter((_, i) => keep(cond[i][0]))
    else if (cond.length === 1 && cond[0].length === m[0].length) {
      const cols = cond[0].map(keep)
      out = m.map((row) => row.filter((_, j) => cols[j]))
      if (!out[0].length) out = []
    } else
      return err('#VALUE!', 'FILTER condition must be one row or column matching the size of range.')
    if (!out.length) return a.has(2) ? a.get(2) : err('#N/A', 'FILTER found no matching rows.')
    return out
  },
  [
    ['=FILTER({1;2;3},{1;2;3}>1)', '{2;3}'],
    ['=FILTER({1,2,3},{TRUE,FALSE,TRUE})', '{1,3}'],
    ['=FILTER({1;2},{FALSE;FALSE},"none")', 'none'],
    ['=FILTER({1;2},{FALSE;FALSE})', '#N/A'],
  ],
)
function sortRows(m: Matrix, keys: { values: Scalar[]; desc: boolean }[]) {
  const idx = m.map((_, i) => i)
  idx.sort((x, y) => {
    for (const k of keys) {
      const c = sortCompare(k.values[x], k.values[y], k.desc)
      if (c) return c
    }
    return x - y
  })
  return idx.map((i) => m[i])
}
def(
  'Array',
  'SORT(range, [sort_column], [is_ascending], [by_column])',
  'Sorted copy of a range (stable; blanks last). Spills.',
  (a) => {
    let m = toMatrix(a.get(0), a.ctx)
    const byCol = a.has(3) ? bool(scalar(a, 3)) : false
    if (byCol) m = transpose(m)
    const col = a.has(1) ? int(scalar(a, 1)) : 1
    if (col < 1 || col > m[0].length) return err('#VALUE!', 'SORT sort_column is outside the range.')
    const order = a.has(2) ? scalar(a, 2) : 1
    const desc = typeof order === 'boolean' ? !order : num(order) === -1
    if (typeof order !== 'boolean' && ![1, -1].includes(num(order)))
      return err('#VALUE!', 'SORT order must be 1 or -1.')
    const out = sortRows(m, [{ values: m.map((r) => r[col - 1]), desc }])
    return byCol ? transpose(out) : out
  },
  [
    ['=SORT({3;1;2})', '{1;2;3}'],
    ['=SORT({3;1;2},1,-1)', '{3;2;1}'],
    ['=SORT({"b",1;"a",2},2,FALSE)', '{a,2;b,1}'],
  ],
  { notes: 'is_ascending accepts TRUE/FALSE (Sheets) or 1/-1 (Excel).' },
)
def(
  'Array',
  'SORTBY(range, by_range1, [order1, ...])',
  'Sorts a range by other ranges (stable; blanks last). Spills.',
  (a) => {
    const m = toMatrix(a.get(0), a.ctx)
    const keys: { values: Scalar[]; desc: boolean }[] = []
    for (let i = 1; i < a.n; i += 2) {
      const by = toMatrix(a.get(i), a.ctx)
      const values = by[0].length === 1 ? by.map((r) => r[0]) : by.length === 1 ? by[0] : null
      if (!values || values.length !== m.length)
        return err('#VALUE!', 'SORTBY ranges must have the same number of rows as range.')
      const order = i + 1 < a.n && a.has(i + 1) ? num(scalar(a, i + 1)) : 1
      keys.push({ values, desc: order === -1 })
    }
    return sortRows(m, keys)
  },
  [['=SORTBY({"a";"b";"c"},{3;1;2})', '{b;c;a}']],
)
def(
  'Array',
  'UNIQUE(range, [by_column], [exactly_once])',
  'Distinct rows (case-insensitive) in first-seen order. Spills.',
  (a) => {
    let m = toMatrix(a.get(0), a.ctx)
    const byCol = a.has(1) ? bool(scalar(a, 1)) : false
    const once = a.has(2) ? bool(scalar(a, 2)) : false
    if (byCol) m = transpose(m)
    const counts = new Map<string, number>()
    const keys = m.map((row) => row.map(valueKey).join('\u0000'))
    for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1)
    const seen = new Set<string>()
    let out = m.filter((_, i) => {
      const k = keys[i]
      if (once) return counts.get(k) === 1
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
    if (!out.length) return err('#N/A', 'UNIQUE found no values that appear exactly once.')
    if (byCol) out = transpose(out)
    return out
  },
  [
    ['=UNIQUE({"a";"b";"A";"c"})', '{a;b;c}'],
    ['=UNIQUE({1;2;2;3},,TRUE)', '{1;3}'],
  ],
)
def(
  'Array',
  'SEQUENCE(rows, [columns], [start], [step])',
  'A grid of sequential numbers. Spills.',
  (a) => {
    const rows = int(opt(a, 0), 1),
      cols = int(opt(a, 1), 1)
    const start = num(opt(a, 2), 1),
      step = num(opt(a, 3), 1)
    if (rows < 1 || cols < 1) return err('#VALUE!', 'SEQUENCE rows and columns must be 1 or more.')
    if (rows * cols > a.ctx.maxCells) return err('#NUM!', 'SEQUENCE would create too many cells.')
    a.ctx.tick(rows * cols)
    const out: Matrix = []
    for (let r = 0; r < rows; r++) {
      const row: Scalar[] = []
      for (let c = 0; c < cols; c++) row.push(start + (r * cols + c) * step)
      out.push(row)
    }
    return out
  },
  [
    ['=SEQUENCE(3)', '{1;2;3}'],
    ['=SEQUENCE(2,2,0,10)', '{0,10;20,30}'],
  ],
)
def(
  'Array',
  'TRANSPOSE(range)',
  'Swaps rows and columns. Spills.',
  (a) => transpose(toMatrix(a.get(0), a.ctx)),
  [['=TRANSPOSE({1,2,3})', '{1;2;3}']],
)

/* ───────────── Financial ───────────── */

function pv(rate: number, n: number, pmt: number, fv: number, type: number) {
  if (rate === 0) return -(fv + pmt * n)
  const f = Math.pow(1 + rate, n)
  return -(fv + (pmt * (1 + rate * type) * (f - 1)) / rate) / f
}
function fv(rate: number, n: number, pmt: number, pvv: number, type: number) {
  if (rate === 0) return -(pvv + pmt * n)
  const f = Math.pow(1 + rate, n)
  return -(pvv * f + (pmt * (1 + rate * type) * (f - 1)) / rate)
}
def(
  'Financial',
  'PMT(rate, nper, pv, [fv], [type])',
  'Periodic payment for a loan or annuity.',
  S((r, n, p, f, t) => {
    const rate = num(r),
      nper = num(n),
      pvv = num(p),
      fvv = num(f, 0),
      type = num(t, 0)
    if (nper === 0) return err('#NUM!', 'PMT nper cannot be 0.')
    if (rate === 0) return -(pvv + fvv) / nper
    const k = Math.pow(1 + rate, nper)
    return finite((-rate * (fvv + pvv * k)) / ((1 + rate * type) * (k - 1)))
  }),
  [
    ['=ROUND(PMT(0.05/12,360,200000),2)', '-1073.64'],
    ['=PMT(0,10,1000)', '-100'],
  ],
)
def(
  'Financial',
  'FV(rate, nper, pmt, [pv], [type])',
  'Future value of periodic payments.',
  S((r, n, p, v, t) => finite(fv(num(r), num(n), num(p), num(v, 0), num(t, 0)))),
  [
    ['=ROUND(FV(0.05,10,-100),2)', '1257.79'],
    ['=FV(0,10,-100)', '1000'],
  ],
)
def(
  'Financial',
  'PV(rate, nper, pmt, [fv], [type])',
  'Present value of periodic payments.',
  S((r, n, p, f, t) => finite(pv(num(r), num(n), num(p), num(f, 0), num(t, 0)))),
  [['=ROUND(PV(0.05,10,-100),2)', '772.17']],
)
def(
  'Financial',
  'NPV(rate, value1, [value2, ...])',
  'Net present value of future cash flows at the end of each period.',
  (a) => {
    const rate = num(scalar(a, 0))
    const flows = nums(a, 1)
    return finite(flows.reduce((s, x, i) => s + x / Math.pow(1 + rate, i + 1), 0))
  },
  [['=ROUND(NPV(0.1,-1000,500,600),2)', '-45.08']],
)
def(
  'Financial',
  'IRR(cashflow_amounts, [rate_guess])',
  'Internal rate of return of periodic cash flows.',
  (a) => {
    const flows = collectNumbers([a.get(0)], a.ctx)
    if (!flows.some((x) => x > 0) || !flows.some((x) => x < 0))
      return err('#NUM!', 'IRR needs at least one positive and one negative cash flow.')
    const guess = a.has(1) ? num(scalar(a, 1)) : 0.1
    const f = (r: number) => flows.reduce((s, x, i) => s + x / Math.pow(1 + r, i), 0)
    const r = newton(f, guess)
    return Number.isFinite(r) ? r : err('#NUM!', 'IRR did not converge. Try a different rate_guess.')
  },
  [['=ROUND(IRR({-1000,300,400,500}),4)', '0.089']],
)
def(
  'Financial',
  'RATE(nper, pmt, pv, [fv], [type], [guess])',
  'Interest rate per period of an annuity.',
  (a) => {
    const n = num(scalar(a, 0)),
      pmt = num(scalar(a, 1)),
      pvv = num(scalar(a, 2))
    const fvv = a.has(3) ? num(scalar(a, 3)) : 0,
      type = a.has(4) ? num(scalar(a, 4)) : 0
    const guess = a.has(5) ? num(scalar(a, 5)) : 0.1
    const f = (r: number) =>
      Math.abs(r) < 1e-12
        ? pvv + pmt * n + fvv
        : pvv * Math.pow(1 + r, n) + (pmt * (1 + r * type) * (Math.pow(1 + r, n) - 1)) / r + fvv
    const r = newton(f, guess)
    return Number.isFinite(r) ? r : err('#NUM!', 'RATE did not converge. Try a different guess.')
  },
  [['=ROUND(RATE(10,-100,800),4)', '0.0428']],
)

/* ───────────── Info ───────────── */

def(
  'Info',
  'ISBLANK(value)',
  'TRUE for an empty cell.',
  S((x) => x === null || x === undefined, true),
  [['=ISBLANK("")', 'FALSE']],
)
def(
  'Info',
  'ISNUMBER(value)',
  'TRUE for a number.',
  S((x) => typeof x === 'number', true),
  [
    ['=ISNUMBER(5)', 'TRUE'],
    ['=ISNUMBER("5")', 'FALSE'],
  ],
)
def(
  'Info',
  'ISTEXT(value)',
  'TRUE for text.',
  S((x) => typeof x === 'string', true),
  [['=ISTEXT("a")', 'TRUE']],
)
def(
  'Info',
  'ISERROR(value)',
  'TRUE for any error value.',
  S((x) => isError(x), true),
  [['=ISERROR(1/0)', 'TRUE']],
)
def(
  'Info',
  'ISNA(value)',
  'TRUE for #N/A.',
  S((x) => isError(x) && x.code === '#N/A', true),
  [['=ISNA(NA())', 'TRUE']],
)
def(
  'Info',
  'NA()',
  'The #N/A error (value not available).',
  () => err('#N/A', 'Value not available (NA()).'),
  [['=NA()', '#N/A']],
)

/* ───────────── Registry API ───────────── */

export function functionList(): FunctionSpec[] {
  return [...defs.values()].sort((a, b) => a.name.localeCompare(b.name))
}
export function getFunction(name: string): FunctionSpec | undefined {
  return defs.get(name.toUpperCase())
}
/** Full definition including the implementation (used by the evaluator). */
export function getDefinition(name: string): FunctionDef | undefined {
  return defs.get(name.toUpperCase())
}
/** Frequently used functions, suggested ahead of rarer ones that share a prefix. */
const COMMON = [
  'SUM',
  'AVERAGE',
  'COUNT',
  'COUNTA',
  'IF',
  'MIN',
  'MAX',
  'ROUND',
  'VLOOKUP',
  'XLOOKUP',
  'SUMIF',
  'COUNTIF',
  'IFERROR',
  'TODAY',
  'CONCATENATE',
  'LEN',
  'TEXT',
  'DATE',
  'INDEX',
  'MATCH',
  'AND',
  'OR',
]
const commonRank = new Map(COMMON.map((n, i) => [n, i]))

/**
 * Functions whose name starts with `prefix`: an exact match first, then common functions, then by
 * length and name (so "SU" offers SUM before SUBSTITUTE).
 */
export function completeFunctions(prefix: string, limit = 12): FunctionSpec[] {
  const p = prefix.toUpperCase()
  if (!p) return []
  const rank = (f: FunctionSpec) => (f.name === p ? -1 : (commonRank.get(f.name) ?? COMMON.length))
  return functionList()
    .filter((f) => f.name.startsWith(p))
    .sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length || a.name.localeCompare(b.name))
    .slice(0, limit)
}

/** Display of a value as used in examples: scalars as shown in a cell, arrays as {a,b;c,d}. */
export function exampleDisplay(v: Value): string {
  if (isMatrix(v)) return '{' + v.map((row) => row.map(displayScalar).join(',')).join(';') + '}'
  return displayScalar(v)
}

const CATEGORY_ORDER: FunctionCategory[] = [
  'Math',
  'Statistical',
  'Logical',
  'Lookup',
  'Text',
  'Date',
  'Array',
  'Financial',
  'Info',
]
const md = (s: string) => s.replace(/\|/g, '\\|')

/** Markdown compatibility table generated from the registry (written to FUNCTIONS.md). */
export function functionTable(): string {
  const lines = [
    '# Sheets function compatibility',
    '',
    'Generated from `calc/functions.ts` by `functionTable()`; `functions.test.ts` checks that this file is current',
    'and evaluates every listed behavior. Results are shown as a cell displays them (general number format);',
    'arrays are written `{row1;row2}` with `,` between columns. Dates are serial numbers counted from',
    '1899-12-30. Functions not listed return `#NAME?`.',
    '',
    `${defs.size} functions.`,
    '',
  ]
  for (const cat of CATEGORY_ORDER) {
    const list = functionList().filter((f) => f.category === cat)
    if (!list.length) continue
    lines.push(
      '## ' + cat,
      '',
      '| Function | Syntax | Tested behaviors | Notes |',
      '| --- | --- | --- | --- |',
    )
    for (const f of list) {
      const tests = f.examples.map(([x, y]) => '`' + md(x) + '` → `' + md(y) + '`').join('<br>')
      lines.push(
        '| ' +
          f.name +
          ' | `' +
          md(f.syntax) +
          '` | ' +
          (tests || '—') +
          ' | ' +
          md(f.description + (f.notes ? ' ' + f.notes : '')) +
          ' |',
      )
    }
    lines.push('')
  }
  return lines.join('\n')
}
