// Native typed clipboard fragments exchanged between DevDrive editors. A fragment is preferred over
// HTML, TSV or plain text when pasting inside DevDrive. Conversions between kinds live here too.
//
// Every conversion produces fresh IDs (blocks, objects, groups), so pasting twice never duplicates an
// identity. Charts become snapshots unless the caller explicitly asks for a live link.
import { z } from 'zod'
import { blockTypesWithId } from '../model/blocks'
import { newId } from '../model/ids'
import { isSafeLink, richTextIssues, type RichMark, type RichNode } from '../model/richtext'
import { SLIDE_SIZE } from '../model/defaults'
import { cellStyle, chartSpec, slideObject } from '../model/v2'
import type { CellStyle, ChartSpec, Paragraph, SlideObject, TextRun } from '../model/v2'

export const FRAGMENT_MIME = 'application/x-devdrive-fragment+json'

export type FragmentSource = {
  item: string
  kind: 'doc' | 'sheet' | 'slides'
  name?: string
  head?: number
}

/** A rectangular block of cells: raw input, display text and resolved styles (not style IDs). */
export type CellBlock = {
  rows: { v?: string; display: string; style?: Omit<CellStyle, 'id'> }[][]
  /** Source tab and anchor so relative formulas can be adjusted on paste. */
  origin?: { tab: string; row: number; col: number }
}

export type Fragment = {
  v: 1
  source?: FragmentSource
  /** ProseMirror slice content (block or inline nodes). */
  doc?: RichNode[]
  cells?: CellBlock
  objects?: SlideObject[]
  /** A chart with its current data snapshot and, when copied from Sheets, its source range. */
  chart?: {
    spec: ChartSpec
    data: { labels: string[]; series: { name: string; values: (number | null)[] }[] }
    source?: { item: string; tab: string }
  }
}

/* ───────────────────────── Shared helpers ───────────────────────── */

/** Deep copy of rich nodes with a fresh `attrs.id` on every block type that carries one. */
export function withFreshIds(nodes: RichNode[]): RichNode[] {
  const visit = (n: RichNode): RichNode => {
    const out: RichNode = { ...n }
    if (n.attrs) out.attrs = { ...n.attrs }
    if (blockTypesWithId.has(n.type)) out.attrs = { ...out.attrs, id: newId('b') }
    if (n.marks)
      out.marks = n.marks.map((m) => ({ ...m, ...(m.attrs ? { attrs: { ...m.attrs } } : {}) }))
    if (n.content) out.content = n.content.map(visit)
    return out
  }
  return nodes.map(visit)
}

/** Plain text of rich nodes; blocks are separated by newlines. */
export function richToPlain(nodes: RichNode[] | undefined): string {
  const lines: string[] = []
  let cur = ''
  const inline = (n: RichNode) => {
    if (n.type === 'text') cur += n.text ?? ''
    else if (n.type === 'hardBreak') cur += '\n'
    else n.content?.forEach(inline)
  }
  const block = (n: RichNode) => {
    if (n.type === 'text' || n.type === 'hardBreak') return inline(n)
    const hasBlocks = n.content?.some(
      (c) => c.type !== 'text' && c.type !== 'hardBreak' && c.type !== 'mention',
    )
    if (hasBlocks) {
      if (n.type === 'tableRow') {
        const cells = (n.content ?? []).map((c) => richToPlain(c.content).replace(/\n/g, ' '))
        if (cur) lines.push(cur)
        cur = ''
        lines.push(cells.join('\t'))
        return
      }
      n.content!.forEach(block)
      return
    }
    if (cur) lines.push(cur)
    cur = ''
    n.content?.forEach(inline)
    lines.push(cur)
    cur = ''
  }
  nodes?.forEach(block)
  if (cur) lines.push(cur)
  return lines.join('\n')
}

const paragraph = (text: string, marks?: RichMark[], attrs: Record<string, unknown> = {}): RichNode => ({
  type: 'paragraph',
  attrs: { id: newId('b'), ...attrs },
  ...(text ? { content: [{ type: 'text', text, ...(marks?.length ? { marks } : {}) }] } : {}),
})

