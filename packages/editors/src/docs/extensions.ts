// Tiptap/ProseMirror schema for Docs: StarterKit plus the custom nodes and marks Docs needs
// (title/subtitle, paragraph formatting, text style, highlight, sub/superscript, page and section
// breaks, images with captions, contents, footnotes, bookmarks, cross-references, citations and
// suggestion marks), stable block IDs, and keyboard behavior for indents and tabs.
import { Extension, Mark, Node, mergeAttributes, type AnyExtension, type Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { Placeholder, Selection as KeepSelection } from '@tiptap/extensions'
import { Markdown } from '@tiptap/markdown'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Mapping } from '@tiptap/pm/transform'
import type { Node as PMNode } from '@tiptap/pm/model'
import { blockTypesWithId } from '../model/blocks'
import { freshIds, ID_PATTERN } from '../model/ids'
import { isSafeLink } from '../model/richtext'

/* ───────────────────────── Shared value helpers ───────────────────────── */

export const TEXTBLOCKS = ['paragraph', 'heading', 'title', 'subtitle'] as const
export const FONTS = [
  { value: '', label: 'Default' },
  { value: 'Arial', label: 'Arial' },
  { value: 'Georgia', label: 'Georgia' },
  { value: 'Times New Roman', label: 'Times New Roman' },
  { value: 'Garamond', label: 'Garamond' },
  { value: 'Verdana', label: 'Verdana' },
  { value: 'Trebuchet MS', label: 'Trebuchet MS' },
  { value: 'Courier New', label: 'Courier New' },
  { value: 'Geist Mono', label: 'Geist Mono' },
]
export const FONT_SIZES = [8, 9, 10, 11, 12, 14, 18, 24, 30, 36, 48, 60, 72, 96]
/** 1 pt in CSS pixels at 100% zoom. */
export const PT = 96 / 72

/** Normalizes a CSS color to #rrggbb, or null when it is not a plain color (prevents CSS injection). */
export function toHex(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const v = value.trim().toLowerCase()
  let m = /^#([0-9a-f]{3})$/.exec(v)
  if (m)
    return (
      '#' +
      m[1]
        .split('')
        .map((c) => c + c)
        .join('')
    )
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(v)
  if (m) return m[2] === '00' ? null : '#' + m[1]
  m = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(v)
  if (m) {
    if (m[4] !== undefined && parseFloat(m[4]) === 0) return null
    return '#' + [m[1], m[2], m[3]].map((n) => Math.min(255, +n).toString(16).padStart(2, '0')).join('')
  }
  const named: Record<string, string> = {
    black: '#000000',
    white: '#ffffff',
    red: '#ff0000',
    blue: '#0000ff',
    green: '#008000',
    yellow: '#ffff00',
    gray: '#808080',
    grey: '#808080',
    orange: '#ffa500',
    purple: '#800080',
  }
  return named[v] ?? null
}

/** Relative luminance 0..1 of a #rrggbb color. */
export function luminance(hex: string) {
  const n = parseInt(hex.slice(1, 7), 16)
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
}

