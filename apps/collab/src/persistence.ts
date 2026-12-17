// Durable storage for live rooms. Updates are written with their sequence before they are
// acknowledged; snapshots compact the tail. The Prisma implementation shares the metadata transaction
// lock (write()) so a batch of updates is one short transaction, and room changes made by the domain
// (turning live editing on or off, checkpoints, restores) are serialized with it.
import type { EditorKind } from '../../../packages/editors/src/model/flags'
import type { UpdatePayload } from '../../../packages/editors/src/collab/transport'

export type Access = { view: boolean; edit: boolean; owner: boolean; handle: string }

export type RoomRecord = {
  item: string
  kind: EditorKind
  owner: string
  live: boolean
  generation: number
  /** Last durable sequence. */
  seq: number
  /** Revision the generation was seeded from. */
  base: number
  /** Checked snapshot body (native JSON) at snapshotSeq. */
  snapshot: string
  snapshotSeq: number
  checkpoint: number
}

export type StoredUpdate = {
  generation: number
  seq: number
  user: string
  client: string
  clientSeq: number
  payload: UpdatePayload
}

/** The room's generation or sequence changed underneath a write (restore, or another writer). */
export class RoomMoved extends Error {
  constructor() {
    super('Room changed')
  }
}

export interface Persistence {
  /** Room state for a live file, or null when live editing is off or the item is gone. */
  load(item: string): Promise<RoomRecord | null>
  /** Updates after `after` in sequence order (at most `limit`). */
  updates(item: string, generation: number, after: number, limit?: number): Promise<StoredUpdate[]>
  /** The update a client sent with this client sequence, if any. */
  find(item: string, generation: number, client: string, clientSeq: number): Promise<StoredUpdate | null>
  /** Highest client sequence stored for a client in this generation (0 when none). */
  lastClientSeq(item: string, generation: number, client: string): Promise<number>
  /** Append contiguous updates atomically. Throws RoomMoved when the room is not at updates[0].seq - 1. */
  append(item: string, generation: number, updates: StoredUpdate[]): Promise<void>
  /** Store a checked snapshot at `seq` and drop updates at or before `prune` (kept for recovery until then). */
  compact(item: string, generation: number, snapshot: string, seq: number, prune: number): Promise<void>
  /** Current access for a person, or null when they cannot view the item. */
  access(user: string, item: string): Promise<Access | null>
  /** Resolves once metadata transactions that started before the call have finished. */
  barrier(): Promise<void>
}

/* ───────────────────────── In memory (tests) ───────────────────────── */

export class MemoryPersistence implements Persistence {
  rooms = new Map<string, RoomRecord>()
  rows = new Map<string, StoredUpdate[]>()
  /** user → item → access. */
  grants = new Map<string, Map<string, Access>>()
  /** Fail the next N appends (simulates a database outage). */
  failAppends = 0
  appends = 0

  seed(record: Omit<RoomRecord, 'seq' | 'snapshotSeq' | 'checkpoint' | 'live'> & Partial<RoomRecord>) {
    this.rooms.set(record.item, { seq: 0, snapshotSeq: 0, checkpoint: 0, live: true, ...record })
    this.rows.set(record.item, [])
  }
  grant(user: string, item: string, access: Partial<Access> | null) {
    let m = this.grants.get(user)
    if (!m) this.grants.set(user, (m = new Map()))
    if (access === null) m.delete(item)
    else m.set(item, { view: true, edit: false, owner: false, handle: user, ...access })
  }

  async load(item: string) {
    const r = this.rooms.get(item)
    return r ? structuredClone(r) : null
  }
  async updates(item: string, generation: number, after: number, limit = Infinity) {
    return structuredClone(
      (this.rows.get(item) ?? [])
        .filter((u) => u.generation === generation && u.seq > after)
        .slice(0, limit),
    )
  }
  async find(item: string, generation: number, client: string, clientSeq: number) {
    const u = (this.rows.get(item) ?? []).find(
      (x) => x.generation === generation && x.client === client && x.clientSeq === clientSeq,
    )
    return u ? structuredClone(u) : null
  }
  async lastClientSeq(item: string, generation: number, client: string) {
    return Math.max(
      0,
      ...(this.rows.get(item) ?? [])
        .filter((x) => x.generation === generation && x.client === client)
        .map((x) => x.clientSeq),
    )
  }
  async append(item: string, generation: number, updates: StoredUpdate[]) {
    await Promise.resolve()
    this.appends++
    if (this.failAppends > 0) {
      this.failAppends--
      throw new Error('database unavailable')
    }
    const room = this.rooms.get(item)
    if (!room || room.generation !== generation || room.seq !== updates[0].seq - 1) throw new RoomMoved()
    const rows = this.rows.get(item)!
    for (const u of updates) {
      if (
        rows.some(
          (x) => x.generation === generation && x.client === u.client && x.clientSeq === u.clientSeq,
        )
      )
        throw new RoomMoved()
      rows.push(structuredClone(u))
    }
    room.seq = updates[updates.length - 1].seq
  }
  async compact(item: string, generation: number, snapshot: string, seq: number, prune: number) {
    const room = this.rooms.get(item)
    if (!room || room.generation !== generation) throw new RoomMoved()
    room.snapshot = snapshot
    room.snapshotSeq = seq
    this.rows.set(
      item,
      (this.rows.get(item) ?? []).filter((u) => u.generation === generation && u.seq > prune),
    )
  }
  async access(user: string, item: string) {
    const a = this.grants.get(user)?.get(item)
    return a?.view ? { ...a } : null
  }
  async barrier() {}
}

