// Suggestion mode: converts edits into tracked changes instead of applying them directly.
//   • inserted text gets an `insertion` mark; new blocks get attrs.suggestion = { type: 'insertion' }
//   • deleted text is put back with a `deletion` mark (deleting your own suggested text removes it)
//   • mark changes add a `formatChange` mark recording the previous marks
//   • textblock type/attr changes record the previous type and attrs in attrs.suggestion
// Accept/reject produce the same result as the pure functions in suggestionsCore.ts.
import { Extension } from '@tiptap/react'
import { Fragment, Mark, Slice, type Node as PMNode, type Schema } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import {
  AddMarkStep,
  AttrStep,
  canJoin,
  Mapping,
  RemoveMarkStep,
  ReplaceAroundStep,
  ReplaceStep,
  type Step,
} from '@tiptap/pm/transform'
import { newId } from '../model/ids'
import { blockIdKey } from './extensions'
import { SUGGESTION_MARKS, type SuggestionType } from './suggestionsCore'

export type SuggestUser = { id: string; name: string }
export type SuggestState = { enabled: boolean; forced: boolean; pending: { from: number; to: number }[] }
type SuggestMeta = Partial<SuggestState> & { flush?: boolean; tracked?: boolean; decided?: string }
export const suggestKey = new PluginKey<SuggestState>('suggestions')
/** Transactions with this meta are never tracked (accept/reject, remote steps, programmatic loads). */
export const SKIP_TRACKING = 'suggestions-skip'

const TEXTBLOCKS = new Set(['paragraph', 'heading', 'title', 'subtitle', 'codeBlock'])

function isTracked(tr: Transaction) {
  return (
    tr.docChanged &&
    !tr.getMeta(SKIP_TRACKING) &&
    !tr.getMeta(blockIdKey) &&
    !tr.getMeta(suggestKey) &&
    !tr.getMeta('history$') &&
    !tr.getMeta('remote') &&
    !tr.getMeta('collab$') &&
    !tr.getMeta('y-sync$') &&
    tr.getMeta('addToHistory') !== false
  )
}

const markAttrs = (user: SuggestUser, id: string) => ({
  id,
  author: user.id,
  authorName: user.name,
  time: new Date().toISOString(),
})

function ownMark(marks: readonly Mark[], type: string, user: SuggestUser) {
  return marks.find((m) => m.type.name === type && m.attrs.author === user.id)
}

/** ID of an adjacent suggestion of the same kind by the same author, so typing groups together. */
function adjacentId(doc: PMNode, pos: number, type: string, user: SuggestUser): string | null {
  const $p = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)))
  for (const n of [$p.nodeBefore, $p.nodeAfter]) {
    const m = n && ownMark(n.marks, type, user)
    if (m) return m.attrs.id
  }
  return null
}

/** Copy of a deleted slice to put back: own insertions dropped, everything else marked deleted. */
function markDeleted(fragment: Fragment, schema: Schema, user: SuggestUser, id: string): Fragment {
  const nodes: PMNode[] = []
  const deletion = schema.marks.deletion
  fragment.forEach((node) => {
    if (node.isInline) {
      if (ownMark(node.marks, 'insertion', user)) return
      if (node.marks.some((m) => m.type === deletion)) nodes.push(node)
      else nodes.push(node.mark(deletion.create(markAttrs(user, id)).addToSet(node.marks)))
      return
    }
    if (node.attrs.suggestion?.type === 'insertion' && node.attrs.suggestion.author === user.id) {
      // A block this author added and is now removing: keep only content that predates it.
      const inner = markDeleted(node.content, schema, user, id)
      if (inner.size === 0 || !hasInline(inner)) return
      nodes.push(node.copy(inner))
      return
    }
    nodes.push(node.copy(markDeleted(node.content, schema, user, id)))
  })
  return Fragment.from(nodes)
}
function hasInline(f: Fragment): boolean {
  let found = false
  f.descendants((n) => {
    if (n.isInline) found = true
    return !found
  })
  return found
}
/** True when a deleted slice contains only this author's own suggested insertions. */
function onlyOwnInsertions(slice: Slice, doc: PMNode, from: number, to: number, user: SuggestUser) {
  let own = true
  doc.nodesBetween(from, to, (node, pos) => {
    if (!own) return false
    if (node.isInline) {
      if (!ownMark(node.marks, 'insertion', user)) own = false
      return false
    }
    // Block boundaries removed inside the range must belong to blocks this author inserted.
    if (pos >= from && pos < to && node.isBlock) {
      const s = node.attrs.suggestion
      if (!(s?.type === 'insertion' && s.author === user.id)) own = false
    }
    return true
  })
  return own && slice.size >= 0
}

