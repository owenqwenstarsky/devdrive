// CollabServer and Room edge cases driven directly through the endpoint with recording sinks over memory
// persistence: refusal reasons, catch-up paths, reloads, access rechecks, presence and room limits.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { set } from '../../../packages/editors/src/model/ops'
import { defaultFlags, type EditorFlags } from '../../../packages/editors/src/model/flags'
import type { RoomEvent, UpdateRequest } from '../../../packages/editors/src/collab/transport'
import type { NativeFile, SheetFile } from '../../../packages/editors/src/model/v2'
import { registerRoomSignals, roomSignals } from '../../../packages/domain/src/live'
import { ITEM, docFile, sheetFile } from './harness.test-utils'
import { MemoryPersistence, RoomMoved, type Persistence } from './persistence'
import { CollabServer, type ServerOptions } from './server'
import { Room, Rooms, defaultLimits, type RoomContext } from './rooms'

const cell = (id = 'r1:c1') => ['tabs', 's1', 'cells', id]
const OTHER = '00000000-0000-4000-8000-000000000002'

function setup(options: Partial<ServerOptions> = {}, file: NativeFile = sheetFile()) {
  const store = new MemoryPersistence()
  store.seed({
    item: ITEM,
    kind: file.kind,
    owner: 'alice',
    generation: 1,
    base: 1,
    snapshot: JSON.stringify(file),
  })
  store.grant('alice', ITEM, { edit: true, owner: true, handle: 'alice' })
  store.grant('bob', ITEM, { edit: true, handle: 'bob' })
  store.grant('vic', ITEM, { edit: false, handle: 'vic' })
  const clock = { now: 1000 }
  const server = new CollabServer({ persistence: store, accessTtl: 0, now: () => clock.now, ...options })
  return { store, server, clock }
}
type Sink = { events: RoomEvent[]; closed: number; send: (e: RoomEvent) => void; close: () => void }
const sink = (): Sink => {
  const s: Sink = {
    events: [],
    closed: 0,
    send: (e) => s.events.push(e),
    close: () => void s.closed++,
  }
  return s
}
const join = async (server: CollabServer, user: string, client: string, extra = {}) => {
  const s = sink()
  const off = await server.subscribe(user, { item: ITEM, client, writer: 2, ...extra }, s)
  return { s, off }
}
const req = (clientSeq: number, value: string, extra: Partial<UpdateRequest> = {}): UpdateRequest => ({
  generation: 1,
  client: 'bob-1',
  clientSeq,
  writer: 2,
  ops: [set(cell(), { v: value })],
  ...extra,
})
const types = (s: Sink) => s.events.map((e) => e.type)

afterEach(() => {
  vi.useRealTimers()
})