/** A font family from the supported list (first family of a CSS list), or null. */
export function knownFont(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const first = value
    .split(',')[0]
    .trim()
    .replace(/^['"]|['"]$/g, '')
  return FONTS.find((f) => f.value && f.value.toLowerCase() === first.toLowerCase())?.value ?? null
}

/** Font size in points from a CSS length, or null. */
export function toPoints(value: unknown): number | null {
  if (typeof value === 'number') return value > 0 && value <= 400 ? value : null
  if (typeof value !== 'string') return null
  const m = /^([\d.]+)(pt|px)?$/.exec(value.trim())
  if (!m) return null
  const n = m[2] === 'px' ? parseFloat(m[1]) / PT : parseFloat(m[1])
  return n >= 1 && n <= 400 ? Math.round(n * 2) / 2 : null
}

const num = (v: unknown, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null

/* ───────────────────────── Block IDs ───────────────────────── */

export const blockIdKey = new PluginKey('blockIds')

function validId(v: unknown): v is string {
  return typeof v === 'string' && ID_PATTERN.test(v)
}

/**
 * Positions of blocks that need a fresh ID: those without one and every duplicate except the
 * occurrence that corresponds to the original block (found by mapping its old position), so copies,
 * splits and pastes get new IDs while the source keeps its own.
 */
export function blockIdFixes(doc: PMNode, before?: { doc: PMNode; mapping: Mapping }) {
  const seen = new Map<string, number[]>()
  const fixes: number[] = []
  doc.descendants((node, pos) => {
    if (!blockTypesWithId.has(node.type.name) || !('id' in node.type.spec.attrs!)) return
    const id = node.attrs.id
    if (!validId(id)) fixes.push(pos)
    else {
      const list = seen.get(id)
      if (list) list.push(pos)
      else seen.set(id, [pos])
    }
  })
  const dupes = [...seen].filter(([, l]) => l.length > 1)
  if (dupes.length) {
    const old = new Map<string, number>()
    if (before) {
      const wanted = new Set(dupes.map(([id]) => id))
      before.doc.descendants((node, pos) => {
        if (wanted.has(node.attrs?.id) && !old.has(node.attrs.id)) old.set(node.attrs.id, pos)
      })
    }
    for (const [id, list] of dupes) {
      const was = old.get(id)
      const mapped = was === undefined || !before ? undefined : before.mapping.map(was, 1)
      const keep = list.includes(mapped as number) ? mapped : list[0]
      for (const p of list) if (p !== keep) fixes.push(p)
    }
  }
  if (!fixes.length) return []
  const out: { pos: number; id: string }[] = []
  const pending: number[] = []
  const inverse = before?.mapping.invert()
  for (const pos of fixes.sort((a, b) => a - b)) {
    // A block whose type changed in place (heading → paragraph) keeps the ID it had before.
    let reused: string | undefined
    if (before && inverse && !validId(doc.nodeAt(pos)?.attrs.id)) {
      const old = before.doc.nodeAt(inverse.map(pos, 1))
      const id = old?.attrs?.id
      if (old?.isBlock && validId(id) && !seen.has(id)) reused = id
    }
    if (reused) {
      seen.set(reused, [pos])
      out.push({ pos, id: reused })
    } else pending.push(pos)
  }
  const ids = freshIds(pending.length, seen.keys(), 'b')
  pending.forEach((pos, i) => out.push({ pos, id: ids[i] }))
  return out.sort((a, b) => a.pos - b.pos)
}

/** Add attribute steps for missing/duplicate block IDs to `tr`. Returns true when anything changed. */
export function fixBlockIds(tr: Transaction, before?: { doc: PMNode; mapping: Mapping }) {
  const fixes = blockIdFixes(tr.doc, before)
  for (const f of fixes) tr.setNodeAttribute(f.pos, 'id', f.id)
  if (fixes.length) tr.setMeta(blockIdKey, true)
  return fixes.length > 0
}

export const BlockIds = Extension.create({
  name: 'blockIds',
  addGlobalAttributes() {
    return [
      {
        types: [...blockTypesWithId],
        attributes: {
          id: {
            default: null,
            keepOnSplit: false,
            parseHTML: (el) => {
              const v = el.getAttribute('data-id')
              return validId(v) ? v : null
            },
            renderHTML: (a) => (a.id ? { 'data-id': a.id } : {}),
          },
          suggestion: {
            default: null,
            keepOnSplit: false,
            parseHTML: () => null,
            renderHTML: (a) => {
              const s = a.suggestion as { type?: string; id?: string } | null
              return s && typeof s.type === 'string'
                ? { 'data-suggested': s.type, 'data-suggestion': s.id ?? '' }
                : {}
            },
          },
        },
      },
    ]
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: blockIdKey,
        appendTransaction(trs, oldState, newState) {
          if (!trs.some((t) => t.docChanged)) return null
          const mapping = new Mapping()
          for (const t of trs) mapping.appendMapping(t.mapping)
          const tr = newState.tr
          if (!fixBlockIds(tr, { doc: oldState.doc, mapping })) return null
          return tr.setMeta(
            'addToHistory',
            trs.every((t) => t.getMeta('addToHistory') !== false),
          )
        },
      }),
    ]
  },
})

/* ───────────────────────── Paragraph formatting ───────────────────────── */

export type ParagraphAttrs = {
  textAlign: 'left' | 'center' | 'right' | 'justify' | null
  lineHeight: number | null
  spaceBefore: number | null
  spaceAfter: number | null
  indent: number | null
  indentRight: number | null
  firstLineIndent: number | null
  tabStops: number[] | null
}

export const ParagraphFormat = Extension.create({
  name: 'paragraphFormat',
  addGlobalAttributes() {
    const style = (css: string) => ({ style: css })
    return [
      {
        types: [...TEXTBLOCKS],
        attributes: {
          textAlign: {
            default: null,
            parseHTML: (el) => {
              const v = el.style.textAlign
              return ['left', 'center', 'right', 'justify'].includes(v) && v !== 'left' ? v : null
            },
            renderHTML: (a) => (a.textAlign ? style('text-align: ' + a.textAlign) : {}),
          },
          lineHeight: {
            default: null,
            parseHTML: (el) => {
              const v = parseFloat(el.style.lineHeight)
              return /^[\d.]+$/.test(el.style.lineHeight) ? num(v, 0.5, 5) : null
            },
            renderHTML: (a) => (a.lineHeight ? style('line-height: ' + num(a.lineHeight, 0.5, 5)) : {}),
          },
          spaceBefore: {
            default: null,
            parseHTML: () => null,
            renderHTML: (a) =>
              a.spaceBefore !== null ? style('padding-top: ' + num(a.spaceBefore, 0, 500) + 'pt') : {},
          },
          spaceAfter: {
            default: null,
            parseHTML: () => null,
            renderHTML: (a) =>
              a.spaceAfter !== null ? style('padding-bottom: ' + num(a.spaceAfter, 0, 500) + 'pt') : {},
          },
          indent: {
            default: null,
            parseHTML: (el) => {
              const v = toPoints(el.style.marginLeft)
              return v && v > 0 ? Math.round(v) : null
            },
            renderHTML: (a) => (a.indent ? style('margin-left: ' + num(a.indent, 0, 1000) + 'pt') : {}),
          },
          indentRight: {
            default: null,
            parseHTML: () => null,
            renderHTML: (a) =>
              a.indentRight ? style('margin-right: ' + num(a.indentRight, 0, 1000) + 'pt') : {},
          },
          firstLineIndent: {
            default: null,
            parseHTML: () => null,
            renderHTML: (a) =>
              a.firstLineIndent
                ? style('text-indent: ' + num(a.firstLineIndent, -1000, 1000) + 'pt')
                : {},
          },
          tabStops: {
            default: null,
            parseHTML: () => null,
            renderHTML: (a) =>
              Array.isArray(a.tabStops) && a.tabStops.length
                ? { 'data-tabs': a.tabStops.join(' ') }
                : {},
          },
        },
      },
    ]
  },
})

