// Value semantics shared by the calculation engine, formatting, import and the grid.
//
// • Scalars: number | string | boolean | null (blank) | CalcError. Arrays are rectangular Scalar[][].
// • Dates are serial day numbers counted from 1899-12-30 (UTC), so 1 = 1899-12-31 and
//   45658 = 2025-01-01, matching modern spreadsheet serials after March 1900. Time is the fraction.
// • Locale: en-US first (decimal point '.', thousands ',', argument separator ',', M/D/Y dates).
// • Precision: arithmetic uses IEEE doubles; display and equality round to 15 significant digits.

export const ERROR_CODES = [
  '#DIV/0!',
  '#REF!',
  '#NAME?',
  '#VALUE!',
  '#N/A',
  '#NUM!',
  '#SPILL!',
  '#CYCLE!',
  '#ERROR!',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

/** An error value. `detail` is an actionable, human-readable explanation. */
export class CalcError {
  constructor(
    readonly code: ErrorCode,
    readonly detail?: string,
  ) {}
  toString() {
    return this.code
  }
}
export const isError = (v: unknown): v is CalcError => v instanceof CalcError
export const err = (code: ErrorCode, detail?: string) => new CalcError(code, detail)

export type Scalar = number | string | boolean | null | CalcError
/** Rectangular, at least 1×1. */
export type Matrix = Scalar[][]
export type Value = Scalar | Matrix
export const isMatrix = (v: unknown): v is Matrix => Array.isArray(v)

/** Default explanation per error code, shown when no specific detail is available. */
export const ERROR_HELP: Record<ErrorCode, string> = {
  '#DIV/0!':
    'A number was divided by zero or by an empty cell. Check the divisor or wrap the formula in IFERROR.',
  '#REF!':
    'The formula refers to a cell, row, column or tab that no longer exists. Re-enter the reference.',
  '#NAME?':
    'Unknown function or named range. Check the spelling, or define the name in Data › Named ranges.',
  '#VALUE!': 'A value has the wrong type, for example text where a number is expected.',
  '#N/A': 'A lookup did not find a match. Check the search key, or use IFNA to supply a fallback.',
  '#NUM!': 'The result is not a valid number (too large, negative square root, or no convergence).',
  '#SPILL!': 'The array result cannot spill because cells in its output area are not empty. Clear them.',
  '#CYCLE!': 'The formula depends on its own result. Remove one of the references in the cycle.',
  '#ERROR!': 'The formula could not be read. Check parentheses, commas and quotes.',
}
export function explainError(e: CalcError) {
  return e.detail ?? ERROR_HELP[e.code]
}
export function errorFromText(text: string): CalcError | null {
  const upper = text.trim().toUpperCase()
  return (ERROR_CODES as readonly string[]).includes(upper) ? new CalcError(upper as ErrorCode) : null
}

/* ───────────── Precision ───────────── */

/** Round to `digits` significant digits (default 15, like spreadsheet display and comparison). */
export function roundSig(n: number, digits = 15) {
  if (!Number.isFinite(n) || n === 0) return n
  return Number(n.toPrecision(digits))
}

/** General number display: up to 15 significant digits, exponent for very large or small values. */
export function formatGeneral(n: number): string {
  if (Number.isNaN(n)) return '#NUM!'
  if (!Number.isFinite(n)) return '#NUM!'
  if (n === 0) return '0'
  const a = Math.abs(n)
  if (a >= 1e15 || a < 1e-9) {
    const [m, e] = roundSig(n, 6).toExponential().split('e')
    const exp = Number(e)
    return m.replace(/\.?0+$/, '') + 'E' + (exp < 0 ? '-' : '+') + String(Math.abs(exp)).padStart(2, '0')
  }
  const s = String(roundSig(n, 15))
  if (!/e/i.test(s)) return s
  // toPrecision may still produce exponent notation for small numbers; expand it.
  return roundSig(n, 15)
    .toFixed(Math.min(20, Math.max(0, 15 - Math.floor(Math.log10(a)))))
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '')
}

/** Equality used by `=`, lookups and criteria: numbers compare at 15 significant digits, text case-insensitively. */
export function valuesEqual(a: Scalar, b: Scalar): boolean {
  if (a === null) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0
  if (b === null) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0
  if (typeof a === 'number' && typeof b === 'number') return roundSig(a) === roundSig(b)
  if (typeof a === 'string' && typeof b === 'string') return a.toLowerCase() === b.toLowerCase()
  if (isError(a) && isError(b)) return a.code === b.code
  return a === b
}

const typeRank = (v: Scalar) =>
  typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : typeof v === 'boolean' ? 2 : isError(v) ? 3 : 4

/**
 * Comparison for `<`, `>`, MATCH and sorting of non-blank values: numbers < text < booleans < errors.
 * Text compares case-insensitively. Blank compares as 0, '' or FALSE against the other operand.
 */
