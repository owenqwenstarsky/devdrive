// In-memory live rooms: one per live file, holding the generation, durable and staged sequence,
// materialized model, a bounded tail of recent updates, subscribers and presence.
//
// An update is validated against the model it produces (operations must apply without skips, the
// result must pass the native schema and size limits, protected sheet ranges must be untouched),
// staged with the next sequence, and acknowledged only after the persistence layer has stored it.
// Staged updates are written in batches; if a write fails, every staged update is rejected and the
// room returns to its durable state so clients retry. Costs are bounded by subscriber, tail and
// idle limits.
import type { Schema } from '@tiptap/pm/model'
import { inspect, measure } from '../../../packages/editors/src/model/validate'
import { richTextIssues } from '../../../packages/editors/src/model/richtext'
import { protectedViolations } from '../../../packages/editors/src/sheets/protection'
import type { EditorKind } from '../../../packages/editors/src/model/flags'
import type { NativeFile, SheetFile } from '../../../packages/editors/src/model/v2'
import type { Peer } from '../../../packages/editors/src/session/types'
import {
  applyPayload,
  materialize,
  roomState,
  same,
  type RoomState,
} from '../../../packages/editors/src/collab/rebase'
import type {
  Ack,
  RoomEvent,
  RoomSink,
  UpdateEvent,
  UpdatePayload,
  UpdateRequest,
} from '../../../packages/editors/src/collab/transport'
import {
  RoomMoved,
  type Access,
  type Persistence,
  type RoomRecord,
  type StoredUpdate,
} from './persistence'

export type Limits = {
  /** Subscribers per room. */
  subscribers: number
  /** Rooms kept in memory. */
  rooms: number
  /** Recent durable updates kept in memory for catch-up. */
  tail: number
  /** Updates replayed from storage for one reconnect before sending a full snapshot instead. */
  replay: number
  /** Evict rooms without subscribers after this long (ms). */
  idle: number
  /** Compact into a snapshot every N durable updates. */
  compactEvery: number
  /** Minimum interval between presence broadcasts per client (ms). */
  presence: number
  /** Operations per update. */
  ops: number
  /** Steps per text update. */
  steps: number
}

export const defaultLimits: Limits = {
  subscribers: 50,
  rooms: 500,
  tail: 1000,
  replay: 20_000,
  idle: 5 * 60_000,
  compactEvery: 500,
  presence: 50,
  ops: 10_000,
  steps: 2_000,
}

export type Subscriber = { user: string; client: string; sink: RoomSink; edit: boolean; handle: string }

type Staged = { event: UpdateEvent; state: RoomState; done: (ack: Ack) => void; ack: Promise<Ack> }

export type RoomContext = {
  persistence: Persistence
  schema: () => Schema
  limits: Limits
  now: () => number
  colorFor: (user: string) => string
  /** Called when a write found the room moved underneath it (restore): reload from storage. */
  moved: (item: string) => void
}

const fail = (code: Extract<Ack, { ok: false }>['code'], message: string, extra: object = {}): Ack => ({
  ok: false,
  code,
  message,
  ...extra,
})

const payloadOf = (u: { ops?: unknown; text?: unknown }): UpdatePayload =>
  (u.ops !== undefined ? { ops: u.ops } : { text: u.text }) as UpdatePayload

export class Room {
  readonly item: string
  readonly kind: EditorKind
  readonly owner: string
  readonly generation: number
  readonly base: number
  checkpoint: number
  snapshotSeq: number
  /** Last durable sequence and the state at it. */
  durable: { seq: number; state: RoomState }
  /** Last staged sequence and the state at it (≥ durable). */
  staged: { seq: number; state: RoomState }
  tail: UpdateEvent[] = []
  subscribers = new Set<Subscriber>()
  presence = new Map<string, Peer & { at: number }>()
  lastActive: number
  private queue: Staged[] = []
  private writing: Promise<void> | null = null
  private lock: Promise<unknown> = Promise.resolve()
  /** Per user+client: last staged and last durable client sequence, recent events by client sequence. */
  private clients = new Map<
    string,
    { last: number; durable: number; recent: Map<number, UpdateEvent> }
  >()
  private presenceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  closed = false

  constructor(
    record: RoomRecord,
    state: RoomState,
    updates: StoredUpdate[],
    private readonly ctx: RoomContext,
  ) {
    this.item = record.item
    this.kind = record.kind
    this.owner = record.owner
    this.generation = record.generation
    this.base = record.base
    this.checkpoint = record.checkpoint
    this.snapshotSeq = record.snapshotSeq
    this.durable = this.staged = { seq: record.seq, state }
    this.lastActive = ctx.now()
    for (const u of updates) {
      const e = this.eventOf(u)
      this.remember(e)
      this.tail.push(e)
    }
    this.trimTail()
  }