/* ───────────────────────── PostgreSQL (Prisma) ───────────────────────── */

/**
 * Prisma-backed persistence. Imported lazily by the route so tests never load the database client.
 */
export async function prismaPersistence(): Promise<Persistence> {
  const { db, write } = await import('../../../packages/database/src/client')
  const { capable } = await import('../../../packages/domain/src/access')
  const { Fault } = await import('../../../packages/domain/src/policy')
  const toStored = (u: {
    generation: number
    seq: number
    user: string
    client: string
    clientSeq: number
    ops: string
  }): StoredUpdate => ({
    generation: u.generation,
    seq: u.seq,
    user: u.user,
    client: u.client,
    clientSeq: u.clientSeq,
    payload: JSON.parse(u.ops) as UpdatePayload,
  })
  return {
    // Under the metadata lock so a concurrent restore or checkpoint is fully committed first.
    load: (item) =>
      write(async (tx) => {
        const x = await tx.item.findUnique({ where: { id: item }, include: { room: true } })
        if (!x || !x.room || !x.live || x.trashed) return null
        if (x.kind !== 'doc' && x.kind !== 'sheet' && x.kind !== 'slides') return null
        const r = x.room
        return {
          item,
          kind: x.kind,
          owner: x.owner,
          live: x.live,
          generation: r.generation,
          seq: r.seq,
          base: r.base,
          snapshot: r.snapshot,
          snapshotSeq: r.snapshotSeq,
          checkpoint: r.checkpoint,
        }
      }),
    async updates(item, generation, after, limit = 100_000) {
      const rows = await db.editorUpdate.findMany({
        where: { item, generation, seq: { gt: after } },
        orderBy: { seq: 'asc' },
        take: limit,
      })
      return rows.map(toStored)
    },
    async find(item, generation, client, clientSeq) {
      const u = await db.editorUpdate.findUnique({
        where: { item_generation_client_clientSeq: { item, generation, client, clientSeq } },
      })
      return u ? toStored(u) : null
    },
    async lastClientSeq(item, generation, client) {
      const r = await db.editorUpdate.aggregate({
        where: { item, generation, client },
        _max: { clientSeq: true },
      })
      return r._max.clientSeq ?? 0
    },
    append: (item, generation, updates) =>
      write(async (tx) => {
        const room = await tx.editorRoom.findUnique({ where: { item } })
        if (!room || room.generation !== generation || room.seq !== updates[0].seq - 1)
          throw new RoomMoved()
        await tx.editorUpdate.createMany({
          data: updates.map((u) => ({
            item,
            generation,
            seq: u.seq,
            user: u.user,
            client: u.client,
            clientSeq: u.clientSeq,
            ops: JSON.stringify(u.payload),
          })),
        })
        await tx.editorRoom.update({ where: { item }, data: { seq: updates[updates.length - 1].seq } })
      }),
    compact: (item, generation, snapshot, seq, prune) =>
      write(async (tx) => {
        const room = await tx.editorRoom.findUnique({ where: { item } })
        if (!room || room.generation !== generation) throw new RoomMoved()
        await tx.editorRoom.update({ where: { item }, data: { snapshot, snapshotSeq: seq } })
        await tx.editorUpdate.deleteMany({
          where: {
            item,
            OR: [{ generation, seq: { lte: prune } }, { generation: { lt: generation - 1 } }],
          },
        })
      }),
    async access(user, item) {
      try {
        return await db.$transaction(async (tx) => {
          const { caps } = await capable(tx, user, item)
          const me = await tx.user.findUnique({ where: { id: user }, select: { handle: true } })
          return { view: caps.view, edit: caps.edit, owner: caps.owner, handle: me?.handle ?? 'Someone' }
        })
      } catch (e) {
        // Only "cannot view" means no access; database failures must not revoke anyone.
        if (e instanceof Fault) return null
        throw e
      }
    },
    barrier: () => write(async () => {}),
  }
}
