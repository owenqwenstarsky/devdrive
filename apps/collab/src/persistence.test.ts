// Room persistence: the in-memory implementation used by tests and the Prisma implementation, here against
// a fake transaction client (no database). Prisma queries, the lock and access mapping are asserted.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Fault } from '../../../packages/domain/src/policy'
import { MemoryPersistence, prismaPersistence, RoomMoved, type StoredUpdate } from './persistence'

const fake = vi.hoisted(() => {
  const fn = () => vi.fn(async (..._args: any[]): Promise<any> => undefined)
  const db = {
    item: { findUnique: fn() },
    editorUpdate: {
      findMany: fn(),
      findUnique: fn(),
      aggregate: fn(),
      createMany: fn(),
      deleteMany: fn(),
    },
    editorRoom: { findUnique: fn(), update: fn() },
    user: { findUnique: fn() },
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run(fake.db)),
  }
  return { db, writes: 0, capable: vi.fn() }
})
vi.mock('../../../packages/database/src/client', () => ({
  db: fake.db,
  write: async (run: (tx: unknown) => unknown) => {
    fake.writes++
    return run(fake.db)
  },
}))
vi.mock('../../../packages/domain/src/access', () => ({ capable: fake.capable }))

const update = (seq: number, over: Partial<StoredUpdate> = {}): StoredUpdate => ({
  generation: 1,
  seq,
  user: 'u',
  client: 'c',
  clientSeq: seq,
  payload: { ops: [seq] } as never,
  ...over,
})

describe('MemoryPersistence', () => {
  let p: MemoryPersistence
  beforeEach(() => {
    p = new MemoryPersistence()
    p.seed({ item: 'i', kind: 'doc', owner: 'o', generation: 1, base: 1, snapshot: '{}' })
  })

  test('seeding fills defaults and load returns a copy', async () => {
    const r = await p.load('i')
    expect(r).toMatchObject({ seq: 0, snapshotSeq: 0, checkpoint: 0, live: true })
    r!.seq = 99
    expect((await p.load('i'))!.seq).toBe(0)
    expect(await p.load('missing')).toBeNull()
  })
  test('appends contiguous updates, finds by client sequence and tracks the highest', async () => {
    await p.append('i', 1, [update(1), update(2)])
    expect((await p.load('i'))!.seq).toBe(2)
    expect(await p.find('i', 1, 'c', 2)).toEqual(update(2))
    expect(await p.find('i', 1, 'c', 3)).toBeNull()
    expect(await p.find('none', 1, 'c', 1)).toBeNull()
    expect(await p.lastClientSeq('i', 1, 'c')).toBe(2)
    expect(await p.lastClientSeq('i', 1, 'other')).toBe(0)
    expect(await p.lastClientSeq('none', 1, 'c')).toBe(0)
    expect(await p.updates('i', 1, 1)).toEqual([update(2)])
    expect(await p.updates('i', 1, 0, 1)).toEqual([update(1)])
    expect(await p.updates('none', 1, 0)).toEqual([])
  })
  test('gaps, other generations, unknown rooms and duplicate client sequences move the room', async () => {
    await expect(p.append('i', 1, [update(2)])).rejects.toBeInstanceOf(RoomMoved)
    await expect(p.append('i', 2, [update(1)])).rejects.toBeInstanceOf(RoomMoved)
    await expect(p.append('none', 1, [update(1)])).rejects.toBeInstanceOf(RoomMoved)
    await p.append('i', 1, [update(1)])
    await expect(p.append('i', 1, [update(2, { clientSeq: 1 })])).rejects.toThrow('Room changed')
  })
  test('simulated outages fail the next appends', async () => {
    p.failAppends = 1
    await expect(p.append('i', 1, [update(1)])).rejects.toThrow('database unavailable')
    await p.append('i', 1, [update(1)])
    expect(p.appends).toBe(2)
    expect(p.failAppends).toBe(0)
  })
  test('compaction stores the snapshot and prunes old updates', async () => {
    await p.append('i', 1, [update(1), update(2), update(3)])
    await p.compact('i', 1, '{"s":1}', 3, 2)
    expect(await p.load('i')).toMatchObject({ snapshot: '{"s":1}', snapshotSeq: 3 })
    expect((await p.updates('i', 1, 0)).map((u) => u.seq)).toEqual([3])
    await expect(p.compact('i', 2, '', 0, 0)).rejects.toBeInstanceOf(RoomMoved)
    await expect(p.compact('none', 1, '', 0, 0)).rejects.toBeInstanceOf(RoomMoved)
  })
  test('grants default to view and can be revoked', async () => {
    p.grant('u', 'i', { edit: true })
    expect(await p.access('u', 'i')).toEqual({ view: true, edit: true, owner: false, handle: 'u' })
    p.grant('u', 'j', { view: false })
    expect(await p.access('u', 'j')).toBeNull()
    p.grant('u', 'i', null)
    expect(await p.access('u', 'i')).toBeNull()
    expect(await p.access('nobody', 'i')).toBeNull()
    await expect(p.barrier()).resolves.toBeUndefined()
  })
})

