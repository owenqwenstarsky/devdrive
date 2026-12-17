// Live editing server: authenticated room routing on top of rooms.ts. Implements the RoomEndpoint the
// HTTP route (apps/web/app/api/collab/[...path]/route.ts) and the in-memory test transport call.
//
// Every subscription and update rechecks access (cached briefly, invalidated by permission-change
// signals from the domain). Viewers may subscribe read-only; only editors may send updates. People who
// lose access receive a 'denied' event and their stream closes.
import type { Schema } from '@tiptap/pm/model'
import { z } from 'zod'
import type { EditorFlags } from '../../../packages/editors/src/model/flags'
import { defaultFlags } from '../../../packages/editors/src/model/flags'
import { ID_PATTERN } from '../../../packages/editors/src/model/ids'
import { colorFor } from '../../../packages/editors/src/collab/awareness'
import { docSchema } from '../../../packages/editors/src/collab/text'
import type {
  Ack,
  PresenceRequest,
  RoomEndpoint,
  RoomEvent,
  RoomSink,
  SubscribeParams,
  UpdateEvent,
  UpdateRequest,
} from '../../../packages/editors/src/collab/transport'
import { registerRoomSignals, type RoomSignals } from '../../../packages/domain/src/live'
import type { Access, Persistence } from './persistence'
import { defaultLimits, Room, Rooms, type Limits, type RoomContext, type Subscriber } from './rooms'

const clientId = z.string().regex(ID_PATTERN)
const opSchema = z.union([
  z.object({
    t: z.literal('set'),
    p: z.array(z.string().max(200)).min(1).max(32),
    v: z.unknown().optional(),
  }),
  z.object({
    t: z.literal('ins'),
    p: z.array(z.string().max(200)).max(32),
    v: z.unknown(),
    after: z.string().max(200).nullable(),
    before: z.string().max(200).nullable().optional(),
  }),
  z.object({ t: z.literal('del'), p: z.array(z.string().max(200)).max(32), id: z.string().max(200) }),
  z.object({
    t: z.literal('mov'),
    p: z.array(z.string().max(200)).max(32),
    id: z.string().max(200),
    after: z.string().max(200).nullable(),
    before: z.string().max(200).nullable().optional(),
  }),
])
const updateSchema = (limits: Limits) =>
  z
    .object({
      generation: z.int().min(0),
      client: clientId,
      clientSeq: z.int().min(1).max(2_147_483_647),
      writer: z.int().min(0).max(1000),
      ops: z.array(opSchema).min(1).max(limits.ops).optional(),
      text: z
        .object({
          tab: z.string().regex(ID_PATTERN),
          version: z.int().min(0),
          steps: z.array(z.unknown()).min(1).max(limits.steps),
        })
        .optional(),
    })
    .refine((u) => !!u.ops !== !!u.text, { message: 'Send operations or text steps' })
const presenceSchema = z.object({
  client: clientId,
  location: z
    .object({
      tab: z.string().max(100).optional(),
      slide: z.string().max(100).optional(),
      selection: z.unknown().optional(),
      scroll: z.object({ x: z.number(), y: z.number() }).optional(),
    })
    .optional(),
  selection: z.unknown().optional(),
  following: clientId.optional(),
})
const PRESENCE_BYTES = 4096

export type ServerOptions = {
  persistence: Persistence
  schema?: () => Schema
  limits?: Partial<Limits>
  now?: () => number
  flags?: () => EditorFlags
  /** How long an access check is reused (ms). Permission signals invalidate it immediately. */
  accessTtl?: number
}

export class CollabServer implements RoomEndpoint<string> {
  readonly rooms: Rooms
  readonly limits: Limits
  private cache = new Map<string, { access: Access | null; at: number }>()
  private ticks = 0

  private readonly ctx: RoomContext

  constructor(private readonly o: ServerOptions) {
    this.limits = { ...defaultLimits, ...o.limits }
    this.ctx = {
      persistence: o.persistence,
      schema: o.schema ?? (() => docSchema()),
      limits: this.limits,
      now: () => this.now(),
      colorFor: (user) => colorFor(user).value,
      moved: (item) => void this.reload(item).catch(() => {}),
    }
    this.rooms = new Rooms(this.ctx)
  }

  private now() {
    return (this.o.now ?? Date.now)()
  }
  private flags = () => (this.o.flags ?? defaultFlags)()

  /** Access for a person, cached for accessTtl unless `fresh`. */
  async access(user: string, item: string, fresh = false): Promise<Access | null> {
    const k = user + '\u0000' + item
    const hit = this.cache.get(k)
    if (!fresh && hit && this.now() - hit.at < (this.o.accessTtl ?? 5000)) return hit.access
    const access = await this.o.persistence.access(user, item)
    this.cache.set(k, { access, at: this.now() })
    if (this.cache.size > 10_000) this.cache.delete(this.cache.keys().next().value!)
    return access
  }

