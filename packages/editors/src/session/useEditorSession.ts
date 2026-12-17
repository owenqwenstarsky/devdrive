// Editor session: everything between a kind editor and the server.
//
// SessionController is framework-free (tests drive it with an in-memory transport, journal and fake
// timers). useEditorSession() wraps it for React. Responsibilities:
//   • load detail, open the body (v1 migrated in memory, future versions read-only with download)
//   • recovery of unsaved work (journal + server drafts) before editing
//   • apply(tx): ops → model, undo history, local journal, draft autosave or live broadcast
//   • undo/redo returning the location to restore; remote ops never enter local undo
//   • Save version (checkpoint), make a copy, copy-on-conflict, restore with a fresh-head check
//   • capabilities and read-only reasons, save status
// Writes always use the current native format (never v1). A v1 file becomes v2 on the server only
// through an explicit, successful Save version; private drafts may carry v2 earlier.
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  action,
  detail as fetchDetail,
  RequestError,
  type Capabilities,
  type Detail,
  type Item,
} from '../../../contracts/src/client'
import { applyOps, type Op } from '../model/ops'
import { LATEST_FORMAT, isEditorKind } from '../model/flags'
import { measure } from '../model/validate'
import type { NativeFile } from '../model/v2'
import { openBody } from '../schema'
import { newId } from '../model/ids'
import { webStorage } from '../../../ui/src/platform'
import { connectLive, type LiveProvider, type PendingState } from '../collab/provider'
import {
  AutosaveQueue,
  classify,
  systemClock,
  type AutosaveState,
  type Clock,
  type Failure,
} from './autosave'
import { History } from './history'
import {
  Journal,
  TabPresence,
  describeDevice,
  guardUnload,
  importLegacyDraft,
  openChannel,
  unprotected,
  type JournalKey,
  type JournalStatus,
} from './journal'
import { buildRecovery, type Recovery, type RecoveryChoice } from './recovery'
import { openDeviceJournal } from '../collab/offline'
import { access as accessOf, capabilities, readOnly as readOnlyAccess, type Access } from './permissions'
import type { DiffResult } from './diff'
import type { EditorHost, EditorSession, LiveSession, Location, SaveState, Transaction } from './types'

/* ───────────────────────── Transport ───────────────────────── */

export type SavedItem = Item & { revision?: number }

export type SessionTransport = {
  detail: (id: string, base?: number) => Promise<Detail>
  draft: (r: {
    id: string
    base: number
    value: string
    session: string
    sequence: number
    writer: number
    device: string
  }) => Promise<{ session?: string; sequence?: number; updated?: string } | void>
  save: (r: {
    id: string
    base: number
    value: string
    session: string
    sequence: number
    writer: number
    request: string
    label?: string
  }) => Promise<SavedItem>
  discardDraft: (r: { id: string; session: string }) => Promise<unknown>
  label: (r: { id: string; base: number; value: string }) => Promise<unknown>
  restoreVersion: (r: { id: string; base: number; head: number }) => Promise<Item>
  create: (r: { name: string; kind: string; parent: string | null }) => Promise<Item>
  rename: (r: { id: string; name: string }) => Promise<Item>
  star: (r: { id: string; edit: boolean }) => Promise<unknown>
  move: (r: { id: string; parent: string | null; edit: true }) => Promise<Item>
  live: (r: { id: string; edit: boolean }) => Promise<unknown>
  checkpoint: (r: { id: string; label?: string }) => Promise<SavedItem>
  /** Mounted files: delete one kept version (administrators). */
  deleteVersion?: (r: { id: string; base: number }) => Promise<unknown>
}

export const httpTransport: SessionTransport = {
  detail: (id, base) => fetchDetail(id, base),
  draft: (r) => action('draft', r),
  save: (r) => action<SavedItem>('save', r),
  discardDraft: (r) => action('discardDraft', r),
  label: (r) => action('label', r),
  restoreVersion: (r) => action('restoreVersion', r),
  create: (r) => action('create', r),
  rename: (r) => action('rename', r),
  star: (r) => action('star', r),
  move: (r) => action('move', r),
  live: (r) => action('live', r),
  checkpoint: (r) => action<SavedItem>('checkpoint', r),
  deleteVersion: (r) => action('deleteVersion', r),
}

/* ───────────────────────── Snapshot ───────────────────────── */

export type Phase =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'future'; version: number }
  | { kind: 'invalid'; issues: string[] }
  | { kind: 'ready' }

export type Preview = {
  revision: number
  status: 'loading' | 'ready' | 'future' | 'invalid' | 'error'
  model?: NativeFile
  message?: string
}

/**
 * Why saving stopped. `host-changed` is a mounted file changed on the host since it was opened;
 * `missing` means it was replaced or removed there, so only a copy can keep the work.
 */
export type Conflict = {
  kind: 'stale-head' | 'host-changed'
  head?: number
  message: string
  missing?: boolean
}

export type SessionSnapshot = {
  phase: Phase
  item: Item
  detail?: Detail
  model?: NativeFile
  /** Revision the working copy is based on. */
  base: number
  /** Format the stored head uses (1 for legacy, 2 native, 0 blank). */
  source?: 'blank' | 1 | 2
  /** True when edits exist that are not in a saved version. */
  dirty: boolean
  save: SaveState
  caps: Capabilities
  access: Access
  canUndo: boolean
  canRedo: boolean
  undoLabel?: string
  redoLabel?: string
  recovery: Recovery | null
  journal: JournalStatus
  /** Other tabs editing this file now. */
  otherTabs: string[]
  preview: Preview | null
  conflict: Conflict | null
  live?: LiveSession
  /** Transient explanation (shown as a non-blocking message). */
  notice: { id: number; message: string } | null
  writer: number
}

