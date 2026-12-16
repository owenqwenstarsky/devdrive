// Shared styles (deduplicated in file.styles), number formats and display text. Raw values (cell.v)
// are never rewritten by formatting: a format only changes how a computed value is shown.
import { newId } from '../model/ids'
import type { Op } from '../model/ops'
import type { Cell, CellStyle, NumberFormat, SheetFile, SheetTab } from '../model/v2'
import {
  cellKey,
  findTab,
  splitKey,
  axisIndex,
  rectIntersection,
  usedRect,
  type Rect,
} from './addresses'
import type { CellInfo, SheetEngine } from './calc/graph'
import { formatGeneral, isError, MONTHS, WEEKDAYS, serialParts, type Scalar } from './calc/values'

export type StylePatch = Partial<Omit<CellStyle, 'id'>>

/* ───────────── Style lookup and interning ───────────── */

const styleMaps = new WeakMap<readonly CellStyle[], Map<string, CellStyle>>()
function styleMap(file: SheetFile) {
  let m = styleMaps.get(file.styles)
  if (!m) {
    m = new Map(file.styles.map((s) => [s.id, s]))
    styleMaps.set(file.styles, m)
  }
  return m
}

export function styleById(file: SheetFile, id: string | undefined): CellStyle | undefined {
  return id === undefined ? undefined : styleMap(file).get(id)
}

/** Style properties without the ID, with undefined keys and empty border objects removed. */
export function normalizeStyle(s: StylePatch | CellStyle | undefined): StylePatch {
  const out: Record<string, unknown> = {}
  if (!s) return out
  for (const [k, v] of Object.entries(s)) {
    if (k === 'id' || v === undefined || v === false) continue
    if (k === 'borders') {
      const b: Record<string, unknown> = {}
      for (const [side, val] of Object.entries(v as object)) if (val !== undefined) b[side] = val
      if (Object.keys(b).length) out.borders = b
      continue
    }
    if (k === 'format') {
      const f = v as NumberFormat
      if (f.type === 'auto' && Object.keys(f).length === 1) continue
    }
    out[k] = v
  }
  return out as StylePatch
}

/** Canonical key of style properties (sorted keys, recursively) for deduplication. */
export function styleKey(s: StylePatch): string {
  const canon = (v: unknown): unknown => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v
    const o = v as Record<string, unknown>
    return Object.keys(o)
      .sort()
      .filter((k) => o[k] !== undefined)
      .map((k) => [k, canon(o[k])])
  }
  return JSON.stringify(canon(normalizeStyle(s)))
}

/**
 * Allocates shared style IDs for style property sets: reuses an identical style in file.styles, or
 * creates one new style per distinct set (insert ops collected in `ops`).
 */
export function styleInterner(file: SheetFile) {
  const byKey = new Map<string, string>()
  for (const s of file.styles) {
    const k = styleKey(s)
    if (!byKey.has(k)) byKey.set(k, s.id)
  }
  const taken = new Set(file.styles.map((s) => s.id))
  let last: string | null = file.styles.length ? file.styles[file.styles.length - 1].id : null
  const ops: Op[] = []
  return {
    ops,
    /** Style ID for these properties (undefined for no style). */
    idFor(props: StylePatch | undefined): string | undefined {
      const norm = normalizeStyle(props)
      if (!Object.keys(norm).length) return undefined
      const k = styleKey(norm)
      const found = byKey.get(k)
      if (found) return found
      let id = newId('st')
      while (taken.has(id)) id = newId('st')
      taken.add(id)
      byKey.set(k, id)
      ops.push({ t: 'ins', p: ['styles'], v: { id, ...norm }, after: last })
      last = id
      return id
    },
  }
}

function applyPatch(base: StylePatch, patch: StylePatch | ((s: StylePatch) => StylePatch)): StylePatch {
  if (typeof patch === 'function') return normalizeStyle(patch({ ...base }))
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete out[k]
    else if (k === 'borders' && v && typeof v === 'object')
      out.borders = { ...((out.borders as object) ?? {}), ...(v as object) }
    else out[k] = v
  }
  return normalizeStyle(out as StylePatch)
}

const MAX_STYLE_CELLS = 250_000