  private writerFor(room: Room) {
    return Math.max(this.flags()[room.kind].write, 2)
  }

  async subscribe(user: string, params: SubscribeParams, sink: RoomSink): Promise<() => void> {
    const end = (e: RoomEvent) => {
      sink.send(e)
      sink.close()
      return () => {}
    }
    if (!clientId.safeParse(params.client).success)
      return end({ type: 'closed', reason: 'Invalid client' })
    const access = await this.access(user, params.item, true)
    if (!access?.view)
      return end({ type: 'denied', reason: 'You no longer have access to this file', code: 'forbidden' })
    let room: Room | null
    try {
      room = await this.rooms.get(params.item)
    } catch {
      return end({ type: 'closed', reason: 'Live editing is busy. Retrying.', retry: true })
    }
    if (!room) return end({ type: 'closed', reason: 'Live editing is off for this file' })
    if (params.writer < this.writerFor(room))
      return end({
        type: 'denied',
        reason: 'This file needs a newer editor. Reload to keep editing.',
        code: 'writer_outdated',
      })
    if (room.subscribers.size >= this.limits.subscribers)
      return end({ type: 'closed', reason: 'Too many people are connected to this file', retry: true })

    // Catch up from the tail (memory, then storage), or send the whole file.
    let replay: UpdateEvent[] | null = null
    const since = params.since
    if (params.generation === room.generation && since !== undefined && since <= room.durable.seq) {
      const first = room.tail[0]?.seq ?? room.durable.seq + 1
      if (since >= first - 1) replay = room.tail.filter((e) => e.seq > since)
      else if (since >= room.snapshotSeq && room.durable.seq - since <= this.limits.replay) {
        const rows = await this.o.persistence.updates(
          room.item,
          room.generation,
          since,
          this.limits.replay,
        )
        if (this.rooms.peek(params.item) === room && (rows[0]?.seq ?? since + 1) === since + 1) {
          const last = rows.length ? rows[rows.length - 1].seq : since
          replay = [
            ...rows.map((u): UpdateEvent => ({
              type: 'update',
              generation: u.generation,
              seq: u.seq,
              user: u.user,
              client: u.client,
              clientSeq: u.clientSeq,
              ...u.payload,
            })),
            ...room.tail.filter((e) => e.seq > last),
          ]
          // A gap means storage and memory disagree; fall back to the whole file.
          if (replay.some((e, i) => e.seq !== since + 1 + i)) replay = null
        }
      }
    }
    if (this.rooms.peek(params.item) !== room)
      return end({ type: 'closed', reason: 'Reconnecting', retry: true })
    const edit = access.edit && this.flags()[room.kind].collab
    const sub: Subscriber = { user, client: params.client, sink, edit, handle: access.handle }
    sink.send({
      type: 'hello',
      generation: room.generation,
      seq: room.durable.seq,
      file: replay ? undefined : room.file(),
      peers: room.peers(),
      edit,
      checkpoint: room.checkpoint,
    })
    for (const e of replay ?? []) sink.send(e)
    room.join(sub)
    const joined = room
    return () => {
      const current = this.rooms.peek(params.item) ?? joined
      current.leave(sub)
      if (current !== joined) joined.leave(sub)
    }
  }

  async update(user: string, item: string, req: UpdateRequest): Promise<Ack> {
    const parsed = updateSchema(this.limits).safeParse(req)
    if (!parsed.success) return { ok: false, code: 'invalid', message: 'Check the supplied fields' }
    const access = await this.access(user, item)
    if (!access?.view || !access.edit)
      return { ok: false, code: 'forbidden', message: 'You can view this file but not edit it' }
    let room: Room | null
    try {
      room = await this.rooms.get(item)
    } catch {
      return { ok: false, code: 'busy', message: 'Live editing is busy. Retrying.' }
    }
    if (!room) return { ok: false, code: 'unavailable', message: 'Live editing is off for this file' }
    if (!this.flags()[room.kind].collab)
      return { ok: false, code: 'unavailable', message: 'Live editing is paused for this kind of file' }
    if (req.writer < this.writerFor(room))
      return { ok: false, code: 'writer_outdated', message: 'This file needs a newer editor' }
    return room.update(user, access, parsed.data as UpdateRequest)
  }

  async presence(user: string, item: string, req: PresenceRequest): Promise<void> {
    const parsed = presenceSchema.safeParse(req)
    if (!parsed.success || JSON.stringify(req).length > PRESENCE_BYTES) return
    const access = await this.access(user, item)
    if (!access?.view) return
    const room = this.rooms.peek(item)
    room?.setPresence(user, access.handle, parsed.data as PresenceRequest)
  }

