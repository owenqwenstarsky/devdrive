// Live session provider: connects to a file's room, sends local operations, replays remote ones.
//
// The client keeps a confirmed model (everything the server sequenced, applied in sequence order)
// and pending local batches on top. Remote updates are applied to the confirmed model and pending
// batches re-applied (rebase.ts); the session receives the operations that turn its model into the
// new visible model through onRemote. Local batches are sent one request at a time with increasing
// client sequence numbers; a lost response is retried with the same number, which the server
// answers with the original acknowledgement. A batch stays pending until its own update arrives in
// the sequenced stream. Docs text travels as ProseMirror steps per tab (bindings.ts).
//
// Reconnects resume from the last applied sequence with exponential backoff. While offline, edits
// stay pending (pendingState() exposes them for the session journal) and are sent after reconnecting;
// competing same-path values and edits to deleted content become conflicts with both alternatives.
import type { Schema } from '@tiptap/pm/model'
import { Step } from '@tiptap/pm/transform'
import { applyOps, set, type Op } from '../model/ops'
import type { DocFile, NativeFile } from '../model/v2'
import type { EditorKind } from '../model/flags'
import { LATEST_FORMAT } from '../model/flags'
import type { RichNode } from '../model/richtext'
import type { LiveConflict, LiveSession, LiveStatus } from '../session/types'
import { Awareness } from './awareness'
import { TextChannel, type ChannelHost } from './bindings'
import { rebase, replaceConfirmed, same, undoAll, type ConflictDraft } from './rebase'
import { docSchema } from './text'
import { httpTransport, type Ack, type RoomEvent, type Transport, type UpdateEvent } from './transport'

export type Clock = {
  now: () => number
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (t: unknown) => void
}
const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
}

/** Unsent or unacknowledged local work, in a form the session journal can store and restore. */
export type PendingState = {
  client: string
  generation: number
  /** Room sequence the batches apply on top of. */
  seq: number
  nextClientSeq: number
  batches: { ops: Op[]; inverse: Op[]; client?: string; clientSeq?: number }[]
  /** Docs tabs with unconfirmed text: the confirmed document and the steps on top. */
  text: { tab: string; base: RichNode; steps: unknown[] }[]
}

export type ConnectOptions = {
  item: string
  kind: EditorKind
  /** Per-tab session/client ID. */
  client: string
  user: { id: string; handle: string }
  /** Model the room should start from when this client seeds it. */
  base: NativeFile
  head: number
  /** Called with remote operations (already sequenced by the server) to apply to the model. */
  onRemote: (ops: Op[]) => void
  /** Called whenever connection state, peers, pending count or conflicts change. */
  onState: (s: LiveSession) => void
  /** Called when the server announces a new generation (restore); the session must reload. */
  onReset: (file: NativeFile, seq: number) => void

  /** Transport (default: HTTP + Server-Sent Events). */
  transport?: Transport
  /** Native format version this client writes (default: latest). Older writers are refused. */
  writer?: number
  /** Room generation and sequence `base` already reflects (resume without a full download). */
  generation?: number
  seq?: number
  /** Journaled pending work from pendingState(); `base` must be the journaled visible model. */
  resume?: PendingState
  /** Pending work changed (journal it with pendingState()). */
  onPending?: (count: number) => void
  /**
   * Local work could not be carried over (the room was restored to another version, or this client
   * was too far behind to rebase text). `local` is the model as this person last saw it, so the
   * session can offer to save a recovery copy.
   */
  onRecovery?: (local: NativeFile, reason: 'reset' | 'replaced') => void
  /** Edit permission changed while connected (viewers stay connected read-only). */
  onAccess?: (edit: boolean) => void
  /** A version was saved from the room (Save version / checkpoint). */
  onCheckpoint?: (head: number, seq: number) => void
  /** Review threads changed; reload comments. */
  onReview?: () => void
  /** Docs schema (default: docSchema()). */
  schema?: Schema
  clock?: Clock
  random?: () => number
  /** Reconnect backoff in ms. */
  backoff?: { base: number; max: number }
  /** Stream watchdog and sequence-gap repair delays in ms. */
  timing?: { watchdog?: number; gap?: number }
}

export type LiveProvider = {
  /** Queue local operations for the room. */
  send: (ops: Op[]) => void
  /** Resolve once all pending operations are acknowledged (or reject when offline). */
  flush: () => Promise<number>
  close: () => void
  /** Current live session state (the same value passed to onState). */
  session: () => LiveSession
  /** Pending work for the journal. */
  pendingState: () => PendingState
  /** Reconnect now (for example from a "Retry" button). */
  reconnect: () => void
}

