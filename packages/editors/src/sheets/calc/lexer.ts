// Tokenizer for formula text (without the leading '='). Lossless: concatenating the token texts
// reproduces the input, so reference rewriting can replace individual tokens and keep everything
// else (spacing, function case, strings) exactly as typed.
import { columnIndex, MAX_COLS, MAX_ROWS } from '../addresses'
import { ERROR_CODES } from './values'

export type TokenType =
  | 'number'
  | 'string'
  | 'bool'
  | 'error'
  /** Cell, range, whole row/column reference, optionally sheet-qualified: A1, $B$2, A1:B5, A:A, 1:3, 'My tab'!C4 */
  | 'ref'
  /** Identifier not followed by '(' (named range, or TRUE/FALSE handled as bool) */
  | 'name'
  /** Identifier followed by '(' */
  | 'func'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'semicolon'
  | 'lbrace'
  | 'rbrace'
  | 'space'
  | 'invalid'
export type Token = { type: TokenType; text: string; start: number; end: number }

const SPACE = /\s+/y
const NUMBER = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y
const IDENT = /[A-Za-z_\\][A-Za-z0-9_.]*/y
const QUOTED_SHEET = /'((?:[^']|'')+)'!/y
const PLAIN_SHEET = /([A-Za-z_][A-Za-z0-9_.]*)!/y
// Reference bodies, longest alternatives first.
const CELL_RANGE = /\$?[A-Za-z]{1,3}\$?\d{1,7}(?::\$?[A-Za-z]{1,3}\$?\d{1,7})?/y
const COL_RANGE = /\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}/y
const ROW_RANGE = /\$?\d{1,7}:\$?\d{1,7}/y
const IDENT_CHAR = /[A-Za-z0-9_.(]/

function stickyMatch(re: RegExp, s: string, at: number) {
  re.lastIndex = at
  const m = re.exec(s)
  return m ? m[0] : null
}

/** Length of a reference body at `at`, or 0. Rejects matches followed by identifier characters or '('. */
function refBody(s: string, at: number): number {
  for (const re of [CELL_RANGE, COL_RANGE, ROW_RANGE]) {
    const m = stickyMatch(re, s, at)
    if (!m) continue
    const next = s[at + m.length]
    if (next !== undefined && IDENT_CHAR.test(next)) continue
    if (!parseRefBody(m)) continue
    return m.length
  }
  return 0
}

/** Tokenize formula text (no leading '='). Never throws; concatenating token texts reproduces the input. */
export function tokenize(formula: string): Token[] {
  const out: Token[] = []
  const s = formula
  let i = 0
  const push = (type: TokenType, len: number) => {
    out.push({ type, text: s.slice(i, i + len), start: i, end: i + len })
    i += len
  }
  while (i < s.length) {
    const ch = s[i]
    let m: string | null
    if ((m = stickyMatch(SPACE, s, i))) {
      push('space', m.length)
      continue
    }
    if (ch === '"') {
      let j = i + 1
      for (;;) {
        if (j >= s.length) {
          j = -1
          break
        }
        if (s[j] === '"') {
          if (s[j + 1] === '"') j += 2
          else break
        } else j++
      }
      if (j < 0) push('invalid', s.length - i)
      else push('string', j + 1 - i)
      continue
    }
    if (ch === '#') {
      const rest = s.slice(i).toUpperCase()
      const code = ERROR_CODES.find((c) => rest.startsWith(c))
      if (code) push('error', code.length)
      else push('invalid', 1)
      continue
    }
    if (ch === "'") {
      const sheet = stickyMatch(QUOTED_SHEET, s, i)
      if (sheet) {
        const body = refBody(s, i + sheet.length)
        if (body) push('ref', sheet.length + body)
        else push('invalid', sheet.length)
      } else push('invalid', s.length - i)
      continue
    }
    if (/[A-Za-z_$\\]/.test(ch)) {
      const ident = ch === '$' ? null : stickyMatch(IDENT, s, i)
      if (ident && s[i + ident.length] === '(') {
        push('func', ident.length)
        continue
      }
      const sheet = ch === '$' ? null : stickyMatch(PLAIN_SHEET, s, i)
      if (sheet) {
        const body = refBody(s, i + sheet.length)
        if (body) push('ref', sheet.length + body)
        else push('invalid', sheet.length)
        continue
      }
      const body = refBody(s, i)
      if (body) {
        push('ref', body)
        continue
      }
      if (ident) {
        const upper = ident.toUpperCase()
        push(upper === 'TRUE' || upper === 'FALSE' ? 'bool' : 'name', ident.length)
      } else push('invalid', 1)
      continue
    }
    if (/[0-9.]/.test(ch)) {
      const body = /\d/.test(ch) ? refBody(s, i) : 0
      if (body && /^\$?\d+:\$?\d+$/.test(s.slice(i, i + body))) {
        push('ref', body)
        continue
      }
      if ((m = stickyMatch(NUMBER, s, i))) {
        push('number', m.length)
        continue
      }
      push('invalid', 1)
      continue
    }
    const two = s.slice(i, i + 2)
    if (two === '<=' || two === '>=' || two === '<>') {
      push('op', 2)
      continue
    }
    if ('+-*/^&=<>%:'.includes(ch)) {
      push('op', 1)
      continue
    }
    if (ch === '(') push('lparen', 1)
    else if (ch === ')') push('rparen', 1)
    else if (ch === ',') push('comma', 1)
    else if (ch === ';') push('semicolon', 1)
    else if (ch === '{') push('lbrace', 1)
    else if (ch === '}') push('rbrace', 1)
    else push('invalid', 1)
  }
  return out
}

/** One end of a reference. r or c is -1 when the reference spans whole columns or rows. */
export type RefEnd = { r: number; c: number; absR: boolean; absC: boolean }
export type RefParts = {
  /** Unquoted sheet name, when qualified. */
  sheet?: string
  /** Raw prefix including '!' ('' when unqualified). */
  prefix: string
  kind: 'cell' | 'range' | 'cols' | 'rows'
  a: RefEnd
  b: RefEnd
}

function parseEnd(text: string, kind: 'cell' | 'col' | 'row'): RefEnd | null {
  if (kind === 'cell') {
    const m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d+)$/.exec(text)
    if (!m) return null
    const c = columnIndex(m[2]),
      r = Number(m[4]) - 1
    if (r < 0 || r >= MAX_ROWS || c >= MAX_COLS) return null
    return { r, c, absR: m[3] === '$', absC: m[1] === '$' }
  }
  if (kind === 'col') {
    const m = /^(\$?)([A-Za-z]{1,3})$/.exec(text)
    if (!m) return null
    const c = columnIndex(m[2])
    if (c >= MAX_COLS) return null
    return { r: -1, c, absR: false, absC: m[1] === '$' }
  }
  const m = /^(\$?)(\d+)$/.exec(text)
  if (!m) return null
  const r = Number(m[2]) - 1
  if (r < 0 || r >= MAX_ROWS) return null
  return { r, c: -1, absR: m[1] === '$', absC: false }
}