function blockSignature(node: PMNode) {
  const attrs: Record<string, unknown> = { ...node.attrs }
  delete attrs.id
  delete attrs.suggestion
  return node.type.name + JSON.stringify(attrs)
}

type Range = { from: number; to: number }
const within = (ranges: readonly Range[], from: number, to: number) =>
  ranges.some((r) => r.from <= from && to <= r.to)

/** Builds the tracking transaction appended after the user's transactions. */
function track(
  trs: readonly Transaction[],
  oldState: EditorState,
  newState: EditorState,
  user: SuggestUser,
): Transaction | null {
  const out = newState.tr
  const schema = newState.schema
  let touched = false
  let cursor: { pos: number; after: number | null } | null = null
  const changedBlocks = new Map<string, { type: string; attrs: Record<string, unknown> }>()
  // Text typed during IME composition is marked when the composition ends, so the composing text
  // node is never redrawn mid-composition. Until then its range is kept in plugin state.
  let pending: Range[] = suggestKey.getState(oldState)?.pending ?? []
  const pendingAdd: Range[] = []
  const flush =
    trs.some((t) => t.getMeta(suggestKey)?.flush) ||
    trs.some((t) => isTracked(t) && !t.getMeta('composition'))

  trs.forEach((tr, k) => {
    if (!isTracked(tr)) {
      pending = pending.map((r) => ({ from: tr.mapping.map(r.from, -1), to: tr.mapping.map(r.to, 1) }))
      return
    }
    const composing = !!tr.getMeta('composition')
    tr.steps.forEach((step: Step, i) => {
      const docBefore = tr.docs[i]
      const toFinal = () => {
        const m = new Mapping()
        m.appendMapping(tr.mapping.slice(i + 1))
        for (let j = k + 1; j < trs.length; j++) m.appendMapping(trs[j].mapping)
        m.appendMapping(out.mapping)
        return m
      }
      if (step instanceof ReplaceStep) {
        const { from, to, slice } = step as unknown as { from: number; to: number; slice: Slice }
        let id: string | null = null
        if (slice.size > 0) {
          const m = toFinal()
          const start = m.map(from, 1)
          const end = m.map(from + slice.size, -1)
          if (start < end) {
            if (composing) pendingAdd.push({ from: start, to: end })
            else {
              id = adjacentId(out.doc, start, 'insertion', user) ?? newId('s')
              markInserted(out, start, end, user, id)
              touched = true
            }
          }
        }
        if (to > from && !within(pending, from, to)) {
          const deleted = docBefore.slice(from, to)
          if (!onlyOwnInsertions(deleted, docBefore, from, to, user)) {
            const did =
              id ?? adjacentId(out.doc, toFinal().map(from, -1), 'deletion', user) ?? newId('s')
            const content = markDeleted(deleted.content, schema, user, did)
            const restore = new Slice(content, deleted.openStart, deleted.openEnd)
            const at = toFinal().map(from + slice.size, -1)
            const before = out.doc.content.size
            out.replace(at, at, restore)
            const size = out.doc.content.size - before
            touched = true
            const oldSel = oldState.selection
            const forward = oldSel.empty && oldSel.from === from && slice.size === 0
            cursor = { pos: at, after: forward ? at + size : null }
          }
        }
      } else if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
        const { from, to, mark } = step as unknown as { from: number; to: number; mark: Mark }
        if (SUGGESTION_MARKS.includes(mark.type.name)) return
        docBefore.nodesBetween(from, to, (node, pos) => {
          if (!node.isInline) return true
          if (ownMark(node.marks, 'insertion', user)) return false
          const s = Math.max(from, pos)
          const e = Math.min(to, pos + node.nodeSize)
          const existing = node.marks.find((x) => x.type.name === 'formatChange')
          const previous = existing
            ? (existing.attrs.previous as unknown[])
            : node.marks.filter((x) => !SUGGESTION_MARKS.includes(x.type.name)).map((x) => x.toJSON())
          const after =
            step instanceof AddMarkStep ? mark.addToSet(node.marks) : mark.removeFromSet(node.marks)
          const plain = after
            .filter((x) => !SUGGESTION_MARKS.includes(x.type.name))
            .map((x) => x.toJSON())
          const m = toFinal()
          const fs = m.map(s, 1),
            fe = m.map(e, -1)
          if (fs >= fe) return false
          if (JSON.stringify(plain) === JSON.stringify(previous)) {
            if (existing) out.removeMark(fs, fe, schema.marks.formatChange)
          } else {
            const id = existing?.attrs.id ?? adjacentId(out.doc, fs, 'formatChange', user) ?? newId('s')
            out.addMark(
              fs,
              fe,
              schema.marks.formatChange.create({
                ...markAttrs(user, id),
                ...(existing
                  ? { author: existing.attrs.author, authorName: existing.attrs.authorName }
                  : {}),
                previous,
              }),
            )
          }
          touched = true
          return false
        })
      }
      if (step instanceof ReplaceAroundStep || step instanceof AttrStep || step instanceof ReplaceStep) {
        // Remember textblocks as they were before their first change, by ID.
        const range = stepRange(step)
        if (range)
          docBefore.nodesBetween(range.from, Math.min(range.to, docBefore.content.size), (node) => {
            if (TEXTBLOCKS.has(node.type.name) && node.attrs.id && !changedBlocks.has(node.attrs.id))
              changedBlocks.set(node.attrs.id, { type: node.type.name, attrs: { ...node.attrs } })
            return !node.isTextblock
          })
      }
      pending = pending.map((r) => ({
        from: step.getMap().map(r.from, -1),
        to: step.getMap().map(r.to, 1),
      }))
    })
  })

  // Block type or attribute changes (heading ↔ paragraph, alignment, spacing).
  if (changedBlocks.size) {
    out.doc.descendants((node, pos) => {
      if (!TEXTBLOCKS.has(node.type.name)) return true
      const was = changedBlocks.get(node.attrs.id)
      if (!was) return false
      const s = node.attrs.suggestion
      if (s?.type === 'insertion') return false
      const prev = s?.type === 'formatChange' ? s.previous : { type: was.type, attrs: was.attrs }
      const prevNode = { type: { name: prev.type }, attrs: prev.attrs } as unknown as PMNode
      const same = blockSignature(node) === blockSignature(prevNode)
      if (same && s) {
        out.setNodeAttribute(pos, 'suggestion', null)
        touched = true
      } else if (!same && !s) {
        const attrs = { ...was.attrs, suggestion: null }
        out.setNodeAttribute(pos, 'suggestion', {
          type: 'formatChange',
          ...markAttrs(user, newId('s')),
          previous: { type: was.type, attrs },
        })
        touched = true
      }
      return false
    })
  }

  // Mark text from a finished composition.
  const finished = flush ? (suggestKey.getState(newState)?.pending ?? []) : []
  for (const r of finished) {
    const from = out.mapping.map(r.from, 1),
      to = out.mapping.map(r.to, -1)
    if (from >= to) continue
    markInserted(out, from, to, user, adjacentId(out.doc, from, 'insertion', user) ?? newId('s'))
    touched = true
  }

  if (!touched && !pendingAdd.length && !finished.length) return null
  const c = cursor as { pos: number; after: number | null } | null
  if (c && newState.selection.empty) {
    const target = c.after ?? c.pos
    const clamped = Math.max(0, Math.min(target, out.doc.content.size))
    if (out.doc.resolve(clamped).parent.inlineContent)
      out.setSelection(TextSelection.create(out.doc, clamped))
  }
  const remaining = flush
    ? []
    : (suggestKey.getState(newState)?.pending ?? []).map((r) => ({
        from: out.mapping.map(r.from, -1),
        to: out.mapping.map(r.to, 1),
      }))
  return out.setMeta(suggestKey, {
    tracked: true,
    pending: [
      ...remaining,
      ...pendingAdd.map((r) => ({ from: out.mapping.map(r.from, -1), to: out.mapping.map(r.to, 1) })),
    ],
  })
}

