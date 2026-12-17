// Conditional formatting and data validation evaluation (pure).
import type { ConditionalRule, SheetFile, SheetTab, Validation } from '../model/v2'
import {
  cellKey,
  findTab,
  parseRange,
  rectIntersection,
  resolveRange,
  tabByName,
  type Rect,
} from './addresses'
import type { SheetEngine } from './calc/graph'
import { shiftFormula } from './calc/references'
import {
  compareValues,
  isError,
  isFormula,
  isMatrix,
  parseLiteral,
  roundSig,
  toBoolean,
  valuesEqual,
  type Scalar,
  type Value,
} from './calc/values'
import { displayText } from './format'

export type RuleStyle = {
  color?: string
  fill?: string
  bold?: boolean
  italic?: boolean
  strike?: boolean
}

const first = (v: Value): Scalar => (isMatrix(v) ? (v[0]?.[0] ?? null) : v)

/** Evaluate a rule operand: '=formula' evaluated at the cell, else a typed literal. */
function operand(engine: SheetEngine, tabId: string, s: string, at: { r: number; c: number }): Scalar {
  if (isFormula(s)) return first(engine.evaluate(tabId, s, at))
  return parseLiteral(s).value
}

function hexToRgb(hex: string) {
  const n = parseInt(hex.slice(1, 7), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
function mix(a: string, b: string, t: number) {
  const x = hexToRgb(a),
    y = hexToRgb(b)
  return (
    '#' +
    x
      .map((v, i) =>
        Math.round(v + (y[i] - v) * t)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}
/** Interpolate along 2 or 3 color stops at t ∈ [0, 1]. */
export function scaleColor(stops: string[], t: number) {
  const k = Math.max(0, Math.min(1, t))
  if (stops.length < 2) return stops[0]
  if (stops.length === 2) return mix(stops[0], stops[1], k)
  return k <= 0.5 ? mix(stops[0], stops[1], k * 2) : mix(stops[1], stops[2], (k - 0.5) * 2)
}

const normKey = (v: Scalar) =>
  v === null || v === ''
    ? ''
    : typeof v === 'number'
      ? 'n' + roundSig(v)
      : typeof v === 'string'
        ? 's' + v.toLowerCase()
        : typeof v === 'boolean'
          ? 'b' + v
          : 'e' + (isError(v) ? v.code : '')

type RuleCtx = {
  rule: ConditionalRule
  rect: Rect
  counts?: Map<string, number>
  min?: number
  max?: number
  mid?: number
}

/** Styles from ordered conditional rules for cells in `visible` (keyed `${rowId}:${colId}`). Earlier rules
 *  win per property; `stop` ends evaluation for a cell. Color scales interpolate over the rule's range. */
export function conditionalStyles(
  file: SheetFile,
  engine: SheetEngine,
  tabId: string,
  visible: Rect,
): Map<string, RuleStyle> {
  const out = new Map<string, RuleStyle>()
  const tab = findTab(file, tabId)
  if (!tab || !tab.conditional.length) return out
  const stopped = new Set<string>()
  const scan = (x: Rect, fn: (v: Scalar) => void) => {
    const r1 = Math.min(x.r1, tab.rows.length - 1, x.r0 + 200_000)
    for (let r = x.r0; r <= r1; r++)
      for (let c = x.c0; c <= Math.min(x.c1, tab.cols.length - 1); c++) fn(engine.valueAt(tabId, r, c))
  }
  for (const rule of tab.conditional) {
    const x = resolveRange(tab, rule.range)
    if (!x) continue
    const area = rectIntersection(x, visible)
    if (!area) continue
    const ctx: RuleCtx = { rule, rect: x }
    if (rule.rule.type === 'duplicate' || rule.rule.type === 'unique') {
      ctx.counts = new Map()
      scan(x, (v) => {
        const k = normKey(v)
        if (k) ctx.counts!.set(k, (ctx.counts!.get(k) ?? 0) + 1)
      })
    }
    if (rule.rule.type === 'scale') {
      const nums: number[] = []
      scan(x, (v) => {
        if (typeof v === 'number' && Number.isFinite(v)) nums.push(v)
      })
      if (!nums.length) continue
      ctx.min = rule.rule.values[0] ? Number(rule.rule.values[0]) : Math.min(...nums)
      ctx.max = rule.rule.values[2] ? Number(rule.rule.values[2]) : Math.max(...nums)
      if (!Number.isFinite(ctx.min)) ctx.min = Math.min(...nums)
      if (!Number.isFinite(ctx.max)) ctx.max = Math.max(...nums)
    }
    for (let r = area.r0; r <= area.r1; r++)
      for (let c = area.c0; c <= area.c1; c++) {
        const row = tab.rows[r],
          col = tab.cols[c]
        if (row === undefined || col === undefined) continue
        const key = cellKey(row, col)
        if (stopped.has(key)) continue
        const style = evaluateRule(file, engine, tab, ctx, r, c)
        if (!style) continue
        const cur = out.get(key) ?? {}
        for (const [k, v] of Object.entries(style))
          if (v !== undefined && (cur as Record<string, unknown>)[k] === undefined)
            (cur as Record<string, unknown>)[k] = v
        out.set(key, cur)
        if (rule.stop) stopped.add(key)
      }
  }
  return out
}

function evaluateRule(
  file: SheetFile,
  engine: SheetEngine,
  tab: SheetTab,
  ctx: RuleCtx,
  r: number,
  c: number,
): RuleStyle | null {
  const { rule } = ctx
  const value = engine.valueAt(tab.id, r, c)
  const at = { r, c }
  const vals = rule.rule.values
  const blank = value === null || value === ''
  const text = () => displayText(file, engine, tab.id, tab.rows[r], tab.cols[c]).toLowerCase()
  const cmp = (s: string) => compareValues(value, operand(engine, tab.id, s, at))
  let hit = false
  switch (rule.rule.type) {
    case 'gt':
      hit = !blank && cmp(vals[0] ?? '') > 0
      break
    case 'gte':
      hit = !blank && cmp(vals[0] ?? '') >= 0
      break
    case 'lt':
      hit = !blank && cmp(vals[0] ?? '') < 0
      break
    case 'lte':
      hit = !blank && cmp(vals[0] ?? '') <= 0
      break
    case 'eq':
      hit = valuesEqual(value, operand(engine, tab.id, vals[0] ?? '', at))
      break
    case 'ne':
      hit = !valuesEqual(value, operand(engine, tab.id, vals[0] ?? '', at))
      break
    case 'between':
      hit = !blank && cmp(vals[0] ?? '') >= 0 && cmp(vals[1] ?? '') <= 0
      break
    case 'contains':
      hit = !blank && text().includes((vals[0] ?? '').toLowerCase())
      break
    case 'startsWith':
      hit = !blank && text().startsWith((vals[0] ?? '').toLowerCase())
      break
    case 'endsWith':
      hit = !blank && text().endsWith((vals[0] ?? '').toLowerCase())
      break
    case 'empty':
      hit = blank
      break
    case 'notEmpty':
      hit = !blank
      break
    case 'duplicate':
      hit = !blank && (ctx.counts?.get(normKey(value)) ?? 0) > 1
      break
    case 'unique':
      hit = !blank && (ctx.counts?.get(normKey(value)) ?? 0) === 1
      break
    case 'formula': {
      const f = vals[0] ?? ''
      if (!f) break
      const formula = f.startsWith('=') ? f : '=' + f
      const shifted = shiftFormula(formula, r - ctx.rect.r0, c - ctx.rect.c0)
      const res = toBoolean(first(engine.evaluate(tab.id, shifted, at)))
      hit = res === true
      break
    }
    case 'scale': {
      if (typeof value !== 'number' || ctx.min === undefined || ctx.max === undefined) return null
      const stops = rule.scale?.length ? rule.scale : ['#ffffff', '#57bb8a']
      const t = ctx.max === ctx.min ? 0.5 : (value - ctx.min) / (ctx.max - ctx.min)
      return { fill: scaleColor(stops, t) }
    }
  }
  if (!hit) return null
  return { ...rule.style }
}

/* ───────────── Data validation ───────────── */

export function validationAt(
  file: SheetFile,
  tabId: string,
  r: number,
  c: number,
): Validation | undefined {
  const tab = findTab(file, tabId)
  if (!tab) return undefined
  for (let i = tab.validations.length - 1; i >= 0; i--) {
    const v = tab.validations[i]
    const x = resolveRange(tab, v.range)
    if (x && r >= x.r0 && r <= x.r1 && c >= x.c0 && c <= x.c1) return v
  }
  return undefined
}

/** Dropdown options for 'list' (values) and 'range' (values of the range in values[0], e.g. "Lists!A2:A9"). */
export function listOptions(
  file: SheetFile,
  engine: SheetEngine,
  tabId: string,
  rule: Validation,
): string[] {
  if (rule.rule.type === 'list') return (rule.rule.values ?? []).filter((v) => v !== '')
  if (rule.rule.type !== 'range') return []
  const src = (rule.rule.values?.[0] ?? '').replace(/^=/, '')
  const home = findTab(file, tabId)
  if (!home) return []
  const parsed = parseRange(src, { rows: home.rows.length, cols: home.cols.length })
  if (!parsed) return []
  const tab = parsed.sheet ? tabByName(file, parsed.sheet) : home
  if (!tab) return []
  const out: string[] = []
  const seen = new Set<string>()
  const x = parsed.rect
  for (let r = x.r0; r <= Math.min(x.r1, tab.rows.length - 1, x.r0 + 10_000); r++)
    for (let c = x.c0; c <= Math.min(x.c1, tab.cols.length - 1); c++) {
      const t = displayText(file, engine, tab.id, tab.rows[r], tab.cols[c])
      if (t && !seen.has(t)) {
        seen.add(t)
        out.push(t)
      }
    }
  return out
}

const OP_WORDS: Record<string, string> = {
  between: 'between',
  notBetween: 'not between',
  eq: 'equal to',
  ne: 'not equal to',
  gt: 'greater than',
  gte: 'greater than or equal to',
  lt: 'less than',
  lte: 'less than or equal to',
  contains: 'containing',
}

/** Human description of a rule, e.g. "Number between 1 and 10". */
export function describeRule(rule: Validation['rule']): string {
  const v = rule.values ?? []
  const range = (op?: string) => {
    if (!op) return ''
    const w = OP_WORDS[op] ?? op
    return op === 'between' || op === 'notBetween'
      ? ` ${w} ${v[0] ?? ''} and ${v[1] ?? ''}`
      : ` ${w} ${v[0] ?? ''}`
  }
  switch (rule.type) {
    case 'list':
      return 'Value from the list: ' + v.filter(Boolean).join(', ')
    case 'range':
      return 'Value from the range ' + (v[0] ?? '')
    case 'number':
      return 'Number' + range(rule.op)
    case 'date':
      return 'Date' + range(rule.op)
    case 'text':
      if (rule.op === 'email') return 'Valid email address'
      if (rule.op === 'url') return 'Valid URL'
      if (rule.op === 'contains') return `Text containing “${v[0] ?? ''}”`
      return 'Text' + range(rule.op)
    case 'checkbox':
      return 'Checkbox'
    case 'custom':
      return 'Custom formula ' + (rule.formula ?? v[0] ?? '')
  }
}

function compareOp(op: string | undefined, value: Scalar, a: Scalar, b: Scalar) {
  const c1 = compareValues(value, a)
  switch (op ?? 'between') {
    case 'between':
      return c1 >= 0 && compareValues(value, b) <= 0
    case 'notBetween':
      return c1 < 0 || compareValues(value, b) > 0
    case 'eq':
      return valuesEqual(value, a)
    case 'ne':
      return !valuesEqual(value, a)
    case 'gt':
      return c1 > 0
    case 'gte':
      return c1 >= 0
    case 'lt':
      return c1 < 0
    case 'lte':
      return c1 <= 0
  }
  return true
}

/** Check raw input against a rule. Blank always passes. */
export function checkValidation(
  file: SheetFile,
  engine: SheetEngine,
  tabId: string,
  rule: Validation,
  raw: string,
  at: { r: number; c: number },
): { ok: true } | { ok: false; message: string; strict: boolean } {
  if (raw === '') return { ok: true }
  const lit = isFormula(raw) ? null : parseLiteral(raw)
  const value: Scalar = lit ? lit.value : first(engine.evaluate(tabId, raw, at))
  const shown = lit ? (raw[0] === "'" ? raw.slice(1) : raw) : value === null ? '' : String(value)
  const fail = () => ({
    ok: false as const,
    message: rule.message || 'Enter a valid value: ' + describeRule(rule.rule) + '.',
    strict: rule.strict,
  })
  const v = rule.rule.values ?? []
  const arg = (i: number) => (v[i] === undefined ? null : operand(engine, tabId, v[i], at))
  switch (rule.rule.type) {
    case 'list':
    case 'range': {
      const opts = listOptions(file, engine, tabId, rule).map((o) => o.toLowerCase())
      return opts.includes(shown.trim().toLowerCase()) ? { ok: true } : fail()
    }
    case 'number':
      if (typeof value !== 'number') return fail()
      return !rule.rule.op || compareOp(rule.rule.op, value, arg(0), arg(1)) ? { ok: true } : fail()
    case 'date': {
      const isDate = lit ? lit.kind === 'date' || lit.kind === 'datetime' : typeof value === 'number'
      if (!isDate || typeof value !== 'number') return fail()
      return !rule.rule.op || compareOp(rule.rule.op, value, arg(0), arg(1)) ? { ok: true } : fail()
    }
    case 'text': {
      const op = rule.rule.op
      if (op === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(shown) ? { ok: true } : fail()
      if (op === 'url') return /^https?:\/\/[^\s.]+\.[^\s]+$/i.test(shown) ? { ok: true } : fail()
      if (op === 'contains')
        return shown.toLowerCase().includes((v[0] ?? '').toLowerCase()) ? { ok: true } : fail()
      if (op === 'eq') return shown.toLowerCase() === (v[0] ?? '').toLowerCase() ? { ok: true } : fail()
      if (op === 'ne') return shown.toLowerCase() !== (v[0] ?? '').toLowerCase() ? { ok: true } : fail()
      return { ok: true }
    }
    case 'checkbox': {
      if (v.length >= 2)
        return [v[0], v[1]].some((o) => o.toLowerCase() === shown.trim().toLowerCase())
          ? { ok: true }
          : fail()
      return typeof value === 'boolean' ? { ok: true } : fail()
    }
    case 'custom': {
      const f = rule.rule.formula ?? v[0] ?? ''
      if (!f) return { ok: true }
      const res = toBoolean(first(engine.evaluate(tabId, f.startsWith('=') ? f : '=' + f, at)))
      return res === true ? { ok: true } : fail()
    }
  }
  return { ok: true }
}
