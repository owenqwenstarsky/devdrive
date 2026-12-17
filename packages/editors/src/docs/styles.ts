// Reusable paragraph styles (Normal, Title, Subtitle, Heading 1–6). Styles live in the model
// (DocFile.styles) and render as CSS custom properties on the document root, so updating a style
// restyles every paragraph that uses it. "Update style to match" copies the selection's formatting.
import type { CSSProperties } from 'react'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import { set, type Op } from '../model/ops'
import { defaultStyles } from '../model/defaults'
import type { DocFile, ParagraphStyle } from '../model/v2'
import { styleKeys } from '../model/v2'
import { knownFont, toHex, toPoints, TEXTBLOCKS } from './extensions'

export type StyleKey = (typeof styleKeys)[number]

export const STYLE_LABELS: Record<StyleKey, string> = {
  normal: 'Normal text',
  title: 'Title',
  subtitle: 'Subtitle',
  h1: 'Heading 1',
  h2: 'Heading 2',
  h3: 'Heading 3',
  h4: 'Heading 4',
  h5: 'Heading 5',
  h6: 'Heading 6',
}

/** Style key of a textblock, or null for blocks without a paragraph style (code). */
export function styleKeyOf(node: PMNode): StyleKey | null {
  switch (node.type.name) {
    case 'paragraph':
      return 'normal'
    case 'title':
      return 'title'
    case 'subtitle':
      return 'subtitle'
    case 'heading':
      return ('h' + Math.min(6, Math.max(1, node.attrs.level as number))) as StyleKey
    default:
      return null
  }
}

/** Node type name and attrs for a style key. */
export function styleTarget(key: StyleKey): { type: string; attrs: Record<string, unknown> } {
  if (key === 'normal') return { type: 'paragraph', attrs: {} }
  if (key === 'title' || key === 'subtitle') return { type: key, attrs: {} }
  return { type: 'heading', attrs: { level: Number(key.slice(1)) } }
}

/** Effective style: the file's style over the defaults. */
export function resolvedStyle(styles: DocFile['styles'], key: StyleKey): ParagraphStyle {
  return { ...defaultStyles()[key], ...styles[key] }
}

/** CSS custom properties for every style (consumed by docs.css). */
export function styleVars(styles: DocFile['styles']): CSSProperties {
  const vars: Record<string, string> = {}
  for (const key of styleKeys) {
    const s = resolvedStyle(styles, key)
    const p = '--doc-' + key + '-'
    if (s.font && knownFont(s.font)) vars[p + 'font'] = `"${knownFont(s.font)}"`
    if (s.size) vars[p + 'size'] = s.size + 'pt'
    vars[p + 'weight'] = s.bold ? '700' : '400'
    vars[p + 'style'] = s.italic ? 'italic' : 'normal'
    vars[p + 'decoration'] = s.underline ? 'underline' : 'none'
    if (s.color && toHex(s.color)) vars[p + 'color'] = toHex(s.color)!
    if (s.lineHeight) vars[p + 'line'] = String(s.lineHeight)
    vars[p + 'before'] = (s.spaceBefore ?? 0) + 'pt'
    vars[p + 'after'] = (s.spaceAfter ?? 0) + 'pt'
    if (s.align) vars[p + 'align'] = s.align
  }
  return vars as CSSProperties
}

/** Set every selected textblock to a style, keeping IDs and paragraph formatting. */
export function setTextblockStyle(state: EditorState, key: StyleKey): Transaction | null {
  const target = styleTarget(key)
  const type = state.schema.nodes[target.type]
  if (!type) return null
  const tr = state.tr
  const { from, to } = state.selection
  let changed = false
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true
    if (!(TEXTBLOCKS as readonly string[]).includes(node.type.name) && node.type.name !== 'codeBlock')
      return false
    if (styleKeyOf(node) === key) return false
    const attrs: Record<string, unknown> = {}
    for (const name of Object.keys(type.spec.attrs ?? {}))
      if (name in node.attrs) attrs[name] = node.attrs[name]
    Object.assign(attrs, target.attrs)
    if (node.type.name === 'codeBlock')
      tr.setBlockType(pos, pos + node.nodeSize, type, { ...attrs, id: node.attrs.id })
    else tr.setNodeMarkup(pos, type, attrs)
    changed = true
    return false
  })
  return changed ? tr : null
}