  /** Build a room from storage: snapshot plus the update tail, replayed and checked. */
  static async load(record: RoomRecord, ctx: RoomContext): Promise<Room> {
    const parsed = inspect(record.snapshot, record.kind)
    if (parsed.status !== 'ok' || parsed.version !== 2) throw new Error('Room snapshot cannot be read')
    let state = roomState(parsed.file, record.snapshotSeq)
    const updates = await ctx.persistence.updates(record.item, record.generation, record.snapshotSeq)
    let seq = record.snapshotSeq
    for (const u of updates) {
      if (u.seq !== seq + 1) throw new Error('Room update tail has a gap at ' + (seq + 1))
      const r = applyPayload(state, u.payload, u.seq, ctx.schema(), false)
      if (!r.ok) throw new Error('Room update ' + u.seq + ' cannot be replayed: ' + r.message)
      state = r.state
      seq = u.seq
    }
    return new Room({ ...record, seq }, materialize(state), updates, ctx)
  }

  private eventOf(u: StoredUpdate): UpdateEvent {
    return {
      type: 'update',
      generation: u.generation,
      seq: u.seq,
      user: u.user,
      client: u.client,
      clientSeq: u.clientSeq,
      ...u.payload,
    }
  }

  private key = (user: string, client: string) => user + '\u0000' + client

  private remember(e: UpdateEvent) {
    const k = this.key(e.user, e.client)
    let c = this.clients.get(k)
    if (!c) this.clients.set(k, (c = { last: 0, durable: 0, recent: new Map() }))
    c.last = Math.max(c.last, e.clientSeq)
    c.durable = Math.max(c.durable, e.clientSeq)
    c.recent.set(e.clientSeq, e)
    if (c.recent.size > 256) c.recent.delete(c.recent.keys().next().value!)
  }

  private trimTail() {
    if (this.tail.length > this.ctx.limits.tail)
      this.tail.splice(0, this.tail.length - this.ctx.limits.tail)
  }