/* ───────────────────────── Marks ───────────────────────── */

export const TextStyle = Mark.create({
  name: 'textStyle',
  priority: 101,
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (el) => toHex(el.style.color),
        renderHTML: (a) => (toHex(a.color) ? { style: 'color: ' + toHex(a.color) } : {}),
      },
      fontFamily: {
        default: null,
        parseHTML: (el) => knownFont(el.style.fontFamily),
        renderHTML: (a) =>
          knownFont(a.fontFamily) ? { style: `font-family: "${knownFont(a.fontFamily)}"` } : {},
      },
      fontSize: {
        default: null,
        parseHTML: (el) => (toPoints(el.style.fontSize) ? toPoints(el.style.fontSize) + 'pt' : null),
        renderHTML: (a) =>
          toPoints(a.fontSize) ? { style: 'font-size: ' + toPoints(a.fontSize) + 'pt' } : {},
      },
    }
  },
  parseHTML() {
    return [
      {
        tag: 'span',
        consuming: false,
        getAttrs: (el) => {
          const s = (el as HTMLElement).style
          return toHex(s.color) || knownFont(s.fontFamily) || toPoints(s.fontSize) ? {} : false
        },
      },
      { tag: 'font', getAttrs: (el) => ({ color: toHex((el as HTMLElement).getAttribute('color')) }) },
    ]
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', HTMLAttributes, 0]
  },
})

export const Highlight = Mark.create({
  name: 'highlight',
  addAttributes() {
    return {
      color: {
        default: '#fff3a3',
        parseHTML: (el) =>
          toHex(el.getAttribute('data-color')) ?? toHex(el.style.backgroundColor) ?? '#fff3a3',
        renderHTML: (a) => {
          const c = toHex(a.color) ?? '#fff3a3'
          return { 'data-color': c, style: 'background-color: ' + c }
        },
      },
    }
  },
  parseHTML() {
    return [
      { tag: 'mark' },
      {
        style: 'background-color',
        getAttrs: (value) => {
          const c = toHex(value)
          return c && c !== '#ffffff' ? { color: c } : false
        },
      },
    ]
  },
  renderHTML({ HTMLAttributes }) {
    return ['mark', HTMLAttributes, 0]
  },
})

export const Subscript = Mark.create({
  name: 'subscript',
  excludes: 'superscript',
  parseHTML: () => [
    { tag: 'sub' },
    { style: 'vertical-align', getAttrs: (v) => (v === 'sub' ? {} : false) },
  ],
  renderHTML: ({ HTMLAttributes }) => ['sub', HTMLAttributes, 0],
})
export const Superscript = Mark.create({
  name: 'superscript',
  excludes: 'subscript',
  parseHTML: () => [
    { tag: 'sup:not(.footnote-ref)' },
    { style: 'vertical-align', getAttrs: (v) => (v === 'super' ? {} : false) },
  ],
  renderHTML: ({ HTMLAttributes }) => ['sup', HTMLAttributes, 0],
})

/** Attributes every suggestion mark carries. */
const suggestionAttrs = () => ({
  id: { default: null, rendered: false },
  author: { default: null, rendered: false },
  authorName: { default: null, rendered: false },
  time: { default: null, rendered: false },
})
const suggestionDom = (cls: string, a: Record<string, unknown>) => ({
  class: cls,
  'data-suggestion': a.id as string,
  title: (a.authorName || a.author || 'Someone') + ' suggested this',
})

export const Insertion = Mark.create({
  name: 'insertion',
  inclusive: false,
  excludes: 'insertion',
  addAttributes: suggestionAttrs,
  parseHTML: () => [{ tag: 'ins[data-suggestion]' }],
  renderHTML: ({ mark }) => ['ins', suggestionDom('suggest-ins', mark.attrs), 0],
})
export const Deletion = Mark.create({
  name: 'deletion',
  inclusive: false,
  excludes: 'deletion',
  addAttributes: suggestionAttrs,
  parseHTML: () => [{ tag: 'del[data-suggestion]' }],
  renderHTML: ({ mark }) => ['del', suggestionDom('suggest-del', mark.attrs), 0],
})
export const FormatChange = Mark.create({
  name: 'formatChange',
  inclusive: false,
  excludes: 'formatChange',
  addAttributes: () => ({ ...suggestionAttrs(), previous: { default: [], rendered: false } }),
  parseHTML: () => [{ tag: 'span.suggest-format[data-suggestion]' }],
  renderHTML: ({ mark }) => ['span', suggestionDom('suggest-format', mark.attrs), 0],
})

/* ───────────────────────── Block nodes ───────────────────────── */

function textblock(name: 'title' | 'subtitle', level: string) {
  return Node.create({
    name,
    group: 'block',
    content: 'inline*',
    defining: true,
    parseHTML: () => [{ tag: `p[data-type=${name}]` }, { tag: `.doc-${name}` }],
    renderHTML: ({ HTMLAttributes }) => [
      'p',
      mergeAttributes(HTMLAttributes, {
        'data-type': name,
        class: 'doc-' + name,
        role: name === 'title' ? 'heading' : undefined,
        'aria-level': name === 'title' ? level : undefined,
      }),
      0,
    ],
    renderMarkdown: (node, h) => (name === 'title' ? '# ' : '') + h.renderChildren(node),
  })
}
export const Title = textblock('title', '1')
export const Subtitle = textblock('subtitle', '2')

