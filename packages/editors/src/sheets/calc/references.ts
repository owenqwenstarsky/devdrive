// Reference discovery and rewriting on formula text.
// All functions take the full raw input including the leading '=' and return it unchanged when it is
// not a formula. Text outside references (spacing, case of functions, strings) is preserved exactly.
import { columnName, MAX_COLS, MAX_ROWS, quoteSheet, rect, type Rect } from '../addresses'
import { parseRefToken, tokenize, type RefEnd, type RefParts, type Token } from './lexer'

export type FormulaRef = {
  /** Offsets in the full formula string (including '='), end exclusive. */
  start: number
  end: number
  text: string
  /** Sheet name as written (unquoted), when qualified. */
  sheet?: string
  /** Zero-based display rectangle. Whole rows/columns use the given or default bounds. */
  rect: Rect
  whole?: 'rows' | 'cols'
  /** Named range reference (rect resolved by the caller). */
  name?: string
}

const isFormulaText = (f: string) => typeof f === 'string' && f.length > 1 && f[0] === '='

/** Tokens of a formula with offsets relative to the full string (including '='). */
function formulaTokens(formula: string): Token[] {
  return tokenize(formula.slice(1)).map((t) => ({ ...t, start: t.start + 1, end: t.end + 1 }))
}

function partsRect(
  p: RefParts,
  bounds: { rows: number; cols: number },
): { rect: Rect; whole?: 'rows' | 'cols' } {
  if (p.kind === 'cols') return { rect: rect(0, p.a.c, bounds.rows - 1, p.b.c), whole: 'cols' }
  if (p.kind === 'rows') return { rect: rect(p.a.r, 0, p.b.r, bounds.cols - 1), whole: 'rows' }
  return { rect: rect(p.a.r, p.a.c, p.b.r, p.b.c) }
}

/** References in a formula, in text order (for colored highlights and reference picking). */
export function formulaRefs(formula: string, bounds?: { rows: number; cols: number }): FormulaRef[] {
  if (!isFormulaText(formula)) return []
  const b = bounds ?? { rows: MAX_ROWS, cols: MAX_COLS }
  const out: FormulaRef[] = []
  for (const t of formulaTokens(formula)) {
    if (t.type === 'ref') {
      const p = parseRefToken(t.text)
      if (!p) continue
      out.push({ start: t.start, end: t.end, text: t.text, sheet: p.sheet, ...partsRect(p, b) })
    } else if (t.type === 'name') {
      out.push({ start: t.start, end: t.end, text: t.text, rect: rect(0, 0), name: t.text })
    }
  }
  return out
}

/* ───────────── Formatting reference parts ───────────── */

function endText(e: RefEnd, kind: RefParts['kind']) {
  if (kind === 'cols') return (e.absC ? '$' : '') + columnName(e.c)
  if (kind === 'rows') return (e.absR ? '$' : '') + (e.r + 1)
  return (e.absC ? '$' : '') + columnName(e.c) + (e.absR ? '$' : '') + (e.r + 1)
}
function refText(prefix: string, kind: RefParts['kind'], a: RefEnd, b: RefEnd) {
  if (kind === 'cell') return prefix + endText(a, kind)
  return prefix + endText(a, kind) + ':' + endText(b, kind)
}

/** Replace ref tokens using `fn`; returning undefined keeps the original text. */
function mapRefs(formula: string, fn: (p: RefParts, t: Token) => string | undefined): string {
  if (!isFormulaText(formula)) return formula
  const tokens = formulaTokens(formula)
  let changed = false
  const parts = ['=']
  for (const t of tokens) {
    if (t.type === 'ref') {
      const p = parseRefToken(t.text)
      const next = p ? fn(p, t) : undefined
      if (next !== undefined && next !== t.text) {
        changed = true
        parts.push(next)
        continue
      }
    }
    parts.push(t.text)
  }
  return changed ? parts.join('') : formula
}

const REF_ERROR = '#REF!'

/** Copy/fill adjustment: shift relative row/column parts by (dr, dc). Out-of-sheet results become #REF!. */
export function shiftFormula(
  formula: string,
  dr: number,
  dc: number,
  limits?: { rows: number; cols: number },
): string {
  if (!dr && !dc) return formula
  const maxR = limits?.rows ?? MAX_ROWS,
    maxC = limits?.cols ?? MAX_COLS
  return mapRefs(formula, (p) => {
    let bad = false
    const move = (e: RefEnd): RefEnd => {
      const r = e.r < 0 || e.absR ? e.r : e.r + dr
      const c = e.c < 0 || e.absC ? e.c : e.c + dc
      if ((e.r >= 0 && (r < 0 || r >= maxR)) || (e.c >= 0 && (c < 0 || c >= maxC))) bad = true
      return { ...e, r, c }
    }
    const a = move(p.a),
      b = move(p.b)
    if (bad) return REF_ERROR
    return refText(p.prefix, p.kind, a, b)
  })
}