  /** Materialized model at the durable sequence. */
  file(): NativeFile {
    const s = materialize(this.durable.state)
    this.durable = { ...this.durable, state: s }
    if (this.staged.seq === this.durable.seq) this.staged = this.durable
    return s.model
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn)
    this.lock = run.catch(() => {})
    return run
  }

  /* ── Updates ── */

  update(user: string, access: Access, req: UpdateRequest): Promise<Ack> {
    this.lastActive = this.ctx.now()
    return this.serial(async () => {
      if (this.closed || req.generation !== this.generation)
        return fail('generation', 'This file was restored to another version', {
          generation: this.generation,
        })
      const k = this.key(user, req.client)
      const payload = payloadOf(req)
      // Idempotency: a retry returns the original acknowledgement.
      const queued = this.queue.find(
        (s) =>
          s.event.client === req.client && s.event.user === user && s.event.clientSeq === req.clientSeq,
      )
      if (queued) {
        if (!same(payloadOf(queued.event), payload))
          return fail('sequence', 'Client sequence already used', { next: this.lastFor(k) + 1 })
        const ack = await queued.ack
        return ack.ok ? { ...ack, duplicate: true } : ack
      }
      let client = this.clients.get(k)
      if (!client) {
        const last = await this.ctx.persistence.lastClientSeq(this.item, this.generation, req.client)
        if (this.closed) return fail('generation', 'This file was restored to another version')
        client = this.clients.get(k) ?? { last, durable: last, recent: new Map() }
        this.clients.set(k, client)
      }
      if (req.clientSeq <= client.last) {
        const original =
          client.recent.get(req.clientSeq) ??
          (await this.ctx.persistence
            .find(this.item, this.generation, req.client, req.clientSeq)
            .then((u) => (u ? this.eventOf(u) : undefined)))
        if (original && original.user === user && same(payloadOf(original), payload))
          return {
            ok: true,
            generation: this.generation,
            seq: original.seq,
            duplicate: true,
            event: this.tail.some((e) => e.seq === original.seq) ? original : undefined,
          }
        return fail('sequence', 'Client sequence already used', {
          next: client.last + 1,
          seq: original?.seq,
        })
      }

      const before = this.staged.state
      const seq = this.staged.seq + 1
      const r = applyPayload(before, payload, seq, this.ctx.schema())
      if (!r.ok)
        return fail(r.code, r.message, {
          seq:
            r.code === 'stale'
              ? (before.lastText.get(req.text!.tab) ?? this.staged.seq)
              : this.staged.seq,
        })
      const after = materialize(r.state)
      const problem = this.validate(before, after, payload, user, access)
      if (problem) return problem

      const event: UpdateEvent = {
        type: 'update',
        generation: this.generation,
        seq,
        user,
        client: req.client,
        clientSeq: req.clientSeq,
        ...payload,
      }
      let done!: (ack: Ack) => void
      const ack = new Promise<Ack>((resolve) => (done = resolve))
      this.queue.push({ event, state: after, done, ack })
      this.staged = { seq, state: after }
      client.last = req.clientSeq
      queueMicrotask(() => this.flush())
      return ack
    })
  }

  private lastFor(k: string) {
    return Math.max(
      this.clients.get(k)?.last ?? 0,
      ...this.queue
        .filter((s) => this.key(s.event.user, s.event.client) === k)
        .map((s) => s.event.clientSeq),
    )
  }

  private validate(
    before: RoomState,
    after: RoomState,
    payload: UpdatePayload,
    user: string,
    access: Access,
  ) {
    const model = after.model
    if (payload.text) {
      const tab = model.kind === 'doc' ? model.tabs.find((t) => t.id === payload.text!.tab) : undefined
      const issues = tab ? richTextIssues(tab.doc) : ['Missing tab']
      if (issues.length) return fail('invalid', issues[0])
    } else {
      const r = inspect(model, this.kind)
      if (r.status !== 'ok' || r.version !== 2)
        return fail('invalid', r.status === 'invalid' ? r.issues[0] : 'Unsupported format')
      if (this.kind === 'sheet' && !access.owner) {
        const violations = protectedViolations(
          before.model as SheetFile,
          model as SheetFile,
          user,
          false,
        )
        if (violations.length) return fail('protected', violations[0])
      }
    }
    if (!measure(JSON.stringify(model)).ok) return fail('too_large', 'This file would be too large')
    return null
  }

  /** Write staged updates, then acknowledge and broadcast them. */
  private flush() {
    if (this.writing || !this.queue.length) return
    const batch = this.queue.slice()
    const stored: StoredUpdate[] = batch.map(({ event }) => ({
      generation: event.generation,
      seq: event.seq,
      user: event.user,
      client: event.client,
      clientSeq: event.clientSeq,
      payload: payloadOf(event),
    }))
    this.writing = this.ctx.persistence
      .append(this.item, this.generation, stored)
      .then(
        () => {
          this.queue.splice(0, batch.length)
          const last = batch[batch.length - 1]
          this.durable = { seq: last.event.seq, state: last.state }
          for (const s of batch) {
            this.remember(s.event)
            this.tail.push(s.event)
          }
          this.trimTail()
          for (const s of batch) {
            this.broadcast(s.event)
            s.done({ ok: true, generation: this.generation, seq: s.event.seq, event: s.event })
          }
          return this.maybeCompact()
        },
        (e) => {
          // Nothing staged is durable: reject it all and return to the durable state.
          const rejected = this.queue.splice(0)
          this.staged = this.durable
          for (const c of this.clients.values()) c.last = c.durable
          const moved = e instanceof RoomMoved
          for (const s of rejected)
            s.done(
              moved
                ? fail('generation', 'This file was restored to another version')
                : fail('unavailable', 'Changes could not be saved. Retrying.'),
            )
          if (moved) this.ctx.moved(this.item)
        },
      )
      .finally(() => {
        this.writing = null
        if (this.queue.length) this.flush()
      })
  }

  private async maybeCompact() {
    if (this.durable.seq - this.snapshotSeq < this.ctx.limits.compactEvery) return
    const seq = this.durable.seq
    const body = JSON.stringify(this.file())
    // Only a snapshot that reads back as a valid file replaces the previous one.
    const check = inspect(body, this.kind)
    if (check.status !== 'ok' || !measure(body).ok) return
    const prune = this.snapshotSeq
    try {
      await this.ctx.persistence.compact(this.item, this.generation, body, seq, prune)
      this.snapshotSeq = seq
    } catch {
      // Compaction is an optimization; the tail stays complete when it fails.
    }
  }

  /** Resolves when every staged update has been written (or rejected). */
  async settled() {
    while (this.writing || this.queue.length) {
      this.flush()
      await this.writing
    }
  }

  /* ── Subscribers and presence ── */

  broadcast(e: RoomEvent, except?: Subscriber) {
    for (const s of this.subscribers) if (s !== except) s.sink.send(e)
  }

  peers(): Peer[] {
    return [...this.presence.values()].map(({ at: _at, ...p }) => p)
  }

  join(sub: Subscriber) {
    this.subscribers.add(sub)
    this.lastActive = this.ctx.now()
    const existing = this.presence.get(sub.client)
    const peer: Peer & { at: number } = existing ?? {
      client: sub.client,
      user: sub.user,
      name: sub.handle,
      color: this.ctx.colorFor(sub.user),
      at: this.ctx.now(),
    }
    this.presence.set(sub.client, peer)
    if (!existing) this.broadcast({ type: 'presence', peer: this.peerOf(peer) }, sub)
  }

  leave(sub: Subscriber) {
    if (!this.subscribers.delete(sub)) return
    this.lastActive = this.ctx.now()
    if (![...this.subscribers].some((s) => s.client === sub.client)) {
      this.presence.delete(sub.client)
      clearTimeout(this.presenceTimers.get(sub.client))
      this.presenceTimers.delete(sub.client)
      this.broadcast({ type: 'leave', client: sub.client })
    }
  }

  private peerOf({ at: _at, ...p }: Peer & { at: number }): Peer {
    return p
  }

  /** Update presence; broadcasts are rate limited per client (the latest state always goes out). */
  setPresence(
    user: string,
    handle: string,
    p: Partial<Pick<Peer, 'location' | 'selection' | 'following'>> & { client: string },
  ) {
    if (![...this.subscribers].some((s) => s.client === p.client && s.user === user)) return
    const prev = this.presence.get(p.client)
    const peer: Peer & { at: number } = {
      client: p.client,
      user,
      name: handle,
      color: this.ctx.colorFor(user),
      location: p.location,
      selection: p.selection,
      following: p.following,
      at: prev?.at ?? 0,
    }
    this.presence.set(p.client, peer)
    if (this.presenceTimers.has(p.client)) return
    const wait = this.ctx.limits.presence - (this.ctx.now() - peer.at)
    const send = () => {
      this.presenceTimers.delete(p.client)
      const current = this.presence.get(p.client)
      if (!current) return
      current.at = this.ctx.now()
      const from = [...this.subscribers].find((s) => s.client === p.client)
      this.broadcast({ type: 'presence', peer: this.peerOf(current) }, from)
    }
    if (wait <= 0) send()
    else this.presenceTimers.set(p.client, setTimeout(send, wait))
  }

  /** Stop the room: reject staged updates and forget timers. Subscribers are handled by the caller. */
  close() {
    this.closed = true
    for (const t of this.presenceTimers.values()) clearTimeout(t)
    this.presenceTimers.clear()
  }
}