describe('subscribe', () => {
  test('refuses malformed client IDs without touching storage', async () => {
    const { server, store } = setup()
    const access = vi.spyOn(store, 'access')
    const { s } = await join(server, 'bob', 'bad id!')
    expect(s.events).toEqual([{ type: 'closed', reason: 'Invalid client' }])
    expect(s.closed).toBe(1)
    expect(access).not.toHaveBeenCalled()
  })
  test('a failing room load asks the client to retry', async () => {
    const { server, store } = setup()
    vi.spyOn(store, 'load').mockRejectedValueOnce(new Error('db down'))
    const { s } = await join(server, 'bob', 'b1')
    expect(s.events).toEqual([
      { type: 'closed', reason: 'Live editing is busy. Retrying.', retry: true },
    ])
  })
  test('rooms for files that are not live close the stream', async () => {
    const { server, store } = setup()
    store.rooms.get(ITEM)!.live = false
    const { s } = await join(server, 'bob', 'b1')
    expect(s.events).toEqual([{ type: 'closed', reason: 'Live editing is off for this file' }])
  })
  test('editing is off for kinds whose live flag is off, even for editors', async () => {
    const flags: EditorFlags = { ...defaultFlags(), sheet: { read: [1, 2], write: 2, collab: false } }
    const { server } = setup({ flags: () => flags })
    const { s } = await join(server, 'bob', 'b1')
    expect(s.events[0]).toMatchObject({ type: 'hello', edit: false })
    expect(await server.update('bob', ITEM, req(1, 'x'))).toEqual({
      ok: false,
      code: 'unavailable',
      message: 'Live editing is paused for this kind of file',
    })
  })
  test('a newer required writer version denies older editors', async () => {
    const flags: EditorFlags = { ...defaultFlags(), sheet: { read: [1, 2, 3], write: 3, collab: true } }
    const { server } = setup({ flags: () => flags })
    const { s } = await join(server, 'bob', 'b1', { writer: 2 })
    expect(s.events[0]).toMatchObject({ type: 'denied', code: 'writer_outdated' })
    expect((await join(server, 'bob', 'b2', { writer: 3 })).s.events[0].type).toBe('hello')
  })
  test('replays recent updates from memory instead of resending the file', async () => {
    const { server } = setup()
    await server.update('bob', ITEM, req(1, 'a'))
    await server.update('bob', ITEM, req(2, 'b'))
    const { s } = await join(server, 'vic', 'v1', { generation: 1, since: 1 })
    expect(s.events[0]).toMatchObject({ type: 'hello', seq: 2, file: undefined, edit: false })
    expect(s.events.slice(1)).toMatchObject([{ type: 'update', seq: 2, clientSeq: 2 }])
    const fresh = await join(server, 'vic', 'v2', { generation: 0, since: 1 })
    expect(fresh.s.events[0]).toMatchObject({ type: 'hello', seq: 2, file: expect.any(Object) })
    expect(fresh.s.events).toHaveLength(1)
    const ahead = await join(server, 'vic', 'v3', { generation: 1, since: 9 })
    expect(ahead.s.events[0]).toMatchObject({ file: expect.any(Object) })
  })
  test('replays older updates from storage when the memory tail is too short', async () => {
    const { server, store } = setup({ limits: { tail: 1 } })
    for (let i = 1; i <= 3; i++) await server.update('bob', ITEM, req(i, 'v' + i))
    const updates = vi.spyOn(store, 'updates')
    const { s } = await join(server, 'vic', 'v1', { generation: 1, since: 0 })
    expect(updates).toHaveBeenCalledWith(ITEM, 1, 0, defaultLimits.replay)
    expect(s.events[0]).toMatchObject({ type: 'hello', file: undefined, seq: 3 })
    expect(s.events.slice(1).map((e) => (e as { seq: number }).seq)).toEqual([1, 2, 3])
  })
  test('a gap between storage and memory falls back to the whole file', async () => {
    const { server, store } = setup({ limits: { tail: 1 } })
    for (let i = 1; i <= 3; i++) await server.update('bob', ITEM, req(i, 'v' + i))
    vi.spyOn(store, 'updates').mockResolvedValueOnce(store.rows.get(ITEM)!.slice(0, 1))
    const { s } = await join(server, 'vic', 'v1', { generation: 1, since: 0 })
    expect(s.events).toHaveLength(1)
    expect(s.events[0]).toMatchObject({ type: 'hello', file: expect.any(Object) })
    vi.spyOn(store, 'updates').mockResolvedValueOnce(store.rows.get(ITEM)!.slice(1))
    const missing = await join(server, 'vic', 'v2', { generation: 1, since: 0 })
    expect(missing.s.events).toHaveLength(1)
  })
  test('too long a replay sends the whole file', async () => {
    const { server, store } = setup({ limits: { tail: 1, replay: 1 } })
    for (let i = 1; i <= 3; i++) await server.update('bob', ITEM, req(i, 'v' + i))
    const updates = vi.spyOn(store, 'updates')
    const { s } = await join(server, 'vic', 'v1', { generation: 1, since: 0 })
    expect(updates).not.toHaveBeenCalled()
    expect(s.events).toHaveLength(1)
  })
  test('a room replaced while catching up asks the client to reconnect', async () => {
    const { server, store } = setup({ limits: { tail: 1 } })
    for (let i = 1; i <= 3; i++) await server.update('bob', ITEM, req(i, 'v' + i))
    vi.spyOn(store, 'updates').mockImplementationOnce(async () => {
      server.rooms.set(ITEM, null)
      return []
    })
    const { s } = await join(server, 'vic', 'v1', { generation: 1, since: 0 })
    expect(s.events).toEqual([{ type: 'closed', reason: 'Reconnecting', retry: true }])
  })
  test('leaving after a restore leaves both the new and the old room', async () => {
    const { server, store } = setup()
    const { off } = await join(server, 'bob', 'b1')
    const old = server.rooms.peek(ITEM)!
    store.rooms.get(ITEM)!.generation = 2
    await server.reload(ITEM)
    const next = server.rooms.peek(ITEM)!
    expect(next).not.toBe(old)
    expect(next.subscribers.size).toBe(1)
    old.subscribers.add([...next.subscribers][0])
    off()
    expect(next.subscribers.size).toBe(0)
    expect(old.subscribers.size).toBe(0)
    server.rooms.set(ITEM, null)
    const again = await join(server, 'bob', 'b2')
    const room = server.rooms.peek(ITEM)!
    server.rooms.set(ITEM, null)
    again.off()
    expect(room.subscribers.size).toBe(0)
  })
})

