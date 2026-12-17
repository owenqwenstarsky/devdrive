// Markdown for documents without an editor or a DOM, for the server (agents read and write Docs as
// Markdown). Uses the same extensions as the editor, so output matches Export → Markdown in the app
// and parsed content is checked against the editor's schema.
import { getSchema, resolveExtensions } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import type { Schema } from '@tiptap/pm/model'
import { blockTypesWithId } from '../model/blocks'
import { freshIds, ID_PATTERN } from '../model/ids'
import { richTextIssues, type RichNode } from '../model/richtext'
import type { DocFile } from '../model/v2'
import { docExtensions } from './extensions'
import { acceptAllSuggestions, listSuggestions } from './suggestionsCore'

let cached: { manager: MarkdownManager; schema: Schema } | undefined
const core = () => {
  if (!cached) {
    const extensions = resolveExtensions(docExtensions())
    cached = { manager: new MarkdownManager({ extensions }), schema: getSchema(extensions) }
  }
  return cached
}
const markdown = () => core().manager

/** Markdown for one tab's content, with pending suggestions accepted (as the app exports it). */
export function docToMarkdown(doc: RichNode): string {
  return markdown()
    .serialize(acceptAllSuggestions(doc) as never)
    .trim()
}

/**
 * Markdown for a whole document. A document with several tabs gets an HTML comment before each tab,
 * naming it, so tabs can be told apart and addressed by id.
 */
export function fileToMarkdown(file: DocFile, tab?: string): string {
  const tabs = tab ? file.tabs.filter((t) => t.id === tab) : file.tabs
  if (tabs.length === 1 && file.tabs.length === 1) return docToMarkdown(tabs[0].doc)
  return tabs
    .map((t) => `<!-- tab ${JSON.stringify(t.title)} id=${t.id} -->\n\n` + docToMarkdown(t.doc))
    .join('\n\n')
}

/**
 * A tab's content from Markdown, without an editor: parsed with the editor's extensions, checked
 * against its schema, with every block given an id not in `taken` (ids already in the document).
 * Returns null when the text can't be turned into a valid document.
 */
export function markdownToDoc(text: string, taken: Iterable<string> = []): RichNode | null {
  const { manager, schema } = core()
  let node
  try {
    const json = manager.parse(text.replace(/\r\n?/g, '\n')) as RichNode
    // Content the parser leaves at the top level without a block (an image's description, say)
    // goes into a paragraph, as the editor does when it loads it.
    const blocks: RichNode[] = []
    const wrapped = new Set<RichNode>()
    for (const n of json.content ?? []) {
      const last = blocks.at(-1)
      if (!schema.nodes[n.type]?.isInline) blocks.push(n)
      else if (last && wrapped.has(last)) last.content!.push(n)
      else {
        const p: RichNode = { type: 'paragraph', content: [n] }
        wrapped.add(p)
        blocks.push(p)
      }
    }
    node = schema.nodeFromJSON({
      type: 'doc',
      content: blocks.length ? blocks : [{ type: 'paragraph' }],
    })
    node.check()
  } catch {
    return null
  }
  const doc = node.toJSON() as RichNode
  withBlockIds(doc, taken)
  return richTextIssues(doc).length ? null : doc
}

/** Ids of every block in a tab's content. */
export function blockIds(doc: RichNode): string[] {
  const out: string[] = []
  const walk = (n: RichNode) => {
    if (typeof n.attrs?.id === 'string') out.push(n.attrs.id)
    n.content?.forEach(walk)
  }
  walk(doc)
  return out
}

/** Gives every block without a valid, unique id a fresh one, as the editor does on load. */
function withBlockIds(doc: RichNode, taken: Iterable<string>) {
  const seen = new Set(taken)
  const missing: RichNode[] = []
  const walk = (n: RichNode) => {
    if (blockTypesWithId.has(n.type) && n.attrs && 'id' in n.attrs) {
      const id = n.attrs.id
      if (typeof id === 'string' && ID_PATTERN.test(id) && !seen.has(id)) seen.add(id)
      else missing.push(n)
    }
    n.content?.forEach(walk)
  }
  walk(doc)
  const ids = freshIds(missing.length, seen, 'b')
  // Nodes share their schema's default attributes object, so each gets its own copy.
  missing.forEach((n, i) => (n.attrs = { ...n.attrs, id: ids[i] }))
}

/** What Markdown features will be changed or dropped on import. */
export function markdownImportLosses(text: string): string[] {
  const out: string[] = []
  if (/^---\n[\s\S]*?\n---\s*$/m.test(text.slice(0, 4000)) && text.startsWith('---'))
    out.push('Front matter at the top is kept as plain text')
  if (/<(div|span|table|iframe|script|style|video|audio|details|summary|font|center)\b/i.test(text))
    out.push('Raw HTML is converted where possible and otherwise removed')
  if (/\[\^[^\]]+\]/.test(text)) out.push('Markdown footnotes become plain text')
  if (/\$\$[\s\S]+?\$\$|\\\(|\\\[/.test(text)) out.push('Math is kept as plain text')
  if (/!\[[^\]]*\]\((?!https?:|devdrive:)[^)]+\)/.test(text))
    out.push('Images with relative paths can’t be loaded and show a placeholder')
  if (/^\s*:\s+\S/m.test(text)) out.push('Definition lists become paragraphs')
  if (/^(\s*)(?:[-*+]|\d+\.)\s[\s\S]*?^\1\s{8,}\S/m.test(text))
    out.push('Deeply indented lines may be read as code')
  return out
}

/** What will be lost when replacing a tab's content (comments, suggestions, references). */
export function replacementLosses(current: RichNode, anchoredThreads: number): string[] {
  const out: string[] = []
  if (anchoredThreads)
    out.push(
      anchoredThreads +
        (anchoredThreads === 1 ? ' comment loses its place' : ' comments lose their place') +
        ' in the text',
    )
  const pending = listSuggestions(current).length
  if (pending) out.push(pending + (pending === 1 ? ' suggestion is' : ' suggestions are') + ' discarded')
  const types = new Set<string>()
  const walk = (n: RichNode) => {
    types.add(n.type)
    n.content?.forEach(walk)
  }
  walk(current)
  if (types.has('footnoteReference')) out.push('Footnotes are removed')
  if (types.has('image')) out.push('Images in this tab are removed')
  return out
}
