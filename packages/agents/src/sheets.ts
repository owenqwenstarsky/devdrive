// Spreadsheets for agents: tabs, used ranges and cell values computed with the app's own formula
// engine, read by A1 range, and cells written with the app's own edit operations.
import Papa from 'papaparse'
import { blankSheet, blankTab, DEFAULT_COLS, DEFAULT_ROWS } from '../../editors/src/model/defaults'
import { applyOps, type Op } from '../../editors/src/model/ops'
import type { SheetFile, SheetTab } from '../../editors/src/model/v2'
import { literalize } from '../../editors/src/sheets/clipboard'
import { detectDelimiter, importCsvOps, parseCsv } from '../../editors/src/sheets/csv'
import { addTabOps, setValuesOps } from '../../editors/src/sheets/operations'
import { freshIds } from '../../editors/src/model/ids'
import { createEngine, isError, type Scalar, type SheetEngine } from '../../editors/src/sheets/calc'
import {
  axisIndex,
  formatRect,
  MAX_COLS,
  MAX_ROWS,
  parseRange,
  quoteSheet,
  splitKey,
  tabByName,
  usedRect,
  type Rect,
} from '../../editors/src/sheets/addresses'
import { displayText } from '../../editors/src/sheets/format'
import { Fault } from '../../domain/src/policy'

/** Cells returned by one read. */
export const CELL_LIMIT = 10_000
export const COLUMN_LIMIT = 500
/** How long one recalculation may run before remaining cells report #NUM!. */
const CALC_MS = 5000

export type SheetMode = 'values' | 'formulas' | 'display'
export type CellValue = string | number | boolean | null

export const engineFor = (file: SheetFile) => createEngine(file, { timeBudgetMs: CALC_MS })

/** Populated area of a tab, including spilled and pivot output that has no cells of its own. */
export function usedArea(tab: SheetTab, engine: SheetEngine): Rect | null {
  let area = usedRect(tab)
  const { row, col } = axisIndex(tab)
  for (const key of engine.virtualCells(tab.id).keys()) {
    const [rowId, colId] = splitKey(key)
    const r = row.get(rowId),
      c = col.get(colId)
    if (r === undefined || c === undefined) continue
    area = area
      ? { r0: area.r0, c0: area.c0, r1: Math.max(area.r1, r), c1: Math.max(area.c1, c) }
      : { r0: r, c0: c, r1: r, c1: c }
  }
  // Areas start at A1, so row and column numbers read the same as in the app.
  return area && { r0: 0, c0: 0, r1: area.r1, c1: area.c1 }
}

export type TabInfo = {
  id: string
  name: string
  hidden: boolean
  rows: number
  columns: number
  used: string | null
}
export const tabsOf = (file: SheetFile, engine: SheetEngine): TabInfo[] =>
  file.tabs.map((t) => {
    const area = usedArea(t, engine)
    return {
      id: t.id,
      name: t.name,
      hidden: !!t.hidden,
      rows: t.rows.length,
      columns: t.cols.length,
      used: area && formatRect(area),
    }
  })

const plain = (v: Scalar): CellValue => (isError(v) ? v.code : v)

function cellAt(
  file: SheetFile,
  engine: SheetEngine,
  tab: SheetTab,
  mode: SheetMode,
  r: number,
  c: number,
) {
  const row = tab.rows[r],
    col = tab.cols[c]
  if (mode === 'formulas') return tab.cells[row + ':' + col]?.v ?? null
  if (mode === 'display') return displayText(file, engine, tab.id, row, col)
  return plain(engine.value(tab.id, row, col))
}

export const toCsv = (rows: CellValue[][]) =>
  Papa.unparse(
    rows.map((r) => r.map((v) => (v === null ? '' : String(v)))),
    { newline: '\n' },
  )

/**
 * Cells of an A1 range ("B2:D9", "Budget!A:C" or "3:5"), by default the tab's used area, at most
 * CELL_LIMIT cells. A larger range returns its first rows and the range to read next.
 */
