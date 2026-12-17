// CSV/TSV import preview and safe export.
import Papa from 'papaparse'
import { blankTab } from '../model/defaults'
import { newId } from '../model/ids'
import type { Op } from '../model/ops'
import type { Cell, SheetFile, SheetTab } from '../model/v2'
import {
  axisIndex,
  cellKey,
  findTab,
  splitKey,
  usedRect,
  MAX_COLS,
  MAX_ROWS,
  type Rect,
} from './addresses'
import type { SheetEngine } from './calc/graph'
import { parseLiteral } from './calc/values'
import { literalize } from './clipboard'
import { displayText } from './format'
import { cellPath, growOps, nextTabName } from './operations'

export type ColumnType = 'number' | 'date' | 'boolean' | 'text' | 'id' | 'empty'
export type CsvPreview = {
  rows: string[][]
  delimiter: string
  encoding: string
  /** Inferred per column (data rows only, header excluded when `header`). 'id' = zero-prefixed numbers. */
  types: ColumnType[]
  header: boolean
  blankRows: number
  /** Cells starting with = + - @ that will be imported as literal text. */
  formulaCells: number
}

function validUtf8(bytes: Uint8Array) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

export function detectEncoding(bytes: Uint8Array): 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252' {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8'
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le'
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be'
  // UTF-16 without a BOM: many zero bytes at alternating positions.
  const sample = bytes.subarray(0, 4096)
  let evenZero = 0,
    oddZero = 0
  for (let i = 0; i < sample.length; i++) if (sample[i] === 0) i % 2 ? oddZero++ : evenZero++
  if (sample.length >= 4) {
    if (oddZero > sample.length / 4 && evenZero < sample.length / 50) return 'utf-16le'
    if (evenZero > sample.length / 4 && oddZero < sample.length / 50) return 'utf-16be'
  }
  return validUtf8(bytes) ? 'utf-8' : 'windows-1252'
}