describe('update', () => {
  test('malformed requests are invalid', async () => {
    const { server } = setup()
    for (const bad of [
      req(0, 'x'),
      req(1, 'x', { client: 'no spaces' }),
      { ...req(1, 'x'), text: { tab: 't1', version: 0, steps: [{}] } },
      { generation: 1, client: 'c', clientSeq: 1, writer: 2 },
    ])
      expect(await server.update('bob', ITEM, bad as UpdateRequest)).toEqual({
        ok: false,
        code: 'invalid',
        message: 'Check the supplied fields',
      })
  })
  test('viewers and strangers are forbidden', async () => {
    const { server } = setup()
    for (const user of ['vic', 'mallory'])
      expect(await server.update(user, ITEM, req(1, 'x'))).toMatchObject({
        ok: false,
        code: 'forbidden',
      })
  })
  test('storage failures while loading are busy; non-live files are unavailable', async () => {
    const { server, store } = setup()
    vi.spyOn(store, 'load').mockRejectedValueOnce(new Error('db down'))
    expect(await server.update('bob', ITEM, req(1, 'x'))).toMatchObject({ ok: false, code: 'busy' })
    store.rooms.get(ITEM)!.live = false
    expect(await server.update('bob', ITEM, req(1, 'x'))).toMatchObject({
      ok: false,
      code: 'unavailable',
    })
  })
  test('a reused client sequence with different content is refused with the next number', async () => {
    const { server } = setup()
    expect(await server.update('bob', ITEM, req(1, 'a'))).toMatchObject({ ok: true, seq: 1 })
    expect(await server.update('bob', ITEM, req(1, 'b'))).toMatchObject({
      ok: false,
      code: 'sequence',
      next: 2,
      seq: 1,
    })
    expect(await server.update('bob', ITEM, req(1, 'a'))).toMatchObject({
      ok: true,
      seq: 1,
      duplicate: true,
    })
  })
  test('a retry sent while the write is in flight gets the original acknowledgement', async () => {
    const { server, store } = setup()
    let release!: () => void
    const append = store.append.bind(store)
    vi.spyOn(store, 'append').mockImplementationOnce(async (...args) => {
      await new Promise<void>((r) => (release = r))
      return append(...args)
    })
    const first = server.update('bob', ITEM, req(1, 'a'))
    await vi.waitFor(() => expect(release).toBeDefined())
    const retry = server.update('bob', ITEM, req(1, 'a'))
    const clash = server.update('bob', ITEM, req(1, 'other'))
    release()
    expect(await first).toMatchObject({ ok: true, seq: 1 })
    expect(await retry).toMatchObject({ ok: true, seq: 1, duplicate: true })
    expect(await clash).toMatchObject({ ok: false, code: 'sequence', next: 2 })
  })
  test('a retry after a failed write is applied fresh, since nothing was stored', async () => {
    const { server, store } = setup()
    let release!: () => void
    vi.spyOn(store, 'append').mockImplementationOnce(async () => {
      await new Promise<void>((r) => (release = r))
      throw new Error('db down')
    })
    const first = server.update('bob', ITEM, req(1, 'a'))
    await vi.waitFor(() => expect(release).toBeDefined())
    const retry = server.update('bob', ITEM, req(1, 'a'))
    release()
    expect(await first).toEqual({
      ok: false,
      code: 'unavailable',
      message: 'Changes could not be saved. Retrying.',
    })
    expect(await retry).toMatchObject({ ok: true, seq: 1 })
    expect(store.rows.get(ITEM)).toHaveLength(1)
  })
  test('updates stored before a restart are recognized from storage', async () => {
    const { server, store } = setup({ limits: { tail: 1 } })
    await server.update('bob', ITEM, req(1, 'a'))
    await server.update('bob', ITEM, req(2, 'b'))
    const restarted = new CollabServer({ persistence: store, accessTtl: 0, limits: { tail: 1 } })
    const old = await restarted.update('bob', ITEM, req(1, 'a'))
    expect(old).toMatchObject({ ok: true, seq: 1, duplicate: true, event: undefined })
    expect(await restarted.update('alice', ITEM, req(2, 'b'))).toMatchObject({
      ok: false,
      code: 'sequence',
    })
  })
  test('a restore during a write rejects it as another generation and reloads the room', async () => {
    const { server, store } = setup()
    const { s } = await join(server, 'bob', 'b1')
    vi.spyOn(store, 'append').mockRejectedValueOnce(new RoomMoved())
    store.rooms.get(ITEM)!.generation = 2
    expect(await server.update('bob', ITEM, req(1, 'a'))).toMatchObject({
      ok: false,
      code: 'generation',
    })
    await vi.waitFor(() => expect(types(s)).toContain('reset'))
    expect(server.rooms.peek(ITEM)!.generation).toBe(2)
  })
  test('obsolete generations are refused', async () => {
    const { server } = setup()
    expect(await server.update('bob', ITEM, req(1, 'a', { generation: 0 }))).toMatchObject({
      ok: false,
      code: 'generation',
      generation: 1,
    })
  })
  test('a room closed while looking up the client sequence refuses the update', async () => {
    const { server, store } = setup()
    const room = (await server.rooms.get(ITEM))!
    vi.spyOn(store, 'lastClientSeq').mockImplementationOnce(async () => {
      room.close()
      return 0
    })
    expect(await server.update('bob', ITEM, req(1, 'a'))).toMatchObject({
      ok: false,
      code: 'generation',
    })
  })
  test('protected ranges bind editors but not the owner', async () => {
    const file = sheetFile()
    file.tabs[0].protected = [{ id: 'p1', editors: [], description: '' } as never]
    const { server } = setup({}, file)
    expect(await server.update('bob', ITEM, req(1, 'x'))).toMatchObject({ ok: false, code: 'protected' })
    expect(await server.update('alice', ITEM, req(1, 'x', { client: 'a1' }))).toMatchObject({ ok: true })
  })
  test('text steps on a missing tab are invalid', async () => {
    const { server } = setup({}, docFile())
    const ack = await server.update('bob', ITEM, {
      generation: 1,
      client: 'b1',
      clientSeq: 1,
      writer: 2,
      text: { tab: 'nope', version: 0, steps: [{ stepType: 'replace', from: 1, to: 1 }] },
    } as UpdateRequest)
    expect(ack.ok).toBe(false)
  })
  test('compaction failures keep the tail and are retried later', async () => {
    const { server, store } = setup({ limits: { compactEvery: 1 } })
    vi.spyOn(store, 'compact').mockRejectedValueOnce(new Error('disk full'))
    await server.update('bob', ITEM, req(1, 'a'))
    await server.rooms.peek(ITEM)!.settled()
    await vi.waitFor(() => expect(store.compact).toHaveBeenCalledTimes(1))
    expect(store.rooms.get(ITEM)!.snapshotSeq).toBe(0)
    await server.update('bob', ITEM, req(2, 'b'))
    await vi.waitFor(() => expect(store.rooms.get(ITEM)!.snapshotSeq).toBe(2))
  })
})

