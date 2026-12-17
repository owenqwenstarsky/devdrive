// Pure suggestion (tracked change) helpers shared by the Docs editor and the server. No DOM.
//
// A text suggestion is a mark on text or inline nodes: `insertion`, `deletion` or `formatChange`
// (which records the marks the text had before in `attrs.previous`). Marks carry
// { id, author, authorName, time }. Block-level suggestions live in a block's `attrs.suggestion`:
//   { type: 'insertion', id, author, ... }  a block created by a suggested split or paste; rejecting
//                                           merges its remaining content back into the previous block
//   { type: 'formatChange', id, ..., previous: { type, attrs } }  a suggested block type/attr change
//
// Rejecting every suggestion yields the document as it was before them; the server uses this to let
// commenters save documents whose only changes are their own suggestions.
import type { RichMark, RichNode } from '../model/richtext'

export type SuggestionType = 'insertion' | 'deletion' | 'formatChange'

export type SuggestionInfo = {
  id: string
  author: string
  type: SuggestionType
  authorName?: string
  time?: string
  /** Affected text (truncated). */
  text: string
  /** True for block-level suggestions (new paragraph, paragraph style change). */
  block?: boolean
}

export const SUGGESTION_MARKS: readonly string[] = ['insertion', 'deletion', 'formatChange']
const INLINE = new Set([
  'text',
  'hardBreak',
  'footnoteReference',
  'bookmark',
  'crossReference',
  'citation',
  'mention',
])
const TEXTBLOCK = new Set(['paragraph', 'heading', 'title', 'subtitle', 'codeBlock', 'figcaption'])
const MERGEABLE = new Set(['listItem', 'taskItem', 'blockquote'])

type Decision = 'accept' | 'reject' | null
type Decide = (type: SuggestionType, id: string) => Decision

type BlockSuggestion = {
  type: SuggestionType
  id: string
  author?: string
  authorName?: string
  time?: string
  previous?: { type: string; attrs?: Record<string, unknown> }
}

const isInline = (n: RichNode) => INLINE.has(n.type)
const marksKey = (marks?: RichMark[]) => JSON.stringify(marks ?? [])
function blockSuggestion(n: RichNode): BlockSuggestion | null {
  const s = n.attrs?.suggestion as BlockSuggestion | null | undefined
  return s && typeof s === 'object' && typeof s.type === 'string' && typeof s.id === 'string' ? s : null
}
function hasText(n: RichNode): boolean {
  if (n.type === 'text') return !!n.text
  if (isInline(n) && n.type !== 'hardBreak') return true
  return (n.content ?? []).some(hasText)
}
function withContent(n: RichNode, content: RichNode[]): RichNode {
  const out: RichNode = { ...n }
  if (content.length) out.content = content
  else delete out.content
  return out
}
function clearSuggestion(n: RichNode): RichNode {
  return { ...n, attrs: { ...n.attrs, suggestion: null } }
}

/** Merge adjacent text nodes with equal marks and drop empty text, as ProseMirror does. */
export function normalizeInline(list: RichNode[]): RichNode[] {
  const out: RichNode[] = []
  for (const n of list) {
    if (n.type === 'text') {
      if (!n.text) continue
      const node: RichNode = { ...n }
      if (!node.marks?.length) delete node.marks
      const last = out[out.length - 1]
      if (last && last.type === 'text' && marksKey(last.marks) === marksKey(node.marks)) {
        out[out.length - 1] = { ...last, text: last.text! + node.text }
        continue
      }
      out.push(node)
    } else {
      const node: RichNode = { ...n }
      if (n.marks && !n.marks.length) delete node.marks
      out.push(node)
    }
  }
  return out
}

/** Merge `node` (a rejected inserted block) into `prev`. Returns the merged block or null. */
function mergeBlocks(prev: RichNode | undefined, node: RichNode): RichNode | null {
  if (!prev) return null
  if (TEXTBLOCK.has(prev.type) && TEXTBLOCK.has(node.type))
    return withContent(prev, normalizeInline([...(prev.content ?? []), ...(node.content ?? [])]))
  if (MERGEABLE.has(node.type) && prev.type === node.type) {
    const [first, ...rest] = node.content ?? []
    const prevContent = (prev.content ?? []).slice()
    if (first) {
      const merged = mergeBlocks(prevContent[prevContent.length - 1], first)
      if (merged) prevContent[prevContent.length - 1] = merged
      else prevContent.push(first)
    }
    return withContent(prev, [...prevContent, ...rest])
  }
  return null
}