function stepRange(step: Step): { from: number; to: number } | null {
  const s = step as unknown as { from?: number; to?: number; pos?: number }
  if (typeof s.from === 'number' && typeof s.to === 'number') return { from: s.from, to: s.to }
  if (typeof s.pos === 'number') return { from: s.pos, to: s.pos + 1 }
  return null
}

function markInserted(tr: Transaction, start: number, end: number, user: SuggestUser, id: string) {
  const schema = tr.doc.type.schema
  const mark = schema.marks.insertion.create(markAttrs(user, id))
  tr.addMark(start, end, mark)
  // Blocks whose opening token lies inside the inserted range are new blocks.
  tr.doc.nodesBetween(start, end, (node, pos) => {
    if (node.isInline) return false
    if (pos >= start && pos < end && node.isBlock && 'suggestion' in node.attrs) {
      if (!node.attrs.suggestion)
        tr.setNodeAttribute(pos, 'suggestion', { type: 'insertion', ...markAttrs(user, id) })
      return false
    }
    return true
  })
}

/** In forced suggestion mode only edits that can be tracked are allowed. */
function trackable(tr: Transaction) {
  return tr.steps.every((step) => {
    if (step instanceof ReplaceStep || step instanceof AddMarkStep || step instanceof RemoveMarkStep)
      return true
    if (step instanceof AttrStep) {
      const node = tr.docs[tr.steps.indexOf(step)].nodeAt((step as unknown as { pos: number }).pos)
      return !!node && TEXTBLOCKS.has(node.type.name)
    }
    if (step instanceof ReplaceAroundStep) {
      // Only in-place textblock retyping (setBlockType / setNodeMarkup).
      const s = step as unknown as {
        from: number
        to: number
        gapFrom: number
        gapTo: number
        insert: number
        slice: Slice
      }
      const node = s.slice.content.firstChild
      return (
        s.gapFrom - s.from === 1 &&
        s.to - s.gapTo === 1 &&
        s.insert === 1 &&
        s.slice.content.childCount === 1 &&
        !!node &&
        TEXTBLOCKS.has(node.type.name)
      )
    }
    return false
  })
}

