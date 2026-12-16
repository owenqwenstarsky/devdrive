// Clipboard read/write shared by the editors.
//
// Reading prefers, in order: a native DevDrive fragment (FRAGMENT_MIME), sanitized HTML, TSV, plain
// text. "Paste without formatting" takes the plain-text path. Every transformation is reported in
// `notes` so the shell can explain it (slots.notify). Large pastes can be parsed asynchronously with
// an AbortSignal so the person can cancel.
import { FRAGMENT_MIME, type Fragment } from './interop/fragments'
import { isSafeLink } from './model/richtext'

export { FRAGMENT_MIME }

/* ───────────────────────── Writing ───────────────────────── */

export type CopyPayload = {
  /** Plain text (always provided; TSV for cell ranges). */
  text: string
  html?: string
  fragment?: Fragment
}

/** Fill a DataTransfer (copy/cut events): fragment, HTML and plain text. */
export function writeTransfer(data: Pick<DataTransfer, 'setData'>, payload: CopyPayload) {
  data.setData('text/plain', payload.text)
  if (payload.html !== undefined) data.setData('text/html', payload.html)
  if (payload.fragment) data.setData(FRAGMENT_MIME, JSON.stringify(payload.fragment))
}

/**
 * Write to the system clipboard outside a copy event (menu commands). Custom types are not allowed
 * by the async clipboard API, so the fragment travels inside the HTML as a data attribute.
 */
export async function writeSystem(
  payload: CopyPayload,
  clipboard: Clipboard | undefined = typeof navigator === 'undefined' ? undefined : navigator.clipboard,
): Promise<boolean> {
  if (!clipboard) return false
  const html = payload.fragment
    ? embedFragment(payload.html ?? escapeHtml(payload.text), payload.fragment)
    : payload.html
  try {
    if (html !== undefined && typeof ClipboardItem !== 'undefined' && clipboard.write) {
      await clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([payload.text], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        }),
      ])
    } else await clipboard.writeText(payload.text)
    return true
  } catch {
    return false
  }
}

const FRAGMENT_ATTR = 'data-devdrive-fragment'

function embedFragment(html: string, fragment: Fragment) {
  const encoded = escapeHtml(JSON.stringify(fragment))
  return '<div ' + FRAGMENT_ATTR + '="' + encoded + '">' + html + '</div>'
}

export function escapeHtml(s: string) {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  )
}

/* ───────────────────────── Reading ───────────────────────── */

export type PasteKind = 'fragment' | 'html' | 'tsv' | 'text' | 'empty'

export type Paste = {
  kind: PasteKind
  fragment?: Fragment
  /** Sanitized HTML. */
  html?: string
  /** Rows for grid-shaped content (TSV, or the first HTML table). */
  rows?: string[][]
  /** Plain-text rendering (always present). */
  text: string
  /** Transformations applied, for the shell to explain. */
  notes: string[]
}

export type ReadOptions = {
  /** Paste without formatting. */
  plain?: boolean
}

type Readable = Pick<DataTransfer, 'getData'> & { types?: readonly string[] }

function get(data: Readable, type: string) {
  try {
    return data.getData(type) || ''
  } catch {
    return ''
  }
}

export function parseFragment(raw: string): Fragment | null {
  try {
    const v = JSON.parse(raw) as Fragment
    if (v && typeof v === 'object' && v.v === 1 && (v.doc || v.cells || v.objects || v.chart)) return v
  } catch {
    // not a fragment
  }
  return null
}

/** Read a paste (synchronous; see readTransferAsync for large content). */
export function readTransfer(data: Readable | null | undefined, options: ReadOptions = {}): Paste {
  if (!data) return { kind: 'empty', text: '', notes: [] }
  const notes: string[] = []
  const text = get(data, 'text/plain')
  const html = get(data, 'text/html')
  if (options.plain) {
    const plain = text || (html ? htmlToText(html) : '')
    if (html || get(data, FRAGMENT_MIME)) notes.push('Pasted without formatting')
    return plainPaste(plain, notes)
  }
  const raw = get(data, FRAGMENT_MIME)
  if (raw) {
    const fragment = parseFragment(raw)
    if (fragment) return { kind: 'fragment', fragment, text, notes }
    notes.push('Ignored unreadable DevDrive clipboard data')
  }
  if (html) {
    const embedded = extractEmbeddedFragment(html)
    if (embedded) return { kind: 'fragment', fragment: embedded, text, notes }
    const clean = sanitizeHtml(html)
    notes.push(...clean.notes)
    const rows = tableRows(clean.html)
    return {
      kind: 'html',
      html: clean.html,
      rows: rows ?? undefined,
      text: text || htmlToText(clean.html),
      notes,
    }
  }
  return plainPaste(text, notes)
}

function plainPaste(text: string, notes: string[]): Paste {
  if (!text) return { kind: 'empty', text: '', notes }
  if (looksTabular(text)) return { kind: 'tsv', rows: parseTsv(text), text, notes }
  return { kind: 'text', text, notes }
}

