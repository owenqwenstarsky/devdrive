// Binding between a live room and Docs text. One TextChannel per tab tracks unconfirmed local steps.
// While a Tiptap editor shows the tab, the channel's state lives in the editor (the collab plugin);
// otherwise the channel keeps the document itself so remote steps still apply and unsent steps are
// not lost when the person switches tabs.
import { Extension } from '@tiptap/core'
import type { Node as PMNode, Schema } from '@tiptap/pm/model'
import { Step } from '@tiptap/pm/transform'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { RelPos } from '../../../contracts/src/client'
import type { RichNode } from '../model/richtext'
import type { Peer } from '../session/types'
import { fromRelPos, toRelPos } from '../review/anchors'
import {
  collab,
  collabKey,
  CollabState,
  parseDoc,
  receiveDetached,
  receiveTransaction,
  restoreUnconfirmed,
  sendableSteps,
  type Rebaseable,
} from './text'

/** Docs selection shared as presence. Relative positions survive edits elsewhere in the document. */
export type TextSelectionPresence = { tab: string; anchor: RelPos; head: RelPos }

export type ChannelHost = {
  schema: Schema
  /** Confirmed room sequence. */
  seq: () => number
  /** Local steps are ready to send. */
  changed: () => void
  /** Share this person's selection. */
  select: (s: TextSelectionPresence) => void
  peers: () => Peer[]
  onPeers: (fn: () => void) => () => void
  /** Stored document for the tab (the session model), used when no editor is attached. */
  stored: (tab: string) => RichNode | undefined
}

export class TextChannel {
  private view: EditorView | null = null
  private doc: PMNode | null = null
  private unconfirmed: Rebaseable[] = []
  /** Room sequence of an acknowledged text update not yet received (no new sends until then). */
  awaiting = 0

  constructor(
    readonly tab: string,
    private readonly host: ChannelHost,
  ) {}

  get attached() {
    return this.view !== null
  }

  private steps(): readonly Rebaseable[] {
    return this.view ? (collabKey.getState(this.view.state)?.unconfirmed ?? []) : this.unconfirmed
  }

  /** Number of unconfirmed local steps. */
  get pending() {
    return this.steps().length
  }

  /** Steps ready to send (up to `max`). */
  sendable(max = 500): Step[] | null {
    if (this.view) {
      const s = sendableSteps(this.view.state)
      return s ? s.steps.slice(0, max) : null
    }
    return this.unconfirmed.length ? this.unconfirmed.slice(0, max).map((u) => u.step) : null
  }

  /** Current document (with unconfirmed steps), or null when it was never loaded. */
  current(): PMNode | null {
    return this.view ? this.view.state.doc : this.doc
  }

  /**
   * Apply sequenced steps (JSON). `ours` leading steps are this client's own (confirming that many).
   * Returns the new document JSON when no editor is attached (the session model must be updated).
   * Throws when the steps do not fit the schema.
   */
  receive(json: readonly unknown[], ours: number, version: number): RichNode | null {
    // Parse with the schema of the document the steps apply to (editor schemas are distinct instances).
    const schema = this.view ? this.view.state.schema : this.host.schema
    const steps = json.map((s) => Step.fromJSON(schema, s as never))
    if (this.view) {
      this.view.dispatch(
        receiveTransaction(this.view.state, steps, ours, version, { mapSelectionBackward: true }),
      )
      return null
    }
    if (ours >= steps.length) {
      this.unconfirmed = this.unconfirmed.slice(ours)
      return null
    }
    const base = this.doc ?? this.load()
    if (!base) return null
    const r = receiveDetached(base, this.unconfirmed, steps, ours)
    this.doc = r.doc
    this.unconfirmed = r.unconfirmed
    return r.doc.toJSON() as RichNode
  }

  private load() {
    const json = this.host.stored(this.tab)
    if (!json) return null
    try {
      return (this.doc = parseDoc(this.host.schema, json))
    } catch {
      return null
    }
  }

  /** Discard unconfirmed steps and adopt `doc` (room reset or rejected text). Returns the doc JSON. */
  reset(doc: RichNode | undefined) {
    const node = doc ? parseDoc(this.host.schema, doc) : null
    const unchanged = !this.pending && node && this.current()?.eq(node)
    this.unconfirmed = []
    this.awaiting = 0
    if (unchanged) return
    if (this.view) {
      const view = this.view
      const tr = view.state.tr.setMeta('addToHistory', false)
      if (node) tr.replaceWith(0, view.state.doc.content.size, node.content)
      tr.setMeta(collabKey, new CollabState(this.host.seq(), []))
      view.dispatch(tr)
      this.doc = null
    } else this.doc = node
  }

  /** Journal form: confirmed document plus unconfirmed steps as JSON. */
  snapshot(): { tab: string; base: RichNode; steps: unknown[] } | null {
    const steps = this.steps()
    const doc = this.current()
    if (!steps.length || !doc) return null
    let base = doc
    for (let i = steps.length - 1; i >= 0; i--) base = steps[i].inverted.apply(base).doc ?? base
    return { tab: this.tab, base: base.toJSON() as RichNode, steps: steps.map((s) => s.step.toJSON()) }
  }