/** Clip rectangles to the tab and, for huge selections, to the used rows. */
function clipRects(tab: SheetTab, rects: Rect[]): Rect[] {
  const bounds = { r0: 0, c0: 0, r1: tab.rows.length - 1, c1: tab.cols.length - 1 }
  const used = usedRect(tab)
  return rects
    .map((x) => rectIntersection(x, bounds))
    .filter((x): x is Rect => !!x)
    .map((x) => {
      const area = (x.r1 - x.r0 + 1) * (x.c1 - x.c0 + 1)
      if (area <= MAX_STYLE_CELLS) return x
      const lastRow = Math.max(used ? used.r1 : 0, x.r0 + 999)
      const width = x.c1 - x.c0 + 1
      return { ...x, r1: Math.min(x.r1, lastRow, x.r0 + Math.floor(MAX_STYLE_CELLS / width) - 1) }
    })
}

/** Style ops for individual cells: `patchFor` returns the new properties for each cell (or null to skip). */
export function styleCellsOps(
  file: SheetFile,
  tabId: string,
  cells: Iterable<{ r: number; c: number }>,
  patchFor: (base: StylePatch, r: number, c: number) => StylePatch | null,
): Op[] {
  const tab = findTab(file, tabId)
  if (!tab) return []
  const intern = styleInterner(file)
  const cellOps: Op[] = []
  const seen = new Set<string>()
  for (const { r, c } of cells) {
    const row = tab.rows[r],
      col = tab.cols[c]
    if (row === undefined || col === undefined) continue
    const key = cellKey(row, col)
    if (seen.has(key)) continue
    seen.add(key)
    const cell = tab.cells[key]
    const base = normalizeStyle(styleById(file, cell?.s))
    const next = patchFor(base, r, c)
    if (!next) continue
    const id = intern.idFor(next)
    if (id === cell?.s) continue
    const out: Cell = { ...cell }
    if (id === undefined) delete out.s
    else out.s = id
    cellOps.push({
      t: 'set',
      p: ['tabs', tabId, 'cells', key],
      v: Object.keys(out).length ? out : undefined,
    })
  }
  return [...intern.ops, ...cellOps]
}

function* positions(rects: Rect[]) {
  for (const x of rects)
    for (let r = x.r0; r <= x.r1; r++) for (let c = x.c0; c <= x.c1; c++) yield { r, c }
}

/** Merge `patch` into each cell's style in the rectangles (keys set to undefined are removed), reusing an
 *  identical existing style or inserting one new shared style per distinct result. */
export function styleOps(
  file: SheetFile,
  tabId: string,
  rects: Rect[],
  patch: StylePatch | ((s: StylePatch) => StylePatch),
): Op[] {
  const tab = findTab(file, tabId)
  if (!tab) return []
  return styleCellsOps(file, tabId, positions(clipRects(tab, rects)), (base) => applyPatch(base, patch))
}

export type BorderMode = 'all' | 'outer' | 'inner' | 'top' | 'bottom' | 'left' | 'right' | 'none'
type Border = { style: 'thin' | 'medium' | 'thick' | 'dashed' | 'dotted' | 'double'; color: string }
export function borderOps(
  file: SheetFile,
  tabId: string,
  rect: Rect,
  mode: BorderMode,
  border?: Border,
): Op[] {
  const tab = findTab(file, tabId)
  if (!tab) return []
  const b: Border = border ?? { style: 'thin', color: '#000000' }
  const [x] = clipRects(tab, [rect])
  if (!x) return []
  return styleCellsOps(file, tabId, positions([x]), (base, r, c) => {
    if (mode === 'none') return { ...base, borders: undefined }
    const sides: Partial<Record<'top' | 'right' | 'bottom' | 'left', Border>> = {}
    const all = mode === 'all'
    if (all || ((mode === 'outer' || mode === 'top') && r === x.r0) || (mode === 'inner' && r > x.r0))
      sides.top = b
    if (all || ((mode === 'outer' || mode === 'bottom') && r === x.r1) || (mode === 'inner' && r < x.r1))
      sides.bottom = b
    if (all || ((mode === 'outer' || mode === 'left') && c === x.c0) || (mode === 'inner' && c > x.c0))
      sides.left = b
    if (all || ((mode === 'outer' || mode === 'right') && c === x.c1) || (mode === 'inner' && c < x.c1))
      sides.right = b
    if (!Object.keys(sides).length) return null
    return { ...base, borders: { ...base.borders, ...sides } }
  })
}

/* ───────────── Number formats ───────────── */

function group(intDigits: string) {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}
function fixed(n: number, decimals: number, thousands: boolean) {
  const s = Math.abs(n).toFixed(decimals)
  const [i, f] = s.split('.')
  return (thousands ? group(i) : i) + (f ? '.' + f : '')
}
const negZero = (s: string) => /^[0.,]*$/.test(s.replace(/[^0-9.,]/g, ''))

