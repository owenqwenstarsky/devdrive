// Find and replace for Docs: match highlighting as decorations, case and whole-word options, regular
// expressions, and replace-all as a single undo step. The shell's FindReplace bar drives the adapter.
import { useMemo } from 'react'
import { Extension, type Editor } from '@tiptap/react'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { useFind, type FindAdapter, type FindOptions } from '../shell/slots'
import { textIndex } from './Anchors'

export type Match = { from: number; to: number }
export const MATCH_LIMIT = 10_000

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Build the search expression, or null for an empty or invalid query. */
export function searchRegex(query: string, options: FindOptions): RegExp | null {
  if (!query) return null
  const source = options.regex ? query : escape(query)
  const body = options.wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])` : source
  try {
    return new RegExp(body, 'gu' + (options.caseSensitive ? '' : 'i'))
  } catch {
    return null
  }
}

/** Every match of `query` within textblocks (matches never span blocks). */
export function findMatches(
  doc: PMNode,
  query: string,
  options: FindOptions,
  limit = MATCH_LIMIT,
): Match[] {
  const re = searchRegex(query, options)
  if (!re) return []
  const index = textIndex(doc)
  const out: Match[] = []
  for (let m = re.exec(index.text); m; m = re.exec(index.text)) {
    if (!m[0].length) {
      re.lastIndex++
      continue
    }
    const a = m.index,
      b = m.index + m[0].length - 1
    let crosses = false
    for (let k = a; k <= b && !crosses; k++) if (index.seps.has(k)) crosses = true
    if (crosses) continue
    out.push({ from: index.pos[a], to: index.pos[b] + 1 })
    if (out.length >= limit) break
  }
  return out
}

/** Replacement text for a match (expands $1, $& for regular expressions). */
export function replacementFor(
  matched: string,
  replacement: string,
  query: string,
  options: FindOptions,
) {
  if (!options.regex) return replacement
  const re = searchRegex(query, options)
  if (!re) return replacement
  return matched.replace(new RegExp(re.source, re.flags.replace('g', '')), replacement)
}

type SearchState = {
  query: string
  options: FindOptions
  matches: Match[]
  current: number
  deco: DecorationSet
}
export const searchKey = new PluginKey<SearchState>('docSearch')
const EMPTY: FindOptions = { caseSensitive: false, wholeWord: false }

function decorate(doc: PMNode, matches: Match[], current: number) {
  return DecorationSet.create(
    doc,
    matches.map((m, i) =>
      Decoration.inline(m.from, m.to, { class: 'doc-match' + (i === current ? ' is-current' : '') }),
    ),
  )
}

export const SearchHighlight = Extension.create({
  name: 'docSearch',
  addProseMirrorPlugins() {
    return [
      new Plugin<SearchState>({
        key: searchKey,
        state: {
          init: () => ({
            query: '',
            options: EMPTY,
            matches: [],
            current: -1,
            deco: DecorationSet.empty,
          }),
          apply(tr, value, _old, state) {
            const meta = tr.getMeta(searchKey) as Partial<SearchState> | undefined
            if (!meta && !(tr.docChanged && value.query)) return value
            const query = meta?.query ?? value.query
            const options = meta?.options ?? value.options
            const matches =
              meta?.query !== undefined || meta?.options || tr.docChanged
                ? findMatches(state.doc, query, options)
                : value.matches
            let current = meta?.current ?? value.current
            if (meta?.query !== undefined && meta.current === undefined) {
              const at = state.selection.from
              current = matches.findIndex((m) => m.from >= at)
              if (current < 0) current = matches.length ? 0 : -1
            }
            if (current >= matches.length) current = matches.length ? 0 : -1
            return { query, options, matches, current, deco: decorate(state.doc, matches, current) }
          },
        },
        props: { decorations: (state) => searchKey.getState(state)?.deco },
      }),
    ]
  },
})

export function searchState(state: EditorState) {
  return searchKey.getState(state)
}

/** The find adapter for an editor. Replace is offered only when the document is editable. */
export function createFindAdapter(editor: Editor, canReplace: () => boolean): FindAdapter {
  const st = () => searchKey.getState(editor.state)!
  const reveal = (i: number) => {
    const s = st()
    const m = s.matches[i]
    if (!m) return
    const tr = editor.state.tr.setMeta(searchKey, { current: i }).setMeta('addToHistory', false)
    tr.setSelection(TextSelection.create(tr.doc, m.from, m.to)).scrollIntoView()
    editor.view.dispatch(tr)
  }
  const adapter: FindAdapter = {
    search(query, options) {
      editor.view.dispatch(
        editor.state.tr.setMeta(searchKey, { query, options }).setMeta('addToHistory', false),
      )
      const s = st()
      if (s.current >= 0) reveal(s.current)
      return s.matches.length
    },
    current: () => st()?.current ?? -1,
    next() {
      const s = st()
      if (s.matches.length) reveal((s.current + 1) % s.matches.length)
    },
    previous() {
      const s = st()
      if (s.matches.length) reveal((s.current - 1 + s.matches.length) % s.matches.length)
    },
    clear() {
      editor.view.dispatch(
        editor.state.tr.setMeta(searchKey, { query: '' }).setMeta('addToHistory', false),
      )
    },
  }
  adapter.replace = (replacement) => {
    if (!canReplace()) return
    const s = st()
    const m = s.matches[s.current]
    if (!m) return
    const text = editor.state.doc.textBetween(m.from, m.to)
    const rep = replacementFor(text, replacement, s.query, s.options)
    const tr = editor.state.tr
    if (rep) tr.insertText(rep, m.from, m.to)
    else tr.delete(m.from, m.to)
    editor.view.dispatch(tr)
    const after = st()
    const next = after.matches.findIndex((x) => x.from >= tr.mapping.map(m.to))
    if (next >= 0) reveal(next)
    else if (after.matches.length) reveal(0)
  }
  adapter.replaceAll = (replacement) => {
    if (!canReplace()) return 0
    const s = st()
    if (!s.matches.length) return 0
    const tr = editor.state.tr
    for (const m of [...s.matches].reverse()) {
      const rep = replacementFor(tr.doc.textBetween(m.from, m.to), replacement, s.query, s.options)
      if (rep) tr.insertText(rep, m.from, m.to)
      else tr.delete(m.from, m.to)
    }
    editor.view.dispatch(tr)
    return s.matches.length
  }
  return adapter
}

/** Register the find adapter with the shell while the editor is mounted. */
export function useDocFind(editor: Editor | null, editable: boolean) {
  const adapter = useMemo(
    () => (editor ? createFindAdapter(editor, () => editor.isEditable) : null),
    [editor],
  )
  const exposed = useMemo(() => {
    if (!adapter) return null
    if (editable) return adapter
    const { replace: _r, replaceAll: _a, ...rest } = adapter
    return rest
  }, [adapter, editable])
  useFind(exposed)
}