function styleMarks(style: Omit<CellStyle, 'id'> | undefined): RichMark[] {
  if (!style) return []
  const marks: RichMark[] = []
  if (style.bold) marks.push({ type: 'bold' })
  if (style.italic) marks.push({ type: 'italic' })
  if (style.underline) marks.push({ type: 'underline' })
  if (style.strike) marks.push({ type: 'strike' })
  const ts: Record<string, string> = {}
  if (style.color) ts.color = style.color
  if (style.font) ts.fontFamily = style.font
  if (Object.keys(ts).length) marks.push({ type: 'textStyle', attrs: ts })
  return marks
}

const numeric = (s: string) => s.trim() !== '' && Number.isFinite(Number(s.replace(/[,%$€£\s]/g, '')))

/** A header row is likely when the first row is all text and later rows hold numbers, or it is bold. */
export function looksLikeHeader(rows: { display: string; style?: { bold?: boolean } }[][]) {
  if (rows.length < 2) return false
  const first = rows[0]
  if (!first.length || first.some((c) => !c.display.trim())) return false
  if (first.every((c) => c.style?.bold)) return true
  if (first.some((c) => numeric(c.display))) return false
  return rows.slice(1).some((r) => r.some((c) => numeric(c.display)))
}

function tableNode(
  rows: { text: string; style?: Omit<CellStyle, 'id'> }[][],
  header: boolean,
): RichNode {
  const width = Math.max(1, ...rows.map((r) => r.length))
  return {
    type: 'table',
    attrs: { id: newId('b') },
    content: rows.map((r, i) => ({
      type: 'tableRow',
      attrs: { id: newId('b') },
      content: Array.from({ length: width }, (_, c) => {
        const cell = r[c] ?? { text: '' }
        const align = cell.style?.align
        return {
          type: header && i === 0 ? 'tableHeader' : 'tableCell',
          attrs: { id: newId('b') },
          content: [paragraph(cell.text, styleMarks(cell.style), align ? { textAlign: align } : {})],
        }
      }),
    })),
  }
}

type ChartData = NonNullable<Fragment['chart']>['data']

function chartRows(title: string, data: ChartData, labelHeader = 'Category') {
  const header = [labelHeader, ...data.series.map((s) => s.name || 'Series')]
  const n = Math.max(data.labels.length, ...data.series.map((s) => s.values.length), 0)
  const body = Array.from({ length: n }, (_, i) => [
    data.labels[i] ?? '',
    ...data.series.map((s) =>
      s.values[i] === null || s.values[i] === undefined ? '' : String(s.values[i]),
    ),
  ])
  return { title, rows: [header, ...body] }
}

/** Chart → title paragraph, data table and caption (no image, so it stays editable and accessible). */
function chartToDoc(title: string, type: string, data: ChartData, sourceName?: string): RichNode[] {
  const { rows } = chartRows(title, data)
  const caption =
    'Chart snapshot (' +
    type +
    ')' +
    (sourceName ? ' from ' + sourceName : '') +
    '. Values as of copying.'
  return [
    ...(title ? [paragraph(title, [{ type: 'bold' }])] : []),
    tableNode(
      rows.map((r) => r.map((text) => ({ text }))),
      true,
    ),
    paragraph(caption, [{ type: 'italic' }]),
  ]
}

const PX_PER_PT = SLIDE_SIZE.width / 960

function runsToInline(runs: TextRun[]): RichNode[] {
  const out: RichNode[] = []
  for (const r of runs) {
    if (!r.text) continue
    const marks: RichMark[] = []
    if (r.bold) marks.push({ type: 'bold' })
    if (r.italic) marks.push({ type: 'italic' })
    if (r.underline) marks.push({ type: 'underline' })
    if (r.strike) marks.push({ type: 'strike' })
    if (r.baseline === 'sub') marks.push({ type: 'subscript' })
    if (r.baseline === 'super') marks.push({ type: 'superscript' })
    if (r.highlight) marks.push({ type: 'highlight', attrs: { color: r.highlight } })
    if (r.link && isSafeLink(r.link)) marks.push({ type: 'link', attrs: { href: r.link } })
    const ts: Record<string, string> = {}
    if (r.color) ts.color = r.color
    if (r.font) ts.fontFamily = r.font
    if (r.size) ts.fontSize = Math.round((r.size / PX_PER_PT) * 2) / 2 + 'pt'
    if (Object.keys(ts).length) marks.push({ type: 'textStyle', attrs: ts })
    const parts = r.text.split('\n')
    parts.forEach((p, i) => {
      if (i) out.push({ type: 'hardBreak' })
      if (p) out.push({ type: 'text', text: p, ...(marks.length ? { marks } : {}) })
    })
  }
  return out
}

