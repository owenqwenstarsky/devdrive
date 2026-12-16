// Central-authority collaboration for Docs text (the prosemirror-collab algorithm, implemented here).
//
// The server holds one ProseMirror document per tab and accepts a batch of steps only when the batch
// was made against the latest text of that tab. Versions are room sequence numbers: a client sends
// the room sequence it has applied, and the server accepts when no text update for that tab arrived
// after it. Rejected clients wait for the missing steps, rebase their unconfirmed steps over them and
// send again. Remote steps are applied with addToHistory:false so local undo stays local; the
// "rebased" meta lets prosemirror-history remap its stack over them.
import { Extension, getSchema, type AnyExtension } from '@tiptap/react'
import { Node as PMNode, type Schema } from '@tiptap/pm/model'
import { Step, Transform } from '@tiptap/pm/transform'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { blockTypesWithId } from '../model/blocks'
import type { RichNode } from '../model/richtext'
import { docExtensions } from '../docs/extensions'

/* ───────────────────────── Schema ───────────────────────── */

/** Declares the stable block `id` attribute so IDs survive parsing on both client and server. */
export const BlockIds = Extension.create({
  name: 'collabBlockIds',
  addGlobalAttributes: () => [
    {
      types: [...blockTypesWithId],
      attributes: { id: { default: null, keepOnSplit: false } },
    },
  ],
})

let fallback: Schema | undefined
/**
 * The Docs schema used to parse documents and steps outside an editor (server rooms, checkpoints and
 * detached tabs). It is built from the Docs editor's own extension list so the server accepts every
 * node and mark the editor can produce. Stable block IDs are declared when the list lacks them.
 */
export function docSchema(extensions?: AnyExtension[]): Schema {
  const withIds = (list: AnyExtension[]) =>
    list.some((e) => e.name === 'blockIds') ? list : [...list, BlockIds]
  if (extensions) return getSchema(withIds(extensions))
  return (fallback ??= getSchema(withIds(docExtensions())))
}

/** Parse a stored rich-text document. Throws when it does not fit the schema. */
export const parseDoc = (schema: Schema, json: RichNode | unknown) => PMNode.fromJSON(schema, json)

/* ───────────────────────── Server side ───────────────────────── */

export type TextApplied = { ok: true; doc: PMNode; steps: Step[] } | { ok: false; message: string }

/** Apply a batch of JSON steps to a document. Fails without partial effects. */
export function applySteps(schema: Schema, doc: PMNode, json: readonly unknown[]): TextApplied {
  if (!Array.isArray(json) || !json.length) return { ok: false, message: 'No steps' }
  const steps: Step[] = []
  let current = doc
  for (const s of json) {
    let step: Step
    try {
      step = Step.fromJSON(schema, s as never)
    } catch {
      return { ok: false, message: 'Unknown step' }
    }
    let r: ReturnType<Step['apply']>
    try {
      r = step.apply(current)
    } catch (e) {
      // Out-of-range positions throw instead of failing.
      return { ok: false, message: e instanceof Error ? e.message : 'Step failed' }
    }
    if (!r.doc) return { ok: false, message: r.failed ?? 'Step failed' }
    current = r.doc
    steps.push(step)
  }
  return { ok: true, doc: current, steps }
}

/* ───────────────────────── Client side (rebasing) ───────────────────────── */

export class Rebaseable {
  constructor(
    readonly step: Step,
    readonly inverted: Step,
    readonly origin: Transform | null,
  ) {}
}

/**
 * Undo `steps`, apply `over`, then reapply `steps` mapped through `over` on `transform` (which starts
 * at the document with `steps` applied). Steps that no longer apply are dropped.
 */
export function rebaseSteps(
  steps: readonly Rebaseable[],
  over: readonly Step[],
  transform: Transform,
): Rebaseable[] {
  for (let i = steps.length - 1; i >= 0; i--) transform.step(steps[i].inverted)
  for (const s of over) transform.step(s)
  const result: Rebaseable[] = []
  for (let i = 0, mapFrom = steps.length; i < steps.length; i++) {
    const mapped = steps[i].step.map(transform.mapping.slice(mapFrom))
    mapFrom--
    if (mapped && !transform.maybeStep(mapped).failed) {
      // setMirror is internal in prosemirror-transform's typings but public at runtime (prosemirror-collab uses it).
      ;(transform.mapping as unknown as { setMirror(n: number, m: number): void }).setMirror(
        mapFrom,
        transform.steps.length - 1,
      )
      result.push(
        new Rebaseable(
          mapped,
          mapped.invert(transform.docs[transform.docs.length - 1]),
          steps[i].origin,
        ),
      )
    }
  }
  return result
}