export type RewriteContext = {
  /** Tab ID of the cell holding the formula (unqualified references point here). */
  selfTab: string
  /** Resolve a sheet name in a formula to a tab ID (case-insensitive), undefined when unknown. */
  tabIdByName: (name: string) => string | undefined
}

/**
 * Structural edit on one axis of one tab: `map(oldIndex)` gives the new index or null when the row or
 * column was deleted. Cell references to deleted cells become #REF!; ranges shrink to surviving
 * rows/columns (all deleted → #REF!); inserts inside a range expand it; moves follow the cells.
 * Absolute and relative references are both rewritten. Whole-row/column references keep their form.
 */
export type AxisChange = { tab: string; axis: 'row' | 'col'; map: (oldIndex: number) => number | null }

/** Map a [lo, hi] span along one axis; null when every index was deleted. */
function mapSpan(lo: number, hi: number, map: (i: number) => number | null): [number, number] | null {
  let s = -1,
    e = -1
  for (let i = lo; i <= hi; i++)
    if (map(i) !== null) {
      s = i
      break
    }
  if (s < 0) return null
  for (let i = hi; i >= s; i--)
    if (map(i) !== null) {
      e = i
      break
    }
  return [map(s)!, map(e)!]
}

export function rewriteAxes(formula: string, ctx: RewriteContext, changes: AxisChange[]): string {
  if (!changes.length) return formula
  return mapRefs(formula, (p) => {
    const tab = p.sheet === undefined ? ctx.selfTab : ctx.tabIdByName(p.sheet)
    if (tab === undefined) return undefined
    let a = { ...p.a },
      b = { ...p.b }
    for (const ch of changes) {
      if (ch.tab !== tab) continue
      const key = ch.axis === 'row' ? 'r' : 'c'
      if (a[key] < 0) continue // whole columns are unaffected by row edits (and vice versa)
      if (p.kind === 'cell') {
        const n = ch.map(a[key])
        if (n === null) return REF_ERROR
        a = { ...a, [key]: n }
        b = a
        continue
      }
      const swapped = a[key] > b[key]
      const lo = swapped ? b : a,
        hi = swapped ? a : b
      const span = mapSpan(lo[key], hi[key], ch.map)
      if (!span) return REF_ERROR
      let nlo = { ...lo, [key]: span[0] },
        nhi = { ...hi, [key]: span[1] }
      if (nlo[key] > nhi[key])
        [nlo, nhi] = [
          { ...nlo, [key]: span[1] },
          { ...nhi, [key]: span[0] },
        ]
      if (swapped) {
        a = nhi
        b = nlo
      } else {
        a = nlo
        b = nhi
      }
    }
    return refText(p.prefix, p.kind, a, b)
  })
}

/**
 * Cut/paste move: references (in any formula) that point at cells inside `from` follow them to the
 * block anchored at `to`. Ranges entirely inside `from` move; ranges partly inside are unchanged.
 * `tabNameById` renders a sheet prefix when a reference moves to another tab.
 */
export function rewriteMoved(
  formula: string,
  ctx: RewriteContext & { tabNameById: (id: string) => string | undefined },
  from: { tab: string; rect: Rect },
  to: { tab: string; r: number; c: number },
): string {
  const f = from.rect
  const dr = to.r - f.r0,
    dc = to.c - f.c0
  return mapRefs(formula, (p) => {
    if (p.kind === 'cols' || p.kind === 'rows') return undefined
    const tab = p.sheet === undefined ? ctx.selfTab : ctx.tabIdByName(p.sheet)
    if (tab !== from.tab) return undefined
    const inside = (e: RefEnd) => e.r >= f.r0 && e.r <= f.r1 && e.c >= f.c0 && e.c <= f.c1
    if (!inside(p.a) || !inside(p.b)) return undefined
    const a = { ...p.a, r: p.a.r + dr, c: p.a.c + dc },
      b = { ...p.b, r: p.b.r + dr, c: p.b.c + dc }
    let prefix = p.prefix
    if (to.tab !== tab) {
      if (to.tab === ctx.selfTab) prefix = ''
      else {
        const name = ctx.tabNameById(to.tab)
        if (name === undefined) return REF_ERROR
        prefix = quoteSheet(name) + '!'
      }
    }
    return refText(prefix, p.kind, a, b)
  })
}