export const PageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  selectable: true,
  parseHTML: () => [{ tag: 'div[data-type=page-break]' }, { tag: 'hr.page-break' }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, {
      'data-type': 'page-break',
      class: 'page-break',
      role: 'separator',
      'aria-label': 'Page break',
      contenteditable: 'false',
    }),
  ],
  renderMarkdown: () => '',
})

export const SectionBreak = Node.create({
  name: 'sectionBreak',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes: () => ({
    kind: { default: 'nextPage' },
    header: { default: null },
    footer: { default: null },
  }),
  parseHTML: () => [
    {
      tag: 'div[data-type=section-break]',
      getAttrs: (el) => ({
        kind: (el as HTMLElement).getAttribute('data-kind') === 'continuous' ? 'continuous' : 'nextPage',
      }),
    },
  ],
  renderHTML: ({ node, HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, {
      'data-type': 'section-break',
      'data-kind': node.attrs.kind,
      class: 'section-break',
      role: 'separator',
      'aria-label': node.attrs.kind === 'continuous' ? 'Section break (continuous)' : 'Section break',
      contenteditable: 'false',
    }),
  ],
  renderMarkdown: () => '',
})

/** Resolves a Drive asset ID to a URL. Configured by the editor (Media.tsx). */
export type AssetResolver = (item: string) => string | null

export type ImageAttrs = {
  id: string | null
  src: string | null
  item: string | null
  alt: string
  title: string | null
  width: number | null
  height: number | null
  wrap: 'break' | 'left' | 'right'
  align: 'left' | 'center' | 'right'
}

export const Image = Node.create<{ resolve: AssetResolver }>({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addOptions: () => ({ resolve: () => null }),
  addAttributes: () => ({
    src: { default: null },
    item: { default: null },
    alt: { default: '' },
    title: { default: null },
    width: { default: null },
    height: { default: null },
    wrap: { default: 'break' },
    align: { default: 'center' },
  }),
  parseHTML: () => [
    {
      tag: 'img[src]',
      getAttrs: (el) => {
        const img = el as HTMLImageElement
        const src = img.getAttribute('src') ?? ''
        if (/^(javascript|vbscript):/i.test(src.trim())) return false
        const item = img.getAttribute('data-item')
        const width = parseFloat(img.getAttribute('width') ?? '') || null
        const height = parseFloat(img.getAttribute('height') ?? '') || null
        return {
          src: item ? null : src,
          item: item && /^[0-9a-f-]{36}$/i.test(item) ? item : null,
          alt: img.getAttribute('alt') ?? '',
          title: img.getAttribute('title'),
          width,
          height,
        }
      },
    },
  ],
  renderHTML: ({ node, HTMLAttributes }) => {
    const a = node.attrs as ImageAttrs
    return [
      'img',
      mergeAttributes(HTMLAttributes, {
        src: a.src ?? '',
        'data-item': a.item ?? undefined,
        alt: a.alt,
        title: a.title ?? undefined,
        width: a.width ?? undefined,
        height: a.height ?? undefined,
        'data-wrap': a.wrap,
        'data-align': a.align,
      }),
    ]
  },
  renderMarkdown: (node) => {
    const a = node.attrs as ImageAttrs
    const src = a.item ? 'devdrive:' + a.item : (a.src ?? '')
    return src.startsWith('blob:') ? '' : `![${(a.alt || '').replace(/[[\]]/g, '')}](${src})`
  },
  addNodeView() {
    return ({ node, getPos, editor }) => imageView(node, getPos, editor, this.options.resolve)
  },
})

/** Vanilla DOM node view: resolves assets, shows a replaceable placeholder, aspect-locked resize. */
function imageView(
  initial: PMNode,
  getPos: () => number | undefined,
  editor: Editor,
  resolve: AssetResolver,
) {
  let node = initial
  const dom = document.createElement('div')
  dom.className = 'doc-image'
  dom.contentEditable = 'false'
  const img = document.createElement('img')
  img.draggable = false
  const missing = document.createElement('div')
  missing.className = 'doc-image-missing'
  const handle = document.createElement('span')
  handle.className = 'doc-image-handle'
  handle.setAttribute('aria-hidden', 'true')
  dom.append(img, missing, handle)
  const render = () => {
    const a = node.attrs as ImageAttrs
    const src = a.item ? resolve(a.item) : a.src
    dom.dataset.wrap = a.wrap
    dom.dataset.align = a.align
    dom.style.width = a.width ? a.width + 'px' : ''
    img.alt = a.alt || ''
    img.title = a.title ?? ''
    img.style.aspectRatio = a.width && a.height ? `${a.width} / ${a.height}` : ''
    const broken = !src
    if (src && img.getAttribute('src') !== src) img.src = src
    show(broken)
  }
  const show = (broken: boolean) => {
    dom.classList.toggle('is-missing', broken)
    missing.replaceChildren()
    if (!broken) return
    const label = document.createElement('span')
    label.textContent = (node.attrs.alt as string) || 'Image unavailable'
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = 'Replace image'
    button.disabled = !editor.isEditable
    button.addEventListener('click', (e) => {
      e.preventDefault()
      dom.dispatchEvent(
        new CustomEvent('doc-image-replace', { bubbles: true, detail: { pos: getPos() } }),
      )
    })
    missing.append(label, button)
  }
  img.addEventListener('error', () => show(true))
  img.addEventListener('load', () => {
    dom.classList.remove('is-missing')
    dom.dispatchEvent(new CustomEvent('doc-layout', { bubbles: true }))
  })
  handle.addEventListener('pointerdown', (e) => {
    if (!editor.isEditable) return
    e.preventDefault()
    const startX = e.clientX
    // Page zoom (CSS zoom on the canvas) makes rects and pointer positions zoomed pixels, while the
    // stored width is in unzoomed CSS pixels: convert with the element's own rendered/layout ratio.
    const rect = dom.getBoundingClientRect()
    const scale = rect.width > 0 && dom.offsetWidth > 0 ? rect.width / dom.offsetWidth : 1
    const startW = rect.width / scale
    const ratio = img.naturalWidth && img.naturalHeight ? img.naturalHeight / img.naturalWidth : null
    const max = (dom.parentElement?.getBoundingClientRect().width || 2000 * scale) / scale
    handle.setPointerCapture(e.pointerId)
    let width = startW
    const move = (ev: PointerEvent) => {
      width = Math.round(Math.min(max, Math.max(24, startW + (ev.clientX - startX) / scale)))
      dom.style.width = width + 'px'
    }
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      const pos = getPos()
      if (pos === undefined) return
      const h = ratio ? Math.round(width * ratio) : (node.attrs.height as number | null)
      editor.view.dispatch(
        editor.view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, width, height: h }),
      )
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
  })
  render()
  return {
    dom,
    update(next: PMNode) {
      if (next.type !== node.type) return false
      node = next
      render()
      return true
    },
    stopEvent: (e: Event) => e.target === handle || missing.contains(e.target as HTMLElement),
    ignoreMutation: () => true,
  }
}

