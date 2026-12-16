// DOCX ⇄ DocFile.
//
// Import maps WordprocessingML onto the Docs model: paragraphs and headings (Title, Subtitle,
// Heading 1–6 styles or outline levels), runs (bold, italic, underline, strike, sub/superscript,
// color, highlight, font family and size), alignment, spacing, indents, lists from numbering.xml,
// tables (merged cells as colspan/rowspan), hyperlinks with safe schemes, page size, margins,
// orientation, columns, page breaks, section breaks and header/footer text. Footnotes and endnotes
// become numbered markers plus a Notes section. Images, charts, shapes, comments, equations and other
// features without a native equivalent are reported. Nothing is fetched and nothing is executed.
//
// Export writes the same subset back, using built-in Word style names so a round trip keeps
// structure. Paragraph attributes used by the Docs editor: textAlign, lineHeight (multiple),
// spaceBefore/spaceAfter (pt), indent (left, pt) and firstLineIndent (pt, negative = hanging).
// Marks: textStyle { color, fontFamily, fontSize: '11pt' }, highlight { color }, link { href }.
import { newId } from '../model/ids'
import { isSafeLink, type RichMark, type RichNode } from '../model/richtext'
import { defaultPage, defaultStyles } from '../model/defaults'
import { pageSizes, styleKeys } from '../model/v2'
import type { DocFile, PageSetup, ParagraphStyle } from '../model/v2'
import { ReportBuilder, type ConversionReport } from './report'
import {
  attr,
  child,
  contentTypesXml,
  CORE_TYPE,
  corePropsXml,
  descendants,
  el,
  esc,
  firstFont,
  hexColor,
  kids,
  NS_URI,
  numAttr,
  onOff,
  ooxmlColor,
  OpcPackage,
  path,
  REL_TYPE,
  relKind,
  relsXml,
  textEl,
  textOf,
  xmlDoc,
  type Rel,
  type XmlElement,
} from './xml'
import type { ZipInput } from './zip'

type StyleKey = (typeof styleKeys)[number]

/* ───────────────────────── Shared tables ───────────────────────── */

export const HIGHLIGHTS: Record<string, string> = {
  yellow: '#ffff00',
  green: '#00ff00',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  blue: '#0000ff',
  red: '#ff0000',
  darkBlue: '#000080',
  darkCyan: '#008080',
  darkGreen: '#008000',
  darkMagenta: '#800080',
  darkRed: '#800000',
  darkYellow: '#808000',
  darkGray: '#808080',
  lightGray: '#c0c0c0',
  black: '#000000',
  white: '#ffffff',
}
const HIGHLIGHT_NAMES = new Map(Object.entries(HIGHLIGHTS).map(([k, v]) => [v, k]))

const twipToPt = (t: number) => Math.round((t / 20) * 100) / 100
const ptToTwip = (p: number) => Math.round(p * 20)
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const blk = (type: string, attrs: Record<string, unknown> = {}, content?: RichNode[]): RichNode => ({
  type,
  attrs: { id: newId('b'), ...attrs },
  ...(content && content.length ? { content } : {}),
})

/* ───────────────────────── Import ───────────────────────── */

type RunProps = {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  vert?: 'sub' | 'super'
  color?: string
  highlight?: string
  font?: string
  size?: number
  code?: boolean
}
type StyleDef = {
  id: string
  name: string
  type: string
  basedOn?: string
  rPr?: XmlElement
  pPr?: XmlElement
}
type Role =
  | { kind: 'paragraph' }
  | { kind: 'heading'; level: number }
  | { kind: 'title' }
  | { kind: 'subtitle' }
  | { kind: 'quote' }
  | { kind: 'code' }
type ListLevel = { fmt: string; start: number; text: string }
type ListInfo = { key: string; level: number; kind: 'bulletList' | 'orderedList'; start: number }
type Item = { node: RichNode; list?: ListInfo; task?: boolean; checked?: boolean }

function parseRPr(rPr: XmlElement | undefined, into: RunProps = {}): RunProps {
  if (!rPr) return into
  const b = onOff(child(rPr, 'w:b'))
  if (b !== undefined) into.bold = b
  const i = onOff(child(rPr, 'w:i'))
  if (i !== undefined) into.italic = i
  const u = child(rPr, 'w:u')
  if (u) into.underline = (u.attrs['w:val'] ?? 'single') !== 'none'
  const s = onOff(child(rPr, 'w:strike')) ?? onOff(child(rPr, 'w:dstrike'))
  if (s !== undefined) into.strike = s
  const va = child(rPr, 'w:vertAlign')?.attrs['w:val']
  if (va) into.vert = va === 'superscript' ? 'super' : va === 'subscript' ? 'sub' : undefined
  const color = child(rPr, 'w:color')?.attrs['w:val']
  if (color) into.color = color === 'auto' ? undefined : hexColor(color)
  const hl = child(rPr, 'w:highlight')?.attrs['w:val']
  if (hl) into.highlight = hl === 'none' ? undefined : HIGHLIGHTS[hl]
  const shd = child(rPr, 'w:shd')?.attrs['w:fill']
  if (shd && shd !== 'auto' && !into.highlight) into.highlight = hexColor(shd)
  const fonts = child(rPr, 'w:rFonts')
  const font =
    fonts?.attrs['w:ascii'] ??
    fonts?.attrs['w:hAnsi'] ??
    fonts?.attrs['w:cs'] ??
    fonts?.attrs['w:eastAsia']
  if (font) into.font = font.slice(0, 200)
  const sz = numAttr(child(rPr, 'w:sz'), 'w:val')
  if (sz) into.size = sz / 2
  return into
}

const SAME_FONT = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase()

function marksOf(p: RunProps, base: RunProps, link?: string): RichMark[] {
  const m: RichMark[] = []
  if (p.bold) m.push({ type: 'bold' })
  if (p.italic) m.push({ type: 'italic' })
  if (p.underline && !link) m.push({ type: 'underline' })
  if (p.strike) m.push({ type: 'strike' })
  if (p.vert === 'sub') m.push({ type: 'subscript' })
  if (p.vert === 'super') m.push({ type: 'superscript' })
  if (p.highlight) m.push({ type: 'highlight', attrs: { color: p.highlight } })
  if (link) m.push({ type: 'link', attrs: { href: link } })
  const ts: Record<string, string> = {}
  if (p.color && p.color !== base.color && !(link && p.color === '#0563c1')) ts.color = p.color
  if (p.font && !SAME_FONT(p.font, base.font)) ts.fontFamily = p.font
  if (p.size && p.size !== base.size) ts.fontSize = p.size + 'pt'
  if (Object.keys(ts).length) m.push({ type: 'textStyle', attrs: ts })
  return m
}

/** Paragraph attributes from pPr (direct formatting only). */
function paraAttrs(pPr: XmlElement | undefined): Record<string, unknown> {
  const a: Record<string, unknown> = {}
  if (!pPr) return a
  const jc = child(pPr, 'w:jc')?.attrs['w:val']
  if (jc) {
    const align =
      jc === 'center'
        ? 'center'
        : jc === 'right' || jc === 'end'
          ? 'right'
          : jc === 'both' || jc === 'distribute'
            ? 'justify'
            : undefined
    if (align) a.textAlign = align
  }
  const sp = child(pPr, 'w:spacing')
  if (sp) {
    const before = numAttr(sp, 'w:before'),
      after = numAttr(sp, 'w:after'),
      line = numAttr(sp, 'w:line')
    if (before !== undefined) a.spaceBefore = clamp(twipToPt(before), 0, 500)
    if (after !== undefined) a.spaceAfter = clamp(twipToPt(after), 0, 500)
    if (line !== undefined && line > 0) {
      const rule = sp.attrs['w:lineRule'] ?? 'auto'
      // Exact and at-least spacing are approximated as a multiple of a 12pt line.
      a.lineHeight = clamp(
        Math.round((rule === 'auto' ? line / 240 : line / 20 / 13.8) * 100) / 100,
        0.5,
        5,
      )
    }
  }
  const ind = child(pPr, 'w:ind')
  if (ind) {
    const left = numAttr(ind, 'w:left') ?? numAttr(ind, 'w:start')
    const first = numAttr(ind, 'w:firstLine'),
      hanging = numAttr(ind, 'w:hanging')
    if (left) a.indent = clamp(twipToPt(left), -500, 1000)
    if (first) a.firstLineIndent = clamp(twipToPt(first), -500, 500)
    else if (hanging) a.firstLineIndent = clamp(-twipToPt(hanging), -500, 500)
  }
  return a
}

class DocxReader {
  report = new ReportBuilder()
  styles = new Map<string, StyleDef>()
  defaultParaStyle = 'Normal'
  defaultsRPr?: XmlElement
  defaultsPPr?: XmlElement
  abstracts = new Map<string, Map<number, ListLevel>>()
  nums = new Map<string, { abstract: string; starts: Map<number, number> }>()
  rels = new Map<string, Rel>()
  base: RunProps = {}
  fonts = new Set<string>()
  footnotes = new Map<string, string>()
  endnotes = new Map<string, string>()
  notes: { n: number; text: string }[] = []
  /** Open fields: instruction collected so far and whether the result is being shown. */
  fields: { instr: string; result: boolean; link?: string; toc: boolean }[] = []
  tocEmitted = false
  counts: Record<string, number> = {}

  constructor(private pkg: OpcPackage) {}

  count(key: string, n = 1) {
    this.counts[key] = (this.counts[key] ?? 0) + n
  }

