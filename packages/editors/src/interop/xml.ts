// Minimal, safe XML tokenizer and serializer for Office Open XML parts, plus OPC package helpers
// (relationships, content types, part paths).
//
// Safety: document type declarations and entity declarations are rejected outright, so there is no
// entity expansion and no external entity resolution. Only the five predefined entities and numeric
// character references are decoded. Depth, node and attribute counts are bounded and long parses check
// the shared time budget. No DOMParser, so it runs the same in browsers, Electron and Node tests.
//
// Namespace prefixes are canonicalized: an element in the WordprocessingML namespace is always named
// `w:…` whatever prefix the producer chose, SpreadsheetML elements are unprefixed, and so on. Strict
// (ISO) OOXML namespaces map to the same prefixes as transitional ones.
import { Budget, ConversionError, DEFAULT_LIMITS, isActivePart, isMacroPart } from './limits'
import type { ReportBuilder } from './report'
import type { ZipReader } from './zip'

export type XmlElement = { name: string; attrs: Record<string, string>; children: XmlNode[] }
export type XmlNode = XmlElement | string

const T = 'http://schemas.openxmlformats.org/'
const S = 'http://purl.oclc.org/ooxml/'
/** Namespace URI → canonical prefix ('' for unprefixed). */
export const CANONICAL: Record<string, string> = {
  [T + 'wordprocessingml/2006/main']: 'w',
  [S + 'wordprocessingml/main']: 'w',
  [T + 'officeDocument/2006/relationships']: 'r',
  [S + 'officeDocument/relationships']: 'r',
  [T + 'drawingml/2006/main']: 'a',
  [S + 'drawingml/main']: 'a',
  [T + 'presentationml/2006/main']: 'p',
  [S + 'presentationml/main']: 'p',
  [T + 'spreadsheetml/2006/main']: '',
  [S + 'spreadsheetml/main']: '',
  [T + 'drawingml/2006/chart']: 'c',
  [S + 'drawingml/chart']: 'c',
  [T + 'drawingml/2006/wordprocessingDrawing']: 'wp',
  [S + 'drawingml/wordprocessingDrawing']: 'wp',
  [T + 'drawingml/2006/picture']: 'pic',
  [S + 'drawingml/picture']: 'pic',
  [T + 'drawingml/2006/spreadsheetDrawing']: 'xdr',
  [S + 'drawingml/spreadsheetDrawing']: 'xdr',
  [T + 'drawingml/2006/diagram']: 'dgm',
  [T + 'markup-compatibility/2006']: 'mc',
  [T + 'package/2006/relationships']: '',
  [T + 'package/2006/content-types']: '',
  'urn:schemas-microsoft-com:vml': 'v',
  'urn:schemas-microsoft-com:office:office': 'o',
  'http://schemas.microsoft.com/office/powerpoint/2010/main': 'p14',
  'http://schemas.microsoft.com/office/word/2010/wordml': 'w14',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape': 'wps',
}
const XML_NS = 'http://www.w3.org/XML/1998/namespace'

export type ParseOptions = { budget?: Budget }

const PREDEFINED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

function validCodePoint(c: number) {
  return (
    c === 0x9 ||
    c === 0xa ||
    c === 0xd ||
    (c >= 0x20 && c <= 0xd7ff) ||
    (c >= 0xe000 && c <= 0xfffd) ||
    (c >= 0x10000 && c <= 0x10ffff)
  )
}

/** Decode predefined entities and numeric references. Unknown named entities are an error. */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{0,30});/g, (_, e: string) => {
    if (e[0] === '#') {
      const c = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return validCodePoint(c) ? String.fromCodePoint(c) : '\ufffd'
    }
    const v = PREDEFINED[e]
    if (v === undefined)
      throw new ConversionError('xml-syntax', 'The file uses an undeclared XML entity.')
    return v
  })
}

const NAME_CHAR = /[^\s/>=]/
/** Text in these elements is significant even when it is only whitespace. */
const KEEP_SPACE = new Set(['w:t', 'w:delText', 'w:instrText', 'a:t', 't', 'v', 'f', 'c:v'])

/**
 * Parse an XML document into a tree. Throws ConversionError for DOCTYPE/ENTITY declarations, syntax
 * errors and limit violations.
 */