export function readSheet(
  file: SheetFile,
  opts: { tab?: string; range?: string; mode: SheetMode },
  engine = engineFor(file),
) {
  let tab = opts.tab ? tabByName(file, opts.tab) : (file.tabs.find((t) => !t.hidden) ?? file.tabs[0])
  if (!tab)
    throw new Fault('No tab is named ' + JSON.stringify(opts.tab), 404, 'unavailable', {
      tabs: file.tabs.map((t) => t.name),
    })
  let area: Rect | null
  if (opts.range) {
    // The range may name its tab; its size bounds the range.
    const sheet = parseRange(opts.range, { rows: MAX_ROWS, cols: MAX_COLS })?.sheet
    if (sheet) {
      tab = tabByName(file, sheet)
      if (!tab)
        throw new Fault('No tab is named ' + JSON.stringify(sheet), 404, 'unavailable', {
          tabs: file.tabs.map((t) => t.name),
        })
    }
    const parsed = parseRange(opts.range, { rows: tab.rows.length, cols: tab.cols.length })
    if (!parsed)
      throw new Fault('Use an A1 range inside the tab, such as A1:D20', 400, 'invalid', {
        rows: tab.rows.length,
        columns: tab.cols.length,
      })
    area = parsed.rect
  } else area = usedArea(tab, engine)
  const name = tab.name
  if (!area) return { tab: name, range: null, rows: [] as CellValue[][], next_range: null }
  const width = area.c1 - area.c0 + 1
  if (width > COLUMN_LIMIT)
    throw new Fault(`Ask for at most ${COLUMN_LIMIT} columns at a time`, 400, 'invalid')
  const last = Math.min(area.r1, area.r0 + Math.floor(CELL_LIMIT / width) - 1)
  const rows: CellValue[][] = []
  for (let r = area.r0; r <= last; r++) {
    const line: CellValue[] = []
    for (let c = area.c0; c <= area.c1; c++) line.push(cellAt(file, engine, tab, opts.mode, r, c))
    rows.push(line)
  }
  const label = (x: Rect) => quoteSheet(name) + '!' + formatRect(x)
  return {
    tab: name,
    range: label({ ...area, r1: last }),
    rows,
    next_range: last < area.r1 ? label({ ...area, r0: last + 1 }) : null,
  }
}

/** A short description of a spreadsheet for read_file: its tabs and the start of each. */
export function sheetSummary(file: SheetFile): string {
  const engine = engineFor(file)
  const out = [
    'Spreadsheet. Use read_sheet to read cells by range, with values, formulas or formatted text.',
    '',
  ]
  for (const t of tabsOf(file, engine)) {
    out.push(`## ${t.name}${t.hidden ? ' (hidden)' : ''}: ${t.used ? 'used range ' + t.used : 'empty'}`)
    if (!t.used) continue
    const { rows, next_range } = readSheet(
      file,
      { tab: t.name, range: previewRange(t.used), mode: 'display' },
      engine,
    )
    out.push(toCsv(rows).trim())
    if (next_range || t.used !== previewRange(t.used)) out.push('…')
    out.push('')
  }
  return out.join('\n').trim()
}
/** The top-left 20 rows and 12 columns of a used range. */
function previewRange(used: string) {
  const [, end = 'A1'] = used.split(':')
  const m = /^([A-Z]+)(\d+)$/.exec(end)!
  const col = m[1].length > 1 || m[1] > 'L' ? 'L' : m[1]
  return 'A1:' + col + Math.min(20, Number(m[2]))
}

/* ───────────── Writing ───────────── */

/** Characters a tab name can't contain (formula references and the app refuse them). */
const BAD_TAB = /[[\]*?/\\:]/

/** Raw input for a cell, as if typed: strings as given ('=' starts a formula), null clears it. */
function rawInput(v: CellValue, literal: boolean): string {
  if (v === null) return ''
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (typeof v === 'number') return String(v)
  return literal ? literalize(v) : v
}

/**
 * Adds rows or columns at the end of a tab as one op. (The app's growOps inserts them one by one,
 * which is slow for the thousands a single write can add.)
 */
function grow(tab: SheetTab, axis: 'rows' | 'cols', count: number): Op[] {
  if (count <= 0) return []
  const ids = freshIds(count, tab[axis], axis === 'rows' ? 'r' : 'c')
  return [{ t: 'set', p: ['tabs', tab.id, axis], v: [...tab[axis], ...ids] }]
}

function apply(file: SheetFile, ops: Op[]) {
  const r = applyOps(file, ops)
  if (r.skipped.length) throw new Fault('The spreadsheet changed while it was being edited', 409)
  return r.root
}