  async read(): Promise<{ file: DocFile; report: ConversionReport }> {
    const pkg = this.pkg
    const main = (await pkg.main()) ?? 'word/document.xml'
    const doc = await pkg.xml(main)
    if (!doc || doc.name !== 'w:document') throw new Error('This file does not contain a Word document.')
    this.rels = await pkg.rels(main)
    const relOf = (kind: string) =>
      [...this.rels.values()].find((r) => !r.external && relKind(r.type) === kind)?.target
    await this.readStyles(await pkg.xml(relOf('styles')))
    await this.readNumbering(await pkg.xml(relOf('numbering')))
    this.footnotes = await this.readNotes(await pkg.xml(relOf('footnotes')), 'w:footnote')
    this.endnotes = await this.readNotes(await pkg.xml(relOf('endnotes')), 'w:endnote')
    const comments = await pkg.xml(relOf('comments'))
    if (comments)
      this.report.unsupported(
        'Comments',
        kids(comments, 'w:comment').length || 1,
        'Not imported. The original upload keeps them.',
      )
    if (relOf('glossaryDocument'))
      this.report.unsupported('Building blocks (glossary)', 1, 'Not imported.')

    const body = child(doc, 'w:body')
    const content = this.assemble(this.blocks(body))
    if (this.notes.length) {
      content.push(blk('paragraph', {}, [{ type: 'text', text: 'Notes', marks: [{ type: 'bold' }] }]))
      for (const n of this.notes)
        content.push(blk('paragraph', {}, n.text ? [{ type: 'text', text: n.n + '. ' + n.text }] : []))
    }
    if (!content.length) content.push(blk('paragraph'))
    const page = await this.readPage(kids(body, 'w:sectPr').pop())
    const background = hexColor(child(doc, 'w:background')?.attrs['w:color'])
    if (background) page.background = background
    this.inventory()
    const file: DocFile = {
      version: 2,
      kind: 'doc',
      tabs: [{ id: newId('t'), title: 'Tab 1', doc: { type: 'doc', content } }],
      page,
      styles: this.nativeStyles(),
    }
    return { file, report: this.report.build() }
  }

  inventory() {
    const c = this.counts,
      r = this.report
    r.editable('Paragraphs', c.paragraphs ?? 0)
    r.editable('Headings', c.headings ?? 0)
    r.editable('Text formatting', c.formatted ?? 0)
    r.editable('Lists', c.lists ?? 0)
    r.editable('Tables', c.tables ?? 0)
    r.editable('Hyperlinks', c.links ?? 0)
    r.editable('Page breaks', c.pageBreaks ?? 0)
    r.approximated(
      'Merged table cells',
      c.merged ?? 0,
      'Kept as merged cells; borders and shading are not imported.',
    )
    r.approximated(
      'Table formatting',
      c.tableStyle ?? 0,
      'Borders, shading and table styles use DevDrive defaults.',
    )
    r.approximated(
      'Footnotes and endnotes',
      this.notes.length,
      'Shown as numbered markers with a Notes section at the end.',
    )
    r.approximated(
      'Section breaks',
      c.sections ?? 0,
      'The last section’s page setup applies to the whole document.',
    )
    r.approximated('Fields', c.fields ?? 0, 'Shown as their last calculated result.')
    r.approximated('Table of contents', c.toc ?? 0, 'Rebuilt from DevDrive headings.')
    r.approximated(
      'Tracked changes',
      c.revisions ?? 0,
      'Insertions accepted and deletions removed, as last shown.',
    )
    r.approximated('Column breaks', c.columnBreaks ?? 0, 'Converted to line breaks.')
    r.approximated('Text boxes', c.textBoxes ?? 0, 'Their text is placed inline.')
    r.approximated('Custom paragraph styles', c.customStyles ?? 0, 'Applied as direct formatting.')
    r.approximated('Equations', c.math ?? 0, 'Converted to plain text.')
    r.approximated('Task list checkboxes', c.tasks ?? 0)
    r.approximated('Symbols', c.symbols ?? 0, 'Symbol-font characters may display differently.')
    r.unsupported(
      'Images',
      c.images ?? 0,
      'Replaced by “[Image]” placeholders. Upload the images to Drive and insert them.',
    )
    r.unsupported('Charts', c.charts ?? 0, 'Replaced by placeholders.')
    r.unsupported('Shapes and drawings', c.shapes ?? 0, 'Not imported.')
    r.unsupported('SmartArt', c.smartArt ?? 0, 'Not imported.')
    r.unsupported('Embedded documents', c.altChunks ?? 0, 'Not imported.')
    r.unsupported('Bookmarks', c.bookmarks ?? 0, 'Links to them may not work.')
    r.unsupported('Unsafe links', c.unsafeLinks ?? 0, 'Removed; the text is kept.')
    r.unsupported(
      'Form fields and content controls',
      c.controls ?? 0,
      'Their current text is kept as plain text.',
    )
    if (this.fonts.size)
      r.approximated(
        'Fonts',
        this.fonts.size,
        'Kept by name (' +
          [...this.fonts].slice(0, 8).join(', ') +
          '). A fallback font is used where a font is unavailable.',
      )
  }

  /* Styles */

  async readStyles(root: XmlElement | null) {
    if (!root) return
    const defaults = child(root, 'w:docDefaults')
    this.defaultsRPr = path(defaults, 'w:rPrDefault', 'w:rPr')
    this.defaultsPPr = path(defaults, 'w:pPrDefault', 'w:pPr')
    for (const s of kids(root, 'w:style')) {
      const id = s.attrs['w:styleId']
      if (!id) continue
      const def: StyleDef = {
        id,
        name: child(s, 'w:name')?.attrs['w:val'] ?? id,
        type: s.attrs['w:type'] ?? 'paragraph',
        basedOn: child(s, 'w:basedOn')?.attrs['w:val'],
        rPr: child(s, 'w:rPr'),
        pPr: child(s, 'w:pPr'),
      }
      this.styles.set(id, def)
      if (def.type === 'paragraph' && /^(1|true|on)$/i.test(s.attrs['w:default'] ?? ''))
        this.defaultParaStyle = id
    }
    this.base = this.styleRun(this.defaultParaStyle, parseRPr(this.defaultsRPr))
  }

  chain(id: string | undefined): StyleDef[] {
    const out: StyleDef[] = []
    const seen = new Set<string>()
    let cur = id ? this.styles.get(id) : undefined
    while (cur && !seen.has(cur.id) && out.length < 20) {
      seen.add(cur.id)
      out.unshift(cur)
      cur = cur.basedOn ? this.styles.get(cur.basedOn) : undefined
    }
    return out
  }
  styleRun(id: string | undefined, into: RunProps = {}): RunProps {
    for (const s of this.chain(id)) parseRPr(s.rPr, into)
    return into
  }
  role(id: string | undefined, pPr: XmlElement | undefined): Role {
    const outline = numAttr(child(pPr, 'w:outlineLvl'), 'w:val')
    for (const s of this.chain(id).reverse()) {
      const n = s.name.toLowerCase().trim(),
        sid = s.id.toLowerCase()
      if (n === 'title' || sid === 'title') return { kind: 'title' }
      if (n === 'subtitle' || sid === 'subtitle') return { kind: 'subtitle' }
      const h = /^heading ?([1-9])$/.exec(n) ?? /^heading([1-9])$/.exec(sid)
      if (h) return { kind: 'heading', level: Math.min(6, Number(h[1])) }
      if (n === 'quote' || n === 'intense quote' || n === 'block text') return { kind: 'quote' }
      if (/^(code|html preformatted|source code|plain text)$/.test(n)) return { kind: 'code' }
      const lvl = numAttr(child(s.pPr, 'w:outlineLvl'), 'w:val')
      if (lvl !== undefined && lvl < 9) return { kind: 'heading', level: Math.min(6, lvl + 1) }
    }
    if (outline !== undefined && outline < 9) return { kind: 'heading', level: Math.min(6, outline + 1) }
    return { kind: 'paragraph' }
  }
  /** Numbering from direct properties or the style chain. */
  numbering(
    styleId: string | undefined,
    pPr: XmlElement | undefined,
  ): { numId: string; ilvl: number } | null {
    let numPr = child(pPr, 'w:numPr')
    let fromStyle = false
    if (!numPr)
      for (const s of this.chain(styleId).reverse()) {
        numPr = child(s.pPr, 'w:numPr')
        if (numPr) {
          fromStyle = true
          break
        }
      }
    if (!numPr) return null
    const numId = child(numPr, 'w:numId')?.attrs['w:val']
    if (!numId || numId === '0') return null
    const ilvl = numAttr(child(numPr, 'w:ilvl'), 'w:val') ?? (fromStyle ? 0 : 0)
    return { numId, ilvl: clamp(ilvl, 0, 8) }
  }