export function compareValues(a: Scalar, b: Scalar): number {
  if (a === null) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0
  if (b === null) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0
  const ra = typeRank(a),
    rb = typeRank(b)
  if (ra !== rb) return ra - rb
  if (typeof a === 'number' && typeof b === 'number') {
    const x = roundSig(a),
      y = roundSig(b)
    return x < y ? -1 : x > y ? 1 : 0
  }
  if (typeof a === 'string' && typeof b === 'string') {
    const x = a.toLowerCase(),
      y = b.toLowerCase()
    return x < y ? -1 : x > y ? 1 : 0
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  if (isError(a) && isError(b)) return ERROR_CODES.indexOf(a.code) - ERROR_CODES.indexOf(b.code)
  return 0
}

/** Sort order for sorting records: like compareValues but blanks (and '') always sort last. */
export function sortCompare(a: Scalar, b: Scalar, desc = false): number {
  const ba = a === null || a === '',
    bb = b === null || b === ''
  if (ba || bb) return ba === bb ? 0 : ba ? 1 : -1
  const c = compareValues(a, b)
  return desc ? -c : c
}

/* ───────────── Dates ───────────── */

const DAY_MS = 86_400_000
export const EPOCH_MS = Date.UTC(1899, 11, 30)

/** Serial number for a calendar date. Months and days overflow like DATE (month 13 → next January). */
export function dateSerial(y: number, m: number, d: number) {
  return Math.round((Date.UTC(y, m - 1, d) - EPOCH_MS) / DAY_MS)
}
export function timeFraction(h: number, min: number, s: number) {
  return (h * 3600 + min * 60 + s) / 86400
}
export type DateParts = {
  y: number
  m: number
  d: number
  hh: number
  mm: number
  ss: number
  weekday: number
}
/** Calendar parts of a serial (weekday 0 = Sunday). */
export function serialParts(serial: number): DateParts {
  const ms = EPOCH_MS + Math.round((serial * DAY_MS) / 1000) * 1000
  const dt = new Date(ms)
  return {
    y: dt.getUTCFullYear(),
    m: dt.getUTCMonth() + 1,
    d: dt.getUTCDate(),
    hh: dt.getUTCHours(),
    mm: dt.getUTCMinutes(),
    ss: dt.getUTCSeconds(),
    weekday: dt.getUTCDay(),
  }
}
/** Serial for a JavaScript Date, using its local calendar fields (for TODAY/NOW). */
export function serialFromDate(date: Date, withTime = true) {
  const day = dateSerial(date.getFullYear(), date.getMonth() + 1, date.getDate())
  return withTime ? day + timeFraction(date.getHours(), date.getMinutes(), date.getSeconds()) : day
}

export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

function validYmd(y: number, m: number, d: number) {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 9999) return false
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCMonth() === m - 1
}
function parseTime(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*([ap]\.?m\.?)?$/i.exec(s.trim())
  if (!m) return null
  let h = Number(m[1])
  const min = Number(m[2]),
    sec = m[3] ? Number(m[3]) : 0
  if (m[4]) {
    if (h < 1 || h > 12) return null
    const pm = m[4].toLowerCase().startsWith('p')
    h = (h % 12) + (pm ? 12 : 0)
  }
  if (h > 23 || min > 59 || sec >= 60) return null
  return timeFraction(h, min, sec)
}

/**
 * Parse date/time text in en-US forms: 2024-01-31, 2024-01-31 13:45[:00], 2024-01-31T13:45,
 * 1/31/2024, 1/31/24, Jan 31 2024, 31 Jan 2024, January 31, 2024, 13:45, 1:45 PM.
 */
export function parseDateText(
  text: string,
): { serial: number; kind: 'date' | 'time' | 'datetime' } | null {
  const s = text.trim()
  if (!s || s.length > 40) return null
  const time = parseTime(s)
  if (time !== null) return { serial: time, kind: 'time' }
  let datePart = s,
    timePart = ''
  const split = /^(.*?\d)(?:[T ]+)(\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[ap]\.?m\.?)?)$/i.exec(s)
  if (split) {
    datePart = split[1]
    timePart = split[2]
  }
  let y = 0,
    m = 0,
    d = 0
  let match: RegExpExecArray | null
  if ((match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(datePart))) {
    y = +match[1]
    m = +match[2]
    d = +match[3]
  } else if ((match = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(datePart))) {
    m = +match[1]
    d = +match[2]
    y = +match[3]
    if (match[3].length === 2) y += y < 30 ? 2000 : 1900
  } else {
    const monthIdx = (name: string) =>
      MONTHS.findIndex((x) => x.toLowerCase().startsWith(name.toLowerCase()) && name.length >= 3)
    if ((match = /^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})$/.exec(datePart))) {
      m = monthIdx(match[1]) + 1
      d = +match[2]
      y = +match[3]
    } else if ((match = /^(\d{1,2}) ([A-Za-z]{3,9})\.?,? (\d{4})$/.exec(datePart))) {
      d = +match[1]
      m = monthIdx(match[2]) + 1
      y = +match[3]
    } else return null
  }
  if (!validYmd(y, m, d)) return null
  const day = dateSerial(y, m, d)
  if (!timePart) return { serial: day, kind: 'date' }
  const t = parseTime(timePart)
  if (t === null) return null
  return { serial: day + t, kind: 'datetime' }
}

