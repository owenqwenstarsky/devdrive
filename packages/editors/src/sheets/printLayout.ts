// Print pagination (pure).
import type { PrintSetup, SheetFile } from '../model/v2'
import { findTab, resolveRange, usedRect, type Rect } from './addresses'

export type PrintPage = { rows: number[]; cols: number[]; repeatRows: number[] }

/** Paper sizes in inches (portrait). */
const PAPER: Record<PrintSetup['size'], [number, number]> = {
  letter: [8.5, 11],
  legal: [8.5, 14],
  a4: [8.27, 11.69],
  a5: [5.83, 8.27],
  tabloid: [11, 17],
}
export const PRINT_DPI = 96
export const PRINT_MARGIN_IN = 0.5

/** Printable area in CSS px for a setup. */
export function printableSize(setup: Pick<PrintSetup, 'size' | 'orientation'>) {
  let [w, h] = PAPER[setup.size]
  if (setup.orientation === 'landscape') [w, h] = [h, w]
  return { width: (w - 2 * PRINT_MARGIN_IN) * PRINT_DPI, height: (h - 2 * PRINT_MARGIN_IN) * PRINT_DPI }
}

/** Split the print area into pages. Page size in CSS px at 96 dpi from setup.size/orientation minus
 *  0.5in margins; scale applies; manual breaks (setup.breaks row IDs) start a new page; repeated header
 *  rows are listed per page; hidden rows/columns skipped. Area: setup.range, else `selection`, else used range. */
export function paginate(
  file: SheetFile,
  tabId: string,
  setup: PrintSetup,
  opts: { rowHeight: (r: number) => number; colWidth: (c: number) => number; selection?: Rect },
): { pages: PrintPage[]; area: Rect | null; scale: number } {
  const tab = findTab(file, tabId)
  if (!tab) return { pages: [], area: null, scale: 1 }
  const area = (setup.range && resolveRange(tab, setup.range)) || opts.selection || usedRect(tab)
  if (!area) return { pages: [], area: null, scale: 1 }
  const rows: number[] = [],
    cols: number[] = []
  for (let r = area.r0; r <= Math.min(area.r1, tab.rows.length - 1); r++)
    if (!tab.rowProps[tab.rows[r]]?.hidden) rows.push(r)
  for (let c = area.c0; c <= Math.min(area.c1, tab.cols.length - 1); c++)
    if (!tab.colProps[tab.cols[c]]?.hidden) cols.push(c)
  if (!rows.length || !cols.length) return { pages: [], area, scale: 1 }
  const page = printableSize(setup)
  const totalW = cols.reduce((s, c) => s + opts.colWidth(c), 0)
  const totalH = rows.reduce((s, r) => s + opts.rowHeight(r), 0)
  let scale = 1
  if (typeof setup.scale === 'number') scale = setup.scale / 100
  else if (setup.scale === 'fit-width') scale = Math.min(1, page.width / totalW)
  else if (setup.scale === 'fit-height') scale = Math.min(1, page.height / totalH)
  else if (setup.scale === 'fit-page') scale = Math.min(1, page.width / totalW, page.height / totalH)
  const W = page.width / scale,
    H = page.height / scale
  const repeat = rows.slice(0, Math.min(setup.repeatRows, rows.length))
  const repeatH = repeat.reduce((s, r) => s + opts.rowHeight(r), 0)
  const repeatSet = new Set(repeat)
  const breaks = new Set(setup.breaks)
  // Column bands.
  const colBands: number[][] = []
  let band: number[] = [],
    used = 0
  for (const c of cols) {
    const w = opts.colWidth(c)
    if (band.length && used + w > W) {
      colBands.push(band)
      band = []
      used = 0
    }
    band.push(c)
    used += w
  }
  if (band.length) colBands.push(band)
  // Row bands: the first page holds the repeated rows naturally; later pages reserve room for them.
  const rowBands: number[][] = []
  let cur: number[] = []
  used = 0
  const avail = () => (rowBands.length === 0 ? H : Math.max(1, H - repeatH))
  for (const r of rows) {
    const h = opts.rowHeight(r)
    const manual = breaks.has(tab.rows[r]) && cur.length > 0
    if (cur.length && (manual || used + h > avail())) {
      rowBands.push(cur)
      cur = []
      used = 0
    }
    cur.push(r)
    used += h
  }
  if (cur.length) rowBands.push(cur)
  const pages: PrintPage[] = []
  for (const cb of colBands)
    rowBands.forEach((rb, i) => {
      const startsWithHeader = rb.length > 0 && repeatSet.has(rb[0])
      pages.push({ rows: rb, cols: cb, repeatRows: i > 0 && !startsWithHeader ? repeat : [] })
    })
  return { pages, area, scale }
}