  nativeStyles(): Partial<Record<StyleKey, ParagraphStyle>> {
    const out = defaultStyles()
    const names: Record<StyleKey, string[]> = {
      normal: [this.defaultParaStyle],
      title: ['Title'],
      subtitle: ['Subtitle'],
      h1: ['Heading1', 'heading 1'],
      h2: ['Heading2', 'heading 2'],
      h3: ['Heading3', 'heading 3'],
      h4: ['Heading4', 'heading 4'],
      h5: ['Heading5', 'heading 5'],
      h6: ['Heading6', 'heading 6'],
    }
    let mapped = 0
    for (const key of styleKeys) {
      const def =
        this.styles.get(names[key][0]) ??
        [...this.styles.values()].find(
          (s) => s.type === 'paragraph' && names[key].includes(s.name.toLowerCase()),
        )
      if (!def && !(key === 'normal' && this.defaultsRPr)) continue
      const run = parseRPr(this.defaultsRPr)
      const para: Record<string, unknown> = paraAttrs(this.defaultsPPr)
      for (const s of this.chain(def?.id)) {
        parseRPr(s.rPr, run)
        Object.assign(para, paraAttrs(s.pPr))
      }
      const style: ParagraphStyle = {}
      if (run.font) style.font = run.font
      if (run.size) style.size = clamp(run.size, 1, 400)
      if (run.bold) style.bold = true
      if (run.italic) style.italic = true
      if (run.underline) style.underline = true
      if (run.color) style.color = run.color
      if (typeof para.lineHeight === 'number') style.lineHeight = para.lineHeight
      if (typeof para.spaceBefore === 'number') style.spaceBefore = para.spaceBefore
      if (typeof para.spaceAfter === 'number') style.spaceAfter = para.spaceAfter
      if (para.textAlign) style.align = para.textAlign as ParagraphStyle['align']
      out[key] = style
      if (run.font) this.fonts.add(run.font)
      mapped++
    }
    this.report.editable('Paragraph styles', mapped)
    return out
  }

  /* Numbering */

  async readNumbering(root: XmlElement | null) {
    if (!root) return
    for (const a of kids(root, 'w:abstractNum')) {
      const levels = new Map<number, ListLevel>()
      for (const l of kids(a, 'w:lvl'))
        levels.set(numAttr(l, 'w:ilvl') ?? 0, {
          fmt: child(l, 'w:numFmt')?.attrs['w:val'] ?? 'decimal',
          start: numAttr(child(l, 'w:start'), 'w:val') ?? 1,
          text: child(l, 'w:lvlText')?.attrs['w:val'] ?? '',
        })
      this.abstracts.set(a.attrs['w:abstractNumId'] ?? '', levels)
    }
    for (const n of kids(root, 'w:num')) {
      const starts = new Map<number, number>()
      for (const o of kids(n, 'w:lvlOverride')) {
        const s = numAttr(child(o, 'w:startOverride'), 'w:val')
        if (s !== undefined) starts.set(numAttr(o, 'w:ilvl') ?? 0, s)
      }
      this.nums.set(n.attrs['w:numId'] ?? '', {
        abstract: child(n, 'w:abstractNumId')?.attrs['w:val'] ?? '',
        starts,
      })
    }
  }
  listInfo(numId: string, ilvl: number): ListInfo | null {
    const num = this.nums.get(numId)
    if (!num) return null
    const level = this.abstracts.get(num.abstract)?.get(ilvl)
    const fmt = level?.fmt ?? 'bullet'
    if (fmt === 'none') return null
    return {
      key: numId,
      level: ilvl,
      kind: fmt === 'bullet' ? 'bulletList' : 'orderedList',
      start: num.starts.get(ilvl) ?? level?.start ?? 1,
    }
  }

  async readNotes(root: XmlElement | null, tag: string) {
    const out = new Map<string, string>()
    for (const n of kids(root, tag)) {
      const type = n.attrs['w:type']
      if (type === 'separator' || type === 'continuationSeparator' || type === 'continuationNotice')
        continue
      const text = kids(n, 'w:p')
        .map((p) => this.plain(p))
        .join(' ')
        .trim()
      out.set(n.attrs['w:id'] ?? '', text)
    }
    return out
  }
  /** Visible text of a paragraph-like element (no field instructions, no deleted text). */
  plain(e: XmlElement): string {
    let s = ''
    const walk = (x: XmlElement) => {
      for (const k of kids(x)) {
        if (k.name === 'w:t') s += textOf(k)
        else if (k.name === 'w:tab') s += '\t'
        else if (k.name === 'w:br' || k.name === 'w:cr') s += '\n'
        else if (k.name === 'w:del' || k.name === 'w:instrText' || k.name === 'w:delText') continue
        else walk(k)
      }
    }
    walk(e)
    return s
  }

  /* Page setup */

  async readPage(sect: XmlElement | undefined): Promise<PageSetup> {
    const page = defaultPage('paged')
    if (!sect) return page
    const sz = child(sect, 'w:pgSz')
    if (sz) {
      const w = twipToPt(numAttr(sz, 'w:w') ?? 12240),
        h = twipToPt(numAttr(sz, 'w:h') ?? 15840)
      page.orientation = sz.attrs['w:orient'] === 'landscape' || w > h ? 'landscape' : 'portrait'
      const short = Math.min(w, h),
        long = Math.max(w, h)
      let best: keyof typeof pageSizes = 'letter',
        diff = Infinity
      for (const [name, [pw, ph]] of Object.entries(pageSizes)) {
        const d = Math.abs(pw - short) + Math.abs(ph - long)
        if (d < diff) {
          diff = d
          best = name as keyof typeof pageSizes
        }
      }
      page.size = best
      if (diff > 4)
        this.report.approximated(
          'Custom page size',
          1,
          'Mapped to the nearest standard size (' + best + ').',
        )
    }
    const mar = child(sect, 'w:pgMar')
    if (mar)
      page.margins = {
        top: clamp(Math.abs(twipToPt(numAttr(mar, 'w:top') ?? 1440)), 0, 300),
        right: clamp(twipToPt(numAttr(mar, 'w:right') ?? 1440), 0, 300),
        bottom: clamp(Math.abs(twipToPt(numAttr(mar, 'w:bottom') ?? 1440)), 0, 300),
        left: clamp(twipToPt(numAttr(mar, 'w:left') ?? 1440), 0, 300),
      }
    const cols = numAttr(child(sect, 'w:cols'), 'w:num')
    if (cols && cols > 1) {
      page.columns = clamp(Math.round(cols), 1, 3)
      if (cols > 3)
        this.report.approximated('Page columns', 1, 'More than three columns reduced to three.')
    }
    page.differentFirst = !!onOff(child(sect, 'w:titlePg'))
    const pick = async (tag: string) => {
      const refs = kids(sect, tag)
      const ref = refs.find((r) => r.attrs['w:type'] === 'default') ?? refs[0]
      const rel = ref && this.rels.get(ref.attrs['r:id'] ?? '')
      if (!rel || rel.external) return null
      const root = await this.pkg.xml(rel.target)
      if (!root) return null
      const instr =
        descendants(root, 'w:instrText').map(textOf).join(' ') +
        ' ' +
        descendants(root, 'w:fldSimple')
          .map((f) => f.attrs['w:instr'] ?? '')
          .join(' ')
      const text = kids(root, 'w:p')
        .map((p) => this.plain(p).replace(/\t/g, ' ').trim())
        .filter(Boolean)
        .join('\n')
      return { text: text.slice(0, 5000), pageNumber: /\bPAGE\b/.test(instr) }
    }
    const header = await pick('w:headerReference'),
      footer = await pick('w:footerReference')
    if (header || footer) {
      page.header = header?.text ?? ''
      page.footer = footer?.text ?? ''
      page.pageNumbers = footer?.pageNumber ? 'footer' : header?.pageNumber ? 'header' : 'none'
      this.report.approximated(
        'Headers and footers',
        (header ? 1 : 0) + (footer ? 1 : 0),
        'Imported as plain text.',
      )
    }
    return page
  }

  /* Body */

  blocks(container: XmlElement | undefined): Item[] {
    const out: Item[] = []
    for (const k of kids(container)) {
      switch (k.name) {
        case 'w:p':
          out.push(...this.paragraph(k))
          break
        case 'w:tbl':
          out.push({ node: this.table(k) })
          break
        case 'w:sdt':
          out.push(...this.blocks(child(k, 'w:sdtContent')))
          break
        case 'w:customXml':
        case 'w:smartTag':
          out.push(...this.blocks(k))
          break
        case 'w:altChunk':
          this.count('altChunks')
          break
        case 'w:bookmarkStart':
          this.bookmark(k)
          break
      }
    }
    return out
  }

  bookmark(k: XmlElement) {
    const name = k.attrs['w:name'] ?? ''
    if (name && name !== '_GoBack' && !name.startsWith('_Toc') && !name.startsWith('_Ref'))
      this.count('bookmarks')
  }

  paragraph(p: XmlElement): Item[] {
    const pPr = child(p, 'w:pPr')
    const styleId = child(pPr, 'w:pStyle')?.attrs['w:val'] ?? this.defaultParaStyle
    const role = this.role(styleId, pPr)
    const def = this.styles.get(styleId)
    const custom =
      role.kind === 'paragraph' &&
      def &&
      styleId !== this.defaultParaStyle &&
      !/^(list paragraph|normal|caption|body text|no spacing)$/i.test(def.name)
    if (custom) this.count('customStyles')
    // Runs inherit the paragraph style's character formatting unless the role carries it natively.
    const styleRun: RunProps =
      role.kind === 'paragraph' ? this.styleRun(styleId, { ...this.base }) : { ...this.base }
    const before: Item[] = []
    if (onOff(child(pPr, 'w:pageBreakBefore'))) {
      before.push({ node: blk('pageBreak') })
      this.count('pageBreaks')
    }
    const segments = this.inlines(p, styleRun)
    const sect = child(pPr, 'w:sectPr')
    const attrs = paraAttrs(pPr)
    // Hidden fields (a TOC) suppress their result paragraphs.
    if (segments.toc && !this.tocEmitted) {
      this.tocEmitted = true
      this.count('toc')
      before.push({ node: blk('tableOfContents') })
    }
    const out: Item[] = [...before]
    const borderBottom = !!path(pPr, 'w:pBdr', 'w:bottom')
    const num = role.kind === 'paragraph' ? this.numbering(styleId, pPr) : null
    const list = num ? this.listInfo(num.numId, num.ilvl) : null
    segments.parts.forEach((content, i) => {
      if (i > 0) {
        out.push({ node: blk('pageBreak') })
        this.count('pageBreaks')
      }
      const empty = !content.length
      if (empty && (segments.parts.length > 1 || sect || segments.suppressed)) return
      if (empty && borderBottom && !list) {
        out.push({ node: blk('horizontalRule') })
        return
      }
      if (list) {
        delete attrs.indent
        delete attrs.firstLineIndent
      }
      const node = this.roleNode(role, attrs, content)
      const item: Item = { node }
      if (list) {
        item.list = list
        const first = content[0]
        const m = first?.type === 'text' ? /^([☐☑☒])\s/.exec(first.text ?? '') : null
        if (m) {
          item.task = true
          item.checked = m[1] !== '☐'
          first.text = first.text!.slice(2)
          if (!first.text) content.shift()
          if (!content.length) delete node.content
          this.count('tasks')
        }
      }
      out.push(item)
    })
    if (sect) {
      out.push({ node: blk('sectionBreak') })
      this.count('sections')
    }
    return out
  }