export const Figure = Node.create({
  name: 'figure',
  group: 'block',
  content: 'image figcaption',
  isolating: true,
  draggable: true,
  parseHTML: () => [{ tag: 'figure' }],
  renderHTML: ({ HTMLAttributes }) => [
    'figure',
    mergeAttributes(HTMLAttributes, { class: 'doc-figure' }),
    0,
  ],
  renderMarkdown: (node, h) => h.renderChildren(node, '\n\n'),
})
export const Figcaption = Node.create({
  name: 'figcaption',
  content: 'inline*',
  defining: true,
  parseHTML: () => [{ tag: 'figcaption' }],
  renderHTML: ({ HTMLAttributes }) => ['figcaption', HTMLAttributes, 0],
  renderMarkdown: (node, h) => '*' + h.renderChildren(node) + '*',
})

/* ───────────────────────── References ───────────────────────── */

export type Heading = { id: string | null; level: number; text: string; pos: number }
const docCache = new WeakMap<PMNode, Record<string, unknown>>()
/** Memoize a derivation per immutable document. */
export function perDoc<T>(doc: PMNode, key: string, fn: () => T): T {
  let entry = docCache.get(doc)
  if (!entry) docCache.set(doc, (entry = {}))
  if (!(key in entry)) entry[key] = fn()
  return entry[key] as T
}

/** Title and headings in document order (title as level 0). */
export function headingsOf(doc: PMNode): Heading[] {
  return perDoc(doc, 'headings', () => {
    const out: Heading[] = []
    doc.descendants((node, pos) => {
      if (node.type.name === 'heading' || node.type.name === 'title')
        out.push({
          id: node.attrs.id ?? null,
          level: node.type.name === 'title' ? 0 : (node.attrs.level as number),
          text: node.textContent.trim(),
          pos,
        })
      return node.isBlock && !node.isTextblock
    })
    return out
  })
}

/** Number each footnote reference, figure and table by document order. */
export function numbering(doc: PMNode) {
  return perDoc(doc, 'numbering', () => {
    const footnotes = new Map<number, number>()
    const byId = new Map<string, { kind: string; n: number; label: string }>()
    let f = 0,
      fig = 0,
      tab = 0
    doc.descendants((node, pos) => {
      const t = node.type.name
      if (t === 'footnoteReference') {
        footnotes.set(pos, ++f)
        if (node.attrs.id) byId.set(node.attrs.id, { kind: 'footnote', n: f, label: String(f) })
      } else if (t === 'image' || t === 'figure') {
        if (t === 'image' && doc.resolve(pos).parent.type.name === 'figure') return
        fig++
        if (node.attrs.id) byId.set(node.attrs.id, { kind: 'figure', n: fig, label: 'Figure ' + fig })
      } else if (t === 'table') {
        tab++
        if (node.attrs.id) byId.set(node.attrs.id, { kind: 'table', n: tab, label: 'Table ' + tab })
      } else if (t === 'bookmark' && node.attrs.id) {
        byId.set(node.attrs.id, { kind: 'bookmark', n: 0, label: node.attrs.name || 'Bookmark' })
      } else if ((t === 'heading' || t === 'title') && node.attrs.id) {
        byId.set(node.attrs.id, {
          kind: 'heading',
          n: 0,
          label: node.textContent.trim() || 'Untitled heading',
        })
      }
    })
    return { footnotes, byId }
  })
}

/** Node view helper that re-renders on every editor update (labels depending on the whole doc). */
function liveView(
  tag: string,
  attrs: Record<string, string>,
  editor: Editor,
  render: (dom: HTMLElement, node: PMNode, pos: number | undefined) => void,
  getPos: () => number | undefined,
  initial: PMNode,
) {
  let node = initial
  const dom = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) dom.setAttribute(k, v)
  dom.contentEditable = 'false'
  const refresh = () => {
    try {
      render(dom, node, getPos())
    } catch {
      /* the node may be mid-removal */
    }
  }
  editor.on('update', refresh)
  editor.on('transaction', refresh)
  refresh()
  return {
    dom,
    update(next: PMNode) {
      if (next.type !== node.type) return false
      node = next
      refresh()
      return true
    },
    destroy() {
      editor.off('update', refresh)
      editor.off('transaction', refresh)
    },
    ignoreMutation: () => true,
    stopEvent: () => false,
  }
}