/** Registry of loaded rooms with single-flight loading and idle eviction. */
export class Rooms {
  private rooms = new Map<string, Room>()
  private loading = new Map<string, Promise<Room | null>>()

  constructor(private readonly ctx: RoomContext) {}

  peek(item: string) {
    return this.rooms.get(item)
  }

  all() {
    return [...this.rooms.values()]
  }

  /** Loaded room for a live file, or null when live editing is off. Throws 'busy' when full. */
  get(item: string): Promise<Room | null> {
    const room = this.rooms.get(item)
    if (room) return Promise.resolve(room)
    let p = this.loading.get(item)
    if (!p) {
      p = (async () => {
        try {
          const record = await this.ctx.persistence.load(item)
          if (!record || !record.live) return null
          if (this.rooms.size >= this.ctx.limits.rooms) this.sweep(true)
          if (this.rooms.size >= this.ctx.limits.rooms) throw new Error('busy')
          const loaded = await Room.load(record, this.ctx)
          this.rooms.set(item, loaded)
          return loaded
        } finally {
          this.loading.delete(item)
        }
      })()
      this.loading.set(item, p)
    }
    return p
  }

  /** Replace a room (after a restore) or drop it. */
  set(item: string, room: Room | null) {
    const old = this.rooms.get(item)
    if (old && old !== room) old.close()
    if (room) this.rooms.set(item, room)
    else this.rooms.delete(item)
  }

  /** Evict idle rooms (no subscribers, nothing staged). `pressure` evicts the oldest idle room first. */
  sweep(pressure = false) {
    const now = this.ctx.now()
    const idle = [...this.rooms.values()]
      .filter((r) => !r.subscribers.size && r.durable.seq === r.staged.seq)
      .sort((a, b) => a.lastActive - b.lastActive)
    for (const r of idle) {
      if (
        now - r.lastActive >= this.ctx.limits.idle ||
        (pressure && this.rooms.size >= this.ctx.limits.rooms)
      ) {
        r.close()
        this.rooms.delete(r.item)
      }
    }
  }
}