  roleNode(role: Role, attrs: Record<string, unknown>, content: RichNode[]): RichNode {
    switch (role.kind) {
      case 'heading':
        this.count('headings')
        return blk('heading', { level: role.level, ...pick(attrs, 'textAlign') }, content)
      case 'title':
        this.count('headings')
        return blk('title', pick(attrs, 'textAlign'), content)
      case 'subtitle':
        this.count('headings')
        return blk('subtitle', pick(attrs, 'textAlign'), content)
      case 'quote':
        this.count('paragraphs')
        return blk('blockquote', {}, [blk('paragraph', attrs, content)])
      case 'code':
        this.count('paragraphs')
        {
          const text = content.map((c) => (c.type === 'hardBreak' ? '\n' : (c.text ?? ''))).join('')
          return blk('codeBlock', {}, text ? [{ type: 'text', text }] : [])
        }
      default:
        this.count('paragraphs')
        return blk('paragraph', attrs, content)
    }
  }

  /** Inline content of a paragraph, split at page breaks. */
  inlines(
    p: XmlElement,
    styleRun: RunProps,
  ): { parts: RichNode[][]; toc: boolean; suppressed: boolean } {
    const parts: RichNode[][] = [[]]
    let toc = false,
      suppressed = false
    const push = (n: RichNode) => {
      const cur = parts[parts.length - 1]
      const prev = cur[cur.length - 1]
      if (
        n.type === 'text' &&
        prev?.type === 'text' &&
        JSON.stringify(prev.marks ?? []) === JSON.stringify(n.marks ?? [])
      )
        prev.text += n.text ?? ''
      else cur.push(n)
    }
    const showing = () => this.fields.every((f) => f.result && !f.toc)
    const fieldLink = () => [...this.fields].reverse().find((f) => f.link)?.link
    const text = (s: string, props: RunProps, link?: string) => {
      if (!s) return
      if (!showing()) {
        suppressed = true
        return
      }
      const marks = marksOf(props, this.base, link ?? fieldLink())
      if (marks.length) this.count('formatted')
      if (props.font && !SAME_FONT(props.font, this.base.font)) this.fonts.add(props.font)
      push({ type: 'text', text: s, ...(marks.length ? { marks } : {}) })
    }
    const placeholder = (label: string) => text('[' + label + ']', { ...this.base, italic: true })
    const run = (r: XmlElement, link?: string) => {
      const props = parseRPr(
        child(r, 'w:rPr'),
        this.styleRun(child(child(r, 'w:rPr'), 'w:rStyle')?.attrs['w:val'], { ...styleRun }),
      )
      for (const k of kids(r)) {
        switch (k.name) {
          case 'w:t':
            text(textOf(k), props, link)
            break
          case 'w:tab':
          case 'w:ptab':
            text('\t', props, link)
            break
          case 'w:noBreakHyphen':
            text('-', props, link)
            break
          case 'w:sym': {
            const code = parseInt(k.attrs['w:char'] ?? '', 16)
            if (Number.isFinite(code)) {
              text(String.fromCodePoint(code >= 0xf000 ? code - 0xf000 : code), props, link)
              this.count('symbols')
            }
            break
          }
          case 'w:br':
          case 'w:cr': {
            const type = k.attrs['w:type']
            if (!showing()) break
            if (type === 'page') {
              parts.push([])
            } else {
              if (type === 'column') this.count('columnBreaks')
              push({ type: 'hardBreak' })
            }
            break
          }
          case 'w:fldChar': {
            const t = k.attrs['w:fldCharType']
            if (t === 'begin') this.fields.push({ instr: '', result: false, toc: false })
            else if (t === 'separate') {
              const f = this.fields[this.fields.length - 1]
              if (f) this.openField(f)
            } else if (t === 'end') {
              const f = this.fields.pop()
              if (f?.toc) toc = true
            }
            break
          }
          case 'w:instrText': {
            const f = this.fields[this.fields.length - 1]
            if (f && !f.result) f.instr += textOf(k)
            break
          }
          case 'w:drawing':
          case 'w:pict':
          case 'w:object':
            this.drawing(
              k,
              (label) => placeholder(label),
              (s) => text(s, props, link),
            )
            break
          case 'w:footnoteReference':
          case 'w:endnoteReference': {
            const id = k.attrs['w:id'] ?? ''
            const map = k.name === 'w:footnoteReference' ? this.footnotes : this.endnotes
            const n = this.notes.length + 1
            this.notes.push({ n, text: map.get(id) ?? '' })
            text(String(n), { ...props, vert: 'super' }, link)
            break
          }
          case 'w:commentReference':
          case 'w:lastRenderedPageBreak':
          case 'w:rPr':
            break
        }
      }
    }
    const walk = (e: XmlElement, link?: string) => {
      for (const k of kids(e)) {
        switch (k.name) {
          case 'w:r':
            run(k, link)
            break
          case 'w:hyperlink': {
            const rel = this.rels.get(k.attrs['r:id'] ?? '')
            const anchor = k.attrs['w:anchor']
            let href = rel?.external ? rel.target : anchor ? '#' + anchor : undefined
            if (href && !isSafeLink(href)) {
              this.count('unsafeLinks')
              href = undefined
            } else if (href) this.count('links')
            walk(k, href)
            break
          }
          case 'w:ins':
          case 'w:moveTo':
            this.count('revisions')
            walk(k, link)
            break
          case 'w:del':
          case 'w:moveFrom':
            this.count('revisions')
            break
          case 'w:fldSimple': {
            const f = {
              instr: k.attrs['w:instr'] ?? '',
              result: false,
              toc: false,
            } as DocxReader['fields'][number]
            this.fields.push(f)
            this.openField(f)
            walk(k, link)
            this.fields.pop()
            if (f.toc) toc = true
            break
          }
          case 'w:sdt':
            this.count('controls')
            walk(child(k, 'w:sdtContent') ?? k, link)
            break
          case 'w:smartTag':
          case 'w:customXml':
          case 'w:dir':
          case 'w:bdo':
          case 'w:sdtContent':
            walk(k, link)
            break
          case 'w:bookmarkStart':
            this.bookmark(k)
            break
          case 'm:oMath':
          case 'm:oMathPara':
            this.count('math')
            text(descendants(k, 'm:t').map(textOf).join(''), styleRun, link)
            break
        }
      }
    }
    walk(p)
    return { parts, toc, suppressed }
  }

  openField(f: DocxReader['fields'][number]) {
    f.result = true
    const instr = f.instr.trim()
    const kind = instr.split(/\s+/)[0]?.toUpperCase() ?? ''
    if (kind === 'TOC') f.toc = true
    else if (kind === 'HYPERLINK') {
      const m = /HYPERLINK\s+(?:"([^"]*)"|(\S+))(?:.*\\l\s+"([^"]*)")?/i.exec(instr)
      const href = m ? (m[1] ?? m[2] ?? '') + (m[3] ? '#' + m[3] : '') : ''
      if (href && isSafeLink(href)) {
        f.link = href
        this.count('links')
      } else if (href) this.count('unsafeLinks')
    } else if (kind) this.count('fields')
  }

  drawing(k: XmlElement, placeholder: (label: string) => void, inlineText: (s: string) => void) {
    const boxes = descendants(k, 'w:txbxContent')
    if (boxes.length) {
      this.count('textBoxes')
      const t = boxes
        .flatMap((b) => kids(b, 'w:p'))
        .map((p) => this.plain(p).trim())
        .filter(Boolean)
        .join(' ')
      if (t) inlineText(' ' + t + ' ')
      return
    }
    const props = descendants(k, 'wp:docPr')[0]
    const alt = (props?.attrs.descr || props?.attrs.title || '').trim()
    if (descendants(k, 'c:chart').length) {
      this.count('charts')
      placeholder('Chart' + (alt ? ': ' + alt : ''))
    } else if (descendants(k, 'dgm:relIds').length) {
      this.count('smartArt')
      placeholder('SmartArt')
    } else if (
      descendants(k, 'pic:pic').length ||
      descendants(k, 'v:imagedata').length ||
      descendants(k, 'a:blip').length
    ) {
      this.count('images')
      placeholder('Image' + (alt ? ': ' + alt.slice(0, 200) : ''))
    } else if (k.name === 'w:object') {
      // Embedded OLE objects are reported at the package level.
      placeholder('Embedded object')
    } else this.count('shapes')
  }

