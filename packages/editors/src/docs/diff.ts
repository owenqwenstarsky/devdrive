// Version comparison for documents: block-level by stable block ID, per tab, plus page setup,
// styles and tab list changes. Pure JSON, used by the History panel and Compare versions.
import type { RichNode } from '../model/richtext'
import type { DocFile } from '../model/v2'
import type { DiffChange, DiffResult } from '../session/diff'

const LEAF_BLOCKS = new Set([
  'paragraph',
  'heading',
  'title',
  'subtitle',
  'codeBlock',
  'image',
  'horizontalRule',
  'pageBreak',
  'sectionBreak',
  'tableOfContents',
  'bibliography',
  'figcaption',
  'embed',
])
const NAMES: Record<string, string> = {
  paragraph: 'Paragraph',
  heading: 'Heading',
  title: 'Title',
  subtitle: 'Subtitle',
  codeBlock: 'Code block',
  image: 'Image',
  horizontalRule: 'Horizontal line',
  pageBreak: 'Page break',
  sectionBreak: 'Section break',
  tableOfContents: 'Contents',
  bibliography: 'Bibliography',
  figcaption: 'Caption',
  embed: 'Embed',
}

type Block = { key: string; id?: string; type: string; text: string; json: string; label: string }

export function textOf(n: RichNode): string {
  if (n.type === 'text') return n.text ?? ''
  if (n.type === 'hardBreak') return '\n'
  if (n.type === 'image') return String(n.attrs?.alt ?? '')
  return (n.content ?? []).map(textOf).join('')
}
export function snippet(text: string, max = 80) {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}

/** Leaf blocks (textblocks and atom blocks) in document order, keyed by ID (or position). */
export function flattenBlocks(doc: RichNode): Block[] {
  const out: Block[] = []
  const counts = new Map<string, number>()
  const walk = (n: RichNode, path: string, context: string) => {
    if (LEAF_BLOCKS.has(n.type)) {
      const n2 = (counts.get(n.type) ?? 0) + 1
      counts.set(n.type, n2)
      const id = typeof n.attrs?.id === 'string' ? n.attrs.id : undefined
      const base = NAMES[n.type] ?? n.type
      const name = n.type === 'heading' ? 'Heading ' + (n.attrs?.level ?? 1) : base
      out.push({
        key: id ?? '@' + path,
        id,
        type: n.type,
        text: textOf(n),
        json: JSON.stringify(n),
        label: (context ? context + ' · ' : '') + name + (n.type === 'paragraph' ? ' ' + n2 : ''),
      })
      return
    }
    const ctx =
      n.type === 'table'
        ? 'Table'
        : n.type === 'bulletList' || n.type === 'orderedList' || n.type === 'taskList'
          ? 'List'
          : context
    n.content?.forEach((c, i) => walk(c, path + '.' + i, ctx))
  }
  walk(doc, 'd', '')
  return out
}

/** Longest common subsequence of keys (for detecting moved blocks). */
function lcs(a: string[], b: string[]): Set<string> {
  const n = a.length,
    m = b.length
  // Bound the quadratic table for very large documents: fall back to order-of-first-appearance.
  if (n * m > 4_000_000) {
    const keep = new Set<string>()
    let j = 0
    for (const k of a) {
      while (j < m && b[j] !== k) j++
      if (j < m) {
        keep.add(k)
        j++
      }
    }
    return keep
  }
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const keep = new Set<string>()
  let i = 0,
    j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      keep.add(a[i])
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++
    else j++
  }
  return keep
}