export const TableOfContents = Node.create({
  name: 'tableOfContents',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes: () => ({ depth: { default: 3 } }),
  parseHTML: () => [{ tag: 'nav[data-type=toc]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'nav',
    mergeAttributes(HTMLAttributes, { 'data-type': 'toc', class: 'doc-toc', 'aria-label': 'Contents' }),
  ],
  renderMarkdown: () => '',
  addNodeView() {
    return ({ node, editor, getPos }) =>
      liveView(
        'nav',
        { class: 'doc-toc', 'data-type': 'toc', 'aria-label': 'Contents' },
        editor,
        (dom, n) => {
          const depth = (n.attrs.depth as number) || 3
          const list = headingsOf(editor.state.doc).filter((h) => h.level >= 1 && h.level <= depth)
          const key = JSON.stringify(list.map((h) => [h.id, h.level, h.text]))
          if (dom.dataset.key === key) return
          dom.dataset.key = key
          const title = document.createElement('p')
          title.className = 'doc-toc-title'
          title.textContent = 'Contents'
          const ol = document.createElement('ol')
          for (const h of list) {
            const li = document.createElement('li')
            li.className = 'level-' + h.level
            const a = document.createElement('a')
            a.href = '#' + (h.id ?? '')
            a.textContent = h.text || 'Untitled heading'
            a.dataset.target = h.id ?? ''
            li.append(a)
            ol.append(li)
          }
          if (!list.length) {
            const empty = document.createElement('li')
            empty.className = 'hint'
            empty.textContent = 'Add headings to build the contents.'
            ol.append(empty)
          }
          dom.replaceChildren(title, ol)
        },
        getPos,
        node,
      )
  },
})

export const FootnoteReference = Node.create({
  name: 'footnoteReference',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ id: { default: null }, note: { default: '' } }),
  parseHTML: () => [
    {
      tag: 'sup.footnote-ref',
      getAttrs: (el) => ({
        id: (el as HTMLElement).getAttribute('data-id'),
        note: (el as HTMLElement).getAttribute('data-note') ?? '',
      }),
    },
  ],
  renderHTML: ({ node }) => [
    'sup',
    { class: 'footnote-ref', 'data-id': node.attrs.id, 'data-note': node.attrs.note },
  ],
  renderText: () => '',
  renderMarkdown: (node) => (node.attrs?.note ? ` (${node.attrs.note})` : ''),
  addNodeView() {
    return ({ node, editor, getPos }) =>
      liveView(
        'sup',
        { class: 'footnote-ref', role: 'doc-noteref' },
        editor,
        (dom, n, pos) => {
          const num = pos === undefined ? undefined : numbering(editor.state.doc).footnotes.get(pos)
          const label = String(num ?? '•')
          if (dom.textContent !== label) dom.textContent = label
          dom.title = (n.attrs.note as string) || 'Empty footnote'
          dom.dataset.id = n.attrs.id ?? ''
        },
        getPos,
        node,
      )
  },
})

export const Bookmark = Node.create({
  name: 'bookmark',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ id: { default: null }, name: { default: '' } }),
  parseHTML: () => [
    {
      tag: 'span.doc-bookmark',
      getAttrs: (el) => ({
        id: (el as HTMLElement).getAttribute('data-id'),
        name: (el as HTMLElement).getAttribute('aria-label')?.replace(/^Bookmark: /, '') ?? '',
      }),
    },
  ],
  renderHTML: ({ node }) => [
    'span',
    { class: 'doc-bookmark', 'data-id': node.attrs.id, 'aria-label': 'Bookmark: ' + node.attrs.name },
  ],
  renderText: () => '',
  renderMarkdown: () => '',
})

export const CrossReference = Node.create({
  name: 'crossReference',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ target: { default: null }, show: { default: 'text' } }),
  parseHTML: () => [{ tag: 'a.doc-xref' }],
  renderHTML: ({ node }) => ['a', { class: 'doc-xref', href: '#' + node.attrs.target }],
  renderText: ({ node }) => '[' + (node.attrs.target ?? '') + ']',
  renderMarkdown: () => '',
  addNodeView() {
    return ({ node, editor, getPos }) =>
      liveView(
        'a',
        { class: 'doc-xref' },
        editor,
        (dom, n) => {
          const target = n.attrs.target as string
          const info = numbering(editor.state.doc).byId.get(target)
          const pages = (editor.storage as { docsPages?: { pageOf?: (id: string) => number | null } })
            .docsPages
          let label = info ? info.label : 'Missing reference'
          if (info && n.attrs.show === 'page') label = 'page ' + (pages?.pageOf?.(target) ?? '?')
          if (info && n.attrs.show === 'number' && info.n) label = String(info.n)
          if (dom.textContent !== label) dom.textContent = label
          dom.setAttribute('href', '#' + target)
          dom.dataset.target = target
          dom.classList.toggle('is-missing', !info)
        },
        getPos,
        node,
      )
  },
})