  table(t: XmlElement): RichNode {
    this.count('tables')
    if (child(child(t, 'w:tblPr'), 'w:tblStyle') || descendants(t, 'w:shd').length)
      this.count('tableStyle')
    const grid = kids(child(t, 'w:tblGrid'), 'w:gridCol').map((g) =>
      Math.round((numAttr(g, 'w:w') ?? 0) / 15),
    )
    const rows: RichNode[] = []
    // Cells still open for vertical merging, by starting grid column.
    const open = new Map<number, RichNode>()
    const rowEls = kids(t, 'w:tr').concat(
      kids(t, 'w:sdt').flatMap((s) => kids(child(s, 'w:sdtContent'), 'w:tr')),
      kids(t, 'w:customXml').flatMap((s) => kids(s, 'w:tr')),
    )
    for (const tr of rowEls) {
      const header = !!onOff(child(child(tr, 'w:trPr'), 'w:tblHeader'))
      const cells: RichNode[] = []
      let col = numAttr(child(child(tr, 'w:trPr'), 'w:gridBefore'), 'w:val') ?? 0
      const cellEls = kids(tr).flatMap((c) =>
        c.name === 'w:tc'
          ? [c]
          : c.name === 'w:sdt'
            ? kids(child(c, 'w:sdtContent'), 'w:tc')
            : c.name === 'w:customXml'
              ? kids(c, 'w:tc')
              : [],
      )
      for (const tc of cellEls) {
        const tcPr = child(tc, 'w:tcPr')
        const span = clamp(numAttr(child(tcPr, 'w:gridSpan'), 'w:val') ?? 1, 1, 63)
        const vm = child(tcPr, 'w:vMerge')
        const vmVal = vm?.attrs['w:val']
        if (vm && vmVal !== 'restart') {
          const above = open.get(col)
          if (above) {
            above.attrs!.rowspan = Number(above.attrs!.rowspan ?? 1) + 1
            col += span
            continue
          }
        }
        if (span > 1 || vm) this.count('merged')
        const content = this.assemble(this.blocks(tc)).filter((n) => n.type !== 'sectionBreak')
        const widths = grid.slice(col, col + span)
        const cell = blk(header ? 'tableHeader' : 'tableCell', {
          colspan: span,
          rowspan: 1,
          ...(widths.length === span && widths.every((w) => w > 0) ? { colwidth: widths } : {}),
        })
        cell.content = content.length ? content : [blk('paragraph')]
        if (vmVal === 'restart') open.set(col, cell)
        else for (let c = col; c < col + span; c++) open.delete(c)
        cells.push(cell)
        col += span
      }
      if (cells.length) rows.push(blk('tableRow', {}, cells))
    }
    if (!rows.length) rows.push(blk('tableRow', {}, [blk('tableCell', {}, [blk('paragraph')])]))
    return blk('table', {}, rows)
  }

  /** Group list paragraphs into nested lists; merge consecutive code paragraphs. */
  assemble(items: Item[]): RichNode[] {
    const out: RichNode[] = []
    type Open = { level: number; kind: string; key: string; list: RichNode; last?: RichNode }
    let stack: Open[] = []
    for (const it of items) {
      if (!it.list) {
        stack = []
        const prev = out[out.length - 1]
        if (it.node.type === 'codeBlock' && prev?.type === 'codeBlock') {
          const text = (prev.content?.[0]?.text ?? '') + '\n' + (it.node.content?.[0]?.text ?? '')
          prev.content = [{ type: 'text', text }]
          continue
        }
        if (it.node.type === 'blockquote' && prev?.type === 'blockquote') {
          prev.content!.push(...(it.node.content ?? []))
          continue
        }
        out.push(it.node)
        continue
      }
      const { level, key } = it.list
      const kind = it.task ? 'taskList' : it.list.kind
      while (stack.length && stack[stack.length - 1].level > level) stack.pop()
      let top = stack[stack.length - 1]
      if (top && top.level === level && (top.kind !== kind || (level === 0 && top.key !== key))) {
        stack.pop()
        top = stack[stack.length - 1]
      }
      if (!top || top.level < level) {
        const attrs = kind === 'orderedList' && it.list.start !== 1 ? { start: it.list.start } : {}
        const list = blk(kind, attrs, [])
        list.content = []
        if (top?.last) top.last.content!.push(list)
        else out.push(list)
        stack.push({ level, kind, key, list })
        top = stack[stack.length - 1]
        if (stack.length === 1) this.count('lists')
      }
      const para = it.node.type === 'paragraph' ? it.node : blk('paragraph', {}, it.node.content)
      const item =
        kind === 'taskList'
          ? blk('taskItem', { checked: !!it.checked }, [para])
          : blk('listItem', {}, [para])
      top.list.content!.push(item)
      top.last = item
    }
    return out
  }
}

function pick(attrs: Record<string, unknown>, ...keys: string[]) {
  const out: Record<string, unknown> = {}
  for (const k of keys) if (attrs[k] !== undefined) out[k] = attrs[k]
  return out
}

/** Convert an opened DOCX package to a native document. */
export async function readDocx(pkg: OpcPackage): Promise<{ file: DocFile; report: ConversionReport }> {
  return new DocxReader(pkg).read()
}

/* ───────────────────────── Export ───────────────────────── */

const W_NS = { 'xmlns:w': NS_URI.w, 'xmlns:r': NS_URI.r }
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.'
const BULLETS = ['•', '◦', '▪']
const ORDERED = ['decimal', 'lowerLetter', 'lowerRoman']

type Ctx = {
  report: ReportBuilder
  rels: { id: string; type: string; target: string; external?: boolean }[]
  nums: { id: number; abstract: number; start?: number }[]
  revision: number
  counts: Record<string, number>
  fonts: Set<string>
  toc: boolean
}

function count(ctx: Ctx, key: string, n = 1) {
  ctx.counts[key] = (ctx.counts[key] ?? 0) + n
}

function linkRel(ctx: Ctx, href: string) {
  const existing = ctx.rels.find((r) => r.target === href && r.type === REL_TYPE.hyperlink)
  if (existing) return existing.id
  const id = 'rId' + (ctx.rels.length + 1)
  ctx.rels.push({ id, type: REL_TYPE.hyperlink, target: href, external: true })
  return id
}

function sizeToHalfPoints(v: unknown): number | undefined {
  const s = String(v ?? '').trim()
  const n = parseFloat(s)
  if (!Number.isFinite(n) || n <= 0) return undefined
  const pt = /px$/i.test(s) ? n * 0.75 : n
  return clamp(Math.round(pt * 2), 2, 3276)
}

function rPrXml(marks: RichMark[] | undefined, ctx: Ctx, extra: { code?: boolean } = {}): string {
  const has = (t: string) => marks?.some((m) => m.type === t)
  const ts = marks?.find((m) => m.type === 'textStyle')?.attrs ?? {}
  const hl = marks?.find((m) => m.type === 'highlight')
  const link = has('link')
  const font =
    typeof ts.fontFamily === 'string'
      ? firstFont(ts.fontFamily)
      : extra.code || has('code')
        ? 'Courier New'
        : undefined
  if (font) ctx.fonts.add(font)
  const color =
    typeof ts.color === 'string' && /^#[0-9a-f]{6}/i.test(ts.color) ? ooxmlColor(ts.color) : undefined
  const hlColor =
    typeof hl?.attrs?.color === 'string' ? hl.attrs.color.toLowerCase() : hl ? '#ffff00' : undefined
  const hlName = hlColor ? HIGHLIGHT_NAMES.get(hlColor.slice(0, 7)) : undefined
  const half = sizeToHalfPoints(ts.fontSize)
  const inner = [
    link ? el('w:rStyle', { 'w:val': 'Hyperlink' }) : '',
    font ? el('w:rFonts', { 'w:ascii': font, 'w:hAnsi': font, 'w:cs': font, 'w:eastAsia': font }) : '',
    has('bold') ? el('w:b') : '',
    has('italic') ? el('w:i') : '',
    has('strike') ? el('w:strike') : '',
    color ? el('w:color', { 'w:val': color }) : '',
    half ? el('w:sz', { 'w:val': half }) : '',
    hlName ? el('w:highlight', { 'w:val': hlName }) : '',
    has('underline') ? el('w:u', { 'w:val': 'single' }) : '',
    hlColor && !hlName
      ? el('w:shd', { 'w:val': 'clear', 'w:color': 'auto', 'w:fill': ooxmlColor(hlColor) })
      : '',
    has('superscript')
      ? el('w:vertAlign', { 'w:val': 'superscript' })
      : has('subscript')
        ? el('w:vertAlign', { 'w:val': 'subscript' })
        : '',
  ].join('')
  return inner ? el('w:rPr', null, inner) : ''
}

function runXml(text: string, marks: RichMark[] | undefined, ctx: Ctx, deleted = false): string {
  const rPr = rPrXml(marks, ctx)
  const parts = text.split('\t')
  const body = parts
    .map((p, i) => (i ? el('w:tab') : '') + (p ? textEl(deleted ? 'w:delText' : 'w:t', p) : ''))
    .join('')
  return el('w:r', null, rPr, body)
}