function processMarks(n: RichNode, decide: Decide): RichNode | null {
  if (!n.marks?.length) return n
  let marks = n.marks
  const find = (t: string) => marks.find((m) => m.type === t)
  const ins = find('insertion')
  if (ins) {
    const d = decide('insertion', String(ins.attrs?.id))
    if (d === 'reject') return null
    if (d === 'accept') marks = marks.filter((m) => m !== ins)
  }
  const del = find('deletion')
  if (del) {
    const d = decide('deletion', String(del.attrs?.id))
    if (d === 'accept') return null
    if (d === 'reject') marks = marks.filter((m) => m !== del)
  }
  const fmt = find('formatChange')
  if (fmt) {
    const d = decide('formatChange', String(fmt.attrs?.id))
    if (d === 'accept') marks = marks.filter((m) => m !== fmt)
    if (d === 'reject') {
      const previous = Array.isArray(fmt.attrs?.previous) ? (fmt.attrs!.previous as RichMark[]) : []
      const kept = marks.filter((m) => m !== fmt && SUGGESTION_MARKS.includes(m.type))
      marks = [...previous.filter((m) => !SUGGESTION_MARKS.includes(m.type)), ...kept]
    }
  }
  const out: RichNode = { ...n, marks }
  if (!marks.length) delete out.marks
  return out
}

function processChildren(children: RichNode[], decide: Decide): RichNode[] {
  const out: RichNode[] = []
  let inline = false
  for (const child of children) {
    if (isInline(child)) {
      inline = true
      const next = processMarks(child, decide)
      if (next) out.push(next)
      continue
    }
    let node = child.content ? withContent(child, processChildren(child.content, decide)) : child
    const s = blockSuggestion(node)
    if (s?.type === 'formatChange') {
      const d = decide('formatChange', s.id)
      if (d === 'accept') node = clearSuggestion(node)
      if (d === 'reject') {
        const prev = s.previous ?? { type: node.type, attrs: node.attrs }
        node = {
          ...node,
          type: prev.type,
          attrs: { ...prev.attrs, id: node.attrs?.id ?? prev.attrs?.id ?? null, suggestion: null },
        }
      }
    } else if (s?.type === 'insertion') {
      const d = decide('insertion', s.id)
      if (d === 'accept') node = clearSuggestion(node)
      if (d === 'reject') {
        const cleared = clearSuggestion(node)
        const merged = mergeBlocks(out[out.length - 1], cleared)
        if (merged) out[out.length - 1] = merged
        // Keep text that existed before the suggestion; drop blocks (tables, images, rules) it added.
        else if (hasText(cleared)) out.push(cleared)
        continue
      }
    }
    out.push(node)
  }
  return inline ? normalizeInline(out) : out
}

function resolveAll(doc: RichNode, decide: Decide): RichNode {
  return withContent(doc, processChildren(doc.content ?? [], decide))
}

/** The document as it would read if every suggestion (or those in `ids`) were rejected. */
export function rejectAllSuggestions(doc: RichNode, ids?: ReadonlySet<string>): RichNode {
  return resolveAll(doc, (_t, id) => (!ids || ids.has(id) ? 'reject' : null))
}

/** The document with every suggestion (or those in `ids`) accepted. */
export function acceptAllSuggestions(doc: RichNode, ids?: ReadonlySet<string>): RichNode {
  return resolveAll(doc, (_t, id) => (!ids || ids.has(id) ? 'accept' : null))
}

/** Remove every suggestion while keeping the content as currently shown (used when pasting). */
export function stripSuggestions(doc: RichNode): RichNode {
  return acceptAllSuggestions(doc)
}

function textOf(n: RichNode): string {
  if (n.type === 'text') return n.text ?? ''
  if (n.type === 'hardBreak') return '\n'
  return (n.content ?? []).map(textOf).join('')
}

/** Every suggestion in document order, one entry per suggestion ID and type. */
export function listSuggestions(doc: RichNode): SuggestionInfo[] {
  const out: SuggestionInfo[] = []
  const index = new Map<string, SuggestionInfo>()
  const add = (
    type: SuggestionType,
    attrs: Record<string, unknown> | undefined,
    text: string,
    block?: boolean,
  ) => {
    const id = String(attrs?.id ?? '')
    if (!id) return
    const key = type + '\u0000' + id
    const existing = index.get(key)
    if (existing) {
      if (existing.text.length < 200) existing.text = (existing.text + text).slice(0, 200)
      return
    }
    const info: SuggestionInfo = {
      id,
      type,
      author: String(attrs?.author ?? ''),
      text: text.slice(0, 200),
    }
    if (attrs?.authorName) info.authorName = String(attrs.authorName)
    if (attrs?.time) info.time = String(attrs.time)
    if (block) info.block = true
    index.set(key, info)
    out.push(info)
  }
  const walk = (n: RichNode) => {
    const s = blockSuggestion(n)
    if (s) add(s.type, s as unknown as Record<string, unknown>, textOf(n).slice(0, 200), true)
    if (isInline(n)) {
      const t = n.type === 'text' ? (n.text ?? '') : n.type === 'hardBreak' ? '\n' : '◦'
      for (const m of n.marks ?? [])
        if (SUGGESTION_MARKS.includes(m.type)) add(m.type as SuggestionType, m.attrs, t)
      return
    }
    n.content?.forEach(walk)
  }
  walk(doc)
  return out
}

/** True when `doc` contains any suggestion. */
export function hasSuggestions(doc: RichNode) {
  return listSuggestions(doc).length > 0
}