export type SessionOptions = {
  transport?: SessionTransport
  journal?: Journal | Promise<Journal>
  clock?: Clock
  /** Instance origin for journal scoping. */
  origin?: string
  device?: string
  /** Storage holding legacy `draft:<user>:<item>` drafts (localStorage in browsers). */
  legacyStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
  /** Per-kind version comparison. */
  diff?: (kind: string, a: NativeFile, b: NativeFile) => DiffResult
  /** BroadcastChannel factory (null disables multi-tab detection). */
  channel?: () => ReturnType<typeof openChannel>
  /** Window for beforeunload and pagehide (null in tests). */
  window?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null
  sessionId?: string
  /** Debounce for local journal writes (ms). */
  journalDelay?: number
  /** How long to wait for other tabs to announce themselves before offering recovery (ms). */
  presenceWait?: number
  autosave?: { delay?: number; timeout?: number; backoff?: { base: number; max: number } }
  /** Live connection factory (defaults to collab/provider connectLive). */
  connect?: typeof connectLive
}

const serialize = (m: NativeFile) => JSON.stringify(m)
/** Docs text replacements only (what a suggest-only commenter may send; the server re-verifies). */
const suggestionText = (ops: readonly Op[]) =>
  ops.length > 0 &&
  ops.every((o) => o.t === 'set' && o.p.length === 3 && o.p[0] === 'tabs' && o.p[2] === 'doc')
/** Journal kind for unacknowledged live-room work (kept apart from private draft recovery). */
const LIVE_PENDING = 'live-pending'
type LivePending = { pending: PendingState; model: NativeFile; head: number }

/* ───────────────────────── Controller ───────────────────────── */

export class SessionController {
  host: EditorHost
  readonly sessionId: string
  private readonly transport: SessionTransport
  private readonly clock: Clock
  private readonly options: SessionOptions
  private journal: Journal | null = null
  private queue: AutosaveQueue | null = null
  private history = new History()
  private provider: LiveProvider | null = null
  /** Unacknowledged live work found in the journal (from a crash or offline quit), resumed on connect. */
  private liveResume: LivePending | null = null
  private presence: TabPresence | null = null
  private cleanup: (() => void)[] = []
  private listeners = new Set<() => void>()
  private remoteListeners = new Set<(ops: Op[]) => void>()
  private generation = 0
  private closed = true
  private origin = ''
  private device: string
  private journalTimer: unknown = null
  private journaled = 0
  private versionSequence = 0
  private savingVersion = false
  private lastVersion: { number: number } | null = null
  private draftAt = 0
  private revoked = false
  private noticeId = 0
  private snap: SessionSnapshot
  private sessionCache: { snap: SessionSnapshot; session: EditorSession } | null = null
  private bodies = new Map<number, Promise<NativeFile | null>>()

  constructor(host: EditorHost, options: SessionOptions = {}) {
    this.host = host
    this.options = options
    this.transport = options.transport ?? httpTransport
    this.clock = options.clock ?? systemClock
    this.sessionId = options.sessionId ?? newId('s')
    this.device = options.device ?? describeDevice()
    const caps = capabilities(host.item)
    this.snap = {
      phase: { kind: 'loading' },
      item: host.item,
      base: host.item.head,
      dirty: false,
      save: { kind: 'idle' },
      caps,
      access: { readOnly: true, reason: 'Opening…' },
      canUndo: false,
      canRedo: false,
      recovery: null,
      journal: 'ok',
      otherTabs: [],
      preview: null,
      conflict: null,
      notice: null,
      writer: LATEST_FORMAT,
    }
  }