/** Above this many characters, use readTransferAsync and offer cancellation. */
export const LARGE_PASTE = 1_000_000
/** Refuse pastes above this many characters (the person is told why). */
export const MAX_PASTE = 20_000_000

export class PasteTooLarge extends Error {
  constructor(public size: number) {
    super('This paste is too large (' + Math.round(size / 1e6) + ' MB).')
  }
}

/** Read a paste, parsing large tabular text in chunks. Rejects with AbortError when cancelled. */
export async function readTransferAsync(
  data: Readable | null | undefined,
  options: ReadOptions & { signal?: AbortSignal; onProgress?: (fraction: number) => void } = {},
): Promise<Paste> {
  const text = data ? get(data, 'text/plain') : ''
  const html = data ? get(data, 'text/html') : ''
  const size = Math.max(text.length, html.length)
  if (size > MAX_PASTE) throw new PasteTooLarge(size)
  throwIfAborted(options.signal)
  if (
    size < LARGE_PASTE ||
    (!options.plain && (get(data!, FRAGMENT_MIME) || html)) ||
    !looksTabular(text)
  )
    return readTransfer(data, options)
  const rows = await parseTsvAsync(text, options)
  return { kind: 'tsv', rows, text, notes: options.plain && html ? ['Pasted without formatting'] : [] }
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Paste cancelled', 'AbortError')
}

/* ───────────────────────── HTML ───────────────────────── */

const dropElements: Record<string, string> = {
  script: 'scripts',
  noscript: 'scripts',
  style: 'styles',
  link: 'styles',
  meta: 'metadata',
  base: 'metadata',
  title: 'metadata',
  iframe: 'embedded content',
  frame: 'embedded content',
  frameset: 'embedded content',
  object: 'embedded content',
  embed: 'embedded content',
  applet: 'embedded content',
  svg: 'embedded content',
  math: 'embedded content',
  canvas: 'embedded content',
  audio: 'media',
  video: 'media',
  form: 'form controls',
  input: 'form controls',
  button: 'form controls',
  textarea: 'form controls',
  select: 'form controls',
  template: 'scripts',
}

const keepAttributes = new Set([
  'href',
  'src',
  'alt',
  'title',
  'colspan',
  'rowspan',
  'start',
  'dir',
  'lang',
  'width',
  'height',
  'style',
])
const keepStyles = new Set([
  'font-weight',
  'font-style',
  'text-decoration',
  'text-decoration-line',
  'color',
  'background-color',
  'text-align',
  'vertical-align',
])
const safeImage = /^(https?:|devdrive:|\/|data:image\/(png|jpe?g|gif|webp);base64,)/i

function filterStyle(style: string) {
  const out: string[] = []
  let dropped = false
  for (const part of style.split(';')) {
    const i = part.indexOf(':')
    if (i < 0) continue
    const prop = part.slice(0, i).trim().toLowerCase()
    const value = part.slice(i + 1).trim()
    if (
      keepStyles.has(prop) &&
      !/url\(|expression|javascript:|@import|[<>]/i.test(value) &&
      value.length < 100
    )
      out.push(prop + ': ' + value)
    else dropped = true
  }
  return { style: out.join('; '), dropped }
}

export type Sanitized = { html: string; notes: string[] }

/**
 * Remove scripts, styles, embedded content, event handlers, unsafe URLs and foreign layout styles.
 * Keeps structure (paragraphs, lists, tables, links) and simple inline formatting.
 */
export function sanitizeHtml(html: string): Sanitized {
  if (typeof DOMParser === 'undefined') {
    // No DOM (server): fall back to escaped text, which is always safe.
    return { html: escapeHtml(htmlToText(html)), notes: ['Pasted as plain text'] }
  }
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const removed = new Map<string, number>()
  const count = (what: string) => removed.set(what, (removed.get(what) ?? 0) + 1)
  let handlers = 0,
    links = 0,
    images = 0,
    styles = 0
  const walker = doc.createTreeWalker(doc.body, 0x1 | 0x80) // elements and comments
  const drop: Node[] = []
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === 8) {
      drop.push(n)
      continue
    }
    const el = n as Element
    const tag = el.tagName.toLowerCase()
    if (dropElements[tag]) {
      count(dropElements[tag])
      drop.push(el)
      continue
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on')) {
        handlers++
        el.removeAttribute(attr.name)
      } else if (name === 'style') {
        const f = filterStyle(attr.value)
        if (f.dropped) styles++
        if (f.style) el.setAttribute('style', f.style)
        else el.removeAttribute('style')
      } else if (name === 'href') {
        if (!isSafeLink(attr.value)) {
          links++
          el.removeAttribute('href')
        }
      } else if (name === 'src') {
        if (tag !== 'img' || !safeImage.test(attr.value.trim())) {
          el.removeAttribute('src')
          if (tag === 'img') {
            images++
            drop.push(el)
          }
        }
      } else if (!keepAttributes.has(name)) el.removeAttribute(attr.name)
    }
  }
  for (const n of drop) n.parentNode?.removeChild(n)
  // Styles in <head> are dropped with the head itself; report them too.
  const headStyles = doc.head?.querySelectorAll('style, link[rel~="stylesheet"]').length ?? 0
  for (let i = 0; i < headStyles; i++) count('styles')
  const notes: string[] = []
  for (const [what, n] of removed) notes.push('Removed ' + what + (n > 1 ? ' (' + n + ')' : ''))
  if (handlers) notes.push('Removed event handlers')
  if (links) notes.push('Removed unsafe links')
  if (images) notes.push('Removed images from unsupported sources')
  if (styles) notes.push('Simplified formatting')
  return { html: doc.body.innerHTML, notes }
}