export const Suggestions = Extension.create<{ user: SuggestUser; enabled: boolean; forced: boolean }>({
  name: 'suggestions',
  priority: 90,
  addOptions: () => ({ user: { id: 'me', name: 'Me' }, enabled: false, forced: false }),
  addProseMirrorPlugins() {
    const options = this.options
    return [
      new Plugin<SuggestState>({
        key: suggestKey,
        state: {
          init: () => ({
            enabled: options.enabled || options.forced,
            forced: options.forced,
            pending: [],
          }),
          apply(tr, value) {
            const meta = tr.getMeta(suggestKey) as SuggestMeta | undefined
            let next = value
            if (tr.docChanged && value.pending.length && !meta?.pending)
              next = {
                ...next,
                pending: value.pending.map((r) => ({
                  from: tr.mapping.map(r.from, -1),
                  to: tr.mapping.map(r.to, 1),
                })),
              }
            if (meta?.pending) next = { ...next, pending: meta.pending }
            if (meta && ('enabled' in meta || 'forced' in meta)) {
              const forced = meta.forced ?? value.forced
              next = { ...next, enabled: forced || (meta.enabled ?? value.enabled), forced }
            }
            return next
          },
        },
        filterTransaction(tr, state) {
          const s = suggestKey.getState(state)
          if (!s?.forced || !isTracked(tr)) return true
          return trackable(tr)
        },
        appendTransaction(trs, oldState, newState) {
          const s = suggestKey.getState(newState)
          if (!s?.enabled) return null
          return track(trs, oldState, newState, options.user)
        },
        props: {
          handleDOMEvents: {
            compositionend: (view) => {
              // Mark the composed text once the browser has committed it.
              setTimeout(() => {
                if (view.isDestroyed || view.composing) return
                if (suggestKey.getState(view.state)?.pending.length)
                  view.dispatch(view.state.tr.setMeta(suggestKey, { flush: true }))
              }, 0)
              return false
            },
          },
        },
      }),
    ]
  },
})