/** Style key shared by every selected textblock, '' when mixed, null when none. */
export function currentStyle(state: EditorState): StyleKey | '' | null {
  const keys = new Set<StyleKey | null>()
  const { from, to } = state.selection
  state.doc.nodesBetween(from, to, (node) => {
    if (node.isTextblock) {
      keys.add(styleKeyOf(node))
      return false
    }
    return true
  })
  if (!keys.size) return null
  if (keys.size > 1) return ''
  return [...keys][0]
}

/**
 * The selection's formatting as a paragraph style: paragraph attributes of the first textblock and
 * the marks of its first text, merged over the current style.
 */
export function styleFromSelection(
  state: EditorState,
  base: ParagraphStyle,
): { key: StyleKey; style: ParagraphStyle } | null {
  const $from = state.selection.$from
  const block = $from.parent
  const key = block.isTextblock ? styleKeyOf(block) : null
  if (!key) return null
  const style: ParagraphStyle = { ...base }
  const a = block.attrs
  if (a.textAlign) style.align = a.textAlign
  if (a.lineHeight) style.lineHeight = a.lineHeight
  if (a.spaceBefore !== null && a.spaceBefore !== undefined) style.spaceBefore = a.spaceBefore
  if (a.spaceAfter !== null && a.spaceAfter !== undefined) style.spaceAfter = a.spaceAfter
  let first: PMNode | null = null
  block.forEach((child) => {
    if (!first && child.isText && child.text!.trim()) first = child
  })
  const marks = (first as PMNode | null)?.marks ?? []
  const has = (n: string) => marks.some((m) => m.type.name === n)
  style.bold = has('bold') || undefined
  style.italic = has('italic') || undefined
  style.underline = has('underline') || undefined
  const ts = marks.find((m) => m.type.name === 'textStyle')?.attrs
  if (ts?.fontFamily && knownFont(ts.fontFamily)) style.font = knownFont(ts.fontFamily)!
  if (ts?.fontSize && toPoints(ts.fontSize)) style.size = toPoints(ts.fontSize)!
  if (ts?.color && toHex(ts.color)) style.color = toHex(ts.color)!
  // Bold headings stay bold unless the text is explicitly not bold: only marks can add emphasis.
  if (base.bold && !has('bold')) style.bold = base.bold
  for (const k of Object.keys(style) as (keyof ParagraphStyle)[])
    if (style[k] === undefined) delete style[k]
  return { key, style }
}

/** Operation replacing one style. */
export function styleOps(key: StyleKey, style: ParagraphStyle): Op[] {
  return [set(['styles', key], style)]
}

/**
 * Remove direct formatting that now matches the style (after "update style to match"), so the
 * paragraphs follow future style changes.
 */
export function clearMatchingDirectFormatting(state: EditorState, key: StyleKey, style: ParagraphStyle) {
  const tr = state.tr
  state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    if (styleKeyOf(node) !== key) return false
    const a = node.attrs
    if (a.textAlign && a.textAlign === style.align) tr.setNodeAttribute(pos, 'textAlign', null)
    if (a.lineHeight && a.lineHeight === style.lineHeight) tr.setNodeAttribute(pos, 'lineHeight', null)
    if (a.spaceBefore !== null && a.spaceBefore === style.spaceBefore)
      tr.setNodeAttribute(pos, 'spaceBefore', null)
    if (a.spaceAfter !== null && a.spaceAfter === style.spaceAfter)
      tr.setNodeAttribute(pos, 'spaceAfter', null)
    return false
  })
  return tr.docChanged ? tr : null
}