export function parseXml(text: string, options: ParseOptions = {}): XmlElement {
  const budget = options.budget
  const limits = budget?.limits ?? DEFAULT_LIMITS
  const len = text.length
  let i = 0,
    nodes = 0,
    root: XmlElement | null = null
  type Frame = { el: XmlElement; raw: string; scope: Map<string, string> }
  const stack: Frame[] = []
  const syntax = (why: string) =>
    new ConversionError('xml-syntax', 'The file contains malformed XML (' + why + ').')
  const count = () => {
    if (++nodes > limits.xmlNodes)
      throw new ConversionError('xml-nodes', 'A part of the file is too large to convert safely.')
    budget?.check()
  }
  const resolve = (qname: string, scope: Map<string, string>, isAttr: boolean): string => {
    const colon = qname.indexOf(':')
    if (colon < 0) {
      if (isAttr) return qname
      const uri = scope.get('')
      if (uri === undefined) return qname
      const c = CANONICAL[uri]
      return c === undefined ? qname : c ? c + ':' + qname : qname
    }
    const prefix = qname.slice(0, colon),
      local = qname.slice(colon + 1)
    if (prefix === 'xml') return qname
    const uri = scope.get(prefix)
    if (uri === undefined) return qname
    if (uri === XML_NS) return 'xml:' + local
    const c = CANONICAL[uri]
    return c === undefined ? qname : c ? c + ':' + local : local
  }

  while (i < len) {
    const lt = text.indexOf('<', i)
    if (lt !== i) {
      const end = lt < 0 ? len : lt
      const top = stack[stack.length - 1]
      if (top) {
        const raw = text.slice(i, end)
        if (raw.trim() || KEEP_SPACE.has(top.el.name)) {
          count()
          top.el.children.push(decodeEntities(raw))
        }
      } else if (text.slice(i, end).trim()) throw syntax('text outside the root element')
      i = end
      continue
    }
    const next = text[i + 1]
    if (next === '?') {
      const e = text.indexOf('?>', i + 2)
      if (e < 0) throw syntax('unterminated declaration')
      i = e + 2
      continue
    }
    if (next === '!') {
      if (text.startsWith('<!--', i)) {
        const e = text.indexOf('-->', i + 4)
        if (e < 0) throw syntax('unterminated comment')
        i = e + 3
        continue
      }
      if (text.startsWith('<![CDATA[', i)) {
        const e = text.indexOf(']]>', i + 9)
        if (e < 0) throw syntax('unterminated CDATA')
        const top = stack[stack.length - 1]
        if (!top) throw syntax('CDATA outside the root element')
        count()
        top.el.children.push(text.slice(i + 9, e))
        i = e + 3
        continue
      }
      // <!DOCTYPE, <!ENTITY, <!ELEMENT, ... are never accepted.
      throw new ConversionError(
        'xml-dtd',
        'The file contains XML document type or entity declarations, which are not allowed.',
      )
    }
    if (next === '/') {
      const e = text.indexOf('>', i + 2)
      if (e < 0) throw syntax('unterminated end tag')
      const name = text.slice(i + 2, e).trim()
      const top = stack.pop()
      if (!top || top.raw !== name) throw syntax('mismatched end tag')
      i = e + 1
      continue
    }
    // Start tag.
    let j = i + 1
    while (j < len && NAME_CHAR.test(text[j])) j++
    const raw = text.slice(i + 1, j)
    if (!raw) throw syntax('empty tag name')
    const rawAttrs: [string, string][] = []
    let selfClosing = false
    for (;;) {
      while (j < len && /\s/.test(text[j])) j++
      if (j >= len) throw syntax('unterminated tag')
      if (text[j] === '>') {
        j++
        break
      }
      if (text[j] === '/' && text[j + 1] === '>') {
        selfClosing = true
        j += 2
        break
      }
      const a = j
      while (j < len && NAME_CHAR.test(text[j])) j++
      const an = text.slice(a, j)
      if (!an) throw syntax('bad attribute')
      while (j < len && /\s/.test(text[j])) j++
      if (text[j] !== '=') throw syntax('attribute without value')
      j++
      while (j < len && /\s/.test(text[j])) j++
      const q = text[j]
      if (q !== '"' && q !== "'") throw syntax('unquoted attribute')
      const close = text.indexOf(q, j + 1)
      if (close < 0) throw syntax('unterminated attribute')
      const value = text.slice(j + 1, close)
      if (value.includes('<')) throw syntax('"<" in attribute')
      rawAttrs.push([an, decodeEntities(value)])
      j = close + 1
      if (rawAttrs.length > limits.xmlAttrs)
        throw new ConversionError('xml-nodes', 'An element in the file has too many attributes.')
    }
    const parentScope = stack[stack.length - 1]?.scope ?? new Map<string, string>()
    let scope = parentScope
    for (const [n, v] of rawAttrs)
      if (n === 'xmlns' || n.startsWith('xmlns:')) {
        if (scope === parentScope) scope = new Map(parentScope)
        scope.set(n === 'xmlns' ? '' : n.slice(6), v)
      }
    const attrs: Record<string, string> = {}
    for (const [n, v] of rawAttrs) {
      if (n === 'xmlns' || n.startsWith('xmlns:')) continue
      const key = resolve(n, scope, true)
      if (Object.prototype.hasOwnProperty.call(attrs, key)) throw syntax('duplicate attribute')
      attrs[key] = v
    }
    const el: XmlElement = { name: resolve(raw, scope, false), attrs, children: [] }
    count()
    const parent = stack[stack.length - 1]
    if (parent) parent.el.children.push(el)
    else if (root) throw syntax('more than one root element')
    else root = el
    if (!selfClosing) {
      stack.push({ el, raw, scope })
      if (stack.length > limits.xmlDepth)
        throw new ConversionError(
          'xml-depth',
          'A part of the file is nested too deeply to convert safely.',
        )
    }
    i = j
  }
  if (stack.length) throw syntax('unclosed element')
  if (!root) throw syntax('no root element')
  return root
}