  /** Reload a room after the domain changed it (live toggled, restore, checkpoint). */
  async reload(item: string) {
    await this.o.persistence.barrier()
    const room = this.rooms.peek(item)
    if (!room) return
    const record = await this.o.persistence.load(item)
    if (!record || !record.live) return this.shut(item, 'Live editing was turned off for this file')
    if (record.generation === room.generation) {
      room.checkpoint = Math.max(room.checkpoint, record.checkpoint)
      return
    }
    await room.settled()
    let next: Room
    try {
      next = await Room.load(record, this.ctx)
    } catch {
      return this.shut(item, 'This file could not be reopened for live editing')
    }
    if (this.rooms.peek(item) !== room) return
    const file = next.file()
    for (const sub of room.subscribers) {
      next.join(sub)
      sub.sink.send({ type: 'reset', generation: next.generation, seq: next.durable.seq, file })
    }
    room.subscribers.clear()
    this.rooms.set(item, next)
  }

  /** End every subscription to a room. */
  shut(item: string, reason: string) {
    const room = this.rooms.peek(item)
    if (!room) return
    for (const s of room.subscribers) {
      s.sink.send({ type: 'closed', reason })
      s.sink.close()
    }
    room.subscribers.clear()
    this.rooms.set(item, null)
  }

  /** Recheck access for subscribers (one room or all) after permissions changed. */
  async recheck(item?: string) {
    for (const k of [...this.cache.keys()])
      if (!item || k.endsWith('\u0000' + item)) this.cache.delete(k)
    const rooms = item ? [this.rooms.peek(item)].filter((r): r is Room => !!r) : this.rooms.all()
    for (const room of rooms)
      for (const sub of [...room.subscribers]) {
        let access: Access | null
        try {
          access = await this.access(sub.user, room.item, true)
        } catch {
          continue
        }
        if (!access?.view) {
          room.leave(sub)
          sub.sink.send({
            type: 'denied',
            reason: 'You no longer have access to this file',
            code: 'forbidden',
          })
          sub.sink.close()
          continue
        }
        const edit = access.edit && this.flags()[room.kind].collab
        if (edit !== sub.edit) {
          sub.edit = edit
          sub.sink.send({ type: 'access', edit })
        }
      }
  }

  /** Send an event to everyone in a room once pending metadata transactions have committed. */
  async announce(item: string, e: RoomEvent) {
    await this.o.persistence.barrier()
    const room = this.rooms.peek(item)
    if (!room) return
    if (e.type === 'checkpoint') room.checkpoint = Math.max(room.checkpoint, e.seq)
    room.broadcast(e)
  }

  /** Periodic work: keep streams alive, evict idle rooms, recheck access now and then. */
  tick() {
    this.ticks++
    for (const room of this.rooms.all()) room.broadcast({ type: 'ping' })
    this.rooms.sweep()
    if (this.ticks % 4 === 0) void this.recheck().catch(() => {})
  }

  /** Signals for the domain (permission changes, restores, checkpoints, review activity). */
  signals(): RoomSignals {
    const quiet = (p: Promise<unknown>) => void p.catch(() => {})
    return {
      reload: (item) => quiet(this.reload(item)),
      revoke: (item) => quiet(this.recheck(item)),
      review: (item) => quiet(this.announce(item, { type: 'review' })),
      checkpoint: (item, head, seq) => quiet(this.announce(item, { type: 'checkpoint', head, seq })),
    }
  }
}

/**
 * Process-wide server used by the HTTP route. Rooms live in this process: run one web instance per
 * DevDrive host (the same single-host model as the metadata transaction lock).
 */
export function collab(): Promise<CollabServer> {
  // Kept on globalThis (not module scope) so every route bundle shares one server and room registry.
  const g = globalThis as typeof globalThis & { devdriveCollab?: Promise<CollabServer> }
  const pending = (g.devdriveCollab ??= (async () => {
    const { prismaPersistence } = await import('./persistence')
    const { editorFlags } = await import('../../../packages/domain/src/formats')
    const persistence = await prismaPersistence()
    const schema = docSchema()
    const server = new CollabServer({ persistence, schema: () => schema, flags: () => editorFlags() })
    registerRoomSignals(server.signals())
    const timer = setInterval(() => server.tick(), 25_000)
    ;(timer as { unref?: () => void }).unref?.()
    return server
  })())
  // A failed start (for example a transient error loading persistence) must not be cached for the
  // life of the process: forget it so the next request tries again.
  pending.catch(() => {
    if (g.devdriveCollab === pending) g.devdriveCollab = undefined
  })
  return pending
}