/**
 * Writes a block of values with its top-left at `start` ("B2" or "Budget!B2"), in the tab named
 * `tab` or a new tab `addTab`. Rows and columns are added when the block runs past the tab's end.
 * `literal` stores text that starts with '=' as text instead of a formula.
 */
export function writeSheet(
  file: SheetFile,
  opts: { tab?: string; addTab?: string; start?: string; values: CellValue[][]; literal?: boolean },
) {
  const width = Math.max(0, ...opts.values.map((r) => r.length))
  const cells = opts.values.reduce((n, r) => n + r.length, 0)
  if (!opts.values.length || !width) throw new Fault('Give at least one value', 400, 'invalid')
  if (cells > CELL_LIMIT) throw new Fault(`Write at most ${CELL_LIMIT} cells at a time`, 400, 'invalid')
  const start = parseRange(opts.start ?? 'A1', { rows: MAX_ROWS, cols: MAX_COLS })
  if (!start || start.whole || start.rect.r0 !== start.rect.r1 || start.rect.c0 !== start.rect.c1)
    throw new Fault('Start at one cell, such as A1 or Budget!B2', 400, 'invalid')
  const { r0, c0 } = start.rect
  if (r0 + opts.values.length > MAX_ROWS || c0 + width > MAX_COLS)
    throw new Fault('These values run past the largest sheet DevDrive supports', 400, 'invalid')
  const named = start.sheet ?? opts.tab
  let tab: SheetTab | undefined
  if (opts.addTab !== undefined) {
    const name = opts.addTab.trim()
    if (!name || name.length > 100 || BAD_TAB.test(name))
      throw new Fault('Name the tab without [ ] * ? / \\ or :', 400, 'invalid')
    if (tabByName(file, name))
      throw new Fault('A tab is already named ' + JSON.stringify(name), 409, 'conflict')
    if (named && named.toLowerCase() !== name.toLowerCase())
      throw new Fault('Write to the new tab, or leave add_tab out', 400, 'invalid')
    const added = addTabOps(file, name)
    file = apply(file, added.ops)
    tab = file.tabs.find((t) => t.id === added.tabId)!
  } else {
    tab = named ? tabByName(file, named) : (file.tabs.find((t) => !t.hidden) ?? file.tabs[0])
    if (!tab)
      throw new Fault('No tab is named ' + JSON.stringify(named), 404, 'unavailable', {
        tabs: file.tabs.map((t) => t.name),
      })
  }
  file = apply(file, [
    ...grow(tab, 'rows', r0 + opts.values.length - tab.rows.length),
    ...grow(tab, 'cols', c0 + width - tab.cols.length),
  ])
  tab = file.tabs.find((t) => t.id === tab!.id)!
  const values = opts.values.flatMap((row, i) =>
    row.map((v, j) => ({ r: r0 + i, c: c0 + j, raw: rawInput(v, !!opts.literal) })),
  )
  const ops = setValuesOps(file, tab.id, values)
  file = apply(file, ops)
  const area = { r0, c0, r1: r0 + opts.values.length - 1, c1: c0 + width - 1 }
  return {
    file,
    tab: tab.name,
    range: quoteSheet(tab.name) + '!' + formatRect(area),
    changed: ops.length,
  }
}

/** A new spreadsheet holding a CSV or TSV table in its first tab, imported as the app imports it. */
export function sheetFromCsv(text: string, tab?: string) {
  const file = blankSheet()
  const name = tab?.trim() ?? file.tabs[0].name
  if (!name || name.length > 100 || BAD_TAB.test(name))
    throw new Fault('Name the tab without [ ] * ? / \\ or :', 400, 'invalid')
  const rows = text.trim() ? parseCsv(text, detectDelimiter(text)) : []
  // Sized for the table up front, as the app sizes a new tab for an import, so nothing grows row by row.
  const width = Math.min(
    MAX_COLS,
    rows.reduce((n, r) => Math.max(n, r.length), 1),
  )
  file.tabs[0] = blankTab(
    name,
    Math.min(MAX_ROWS, Math.max(DEFAULT_ROWS, rows.length + 50)),
    Math.max(DEFAULT_COLS, width),
  )
  const r = importCsvOps(file, rows, {
    destination: 'replace',
    tabId: file.tabs[0].id,
    keepLeadingZeros: true,
  })
  return { file: apply(file, r.ops), warnings: r.warnings }
}