describe('presence', () => {
  const at = (s: Sink) => s.events.filter((e) => e.type === 'presence')
  test('ignores invalid, oversized, unauthorized and room-less presence', async () => {
    const { server, clock } = setup()
    const vic = await join(server, 'vic', 'v1')
    const bob = await join(server, 'bob', 'b1')
    vic.s.events = []
    await server.presence('bob', ITEM, { client: 'bad id' })
    await server.presence('bob', ITEM, { client: 'b1', selection: 'x'.repeat(5000) })
    await server.presence('mallory', ITEM, { client: 'b1' })
    await server.presence('bob', OTHER, { client: 'b1' })
    await server.presence('bob', ITEM, { client: 'v1' })
    expect(at(vic.s)).toEqual([])
    clock.now += defaultLimits.presence
    await server.presence('bob', ITEM, { client: 'b1', location: { tab: 's1' } })
    expect(at(vic.s)).toMatchObject([{ peer: { client: 'b1', name: 'bob', location: { tab: 's1' } } }])
    bob.off()
  })
  test('broadcasts are rate limited and the latest state is sent', async () => {
    vi.useFakeTimers()
    const { server, clock } = setup()
    const vic = await join(server, 'vic', 'v1')
    const bob = await join(server, 'bob', 'b1')
    vic.s.events = []
    clock.now += defaultLimits.presence
    await server.presence('bob', ITEM, { client: 'b1', location: { tab: 'a' } })
    await server.presence('bob', ITEM, { client: 'b1', location: { tab: 'b' } })
    await server.presence('bob', ITEM, { client: 'b1', location: { tab: 'c' } })
    expect(at(vic.s)).toHaveLength(1)
    clock.now += defaultLimits.presence
    await vi.advanceTimersByTimeAsync(defaultLimits.presence)
    expect(
      at(vic.s).map((e) => (e as { peer: { location: { tab: string } } }).peer.location.tab),
    ).toEqual(['a', 'c'])
    await server.presence('bob', ITEM, { client: 'b1', location: { tab: 'd' } })
    bob.off()
    await vi.advanceTimersByTimeAsync(defaultLimits.presence)
    expect(at(vic.s)).toHaveLength(2)
  })
  test('a second tab of the same client keeps the peer until both leave', async () => {
    const { server } = setup()
    const vic = await join(server, 'vic', 'v1')
    const one = await join(server, 'bob', 'b1')
    const two = await join(server, 'bob', 'b1')
    one.off()
    expect(types(vic.s)).not.toContain('leave')
    one.off()
    two.off()
    expect(vic.s.events.filter((e) => e.type === 'leave')).toEqual([{ type: 'leave', client: 'b1' }])
  })
})