const DATE_PATTERN = 'm/d/yyyy'
const TIME_PATTERN = 'h:mm:ss AM/PM'
const DATETIME_PATTERN = 'm/d/yyyy h:mm:ss'

/** Display text of a computed value under a number format (or the formula hint when 'auto'). */
export function formatValue(value: Scalar, format?: NumberFormat, hint?: CellInfo['hint']): string {
  if (value === null) return ''
  if (isError(value)) return value.code
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'string') {
    if (format?.type === 'custom' && format.pattern) return formatPattern(value, format.pattern).text
    return value
  }
  if (!Number.isFinite(value)) return '#NUM!'
  const type = format?.type ?? 'auto'
  const decimals = format?.decimals
  switch (type) {
    case 'auto':
      if (hint === 'date') return formatPattern(value, DATE_PATTERN).text
      if (hint === 'datetime') return formatPattern(value, DATETIME_PATTERN).text
      if (hint === 'time') return formatPattern(value, TIME_PATTERN).text
      if (hint === 'percent') return formatGeneral(value * 100) + '%'
      return formatGeneral(value)
    case 'text':
      return formatGeneral(value)
    case 'number': {
      const s = fixed(value, decimals ?? 2, format?.thousands ?? true)
      return value < 0 && !negZero(s) ? '-' + s : s
    }
    case 'currency': {
      const sym = format?.currency ?? '$'
      const s = fixed(value, decimals ?? 2, format?.thousands ?? true)
      return (value < 0 && !negZero(s) ? '-' : '') + sym + s
    }
    case 'accounting': {
      const sym = format?.currency ?? '$'
      const s = fixed(value, decimals ?? 2, format?.thousands ?? true)
      if (negZero(s)) return sym + ' -'
      return value < 0 ? '(' + sym + s + ')' : sym + ' ' + s
    }
    case 'percent': {
      const s = fixed(value * 100, decimals ?? 2, format?.thousands ?? false)
      return (value < 0 && !negZero(s) ? '-' : '') + s + '%'
    }
    case 'scientific': {
      const [m, e] = value.toExponential(decimals ?? 2).split('e')
      const exp = Number(e)
      return m + 'E' + (exp < 0 ? '-' : '+') + String(Math.abs(exp)).padStart(2, '0')
    }
    case 'date':
      return formatPattern(value, format?.pattern ?? DATE_PATTERN).text
    case 'time':
      return formatPattern(value, format?.pattern ?? TIME_PATTERN).text
    case 'datetime':
      return formatPattern(value, format?.pattern ?? DATETIME_PATTERN).text
    case 'custom':
      return format?.pattern ? formatPattern(value, format.pattern).text : formatGeneral(value)
  }
  return formatGeneral(value)
}

const COLORS: Record<string, string> = {
  black: '#000000',
  blue: '#1155cc',
  cyan: '#00a3a3',
  green: '#1e8e3e',
  magenta: '#a61c99',
  red: '#d93025',
  white: '#ffffff',
  yellow: '#b58900',
}

/** Split a pattern into sections at ';' outside quotes and escapes. */
function sections(pattern: string) {
  const out: string[] = []
  let cur = '',
    quoted = false
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '"') quoted = !quoted
    if (ch === '\\' && i + 1 < pattern.length) {
      cur += ch + pattern[++i]
      continue
    }
    if (ch === ';' && !quoted) {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return out
}

/** Strip a leading [Color] and return it. */
function takeColor(section: string): { section: string; color?: string } {
  let color: string | undefined
  const s = section.replace(/\[([A-Za-z]+)\]/g, (_, name: string) => {
    const c = COLORS[name.toLowerCase()]
    if (c) color = c
    return ''
  })
  return { section: s, color }
}

const DATE_TOKEN =
  /"[^"]*"|\\.|yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|am\/pm|a\/p|\.0+|[\s\S]/gi
function isDateSection(s: string) {
  const stripped = s.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '')
  return /[ymdhs]|am\/pm|a\/p/i.test(stripped) && !/[0#?]/.test(stripped)
}