export function suggesting(state: EditorState) {
  return !!suggestKey.getState(state)?.enabled
}
export function setSuggesting(state: EditorState, enabled: boolean, forced?: boolean) {
  return state.tr
    .setMeta(suggestKey, forced === undefined ? { enabled } : { enabled, forced })
    .setMeta('addToHistory', false)
}

/* ───────────────────────── Accept / reject ───────────────────────── */

type Found = {
  kind: 'mark' | 'block'
  type: SuggestionType
  id: string
  from: number
  to: number
  mark?: Mark
  node?: PMNode
}

/** Every suggestion range in the document (document order). */
export function findSuggestions(doc: PMNode): Found[] {
  const out: Found[] = []
  doc.descendants((node, pos) => {
    const s = node.attrs?.suggestion
    if (node.isBlock && s && typeof s.type === 'string')
      out.push({ kind: 'block', type: s.type, id: s.id, from: pos, to: pos + node.nodeSize, node })
    if (node.isInline) {
      for (const m of node.marks)
        if (SUGGESTION_MARKS.includes(m.type.name)) {
          const last = out[out.length - 1]
          if (last && last.kind === 'mark' && last.mark?.eq(m) && last.to === pos)
            last.to = pos + node.nodeSize
          else
            out.push({
              kind: 'mark',
              type: m.type.name as SuggestionType,
              id: m.attrs.id,
              from: pos,
              to: pos + node.nodeSize,
              mark: m,
            })
        }
      return false
    }
    return true
  })
  return out
}

/**
 * A transaction accepting or rejecting the suggestions in `ids` (all when null). Mirrors
 * acceptAllSuggestions/rejectAllSuggestions in suggestionsCore.ts.
 */
export function decideSuggestions(
  state: EditorState,
  ids: ReadonlySet<string> | null,
  decision: 'accept' | 'reject',
): Transaction | null {
  const all = findSuggestions(state.doc).filter((f) => !ids || ids.has(f.id))
  if (!all.length) return null
  const tr = state.tr
  const schema = state.schema
  const marks = all.filter((f) => f.kind === 'mark')
  const blocks = all.filter((f) => f.kind === 'block')
  // Inline marks first (in reverse order so earlier positions stay valid), then block changes.
  for (const f of [...marks].reverse()) {
    const from = tr.mapping.map(f.from, 1),
      to = tr.mapping.map(f.to, -1)
    if (from >= to) continue
    const remove = () => tr.removeMark(from, to, f.mark!)
    if (f.type === 'insertion') decision === 'accept' ? remove() : tr.delete(from, to)
    else if (f.type === 'deletion') decision === 'accept' ? tr.delete(from, to) : remove()
    else if (decision === 'accept') remove()
    else {
      const previous = (f.mark!.attrs.previous as unknown[]) ?? []
      tr.doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isInline) return true
        const s = Math.max(from, pos),
          e = Math.min(to, pos + node.nodeSize)
        for (const m of node.marks) if (!SUGGESTION_MARKS.includes(m.type.name)) tr.removeMark(s, e, m)
        return false
      })
      for (const json of previous) {
        try {
          tr.addMark(from, to, Mark.fromJSON(schema, json))
        } catch {
          /* unknown mark type */
        }
      }
      tr.removeMark(from, to, f.mark!)
    }
  }
  for (const f of [...blocks].reverse()) {
    const pos = tr.mapping.map(f.from, 1)
    const node = tr.doc.nodeAt(pos)
    if (!node || node.attrs.suggestion?.id !== f.id) continue
    if (decision === 'accept' || (f.type !== 'insertion' && f.type !== 'formatChange')) {
      tr.setNodeAttribute(pos, 'suggestion', null)
      continue
    }
    if (f.type === 'formatChange') {
      const prev = node.attrs.suggestion.previous as { type: string; attrs: Record<string, unknown> }
      const type = schema.nodes[prev?.type] ?? node.type
      tr.setNodeMarkup(pos, type, { ...prev?.attrs, id: node.attrs.id, suggestion: null })
      continue
    }
    tr.setNodeAttribute(pos, 'suggestion', null)
    if (!joinBack(tr, pos)) {
      const current = tr.doc.nodeAt(pos)
      if (current && !hasInlineNode(current)) tr.delete(pos, pos + current.nodeSize)
    }
  }
  return tr.setMeta(SKIP_TRACKING, true).setMeta(suggestKey, { decided: decision })
}