function paragraphsToDoc(paragraphs: Paragraph[]): RichNode[] {
  const out: RichNode[] = []
  let list: { type: string; node: RichNode } | null = null
  for (const p of paragraphs) {
    const content = runsToInline(p.runs)
    const attrs: Record<string, unknown> = { id: newId('b') }
    if (p.align && p.align !== 'left') attrs.textAlign = p.align
    const para: RichNode = { type: 'paragraph', attrs, ...(content.length ? { content } : {}) }
    const bullet =
      p.bullet && p.bullet !== 'none' ? (p.bullet === 'number' ? 'orderedList' : 'bulletList') : null
    if (!bullet) {
      list = null
      out.push(para)
      continue
    }
    if (!list || list.type !== bullet) {
      list = { type: bullet, node: { type: bullet, attrs: { id: newId('b') }, content: [] } }
      out.push(list.node)
    }
    list.node.content!.push({ type: 'listItem', attrs: { id: newId('b') }, content: [para] })
  }
  return out
}

function objectToDoc(o: SlideObject): RichNode[] {
  if (o.type === 'table' && o.table)
    return [
      tableNode(
        o.table.rows.map((r) => r.map((text) => ({ text }))),
        o.table.header,
      ),
    ]
  if (o.type === 'chart' && o.chart) return chartToDoc(o.chart.title, o.chart.type, o.chart)
  if (o.type === 'image' && o.image)
    return [
      {
        type: 'image',
        attrs: { id: newId('b'), item: o.image.item, alt: o.alt ?? '' },
      },
    ]
  if (o.text) return paragraphsToDoc(o.text.paragraphs)
  return []
}

/* ───────────────────────── Fragment → Docs ───────────────────────── */

/** Convert a fragment to Docs content (tables for cells, a data table plus caption for charts). */
export function fragmentToDoc(fragment: Fragment): RichNode[] {
  let out: RichNode[] = []
  if (fragment.doc?.length) out = withFreshIds(fragment.doc)
  else if (fragment.cells?.rows.length) {
    const rows = fragment.cells.rows
    out = [
      tableNode(
        rows.map((r) => r.map((c) => ({ text: c.display, style: c.style }))),
        looksLikeHeader(rows),
      ),
    ]
  } else if (fragment.chart)
    out = chartToDoc(
      fragment.chart.spec.title,
      fragment.chart.spec.type,
      fragment.chart.data,
      fragment.source?.name,
    )
  else if (fragment.objects?.length) out = fragment.objects.flatMap(objectToDoc)
  // Never hand the editor something the server would reject.
  return richTextIssues({ type: 'doc', content: out }).length ? [] : out
}

/* ───────────────────────── Fragment → Sheets ───────────────────────── */

/** Literal text that would otherwise be read as a formula is kept as text with a leading apostrophe. */
export const literalInput = (text: string) =>
  /^[=+@]/.test(text) && text.length > 1 ? "'" + text : text

function tableToCells(table: RichNode): CellBlock {
  const rows: CellBlock['rows'] = []
  for (const row of table.content ?? []) {
    if (row.type !== 'tableRow') continue
    const out: CellBlock['rows'][number] = []
    for (const cell of row.content ?? []) {
      const text = richToPlain(cell.content).replace(/\n+/g, ' ').trim()
      const style = cell.type === 'tableHeader' ? { bold: true } : undefined
      out.push({ v: literalInput(text), display: text, ...(style ? { style } : {}) })
      const span = Math.min(50, Math.max(1, Number(cell.attrs?.colspan) || 1))
      for (let i = 1; i < span; i++) out.push({ display: '' })
    }
    rows.push(out)
  }
  return { rows }
}

function chartToCells(data: ChartData): CellBlock {
  const { rows } = chartRows('', data)
  return {
    rows: rows.map((r, i) =>
      r.map((display) => ({ v: display, display, ...(i === 0 ? { style: { bold: true } } : {}) })),
    ),
  }
}