describe('reload, shut and announce', () => {
  test('reload without a loaded room does nothing', async () => {
    const { server, store } = setup()
    const load = vi.spyOn(store, 'load')
    await server.reload(ITEM)
    expect(load).not.toHaveBeenCalled()
  })
  test('turning live editing off closes every stream', async () => {
    const { server, store } = setup()
    const a = await join(server, 'bob', 'b1')
    store.rooms.get(ITEM)!.live = false
    await server.reload(ITEM)
    expect(a.s.events.at(-1)).toEqual({
      type: 'closed',
      reason: 'Live editing was turned off for this file',
    })
    expect(a.s.closed).toBe(1)
    expect(server.rooms.peek(ITEM)).toBeUndefined()
  })
  test('the same generation only advances the checkpoint', async () => {
    const { server, store } = setup()
    await join(server, 'bob', 'b1')
    const room = server.rooms.peek(ITEM)!
    store.rooms.get(ITEM)!.checkpoint = 4
    await server.reload(ITEM)
    expect(server.rooms.peek(ITEM)).toBe(room)
    expect(room.checkpoint).toBe(4)
  })
  test('a new generation that cannot be read closes the room', async () => {
    const { server, store } = setup()
    const a = await join(server, 'bob', 'b1')
    Object.assign(store.rooms.get(ITEM)!, { generation: 2, snapshot: 'not json' })
    await server.reload(ITEM)
    expect(a.s.events.at(-1)).toEqual({
      type: 'closed',
      reason: 'This file could not be reopened for live editing',
    })
  })
  test('a room replaced during reload is left alone', async () => {
    const { server, store } = setup()
    const a = await join(server, 'bob', 'b1')
    store.rooms.get(ITEM)!.generation = 2
    vi.spyOn(store, 'updates').mockImplementationOnce(async () => {
      server.rooms.set(ITEM, null)
      return []
    })
    await server.reload(ITEM)
    expect(types(a.s)).not.toContain('reset')
    expect(server.rooms.peek(ITEM)).toBeUndefined()
  })
  test('shut without a room is a no-op', () => {
    const { server } = setup()
    expect(() => server.shut(ITEM, 'x')).not.toThrow()
  })
  test('announce waits for metadata and advances checkpoints', async () => {
    const { server, store } = setup()
    const barrier = vi.spyOn(store, 'barrier')
    await server.announce(ITEM, { type: 'review' })
    expect(barrier).toHaveBeenCalledTimes(1)
    const a = await join(server, 'bob', 'b1')
    await server.announce(ITEM, { type: 'checkpoint', head: 3, seq: 7 })
    await server.announce(ITEM, { type: 'checkpoint', head: 2, seq: 5 })
    expect(server.rooms.peek(ITEM)!.checkpoint).toBe(7)
    await server.announce(ITEM, { type: 'review' })
    expect(types(a.s).slice(-3)).toEqual(['checkpoint', 'checkpoint', 'review'])
  })
})