function parseRefBody(body: string): Omit<RefParts, 'prefix' | 'sheet'> | null {
  const parts = body.split(':')
  if (parts.length === 1) {
    const a = parseEnd(parts[0], 'cell')
    return a ? { kind: 'cell', a, b: a } : null
  }
  if (parts.length !== 2) return null
  for (const kind of ['cell', 'col', 'row'] as const) {
    const a = parseEnd(parts[0], kind),
      b = parseEnd(parts[1], kind)
    if (a && b) return { kind: kind === 'cell' ? 'range' : kind === 'col' ? 'cols' : 'rows', a, b }
  }
  return null
}

/** Split a 'ref' token's text into sheet prefix and parsed body. */
export function parseRefToken(text: string): RefParts | null {
  let prefix = '',
    sheet: string | undefined
  if (text.startsWith("'")) {
    const end = text.indexOf("'!", 1)
    // Find the closing quote that is not an escaped ''.
    let j = 1
    for (; j < text.length; j++) {
      if (text[j] === "'") {
        if (text[j + 1] === "'") j++
        else break
      }
    }
    if (j >= text.length || text[j + 1] !== '!' || end < 0) return null
    prefix = text.slice(0, j + 2)
    sheet = text.slice(1, j).replace(/''/g, "'")
  } else {
    const bang = text.indexOf('!')
    if (bang >= 0) {
      prefix = text.slice(0, bang + 1)
      sheet = text.slice(0, bang)
    }
  }
  const body = parseRefBody(text.slice(prefix.length))
  return body ? { ...body, prefix, sheet } : null
}