function extractEmbeddedFragment(html: string): Fragment | null {
  if (!html.includes(FRAGMENT_ATTR) || typeof DOMParser === 'undefined') return null
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const raw = doc.querySelector('[' + FRAGMENT_ATTR + ']')?.getAttribute(FRAGMENT_ATTR)
  return raw ? parseFragment(raw) : null
}

/** Plain text from HTML (block elements become line breaks, table cells tabs). */
export function htmlToText(html: string): string {
  if (typeof DOMParser === 'undefined')
    return html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
      .replace(/<\/t[dh]>/gi, '\t')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .trim()
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('script, style').forEach((n) => n.remove())
  const out: string[] = []
  const block = /^(p|div|li|h[1-6]|tr|blockquote|pre|section|article|table|ul|ol)$/
  const walk = (n: Node) => {
    if (n.nodeType === 3) out.push(n.textContent ?? '')
    else if (n.nodeType === 1) {
      const tag = (n as Element).tagName.toLowerCase()
      if (tag === 'br') return void out.push('\n')
      n.childNodes.forEach(walk)
      if (tag === 'td' || tag === 'th') out.push('\t')
      else if (block.test(tag)) out.push('\n')
    }
  }
  walk(doc.body)
  return out
    .join('')
    .replace(/\t\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Cell texts of the first table in (sanitized) HTML, or null. */
export function tableRows(html: string): string[][] | null {
  if (typeof DOMParser === 'undefined' || !/<table/i.test(html)) return null
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const table = doc.querySelector('table')
  if (!table) return null
  return Array.from(table.querySelectorAll('tr')).map((tr) =>
    Array.from(tr.querySelectorAll('td, th')).map((c) => (c.textContent ?? '').trim()),
  )
}

/* ───────────────────────── TSV ───────────────────────── */

/** Tab-separated or multi-line text that maps onto a grid. */
export function looksTabular(text: string) {
  return text.includes('\t')
}

/** Parse TSV as spreadsheets write it: quoted fields may contain tabs, newlines and doubled quotes. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = []
  parseInto(text, 0, text.length, rows)
  return rows
}

function parseInto(
  text: string,
  start: number,
  end: number,
  rows: string[][],
  state = { row: [] as string[] },
) {
  let i = start
  let row = state.row
  while (i < end) {
    let field = ''
    if (text[i] === '"') {
      i++
      while (i < text.length) {
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            field += '"'
            i += 2
          } else {
            i++
            break
          }
        } else field += text[i++]
      }
      // Anything between the closing quote and the separator is kept literally.
      while (i < text.length && text[i] !== '\t' && text[i] !== '\n' && text[i] !== '\r')
        field += text[i++]
    } else {
      while (i < text.length && text[i] !== '\t' && text[i] !== '\n' && text[i] !== '\r')
        field += text[i++]
    }
    row.push(field)
    if (text[i] === '\t') {
      i++
      if (i >= text.length) row.push('')
      continue
    }
    if (text[i] === '\r') i++
    if (text[i] === '\n') i++
    rows.push(row)
    row = []
  }
  state.row = row
  return i
}

/** Serialize rows as TSV, quoting fields that contain tabs, newlines or quotes. */
export function toTsv(rows: readonly (readonly string[])[]) {
  return rows
    .map((r) => r.map((v) => (/[\t\n\r"]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v)).join('\t'))
    .join('\n')
}

/** Parse large TSV in chunks, yielding to the event loop; rejects with AbortError when cancelled. */
export async function parseTsvAsync(
  text: string,
  options: { signal?: AbortSignal; onProgress?: (fraction: number) => void; chunk?: number } = {},
): Promise<string[][]> {
  const rows: string[][] = []
  const chunk = options.chunk ?? 200_000
  const state = { row: [] as string[] }
  let i = 0
  while (i < text.length) {
    throwIfAborted(options.signal)
    // Advance to the end of a line near the chunk boundary so quoted fields are not split.
    let end = Math.min(text.length, i + chunk)
    if (end < text.length) {
      const nl = text.indexOf('\n', end)
      end = nl < 0 ? text.length : nl + 1
    }
    i = parseInto(text, i, end, rows, state)
    options.onProgress?.(Math.min(1, i / text.length))
    await new Promise((r) => setTimeout(r, 0))
  }
  throwIfAborted(options.signal)
  return rows
}

/** One sentence describing what a paste changed, or null when nothing notable happened. */
export function describePaste(p: Paste): string | null {
  if (!p.notes.length) return null
  return p.notes.join('. ') + '.'
}