// Windows-1252 code points for bytes 0x80–0x9f (others match Latin-1).
const CP1252 = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152,
  0x8d, 0x017d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122,
  0x0161, 0x203a, 0x0153, 0x9d, 0x017e, 0x0178,
]
export function decodeBytes(bytes: Uint8Array, encoding: string): string {
  const enc = encoding.toLowerCase()
  if (enc === 'windows-1252' || enc === 'latin1' || enc === 'iso-8859-1') {
    let out = ''
    for (const b of bytes) out += String.fromCharCode(b >= 0x80 && b <= 0x9f ? CP1252[b - 0x80] : b)
    return out
  }
  const text = new TextDecoder(enc).decode(bytes)
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/** Count delimiter occurrences outside quotes per line for the first lines. */
function counts(text: string, d: string, maxLines = 20) {
  const out: number[] = []
  let n = 0,
    quoted = false,
    lineHasContent = false
  for (let i = 0; i < text.length && out.length < maxLines; i++) {
    const ch = text[i]
    if (ch === '"') quoted = !quoted
    else if (!quoted && ch === d) n++
    else if (!quoted && (ch === '\n' || ch === '\r')) {
      if (ch === '\r' && text[i + 1] === '\n') i++
      if (lineHasContent) out.push(n)
      n = 0
      lineHasContent = false
      continue
    }
    if (ch !== ' ') lineHasContent = true
  }
  if (lineHasContent && out.length < maxLines) out.push(n)
  return out
}

export function detectDelimiter(text: string): ',' | ';' | '\t' | '|' {
  const candidates = [',', ';', '\t', '|'] as const
  let best: (typeof candidates)[number] = ',',
    bestScore = 0
  for (const d of candidates) {
    const c = counts(text, d)
    if (!c.length) continue
    const freq = new Map<number, number>()
    for (const n of c) if (n > 0) freq.set(n, (freq.get(n) ?? 0) + 1)
    let mode = 0,
      modeCount = 0
    for (const [n, k] of freq)
      if (k > modeCount || (k === modeCount && n > mode)) ((mode = n), (modeCount = k))
    const score = (modeCount / c.length) * 1000 + mode
    if (mode > 0 && score > bestScore) {
      best = d
      bestScore = score
    }
  }
  return best
}

const isZeroPrefixed = (s: string) => /^[+-]?0\d+$/.test(s.trim())
const looksFormula = (s: string) => /^[=+\-@]/.test(s) && parseLiteral(s).kind !== 'number'

function columnType(values: string[]): ColumnType {
  const filled = values.filter((v) => v.trim() !== '')
  if (!filled.length) return 'empty'
  if (filled.some(isZeroPrefixed) && filled.every((v) => /^[+-]?\d+$/.test(v.trim()))) return 'id'
  const kinds = filled.map((v) => parseLiteral(v).kind)
  if (kinds.every((k) => k === 'number' || k === 'percent' || k === 'currency')) return 'number'
  if (kinds.every((k) => k === 'date' || k === 'datetime')) return 'date'
  if (kinds.every((k) => k === 'boolean')) return 'boolean'
  return 'text'
}

/** Parse CSV text, keeping blank rows (only a final empty line from a trailing newline is dropped). */
export function parseCsv(text: string, delimiter: string): string[][] {
  const parsed = Papa.parse<string[]>(text, { delimiter, skipEmptyLines: false, quoteChar: '"' })
  const rows = parsed.data.map((r) => (Array.isArray(r) ? r : [String(r)]))
  const last = rows[rows.length - 1]
  if (rows.length && last.length === 1 && last[0] === '' && /\r?\n$/.test(text)) rows.pop()
  return rows
}

export function previewCsv(
  input: Uint8Array | string,
  opts?: { delimiter?: string; encoding?: string },
): CsvPreview {
  let encoding = 'utf-8'
  let text: string
  if (typeof input === 'string') text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  else {
    encoding = opts?.encoding ?? detectEncoding(input)
    text = decodeBytes(input, encoding)
  }
  const delimiter = opts?.delimiter ?? detectDelimiter(text)
  const rows = parseCsv(text, delimiter)
  const width = Math.max(0, ...rows.map((r) => r.length))
  const blank = (r: string[]) => r.every((v) => v.trim() === '')
  const firstData = rows.findIndex((r) => !blank(r))
  const first = firstData >= 0 ? rows[firstData] : []
  const col = (c: number, from: number) =>
    rows
      .slice(from)
      .filter((r) => !blank(r))
      .map((r) => r[c] ?? '')
  let header = false
  if (first.length && first.every((v) => v.trim() === '' || parseLiteral(v).kind === 'text')) {
    for (let c = 0; c < width; c++) {
      const t = columnType(col(c, firstData + 1))
      if (t !== 'text' && t !== 'empty') header = true
    }
    if (!header && rows.length > 1) {
      // All-text tables: a header has distinct, non-empty labels.
      const labels = first.map((v) => v.trim().toLowerCase())
      header = labels.every(Boolean) && new Set(labels).size === labels.length
    }
  }
  const types = Array.from({ length: width }, (_, c) => columnType(col(c, header ? firstData + 1 : 0)))
  let formulaCells = 0
  for (const r of rows) for (const v of r) if (looksFormula(v)) formulaCells++
  return { rows, delimiter, encoding, types, header, blankRows: rows.filter(blank).length, formulaCells }
}

export type ImportOptions = {
  destination: 'new' | 'replace' | 'insert'
  /** Target tab for 'replace' and 'insert'. */
  tabId?: string
  /** Top-left for 'insert'. */
  at?: { r: number; c: number }
  /** Default true: zero-prefixed numbers stay text. false: stored without leading zeros. */
  keepLeadingZeros: boolean
  name?: string
}

/** Raw cell input for an imported value: formulas become literal text; optionally strip leading zeros. */
export function importValue(raw: string, keepLeadingZeros: boolean): string {
  if (!keepLeadingZeros && isZeroPrefixed(raw)) {
    const t = raw.trim()
    const neg = t.startsWith('-')
    const digits = t.replace(/^[+-]?0+/, '') || '0'
    return (neg && digits !== '0' ? '-' : '') + digits
  }
  return literalize(raw)
}

export function importCsvOps(
  file: SheetFile,
  rows: string[][],
  opts: ImportOptions,
): { ops: Op[]; tabId: string; warnings: string[] } {
  const warnings: string[] = []
  let data = rows
  if (data.length > MAX_ROWS) {
    warnings.push(`Only the first ${MAX_ROWS.toLocaleString('en-US')} rows were imported.`)
    data = data.slice(0, MAX_ROWS)
  }
  let width = Math.max(1, ...data.map((r) => r.length))
  if (width > MAX_COLS) {
    warnings.push(`Only the first ${MAX_COLS.toLocaleString('en-US')} columns were imported.`)
    width = MAX_COLS
  }
  let literal = 0
  const value = (raw: string) => {
    const v = importValue(raw, opts.keepLeadingZeros)
    if (v !== raw && v.startsWith("'")) literal++
    return v
  }
  const done = (ops: Op[], tabId: string) => {
    if (literal)
      warnings.push(
        `${literal} ${literal === 1 ? 'cell looks' : 'cells look'} like a formula and ${literal === 1 ? 'was' : 'were'} imported as text.`,
      )
    return { ops, tabId, warnings }
  }
  if (opts.destination === 'new') {
    const taken = new Set(file.tabs.map((t) => t.name.toLowerCase()))
    let name = (opts.name ?? '')
      .replace(/\.(csv|tsv|txt)$/i, '')
      .replace(/[[\]*?/\\:]/g, ' ')
      .trim()
      .slice(0, 90)
    if (!name) name = nextTabName(file)
    for (let n = 2, base = name; taken.has(name.toLowerCase()); n++) name = base + ' ' + n
    const tab = blankTab(name, Math.max(100, data.length + 50), Math.max(26, width))
    while (file.tabs.some((t) => t.id === tab.id)) tab.id = newId('s')
    data.forEach((row, r) =>
      row.slice(0, width).forEach((raw, c) => {
        if (raw === '') return
        tab.cells[cellKey(tab.rows[r], tab.cols[c])] = { v: value(raw) }
      }),
    )
    return done(
      [{ t: 'ins', p: ['tabs'], v: tab, after: opts.tabId ?? file.tabs.at(-1)?.id ?? null }],
      tab.id,
    )
  }
  const tab = findTab(file, opts.tabId ?? '')
  if (!tab) throw new Error('Choose a tab to import into.')
  const at = opts.destination === 'insert' ? (opts.at ?? { r: 0, c: 0 }) : { r: 0, c: 0 }
  const ops: Op[] = []
  const gr = growOps(tab, 'row', at.r + data.length - tab.rows.length)
  const gc = growOps(tab, 'col', at.c + width - tab.cols.length)
  ops.push(...gr.ops, ...gc.ops)
  const rowsIds = [...tab.rows, ...gr.ids],
    colIds = [...tab.cols, ...gc.ids]
  if (opts.destination === 'replace') {
    // One op replaces all cells; its inverse restores them.
    const cells: SheetTab['cells'] = {}
    for (const key in tab.cells) {
      const { v: _v, ...rest } = tab.cells[key]
      if (Object.values(rest).some((x) => x !== undefined)) cells[key] = rest
    }
    data.forEach((row, r) =>
      row.slice(0, width).forEach((raw, c) => {
        if (raw === '') return
        const key = cellKey(rowsIds[r], colIds[c])
        cells[key] = { ...cells[key], v: value(raw) }
      }),
    )
    ops.push({ t: 'set', p: ['tabs', tab.id, 'cells'], v: cells })
    return done(ops, tab.id)
  }
  data.forEach((row, i) =>
    Array.from({ length: width }, (_, j) => row[j] ?? '').forEach((raw, j) => {
      const key = cellKey(rowsIds[at.r + i], colIds[at.c + j])
      const cur: Cell | undefined = tab.cells[key]
      const next: Cell = { ...cur }
      if (raw === '') delete next.v
      else next.v = value(raw)
      const out = Object.values(next).some((x) => x !== undefined) ? next : undefined
      if (cur?.v === out?.v && !!cur === !!out) return
      ops.push({ t: 'set', p: cellPath(tab.id, key), v: out })
    }),
  )
  return done(ops, tab.id)
}

/** Text another spreadsheet could run as a formula. Plain (possibly negative or currency) numbers are safe. */
export const FORMULA_LIKE = /^(?![+-]?\$?\d[\d,]*(?:\.\d+)?(?:[eE][+-]?\d+)?%?$)[=+\-@\t\r]/

/** CSV of displayed values (formula results, formatted), formula-like text escaped. Whole used range by default. */
export function exportCsv(file: SheetFile, engine: SheetEngine, tabId: string, x?: Rect): string {
  const tab = findTab(file, tabId)
  if (!tab) return ''
  let area = x ?? usedRect(tab)
  if (!x) {
    // Include spilled and pivot output, which has no raw cells.
    const { row, col } = axisIndex(tab)
    for (const key of engine.virtualCells(tabId).keys()) {
      const [rowId, colId] = splitKey(key)
      const r = row.get(rowId),
        c = col.get(colId)
      if (r === undefined || c === undefined) continue
      area = area
        ? {
            r0: Math.min(0, area.r0),
            c0: Math.min(0, area.c0),
            r1: Math.max(area.r1, r),
            c1: Math.max(area.c1, c),
          }
        : { r0: 0, c0: 0, r1: r, c1: c }
    }
  }
  if (!area) return ''
  // Exports start at A1 so the file mirrors the tab.
  const r0 = x ? area.r0 : 0,
    c0 = x ? area.c0 : 0
  const data: string[][] = []
  for (let r = r0; r <= Math.min(area.r1, tab.rows.length - 1); r++) {
    const line: string[] = []
    for (let c = c0; c <= Math.min(area.c1, tab.cols.length - 1); c++)
      line.push(displayText(file, engine, tabId, tab.rows[r], tab.cols[c]))
    data.push(line)
  }
  return Papa.unparse(data, { escapeFormulae: FORMULA_LIKE, newline: '\r\n' })
}