/** Inline nodes → runs, hyperlinks and tracked changes. */
function inlineXml(nodes: RichNode[] | undefined, ctx: Ctx, base: RichMark[] = []): string {
  let out = ''
  for (const n of nodes ?? []) {
    const marks = [...base, ...(n.marks ?? [])]
    let xml = ''
    if (n.type === 'text') {
      const del = marks.some((m) => m.type === 'deletion')
      xml = runXml(n.text ?? '', marks, ctx, del)
    } else if (n.type === 'hardBreak') xml = el('w:r', null, el('w:br'))
    else if (n.type === 'image') {
      count(ctx, 'images')
      const alt = String(n.attrs?.alt ?? '').trim()
      xml = runXml('[Image' + (alt ? ': ' + alt : '') + ']', [{ type: 'italic' }], ctx)
    } else if (
      ['mention', 'footnoteReference', 'crossReference', 'citation', 'bookmark', 'embed'].includes(
        n.type,
      )
    ) {
      count(ctx, 'inline:' + n.type)
      const label = String(n.attrs?.label ?? n.attrs?.text ?? n.attrs?.title ?? '')
      const text = label || inlineText(n)
      xml = text
        ? runXml(n.type === 'mention' && !text.startsWith('@') ? '@' + text : text, marks, ctx)
        : ''
    } else if (n.content) {
      xml = inlineXml(n.content, ctx, marks)
    }
    if (!xml) continue
    if (n.type === 'text') {
      const link = marks.find((m) => m.type === 'link')
      const href = typeof link?.attrs?.href === 'string' ? link.attrs.href : undefined
      if (href && isSafeLink(href)) {
        count(ctx, 'links')
        xml = href.startsWith('#')
          ? el('w:hyperlink', { 'w:anchor': href.slice(1) }, xml)
          : el('w:hyperlink', { 'r:id': linkRel(ctx, href) }, xml)
      }
      const ins = marks.find((m) => m.type === 'insertion'),
        del = marks.find((m) => m.type === 'deletion')
      const rev = ins ?? del
      if (rev) {
        count(ctx, 'suggestions')
        const author = String(rev.attrs?.author ?? rev.attrs?.authorName ?? 'DevDrive').slice(0, 200)
        const date = String(rev.attrs?.time ?? rev.attrs?.created ?? rev.attrs?.date ?? '')
        xml = el(
          ins ? 'w:ins' : 'w:del',
          {
            'w:id': ++ctx.revision,
            'w:author': author,
            'w:date': /^\d{4}-/.test(date) ? date : undefined,
          },
          xml,
        )
      }
      if (marks.some((m) => m.type === 'comment')) count(ctx, 'comments')
      if (marks.some((m) => m.type === 'formatChange')) count(ctx, 'formatChanges')
    }
    out += xml
  }
  return out
}

function inlineText(n: RichNode): string {
  if (n.type === 'text') return n.text ?? ''
  return (n.content ?? []).map(inlineText).join('')
}

function pPrXml(
  attrs: Record<string, unknown> | undefined,
  opts: { style?: string; num?: { id: number; level: number }; extra?: string } = {},
) {
  const a = attrs ?? {}
  const align =
    a.textAlign === 'center'
      ? 'center'
      : a.textAlign === 'right'
        ? 'right'
        : a.textAlign === 'justify'
          ? 'both'
          : undefined
  const before = typeof a.spaceBefore === 'number' ? ptToTwip(a.spaceBefore) : undefined
  const after = typeof a.spaceAfter === 'number' ? ptToTwip(a.spaceAfter) : undefined
  const line = typeof a.lineHeight === 'number' ? Math.round(a.lineHeight * 240) : undefined
  const indent = typeof a.indent === 'number' ? ptToTwip(a.indent) : undefined
  const first = typeof a.firstLineIndent === 'number' ? ptToTwip(a.firstLineIndent) : undefined
  const inner = [
    opts.style ? el('w:pStyle', { 'w:val': opts.style }) : '',
    opts.num
      ? el(
          'w:numPr',
          null,
          el('w:ilvl', { 'w:val': opts.num.level }),
          el('w:numId', { 'w:val': opts.num.id }),
        )
      : '',
    opts.extra ?? '',
    before !== undefined || after !== undefined || line !== undefined
      ? el('w:spacing', {
          'w:before': before,
          'w:after': after,
          'w:line': line,
          'w:lineRule': line !== undefined ? 'auto' : undefined,
        })
      : '',
    indent !== undefined || first !== undefined
      ? el('w:ind', {
          'w:left': indent,
          'w:firstLine': first !== undefined && first > 0 ? first : undefined,
          'w:hanging': first !== undefined && first < 0 ? -first : undefined,
        })
      : '',
    align ? el('w:jc', { 'w:val': align }) : '',
  ].join('')
  return inner ? el('w:pPr', null, inner) : ''
}

function blockXml(
  n: RichNode,
  ctx: Ctx,
  opts: { style?: string; list?: { num: number; level: number } } = {},
): string {
  switch (n.type) {
    case 'paragraph':
      count(ctx, 'paragraphs')
      return el(
        'w:p',
        null,
        pPrXml(n.attrs, {
          style: opts.style,
          num: opts.list ? { id: opts.list.num, level: opts.list.level } : undefined,
        }),
        inlineXml(n.content, ctx),
      )
    case 'heading': {
      count(ctx, 'headings')
      const level = clamp(Number(n.attrs?.level) || 1, 1, 6)
      return el('w:p', null, pPrXml(n.attrs, { style: 'Heading' + level }), inlineXml(n.content, ctx))
    }
    case 'title':
    case 'subtitle':
      count(ctx, 'headings')
      return el(
        'w:p',
        null,
        pPrXml(n.attrs, { style: n.type === 'title' ? 'Title' : 'Subtitle' }),
        inlineXml(n.content, ctx),
      )
    case 'blockquote':
      return (n.content ?? [])
        .map((c) => blockXml(c, ctx, { ...opts, style: c.type === 'paragraph' ? 'Quote' : opts.style }))
        .join('')
    case 'codeBlock': {
      count(ctx, 'paragraphs')
      const lines = inlineText(n).split('\n')
      return lines
        .map((l) => el('w:p', null, pPrXml({}, { style: 'Code' }), l ? runXml(l, [], ctx) : ''))
        .join('')
    }
    case 'horizontalRule':
      return el(
        'w:p',
        null,
        el(
          'w:pPr',
          null,
          el(
            'w:pBdr',
            null,
            el('w:bottom', { 'w:val': 'single', 'w:sz': 6, 'w:space': 1, 'w:color': 'auto' }),
          ),
        ),
      )
    case 'pageBreak':
      count(ctx, 'pageBreaks')
      return el('w:p', null, el('w:r', null, el('w:br', { 'w:type': 'page' })))
    case 'sectionBreak':
      count(ctx, 'sections')
      return el(
        'w:p',
        null,
        el('w:pPr', null, el('w:sectPr', null, el('w:type', { 'w:val': 'nextPage' }))),
      )
    case 'bulletList':
    case 'orderedList':
    case 'taskList': {
      if (!opts.list) count(ctx, 'lists')
      if (n.type === 'taskList') count(ctx, 'tasks', n.content?.length ?? 0)
      const level = opts.list ? Math.min(8, opts.list.level + 1) : 0
      let num = opts.list?.num
      if (!num || level === 0) {
        num = ctx.nums.length + 1
        const start = Number(n.attrs?.start)
        ctx.nums.push({
          id: num,
          abstract: n.type === 'orderedList' ? 1 : 0,
          start: Number.isFinite(start) && start !== 1 ? start : undefined,
        })
      } else if (n.type === 'orderedList' && ctx.nums[num - 1].abstract !== 1) {
        // A nested list of a different kind gets its own numbering instance.
        num = ctx.nums.length + 1
        ctx.nums.push({ id: num, abstract: 1 })
      } else if (n.type !== 'orderedList' && ctx.nums[num - 1].abstract !== 0) {
        num = ctx.nums.length + 1
        ctx.nums.push({ id: num, abstract: 0 })
      }
      let out = ''
      for (const item of n.content ?? []) {
        let first = true
        for (const c of item.content ?? []) {
          if (c.type.endsWith('List')) out += blockXml(c, ctx, { list: { num, level } })
          else if (first && c.type === 'paragraph') {
            const content =
              item.type === 'taskItem'
                ? [
                    { type: 'text', text: (item.attrs?.checked ? '☑' : '☐') + ' ' } as RichNode,
                    ...(c.content ?? []),
                  ]
                : c.content
            out += blockXml({ ...c, content }, ctx, { list: { num, level } })
          } else {
            if (!first) count(ctx, 'multiParagraphItems')
            out += blockXml(c, ctx, {})
          }
          first = false
        }
      }
      return out
    }
    case 'table':
      return tableXml(n, ctx)
    case 'image':
      return el('w:p', null, inlineXml([n], ctx))
    case 'figure':
      return (n.content ?? [])
        .map((c) =>
          c.type === 'figcaption'
            ? el('w:p', null, pPrXml(c.attrs, { style: 'Caption' }), inlineXml(c.content, ctx))
            : c.type === 'image'
              ? el('w:p', null, inlineXml([c], ctx))
              : blockXml(c, ctx),
        )
        .join('')
    case 'tableOfContents':
      ctx.toc = true
      count(ctx, 'toc')
      return el(
        'w:p',
        null,
        el('w:r', null, el('w:fldChar', { 'w:fldCharType': 'begin' })),
        el('w:r', null, textEl('w:instrText', ' TOC \\o "1-3" \\h \\z \\u ')),
        el('w:r', null, el('w:fldChar', { 'w:fldCharType': 'separate' })),
        el('w:r', null, textEl('w:t', 'Update this field to build the table of contents.')),
        el('w:r', null, el('w:fldChar', { 'w:fldCharType': 'end' })),
      )
    default: {
      // footnote, bibliography, embed and other extension blocks: keep their text.
      count(ctx, 'block:' + n.type)
      if (n.content?.some((c) => c.type !== 'text' && c.type !== 'hardBreak'))
        return (n.content ?? []).map((c) => blockXml(c, ctx, opts)).join('')
      return el('w:p', null, inlineXml(n.content, ctx))
    }
  }
}