function formatDate(serial: number, section: string): string {
  const tokens = section.match(DATE_TOKEN) ?? []
  const ampm = tokens.some((t) => /^(am\/pm|a\/p)$/i.test(t))
  const p = serialParts(serial)
  const lower = tokens.map((t) => t.toLowerCase())
  // Decide whether m/mm mean minutes: right after an hour token or right before a seconds token.
  const isMinute = (i: number) => {
    for (let j = i - 1; j >= 0; j--) {
      if (/^h+$/.test(lower[j])) return true
      if (/^[a-z]/.test(lower[j]) && !/^(am\/pm|a\/p)$/.test(lower[j])) break
    }
    for (let j = i + 1; j < lower.length; j++) {
      if (/^s+$/.test(lower[j])) return true
      if (/^[a-z]/.test(lower[j])) break
    }
    return false
  }
  const fraction = serial - Math.floor(serial)
  let out = ''
  tokens.forEach((t, i) => {
    const l = lower[i]
    if (t.startsWith('"')) out += t.slice(1, -1)
    else if (t.startsWith('\\')) out += t.slice(1)
    else if (l === 'yyyy') out += String(p.y)
    else if (l === 'yy') out += String(p.y % 100).padStart(2, '0')
    else if (l === 'mmmmm') out += MONTHS[p.m - 1][0]
    else if (l === 'mmmm') out += MONTHS[p.m - 1]
    else if (l === 'mmm') out += MONTHS[p.m - 1].slice(0, 3)
    else if (l === 'mm')
      out += isMinute(i) ? String(p.mm).padStart(2, '0') : String(p.m).padStart(2, '0')
    else if (l === 'm') out += isMinute(i) ? String(p.mm) : String(p.m)
    else if (l === 'dddd') out += WEEKDAYS[p.weekday]
    else if (l === 'ddd') out += WEEKDAYS[p.weekday].slice(0, 3)
    else if (l === 'dd') out += String(p.d).padStart(2, '0')
    else if (l === 'd') out += String(p.d)
    else if (l === 'hh' || l === 'h') {
      const h = ampm ? ((p.hh + 11) % 12) + 1 : p.hh
      out += l === 'hh' ? String(h).padStart(2, '0') : String(h)
    } else if (l === 'ss') out += String(p.ss).padStart(2, '0')
    else if (l === 's') out += String(p.ss)
    else if (l === 'am/pm') {
      const mark = p.hh < 12 ? 'AM' : 'PM'
      out += t[0] === 'a' ? mark.toLowerCase() : mark
    } else if (l === 'a/p') out += p.hh < 12 ? (t[0] === 'a' ? 'a' : 'A') : t[0] === 'a' ? 'p' : 'P'
    else if (/^\.0+$/.test(l)) out += ((fraction * 86400) % 1).toFixed(l.length - 1).slice(1)
    else out += t
  })
  return out
}

type NumToken =
  | { t: 'lit'; s: string }
  | { t: 'digit'; ch: '0' | '#' | '?' }
  | { t: 'dot' }
  | { t: 'comma' }
  | { t: 'percent' }
  | { t: 'exp'; sign: string; digits: number }
  | { t: 'text' }

