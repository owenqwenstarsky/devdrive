// Copy/paste of cell blocks: native fragment, HTML table, TSV.
// Native fragments are trusted (relative formulas adjust); HTML and text are untrusted, so input starting
// with '=' pastes as literal text.
import Papa from 'papaparse'
import type { Op } from '../model/ops'
import type { Cell, SheetFile } from '../model/v2'
import { FRAGMENT_MIME, fragmentToCells, type CellBlock, type Fragment } from '../interop/fragments'
import { cellKey, findTab, rect, rectIntersects, resolveRange, type Rect } from './addresses'
import type { SheetEngine } from './calc/graph'
import { shiftFormula } from './calc/references'
import { isFormula } from './calc/values'
import { displayText, normalizeStyle, styleById, styleInterner } from './format'
import { cellPath, growOps } from './operations'

const MAX_COPY_CELLS = 1_000_000

/** Cell block for a rectangle (raw input, display text, resolved style), skipping nothing. */
export function copyBlock(file: SheetFile, engine: SheetEngine, tabId: string, x: Rect): CellBlock {
  const tab = findTab(file, tabId)
  if (!tab) return { rows: [] }
  const r1 = Math.min(x.r1, tab.rows.length - 1),
    c1 = Math.min(x.c1, tab.cols.length - 1)
  const width = c1 - x.c0 + 1
  const maxRows = Math.max(1, Math.floor(MAX_COPY_CELLS / Math.max(1, width)))
  const rows: CellBlock['rows'] = []
  for (let r = x.r0; r <= Math.min(r1, x.r0 + maxRows - 1); r++) {
    const line: CellBlock['rows'][number] = []
    for (let c = x.c0; c <= c1; c++) {
      const rowId = tab.rows[r],
        colId = tab.cols[c]
      const cell = tab.cells[cellKey(rowId, colId)]
      const style = normalizeStyle(styleById(file, cell?.s))
      const item: CellBlock['rows'][number][number] = {
        display: displayText(file, engine, tabId, rowId, colId),
      }
      if (cell?.v !== undefined && cell.v !== '') item.v = cell.v
      if (Object.keys(style).length) item.style = style
      line.push(item)
    }
    rows.push(line)
  }
  return { rows, origin: { tab: tabId, row: x.r0, col: x.c0 } }
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function tsvField(s: string) {
  return /[\t\n\r"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}

export function blockToTSV(block: CellBlock) {
  return block.rows.map((row) => row.map((c) => tsvField(c.display)).join('\t')).join('\n')
}

export function blockToHTML(block: CellBlock) {
  const css = (s: CellBlock['rows'][number][number]['style']) => {
    if (!s) return ''
    const parts: string[] = []
    if (s.bold) parts.push('font-weight:bold')
    if (s.italic) parts.push('font-style:italic')
    if (s.underline || s.strike)
      parts.push(
        'text-decoration:' +
          [s.underline && 'underline', s.strike && 'line-through'].filter(Boolean).join(' '),
      )
    if (s.color) parts.push('color:' + s.color)
    if (s.fill) parts.push('background-color:' + s.fill)
    if (s.align) parts.push('text-align:' + s.align)
    return parts.length ? ` style="${parts.join(';')}"` : ''
  }
  const body = block.rows
    .map(
      (row) =>
        '<tr>' +
        row
          .map((c) => `<td${css(c.style)}>${escapeHtml(c.display).replace(/\n/g, '<br>')}</td>`)
          .join('') +
        '</tr>',
    )
    .join('')
  return `<table><tbody>${body}</tbody></table>`
}

/** Clipboard payloads for a copy: native fragment JSON, HTML table and TSV of displayed values. */
export function clipboardPayload(fragment: Fragment, block: CellBlock): Record<string, string> {
  return {
    [FRAGMENT_MIME]: JSON.stringify(fragment),
    'text/html': blockToHTML(block),
    'text/plain': blockToTSV(block),
  }
}

/** Parse TSV/plain text (external, untrusted). */
export function blockFromText(text: string): CellBlock {
  let s = text.replace(/\r\n?/g, '\n')
  if (s.endsWith('\n')) s = s.slice(0, -1)
  if (!s.includes('\t') && !s.includes('\n')) return { rows: [[{ v: s, display: s }]] }
  const parsed = Papa.parse<string[]>(s, {
    delimiter: '\t',
    newline: '\n',
    quoteChar: '"',
    skipEmptyLines: false,
  })
  const data = parsed.data.length ? parsed.data : [[s]]
  const width = Math.max(...data.map((r) => r.length))
  return {
    rows: data.map((r) =>
      Array.from({ length: width }, (_, i) => ({ v: r[i] ?? '', display: r[i] ?? '' })),
    ),
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
function decodeEntities(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}
function cellText(html: string) {
  return decodeEntities(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div)>\s*(?=\S)/gi, '\n')
      .replace(/<[^>]*>/g, ''),
  )
    .replace(/[ \t\r\f]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim()
}

/** Parse the first <table> of external HTML (untrusted); null when none. Never executes or loads anything. */
export function blockFromHTML(html: string): CellBlock | null {
  const table = /<table[\s\S]*?<\/table>/i.exec(html)
  if (!table) return null
  const rows: CellBlock['rows'] = []
  const pending: { col: number; left: number; cell: CellBlock['rows'][number][number] }[] = []
  for (const tr of table[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const line: CellBlock['rows'][number] = []
    const place = () => {
      for (;;) {
        const span = pending.find((p) => p.col === line.length && p.left > 0)
        if (!span) break
        span.left--
        line.push({ v: '', display: '' })
      }
    }
    for (const td of tr[1].matchAll(/<(td|th)([^>]*)>([\s\S]*?)<\/\1>/gi)) {
      place()
      const attrs = td[2]
      const text = cellText(td[3])
      const style: NonNullable<CellBlock['rows'][number][number]['style']> = {}
      const inline = /style\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ?? ''
      if (
        td[1].toLowerCase() === 'th' ||
        /font-weight\s*:\s*(bold|[6-9]00)/i.test(inline) ||
        /<(b|strong)\b/i.test(td[3])
      )
        style.bold = true
      if (/font-style\s*:\s*italic/i.test(inline) || /<(i|em)\b/i.test(td[3])) style.italic = true
      const color = /(?:^|;)\s*color\s*:\s*(#[0-9a-f]{6})/i.exec(inline)?.[1]
      if (color) style.color = color.toLowerCase()
      const fill = /background(?:-color)?\s*:\s*(#[0-9a-f]{6})/i.exec(inline)?.[1]
      if (fill) style.fill = fill.toLowerCase()
      const cell: CellBlock['rows'][number][number] = { v: text, display: text }
      if (Object.keys(style).length) cell.style = style
      const col = line.length
      line.push(cell)
      const colspan = Math.min(100, Number(/colspan\s*=\s*"?(\d+)/i.exec(attrs)?.[1] ?? 1))
      for (let k = 1; k < colspan; k++) line.push({ v: '', display: '' })
      const rowspan = Math.min(1000, Number(/rowspan\s*=\s*"?(\d+)/i.exec(attrs)?.[1] ?? 1))
      for (let k = 0; k < colspan && rowspan > 1; k++)
        pending.push({ col: col + k, left: rowspan - 1, cell })
    }
    place()
    rows.push(line)
  }
  if (!rows.length) return null
  const width = Math.max(1, ...rows.map((r) => r.length))
  return {
    rows: rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? { v: '', display: '' })),
  }
}

export type ClipboardRead = {
  block: CellBlock
  trusted: boolean
  source: 'fragment' | 'html' | 'text'
  fragment?: Fragment
}

/** Prefer a native fragment, then an HTML table, then TSV/plain text. */
export function readClipboard(get: (mime: string) => string): ClipboardRead | null {
  const safe = (mime: string) => {
    try {
      return get(mime) || ''
    } catch {
      return ''
    }
  }
  const native = safe(FRAGMENT_MIME)
  if (native) {
    try {
      const fragment = JSON.parse(native) as Fragment
      if (fragment && fragment.v === 1) {
        const cells = fragment.cells ?? fragmentToCells(fragment)
        if (cells && Array.isArray(cells.rows))
          return { block: cells, trusted: true, source: 'fragment', fragment }
        if (fragment.chart) return { block: { rows: [] }, trusted: true, source: 'fragment', fragment }
      }
    } catch {
      // Fall through to HTML/text.
    }
  }
  const html = safe('text/html')
  if (html) {
    const block = blockFromHTML(html)
    if (block) return { block, trusted: false, source: 'html' }
  }
  const text = safe('text/plain')
  if (text) return { block: blockFromText(text), trusted: false, source: 'text' }
  return null
}

export type PasteMode = 'all' | 'values' | 'formulas' | 'formats'

/** Untrusted input that would be a formula becomes literal text. */
export function literalize(raw: string) {
  return raw.length > 1 && raw[0] === '=' ? "'" + raw : raw
}

/**
 * Ops to paste `block` with its top-left at (r, c). Trusted blocks (native fragments) adjust relative
 * formula references by the offset from block.origin; untrusted text starting with '=' is pasted as
 * literal text (prefixed with an apostrophe). Warns when the paste would split or cover merged cells.
 * Pasting a block into a larger selection `fillRect` whose size is a multiple of the block repeats it.
 * Rows and columns are appended when the paste extends past the end of the tab.
 */
export function pasteOps(
  file: SheetFile,
  tabId: string,
  at: { r: number; c: number },
  block: CellBlock,
  opts: { mode: PasteMode; transpose?: boolean; trusted: boolean; fillRect?: Rect },
): { ops: Op[]; warnings: string[]; rect: Rect } {
  const tab = findTab(file, tabId)
  const empty = { ops: [], warnings: [], rect: rect(at.r, at.c) }
  if (!tab || !block.rows.length || !block.rows[0].length) return empty
  // Source cells with their original positions (for relative adjustment).
  type Src = { cell: CellBlock['rows'][number][number]; sr: number; sc: number }
  let grid: Src[][] = block.rows.map((row, i) =>
    row.map((cell, j) => ({ cell, sr: (block.origin?.row ?? 0) + i, sc: (block.origin?.col ?? 0) + j })),
  )
  if (opts.transpose) grid = grid[0].map((_, j) => grid.map((row) => row[j]))
  const bh = grid.length,
    bw = grid[0].length
  let h = bh,
    w = bw
  let top = at
  const f = opts.fillRect
  if (f) {
    const fh = f.r1 - f.r0 + 1,
      fw = f.c1 - f.c0 + 1
    if (fh % bh === 0 && fw % bw === 0) {
      h = fh
      w = fw
      top = { r: f.r0, c: f.c0 }
    }
  }
  const target = rect(top.r, top.c, top.r + h - 1, top.c + w - 1)
  const warnings: string[] = []
  const ops: Op[] = []
  // Grow the tab when needed.
  const growRows = growOps(tab, 'row', target.r1 + 1 - tab.rows.length)
  const growCols = growOps(tab, 'col', target.c1 + 1 - tab.cols.length)
  ops.push(...growRows.ops, ...growCols.ops)
  const rows = [...tab.rows, ...growRows.ids],
    cols = [...tab.cols, ...growCols.ids]
  if (growRows.ids.length || growCols.ids.length)
    warnings.push(
      `Added ${[growRows.ids.length && growRows.ids.length + ' rows', growCols.ids.length && growCols.ids.length + ' columns'].filter(Boolean).join(' and ')} to fit the paste.`,
    )
  for (const m of tab.merges) {
    const mr = resolveRange(tab, m)
    if (!mr || !rectIntersects(mr, target)) continue
    const inside = mr.r0 >= target.r0 && mr.r1 <= target.r1 && mr.c0 >= target.c0 && mr.c1 <= target.c1
    if (!inside) {
      warnings.push(
        'The paste overlaps merged cells; only the visible upper-left cell of a merge shows its value.',
      )
      break
    }
  }
  const limits = { rows: rows.length, cols: cols.length }
  const intern = styleInterner(file)
  let literalized = 0
  const cellOps: Op[] = []
  for (let i = 0; i < h; i++)
    for (let j = 0; j < w; j++) {
      const src = grid[i % bh][j % bw]
      const r = top.r + i,
        c = top.c + j
      const key = cellKey(rows[r], cols[c])
      const cur = tab.cells[key]
      const next: Cell = { ...cur }
      let raw = src.cell.v ?? (opts.trusted ? undefined : src.cell.display)
      if (raw !== undefined) {
        if (!opts.trusted) {
          const lit = literalize(raw)
          if (lit !== raw) literalized++
          raw = lit
        } else if (isFormula(raw)) {
          if (opts.mode === 'values') raw = src.cell.display
          else raw = shiftFormula(raw, r - src.sr, c - src.sc, limits)
        }
      }
      if (opts.mode !== 'formats') {
        if (raw === undefined || raw === '') delete next.v
        else next.v = raw
      }
      if (opts.mode === 'all' || opts.mode === 'formats') {
        const id = intern.idFor(src.cell.style)
        if (id === undefined) delete next.s
        else next.s = id
      }
      const value = Object.values(next).some((v) => v !== undefined) ? next : undefined
      if (cur?.v === value?.v && cur?.s === value?.s && !!cur === !!value) continue
      cellOps.push({ t: 'set', p: cellPath(tabId, key), v: value })
    }
  if (literalized)
    warnings.push(
      `${literalized} pasted ${literalized === 1 ? 'value looks' : 'values look'} like a formula and ${literalized === 1 ? 'was' : 'were'} kept as text.`,
    )
  ops.push(...intern.ops, ...cellOps)
  return { ops, warnings, rect: target }
}