/** Convert a fragment to a block of cells. */
export function fragmentToCells(fragment: Fragment): CellBlock | null {
  if (fragment.cells?.rows.length) return structuredClone(fragment.cells)
  if (fragment.chart) return chartToCells(fragment.chart.data)
  if (fragment.doc?.length) {
    const table = findFirst(fragment.doc, 'table')
    if (table) return tableToCells(table)
    const lines = richToPlain(fragment.doc).split('\n')
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
    if (!lines.length) return null
    return { rows: lines.map((l) => [{ v: literalInput(l), display: l }]) }
  }
  if (fragment.objects?.length) {
    const table = fragment.objects.find((o) => o.type === 'table' && o.table)
    if (table?.table)
      return {
        rows: table.table.rows.map((r, i) =>
          r.map((display) => ({
            v: literalInput(display),
            display,
            ...(i === 0 && table.table!.header ? { style: { bold: true } } : {}),
          })),
        ),
      }
    const chart = fragment.objects.find((o) => o.type === 'chart' && o.chart)
    if (chart?.chart) return chartToCells(chart.chart)
    const lines = fragment.objects.flatMap((o) =>
      (o.text?.paragraphs ?? []).map((p) => p.runs.map((r) => r.text).join('')),
    )
    if (lines.length) return { rows: lines.map((l) => [{ v: literalInput(l), display: l }]) }
  }
  return null
}

function findFirst(nodes: RichNode[], type: string): RichNode | undefined {
  for (const n of nodes) {
    if (n.type === type) return n
    const f = n.content && findFirst(n.content, type)
    if (f) return f
  }
}

/* ───────────────────────── Fragment → Slides ───────────────────────── */

/** Copy slide objects with fresh IDs, remapping group and connector references. */
export function objectsWithFreshIds(objects: SlideObject[]): SlideObject[] {
  const ids = new Map<string, string>()
  const groups = new Map<string, string>()
  for (const o of objects) ids.set(o.id, newId('o'))
  return objects.map((o) => {
    const copy = structuredClone(o)
    copy.id = ids.get(o.id)!
    if (o.group) {
      if (!groups.has(o.group)) groups.set(o.group, newId('g'))
      copy.group = groups.get(o.group)
    }
    if (copy.line) {
      if (copy.line.from) copy.line.from = ids.get(copy.line.from)
      if (copy.line.to) copy.line.to = ids.get(copy.line.to)
      if (!copy.line.from) delete copy.line.from
      if (!copy.line.to) delete copy.line.to
    }
    // A pasted chart is a snapshot unless it was explicitly linked; links are kept only on objects.
    return copy
  })
}

const centered = (w: number, h: number) => ({
  x: Math.round((SLIDE_SIZE.width - w) / 2),
  y: Math.round((SLIDE_SIZE.height - h) / 2),
  w,
  h,
  rotation: 0,
})

