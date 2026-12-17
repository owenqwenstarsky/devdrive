// Shared editor contracts. Leaf editors import these instead of the feature app.
import type { ReactNode } from 'react'
import type { Item, State, Capabilities, CommentTarget } from '../../../contracts/src/client'
import type { Op } from '../model/ops'
import type { NativeFile, DocFile, SheetFile, SlidesFile } from '../model/v2'

export type { Capabilities, CommentTarget }

/** What the feature app provides to an editor. */
export type EditorHost = {
  item: Item
  state: State
  go: (url: string) => void
  run: (fn: () => Promise<unknown>) => Promise<void>
  refresh: () => Promise<void>
  share: (x: Item) => void
}

/** Where the user was, so undo/redo and panels can restore it. Editor-specific `selection`. */
export type Location = {
  tab?: string
  slide?: string
  selection?: unknown
  scroll?: { x: number; y: number }
}

export type Transaction = {
  ops: Op[]
  /** Undo label, e.g. "Typing", "Paste", "Move object". */
  label: string
  /** Consecutive transactions with the same group inside the merge window become one undo step. */
  group?: string
  before?: Location
  after?: Location
  /** false: not recorded on the shared undo stack (for example ProseMirror owns Docs text history). */
  history?: boolean
  /** false: not broadcast to a live room (for example Docs text, which travels as ProseMirror steps). */
  broadcast?: boolean
}

export type SaveState =
  | { kind: 'idle' }
  | { kind: 'editing' }
  | { kind: 'saving-draft' }
  | { kind: 'draft-saved'; at: number }
  | { kind: 'offline'; at: number }
  | { kind: 'saving-version' }
  | { kind: 'version-saved'; number: number }
  | { kind: 'shared'; seq: number }
  | { kind: 'error'; message: string; retry?: () => void; code?: string }
  | { kind: 'read-only'; reason: string }

/** Presence of another person in a live session (ephemeral). */
export type Peer = {
  client: string
  user: string
  name: string
  color: string
  location?: Location
  /** Editor-specific selection summary, e.g. { from, to } or { range } or { objects }. */
  selection?: unknown
  following?: string
}

export type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'offline' | 'closed' | 'denied'

/** A live (simultaneous) editing connection. Present only for files with live editing on. */
export type LiveSession = {
  status: LiveStatus
  peers: Peer[]
  /** Pending local operations not yet acknowledged by the server. */
  pending: number
  /** Last acknowledged durable sequence. */
  seq: number
  setPresence: (p: Partial<Pick<Peer, 'location' | 'selection' | 'following'>>) => void
  /**
   * Docs only: a ProseMirror/Tiptap extension binding a tab's text to the room. Include it in the
   * editor's extensions when present; it routes steps through the room and keeps undo local.
   */
  textExtension?: (tab: string) => unknown
  /** Competing values detected during reconnect (both alternatives preserved). */
  conflicts: LiveConflict[]
  resolveConflict: (id: string, choice: 'mine' | 'theirs') => void
}
export type LiveConflict = { id: string; path: string[]; mine: unknown; theirs: unknown; label: string }

/** The session an editor works against. Created by useEditorSession. */
export type EditorSession<M extends NativeFile = NativeFile> = {
  model: M
  /** Apply a local edit. Records undo, journals locally, schedules the draft and broadcasts to a room. */
  apply: (tx: Transaction) => void
  undo: () => Location | undefined
  redo: () => Location | undefined
  canUndo: boolean
  canRedo: boolean
  undoLabel?: string
  redoLabel?: string
  caps: Capabilities
  /** True when this person cannot edit (view/comment-only, future format, or error). */
  readOnly: boolean
  readOnlyReason?: string
  save: SaveState
  live?: LiveSession
  /** Stable per-tab session identifier. */
  sessionId: string
  /** Subscribe to remote operations applied to the model (live sessions). */
  onRemote: (fn: (ops: Op[]) => void) => () => void
}

export type DocSession = EditorSession<DocFile>
export type SheetSession = EditorSession<SheetFile>
export type SlidesSession = EditorSession<SlidesFile>

/** Each editor provides an anchor adapter so review threads can attach to and reveal content. */
export type AnchorAdapter = {
  /** Target for the current selection, or null when nothing anchorable is selected. */
  capture: () => CommentTarget | null
  /** Whether the target still resolves in the current content, and a short label for it. */
  resolve: (target: CommentTarget) => { placed: boolean; label: string }
  /** Scroll to and highlight the target. */
  reveal: (target: CommentTarget) => void
  /** Highlight the given targets in the content (active thread emphasized). */
  highlight?: (targets: { id: string; target: CommentTarget; active: boolean }[]) => void
}

/** Props for a kind editor rendered inside the shell. */
export type KindEditorProps<M extends NativeFile> = {
  host: EditorHost
  session: EditorSession<M>
  /** Register this editor's anchor adapter for review threads. */
  setAnchors: (adapter: AnchorAdapter | null) => void
}

/** Content an editor contributes to the shell's bottom status bar. */
export type StatusContent = ReactNode