export type CitationAttrs = {
  key: string
  author: string
  title: string
  year: string
  publisher: string
  url: string
  page: string
}
export function citationLabel(a: Partial<CitationAttrs>) {
  const author = (a.author || 'Anon.').split(/[;,]| and /)[0].trim()
  return '(' + author + (a.year ? ', ' + a.year : '') + (a.page ? ', p. ' + a.page : '') + ')'
}
export function bibliographyEntry(a: Partial<CitationAttrs>) {
  return [
    (a.author || 'Anon.') + '.',
    a.year ? '(' + a.year + ').' : '',
    a.title ? a.title + '.' : '',
    a.publisher ? a.publisher + '.' : '',
    a.url ?? '',
  ]
    .filter(Boolean)
    .join(' ')
}
/** Unique cited sources (by key) sorted by author then year. */
export function citedSources(doc: PMNode) {
  return perDoc(doc, 'sources', () => {
    const map = new Map<string, CitationAttrs>()
    doc.descendants((node) => {
      if (node.type.name === 'citation' && !map.has(node.attrs.key))
        map.set(node.attrs.key, { ...node.attrs } as CitationAttrs)
    })
    return [...map.values()].sort(
      (a, b) =>
        (a.author || '').localeCompare(b.author || '') || (a.year || '').localeCompare(b.year || ''),
    )
  })
}

export const Citation = Node.create({
  name: 'citation',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({
    key: { default: '' },
    author: { default: '' },
    title: { default: '' },
    year: { default: '' },
    publisher: { default: '' },
    url: { default: '' },
    page: { default: '' },
  }),
  parseHTML: () => [
    { tag: 'cite.doc-citation', getAttrs: (el) => ({ key: (el as HTMLElement).dataset.key ?? '' }) },
  ],
  renderHTML: ({ node }) => [
    'cite',
    { class: 'doc-citation', 'data-key': node.attrs.key },
    citationLabel(node.attrs as CitationAttrs),
  ],
  renderText: ({ node }) => citationLabel(node.attrs as CitationAttrs),
  renderMarkdown: (node) => citationLabel((node.attrs ?? {}) as CitationAttrs),
})