function inlineToRuns(nodes: RichNode[] | undefined, base: Partial<TextRun> = {}): TextRun[] {
  const runs: TextRun[] = []
  const walk = (n: RichNode) => {
    if (n.type === 'hardBreak') return void runs.push({ ...base, text: '\n' })
    if (n.type !== 'text') return n.content?.forEach(walk)
    const r: TextRun = { ...base, text: n.text ?? '' }
    for (const m of n.marks ?? []) {
      if (m.type === 'bold') r.bold = true
      else if (m.type === 'italic') r.italic = true
      else if (m.type === 'underline') r.underline = true
      else if (m.type === 'strike') r.strike = true
      else if (m.type === 'subscript') r.baseline = 'sub'
      else if (m.type === 'superscript') r.baseline = 'super'
      else if (m.type === 'link' && isSafeLink(m.attrs?.href)) r.link = String(m.attrs!.href)
      else if (m.type === 'highlight' && /^#[0-9a-f]{6}$/i.test(String(m.attrs?.color)))
        r.highlight = String(m.attrs!.color)
      else if (m.type === 'textStyle') {
        const a = m.attrs ?? {}
        if (/^#[0-9a-f]{6}$/i.test(String(a.color))) r.color = String(a.color)
        if (typeof a.fontFamily === 'string' && a.fontFamily) r.font = a.fontFamily.slice(0, 200)
        const pt = parseFloat(String(a.fontSize ?? ''))
        if (pt > 0 && pt < 400) r.size = Math.round(pt * PX_PER_PT)
      }
    }
    runs.push(r)
  }
  nodes?.forEach(walk)
  return runs
}

const HEADING_PX: Record<number, number> = { 1: 56, 2: 48, 3: 40, 4: 36, 5: 32, 6: 32 }

/** Rich block nodes → slide paragraphs (headings bold and larger, lists as bullets). */
export function docToParagraphs(nodes: RichNode[]): Paragraph[] {
  const out: Paragraph[] = []
  const align = (n: RichNode) => {
    const a = n.attrs?.textAlign
    return a === 'center' || a === 'right' || a === 'justify' ? { align: a as Paragraph['align'] } : {}
  }
  const walk = (n: RichNode, list?: { bullet: Paragraph['bullet']; level: number }) => {
    switch (n.type) {
      case 'text':
      case 'hardBreak':
        out.push({ runs: inlineToRuns([n]) })
        return
      case 'paragraph':
      case 'codeBlock':
      case 'figcaption':
        out.push({
          runs: inlineToRuns(n.content),
          ...align(n),
          ...(list ? { bullet: list.bullet, level: list.level } : {}),
        })
        return
      case 'heading':
      case 'title':
      case 'subtitle': {
        const level = n.type === 'title' ? 0 : n.type === 'subtitle' ? 3 : Number(n.attrs?.level) || 1
        const size = level === 0 ? 72 : (HEADING_PX[level] ?? 40)
        out.push({ runs: inlineToRuns(n.content, { bold: n.type !== 'subtitle', size }), ...align(n) })
        return
      }
      case 'bulletList':
      case 'orderedList':
      case 'taskList': {
        const bullet: Paragraph['bullet'] = n.type === 'orderedList' ? 'number' : 'disc'
        const level = list ? Math.min(8, list.level + 1) : 0
        for (const item of n.content ?? [])
          for (const c of item.content ?? [])
            walk(c, { bullet, level: c.type.endsWith('List') ? level : level })
        return
      }
      case 'table':
      case 'image':
      case 'horizontalRule':
      case 'pageBreak':
      case 'sectionBreak':
        return
      default:
        n.content?.forEach((c) => walk(c, list))
    }
  }
  nodes.forEach((n) => walk(n))
  // Merge runs split by hard breaks into new paragraphs (slides separate lines as paragraphs).
  const split: Paragraph[] = []
  for (const p of out) {
    let cur: Paragraph = { ...p, runs: [] }
    for (const r of p.runs) {
      if (r.text === '\n') {
        split.push(cur)
        cur = { ...p, runs: [] }
      } else cur.runs.push(r)
    }
    split.push(cur)
  }
  return split
}

export type ObjectOptions = {
  /**
   * Keep an explicit live link to the source chart (requires `fragment.chart.source`). The default is
   * a snapshot without `source`.
   */
  live?: boolean
  /** Time recorded as the last refresh of a live link. */
  now?: Date
}

/** Convert a fragment to slide objects (editable table for cells, chart snapshot for charts). */
export function fragmentToObjects(fragment: Fragment, options: ObjectOptions = {}): SlideObject[] {
  if (fragment.objects?.length) return objectsWithFreshIds(fragment.objects)
  if (fragment.chart) {
    const { spec, data, source } = fragment.chart
    const chart: NonNullable<SlideObject['chart']> = {
      type: spec.type,
      title: spec.title,
      labels: data.labels.slice(0, 10_000).map((l) => String(l).slice(0, 500)),
      series: data.series.slice(0, 50).map((s, i) => ({
        name: s.name.slice(0, 500),
        values: s.values
          .slice(0, 10_000)
          .map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)),
        ...(spec.colors[i] ? { color: spec.colors[i] } : {}),
      })),
    }
    if (options.live && source && /^[0-9a-f-]{36}$/i.test(source.item))
      chart.source = {
        item: source.item,
        tab: source.tab,
        range: spec.source.range,
        chart: spec.id,
        refreshed: (options.now ?? new Date()).toISOString(),
      }
    return [
      { id: newId('o'), type: 'chart', ...centered(1200, 720), chart, name: spec.title || 'Chart' },
    ]
  }
  if (fragment.cells?.rows.length) {
    const rows = fragment.cells.rows
      .slice(0, 200)
      .map((r) => r.slice(0, 50).map((c) => c.display.slice(0, 10_000)))
    const cols = Math.max(1, ...rows.map((r) => r.length))
    const padded = rows.map((r) => [...r, ...Array<string>(cols - r.length).fill('')])
    const w = Math.min(1680, cols * 240),
      h = Math.min(960, padded.length * 64)
    return [
      {
        id: newId('o'),
        type: 'table',
        ...centered(w, h),
        table: {
          rows: padded,
          header: looksLikeHeader(fragment.cells.rows),
          colWidths: Array(cols).fill(w / cols),
        },
      },
    ]
  }
  if (fragment.doc?.length) {
    const out: SlideObject[] = []
    const tables: RichNode[] = []
    const rest = fragment.doc.filter((n) => (n.type === 'table' ? (tables.push(n), false) : true))
    const paragraphs = docToParagraphs(rest)
    if (paragraphs.some((p) => p.runs.some((r) => r.text)))
      out.push({
        id: newId('o'),
        type: 'text',
        ...centered(1440, Math.min(900, Math.max(80, paragraphs.length * 60))),
        text: { paragraphs: paragraphs.slice(0, 5000), autoHeight: true, valign: 'top' },
      })
    for (const t of tables) {
      const cells = tableToCells(t)
      const objs = fragmentToObjects({ v: 1, cells })
      const header = (t.content?.[0]?.content ?? []).some((c) => c.type === 'tableHeader')
      for (const o of objs) if (o.table) o.table.header = header
      out.push(...objs)
    }
    return out
  }
  return []
}