  /* ── subscription ── */

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }
  getSnapshot = () => this.snap

  private update(patch: Partial<SessionSnapshot>) {
    this.snap = { ...this.snap, ...patch }
    this.snap = { ...this.snap, ...this.derived() }
    for (const l of this.listeners) l()
  }

  /** Fields computed from the controller's internal state. */
  private derived(): Partial<SessionSnapshot> {
    const s = this.snap
    const q = this.queue?.state
    const sequence = q?.sequence ?? 0
    return {
      canUndo: this.history.canUndo && !s.access.readOnly,
      canRedo: this.history.canRedo && !s.access.readOnly,
      undoLabel: this.history.undoLabel,
      redoLabel: this.history.redoLabel,
      dirty: sequence > this.versionSequence,
      save: this.saveState(q),
    }
  }

  private saveState(q: AutosaveState | undefined): SaveState {
    const s = this.snap
    if (s.phase.kind !== 'ready' || (s.access.readOnly && !this.queue?.dirty))
      return s.access.reason ? { kind: 'read-only', reason: s.access.reason } : { kind: 'idle' }
    if (this.savingVersion) return { kind: 'saving-version' }
    if (s.live && this.provider) {
      if (s.live.status === 'offline' || s.live.status === 'reconnecting')
        return { kind: 'offline', at: this.clock.now() }
      if (s.live.pending > 0) return { kind: 'saving-draft' }
      return s.live.seq > 0 ? { kind: 'shared', seq: s.live.seq } : { kind: 'idle' }
    }
    if (!q) return { kind: 'idle' }
    if (q.failure) {
      const retry = () => this.retry()
      if (q.failure.retryable)
        return this.journal?.durable
          ? { kind: 'offline', at: this.clock.now() }
          : {
              kind: 'error',
              message: q.failure.message + ' Changes are not stored on this device.',
              retry,
              code: q.failure.kind,
            }
      return { kind: 'error', message: q.failure.message, retry, code: q.failure.kind }
    }
    if (q.status === 'sending' || q.status === 'holding') return { kind: 'saving-draft' }
    if (q.sequence > q.acked) return { kind: 'editing' }
    if (q.acked > this.versionSequence) return { kind: 'draft-saved', at: this.draftAt }
    if (this.lastVersion) return { kind: 'version-saved', number: this.lastVersion.number }
    return { kind: 'idle' }
  }

  private notify(message: string) {
    this.update({ notice: { id: ++this.noticeId, message } })
  }

  /* ── lifecycle ── */

  /** Load (or reload after a StrictMode remount). Safe to call repeatedly. */
  start() {
    if (!this.closed) return
    this.closed = false
    const gen = ++this.generation
    void this.load(gen).catch((e) => {
      if (gen === this.generation)
        this.update({
          phase: { kind: 'error', message: (e as Error).message || 'Couldn’t open this file' },
        })
    })
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.generation++
    void this.writeJournal()
    this.queue?.close()
    this.queue = null
    this.provider?.close()
    this.provider = null
    this.presence?.stop()
    this.presence = null
    if (this.journalTimer !== null) this.clock.clearTimeout(this.journalTimer)
    this.journalTimer = null
    for (const c of this.cleanup.splice(0)) c()
  }

  private get kind() {
    return this.snap.item.kind
  }

  private key(session = this.sessionId): JournalKey {
    return { origin: this.origin, account: this.host.state.me.id, item: this.snap.item.id, session }
  }

  private async resolveOrigin() {
    if (this.options.origin) return this.options.origin
    try {
      const desktop = typeof window !== 'undefined' ? await window.desktop?.instance() : ''
      if (desktop) return desktop
    } catch {
      // fall back to the page origin
    }
    return typeof location !== 'undefined' ? location.origin : 'local'
  }

  private async load(gen: number) {
    const item = this.host.item
    this.origin = await this.resolveOrigin()
    const [d, journal] = await Promise.all([
      this.transport.detail(item.id),
      this.journal ?? Promise.resolve(this.options.journal ?? openDeviceJournal()),
    ])
    if (gen !== this.generation) return
    this.journal = journal
    this.cleanup.push(journal.onStatus((s) => this.update({ journal: s })))
    const caps = capabilities(item, d)
    const writer = d.format?.write ?? LATEST_FORMAT
    const opened = d.unreadable
      ? { status: 'invalid' as const, issues: [d.unreadable] }
      : isEditorKind(item.kind)
        ? openBody(d.body, item.kind, { file: item.id, revision: d.head })
        : { status: 'invalid' as const, issues: ['Not an editor file'] }
    const base = {
      detail: d,
      caps,
      writer,
      item: { ...item, head: d.head },
      base: d.head,
      journal: journal.status,
    }
    if (opened.status === 'future') {
      this.update({
        ...base,
        phase: { kind: 'future', version: opened.version },
        access: accessOf({ kind: this.kind, caps, opened: 'future' }),
      })
      return
    }
    if (opened.status === 'invalid') {
      this.update({
        ...base,
        phase: { kind: 'invalid', issues: opened.issues },
        access: accessOf({ kind: this.kind, caps, opened: 'invalid' }),
      })
      return
    }
    const access = accessOf({ kind: this.kind, caps, format: d.format })
    this.setupQueue()
    this.history.clear()
    this.journaled = 0
    this.versionSequence = this.queue!.sequence
    this.update({ ...base, phase: { kind: 'ready' }, model: opened.file, source: opened.source, access })
    // Announce this tab first so work open in other tabs is not offered as abandoned.
    if (this.startPresence())
      await new Promise((r) => this.clock.setTimeout(() => r(null), this.options.presenceWait ?? 60))
    if (gen !== this.generation) return
    if (!access.readOnly || access.suggestOnly) await this.findRecovery(gen, d, journal)
    if (gen !== this.generation) return
    this.guard()
    if (d.live && d.format?.collab && caps.edit && !this.snap.access.readOnly && !this.snap.recovery)
      this.connect(d)
  }

  private setupQueue() {
    this.queue?.close()
    this.queue = new AutosaveQueue({
      clock: this.clock,
      ...this.options.autosave,
      snapshot: () => {
        const value = serialize(this.snap.model!)
        const size = measure(value)
        if (!size.ok)
          throw new Error('This file is too large to save (' + Math.round(size.body / 1e6) + ' MB).')
        return { base: this.snap.base, value }
      },
      send: async (r) => {
        const res = await this.transport.draft({
          id: this.snap.item.id,
          base: r.base,
          value: r.value,
          session: this.sessionId,
          sequence: r.sequence,
          writer: this.snap.writer,
          device: this.device,
        })
        this.draftAt = this.clock.now()
        return res ?? undefined
      },
      onChange: () => this.update({}),
      onFailure: (f) => this.onFailure(f),
    })
  }

  private onFailure(f: Failure) {
    if (f.kind === 'forbidden') void this.recheckAccess()
    if (f.kind === 'stale-head')
      this.update({
        conflict: {
          kind: 'stale-head',
          head: f.details?.head as number | undefined,
          message: f.message,
        },
      })
  }

  /** Permission downgrade: refresh capabilities; keep unsaved work on this device. */
  private async recheckAccess() {
    try {
      const d = await this.transport.detail(this.snap.item.id)
      const caps = capabilities({ ...this.snap.item, level: d.caps?.level ?? this.snap.item.level }, d)
      this.revoked = !caps.edit
      this.update({
        caps,
        detail: { ...this.snap.detail!, ...d, body: this.snap.detail?.body },
        access: accessOf({ kind: this.kind, caps, format: d.format, revoked: this.revoked }),
      })
    } catch {
      this.revoked = true
      this.update({ access: readOnlyAccess('revoked') })
    }
    if (this.revoked)
      this.notify('Your access to this file changed. Unsaved work is kept on this device.')
  }

  /** Returns true when another tab can answer (a channel exists). */
  private startPresence() {
    const channel = this.options.channel ? this.options.channel() : openChannel()
    this.presence?.stop()
    this.presence = new TabPresence(channel, this.key(), (others) => this.update({ otherTabs: others }))
    this.presence.start()
    return !!channel
  }

  private guard() {
    const w =
      this.options.window === undefined
        ? typeof window === 'undefined'
          ? null
          : window
        : this.options.window
    if (!w) return
    this.cleanup.push(
      guardUnload(w, () =>
        unprotected({
          sequence: this.queue?.sequence ?? 0,
          journaled: this.journaled,
          acked: this.queue?.acked ?? 0,
        }),
      ),
    )
    const hide = () => void this.writeJournal()
    w.addEventListener('pagehide', hide)
    this.cleanup.push(() => w.removeEventListener('pagehide', hide))
  }

  /* ── recovery ── */

  private async findRecovery(gen: number, d: Detail, journal: Journal) {
    const scope = { origin: this.origin, account: this.host.state.me.id }
    // webStorage() returns null where reading localStorage itself throws (storage disabled).
    const storage =
      this.options.legacyStorage === undefined ? webStorage('local') : this.options.legacyStorage
    if (storage) {
      const r = await importLegacyDraft({
        storage,
        journal,
        scope,
        item: this.snap.item.id,
        kind: this.kind,
        device: this.device,
        now: this.clock.now(),
      })
      if (r.status === 'preserved')
        this.notify('An unreadable local draft was kept for recovery (' + r.reason + ').')
    }
    const { entries: all } = await journal.entries({ ...scope, item: this.snap.item.id })
    if (gen !== this.generation) return
    // Live pending work is replayed into the room on connect, not offered as a private draft.
    const busy = new Set(this.presence?.sessions ?? [])
    const live = all
      .filter((e) => e.kind === LIVE_PENDING && !busy.has(e.session.replace(/\.live$/, '')))
      .sort((a, b) => b.updated - a.updated)[0]
    const entries = all.filter((e) => e.kind !== LIVE_PENDING)
    if (live)
      try {
        const parsed = JSON.parse(live.body) as LivePending
        if (d.live) {
          this.liveResume = parsed
          void journal.remove(live)
        } else
          // Live editing was turned off since: offer the work as an ordinary recovery copy instead.
          entries.push({ ...live, kind: this.kind, body: serialize(parsed.model), sequence: 1 })
      } catch {
        // Unreadable live work stays in the journal for manual recovery.
      }
    const recovery = buildRecovery({
      kind: this.kind,
      head: d.head,
      headBody: d.body,
      journal: entries,
      drafts: d.drafts,
      legacyDraft: d.drafts ? undefined : (d.draft ?? undefined),
      active: this.presence?.sessions ?? [],
      session: this.sessionId,
    })
    for (const k of recovery.redundant.journal) void journal.remove(k)
    for (const s of recovery.redundant.server)
      void this.transport.discardDraft({ id: this.snap.item.id, session: s }).catch(() => {})
    if (recovery.candidates.length)
      this.update({
        recovery,
        access: accessOf({ kind: this.kind, caps: this.snap.caps, format: d.format, recovering: true }),
      })
  }

  /** Act on a recovery decision. `candidate` is a RecoveryCandidate id. */
  async resolveRecovery(choice: RecoveryChoice, candidate?: string) {
    const r = this.snap.recovery
    if (!r) return
    const c = r.candidates.find((x) => x.id === candidate)
    const finish = (rest = r.candidates.filter((x) => x !== c)) =>
      this.update({
        recovery: rest.length && choice !== 'keep' ? { ...r, candidates: rest } : null,
        access: accessOf({
          kind: this.kind,
          caps: this.snap.caps,
          format: this.snap.detail?.format,
          recovering: !!rest.length && choice !== 'keep',
          revoked: this.revoked,
        }),
      })
    if (choice === 'keep') {
      finish()
      if (this.snap.detail?.live && this.snap.detail.format?.collab) this.connect(this.snap.detail)
      return
    }
    if (!c) return
    if (choice === 'discard') {
      await this.discardCandidate(c)
      finish()
      return
    }
    const opened = openBody(c.body, this.kind, { file: this.snap.item.id, revision: c.base })
    if (opened.status !== 'ready') {
      this.notify('This copy can’t be opened. Download it instead.')
      return
    }
    if (choice === 'copy') {
      const copy = await this.makeCopy(this.stem + ' (recovered)', opened.file)
      if (copy) {
        await this.discardCandidate(c)
        finish()
        this.notify('Saved your recovered work as “' + copy.name + '”.')
      }
      return
    }
    // resume: the recovered work becomes this session's working copy.
    this.history.clear()
    this.update({
      model: opened.file,
      base: c.base,
      recovery: null,
      access: accessOf({ kind: this.kind, caps: this.snap.caps, format: this.snap.detail?.format }),
    })
    this.queue!.edit()
    this.scheduleJournal()
    await this.writeJournal()
    if (await this.queue!.flush()) await this.discardCandidate(c)
    else if (c.journal && this.journaled >= (this.queue?.sequence ?? 0))
      await this.journal?.remove(c.journal)
    if (c.behind)
      this.update({
        conflict: {
          kind: 'stale-head',
          head: this.snap.detail?.head,
          message:
            'This work is based on version ' +
            c.base +
            '. Save it as a copy, or review the newer version.',
        },
      })
  }

  private async discardCandidate(c: { journal?: JournalKey; server?: string }) {
    if (c.journal) await this.journal?.remove(c.journal)
    if (c.server)
      await this.transport.discardDraft({ id: this.snap.item.id, session: c.server }).catch(() => {})
  }

  /* ── editing ── */

  apply = (tx: Transaction) => {
    const s = this.snap
    if (s.phase.kind !== 'ready' || !s.model || s.preview) return
    if (s.access.readOnly && !(s.access.suggestOnly && suggestionText(tx.ops))) {
      this.notify(
        s.access.reason ? s.access.reason + '. ' + (s.access.detail ?? '') : 'You can’t edit this file.',
      )
      return
    }
    const r = applyOps(s.model, tx.ops)
    if (!r.inverse.length) return
    if (tx.history !== false)
      this.history.record({
        label: tx.label,
        group: tx.group,
        ops: tx.ops,
        inverse: r.inverse,
        before: tx.before,
        after: tx.after,
      })
    this.commit(r.root, tx.ops, tx.broadcast !== false)
  }

  private commit(model: NativeFile, ops: Op[], broadcast: boolean) {
    this.snap = { ...this.snap, model }
    if (this.provider) {
      if (broadcast) this.provider.send(ops)
    } else this.queue?.edit()
    this.scheduleJournal()
    this.update({ conflict: this.snap.conflict })
  }

  undo = (): Location | undefined => this.replay('undo')
  redo = (): Location | undefined => this.replay('redo')

  private replay(which: 'undo' | 'redo') {
    const s = this.snap
    if (!s.model || s.access.readOnly || s.preview) return undefined
    const r = which === 'undo' ? this.history.undo(s.model) : this.history.redo(s.model)
    if (!r) return undefined
    this.commit(r.model, r.ops, true)
    return r.location
  }

  /** Seal the current undo step (stop merging), for example on blur or after navigation. */
  seal() {
    this.history.seal()
  }

  /** Apply operations from a live room: no local undo, no draft. */
  private applyRemote(ops: Op[]) {
    if (!this.snap.model) return
    const r = applyOps(this.snap.model, ops)
    this.snap = { ...this.snap, model: r.root }
    this.scheduleJournal()
    this.update({})
    for (const l of this.remoteListeners) l(ops)
  }

  onRemote = (fn: (ops: Op[]) => void) => {
    this.remoteListeners.add(fn)
    return () => void this.remoteListeners.delete(fn)
  }

  /* ── journal ── */

  private scheduleJournal() {
    if (this.journalTimer !== null) this.clock.clearTimeout(this.journalTimer)
    this.journalTimer = this.clock.setTimeout(() => {
      this.journalTimer = null
      void this.writeJournal()
    }, this.options.journalDelay ?? 150)
  }

  /** Write the working copy to the local journal now. */
  async writeJournal() {
    const s = this.snap
    const q = this.queue
    if (!this.journal || !s.model || !q || q.sequence <= this.versionSequence) return
    if (this.journaled >= q.sequence) return
    const sequence = q.sequence
    const status = await this.journal.write({
      ...this.key(),
      kind: this.kind,
      base: s.base,
      body: serialize(s.model),
      sequence,
      acked: q.acked,
      format: LATEST_FORMAT,
      device: this.device,
      updated: this.clock.now(),
      name: s.item.name,
    })
    if (status === 'ok') this.journaled = Math.max(this.journaled, sequence)
  }

  /* ── versions ── */

  /** Explicit Save version: flush, then write a new head (or a live checkpoint). */
  async saveVersion(label?: string): Promise<SavedItem | null> {
    const s = this.snap
    const q = this.queue
    if (!s.model || !q || (s.access.readOnly && !s.access.suggestOnly) || this.savingVersion) return null
    if (!s.dirty && s.source === 2 && !this.provider) {
      // Nothing new: name the current version instead of writing a duplicate.
      if (label) await this.setLabel(s.base, label)
      this.notify(
        label
          ? 'Named version ' + s.base + ' “' + label + '”.'
          : 'No changes since version ' + s.base + '.',
      )
      return null
    }
    this.savingVersion = true
    this.update({})
    const request = newId('r')
    try {
      const saved = await q.checkpoint(async (sequence) => {
        if (this.provider) {
          await this.provider.flush()
          return this.transport.checkpoint({ id: s.item.id, label })
        }
        const value = serialize(this.snap.model!)
        const size = measure(value)
        if (!size.ok) throw new RequestError('This file is too large to save.', 413, 'too_large')
        return this.transport.save({
          id: s.item.id,
          base: this.snap.base,
          value,
          session: this.sessionId,
          sequence,
          writer: this.snap.writer,
          request,
          label,
        })
      })
      const number = saved.revision ?? saved.head
      this.versionSequence = Math.max(this.versionSequence, q.acked)
      this.lastVersion = { number }
      this.history.seal()
      this.savingVersion = false
      this.update({
        item: { ...this.snap.item, ...saved },
        base: saved.head,
        source: 2,
        conflict: null,
        detail: this.snap.detail ? { ...this.snap.detail, head: saved.head } : this.snap.detail,
      })
      if (!q.dirty) {
        await this.journal?.remove(this.key())
        this.journaled = 0
      } else void this.writeJournal()
      void this.host.refresh().catch(() => {})
      void this.reloadDetail()
      return saved
    } catch (e) {
      this.savingVersion = false
      const f = classify(e)
      if (f.kind === 'stale-head' || f.kind === 'host-changed')
        this.update({
          conflict: {
            kind: f.kind,
            head: f.details?.head as number | undefined,
            message: f.kind === 'host-changed' ? (e as Error).message : f.message,
            missing: !!f.details?.missing,
          },
        })
      else if (f.kind === 'forbidden') void this.recheckAccess()
      this.update({})
      if (f.kind !== 'host-changed') this.notify('Couldn’t save version: ' + f.message)
      return null
    }
  }

  /** Retry after a failed draft. */
  retry() {
    this.queue?.retry()
  }

  /** Save `model` (default: the working copy) as a new file next to this one. */
  async makeCopy(name = 'Copy of ' + this.stem, model = this.snap.model): Promise<Item | null> {
    if (!model) return null
    const value = serialize(model)
    try {
      let created: Item
      try {
        created = await this.transport.create({ name, kind: this.kind, parent: this.snap.item.parent })
      } catch (e) {
        if (!(e instanceof RequestError) || e.status !== 403) throw e
        created = await this.transport.create({ name, kind: this.kind, parent: null })
      }
      const saved = await this.transport.save({
        id: created.id,
        // A new file in a mounted folder already exists on the host as version 1.
        base: created.head ?? 0,
        value,
        session: this.sessionId,
        sequence: 1,
        writer: LATEST_FORMAT,
        request: newId('r'),
      })
      void this.host.refresh().catch(() => {})
      return { ...created, ...saved }
    } catch (e) {
      this.notify('Couldn’t make a copy: ' + classify(e).message)
      return null
    }
  }

  /**
   * Mounted files: the host changed the file since it was opened. Replace latest saves this work on
   * top of the host's version, which the server keeps as a version first.
   */
  async replaceLatest(): Promise<SavedItem | null> {
    const c = this.snap.conflict
    if (c?.kind !== 'host-changed' || c.missing || c.head === undefined) return null
    this.update({ base: c.head, conflict: null })
    return this.saveVersion()
  }

  /**
   * Mounted files: open the host's latest version. This session's unsaved work is kept as a separate
   * recoverable draft first, so nothing is lost.
   */
  async reloadLatest() {
    const s = this.snap
    if (s.model && this.queue && (this.queue.dirty || s.dirty)) {
      const keepSession = this.sessionId + '-before-reload-' + this.clock.now()
      const value = serialize(s.model)
      await this.journal?.write({
        ...this.key(keepSession),
        kind: this.kind,
        base: s.base,
        body: value,
        sequence: this.queue.sequence,
        acked: 0,
        format: LATEST_FORMAT,
        device: this.device,
        updated: this.clock.now(),
        name: s.item.name,
      })
      await this.transport
        .draft({
          id: s.item.id,
          base: s.base,
          value,
          session: keepSession,
          sequence: 1,
          writer: s.writer,
          device: this.device,
        })
        .catch(() => {})
    }
    try {
      await this.discardChanges()
      this.notify('Opened the latest version. Your changes were kept as a draft you can recover.')
    } catch (e) {
      this.notify('Couldn’t reload: ' + classify(e).message)
    }
  }

  /**
   * Mounted files: the folder listing reports a newer version than the one being edited, so the host
   * changed it. Shown at once rather than only when saving.
   */
  noticeHostChange(head: number) {
    const s = this.snap
    if (!s.item.mount || s.phase.kind !== 'ready' || head <= s.base || s.conflict) return
    if (this.savingVersion || (this.lastVersion && this.lastVersion.number >= head)) return
    // Nothing unsaved: just show the host's version.
    if (!s.dirty && !this.queue?.dirty) {
      void this.discardChanges()
        .then(() => this.notify('Updated to the latest version from the host.'))
        .catch(() => {})
      return
    }
    this.update({
      conflict: {
        kind: 'host-changed',
        head,
        message: 'This file changed on the host since you opened it.',
      },
    })
  }

  /** Name without a mounted native extension, for naming copies. */
  private get stem() {
    return this.snap.item.name.replace(/\.dev(doc|sheet|slides)$/i, '')
  }

  /** Copy-on-conflict: keep this work as a separate file and open it. */
  async saveConflictCopy() {
    const copy = await this.makeCopy(this.stem + ' (my changes)')
    if (!copy) return null
    // The copy now holds the work; this file's draft is no longer needed.
    this.queue?.acknowledge()
    await this.journal?.remove(this.key())
    await this.transport.discardDraft({ id: this.snap.item.id, session: this.sessionId }).catch(() => {})
    this.versionSequence = this.queue?.sequence ?? 0
    this.update({ conflict: null })
    return copy
  }

  private async reloadDetail() {
    try {
      const d = await this.transport.detail(this.snap.item.id)
      const caps = capabilities(this.snap.item, d)
      this.update({ detail: d, caps, item: { ...this.snap.item, head: d.head } })
    } catch {
      // History will refresh next time it opens.
    }
  }

  /** Reload detail for panels (history, threads). */
  refreshDetail = () => this.reloadDetail()

  private body(revision: number) {
    let p = this.bodies.get(revision)
    if (!p) {
      p = this.transport.detail(this.snap.item.id, revision).then((d) => {
        const o = openBody(d.body, this.kind, { file: this.snap.item.id, revision })
        return o.status === 'ready' ? o.file : null
      })
      p.catch(() => this.bodies.delete(revision))
      this.bodies.set(revision, p)
    }
    return p
  }

  /** Open an immutable snapshot of a revision for preview. */
  async preview(revision: number) {
    this.update({ preview: { revision, status: 'loading' } })
    try {
      const d = await this.transport.detail(this.snap.item.id, revision)
      if (this.snap.preview?.revision !== revision) return
      const o = openBody(d.body, this.kind, { file: this.snap.item.id, revision })
      this.update({
        preview:
          o.status === 'ready'
            ? { revision, status: 'ready', model: o.file }
            : o.status === 'future'
              ? { revision, status: 'future', message: 'Saved by a newer version of DevDrive.' }
              : { revision, status: 'invalid', message: o.issues.join('; ') },
      })
    } catch (e) {
      if (this.snap.preview?.revision === revision)
        this.update({ preview: { revision, status: 'error', message: classify(e).message } })
    }
  }

  closePreview() {
    this.update({ preview: null })
  }

  /** Compare two revisions ('current' = the working copy). */
  async compare(a: number | 'current', b: number | 'current'): Promise<DiffResult | null> {
    const differ = this.options.diff
    if (!differ) return null
    const load = (x: number | 'current') =>
      x === 'current' ? Promise.resolve(this.snap.model ?? null) : this.body(x)
    const [ma, mb] = await Promise.all([load(a), load(b)])
    if (!ma || !mb) return null
    return differ(this.kind, ma, mb)
  }

  /**
   * Restore a revision as a new head. Current unsaved work is kept: flushed as this session's draft
   * and preserved under a separate recovery session, so it can be recovered or copied later.
   */
  async restore(revision: number): Promise<boolean> {
    const s = this.snap
    if (!s.model || s.access.readOnly || !this.queue) return false
    const id = s.item.id
    let kept = false
    if (this.queue.dirty || this.snap.dirty) {
      const keepSession = this.sessionId + '-before-v' + revision
      const value = serialize(s.model)
      await this.journal?.write({
        ...this.key(keepSession),
        kind: this.kind,
        base: s.base,
        body: value,
        sequence: this.queue.sequence,
        acked: 0,
        format: LATEST_FORMAT,
        device: this.device,
        updated: this.clock.now(),
        name: s.item.name,
      })
      await this.transport
        .draft({
          id,
          base: s.base,
          value,
          session: keepSession,
          sequence: 1,
          writer: s.writer,
          device: this.device,
        })
        .catch(() => {})
      kept = true
    }
    try {
      const restored = await this.queue.checkpoint(async () => {
        const fresh = await this.transport.detail(id)
        return {
          fresh,
          item: await this.transport.restoreVersion({ id, base: revision, head: fresh.head }),
        }
      })
      const d = await this.transport.detail(id)
      const o = openBody(d.body, this.kind, { file: id, revision: d.head })
      if (o.status !== 'ready') throw new Error('The restored version can’t be opened here.')
      this.history.clear()
      this.versionSequence = this.queue.sequence
      this.lastVersion = { number: d.head }
      await this.journal?.remove(this.key())
      await this.transport.discardDraft({ id, session: this.sessionId }).catch(() => {})
      this.journaled = 0
      this.update({
        model: o.file,
        base: d.head,
        detail: d,
        item: { ...this.snap.item, ...restored.item, head: d.head },
        preview: null,
        conflict: null,
      })
      void this.host.refresh().catch(() => {})
      this.notify(
        'Restored version ' +
          revision +
          ' as version ' +
          d.head +
          '.' +
          (kept ? ' Your unsaved work was kept as a draft you can recover.' : ''),
      )
      return true
    } catch (e) {
      this.notify('Couldn’t restore: ' + classify(e).message)
      return false
    }
  }

  /** Delete one kept version (administrators, mounted files). */
  async deleteVersion(revision: number) {
    try {
      const remove = this.transport.deleteVersion ?? httpTransport.deleteVersion!
      await remove({ id: this.snap.item.id, base: revision })
      if (this.snap.preview?.revision === revision) this.update({ preview: null })
      await this.reloadDetail()
      this.notify('Deleted version ' + revision + '.')
    } catch (e) {
      this.notify('Couldn’t delete version: ' + classify(e).message)
    }
  }

  async setLabel(revision: number, label: string) {
    try {
      await this.transport.label({ id: this.snap.item.id, base: revision, value: label })
      await this.reloadDetail()
    } catch (e) {
      this.notify('Couldn’t rename version: ' + classify(e).message)
    }
  }

  /** Throw away this session's unsaved changes (explicit) and return to the head. */
  async discardChanges() {
    const d = this.snap.detail
    if (!d || !this.queue) return
    const fresh = await this.transport.detail(this.snap.item.id)
    const o = openBody(fresh.body, this.kind, { file: this.snap.item.id, revision: fresh.head })
    if (o.status !== 'ready') return
    this.queue.acknowledge()
    this.versionSequence = this.queue.sequence
    this.history.clear()
    await this.journal?.remove(this.key())
    await this.transport.discardDraft({ id: this.snap.item.id, session: this.sessionId }).catch(() => {})
    this.journaled = 0
    this.update({ model: o.file, base: fresh.head, detail: fresh, conflict: null })
  }

  /* ── file actions ── */

  async rename(name: string) {
    const clean = name.trim()
    if (!clean || clean === this.snap.item.name) return
    const before = this.snap.item
    this.update({ item: { ...before, name: clean } })
    try {
      const x = await this.transport.rename({ id: before.id, name: clean })
      this.update({ item: { ...this.snap.item, name: x.name ?? clean } })
      void this.host.refresh().catch(() => {})
    } catch (e) {
      this.update({ item: { ...this.snap.item, name: before.name } })
      this.notify('Couldn’t rename: ' + classify(e).message)
    }
  }

  async star() {
    const next = !this.snap.item.star
    this.update({ item: { ...this.snap.item, star: next } })
    try {
      await this.transport.star({ id: this.snap.item.id, edit: next })
      void this.host.refresh().catch(() => {})
    } catch (e) {
      this.update({ item: { ...this.snap.item, star: !next } })
      this.notify('Couldn’t update star: ' + classify(e).message)
    }
  }

  /** Move to another folder (owners). Moving can change who has access through folders. */
  async move(parent: string | null) {
    const before = this.snap.item
    try {
      const x = await this.transport.move({ id: before.id, parent, edit: true })
      this.update({ item: { ...this.snap.item, parent: x?.parent ?? parent } })
      void this.host.refresh().catch(() => {})
      return true
    } catch (e) {
      this.notify('Couldn’t move: ' + classify(e).message)
      return false
    }
  }

  /* ── live ── */

  private connect(d: Detail) {
    if (this.provider || !this.snap.model || !isEditorKind(this.kind)) return
    const connect = this.options.connect ?? connectLive
    // The provider replays journaled work against the room's generation (a restore offers a copy).
    const resume = this.liveResume
    this.liveResume = null
    if (resume) this.update({ model: resume.model })
    try {
      this.provider = connect({
        item: this.snap.item.id,
        kind: this.kind,
        client: this.sessionId,
        user: { id: this.host.state.me.id, handle: this.host.state.me.handle },
        base: this.snap.model,
        head: d.head,
        onRemote: (ops) => this.applyRemote(ops),
        ...(resume ? { resume: resume.pending, base: resume.model } : {}),
        onPending: () => void this.journalLive(),
        onState: (live) => this.update({ live }),
        onReset: (file) => {
          this.history.clear()
          this.update({ model: file })
          this.notify(
            'This file was restored by someone else. You are now editing the restored version.',
          )
        },
        writer: this.snap.writer,
        onRecovery: (local) => void this.keepRecoveryCopy(local),
        onAccess: (edit) => {
          this.revoked = !edit
          this.update({
            access: accessOf({
              kind: this.kind,
              caps: { ...this.snap.caps, edit },
              format: this.snap.detail?.format,
              revoked: !edit,
            }),
          })
          if (!edit) this.notify('Your access changed. You can no longer edit this file.')
        },
        onCheckpoint: (head) => {
          this.lastVersion = { number: head }
          this.update({ base: head, item: { ...this.snap.item, head } })
          void this.reloadDetail()
        },
        onReview: () => void this.reloadDetail(),
      })
      // Any pending private draft is superseded by the room; stop sending whole-body drafts.
      this.queue?.cancel()
    } catch (e) {
      this.provider = null
      this.notify(
        'Live editing isn’t available right now (' +
          ((e as Error).message || 'unknown error') +
          '). Changes are saved as private drafts.',
      )
    }
  }

  /** Journal unacknowledged live work so a crash or offline quit doesn't lose it; clear it once acked. */
  private async journalLive() {
    const provider = this.provider
    if (!this.journal || !provider || !this.snap.model) return
    const key = this.key(this.sessionId + '.live')
    const pending = provider.pendingState()
    if (!pending.batches.length && !pending.text.length) return void (await this.journal.remove(key))
    const body: LivePending = { pending, model: this.snap.model, head: this.snap.base }
    await this.journal.write({
      ...key,
      kind: LIVE_PENDING,
      base: this.snap.base,
      body: JSON.stringify(body),
      sequence: 0,
      acked: 0,
      format: LATEST_FORMAT,
      device: this.device,
      updated: this.clock.now(),
      name: this.snap.item.name,
    })
  }

  /** Flush a live room (no version is created). Resolves with the acknowledged sequence. */
  async flushLive() {
    return this.provider ? this.provider.flush() : 0
  }

  /** Live work that could not be carried over is kept on this device and offered for recovery. */
  private async keepRecoveryCopy(local: NativeFile) {
    const session = this.sessionId + '-live-' + this.clock.now()
    await this.journal?.write({
      ...this.key(session),
      kind: this.kind,
      base: this.snap.base,
      body: serialize(local),
      sequence: 1,
      acked: 0,
      format: LATEST_FORMAT,
      device: this.device,
      updated: this.clock.now(),
      name: this.snap.item.name,
    })
    this.notify(
      'Some of your changes couldn’t be merged. They are kept on this device; reopen the file to recover them.',
    )
  }

  /** Turn live editing on or off for this file. Unsaved draft changes are saved as a version first. */
  async setLive(on: boolean) {
    const s = this.snap
    if (!s.caps.owner && !s.caps.edit) return false
    try {
      if (on && this.snap.dirty && !(await this.saveVersion())) return false
      await this.transport.live({ id: s.item.id, edit: on })
      const d = await this.transport.detail(s.item.id)
      this.update({ detail: d })
      if (on && d.live && d.format?.collab) this.connect(d)
      if (!on && this.provider) {
        await this.provider.flush().catch(() => 0)
        this.provider.close()
        this.provider = null
        this.update({ live: undefined })
      }
      return true
    } catch (e) {
      this.notify('Couldn’t change live editing: ' + classify(e).message)
      return false
    }
  }

  /* ── editor-facing session ── */

  /** The EditorSession passed to kind editors (stable while the snapshot is unchanged). */
  get session(): EditorSession | null {
    const s = this.snap
    if (!s.model) return null
    if (this.sessionCache?.snap === s) return this.sessionCache.session
    const session: EditorSession = {
      model: s.model,
      apply: this.apply,
      undo: this.undo,
      redo: this.redo,
      canUndo: s.canUndo,
      canRedo: s.canRedo,
      undoLabel: s.undoLabel,
      redoLabel: s.redoLabel,
      caps: s.caps,
      readOnly: s.access.readOnly,
      readOnlyReason: s.access.reason,
      save: s.save,
      live: s.live,
      sessionId: this.sessionId,
      onRemote: this.onRemote,
    }
    this.sessionCache = { snap: s, session }
    return session
  }
}

/** A read-only session over a fixed model (version previews). */
export function staticSession<M extends NativeFile>(
  model: M,
  caps: Capabilities,
  reason = 'Preview',
): EditorSession<M> {
  return {
    model,
    apply: () => {},
    undo: () => undefined,
    redo: () => undefined,
    canUndo: false,
    canRedo: false,
    caps: { ...caps, edit: false, accept: false, comment: false, suggest: false },
    readOnly: true,
    readOnlyReason: reason,
    save: { kind: 'read-only', reason },
    sessionId: 'preview',
    onRemote: () => () => {},
  }
}

/** React binding: one controller per mounted editor (the route is keyed by item ID). */
export function useEditorSession(host: EditorHost, options?: SessionOptions) {
  const [controller] = useState(() => new SessionController(host, options))
  controller.host = host
  useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
  useEffect(() => {
    controller.start()
    return () => controller.close()
  }, [controller])
  return controller
}