function hasInlineNode(node: PMNode) {
  let found = false
  node.descendants((n) => {
    if (n.isInline && !(n.type.name === 'hardBreak')) found = true
    return !found
  })
  return found
}

/** Join the block at `pos` into its previous sibling the way suggestionsCore merges blocks. */
function joinBack(tr: Transaction, pos: number) {
  const $pos = tr.doc.resolve(pos)
  const before = $pos.nodeBefore,
    after = $pos.nodeAfter
  if (!before || !after) return false
  const ok =
    (before.isTextblock && after.isTextblock) ||
    (before.type === after.type && ['listItem', 'taskItem', 'blockquote'].includes(after.type.name))
  if (!ok || !canJoin(tr.doc, pos)) return false
  tr.join(pos)
  // After joining containers, merge the inner boundary too (last child + first child).
  let p = pos - 1
  for (let guard = 0; guard < 8; guard++) {
    if (p <= 0 || p >= tr.doc.content.size) break
    const $p = tr.doc.resolve(p)
    const b = $p.nodeBefore,
      a = $p.nodeAfter
    if (!b || !a) break
    const inner =
      (b.isTextblock && a.isTextblock) ||
      (b.type === a.type && ['listItem', 'taskItem', 'blockquote'].includes(a.type.name))
    if (!inner || !canJoin(tr.doc, p)) break
    // Only continue when this boundary came from the join (the original first child of `after`).
    tr.join(p)
    if (b.isTextblock) break
    p -= 1
  }
  return true
}

/** Suggestions grouped by ID with their combined text, for the review panel. */
export function suggestionGroups(doc: PMNode) {
  const groups = new Map<
    string,
    {
      id: string
      author: string
      authorName: string
      time: string
      inserted: string
      deleted: string
      format: boolean
      block: boolean
      from: number
      to: number
    }
  >()
  for (const f of findSuggestions(doc)) {
    const attrs = (f.mark?.attrs ?? f.node?.attrs.suggestion ?? {}) as Record<string, string>
    let g = groups.get(f.id)
    if (!g) {
      g = {
        id: f.id,
        author: attrs.author ?? '',
        authorName: attrs.authorName ?? attrs.author ?? 'Someone',
        time: attrs.time ?? '',
        inserted: '',
        deleted: '',
        format: false,
        block: false,
        from: f.from,
        to: f.to,
      }
      groups.set(f.id, g)
    }
    g.to = Math.max(g.to, f.to)
    const text = f.kind === 'mark' ? doc.textBetween(f.from, f.to, '\n', '◦') : ''
    if (f.kind === 'block') {
      if (f.type === 'insertion') g.inserted += '¶'
      else g.format = true
      g.block = true
    } else if (f.type === 'insertion') g.inserted += text
    else if (f.type === 'deletion') g.deleted += text
    else g.format = true
  }
  return [...groups.values()]
}