describe('access', () => {
  test('access is cached for the TTL unless fresh', async () => {
    const { server, store, clock } = setup({ accessTtl: 1000 })
    const access = vi.spyOn(store, 'access')
    await server.access('bob', ITEM)
    await server.access('bob', ITEM)
    expect(access).toHaveBeenCalledTimes(1)
    await server.access('bob', ITEM, true)
    expect(access).toHaveBeenCalledTimes(2)
    clock.now += 1000
    await server.access('bob', ITEM)
    expect(access).toHaveBeenCalledTimes(3)
  })
  test('the default TTL is five seconds', async () => {
    const store = new MemoryPersistence()
    let now = 0
    const server = new CollabServer({ persistence: store, now: () => now })
    const access = vi.spyOn(store, 'access')
    await server.access('bob', ITEM)
    now = 4999
    await server.access('bob', ITEM)
    expect(access).toHaveBeenCalledTimes(1)
    now = 5000
    await server.access('bob', ITEM)
    expect(access).toHaveBeenCalledTimes(2)
  })
  test('the cache is bounded', async () => {
    const { server, store } = setup({ accessTtl: 60_000 })
    const access = vi.spyOn(store, 'access')
    for (let i = 0; i <= 10_000; i++) await server.access('u' + i, ITEM)
    await server.access('u0', ITEM)
    expect(access).toHaveBeenCalledTimes(10_002)
    await server.access('u10000', ITEM)
    expect(access).toHaveBeenCalledTimes(10_002)
  })
  test('recheck closes revoked streams, updates changed edit rights and skips failed lookups', async () => {
    const { server, store } = setup()
    const bob = await join(server, 'bob', 'b1')
    const vic = await join(server, 'vic', 'v1')
    const alice = await join(server, 'alice', 'a1')
    store.grant('bob', ITEM, null)
    store.grant('vic', ITEM, { edit: true, handle: 'vic' })
    const real = store.access.bind(store)
    vi.spyOn(store, 'access').mockImplementation(async (user, item) => {
      if (user === 'alice') throw new Error('db down')
      return real(user, item)
    })
    await server.recheck(ITEM)
    expect(bob.s.events.at(-1)).toMatchObject({ type: 'denied', code: 'forbidden' })
    expect(bob.s.closed).toBe(1)
    expect(vic.s.events.at(-1)).toEqual({ type: 'access', edit: true })
    expect(alice.s.closed).toBe(0)
    expect(server.rooms.peek(ITEM)!.subscribers.size).toBe(2)
    await server.recheck(OTHER)
  })
  test('signals reach the server through the registered hooks and never throw', async () => {
    const { server, store } = setup()
    const a = await join(server, 'bob', 'b1')
    registerRoomSignals(server.signals())
    try {
      store.grant('bob', ITEM, null)
      roomSignals().revoke(ITEM)
      await vi.waitFor(() => expect(a.s.closed).toBe(1))
      roomSignals().review(ITEM)
      roomSignals().checkpoint(ITEM, 2, 0)
      vi.spyOn(store, 'barrier').mockRejectedValue(new Error('db down'))
      roomSignals().reload(ITEM)
      roomSignals().review(ITEM)
      await Promise.resolve()
    } finally {
      registerRoomSignals(null)
    }
  })
  test('tick pings, evicts idle rooms and rechecks access every fourth tick', async () => {
    const { server, store } = setup()
    const a = await join(server, 'bob', 'b1')
    const recheck = vi.spyOn(server, 'recheck')
    for (let i = 0; i < 4; i++) server.tick()
    expect(a.s.events.filter((e) => e.type === 'ping')).toHaveLength(4)
    expect(recheck).toHaveBeenCalledTimes(1)
    recheck.mockRejectedValueOnce(new Error('db down'))
    for (let i = 0; i < 4; i++) server.tick()
    expect(recheck).toHaveBeenCalledTimes(2)
    store.grant('bob', ITEM, null)
    for (let i = 0; i < 4; i++) server.tick()
    await vi.waitFor(() => expect(a.s.closed).toBe(1))
  })
})