function tableXml(t: RichNode, ctx: Ctx): string {
  count(ctx, 'tables')
  const rows = (t.content ?? []).filter((r) => r.type === 'tableRow')
  // Lay cells out on a grid so row spans become vMerge continuation cells.
  type Slot = { cell: RichNode; start: boolean; span: number } | null
  const grid: Slot[][] = []
  let width = 0
  rows.forEach((r, ri) => {
    grid[ri] ??= []
    let col = 0
    for (const cell of r.content ?? []) {
      while (grid[ri][col]) col++
      const span = clamp(Number(cell.attrs?.colspan) || 1, 1, 63),
        rowspan = clamp(Number(cell.attrs?.rowspan) || 1, 1, rows.length - ri)
      if (span > 1 || rowspan > 1) count(ctx, 'merged')
      for (let dr = 0; dr < rowspan; dr++) {
        grid[ri + dr] ??= []
        grid[ri + dr][col] = { cell, start: dr === 0, span }
        for (let dc = 1; dc < span; dc++) grid[ri + dr][col + dc] = null
      }
      col += span
      width = Math.max(width, col)
    }
  })
  const firstRow = rows[0]?.content ?? []
  const widths: number[] = []
  for (const cell of firstRow) {
    const cw = cell.attrs?.colwidth
    const span = Number(cell.attrs?.colspan) || 1
    for (let i = 0; i < span; i++)
      widths.push(Array.isArray(cw) && typeof cw[i] === 'number' ? cw[i] * 15 : 0)
  }
  const fallback = Math.round(9360 / Math.max(1, width))
  const cols = Array.from({ length: width }, (_, i) => widths[i] || fallback)
  const trs = grid.map((row, ri) => {
    const header =
      (rows[ri]?.content ?? []).length > 0 &&
      (rows[ri].content ?? []).every((c) => c.type === 'tableHeader')
    let cells = ''
    for (let c = 0; c < width; c++) {
      const slot = row[c]
      if (slot === null) continue
      if (slot === undefined) {
        cells += el(
          'w:tc',
          null,
          el('w:tcPr', null, el('w:tcW', { 'w:w': cols[c], 'w:type': 'dxa' })),
          el('w:p'),
        )
        continue
      }
      const rowspan = Number(slot.cell.attrs?.rowspan) || 1
      const w = cols.slice(c, c + slot.span).reduce((a, b) => a + b, 0)
      const tcPr = el(
        'w:tcPr',
        null,
        el('w:tcW', { 'w:w': w, 'w:type': 'dxa' }),
        slot.span > 1 ? el('w:gridSpan', { 'w:val': slot.span }) : '',
        rowspan > 1 || !slot.start ? el('w:vMerge', slot.start ? { 'w:val': 'restart' } : null) : '',
      )
      let body = ''
      if (slot.start) {
        const bold = slot.cell.type === 'tableHeader' && !header
        body = (slot.cell.content ?? []).map((b) => blockXml(bold ? emphasize(b) : b, ctx)).join('')
      }
      cells += el('w:tc', null, tcPr, body || el('w:p'))
    }
    return el('w:tr', null, header ? el('w:trPr', null, el('w:tblHeader')) : '', cells)
  })
  return el(
    'w:tbl',
    null,
    el(
      'w:tblPr',
      null,
      el('w:tblStyle', { 'w:val': 'TableGrid' }),
      el('w:tblW', { 'w:w': 0, 'w:type': 'auto' }),
      el('w:tblLook', {
        'w:val': '04A0',
        'w:firstRow': 1,
        'w:lastRow': 0,
        'w:firstColumn': 0,
        'w:lastColumn': 0,
        'w:noHBand': 0,
        'w:noVBand': 1,
      }),
    ),
    el(
      'w:tblGrid',
      null,
      cols.map((w) => el('w:gridCol', { 'w:w': w })),
    ),
    trs,
  )
}

function emphasize(n: RichNode): RichNode {
  if (n.type === 'text') return { ...n, marks: [...(n.marks ?? []), { type: 'bold' }] }
  return n.content ? { ...n, content: n.content.map(emphasize) } : n
}

function styleXml(
  id: string,
  name: string,
  s: ParagraphStyle | undefined,
  extra: { outline?: number; next?: string; pPr?: string; rPr?: string } = {},
) {
  const font = firstFont(s?.font)
  const pPr = [
    extra.pPr ?? '',
    s?.spaceBefore !== undefined || s?.spaceAfter !== undefined || s?.lineHeight !== undefined
      ? el('w:spacing', {
          'w:before': s?.spaceBefore !== undefined ? ptToTwip(s.spaceBefore) : undefined,
          'w:after': s?.spaceAfter !== undefined ? ptToTwip(s.spaceAfter) : undefined,
          'w:line': s?.lineHeight !== undefined ? Math.round(s.lineHeight * 240) : undefined,
          'w:lineRule': s?.lineHeight !== undefined ? 'auto' : undefined,
        })
      : '',
    s?.align ? el('w:jc', { 'w:val': s.align === 'justify' ? 'both' : s.align }) : '',
    extra.outline !== undefined ? el('w:outlineLvl', { 'w:val': extra.outline }) : '',
  ].join('')
  const rPr = [
    font ? el('w:rFonts', { 'w:ascii': font, 'w:hAnsi': font, 'w:cs': font, 'w:eastAsia': font }) : '',
    s?.bold ? el('w:b') : '',
    s?.italic ? el('w:i') : '',
    s?.color ? el('w:color', { 'w:val': ooxmlColor(s.color) }) : '',
    s?.size ? el('w:sz', { 'w:val': Math.round(s.size * 2) }) : '',
    s?.underline ? el('w:u', { 'w:val': 'single' }) : '',
    extra.rPr ?? '',
  ].join('')
  return el(
    'w:style',
    { 'w:type': 'paragraph', 'w:styleId': id, 'w:default': id === 'Normal' ? 1 : undefined },
    el('w:name', { 'w:val': name }),
    id !== 'Normal' ? el('w:basedOn', { 'w:val': 'Normal' }) : '',
    extra.next ? el('w:next', { 'w:val': extra.next }) : '',
    el('w:qFormat'),
    pPr ? el('w:pPr', null, pPr) : '',
    rPr ? el('w:rPr', null, rPr) : '',
  )
}

function stylesPart(file: DocFile) {
  const st = { ...defaultStyles(), ...file.styles }
  const normal = st.normal
  const font = firstFont(normal?.font) ?? 'Calibri'
  const size = Math.round((normal?.size ?? 11) * 2)
  const headings = ([1, 2, 3, 4, 5, 6] as const).map((l) =>
    styleXml('Heading' + l, 'heading ' + l, st[('h' + l) as StyleKey], {
      outline: l - 1,
      next: 'Normal',
      pPr: el('w:keepNext'),
    }),
  )
  return xmlDoc(
    el(
      'w:styles',
      W_NS,
      el(
        'w:docDefaults',
        null,
        el(
          'w:rPrDefault',
          null,
          el(
            'w:rPr',
            null,
            el('w:rFonts', { 'w:ascii': font, 'w:hAnsi': font, 'w:cs': font, 'w:eastAsia': font }),
            el('w:sz', { 'w:val': size }),
          ),
        ),
        el(
          'w:pPrDefault',
          null,
          el('w:pPr', null, el('w:spacing', { 'w:after': 0, 'w:line': 240, 'w:lineRule': 'auto' })),
        ),
      ),
      styleXml('Normal', 'Normal', normal),
      styleXml('Title', 'Title', st.title, { next: 'Normal' }),
      styleXml('Subtitle', 'Subtitle', st.subtitle, { next: 'Normal' }),
      headings,
      styleXml(
        'Quote',
        'Quote',
        { italic: true, color: '#555555' },
        { pPr: el('w:ind', { 'w:left': 720, 'w:right': 720 }) },
      ),
      styleXml(
        'Code',
        'Code',
        { font: 'Courier New', size: 10 },
        { pPr: el('w:spacing', { 'w:after': 0 }) },
      ),
      styleXml('Caption', 'caption', { italic: true, size: 9, color: '#555555' }),
      styleXml('ListParagraph', 'List Paragraph', undefined, { pPr: el('w:ind', { 'w:left': 720 }) }),
      el(
        'w:style',
        { 'w:type': 'character', 'w:styleId': 'Hyperlink' },
        el('w:name', { 'w:val': 'Hyperlink' }),
        el('w:rPr', null, el('w:color', { 'w:val': '0563C1' }), el('w:u', { 'w:val': 'single' })),
      ),
      el(
        'w:style',
        { 'w:type': 'table', 'w:styleId': 'TableGrid' },
        el('w:name', { 'w:val': 'Table Grid' }),
        el(
          'w:tblPr',
          null,
          el(
            'w:tblBorders',
            null,
            ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((b) =>
              el('w:' + b, { 'w:val': 'single', 'w:sz': 4, 'w:space': 0, 'w:color': 'auto' }),
            ),
          ),
          el(
            'w:tblCellMar',
            null,
            el('w:left', { 'w:w': 108, 'w:type': 'dxa' }),
            el('w:right', { 'w:w': 108, 'w:type': 'dxa' }),
          ),
        ),
      ),
    ),
  )
}

