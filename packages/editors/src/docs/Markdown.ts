// Markdown exchange. Import can insert at the cursor or replace the tab, and both directions report
// what will not survive before anything changes.
import type { Editor } from '@tiptap/react'
import type { RichNode } from '../model/richtext'
import { richTextIssues } from '../model/richtext'
import { acceptAllSuggestions, listSuggestions } from './suggestionsCore'

export type MarkdownSummary = {
  headings: number
  paragraphs: number
  lists: number
  tables: number
  images: number
  links: number
  code: number
}
export type MarkdownReport = { summary: MarkdownSummary; losses: string[] }

/** Parse Markdown with the editor's Markdown extension. Returns null when unavailable or invalid. */
export function parseMarkdown(editor: Editor, text: string): RichNode | null {
  try {
    const json = editor.markdown?.parse(text.replace(/\r\n?/g, '\n')) as RichNode | undefined
    if (!json || json.type !== 'doc') return null
    if (!json.content?.length) json.content = [{ type: 'paragraph' }]
    return richTextIssues(json).length ? null : json
  } catch {
    return null
  }
}

function count(doc: RichNode): MarkdownSummary {
  const s: MarkdownSummary = {
    headings: 0,
    paragraphs: 0,
    lists: 0,
    tables: 0,
    images: 0,
    links: 0,
    code: 0,
  }
  const walk = (n: RichNode) => {
    if (n.type === 'heading') s.headings++
    else if (n.type === 'paragraph') s.paragraphs++
    else if (n.type === 'bulletList' || n.type === 'orderedList' || n.type === 'taskList') s.lists++
    else if (n.type === 'table') s.tables++
    else if (n.type === 'image') s.images++
    else if (n.type === 'codeBlock') s.code++
    if (n.marks?.some((m) => m.type === 'link')) s.links++
    n.content?.forEach(walk)
  }
  walk(doc)
  return s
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

export function analyzeMarkdownImport(
  editor: Editor,
  text: string,
): { doc: RichNode | null; report: MarkdownReport } {
  const doc = parseMarkdown(editor, text)
  const losses = markdownImportLosses(text)
  if (!doc) losses.unshift('The file couldn’t be read as Markdown')
  return { doc, report: { summary: doc ? count(doc) : count({ type: 'doc' }), losses } }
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

/** Features of the document that Markdown cannot represent. */
export function markdownExportLosses(doc: RichNode): string[] {
  const marks = new Set<string>()
  const nodes = new Set<string>()
  const attrs = new Set<string>()
  const walk = (n: RichNode) => {
    nodes.add(n.type)
    for (const m of n.marks ?? []) marks.add(m.type)
    for (const k of [
      'textAlign',
      'lineHeight',
      'indent',
      'spaceBefore',
      'spaceAfter',
      'background',
      'borders',
    ])
      if (n.attrs?.[k] !== null && n.attrs?.[k] !== undefined) attrs.add(k)
    if ((n.attrs?.colspan as number) > 1 || (n.attrs?.rowspan as number) > 1) attrs.add('merge')
    n.content?.forEach(walk)
  }
  walk(doc)
  const out: string[] = []
  if (marks.has('textStyle')) out.push('Fonts, sizes and text colors')
  if (marks.has('highlight')) out.push('Highlights')
  if (marks.has('underline')) out.push('Underline')
  if (marks.has('subscript') || marks.has('superscript')) out.push('Subscript and superscript')
  if (
    attrs.has('textAlign') ||
    attrs.has('lineHeight') ||
    attrs.has('indent') ||
    attrs.has('spaceBefore') ||
    attrs.has('spaceAfter')
  )
    out.push('Alignment, spacing and indents')
  if (nodes.has('pageBreak') || nodes.has('sectionBreak')) out.push('Page and section breaks')
  if (nodes.has('tableOfContents')) out.push('Table of contents')
  if (nodes.has('footnoteReference')) out.push('Footnotes (written inline in parentheses)')
  if (nodes.has('crossReference') || nodes.has('bookmark')) out.push('Bookmarks and cross-references')
  if (nodes.has('bibliography')) out.push('Bibliography (citations stay as text)')
  if (nodes.has('subtitle')) out.push('Subtitle style')
  if (attrs.has('background') || attrs.has('borders') || attrs.has('merge'))
    out.push('Table colors, borders and merged cells')
  if (nodes.has('image')) out.push('Images from Drive become devdrive: links')
  if (marks.has('insertion') || marks.has('deletion') || marks.has('formatChange'))
    out.push('Pending suggestions are exported as if accepted')
  out.push('Comments are not included')
  return out
}

/** Markdown for a tab (suggestions accepted). */
export function toMarkdown(editor: Editor, doc: RichNode): string {
  const accepted = acceptAllSuggestions(doc)
  return editor.markdown?.serialize(accepted as never) ?? ''
}

/** Trigger a browser download. */
export function downloadText(text: string, name: string, type = 'text/markdown') {
  const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