/** Compare two documents tab by tab. */
export function diffDocs(a: DocFile, b: DocFile): DiffResult {
  const changes: DiffChange[] = []
  const multi = a.tabs.length > 1 || b.tabs.length > 1
  const aTabs = new Map(a.tabs.map((t) => [t.id, t]))
  const bTabs = new Map(b.tabs.map((t) => [t.id, t]))
  for (const t of b.tabs) {
    const old = aTabs.get(t.id)
    if (!old) {
      changes.push({
        kind: 'added',
        label: 'Tab “' + t.title + '”',
        after: snippet(textOf(t.doc)),
        location: { tab: t.id },
      })
      continue
    }
    if (old.title !== t.title)
      changes.push({
        kind: 'changed',
        label: 'Tab name',
        before: old.title,
        after: t.title,
        location: { tab: t.id },
      })
    const prefix = multi ? t.title + ' · ' : ''
    const before = flattenBlocks(old.doc)
    const after = flattenBlocks(t.doc)
    const beforeMap = new Map(before.map((x) => [x.key, x]))
    const afterMap = new Map(after.map((x) => [x.key, x]))
    const common = after.filter((x) => beforeMap.has(x.key)).map((x) => x.key)
    const stable = lcs(
      before.filter((x) => afterMap.has(x.key)).map((x) => x.key),
      common,
    )
    for (const x of before)
      if (!afterMap.has(x.key))
        changes.push({
          kind: 'removed',
          label: prefix + x.label,
          before: snippet(x.text) || undefined,
          location: { tab: t.id, selection: { block: x.id } },
        })
    for (const x of after) {
      const was = beforeMap.get(x.key)
      const location = { tab: t.id, selection: { block: x.id } }
      if (!was) {
        changes.push({
          kind: 'added',
          label: prefix + x.label,
          after: snippet(x.text) || undefined,
          location,
        })
        continue
      }
      if (!stable.has(x.key))
        changes.push({
          kind: 'moved',
          label: prefix + x.label,
          after: snippet(x.text) || undefined,
          location,
        })
      if (was.json !== x.json)
        changes.push({
          kind: 'changed',
          label: prefix + x.label + (was.text === x.text ? ' (formatting)' : ''),
          before: snippet(was.text),
          after: snippet(x.text),
          location,
        })
    }
  }
  for (const t of a.tabs)
    if (!bTabs.has(t.id))
      changes.push({ kind: 'removed', label: 'Tab “' + t.title + '”', before: snippet(textOf(t.doc)) })
  const aOrder = a.tabs.map((t) => t.id).filter((id) => bTabs.has(id))
  const bOrder = b.tabs.map((t) => t.id).filter((id) => aTabs.has(id))
  if (aOrder.join() !== bOrder.join()) changes.push({ kind: 'moved', label: 'Tab order' })
  if (JSON.stringify(a.page) !== JSON.stringify(b.page))
    changes.push({
      kind: 'changed',
      label: 'Page setup',
      before: describePage(a.page),
      after: describePage(b.page),
    })
  for (const key of new Set([...Object.keys(a.styles), ...Object.keys(b.styles)])) {
    const x = (a.styles as Record<string, unknown>)[key],
      y = (b.styles as Record<string, unknown>)[key]
    if (JSON.stringify(x) !== JSON.stringify(y))
      changes.push({ kind: 'changed', label: 'Style “' + styleName(key) + '”' })
  }
  return { summary: summarize(changes), changes }
}

function styleName(key: string) {
  return key === 'normal'
    ? 'Normal text'
    : key.startsWith('h')
      ? 'Heading ' + key.slice(1)
      : key[0].toUpperCase() + key.slice(1)
}
function describePage(p: DocFile['page']) {
  return p.mode === 'pageless'
    ? 'Pageless'
    : p.size.toUpperCase() + ' ' + p.orientation + (p.columns > 1 ? ', ' + p.columns + ' columns' : '')
}
function summarize(changes: DiffChange[]) {
  if (!changes.length) return 'No differences'
  const count = (k: DiffChange['kind']) => changes.filter((c) => c.kind === k).length
  const parts = (
    [
      ['added', count('added')],
      ['removed', count('removed')],
      ['changed', count('changed')],
      ['moved', count('moved')],
    ] as const
  )
    .filter(([, n]) => n)
    .map(([k, n]) => n + ' ' + k)
  return parts.join(', ')
}