describe('rooms registry', () => {
  const ctx = (persistence: Persistence, now = () => 0): RoomContext => ({
    persistence,
    schema: () => {
      throw new Error('not used')
    },
    limits: { ...defaultLimits, rooms: 1, idle: 100 },
    now,
    colorFor: () => '#000',
    moved: () => {},
  })
  const seed = (store: MemoryPersistence, item: string) =>
    store.seed({
      item,
      kind: 'sheet',
      owner: 'o',
      generation: 1,
      base: 1,
      snapshot: JSON.stringify(sheetFile()),
    })

  test('loads once for concurrent callers', async () => {
    const store = new MemoryPersistence()
    seed(store, ITEM)
    const load = vi.spyOn(store, 'load')
    const rooms = new Rooms(ctx(store))
    const [a, b] = await Promise.all([rooms.get(ITEM), rooms.get(ITEM)])
    expect(a).toBe(b)
    expect(load).toHaveBeenCalledTimes(1)
    expect(await rooms.get(ITEM)).toBe(a)
  })
  test('at capacity the oldest idle room is evicted; busy rooms make loading fail', async () => {
    const store = new MemoryPersistence()
    seed(store, ITEM)
    seed(store, OTHER)
    const rooms = new Rooms(ctx(store))
    const first = (await rooms.get(ITEM))!
    expect(await rooms.get(OTHER)).not.toBeNull()
    expect(rooms.peek(ITEM)).toBeUndefined()
    expect(first.closed).toBe(true)
    rooms.peek(OTHER)!.subscribers.add({} as never)
    await expect(rooms.get(ITEM)).rejects.toThrow('busy')
  })
  test('unknown rooms are null and set replaces or drops rooms', async () => {
    const store = new MemoryPersistence()
    seed(store, ITEM)
    const rooms = new Rooms(ctx(store))
    expect(await rooms.get(OTHER)).toBeNull()
    const room = (await rooms.get(ITEM))!
    rooms.set(ITEM, room)
    expect(room.closed).toBe(false)
    rooms.set(ITEM, null)
    expect(room.closed).toBe(true)
    expect(rooms.all()).toEqual([])
  })
  test('snapshots that cannot be read and tails with gaps refuse to load', async () => {
    const store = new MemoryPersistence()
    const record = {
      item: ITEM,
      kind: 'sheet' as const,
      owner: 'o',
      live: true,
      generation: 1,
      seq: 0,
      base: 1,
      snapshot: '{}',
      snapshotSeq: 0,
      checkpoint: 0,
    }
    await expect(Room.load(record, ctx(store))).rejects.toThrow('Room snapshot cannot be read')
    seed(store, ITEM)
    store.rows.set(ITEM, [
      { generation: 1, seq: 2, user: 'u', client: 'c', clientSeq: 1, payload: { ops: [] } as never },
    ])
    await expect(
      Room.load({ ...record, snapshot: JSON.stringify(sheetFile()) }, ctx(store)),
    ).rejects.toThrow('gap at 1')
  })
  test('a stored update that no longer applies refuses to load', async () => {
    const store = new MemoryPersistence()
    seed(store, ITEM)
    store.rows.set(ITEM, [
      {
        generation: 1,
        seq: 1,
        user: 'u',
        client: 'c',
        clientSeq: 1,
        payload: { ops: [set(['tabs', 'missing', 'name'], 'x')] } as never,
      },
    ])
    const record = (await store.load(ITEM))!
    await expect(Room.load(record, { ...ctx(store), schema: () => undefined as never })).rejects.toThrow(
      'cannot be replayed',
    )
  })
  test('the room keeps only the configured tail', async () => {
    const { server } = setup({ limits: { tail: 2 } })
    for (let i = 1; i <= 4; i++) await server.update('bob', ITEM, req(i, 'v' + i))
    expect(server.rooms.peek(ITEM)!.tail.map((e) => e.seq)).toEqual([3, 4])
    const file = server.rooms.peek(ITEM)!.file() as SheetFile
    expect(file.tabs[0].cells['r1:c1']).toEqual({ v: 'v4' })
  })
})