  /** Restore journaled unconfirmed steps (after a restart). */
  restore(base: RichNode, steps: unknown[]) {
    const r = restoreUnconfirmed(this.host.schema, parseDoc(this.host.schema, base), steps)
    this.doc = r.doc
    this.unconfirmed = r.steps
    return r.doc.toJSON() as RichNode
  }

  /** @internal Called by the editor plugin. */
  attach(view: EditorView) {
    this.view = view
    this.doc = null
  }

  /** @internal Hand unconfirmed steps back when the editor goes away. */
  detach(view: EditorView) {
    if (this.view !== view) return
    this.unconfirmed = [...(collabKey.getState(view.state)?.unconfirmed ?? [])]
    this.doc = view.state.doc
    this.view = null
  }

  /** The Tiptap extension binding an editor to this channel. */
  extension() {
    const channel = this
    return Extension.create({
      name: 'liveText',
      addProseMirrorPlugins() {
        const unconfirmed = channel.view ? [] : channel.unconfirmed
        return [
          collab({ version: channel.host.seq(), unconfirmed }),
          syncPlugin(channel, channel.host),
          cursorsPlugin(channel.tab, channel.host),
        ]
      },
    })
  }
}

const syncKey = new PluginKey('devdrive-live-sync')

function syncPlugin(channel: TextChannel, host: ChannelHost) {
  return new Plugin({
    key: syncKey,
    view(view) {
      channel.attach(view)
      if (sendableSteps(view.state)) queueMicrotask(() => host.changed())
      return {
        update(view, prev: EditorState) {
          if (view.state.doc !== prev.doc && sendableSteps(view.state)) host.changed()
          if (!view.state.selection.eq(prev.selection) || view.state.doc !== prev.doc) {
            const { anchor, head } = view.state.selection
            const a = toRelPos(view.state.doc, anchor),
              h = toRelPos(view.state.doc, head)
            if (a && h && view.hasFocus()) host.select({ tab: channel.tab, anchor: a, head: h })
          }
        },
        destroy() {
          channel.detach(view)
        },
      }
    },
  })
}

/* ───────────────────────── Remote cursors ───────────────────────── */

const cursorsKey = new PluginKey<DecorationSet>('devdrive-live-cursors')

const isSelection = (s: unknown): s is TextSelectionPresence =>
  !!s &&
  typeof s === 'object' &&
  typeof (s as TextSelectionPresence).tab === 'string' &&
  !!(s as TextSelectionPresence).anchor &&
  !!(s as TextSelectionPresence).head

/**
 * True when `pos` is in the first row of a table. Tables scroll sideways in a wrapper
 * (`.tableWrapper`, overflow-x: auto), which also clips anything above the first row, so a caret
 * there labels itself inside the line instead of above it.
 */
export function inFirstTableRow(doc: PMNode, pos: number): boolean {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)))
  for (let d = $pos.depth; d > 0; d--)
    if ($pos.node(d).type.name === 'tableRow') return $pos.index(d - 1) === 0
  return false
}

/** Decorations for other people's selections in this tab: a labeled caret and a tinted range. */
export function peerDecorations(doc: PMNode, tab: string, peers: readonly Peer[]) {
  const decorations: Decoration[] = []
  for (const peer of peers) {
    const sel = peer.selection
    if (!isSelection(sel) || sel.tab !== tab) continue
    const anchor = fromRelPos(doc, sel.anchor),
      head = fromRelPos(doc, sel.head)
    if (anchor === null || head === null) continue
    const from = Math.min(anchor, head),
      to = Math.max(anchor, head)
    const style = '--peer:' + peer.color
    const inside = inFirstTableRow(doc, head)
    if (to > from) decorations.push(Decoration.inline(from, to, { class: 'live-selection', style }))
    decorations.push(
      Decoration.widget(
        head,
        () => {
          const caret = document.createElement('span')
          caret.className = 'live-caret'
          caret.setAttribute('style', style)
          caret.setAttribute('aria-hidden', 'true')
          const label = document.createElement('span')
          label.className = 'live-caret-label' + (inside ? ' is-inside' : '')
          label.textContent = peer.name
          caret.appendChild(label)
          return caret
        },
        {
          key: peer.client + ':' + head + ':' + peer.color + (inside ? ':in' : ''),
          side: 1,
          ignoreSelection: true,
        },
      ),
    )
  }
  return DecorationSet.create(doc, decorations)
}

function cursorsPlugin(tab: string, host: ChannelHost) {
  return new Plugin<DecorationSet>({
    key: cursorsKey,
    state: {
      init: (_, state) => peerDecorations(state.doc, tab, host.peers()),
      apply(tr, set, _old, state) {
        if (tr.getMeta(cursorsKey) || tr.docChanged) return peerDecorations(state.doc, tab, host.peers())
        return set
      },
    },
    props: {
      decorations: (state) => cursorsKey.getState(state),
    },
    view(view) {
      const off = host.onPeers(() => {
        if (!view.isDestroyed)
          view.dispatch(view.state.tr.setMeta(cursorsKey, true).setMeta('addToHistory', false))
      })
      return { destroy: off }
    },
  })
}