describe('prismaPersistence', () => {
  const room = { generation: 2, seq: 5, base: 3, snapshot: '{}', snapshotSeq: 4, checkpoint: 1 }
  const item = (over: Record<string, unknown> = {}) => ({
    id: 'i',
    kind: 'doc',
    owner: 'o',
    live: true,
    trashed: null,
    room,
    ...over,
  })
  const row = (seq: number) => ({
    generation: 2,
    seq,
    user: 'u',
    client: 'c',
    clientSeq: seq,
    ops: '{"n":' + seq + '}',
  })
  beforeEach(() => {
    for (const t of [fake.db.item, fake.db.editorUpdate, fake.db.editorRoom, fake.db.user])
      for (const f of Object.values(t)) f.mockReset()
    fake.db.$transaction.mockClear()
    fake.capable.mockReset()
    fake.writes = 0
  })

  test('load maps a live native file under the write lock', async () => {
    const p = await prismaPersistence()
    fake.db.item.findUnique.mockResolvedValue(item())
    expect(await p.load('i')).toEqual({ item: 'i', kind: 'doc', owner: 'o', live: true, ...room })
    expect(fake.db.item.findUnique).toHaveBeenCalledWith({ where: { id: 'i' }, include: { room: true } })
    expect(fake.writes).toBe(1)
  })
  test.each([
    ['missing', null],
    ['without a room', item({ room: null })],
    ['not live', item({ live: false })],
    ['trashed', item({ trashed: new Date() })],
    ['not a native kind', item({ kind: 'file' })],
  ])('load is null for an item %s', async (_name, x) => {
    const p = await prismaPersistence()
    fake.db.item.findUnique.mockResolvedValue(x)
    expect(await p.load('i')).toBeNull()
  })
  test.each(['sheet', 'slides'])('load supports %s rooms', async (kind) => {
    const p = await prismaPersistence()
    fake.db.item.findUnique.mockResolvedValue(item({ kind }))
    expect(await p.load('i')).toMatchObject({ kind })
  })
  test('updates are read in order with a default page size and parsed', async () => {
    const p = await prismaPersistence()
    fake.db.editorUpdate.findMany.mockResolvedValue([row(6), row(7)])
    expect(await p.updates('i', 2, 5)).toEqual([
      { generation: 2, seq: 6, user: 'u', client: 'c', clientSeq: 6, payload: { n: 6 } },
      { generation: 2, seq: 7, user: 'u', client: 'c', clientSeq: 7, payload: { n: 7 } },
    ])
    expect(fake.db.editorUpdate.findMany).toHaveBeenCalledWith({
      where: { item: 'i', generation: 2, seq: { gt: 5 } },
      orderBy: { seq: 'asc' },
      take: 100_000,
    })
    await p.updates('i', 2, 5, 10)
    expect(fake.db.editorUpdate.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 10 }))
  })
  test('find looks up the client sequence key', async () => {
    const p = await prismaPersistence()
    fake.db.editorUpdate.findUnique.mockResolvedValueOnce(row(3)).mockResolvedValueOnce(null)
    expect(await p.find('i', 2, 'c', 3)).toMatchObject({ seq: 3, payload: { n: 3 } })
    expect(fake.db.editorUpdate.findUnique).toHaveBeenCalledWith({
      where: {
        item_generation_client_clientSeq: { item: 'i', generation: 2, client: 'c', clientSeq: 3 },
      },
    })
    expect(await p.find('i', 2, 'c', 4)).toBeNull()
  })
  test('lastClientSeq is the maximum, or 0 when the client never wrote', async () => {
    const p = await prismaPersistence()
    fake.db.editorUpdate.aggregate.mockResolvedValueOnce({ _max: { clientSeq: 9 } })
    expect(await p.lastClientSeq('i', 2, 'c')).toBe(9)
    expect(fake.db.editorUpdate.aggregate).toHaveBeenCalledWith({
      where: { item: 'i', generation: 2, client: 'c' },
      _max: { clientSeq: true },
    })
    fake.db.editorUpdate.aggregate.mockResolvedValueOnce({ _max: { clientSeq: null } })
    expect(await p.lastClientSeq('i', 2, 'c')).toBe(0)
  })
  test('append writes the batch and advances the room sequence in one locked transaction', async () => {
    const p = await prismaPersistence()
    fake.db.editorRoom.findUnique.mockResolvedValue({ generation: 2, seq: 5 })
    const batch = [update(6, { generation: 2 }), update(7, { generation: 2 })]
    await p.append('i', 2, batch)
    expect(fake.db.editorUpdate.createMany).toHaveBeenCalledWith({
      data: [
        { item: 'i', generation: 2, seq: 6, user: 'u', client: 'c', clientSeq: 6, ops: '{"ops":[6]}' },
        { item: 'i', generation: 2, seq: 7, user: 'u', client: 'c', clientSeq: 7, ops: '{"ops":[7]}' },
      ],
    })
    expect(fake.db.editorRoom.update).toHaveBeenCalledWith({ where: { item: 'i' }, data: { seq: 7 } })
    expect(fake.writes).toBe(1)
  })
  test.each([
    ['no room', null],
    ['another generation', { generation: 3, seq: 5 }],
    ['a sequence gap', { generation: 2, seq: 4 }],
  ])('append refuses %s', async (_name, r) => {
    const p = await prismaPersistence()
    fake.db.editorRoom.findUnique.mockResolvedValue(r)
    await expect(p.append('i', 2, [update(6, { generation: 2 })])).rejects.toBeInstanceOf(RoomMoved)
    expect(fake.db.editorUpdate.createMany).not.toHaveBeenCalled()
  })
  test('compact stores the snapshot and prunes this and older generations', async () => {
    const p = await prismaPersistence()
    fake.db.editorRoom.findUnique.mockResolvedValue({ generation: 2 })
    await p.compact('i', 2, '{"s":1}', 9, 7)
    expect(fake.db.editorRoom.update).toHaveBeenCalledWith({
      where: { item: 'i' },
      data: { snapshot: '{"s":1}', snapshotSeq: 9 },
    })
    expect(fake.db.editorUpdate.deleteMany).toHaveBeenCalledWith({
      where: { item: 'i', OR: [{ generation: 2, seq: { lte: 7 } }, { generation: { lt: 1 } }] },
    })
  })
  test.each([null, { generation: 1 }])('compact refuses a moved room (%j)', async (r) => {
    const p = await prismaPersistence()
    fake.db.editorRoom.findUnique.mockResolvedValue(r)
    await expect(p.compact('i', 2, '', 1, 1)).rejects.toBeInstanceOf(RoomMoved)
    expect(fake.db.editorRoom.update).not.toHaveBeenCalled()
  })
  test('access maps capabilities and the handle', async () => {
    const p = await prismaPersistence()
    fake.capable.mockResolvedValue({ caps: { view: true, edit: false, owner: false, share: false } })
    fake.db.user.findUnique.mockResolvedValueOnce({ handle: 'eli' }).mockResolvedValueOnce(null)
    expect(await p.access('u', 'i')).toEqual({ view: true, edit: false, owner: false, handle: 'eli' })
    expect(fake.capable).toHaveBeenCalledWith(fake.db, 'u', 'i')
    expect(fake.db.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'u' },
      select: { handle: true },
    })
    expect(await p.access('u', 'i')).toMatchObject({ handle: 'Someone' })
  })
  test('cannot view means no access; database failures propagate instead of revoking', async () => {
    const p = await prismaPersistence()
    fake.capable.mockRejectedValueOnce(new Fault('Item unavailable', 404))
    expect(await p.access('u', 'i')).toBeNull()
    fake.capable.mockRejectedValueOnce(new Error('connection lost'))
    await expect(p.access('u', 'i')).rejects.toThrow('connection lost')
  })
  test('barrier waits for the write lock', async () => {
    const p = await prismaPersistence()
    await p.barrier()
    expect(fake.writes).toBe(1)
  })
})