/* ───────────────────────── Text, parsing and serialization ───────────────────────── */

/**
 * A fragment from plain text: paragraphs for Docs and Slides, and cells for Sheets (tab-separated
 * text becomes columns, other text one column).
 */
export function fragmentFromText(text: string): Fragment {
  const normalized = text.replace(/\r\n?/g, '\n').slice(0, 1_000_000)
  const lines = normalized.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  const tsv = lines.some((l) => l.includes('\t'))
  return {
    v: 1,
    doc: lines.map((l) => paragraph(l.replace(/\t/g, ' '))),
    cells: {
      rows: lines
        .slice(0, 100_000)
        .map((l) =>
          (tsv ? l.split('\t') : [l]).slice(0, 18_278).map((c) => ({ v: literalInput(c), display: c })),
        ),
    },
  }
}

const FRAGMENT_LIMIT = 5_000_000
const richList = z
  .array(z.custom<RichNode>((v) => !!v && typeof v === 'object'))
  .max(100_000)
  .refine((nodes) => richTextIssues({ type: 'doc', content: nodes }).length === 0, {
    message: 'Invalid rich text',
  })
const cellEntry = z.object({
  v: z.string().max(1_000_000).optional(),
  display: z.string().max(1_000_000),
  style: cellStyle.omit({ id: true }).optional(),
})
const fragmentSchema = z.object({
  v: z.literal(1),
  source: z
    .object({
      item: z.string().max(100),
      kind: z.enum(['doc', 'sheet', 'slides']),
      name: z.string().max(500).optional(),
      head: z.number().int().min(0).optional(),
    })
    .optional(),
  doc: richList.optional(),
  cells: z
    .object({
      rows: z
        .array(z.array(cellEntry).max(18_278))
        .max(200_000)
        .refine((rows) => rows.reduce((n, r) => n + r.length, 0) <= 1_000_000, {
          message: 'Too many cells',
        }),
      origin: z
        .object({ tab: z.string().max(100), row: z.number().int().min(0), col: z.number().int().min(0) })
        .optional(),
    })
    .optional(),
  objects: z.array(slideObject).max(1000).optional(),
  chart: z
    .object({
      spec: chartSpec,
      data: z.object({
        labels: z.array(z.string().max(500)).max(10_000),
        series: z
          .array(
            z.object({ name: z.string().max(500), values: z.array(z.number().nullable()).max(10_000) }),
          )
          .max(50),
      }),
      source: z.object({ item: z.string().max(100), tab: z.string().max(100) }).optional(),
    })
    .optional(),
})

/** Parse clipboard JSON into a validated fragment, or null when it is malformed or too large. */
export function parseFragment(json: string): Fragment | null {
  if (typeof json !== 'string' || json.length > FRAGMENT_LIMIT) return null
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const r = fragmentSchema.safeParse(value)
  return r.success ? (r.data as Fragment) : null
}

export function serializeFragment(fragment: Fragment): string {
  return JSON.stringify(fragment)
}