export const Bibliography = Node.create({
  name: 'bibliography',
  group: 'block',
  atom: true,
  selectable: true,
  parseHTML: () => [{ tag: 'section[data-type=bibliography]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'section',
    mergeAttributes(HTMLAttributes, { 'data-type': 'bibliography', class: 'doc-bibliography' }),
  ],
  renderMarkdown: () => '',
  addNodeView() {
    return ({ node, editor, getPos }) =>
      liveView(
        'section',
        { class: 'doc-bibliography', 'data-type': 'bibliography', 'aria-label': 'Bibliography' },
        editor,
        (dom) => {
          const sources = citedSources(editor.state.doc)
          const key = JSON.stringify(sources)
          if (dom.dataset.key === key) return
          dom.dataset.key = key
          const title = document.createElement('p')
          title.className = 'doc-toc-title'
          title.textContent = 'Bibliography'
          const list = document.createElement('ul')
          for (const s of sources) {
            const li = document.createElement('li')
            li.textContent = bibliographyEntry(s)
            list.append(li)
          }
          if (!sources.length) {
            const li = document.createElement('li')
            li.className = 'hint'
            li.textContent = 'Insert citations to build the bibliography.'
            list.append(li)
          }
          dom.replaceChildren(title, list)
        },
        getPos,
        node,
      )
  },
})

/** Preserved node types from other tools; rendered simply so content is never dropped. */
export const Mention = Node.create({
  name: 'mention',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => ({ id: { default: null }, label: { default: '' } }),
  parseHTML: () => [{ tag: 'span[data-type=mention]' }],
  renderHTML: ({ node }) => [
    'span',
    { 'data-type': 'mention', class: 'doc-mention' },
    '@' + (node.attrs.label || ''),
  ],
  renderText: ({ node }) => '@' + (node.attrs.label || ''),
})
export const Embed = Node.create({
  name: 'embed',
  group: 'block',
  atom: true,
  addAttributes: () => ({ src: { default: null }, title: { default: '' } }),
  parseHTML: () => [{ tag: 'div[data-type=embed]' }],
  renderHTML: ({ node }) => [
    'div',
    { 'data-type': 'embed', class: 'doc-embed', contenteditable: 'false' },
    node.attrs.title || 'Embedded content',
  ],
})

/* ───────────────────────── Tables ───────────────────────── */

export const TableFormat = Extension.create({
  name: 'tableFormat',
  addGlobalAttributes() {
    return [
      {
        types: ['tableCell', 'tableHeader'],
        attributes: {
          background: {
            default: null,
            parseHTML: (el) =>
              toHex(el.style.backgroundColor) ?? toHex(el.getAttribute('data-background')),
            renderHTML: (a) =>
              toHex(a.background)
                ? {
                    'data-background': toHex(a.background),
                    style: 'background-color: ' + toHex(a.background),
                  }
                : {},
          },
          valign: {
            default: null,
            parseHTML: (el) =>
              ['middle', 'bottom'].includes(el.style.verticalAlign) ? el.style.verticalAlign : null,
            renderHTML: (a) => (a.valign ? { style: 'vertical-align: ' + a.valign } : {}),
          },
        },
      },
      {
        types: ['table'],
        attributes: {
          borders: {
            default: null,
            parseHTML: (el) => el.getAttribute('data-borders'),
            renderHTML: (a) => (a.borders ? { 'data-borders': a.borders } : {}),
          },
          borderColor: {
            default: null,
            parseHTML: (el) => toHex(el.getAttribute('data-border-color')),
            renderHTML: (a) =>
              toHex(a.borderColor)
                ? {
                    'data-border-color': toHex(a.borderColor),
                    style: '--cell-border: ' + toHex(a.borderColor),
                  }
                : {},
          },
        },
      },
    ]
  },
})

/* ───────────────────────── Keyboard: indents and tabs ───────────────────────── */

export const INDENT_STEP = 36
function textblocksInSelection(state: EditorState) {
  const out: { pos: number; node: PMNode }[] = []
  const { from, to } = state.selection
  state.doc.nodesBetween(from, to, (node, pos) => {
    if ((TEXTBLOCKS as readonly string[]).includes(node.type.name)) out.push({ pos, node })
    return !node.isTextblock
  })
  return out
}
/** Change the left indent of selected textblocks outside lists. Returns false when nothing applies. */
export function changeIndent(
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  dir: 1 | -1,
) {
  const blocks = textblocksInSelection(state).filter(({ pos }) => {
    const $p = state.doc.resolve(pos)
    for (let d = $p.depth; d > 0; d--)
      if (/^(listItem|taskItem|tableCell|tableHeader)$/.test($p.node(d).type.name)) return false
    return true
  })
  if (!blocks.length) return false
  const changes = blocks
    .map(({ pos, node }) => {
      const now = (node.attrs.indent as number | null) ?? 0
      const next = Math.max(0, Math.min(INDENT_STEP * 12, now + dir * INDENT_STEP))
      return { pos, next, now }
    })
    .filter((c) => c.next !== c.now)
  if (!changes.length) return dir === -1 ? false : true
  if (dispatch) {
    const tr = state.tr
    for (const c of changes) tr.setNodeAttribute(c.pos, 'indent', c.next || null)
    dispatch(tr)
  }
  return true
}

export const Indent = Extension.create({
  name: 'docIndent',
  priority: 50,
  addKeyboardShortcuts() {
    const run = (dir: 1 | -1) => () => {
      const { state, view } = this.editor
      return changeIndent(state, view.dispatch, dir)
    }
    return {
      Tab: () => {
        const { state, view } = this.editor
        const sel = state.selection
        if (sel.$from.parent.type.name === 'codeBlock') return this.editor.commands.insertContent('\t')
        const atStart = sel.empty && sel.$from.parentOffset === 0
        const multi = !sel.empty && sel.$from.parent !== sel.$to.parent
        if ((atStart || multi) && changeIndent(state, view.dispatch, 1)) return true
        if (!sel.$from.parent.isTextblock) return false
        view.dispatch(state.tr.insertText('\t').scrollIntoView())
        return true
      },
      'Shift-Tab': run(-1),
      'Mod-]': run(1),
      'Mod-[': run(-1),
      Backspace: () => {
        const sel = this.editor.state.selection
        if (!sel.empty || sel.$from.parentOffset !== 0 || !sel.$from.parent.attrs.indent) return false
        return run(-1)()
      },
    }
  },
})

/* ───────────────────────── Internal links ───────────────────────── */

export const jumpKey = new PluginKey('docJump')
/** Position of a block or bookmark by ID. */
export function findTarget(doc: PMNode, id: string): number | null {
  let found: number | null = null
  doc.descendants((node, pos) => {
    if (found !== null) return false
    if (node.attrs?.id === id && (node.isBlock || node.type.name === 'bookmark')) {
      found = pos
      return false
    }
  })
  return found
}

/* ───────────────────────── Assembly ───────────────────────── */

export type DocExtensionOptions = {
  placeholder?: string
  resolveAsset?: AssetResolver
  /** Extra extensions (live text binding, suggestion mode, search, anchors, paste). */
  extra?: AnyExtension[]
}

/** Every schema-defining extension (used by the editor and headless tools such as tests). */
export function docExtensions(opts: DocExtensionOptions = {}): AnyExtension[] {
  return [
    StarterKit.configure({
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        defaultProtocol: 'https',
        isAllowedUri: (url) => isSafeLink(url),
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: null },
      },
      undoRedo: { depth: 500, newGroupDelay: 600 },
      trailingNode: false,
      codeBlock: { enableTabIndentation: true, tabSize: 2 },
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: true, cellMinWidth: 48, allowTableNodeSelection: true } }),
    Markdown,
    BlockIds,
    ParagraphFormat,
    TableFormat,
    TextStyle,
    Highlight,
    Subscript,
    Superscript,
    Insertion,
    Deletion,
    FormatChange,
    Title,
    Subtitle,
    PageBreak,
    SectionBreak,
    Image.configure({ resolve: opts.resolveAsset ?? (() => null) }),
    Figure,
    Figcaption,
    TableOfContents,
    FootnoteReference,
    Bookmark,
    CrossReference,
    Citation,
    Bibliography,
    Mention,
    Embed,
    Indent,
    KeepSelection,
    Placeholder.configure({
      placeholder: opts.placeholder ?? 'Start writing, or type # for a heading',
      showOnlyWhenEditable: true,
    }),
    ...(opts.extra ?? []),
  ]
}

/** Move the selection to a position and scroll it into view (no history entry). */
export function selectAt(editor: Editor, pos: number) {
  const { state, view } = editor
  const clamped = Math.max(0, Math.min(pos, state.doc.content.size))
  const $p = state.doc.resolve(clamped)
  const sel = $p.parent.inlineContent ? TextSelection.create(state.doc, clamped) : TextSelection.near($p)
  view.dispatch(state.tr.setSelection(sel).scrollIntoView().setMeta('addToHistory', false))
}