/* ───────────── Literals ───────────── */

export type LiteralKind =
  | 'blank'
  | 'number'
  | 'percent'
  | 'currency'
  | 'date'
  | 'time'
  | 'datetime'
  | 'boolean'
  | 'error'
  | 'text'

const NUMBER = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:[eE][+-]?\d+)?$/
function plainNumber(s: string): number | null {
  if (!s || !NUMBER.test(s) || !/\d/.test(s.replace(/[eE][+-]?\d+$/, ''))) return null
  const n = Number(s.replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

/** True for raw input that is a formula. */
export const isFormula = (raw: string | undefined): raw is string =>
  !!raw && raw.length > 1 && raw[0] === '='

/**
 * The value of a literal (non-formula) cell input. Raw text is never rewritten; this only decides how
 * it calculates. Rules:
 * • '' → blank. A leading apostrophe forces text (the apostrophe is not part of the value).
 * • `asText` (text number format) → text.
 * • Zero-prefixed integers such as "00123" stay text so IDs and postal codes keep their zeros.
 * • TRUE/FALSE → boolean; "#N/A" and other error codes → that error.
 * • 1234, -1,234.5, 1e3 → number; 12% → 0.12; $1,200.50 and -$5 → currency number.
 * • Dates and times (see parseDateText) → serial number.
 * • Anything else → text.
 */
export function parseLiteral(
  raw: string | undefined,
  asText = false,
): { value: Scalar; kind: LiteralKind } {
  if (raw === undefined || raw === '') return { value: null, kind: 'blank' }
  if (raw[0] === "'") return { value: raw.slice(1), kind: 'text' }
  if (asText) return { value: raw, kind: 'text' }
  const s = raw.trim()
  if (!s) return { value: raw, kind: 'text' }
  if (/^[+-]?0\d+$/.test(s)) return { value: raw, kind: 'text' }
  const upper = s.toUpperCase()
  if (upper === 'TRUE' || upper === 'FALSE') return { value: upper === 'TRUE', kind: 'boolean' }
  const e = errorFromText(s)
  if (e) return { value: e, kind: 'error' }
  const n = plainNumber(s)
  if (n !== null) return { value: n, kind: 'number' }
  if (s.endsWith('%')) {
    const p = plainNumber(s.slice(0, -1).trim())
    if (p !== null) return { value: p / 100, kind: 'percent' }
  }
  const cur = /^([+-]?)\$\s?(.+)$/.exec(s) ?? /^\$([+-])(.+)$/.exec(s)
  if (cur) {
    const p = plainNumber(cur[2])
    if (p !== null && !/^[+-]/.test(cur[2])) return { value: cur[1] === '-' ? -p : p, kind: 'currency' }
  }
  const date = parseDateText(s)
  if (date) return { value: date.serial, kind: date.kind }
  return { value: raw, kind: 'text' }
}

/* ───────────── Coercion ───────────── */

/** Number for arithmetic: blank → 0, TRUE → 1, numeric/date text → number, other text → #VALUE!. */
export function toNumber(v: Scalar): number | CalcError {
  if (typeof v === 'number') return v
  if (v === null) return 0
  if (typeof v === 'boolean') return v ? 1 : 0
  if (isError(v)) return v
  const lit = parseLiteral(v)
  if (typeof lit.value === 'number') return lit.value
  if (v.trim() === '') return err('#VALUE!', 'Expected a number but found empty text.')
  return err('#VALUE!', 'Expected a number but found text “' + truncate(v) + '”.')
}

/** Text for concatenation and text functions: numbers in general format, TRUE/FALSE, blank ''. */
export function toText(v: Scalar): string | CalcError {
  if (typeof v === 'string') return v
  if (v === null) return ''
  if (typeof v === 'number') return formatGeneral(v)
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  return v
}

/** Boolean for logical tests: numbers ≠ 0, "TRUE"/"FALSE" text, blank FALSE; other text #VALUE!. */
export function toBoolean(v: Scalar): boolean | CalcError {
  if (typeof v === 'boolean') return v
  if (v === null) return false
  if (typeof v === 'number') return v !== 0
  if (isError(v)) return v
  const u = v.trim().toUpperCase()
  if (u === 'TRUE') return true
  if (u === 'FALSE') return false
  return err('#VALUE!', 'Expected TRUE or FALSE but found text “' + truncate(v) + '”.')
}

export function truncate(s: string, n = 40) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s
}

/** Plain display of a computed value without a number format (general). */
export function displayScalar(v: Scalar): string {
  if (v === null) return ''
  if (typeof v === 'number') return formatGeneral(v)
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (isError(v)) return v.code
  return v
}