describe('process-wide server', () => {
  test('starts once with Prisma persistence, registers signals and ticks every 25 seconds', async () => {
    vi.useFakeTimers()
    const store = new MemoryPersistence()
    vi.doMock('./persistence', async (actual) => ({
      ...(await actual<typeof import('./persistence')>()),
      prismaPersistence: async () => store,
    }))
    vi.doMock('../../../packages/domain/src/formats', () => ({ editorFlags: () => defaultFlags() }))
    vi.resetModules()
    try {
      const mod = await import('./server')
      const live = await import('../../../packages/domain/src/live')
      const server = await mod.collab()
      expect(await mod.collab()).toBe(server)
      const tick = vi.spyOn(server, 'tick')
      await vi.advanceTimersByTimeAsync(25_000)
      expect(tick).toHaveBeenCalledTimes(1)
      const announce = vi.spyOn(server, 'announce')
      live.roomSignals().review(ITEM)
      expect(announce).toHaveBeenCalledWith(ITEM, { type: 'review' })
      live.registerRoomSignals(null)
    } finally {
      delete (globalThis as { devdriveCollab?: unknown }).devdriveCollab
      vi.doUnmock('./persistence')
      vi.doUnmock('../../../packages/domain/src/formats')
      vi.resetModules()
    }
  })
})
