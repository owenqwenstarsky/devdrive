// Bounded validation of ProseMirror JSON used by Docs. Runs on the client before save and on the
// server before persistence. Node and mark names are an allow-list; editors that add an extension
// must register its names here so both sides agree.
export type RichMark = { type: string; attrs?: Record<string, unknown> }
export type RichNode = {
  type: string
  attrs?: Record<string, unknown>
  content?: RichNode[]
  marks?: RichMark[]
  text?: string
}

export const richNodeTypes = new Set([
  'doc',
  'text',
  'paragraph',
  'heading',
  'title',
  'subtitle',
  'blockquote',
  'codeBlock',
  'horizontalRule',
  'hardBreak',
  'bulletList',
  'orderedList',
  'listItem',
  'taskList',
  'taskItem',
  'table',
  'tableRow',
  'tableCell',
  'tableHeader',
  'image',
  'figure',
  'figcaption',
  'pageBreak',
  'sectionBreak',
  'tableOfContents',
  'footnote',
  'footnoteReference',
  'bookmark',
  'crossReference',
  'citation',
  'bibliography',
  'mention',
  'embed',
])
export const richMarkTypes = new Set([
  'bold',
  'italic',
  'underline',
  'strike',
  'code',
  'link',
  'highlight',
  'textStyle',
  'subscript',
  'superscript',
  'comment',
  'insertion',
  'deletion',
  'formatChange',
  'bookmark',
])

export const RICH_LIMITS = { depth: 64, nodes: 250_000, attrs: 40, attrString: 20_000, text: 1_000_000 }
const safeUrl = /^(https?:|mailto:|tel:|#|devdrive:|\/)/i

/** Accepts http(s), mailto, tel, in-document (#) and DevDrive links. Rejects javascript:, data: etc. */
export function isSafeLink(href: unknown) {
  return typeof href === 'string' && href.length <= 2000 && safeUrl.test(href.trim())
}

function attrIssues(attrs: unknown, where: string, issues: string[]) {
  if (attrs === undefined || attrs === null) return
  if (typeof attrs !== 'object' || Array.isArray(attrs))
    return void issues.push(where + ': attrs must be an object')
  const entries = Object.entries(attrs as Record<string, unknown>)
  if (entries.length > RICH_LIMITS.attrs) issues.push(where + ': too many attributes')
  for (const [k, v] of entries) {
    if (k.length > 60) issues.push(where + ': attribute name too long')
    if (typeof v === 'string' && v.length > RICH_LIMITS.attrString)
      issues.push(where + ': attribute ' + k + ' too long')
    if (v !== null && typeof v === 'object') {
      // Allow small structured attributes (for example column widths), bounded by size.
      if (JSON.stringify(v).length > RICH_LIMITS.attrString)
        issues.push(where + ': attribute ' + k + ' too large')
    }
    if (typeof v === 'function') issues.push(where + ': invalid attribute ' + k)
  }
}

/**
 * Returns a list of problems (empty when valid). Checks node and mark allow-lists, depth, total node
 * count, text size, attribute bounds, link schemes and Drive asset references.
 */
export function richTextIssues(root: unknown, maxIssues = 20): string[] {
  const issues: string[] = []
  let count = 0,
    textSize = 0
  function walk(node: unknown, depth: number, where: string) {
    if (issues.length >= maxIssues) return
    if (depth > RICH_LIMITS.depth) return void issues.push(where + ': nested too deeply')
    if (++count > RICH_LIMITS.nodes) return void issues.push('Too many nodes')
    if (!node || typeof node !== 'object' || Array.isArray(node))
      return void issues.push(where + ': not a node')
    const n = node as RichNode
    if (typeof n.type !== 'string' || !richNodeTypes.has(n.type))
      return void issues.push(where + ': unknown node ' + String(n.type))
    attrIssues(n.attrs, where, issues)
    if (n.type === 'image' && n.attrs) {
      const { src, item } = n.attrs as { src?: unknown; item?: unknown }
      if (
        item !== undefined &&
        item !== null &&
        (typeof item !== 'string' || !/^[0-9a-f-]{36}$/i.test(item))
      )
        issues.push(where + ': invalid asset reference')
      if (
        src !== undefined &&
        src !== null &&
        typeof src === 'string' &&
        /^(javascript|vbscript):/i.test(src.trim())
      )
        issues.push(where + ': unsafe image source')
    }
    if (n.text !== undefined) {
      if (n.type !== 'text' || typeof n.text !== 'string') issues.push(where + ': text on non-text node')
      else textSize += n.text.length
      if (textSize > RICH_LIMITS.text) issues.push('Document text too large')
    }
    if (n.marks !== undefined) {
      if (!Array.isArray(n.marks) || n.marks.length > 20) issues.push(where + ': invalid marks')
      else
        for (const m of n.marks) {
          if (!m || typeof m.type !== 'string' || !richMarkTypes.has(m.type)) {
            issues.push(where + ': unknown mark ' + String(m?.type))
            continue
          }
          attrIssues(m.attrs, where + ' mark ' + m.type, issues)
          if (m.type === 'link' && !isSafeLink(m.attrs?.href)) issues.push(where + ': unsafe link')
        }
    }
    if (n.content !== undefined) {
      if (!Array.isArray(n.content)) return void issues.push(where + ': content must be a list')
      n.content.forEach((c, i) => walk(c, depth + 1, where + '/' + i))
    }
  }
  walk(root, 0, 'doc')
  if (!issues.length && (root as RichNode).type !== 'doc') issues.push('Root must be a doc node')
  return issues
}