function numberingPart(nums: Ctx['nums']) {
  const abstract = (id: number, ordered: boolean) =>
    el(
      'w:abstractNum',
      { 'w:abstractNumId': id },
      el('w:multiLevelType', { 'w:val': 'hybridMultilevel' }),
      Array.from({ length: 9 }, (_, l) =>
        el(
          'w:lvl',
          { 'w:ilvl': l },
          el('w:start', { 'w:val': 1 }),
          el('w:numFmt', { 'w:val': ordered ? ORDERED[l % 3] : 'bullet' }),
          el('w:lvlText', { 'w:val': ordered ? '%' + (l + 1) + '.' : BULLETS[l % 3] }),
          el('w:lvlJc', { 'w:val': 'left' }),
          el('w:pPr', null, el('w:ind', { 'w:left': 720 * (l + 1), 'w:hanging': 360 })),
        ),
      ),
    )
  return xmlDoc(
    el(
      'w:numbering',
      W_NS,
      abstract(0, false),
      abstract(1, true),
      nums.map((n) =>
        el(
          'w:num',
          { 'w:numId': n.id },
          el('w:abstractNumId', { 'w:val': n.abstract }),
          el('w:lvlOverride', { 'w:ilvl': 0 }, el('w:startOverride', { 'w:val': n.start ?? 1 })),
        ),
      ),
    ),
  )
}

function headerFooterPart(tag: 'w:hdr' | 'w:ftr', text: string, pageNumber: boolean) {
  const lines = text ? text.split('\n') : []
  const paras = lines.map((l) => el('w:p', null, l ? el('w:r', null, textEl('w:t', l)) : ''))
  if (pageNumber)
    paras.push(
      el(
        'w:p',
        null,
        el('w:pPr', null, el('w:jc', { 'w:val': 'right' })),
        el('w:r', null, el('w:fldChar', { 'w:fldCharType': 'begin' })),
        el('w:r', null, textEl('w:instrText', ' PAGE ')),
        el('w:r', null, el('w:fldChar', { 'w:fldCharType': 'separate' })),
        el('w:r', null, textEl('w:t', '1')),
        el('w:r', null, el('w:fldChar', { 'w:fldCharType': 'end' })),
      ),
    )
  if (!paras.length) paras.push(el('w:p'))
  return xmlDoc(el(tag, W_NS, paras))
}

/** Convert a native document to DOCX parts. */
export function writeDocx(file: DocFile, title = ''): { files: ZipInput[]; report: ConversionReport } {
  const report = new ReportBuilder()
  const ctx: Ctx = { report, rels: [], nums: [], revision: 0, counts: {}, fonts: new Set(), toc: false }
  const rel = (type: string, target: string) => {
    const id = 'rId' + (ctx.rels.length + 1)
    ctx.rels.push({ id, type, target })
    return id
  }
  rel(REL_TYPE.styles, 'styles.xml')
  rel(REL_TYPE.settings, 'settings.xml')
  const body = file.tabs
    .map(
      (tab, i) =>
        (i ? el('w:p', null, el('w:r', null, el('w:br', { 'w:type': 'page' }))) : '') +
        (tab.doc.content ?? []).map((n) => blockXml(n, ctx)).join(''),
    )
    .join('')
  if (file.tabs.length > 1)
    report.approximated(
      'Document tabs',
      file.tabs.length,
      'Combined into one document; each tab starts on a new page.',
    )
  const page = file.page
  const [pw, ph] = pageSizes[page.size]
  const landscape = page.orientation === 'landscape'
  const files: ZipInput[] = []
  const overrides: Record<string, string> = {
    'word/document.xml': CT + 'document.main+xml',
    'word/styles.xml': CT + 'styles+xml',
    'word/settings.xml': CT + 'settings+xml',
    'docProps/core.xml': CORE_TYPE,
  }
  let headerRef = '',
    footerRef = ''
  if (page.header || page.pageNumbers === 'header') {
    const id = rel(REL_TYPE.header, 'header1.xml')
    files.push({
      name: 'word/header1.xml',
      data: headerFooterPart('w:hdr', page.header, page.pageNumbers === 'header'),
    })
    overrides['word/header1.xml'] = CT + 'header+xml'
    headerRef = el('w:headerReference', { 'w:type': 'default', 'r:id': id })
  }
  if (page.footer || page.pageNumbers === 'footer') {
    const id = rel(REL_TYPE.footer, 'footer1.xml')
    files.push({
      name: 'word/footer1.xml',
      data: headerFooterPart('w:ftr', page.footer, page.pageNumbers === 'footer'),
    })
    overrides['word/footer1.xml'] = CT + 'footer+xml'
    footerRef = el('w:footerReference', { 'w:type': 'default', 'r:id': id })
  }
  const sectPr = el(
    'w:sectPr',
    null,
    headerRef,
    footerRef,
    el('w:pgSz', {
      'w:w': ptToTwip(landscape ? ph : pw),
      'w:h': ptToTwip(landscape ? pw : ph),
      'w:orient': landscape ? 'landscape' : undefined,
    }),
    el('w:pgMar', {
      'w:top': ptToTwip(page.margins.top),
      'w:right': ptToTwip(page.margins.right),
      'w:bottom': ptToTwip(page.margins.bottom),
      'w:left': ptToTwip(page.margins.left),
      'w:header': 720,
      'w:footer': 720,
      'w:gutter': 0,
    }),
    el('w:cols', { 'w:num': page.columns > 1 ? page.columns : undefined, 'w:space': 720 }),
    page.differentFirst ? el('w:titlePg') : '',
  )
  if (ctx.nums.length) {
    rel(REL_TYPE.numbering, 'numbering.xml')
    files.push({ name: 'word/numbering.xml', data: numberingPart(ctx.nums) })
    overrides['word/numbering.xml'] = CT + 'numbering+xml'
  }
  const background = page.background
    ? el('w:background', { 'w:color': ooxmlColor(page.background) })
    : ''
  files.unshift(
    { name: '[Content_Types].xml', data: contentTypesXml(overrides) },
    {
      name: '_rels/.rels',
      data: relsXml([
        { id: 'rId1', type: REL_TYPE.officeDocument, target: 'word/document.xml' },
        { id: 'rId2', type: REL_TYPE.coreProps, target: 'docProps/core.xml' },
      ]),
    },
    {
      name: 'word/document.xml',
      data: xmlDoc(el('w:document', W_NS, background, el('w:body', null, body || el('w:p'), sectPr))),
    },
    { name: 'word/styles.xml', data: stylesPart(file) },
    {
      name: 'word/settings.xml',
      data: xmlDoc(
        el(
          'w:settings',
          W_NS,
          page.background ? el('w:displayBackgroundShape') : '',
          ctx.toc ? el('w:updateFields', { 'w:val': 'true' }) : '',
          el(
            'w:compat',
            null,
            el('w:compatSetting', {
              'w:name': 'compatibilityMode',
              'w:uri': 'http://schemas.microsoft.com/office/word',
              'w:val': 15,
            }),
          ),
        ),
      ),
    },
    { name: 'docProps/core.xml', data: corePropsXml(title) },
  )
  files.push({ name: 'word/_rels/document.xml.rels', data: relsXml(ctx.rels) })

  const c = ctx.counts
  report.editable('Paragraphs', c.paragraphs ?? 0)
  report.editable('Headings', c.headings ?? 0)
  report.editable('Lists', c.lists ?? 0)
  report.editable('Tables', c.tables ?? 0)
  report.editable('Hyperlinks', c.links ?? 0)
  report.editable('Page breaks', c.pageBreaks ?? 0)
  report.editable('Paragraph styles', 9)
  report.approximated('Merged table cells', c.merged ?? 0)
  report.approximated(
    'Section breaks',
    c.sections ?? 0,
    'Each new section repeats the document’s page setup.',
  )
  report.approximated('Table of contents', c.toc ?? 0, 'Word builds it when the field is updated.')
  report.approximated('Task list checkboxes', c.tasks ?? 0, 'Exported as ☐/☑ characters.')
  report.approximated(
    'List items with several paragraphs',
    c.multiParagraphItems ?? 0,
    'Later paragraphs are indented without a bullet.',
  )
  report.approximated('Suggestions', c.suggestions ?? 0, 'Exported as Word tracked changes.')
  report.approximated(
    'Format suggestions',
    c.formatChanges ?? 0,
    'Exported with the suggested formatting applied.',
  )
  if (page.mode === 'pageless')
    report.approximated('Pageless layout', 1, 'Exported with the selected page size and margins.')
  if (page.header || page.footer)
    report.approximated(
      'Headers and footers',
      (page.header ? 1 : 0) + (page.footer ? 1 : 0),
      'Exported as plain text.',
    )
  for (const [k, n] of Object.entries(c)) {
    if (k.startsWith('inline:') || k.startsWith('block:'))
      report.approximated(k.slice(k.indexOf(':') + 1) + ' elements', n, 'Exported as plain text.')
  }
  report.unsupported('Comments', c.comments ?? 0, 'Not exported. They stay on the DevDrive document.')
  report.unsupported(
    'Images',
    c.images ?? 0,
    'Not embedded; exported as “[Image]” placeholders. DevDrive keeps the images.',
  )
  if (ctx.fonts.size)
    report.approximated(
      'Fonts',
      ctx.fonts.size,
      'Referenced by name; Word substitutes fonts that are not installed.',
    )
  return { files, report: report.build() }
}

export { readDocx as importDocx }