/* ───────────────────────── Tree helpers ───────────────────────── */

/**
 * Child elements, with markup-compatibility blocks resolved: an `mc:AlternateContent` contributes the
 * children of its `mc:Fallback` (the branch meant for consumers that do not understand the extension),
 * or of its first `mc:Choice` when there is no fallback.
 */
export function kids(el: XmlElement | undefined | null, name?: string): XmlElement[] {
  const out: XmlElement[] = []
  if (!el) return out
  for (const c of el.children) {
    if (typeof c === 'string') continue
    if (c.name === 'mc:AlternateContent') {
      const branch =
        c.children.find((x): x is XmlElement => typeof x !== 'string' && x.name === 'mc:Fallback') ??
        c.children.find((x): x is XmlElement => typeof x !== 'string' && x.name === 'mc:Choice')
      for (const k of kids(branch)) if (!name || k.name === name) out.push(k)
      continue
    }
    if (!name || c.name === name) out.push(c)
  }
  return out
}
export const child = (el: XmlElement | undefined | null, name: string): XmlElement | undefined =>
  kids(el).find((k) => k.name === name)
/** Descend through a chain of child names. */
export function path(el: XmlElement | undefined | null, ...names: string[]): XmlElement | undefined {
  let cur: XmlElement | undefined = el ?? undefined
  for (const n of names) {
    cur = child(cur, n)
    if (!cur) return undefined
  }
  return cur
}
/** All descendant elements with `name` (document order). */
export function descendants(el: XmlElement | undefined | null, name: string): XmlElement[] {
  const out: XmlElement[] = []
  if (!el) return out
  const stack: XmlElement[] = [el]
  const order: XmlElement[] = []
  while (stack.length) {
    const cur = stack.pop()!
    order.push(cur)
    const ks = kids(cur)
    for (let i = ks.length - 1; i >= 0; i--) stack.push(ks[i])
  }
  for (const e of order) if (e !== el && e.name === name) out.push(e)
  return out
}
/** Concatenated text of an element and its descendants. */
export function textOf(el: XmlElement | undefined | null): string {
  if (!el) return ''
  let s = ''
  for (const c of el.children) s += typeof c === 'string' ? c : textOf(c)
  return s
}
export const attr = (el: XmlElement | undefined | null, name: string) => el?.attrs[name]
export function numAttr(el: XmlElement | undefined | null, name: string): number | undefined {
  const v = el?.attrs[name]
  if (v === undefined || v === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}
/** OOXML on/off value: absent element → undefined, present without val or with a true value → true. */
export function onOff(el: XmlElement | undefined | null, valAttr = 'w:val'): boolean | undefined {
  if (!el) return undefined
  const v = el.attrs[valAttr] ?? el.attrs.val
  return v === undefined || !['0', 'false', 'off', 'none'].includes(v.toLowerCase())
}

/* ───────────────────────── Serializer ───────────────────────── */

const INVALID_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g
/** Escape text or attribute content, dropping characters XML cannot carry. */
export function esc(s: string | number): string {
  return String(s)
    .replace(INVALID_XML, '')
    .replace(/[&<>"]/g, (c) =>
      c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;',
    )
}
export type Attrs = Record<string, string | number | boolean | null | undefined>
type Children = string | null | undefined | false | Children[]
function flat(c: Children): string {
  if (!c) return ''
  if (Array.isArray(c)) return c.map(flat).join('')
  return c
}
/**
 * Serialize one element. Attribute values are escaped; children are already-serialized XML (use
 * `esc()` for text). Undefined/null/false attributes and children are skipped.
 */
export function el(name: string, attrs?: Attrs | null, ...children: Children[]): string {
  let s = '<' + name
  if (attrs)
    for (const [k, v] of Object.entries(attrs))
      if (v !== undefined && v !== null && v !== false)
        s += ' ' + k + '="' + esc(v === true ? '1' : v) + '"'
  const body = flat(children)
  return body ? s + '>' + body + '</' + name + '>' : s + '/>'
}
/** Text element preserving whitespace (w:t, a:t and so on). */
export const textEl = (name: string, text: string) =>
  el(name, /^\s|\s$|\s\s/.test(text) ? { 'xml:space': 'preserve' } : null, esc(text) || '')
export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
export const xmlDoc = (root: string) => XML_HEAD + root

/* ───────────────────────── OPC package helpers ───────────────────────── */

export const NS_URI = {
  w: T + 'wordprocessingml/2006/main',
  r: T + 'officeDocument/2006/relationships',
  a: T + 'drawingml/2006/main',
  p: T + 'presentationml/2006/main',
  x: T + 'spreadsheetml/2006/main',
  c: T + 'drawingml/2006/chart',
  xdr: T + 'drawingml/2006/spreadsheetDrawing',
  pkgRels: T + 'package/2006/relationships',
  types: T + 'package/2006/content-types',
  mc: T + 'markup-compatibility/2006',
  p14: 'http://schemas.microsoft.com/office/powerpoint/2010/main',
}
const REL = T + 'officeDocument/2006/relationships/'
export const REL_TYPE = {
  officeDocument: REL + 'officeDocument',
  styles: REL + 'styles',
  numbering: REL + 'numbering',
  settings: REL + 'settings',
  header: REL + 'header',
  footer: REL + 'footer',
  hyperlink: REL + 'hyperlink',
  image: REL + 'image',
  theme: REL + 'theme',
  worksheet: REL + 'worksheet',
  sharedStrings: REL + 'sharedStrings',
  comments: REL + 'comments',
  vmlDrawing: REL + 'vmlDrawing',
  drawing: REL + 'drawing',
  chart: REL + 'chart',
  slide: REL + 'slide',
  slideLayout: REL + 'slideLayout',
  slideMaster: REL + 'slideMaster',
  notesSlide: REL + 'notesSlide',
  notesMaster: REL + 'notesMaster',
  presProps: REL + 'presProps',
  viewProps: REL + 'viewProps',
  tableStyles: REL + 'tableStyles',
  coreProps: T + 'package/2006/relationships/metadata/core-properties',
  extProps: REL + 'extended-properties',
}

export type Rel = { id: string; type: string; target: string; external: boolean }

/** Last path segment of a relationship type URI (works for transitional and strict). */
export const relKind = (type: string) => type.slice(type.lastIndexOf('/') + 1)

/** `word/document.xml` → `word/_rels/document.xml.rels`; '' (package) → `_rels/.rels`. */
export function relsPath(part: string) {
  const slash = part.lastIndexOf('/')
  return part.slice(0, slash + 1) + '_rels/' + part.slice(slash + 1) + '.rels'
}

/** Resolve a relationship target relative to its source part. Returns null when it escapes the package. */
export function resolvePart(source: string, target: string): string | null {
  let t = target.split('#')[0]
  try {
    t = decodeURIComponent(t)
  } catch {
    /* keep as-is */
  }
  const base = t.startsWith('/') ? [] : source.split('/').slice(0, -1)
  for (const seg of t.replace(/^\//, '').split('/')) {
    if (seg === '..') {
      if (!base.length) return null
      base.pop()
    } else if (seg && seg !== '.') base.push(seg)
  }
  return base.join('/')
}

/** Parse a .rels part. Internal targets are resolved to package part names. */
export function parseRels(xml: string | null, source: string, budget?: Budget): Map<string, Rel> {
  const out = new Map<string, Rel>()
  if (!xml) return out
  const root = parseXml(xml, { budget })
  for (const r of kids(root, 'Relationship')) {
    const id = r.attrs.Id,
      type = r.attrs.Type ?? '',
      target = r.attrs.Target ?? ''
    if (!id) continue
    const external = (r.attrs.TargetMode ?? '').toLowerCase() === 'external'
    const resolved = external ? target : resolvePart(source, target)
    if (resolved === null) continue
    out.set(id, { id, type, target: resolved, external })
  }
  return out
}

export function relsXml(rels: { id: string; type: string; target: string; external?: boolean }[]) {
  return xmlDoc(
    el(
      'Relationships',
      { xmlns: NS_URI.pkgRels },
      rels.map((r) =>
        el('Relationship', {
          Id: r.id,
          Type: r.type,
          Target: r.target,
          TargetMode: r.external ? 'External' : undefined,
        }),
      ),
    ),
  )
}

export function contentTypesXml(
  overrides: Record<string, string>,
  defaults: Record<string, string> = {},
) {
  const d: Record<string, string> = {
    rels: 'application/vnd.openxmlformats-package.relationships+xml',
    xml: 'application/xml',
    ...defaults,
  }
  return xmlDoc(
    el(
      'Types',
      { xmlns: NS_URI.types },
      Object.entries(d).map(([ext, type]) => el('Default', { Extension: ext, ContentType: type })),
      Object.entries(overrides).map(([part, type]) =>
        el('Override', { PartName: '/' + part, ContentType: type }),
      ),
    ),
  )
}

/** Minimal core properties part (title only; no author or timestamps are written). */
export function corePropsXml(title = '') {
  return xmlDoc(
    el(
      'cp:coreProperties',
      {
        'xmlns:cp': T + 'package/2006/metadata/core-properties',
        'xmlns:dc': 'http://purl.org/dc/elements/1.1/',
        'xmlns:dcterms': 'http://purl.org/dc/terms/',
        'xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
      },
      title ? el('dc:title', null, esc(title)) : '',
    ),
  )
}
export const CORE_TYPE = 'application/vnd.openxmlformats-package.core-properties+xml'

/* ───────────────────────── Colors ───────────────────────── */

/** Normalize an OOXML hex color (RRGGBB or AARRGGBB) to #rrggbb, or undefined. */
export function hexColor(v: string | undefined | null): string | undefined {
  if (!v) return undefined
  const s = v.trim()
  if (/^[0-9a-f]{6}$/i.test(s)) return '#' + s.toLowerCase()
  if (/^[0-9a-f]{8}$/i.test(s)) return '#' + s.slice(2).toLowerCase()
  return undefined
}
/** #rrggbb → RRGGBB (alpha dropped). */
export const ooxmlColor = (c: string) => c.replace('#', '').slice(0, 6).toUpperCase()

/** Apply DrawingML/SpreadsheetML lightness adjustments to a #rrggbb color. */
export function adjustColor(
  hex: string,
  mods: { tint?: number; shade?: number; lumMod?: number; lumOff?: number; xlTint?: number },
): string {
  let [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b)
  let h = 0,
    s = 0,
    l = (max + min) / 2
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
    h /= 6
  }
  if (mods.lumMod !== undefined) l *= mods.lumMod
  if (mods.lumOff !== undefined) l += mods.lumOff
  if (mods.xlTint !== undefined)
    l = mods.xlTint < 0 ? l * (1 + mods.xlTint) : l * (1 - mods.xlTint) + mods.xlTint
  if (mods.tint !== undefined) l = l * mods.tint + (1 - mods.tint)
  if (mods.shade !== undefined) l *= mods.shade
  l = Math.min(1, Math.max(0, l))
  const hue = (p: number, q: number, t: number) => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  if (s === 0) r = g = b = l
  else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s,
      p = 2 * l - q
    r = hue(p, q, h + 1 / 3)
    g = hue(p, q, h)
    b = hue(p, q, h - 1 / 3)
  }
  return (
    '#' +
    [r, g, b]
      .map((x) =>
        Math.round(x * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}

/** Theme color scheme from a DrawingML theme part: dk1, lt1, dk2, lt2, accent1–6, hlink, folHlink. */
export function themeColors(theme: XmlElement | null | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  const scheme = path(theme, 'a:themeElements', 'a:clrScheme')
  for (const c of kids(scheme)) {
    const key = c.name.replace(/^a:/, '')
    const srgb = child(c, 'a:srgbClr'),
      sys = child(c, 'a:sysClr')
    const v = hexColor(srgb?.attrs.val) ?? hexColor(sys?.attrs.lastClr)
    if (v) out[key] = v
  }
  return out
}
/** Major (heading) and minor (body) Latin theme fonts. */
export function themeFonts(theme: XmlElement | null | undefined) {
  const fs = path(theme, 'a:themeElements', 'a:fontScheme')
  return {
    major: path(fs, 'a:majorFont', 'a:latin')?.attrs.typeface || undefined,
    minor: path(fs, 'a:minorFont', 'a:latin')?.attrs.typeface || undefined,
  }
}
/** First family of a CSS font stack: `Geist, system-ui, sans-serif` → `Geist`. */
export const firstFont = (stack: string | undefined) =>
  stack
    ? stack
        .split(',')[0]
        .trim()
        .replace(/^["']|["']$/g, '')
    : undefined

/* ───────────────────────── Package access ───────────────────────── */

/** Read access to an OPC package with parsed-part and relationship caches. */
export class OpcPackage {
  private relCache = new Map<string, Promise<Map<string, Rel>>>()
  constructor(
    readonly zip: ZipReader,
    readonly budget: Budget,
  ) {}
  has(part: string) {
    return this.zip.has(part)
  }
  async xml(part: string | null | undefined): Promise<XmlElement | null> {
    if (!part) return null
    const text = await this.zip.text(part)
    return text === null ? null : parseXml(text, { budget: this.budget })
  }
  rels(part: string): Promise<Map<string, Rel>> {
    let r = this.relCache.get(part)
    if (!r) {
      r = this.zip.text(relsPath(part)).then((t) => parseRels(t, part, this.budget))
      this.relCache.set(part, r)
    }
    return r
  }
  /** First internal relationship of a kind (`officeDocument`, `styles`, ...) from `part`. */
  async related(part: string, kind: string): Promise<string | undefined> {
    for (const r of (await this.rels(part)).values())
      if (!r.external && relKind(r.type) === kind) return r.target
  }
  /** The main document part named by the package relationships. */
  async main(): Promise<string | undefined> {
    for (const r of (await this.rels('')).values())
      if (!r.external && relKind(r.type) === 'officeDocument') return r.target
  }
}

/**
 * Inventory package-level content that is never converted: macros, active embedded content, digital
 * signatures and external resources (reported, never fetched). Hyperlinks are handled per format.
 */
export async function scanPackage(pkg: OpcPackage, report: ReportBuilder) {
  let macros = 0,
    active = 0,
    ole = 0,
    signatures = 0,
    external = 0,
    custom = 0
  const relParts: string[] = []
  for (const name of pkg.zip.names()) {
    if (isMacroPart(name)) macros++
    else if (/(^|\/)activeX\//i.test(name) && !name.endsWith('.rels')) active++
    else if (isActivePart(name)) ole++
    else if (/^_xmlsignatures\//i.test(name) && !name.endsWith('.rels')) signatures++
    else if (/^customXml\/item\d+\.xml$/i.test(name)) custom++
    if (name.endsWith('.rels')) relParts.push(name)
  }
  for (const r of relParts) {
    const source = r.replace(/_rels\/([^/]*)\.rels$/, '$1')
    const rels = parseRels(await pkg.zip.text(r), source, pkg.budget)
    for (const rel of rels.values()) if (rel.external && relKind(rel.type) !== 'hyperlink') external++
  }
  if (macros)
    report.unsupported('Macros', macros, 'Ignored and never run. The original upload keeps them.')
  if (active) report.unsupported('ActiveX controls', active, 'Ignored and never run.')
  if (ole) report.unsupported('Embedded objects (OLE)', ole, 'Not converted and never opened.')
  if (signatures)
    report.unsupported('Digital signatures', signatures, 'Not carried into the converted copy.')
  if (custom) report.unsupported('Custom XML data', custom, 'Not converted.')
  if (external)
    report.unsupported(
      'External resources',
      external,
      'Linked files and data outside the file were not fetched.',
    )
}