type BatchState = 'queued' | 'inflight' | 'acked'
type Batch = {
  ops: Op[]
  inverse: Op[]
  client?: string
  clientSeq?: number
  state: BatchState
  /** Do not resend before this sequence was applied (after a conflict rejection). */
  wait?: number
  retries?: number
}
type Conflict = LiveConflict & { resolve: ConflictDraft['resolve'] }

const MAX_BATCH = 2000

export class LiveError extends Error {
  constructor(
    message: string,
    readonly status: LiveStatus,
  ) {
    super(message)
  }
}

export function connectLive(o: ConnectOptions): LiveProvider {
  const transport = o.transport ?? httpTransport()
  const writer = o.writer ?? LATEST_FORMAT
  const clock = o.clock ?? realClock
  const random = o.random ?? Math.random
  const backoff = o.backoff ?? { base: 500, max: 30_000 }
  const WATCHDOG = o.timing?.watchdog ?? 60_000
  const GAP = o.timing?.gap ?? 3000
  let schema: Schema | undefined = o.schema
  const getSchema = () => (schema ??= docSchema())

  const own = new Set([o.client])
  if (o.resume?.client) own.add(o.resume.client)
  let status: LiveStatus = 'connecting'
  let edit = true
  let generation = o.resume?.generation ?? o.generation ?? 0
  let seq = o.resume?.seq ?? o.seq ?? 0
  let synced = generation > 0
  let nextClientSeq = o.resume && o.resume.client === o.client ? o.resume.nextClientSeq : 1
  let pending: Batch[] = (o.resume?.batches ?? []).map((b) => ({ ...b, state: 'queued' as const }))
  let visible: NativeFile = o.base
  let confirmed: NativeFile = applyOps(visible, undoAll(pending)).root
  let conflicts: Conflict[] = []
  let conflictId = 0
  const buffer = new Map<number, UpdateEvent>()
  let inflight = false
  let sub: { close(): void } | null = null
  let attempt = 0
  let retryTimer: unknown = null,
    pumpTimer: unknown = null,
    gapTimer: unknown = null,
    watchdog: unknown = null
  let closed = false
  let notifyQueued = false,
    pumpQueued = false
  const waiters: { resolve: (n: number) => void; reject: (e: Error) => void }[] = []

  const awareness = new Awareness(o.client, (p) => transport.presence(o.item, p), { clock })
  awareness.onChange(() => notify())

  /* ── Docs text channels ── */
  const channels = new Map<string, TextChannel>()
  const extensions = new Map<string, unknown>()
  const host: ChannelHost = {
    get schema() {
      return getSchema()
    },
    seq: () => seq,
    changed: () => {
      schedulePump()
      notify()
      o.onPending?.(pendingCount())
    },
    select: (s) => awareness.set({ selection: s, location: { tab: s.tab } }),
    peers: () => awareness.list(),
    onPeers: (fn) => awareness.onChange(fn),
    stored: (tab) => (visible as DocFile).tabs?.find((t) => t.id === tab)?.doc,
  }
  const channel = (tab: string) => {
    let c = channels.get(tab)
    if (!c) channels.set(tab, (c = new TextChannel(tab, host)))
    return c
  }
  for (const t of o.resume?.text ?? []) {
    try {
      channel(t.tab).restore(t.base, t.steps)
    } catch {
      // A journal that no longer parses is left to the session's recovery copy.
    }
  }

  /* ── State reporting ── */
  const pendingCount = () =>
    pending.reduce((n, b) => n + (b.ops.length ? 1 : 0), 0) +
    [...channels.values()].reduce((n, c) => n + c.pending, 0)

  function session(): LiveSession {
    return {
      status,
      peers: awareness.list(),
      pending: pendingCount(),
      seq,
      setPresence: (p) => awareness.set(p),
      textExtension:
        o.kind === 'doc'
          ? (tab: string) => {
              let ext = extensions.get(tab)
              if (!ext) extensions.set(tab, (ext = channel(tab).extension()))
              return ext
            }
          : undefined,
      conflicts: conflicts.map(({ resolve: _r, ...c }) => c),
      resolveConflict,
    }
  }

  function notify() {
    if (notifyQueued || closed) return
    notifyQueued = true
    queueMicrotask(() => {
      notifyQueued = false
      if (closed) return
      settleWaiters()
      o.onState(session())
    })
  }

  function pendingChanged() {
    notify()
    o.onPending?.(pendingCount())
  }

  function settleWaiters() {
    if (!waiters.length) return
    if (status === 'offline' || status === 'denied' || status === 'closed') {
      const e = new LiveError(
        status === 'offline' ? 'Offline: changes are stored on this device' : 'Live editing unavailable',
        status,
      )
      for (const w of waiters.splice(0)) w.reject(e)
      return
    }
    if (pendingCount() === 0) for (const w of waiters.splice(0)) w.resolve(seq)
  }

  function setStatus(s: LiveStatus) {
    if (status === s) return
    status = s
    notify()
  }

  /* ── Connection ── */
  function connect() {
    if (closed || status === 'denied' || status === 'closed') return
    clock.clearTimeout(retryTimer)
    retryTimer = null
    sub?.close()
    sub = null
    buffer.clear()
    clearGap()
    if (!transport.online()) {
      setStatus('offline')
      return
    }
    if (status !== 'connecting') setStatus('reconnecting')
    sub = transport.subscribe(
      {
        item: o.item,
        client: o.client,
        since: synced ? seq : undefined,
        generation: synced ? generation : undefined,
        writer,
      },
      { event: onEvent, error: onStreamError },
    )
    armWatchdog()
  }

  function onStreamError() {
    sub = null
    if (closed || status === 'denied' || status === 'closed') return
    setStatus(transport.online() ? 'reconnecting' : 'offline')
    scheduleReconnect()
  }

  function scheduleReconnect() {
    if (retryTimer !== null || closed) return
    const delay = Math.min(backoff.max, backoff.base * 2 ** attempt) * (0.5 + random() / 2)
    attempt++
    retryTimer = clock.setTimeout(() => {
      retryTimer = null
      connect()
    }, delay)
  }

  function armWatchdog() {
    clock.clearTimeout(watchdog)
    watchdog = clock.setTimeout(() => {
      watchdog = null
      if (sub && !closed) {
        sub.close()
        onStreamError()
      }
    }, WATCHDOG)
  }

  function clearGap() {
    clock.clearTimeout(gapTimer)
    gapTimer = null
  }
  function armGap() {
    if (gapTimer !== null) return
    gapTimer = clock.setTimeout(() => {
      gapTimer = null
      // A missing update did not arrive: resume from the last applied sequence.
      if (buffer.size && !closed) connect()
    }, GAP)
  }

  const unwatch = transport.watch((online) => {
    if (closed) return
    if (online) {
      if (status === 'offline' || status === 'reconnecting') {
        attempt = 0
        connect()
      }
    } else {
      sub?.close()
      sub = null
      setStatus('offline')
    }
  })

  /* ── Events ── */
  function onEvent(e: RoomEvent) {
    if (closed) return
    armWatchdog()
    switch (e.type) {
      case 'ping':
        return
      case 'hello': {
        attempt = 0
        edit = e.edit
        awareness.reset(e.peers)
        if (synced && e.generation !== generation) {
          if (e.file) restart(e.generation, e.seq, e.file)
        } else if (e.file) replaceFile(e.file, e.seq, e.generation)
        generation = e.generation
        synced = true
        setStatus('live')
        if (Object.keys(awareness.state).length) awareness.flush()
        schedulePump()
        return
      }
      case 'update':
        return receive(e)
      case 'presence':
        if (e.peer.client !== o.client) awareness.upsert(e.peer)
        return
      case 'leave':
        return awareness.remove(e.client)
      case 'reset':
        return restart(e.generation, e.seq, e.file)
      case 'access':
        edit = e.edit
        o.onAccess?.(edit)
        notify()
        if (edit) schedulePump()
        return
      case 'checkpoint':
        return o.onCheckpoint?.(e.head, e.seq)
      case 'review':
        return o.onReview?.()
      case 'denied':
        stop('denied')
        if (e.code !== 'writer_outdated') o.onAccess?.(false)
        return
      case 'closed':
        if (e.retry) {
          sub?.close()
          sub = null
          setStatus('reconnecting')
          scheduleReconnect()
        } else stop('closed')
        return
    }
  }

  function stop(s: LiveStatus) {
    sub?.close()
    sub = null
    clock.clearTimeout(retryTimer)
    clock.clearTimeout(watchdog)
    clock.clearTimeout(pumpTimer)
    retryTimer = watchdog = pumpTimer = null
    clearGap()
    setStatus(s)
  }

  function receive(e: UpdateEvent) {
    if (e.generation !== generation || e.seq <= seq) return
    if (e.seq > seq + 1) {
      buffer.set(e.seq, e)
      armGap()
      return
    }
    apply(e)
    for (let next = buffer.get(seq + 1); next; next = buffer.get(seq + 1)) {
      buffer.delete(next.seq)
      apply(next)
    }
    for (const k of buffer.keys()) if (k <= seq) buffer.delete(k)
    if (!buffer.size) clearGap()
    pendingChanged()
    schedulePump()
  }

  function apply(e: UpdateEvent) {
    seq = e.seq
    const mine = own.has(e.client)
    if (e.ops) {
      const i = mine
        ? pending.findIndex((b) => b.client === e.client && b.clientSeq === e.clientSeq)
        : -1
      if (i >= 0) {
        confirmed = applyOps(confirmed, e.ops).root
        // Batches are sent and sequenced in order, so this is normally the first one.
        pending.splice(i, 1)
      } else {
        const r = rebase(confirmed, visible, pending, e.ops)
        confirmed = r.confirmed
        visible = r.visible
        pending = r.pending.filter((b) => b.ops.length || b.state !== 'queued')
        addConflicts(r.conflicts)
        if (r.emit.length) o.onRemote(r.emit)
      }
    }
    if (e.text) {
      const ch = channel(e.text.tab)
      let json: RichNode | null
      try {
        json = ch.receive(e.text.steps, mine ? e.text.steps.length : 0, e.seq)
      } catch {
        // These steps do not fit this editor's schema: resynchronize from a full snapshot.
        synced = false
        queueMicrotask(connect)
        return
      }
      if (mine && ch.awaiting <= e.seq) ch.awaiting = 0
      if (json) {
        const op = set(['tabs', e.text.tab, 'doc'], json)
        visible = applyOps(visible, [op]).root
        o.onRemote([op])
      }
    }
  }

  function addConflicts(list: ConflictDraft[]) {
    if (!list.length) return
    for (const c of list) {
      const key = c.path.join('\u0000')
      conflicts = conflicts.filter((x) => x.path.join('\u0000') !== key || x.label !== c.label)
      conflicts.push({ id: 'c' + ++conflictId, ...c })
    }
    notify()
  }

  /** Document JSON for every tab, including text not yet in `visible` (attached editors). */
  function localModel(): NativeFile {
    if (visible.kind !== 'doc') return visible
    const ops = [...channels.values()].flatMap((c) => {
      const doc = c.current()
      return doc && (visible as DocFile).tabs.some((t) => t.id === c.tab)
        ? [set(['tabs', c.tab, 'doc'], doc.toJSON())]
        : []
    })
    return ops.length ? applyOps(visible, ops).root : visible
  }

  const hasLocalWork = () => pendingCount() > 0

  function resetChannels(file: NativeFile) {
    for (const [tab, c] of channels) {
      const doc = file.kind === 'doc' ? file.tabs.find((t) => t.id === tab)?.doc : undefined
      c.reset(doc as RichNode | undefined)
      if (!doc) {
        channels.delete(tab)
        extensions.delete(tab)
      }
    }
  }

  /** New generation (restore): unsent work belongs to the old content. */
  function restart(gen: number, s: number, file: NativeFile) {
    if (hasLocalWork()) o.onRecovery?.(localModel(), 'reset')
    pending = []
    conflicts = []
    buffer.clear()
    generation = gen
    seq = s
    synced = true
    confirmed = visible = file
    resetChannels(file)
    o.onReset(file, s)
    pendingChanged()
  }

  /** The room sent its full state (first sync, or this client was too far behind). */
  function replaceFile(file: NativeFile, s: number, gen: number) {
    const textLocal = [...channels.values()].some((c) => c.pending > 0)
    if (textLocal) o.onRecovery?.(localModel(), 'replaced')
    const before = visible
    const r = replaceConfirmed(confirmed, pending, file)
    generation = gen
    seq = s
    confirmed = file
    visible = r.visible
    pending = r.pending.filter((b) => b.ops.length || b.state !== 'queued')
    addConflicts(r.conflicts)
    resetChannels(visible)
    if (!same(before, visible)) o.onReset(visible, s)
    pendingChanged()
  }

  /* ── Sending ── */
  function schedulePump() {
    if (pumpQueued) return
    pumpQueued = true
    queueMicrotask(() => {
      pumpQueued = false
      pump()
    })
  }

  function retryLater() {
    if (pumpTimer !== null) return
    const delay = Math.min(backoff.max, backoff.base * 2 ** Math.min(attempt, 6)) * (0.5 + random() / 2)
    attempt++
    pumpTimer = clock.setTimeout(() => {
      pumpTimer = null
      pump()
    }, delay)
  }

  function pump() {
    if (inflight || closed || status !== 'live' || !edit || pumpTimer !== null) return
    while (pending.length && !pending[0].ops.length && pending[0].state === 'queued') pending.shift()
    const b = pending.find((x) => x.state === 'queued')
    if (b) {
      if (b.wait !== undefined && b.wait > seq) return
      if (!b.ops.length) {
        pending.splice(pending.indexOf(b), 1)
        return pump()
      }
      return sendBatch(b)
    }
    for (const ch of channels.values()) {
      if (ch.awaiting > seq) continue
      const steps = ch.sendable()
      if (steps) return sendText(ch, steps)
    }
  }

  function sendBatch(b: Batch) {
    if (b.clientSeq === undefined) {
      b.client = o.client
      b.clientSeq = nextClientSeq++
    }
    b.state = 'inflight'
    inflight = true
    const gen = generation
    transport
      .update(o.item, {
        generation,
        client: b.client!,
        clientSeq: b.clientSeq,
        writer,
        ops: b.ops,
      })
      .then(
        (ack) => onBatchAck(b, ack, gen),
        () => {
          inflight = false
          if (b.state === 'inflight') b.state = 'queued'
          if (!transport.online()) setStatus('offline')
          retryLater()
        },
      )
  }

  function onBatchAck(b: Batch, ack: Ack, gen: number) {
    inflight = false
    if (closed) return
    if (!pending.includes(b) || gen !== generation) return schedulePump()
    attempt = 0
    if (ack.ok) {
      b.state = 'acked'
      if (ack.event) receive(ack.event)
      else if (ack.seq > seq) armGap()
      return schedulePump()
    }
    b.state = 'queued'
    switch (ack.code) {
      case 'generation':
        synced = true
        return connect()
      case 'sequence':
        nextClientSeq = Math.max(nextClientSeq, ack.next ?? nextClientSeq)
        b.clientSeq = undefined
        return schedulePump()
      case 'conflict':
        b.retries = (b.retries ?? 0) + 1
        if (b.retries <= 3 && ack.seq !== undefined && ack.seq > seq) {
          b.wait = ack.seq
          return schedulePump()
        }
        return reject(b, ack.message)
      case 'forbidden':
        edit = false
        o.onAccess?.(false)
        return notify()
      case 'writer_outdated':
        return stop('denied')
      case 'invalid':
      case 'protected':
      case 'too_large':
      case 'stale':
        return reject(b, ack.message)
      default:
        return retryLater()
    }
  }

  /** Drop a batch the server refused and restore the visible model without it. */
  function reject(b: Batch, message: string) {
    const rest = pending.filter((x) => x !== b)
    const undo = undoAll(pending)
    let current = confirmed
    const rebuilt = rest.map((x) => {
      const r = applyOps(current, x.ops)
      current = r.root
      const skipped = new Set(r.skipped.map((s) => s.op))
      return { ...x, ops: x.ops.filter((op) => !skipped.has(op)), inverse: r.inverse }
    })
    // Keep identity for batches already sent (their acknowledgements refer to them).
    pending = rest.map((x, i) => Object.assign(x, rebuilt[i]))
    visible = current
    o.onRemote([...undo, ...pending.flatMap((x) => x.ops)])
    addConflicts([
      {
        path: [],
        mine: b.ops,
        theirs: undefined,
        label: 'Change not saved: ' + message,
        resolve: { mine: [], theirs: [] },
      },
    ])
    pendingChanged()
    schedulePump()
  }

  function sendText(ch: TextChannel, steps: Step[]) {
    const clientSeq = nextClientSeq++
    inflight = true
    const gen = generation,
      version = seq
    transport
      .update(o.item, {
        generation,
        client: o.client,
        clientSeq,
        writer,
        text: { tab: ch.tab, version, steps: steps.map((s) => s.toJSON()) },
      })
      .then(
        (ack) => {
          inflight = false
          if (closed || gen !== generation) return schedulePump()
          attempt = 0
          if (ack.ok) {
            ch.awaiting = ack.seq
            if (ack.event) receive(ack.event)
            return schedulePump()
          }
          switch (ack.code) {
            case 'stale':
              // Another person's text came first: wait for it, rebase, send again.
              // ack.seq is the text update that came first; resend as soon as it has been applied.
              ch.awaiting = ack.seq ?? seq + 1
              return schedulePump()
            case 'generation':
              return connect()
            case 'sequence':
              nextClientSeq = Math.max(nextClientSeq, ack.next ?? nextClientSeq)
              return schedulePump()
            case 'forbidden':
              edit = false
              o.onAccess?.(false)
              return notify()
            case 'writer_outdated':
              return stop('denied')
            case 'invalid':
            case 'too_large':
            case 'protected':
            case 'conflict': {
              // Text the room cannot accept: return this tab to the shared text.
              const snap = ch.snapshot()
              const local = localModel()
              o.onRecovery?.(local, 'replaced')
              if (snap) {
                ch.reset(snap.base)
                const op = set(['tabs', ch.tab, 'doc'], snap.base)
                visible = applyOps(visible, [op]).root
                if (!ch.attached) o.onRemote([op])
              }
              addConflicts([
                {
                  path: ['tabs', ch.tab, 'doc'],
                  mine: undefined,
                  theirs: undefined,
                  label: 'Text not saved: ' + ack.message,
                  resolve: { mine: [], theirs: [] },
                },
              ])
              return pendingChanged()
            }
            default:
              return retryLater()
          }
        },
        () => {
          inflight = false
          if (!transport.online()) setStatus('offline')
          retryLater()
        },
      )
  }

  /* ── Public API ── */
  function send(ops: Op[]) {
    if (closed) return
    // Docs text travels as steps; whole-document replacement would discard concurrent typing.
    const list = o.kind === 'doc' ? ops.filter((op) => !(op.p[0] === 'tabs' && op.p[2] === 'doc')) : ops
    if (!list.length) return
    const r = applyOps(visible, list)
    const skipped = new Set(r.skipped.map((s) => s.op))
    const applied = list.filter((op) => !skipped.has(op))
    if (!applied.length) return
    visible = r.root
    const last = pending[pending.length - 1]
    if (
      last &&
      last.state === 'queued' &&
      last.clientSeq === undefined &&
      last.ops.length + applied.length <= MAX_BATCH
    ) {
      last.ops = [...last.ops, ...applied]
      last.inverse = [...r.inverse, ...last.inverse]
    } else pending.push({ ops: applied, inverse: r.inverse, state: 'queued' })
    pendingChanged()
    schedulePump()
  }

  function resolveConflict(id: string, choice: 'mine' | 'theirs') {
    const c = conflicts.find((x) => x.id === id)
    if (!c) return
    conflicts = conflicts.filter((x) => x !== c)
    const ops = c.resolve[choice]
    if (ops.length) {
      const before = visible
      send(ops)
      if (visible !== before) o.onRemote(ops)
    }
    notify()
  }

  function flush() {
    if (status === 'offline' || status === 'denied' || status === 'closed')
      return Promise.reject(
        new LiveError(
          status === 'offline'
            ? 'Offline: changes are stored on this device'
            : 'Live editing unavailable',
          status,
        ),
      )
    if (pendingCount() === 0) return Promise.resolve(seq)
    schedulePump()
    return new Promise<number>((resolve, reject) => waiters.push({ resolve, reject }))
  }

  function pendingState(): PendingState {
    return {
      client: o.client,
      generation,
      seq,
      nextClientSeq,
      batches: pending
        .filter((b) => b.ops.length)
        .map(({ ops, inverse, client, clientSeq }) => ({ ops, inverse, client, clientSeq })),
      text: [...channels.values()].flatMap((c) => {
        const s = c.snapshot()
        return s ? [s] : []
      }),
    }
  }

  function close() {
    if (closed) return
    stop('closed')
    closed = true
    unwatch()
    awareness.dispose()
    for (const w of waiters.splice(0)) w.reject(new LiveError('Live session closed', 'closed'))
  }

  connect()
  return {
    send,
    flush,
    close,
    session,
    pendingState,
    reconnect: () => {
      attempt = 0
      if (status !== 'denied' && status !== 'closed') connect()
    },
  }
}
