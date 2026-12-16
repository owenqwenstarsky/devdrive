// Review anchors for Docs. A comment target stores block ID + offset for both ends plus the quoted
// text and up to 32 characters of context on either side. While the document is open, anchors are
// tracked through ProseMirror position mapping, so a comment on the second of two identical phrases
// stays on it whatever is edited elsewhere. On open, targets resolve by block ID first and fall back
// to a context-scored quote search that refuses ambiguous matches rather than stealing another phrase.
import { Extension } from '@tiptap/react'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { NodeSelection } from '@tiptap/pm/state'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { CommentTarget } from '../session/types'
import { perDoc } from './extensions'
import { captureDocTarget, resolveDocTarget } from '../review/anchors'

export type DocTarget = Extract<CommentTarget, { kind: 'doc' }>
export type Range = { from: number; to: number }
const SEP = '\n'
const OBJ = '￼'

/**
 * Plain text of the document (used by find) with the document position of each UTF-16 unit. Textblocks are
 * separated by '\n' entries (listed in `seps`) whose position is the end of the previous block, so
 * positions never decrease.
 */
export function textIndex(doc: PMNode) {
  return perDoc(doc, 'textIndex', () => {
    let text = ''
    const pos: number[] = []
    const seps = new Set<number>()
    let last = -1
    doc.descendants((node, p) => {
      if (!node.isTextblock) return true
      if (last >= 0) {
        seps.add(text.length)
        text += SEP
        pos.push(last)
      }
      node.forEach((child, offset) => {
        const at = p + 1 + offset
        if (child.isText) {
          text += child.text
          for (let k = 0; k < child.text!.length; k++) pos.push(at + k)
        } else {
          text += child.type.name === 'hardBreak' ? SEP : OBJ
          pos.push(at)
        }
      })
      last = p + node.nodeSize - 1
      return false
    })
    return { text, pos, seps }
  })
}

/*
 * Capture and resolution are shared with the review panel and the server (review/anchors.ts), so
 * offsets and matching rules are identical everywhere a target is read.
 */
export { captureDocTarget, resolveDocTarget }

/* ───────────────────────── Tracking plugin ───────────────────────── */

export type TrackedAnchor = {
  id: string
  from: number
  to: number
  active: boolean
  key: string
  lost: boolean
}
type AnchorState = { anchors: TrackedAnchor[]; deco: DecorationSet; flash: Range | null }
export const anchorKey = new PluginKey<AnchorState>('docAnchors')

function decorate(doc: PMNode, anchors: TrackedAnchor[], flash: Range | null) {
  const decos: Decoration[] = []
  for (const a of anchors) {
    if (a.lost || a.from >= a.to) continue
    decos.push(
      Decoration.inline(a.from, a.to, {
        class: 'doc-anchor' + (a.active ? ' is-active' : ''),
        'data-thread': a.id,
      }),
    )
  }
  if (flash && flash.from < flash.to)
    decos.push(Decoration.inline(flash.from, flash.to, { class: 'doc-flash' }))
  return DecorationSet.create(doc, decos)
}

export type AnchorMeta =
  | { type: 'set'; targets: { id: string; target: DocTarget; active: boolean }[] }
  | { type: 'flash'; range: Range | null }

export const AnchorTracker = Extension.create({
  name: 'docAnchors',
  addProseMirrorPlugins() {
    return [
      new Plugin<AnchorState>({
        key: anchorKey,
        state: {
          init: () => ({ anchors: [], deco: DecorationSet.empty, flash: null }),
          apply(tr, value, _old, state) {
            const meta = tr.getMeta(anchorKey) as AnchorMeta | undefined
            let { anchors, flash } = value
            let changed = false
            if (tr.docChanged) {
              anchors = anchors.map((a) => {
                const from = tr.mapping.map(a.from, 1),
                  to = Math.max(from, tr.mapping.map(a.to, -1))
                return { ...a, from, to, lost: a.lost || (a.to > a.from && from >= to) }
              })
              flash = flash
                ? { from: tr.mapping.map(flash.from, 1), to: tr.mapping.map(flash.to, -1) }
                : null
              changed = true
            }
            if (meta?.type === 'set') {
              const old = new Map(anchors.map((a) => [a.id, a]))
              anchors = meta.targets.map(({ id, target, active }) => {
                const key = JSON.stringify(target)
                const prev = old.get(id)
                // Keep mapped positions for anchors already tracked with the same target.
                if (prev && prev.key === key) return { ...prev, active }
                const r = resolveDocTarget(state.doc, target)
                return { id, key, active, from: r?.from ?? 0, to: r?.to ?? 0, lost: !r }
              })
              changed = true
            }
            if (meta?.type === 'flash') {
              flash = meta.range
              changed = true
            }
            if (!changed) return value
            return { anchors, flash, deco: decorate(state.doc, anchors, flash) }
          },
        },
        props: {
          decorations: (state) => anchorKey.getState(state)?.deco,
        },
      }),
    ]
  },
})

export function trackedAnchors(state: EditorState) {
  return anchorKey.getState(state)?.anchors ?? []
}

/** Capture the current selection (expanding a caret to the word around it). */
export function captureSelection(state: EditorState, tab: string): DocTarget | null {
  let { from, to } = state.selection
  if (state.selection instanceof NodeSelection) return captureDocTarget(state.doc, from, to, tab)
  if (from === to) {
    const $p = state.selection.$from
    const text = $p.parent.textContent
    const off = $p.parentOffset
    let a = off,
      b = off
    while (a > 0 && /[\p{L}\p{N}_'’-]/u.test(text[a - 1])) a--
    while (b < text.length && /[\p{L}\p{N}_'’-]/u.test(text[b])) b++
    if (a === b || !$p.parent.isTextblock) return null
    from = $p.start() + a
    to = $p.start() + b
  }
  return captureDocTarget(state.doc, from, to, tab)
}

export function setAnchorTargets(
  tr: Transaction,
  targets: { id: string; target: DocTarget; active: boolean }[],
) {
  return tr
    .setMeta(anchorKey, { type: 'set', targets } satisfies AnchorMeta)
    .setMeta('addToHistory', false)
}