/** Rename sheet prefixes referring to `oldName` (case-insensitive), quoting as needed. */
export function renameSheetRefs(formula: string, oldName: string, newName: string): string {
  const lower = oldName.toLowerCase()
  return mapRefs(formula, (p) => {
    if (p.sheet === undefined || p.sheet.toLowerCase() !== lower) return undefined
    return refText(quoteSheet(newName) + '!', p.kind, p.a, p.b)
  })
}

/** References to a deleted tab become #REF!. */
export function removeSheetRefs(formula: string, name: string): string {
  const lower = name.toLowerCase()
  return mapRefs(formula, (p) =>
    p.sheet !== undefined && p.sheet.toLowerCase() === lower ? REF_ERROR : undefined,
  )
}

/* ───────────── Editing helpers ───────────── */

const PICK_AFTER = new Set(['op', 'lparen', 'comma', 'semicolon', 'lbrace'])

/** True when the caret sits where a reference may be inserted by clicking a cell (reference picking). */
export function canPickReference(formula: string, caret: number): boolean {
  if (!formula.startsWith('=') || caret < 1 || caret > formula.length) return false
  const tokens = formulaTokens(formula).filter((t) => t.type !== 'space')
  // A ref ending at the caret can be replaced; look at what precedes it.
  let i = tokens.findIndex((t) => t.end >= caret && t.start < caret)
  if (i >= 0) {
    const t = tokens[i]
    if (t.end > caret) return false // caret inside a token
    if (t.type !== 'ref') {
      if (t.type === 'op' && t.text === '%') return false
      return PICK_AFTER.has(t.type)
    }
    i -= 1
    if (i < 0) return true
    const prev = tokens[i]
    return PICK_AFTER.has(prev.type) && !(prev.type === 'op' && prev.text === '%')
  }
  // Caret after whitespace or at the start.
  const before = tokens.filter((t) => t.end <= caret)
  if (!before.length) return true
  const prev = before[before.length - 1]
  if (prev.type === 'op' && prev.text === '%') return false
  return PICK_AFTER.has(prev.type)
}

/** The reference token touching the caret (so picking replaces it while dragging), if any. */
export function refAtCaret(formula: string, caret: number): FormulaRef | undefined {
  return formulaRefs(formula).find((r) => !r.name && r.start <= caret && caret <= r.end)
}

/** Innermost function call around the caret and the zero-based argument index (argument hints). */
export function callAtCaret(formula: string, caret: number): { name: string; argIndex: number } | null {
  if (!formula.startsWith('=')) return null
  const stack: { name: string | null; argIndex: number }[] = []
  let pendingFunc: string | null = null
  for (const t of formulaTokens(formula)) {
    if (t.start >= caret) break
    if (t.type === 'func') {
      pendingFunc = t.text.toUpperCase()
      continue
    }
    if (t.type === 'lparen') {
      stack.push({ name: pendingFunc, argIndex: 0 })
    } else if (t.type === 'rparen') {
      stack.pop()
    } else if (t.type === 'comma' && stack.length) {
      stack[stack.length - 1].argIndex++
    } else if (t.type === 'string' && t.end > caret) return null
    pendingFunc = null
  }
  for (let i = stack.length - 1; i >= 0; i--) {
    const s = stack[i]
    if (s.name) return { name: s.name, argIndex: s.argIndex }
  }
  return null
}

/** The identifier being typed at the caret (function/name autocomplete), with its offsets. */
export function wordAtCaret(
  formula: string,
  caret: number,
): { text: string; start: number; end: number } | null {
  if (!formula.startsWith('=')) return null
  // Not inside a string literal.
  for (const t of formulaTokens(formula)) {
    if (!t.text.startsWith('"') || t.start >= caret) continue
    // Inside a closed string, or anywhere after the opening quote of an unterminated one.
    if ((t.type === 'string' && caret < t.end) || (t.type === 'invalid' && caret <= t.end)) return null
  }
  const word = /[A-Za-z0-9_.]/
  let start = caret,
    end = caret
  while (start > 1 && word.test(formula[start - 1])) start--
  while (end < formula.length && word.test(formula[end])) end++
  const text = formula.slice(start, end)
  if (!text || !/^[A-Za-z_]/.test(text)) return null
  if (formula[start - 1] === '!' || formula[start - 1] === '$' || formula[start - 1] === "'") return null
  return { text, start, end }
}