export const unconfirmedFrom = (tr: Transform) =>
  tr.steps.map((s, i) => new Rebaseable(s, s.invert(tr.docs[i]), tr))

/** Rebuild Rebaseable steps from JSON against the document they start from (journal restore). */
export function restoreUnconfirmed(schema: Schema, base: PMNode, json: readonly unknown[]) {
  const tr = new Transform(base)
  for (const s of json) tr.step(Step.fromJSON(schema, s as never))
  return { doc: tr.doc, steps: unconfirmedFrom(tr) }
}

/**
 * Apply sequenced remote steps to a detached document (no editor) that has `unconfirmed` local steps.
 * `ours` leading steps are this client's own, now confirmed.
 */
export function receiveDetached(doc: PMNode, unconfirmed: Rebaseable[], steps: Step[], ours: number) {
  const rest = unconfirmed.slice(ours)
  const remote = steps.slice(ours)
  if (!remote.length) return { doc, unconfirmed: rest }
  const tr = new Transform(doc)
  if (rest.length) return { unconfirmed: rebaseSteps(rest, remote, tr), doc: tr.doc }
  for (const s of remote) tr.step(s)
  return { doc: tr.doc, unconfirmed: [] }
}

/* ───────────────────────── Editor plugin ───────────────────────── */

export class CollabState {
  constructor(
    readonly version: number,
    readonly unconfirmed: readonly Rebaseable[],
  ) {}
}

export const collabKey = new PluginKey<CollabState>('devdrive-collab')

/** Plugin tracking unconfirmed local steps. `version` is the room sequence of the confirmed text. */
export function collab(config: { version: number; unconfirmed?: Rebaseable[] }) {
  return new Plugin<CollabState>({
    key: collabKey,
    state: {
      init: () => new CollabState(config.version, config.unconfirmed ?? []),
      apply(tr, col) {
        const meta = tr.getMeta(collabKey) as CollabState | undefined
        if (meta) return meta
        if (tr.docChanged)
          return new CollabState(col.version, col.unconfirmed.concat(unconfirmedFrom(tr)))
        return col
      },
    },
    // Tells prosemirror-history to keep its items so it can remap them over rebased remote steps.
    historyPreserveItems: true,
  })
}

export const getVersion = (state: EditorState) => collabKey.getState(state)?.version ?? 0

/** Local steps not yet confirmed, or null when there are none. */
export function sendableSteps(state: EditorState) {
  const s = collabKey.getState(state)
  if (!s || !s.unconfirmed.length) return null
  return { version: s.version, steps: s.unconfirmed.map((u) => u.step) }
}

/**
 * Transaction applying remote steps (`ours` leading steps being this client's own, now confirmed).
 * Unconfirmed steps are rebased over the remote ones. Not added to history.
 */
export function receiveTransaction(
  state: EditorState,
  steps: readonly Step[],
  ours: number,
  version: number,
  options: { mapSelectionBackward?: boolean } = {},
): Transaction {
  const col = collabKey.getState(state)!
  let unconfirmed = col.unconfirmed.slice(ours)
  const remote = steps.slice(ours)
  if (!remote.length)
    return state.tr
      .setMeta(collabKey, new CollabState(version, unconfirmed))
      .setMeta('addToHistory', false)
  const tr = state.tr
  const rebased = unconfirmed.length
  if (rebased) unconfirmed = rebaseSteps(unconfirmed, remote, tr)
  else for (const s of remote) tr.step(s)
  if (options.mapSelectionBackward && state.selection instanceof TextSelection) {
    tr.setSelection(
      TextSelection.between(
        tr.doc.resolve(tr.mapping.map(state.selection.anchor, -1)),
        tr.doc.resolve(tr.mapping.map(state.selection.head, -1)),
        -1,
      ),
    )
    ;(tr as unknown as { updated: number }).updated &= ~1
  }
  return tr
    .setMeta('rebased', rebased)
    .setMeta('addToHistory', false)
    .setMeta(collabKey, new CollabState(version, unconfirmed))
}