function numberTokens(section: string): NumToken[] {
  const out: NumToken[] = []
  for (let i = 0; i < section.length; i++) {
    const ch = section[i]
    if (ch === '"') {
      const j = section.indexOf('"', i + 1)
      const end = j < 0 ? section.length : j
      out.push({ t: 'lit', s: section.slice(i + 1, end) })
      i = end
    } else if (ch === '\\' && i + 1 < section.length) out.push({ t: 'lit', s: section[++i] })
    else if (ch === '0' || ch === '#' || ch === '?') out.push({ t: 'digit', ch })
    else if (ch === '.') out.push({ t: 'dot' })
    else if (ch === ',') out.push({ t: 'comma' })
    else if (ch === '%') out.push({ t: 'percent' })
    else if (ch === '@') out.push({ t: 'text' })
    else if ((ch === 'E' || ch === 'e') && /[+-]/.test(section[i + 1] ?? '')) {
      let j = i + 2,
        digits = 0
      while (j < section.length && /[0#]/.test(section[j])) {
        digits++
        j++
      }
      out.push({ t: 'exp', sign: section[i + 1], digits })
      i = j - 1
    } else if (ch === '_' && i + 1 < section.length) {
      out.push({ t: 'lit', s: ' ' })
      i++
    } else if (ch === '*' && i + 1 < section.length) i++
    else out.push({ t: 'lit', s: ch })
  }
  return out
}

function formatNumber(n: number, section: string): string {
  const tokens = numberTokens(section)
  const dotAt = tokens.findIndex((t) => t.t === 'dot')
  const expAt = tokens.findIndex((t) => t.t === 'exp')
  const intEnd = dotAt >= 0 ? dotAt : expAt >= 0 ? expAt : tokens.length
  const intDigits = tokens.slice(0, intEnd).filter((t) => t.t === 'digit') as {
    t: 'digit'
    ch: string
  }[]
  const fracDigits = (
    dotAt >= 0 ? tokens.slice(dotAt + 1, expAt >= 0 ? expAt : tokens.length) : []
  ).filter((t) => t.t === 'digit') as { t: 'digit'; ch: string }[]
  if (!intDigits.length && !fracDigits.length) {
    // No placeholders: only literal text (e.g. "Total") or General.
    return tokens.map((t) => (t.t === 'lit' ? t.s : '')).join('') || formatGeneral(n)
  }
  // Thousands separator: a comma between integer placeholders. Trailing commas scale by 1000.
  let thousands = false
  let firstDigit = -1,
    lastDigit = -1
  tokens.slice(0, intEnd).forEach((t, i) => {
    if (t.t === 'digit') {
      if (firstDigit < 0) firstDigit = i
      lastDigit = i
    }
  })
  let scaleDown = 0
  tokens.slice(0, intEnd).forEach((t, i) => {
    if (t.t !== 'comma') return
    if (i > firstDigit && i < lastDigit) thousands = true
    else if (i > lastDigit) scaleDown++
  })
  let v = Math.abs(n) / Math.pow(1000, scaleDown)
  v *= Math.pow(100, tokens.filter((t) => t.t === 'percent').length)
  let exponent = 0
  const exp = expAt >= 0 ? (tokens[expAt] as { t: 'exp'; sign: string; digits: number }) : null
  if (exp && v !== 0) {
    const lead = Math.max(1, intDigits.length)
    exponent = Math.floor(Math.log10(v)) - (lead - 1)
    v = v / Math.pow(10, exponent)
  }
  const fracCount = fracDigits.length
  let [intStr, fracStr = ''] = v.toFixed(fracCount).split('.')
  if (exp && intStr.length > Math.max(1, intDigits.length)) {
    // Rounding overflowed the mantissa (9.99 → 10.0).
    exponent++
    ;[intStr, fracStr = ''] = (v / 10).toFixed(fracCount).split('.')
  }
  const minInt = intDigits.filter((d) => d.ch === '0').length
  if (/^0+$/.test(intStr)) intStr = minInt ? '0'.repeat(minInt) : ''
  else intStr = intStr.padStart(minInt, '0')
  if (thousands) intStr = group(intStr)
  // Trim optional fraction digits from the right.
  const frac = fracStr.split('')
  for (let i = fracDigits.length - 1; i >= 0; i--) {
    if (frac[i] !== '0' || fracDigits[i].ch === '0') break
    frac[i] = fracDigits[i].ch === '?' ? ' ' : ''
  }
  let out = '',
    placedInt = false,
    fracIdx = 0
  tokens.forEach((t, i) => {
    if (t.t === 'lit') out += t.s
    else if (t.t === 'percent') out += '%'
    else if (t.t === 'comma') return
    else if (t.t === 'text') return
    else if (t.t === 'dot') out += '.'
    else if (t.t === 'exp') {
      out +=
        'E' +
        (exponent < 0 ? '-' : t.sign === '+' ? '+' : '') +
        String(Math.abs(exponent)).padStart(t.digits, '0')
    } else if (t.t === 'digit') {
      if (i < intEnd) {
        if (!placedInt) {
          out += intStr
          placedInt = true
        }
      } else out += frac[fracIdx++] ?? ''
    }
  })
  return out
}

/** Custom pattern subset: 0, 0.00, #,##0, %, E+, "text", @, yyyy mm dd hh mm ss AM/PM, ; sections, [Red]. */
export function formatPattern(
  value: number | string,
  pattern: string,
): { text: string; color?: string } {
  if (/^general$/i.test(pattern.trim()))
    return { text: typeof value === 'number' ? formatGeneral(value) : value }
  const parts = sections(pattern)
  if (typeof value === 'string') {
    const textSection = parts.length >= 4 ? parts[3] : parts.find((p) => p.includes('@'))
    if (textSection === undefined) return { text: value }
    const { section, color } = takeColor(textSection)
    const text = numberTokens(section)
      .map((t) => (t.t === 'lit' ? t.s : t.t === 'text' ? value : ''))
      .join('')
    return { text, color }
  }
  let index = 0
  let signed = true
  if (parts.length >= 2 && value < 0) {
    index = 1
    signed = false
  } else if (parts.length >= 3 && value === 0) index = 2
  const { section, color } = takeColor(parts[index] ?? parts[0])
  if (isDateSection(section)) return { text: formatDate(value, section), color }
  const text = formatNumber(value, section)
  const neg = signed && value < 0 && /[1-9]/.test(text)
  return { text: (neg ? '-' : '') + text, color }
}

/** Is the style's number format 'text' (raw input stays text)? */
export const isTextFormat = (s: CellStyle | undefined) => s?.format?.type === 'text'

/** What a cell shows: literals in 'auto' format show their raw input (minus a leading apostrophe). */
export function displayText(
  file: SheetFile,
  engine: SheetEngine,
  tabId: string,
  rowId: string,
  colId: string,
): string {
  const tab = findTab(file, tabId)
  const cell = tab?.cells[cellKey(rowId, colId)]
  const style = styleById(file, cell?.s)
  const fmt = style?.format
  const raw: string = cell?.v ?? ''
  const formula = raw.length > 1 && raw[0] === '=' // same test as isFormula, without type narrowing
  if (raw !== '' && !formula) {
    if (raw[0] === "'") return raw.slice(1)
    if (!fmt || fmt.type === 'auto' || fmt.type === 'text') return raw
    const v = engine.value(tabId, rowId, colId)
    return typeof v === 'number' ? formatValue(v, fmt) : raw
  }
  const value = engine.value(tabId, rowId, colId)
  if (value === null) return ''
  const hint = formula ? engine.info(tabId, rowId, colId).hint : undefined
  return formatValue(value, fmt, hint)
}

/** displayText by display position ('' outside the tab). */
export function displayAt(
  file: SheetFile,
  engine: SheetEngine,
  tabId: string,
  r: number,
  c: number,
): string {
  const tab = findTab(file, tabId)
  const row = tab?.rows[r],
    col = tab?.cols[c]
  return row === undefined || col === undefined ? '' : displayText(file, engine, tabId, row, col)
}

/** Default horizontal alignment: numbers right, booleans/errors center, text left (unless the style sets one). */
export function defaultAlign(value: Scalar): 'left' | 'center' | 'right' {
  if (typeof value === 'number') return 'right'
  if (typeof value === 'boolean' || isError(value)) return 'center'
  return 'left'
}

/** Number format presets offered by the toolbar (label, format). */
export const FORMAT_PRESETS: { id: string; label: string; format: NumberFormat; example: string }[] = [
  { id: 'auto', label: 'Automatic', format: { type: 'auto' }, example: '1000.12' },
  { id: 'text', label: 'Plain text', format: { type: 'text' }, example: '00123' },
  {
    id: 'number',
    label: 'Number',
    format: { type: 'number', decimals: 2, thousands: true },
    example: '1,000.12',
  },
  { id: 'percent', label: 'Percent', format: { type: 'percent', decimals: 2 }, example: '10.12%' },
  {
    id: 'scientific',
    label: 'Scientific',
    format: { type: 'scientific', decimals: 2 },
    example: '1.01E+03',
  },
  {
    id: 'accounting',
    label: 'Accounting',
    format: { type: 'accounting', decimals: 2, currency: '$' },
    example: '$ (1,000.12)',
  },
  {
    id: 'currency',
    label: 'Currency',
    format: { type: 'currency', decimals: 2, currency: '$' },
    example: '$1,000.12',
  },
  {
    id: 'currency0',
    label: 'Currency rounded',
    format: { type: 'currency', decimals: 0, currency: '$' },
    example: '$1,000',
  },
  { id: 'date', label: 'Date', format: { type: 'date' }, example: '9/26/2008' },
  { id: 'time', label: 'Time', format: { type: 'time' }, example: '3:59:00 PM' },
  { id: 'datetime', label: 'Date time', format: { type: 'datetime' }, example: '9/26/2008 15:59:00' },
]

/** Positions of populated cells inside rectangles (helper for sparse iteration over large ranges). */
export function populatedIn(tab: SheetTab, rects: Rect[]): { key: string; r: number; c: number }[] {
  const { row, col } = axisIndex(tab)
  const out: { key: string; r: number; c: number }[] = []
  for (const key in tab.cells) {
    const [rowId, colId] = splitKey(key)
    const r = row.get(rowId),
      c = col.get(colId)
    if (r === undefined || c === undefined) continue
    if (rects.some((x) => r >= x.r0 && r <= x.r1 && c >= x.c0 && c <= x.c1)) out.push({ key, r, c })
  }
  return out
}
