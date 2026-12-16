// Clipboard behavior for Docs.
//   • Copy/cut add a native DevDrive fragment next to ProseMirror's HTML and plain text.
//   • Paste prefers a fragment from another DevDrive file (tables from Sheets, charts, slides), then
//     sanitized HTML with foreign styles normalized, then plain text (Markdown is formatted, with a
//     one-click way back to plain text). Mod+Shift+V pastes plain text.
//   • Pasted or dropped image files are uploaded and inserted.
//   • Suggestion marks never travel through the clipboard (the visible text is pasted).
import { Extension } from '@tiptap/react'
import { Fragment as PMFragment, Slice, type Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { undo } from '@tiptap/pm/history'
import { FRAGMENT_MIME, fragmentToDoc, parseFragment, type Fragment } from '../interop/fragments'
import { sanitizeHtml } from '../clipboard'
import type { RichNode } from '../model/richtext'
import { knownFont, luminance, toHex, toPoints } from './extensions'
import { stripSuggestions } from './suggestionsCore'

export type PasteOptions = {
  /** The current file, so pastes from the same file keep block IDs and use ProseMirror's path. */
  item: string
  name: string
  notify: (message: string, action?: { label: string; run: () => void }) => void
  /** Upload image files and insert them at `pos` (or the selection). */
  images: (files: File[], pos?: number) => void
  /** Parse Markdown to document JSON. */
  markdown: (text: string) => RichNode | null
}

export const pasteKey = new PluginKey('docPaste')

/** Rough Markdown detection for plain-text pastes: at least two distinct Markdown signals. */
export function looksLikeMarkdown(text: string) {
  if (text.length > 2_000_000) return false
  const signals = [
    /^#{1,6}\s+\S/m,
    /^\s*[-*+]\s+\S/m,
    /^\s*\d+[.)]\s+\S/m,
    /^>\s+\S/m,
    /^```/m,
    /^\|.*\|\s*$/m,
    /\*\*[^*\n]+\*\*/,
    /\[[^\]\n]+\]\([^)\s]+\)/,
    /^\s*[-*]\s+\[[ xX]\]\s/m,
  ]
  const hits = signals.filter((r) => r.test(text)).length
  return hits >= 2 || (/^#{1,6}\s+\S/m.test(text) && text.includes('\n'))
}

/**
 * Normalize foreign HTML so it adopts the document's look: drop near-black or near-white text colors
 * (default text and text that would vanish on paper), unknown fonts, background colors that are not
 * highlights, and layout styles; unwrap Google Docs' non-bold <b> wrapper.
 */
/** Hex colour with little saturation (white, greys, black). */
function grey(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return Math.max(r, g, b) - Math.min(r, g, b) < 24
}

export function normalizeForeignHtml(html: string): string {
  if (typeof DOMParser === 'undefined') return html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const b of Array.from(doc.querySelectorAll('b, strong'))) {
    const w = (b as HTMLElement).style.fontWeight
    if (w === 'normal' || w === '400') b.replaceWith(...Array.from(b.childNodes))
  }
  for (const el of Array.from(doc.body.querySelectorAll<HTMLElement>('[style]'))) {
    const s = el.style
    const color = toHex(s.color)
    if (s.color && (!color || luminance(color) < 0.02 || luminance(color) > 0.8))
      s.removeProperty('color')
    if (s.fontFamily && !knownFont(s.fontFamily)) s.removeProperty('font-family')
    const size = toPoints(s.fontSize)
    if (s.fontSize && (!size || Math.abs(size - 11) < 0.6 || size === 12)) s.removeProperty('font-size')
    const bg = toHex(s.backgroundColor)
    // Keep coloured highlights (yellow is very light); drop white, grey and black page backgrounds.
    if (s.backgroundColor && (!bg || (grey(bg) && (luminance(bg) > 0.85 || luminance(bg) < 0.05))))
      s.removeProperty('background-color')
    for (const prop of [
      'margin',
      'margin-left',
      'margin-right',
      'margin-top',
      'margin-bottom',
      'padding',
      'line-height',
      'white-space',
    ])
      s.removeProperty(prop)
    if (!el.getAttribute('style')?.trim()) el.removeAttribute('style')
  }
  return doc.body.innerHTML
}

/** Remove suggestion marks and block suggestions from a slice (keeping the visible text). */
export function stripSliceSuggestions(slice: Slice): Slice {
  const strip = (fragment: PMFragment): PMFragment => {
    const out: PMNode[] = []
    fragment.forEach((node) => {
      if (node.isInline) {
        if (node.marks.some((m) => m.type.name === 'deletion')) return
        const marks = node.marks.filter(
          (m) => m.type.name !== 'insertion' && m.type.name !== 'formatChange',
        )
        out.push(marks.length === node.marks.length ? node : node.mark(marks))
        return
      }
      const attrs = node.attrs.suggestion ? { ...node.attrs, suggestion: null } : node.attrs
      out.push(node.type.create(attrs, strip(node.content), node.marks))
    })
    return PMFragment.from(out)
  }
  return new Slice(strip(slice.content), slice.openStart, slice.openEnd)
}

/** Nodes for a fragment from another file, without suggestions. */
export function fragmentNodes(fragment: Fragment): RichNode[] {
  const nodes = fragmentToDoc(fragment)
  if (!nodes.length) return []
  return stripSuggestions({ type: 'doc', content: nodes }).content ?? []
}

function insertJson(view: EditorView, nodes: RichNode[]) {
  const schema = view.state.schema
  const content = PMFragment.fromArray(nodes.map((n) => schema.nodeFromJSON(n)))
  const inlineOnly = nodes.every((n) => schema.nodes[n.type]?.isInline)
  // A leading paragraph merges into the text at the caret; other leading blocks (headings, lists,
  // tables) stay blocks instead of being flattened into the current paragraph.
  const open = Slice.maxOpen(content)
  const slice = inlineOnly
    ? new Slice(content, 0, 0)
    : new Slice(content, nodes[0]?.type === 'paragraph' ? open.openStart : 0, open.openEnd)
  view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView().setMeta('uiEvent', 'paste'))
}

export const DocPaste = Extension.create<PasteOptions>({
  name: 'docPaste',
  addOptions: () => ({
    item: '',
    name: '',
    notify: () => {},
    images: () => {},
    markdown: () => null,
  }),
  addProseMirrorPlugins() {
    const options = this.options
    let notes: string[] = []
    let plainNext = false
    let copied: string | null = null
    return [
      new Plugin({
        key: pasteKey,
        view(view) {
          // Capture the selection before ProseMirror's own copy/cut handler, add the fragment after it.
          const capture = () => {
            const slice = view.state.selection.content()
            if (!slice.size) return void (copied = null)
            const nodes: RichNode[] = []
            slice.content.forEach((n) => nodes.push(n.toJSON() as RichNode))
            const fragment: Fragment = {
              v: 1,
              source: { item: options.item, kind: 'doc', name: options.name },
              doc: nodes,
            }
            copied = JSON.stringify(fragment)
          }
          const attach = (e: Event) => {
            const data = (e as ClipboardEvent).clipboardData
            if (data && copied && e.defaultPrevented) data.setData(FRAGMENT_MIME, copied)
            copied = null
          }
          view.dom.addEventListener('copy', capture, true)
          view.dom.addEventListener('cut', capture, true)
          view.dom.addEventListener('copy', attach)
          view.dom.addEventListener('cut', attach)
          return {
            destroy() {
              view.dom.removeEventListener('copy', capture, true)
              view.dom.removeEventListener('cut', capture, true)
              view.dom.removeEventListener('copy', attach)
              view.dom.removeEventListener('cut', attach)
            },
          }
        },
        props: {
          handleKeyDown(_view, event) {
            plainNext =
              (event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'v'
            return false
          },
          transformPastedHTML(html) {
            notes = []
            // ProseMirror's own clipboard HTML (this or another DevDrive doc) is trusted as-is.
            if (html.includes('data-pm-slice')) return html
            const clean = sanitizeHtml(html)
            notes = clean.notes
            return normalizeForeignHtml(clean.html)
          },
          transformPasted(slice) {
            return stripSliceSuggestions(slice)
          },
          handlePaste(view, event) {
            const plain = plainNext
            plainNext = false
            const data = event.clipboardData
            if (!data || !view.editable) return false
            const files = Array.from(data.files ?? []).filter((f) => f.type.startsWith('image/'))
            const html = data.getData('text/html')
            if (files.length && !html) {
              options.images(files)
              return true
            }
            if (plain) {
              if (notes.length || html) options.notify('Pasted without formatting')
              return false
            }
            const raw = data.getData(FRAGMENT_MIME)
            const fragment = raw ? parseFragment(raw) : null
            if (fragment && fragment.source?.item !== options.item) {
              const nodes = fragmentNodes(fragment)
              if (nodes.length) {
                insertJson(view, nodes)
                const from = fragment.source?.name ? ' from ' + fragment.source.name : ''
                options.notify(
                  fragment.cells
                    ? 'Pasted cells as a table' + from
                    : fragment.chart
                      ? 'Pasted chart snapshot' + from
                      : 'Pasted' + from,
                )
                return true
              }
            }
            const text = data.getData('text/plain')
            if (!html && !fragment && text && looksLikeMarkdown(text)) {
              const parsed = options.markdown(text)
              if (parsed?.content?.length) {
                insertJson(view, parsed.content)
                const after = view.state.doc
                options.notify('Formatted pasted Markdown', {
                  label: 'Paste as plain text',
                  run: () => {
                    // Only while nothing else changed: undo the formatted paste, paste the raw text.
                    if (view.isDestroyed || view.state.doc !== after) return
                    undo(view.state, view.dispatch)
                    view.pasteText(text)
                  },
                })
                return true
              }
            }
            if (notes.length) options.notify(notes.join(' · '))
            return false
          },
          handleDrop(view, event, _slice, moved) {
            if (moved || !view.editable) return false
            const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
              f.type.startsWith('image/'),
            )
            if (!files.length) return false
            const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
            options.images(files, pos)
            event.preventDefault()
            return true
          },
        },
      }),
    ]
  },
})
