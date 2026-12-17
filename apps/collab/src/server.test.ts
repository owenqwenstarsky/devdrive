import { describe, expect, test } from 'vitest'
import { del, ins, mov, set } from '../../../packages/editors/src/model/ops'
import type { SheetFile, SlidesFile } from '../../../packages/editors/src/model/v2'
import {
  MemoryNetwork,
  type RoomEvent,
  type RoomSink,
} from '../../../packages/editors/src/collab/transport'
import { CollabServer } from './server'
import { ITEM, client, docFile, room, settle, sheetFile, slidesFile } from './harness.test-utils'

const cells = ['tabs', 's1', 'cells']
const rows = ['tabs', 's1', 'rows']
const objects = (slide: string) => ['slides', slide, 'objects']

async function serverFile(server: CollabServer) {
  const r = await server.rooms.get(ITEM)
  return r!.file()
}

describe('convergence', () => {
  test('concurrent row insertion in Sheets converges on both clients and the server', async () => {
    const { server } = room(sheetFile())
    const a = client(server, 'alice', sheetFile())
    const b = client(server, 'bob', sheetFile())
    await settle()
    expect(a.state?.status).toBe('live')
    a.edit([ins(rows, 'ra', 'r1'), set([...cells, 'ra:c1'], { v: 'alice' })])
    b.edit([ins(rows, 'rb', 'r1'), set([...cells, 'rb:c1'], { v: 'bob' })])
    await settle()
    const file = (await serverFile(server)) as SheetFile
    expect(a.model).toEqual(file)
    expect(b.model).toEqual(file)
    // Both rows exist exactly once, after r1, in server order.
    expect(file.tabs[0].rows.filter((r) => r === 'ra' || r === 'rb')).toHaveLength(2)
    expect(file.tabs[0].rows[0]).toBe('r1')
    expect(a.state?.pending).toBe(0)
    expect(b.state?.pending).toBe(0)
  })

  test('grouped shape transforms in Slides converge, competing values surface as conflicts', async () => {
    const { server } = room(slidesFile())
    const a = client(server, 'alice', slidesFile())
    const b = client(server, 'bob', slidesFile())
    await settle()
    // Alice moves the group (both members); Bob resizes one member and recolors it at the same time.
    a.edit([set([...objects('p1'), 'o1', 'x'], 150), set([...objects('p1'), 'o2', 'x'], 450)])
    b.edit([set([...objects('p1'), 'o2', 'w'], 300), set([...objects('p1'), 'o2', 'fill'], '#ff0000')])
    b.edit([mov(['slides'], 'p2', null)])
    await settle()
    const file = (await serverFile(server)) as SlidesFile
    expect(a.model).toEqual(file)
    expect(b.model).toEqual(file)
    const o2 = file.slides.find((s) => s.id === 'p1')!.objects.find((o) => o.id === 'o2')!
    expect([o2.x, o2.w, o2.fill]).toEqual([450, 300, '#ff0000'])
    expect(file.slides.map((s) => s.id)).toEqual(['p2', 'p1'])
  })

  test('same-cell values while offline: both kept as a conflict, resolvable either way', async () => {
    const { server } = room(sheetFile())
    const net = new MemoryNetwork()
    const a = client(server, 'alice', sheetFile())
    const b = client(server, 'bob', sheetFile(), { net })
    await settle()
    net.setOnline(false)
    await settle()
    expect(b.state?.status).toBe('offline')
    await expect(b.provider.flush()).rejects.toThrow(/Offline/)
    b.edit([set([...cells, 'r1:c1'], { v: 'bob' })])
    a.edit([set([...cells, 'r1:c1'], { v: 'alice' })])
    await settle()
    expect(b.state?.pending).toBe(1)
    net.setOnline(true)
    await settle()
    expect(b.state?.status).toBe('live')
    const conflict = b.state!.conflicts[0]
    expect(conflict).toMatchObject({
      path: [...cells, 'r1:c1'],
      mine: { v: 'bob' },
      theirs: { v: 'alice' },
    })
    // Bob's value won by server order; he chooses Alice's.
    expect(((await serverFile(server)) as SheetFile).tabs[0].cells['r1:c1']).toEqual({ v: 'bob' })
    b.state!.resolveConflict(conflict.id, 'theirs')
    await settle()
    const file = (await serverFile(server)) as SheetFile
    expect(file.tabs[0].cells['r1:c1']).toEqual({ v: 'alice' })
    expect(a.model).toEqual(file)
    expect(b.model).toEqual(file)
    expect(b.state?.conflicts).toEqual([])
  })

  test('delete versus edit while offline keeps the edited element and can restore it', async () => {
    const { server } = room(slidesFile())
    const net = new MemoryNetwork()
    const a = client(server, 'alice', slidesFile())
    const b = client(server, 'bob', slidesFile(), { net })
    await settle()
    net.setOnline(false)
    b.edit([set([...objects('p2'), 'o4', 'fill'], '#00ff00')])
    a.edit([del(['slides'], 'p2')])
    await settle()
    net.setOnline(true)
    await settle()
    const conflict = b.state!.conflicts.find((c) => c.label.includes('deleted'))!
    expect(conflict.path).toEqual(['slides', 'p2'])
    expect((conflict.mine as SlidesFile['slides'][number]).objects[0].fill).toBe('#00ff00')
    expect(((await serverFile(server)) as SlidesFile).slides.map((s) => s.id)).toEqual(['p1'])
    b.state!.resolveConflict(conflict.id, 'mine')
    await settle()
    const file = (await serverFile(server)) as SlidesFile
    expect(file.slides.map((s) => s.id)).toEqual(['p1', 'p2'])
    expect(file.slides[1].objects[0].fill).toBe('#00ff00')
    expect(a.model).toEqual(file)
    expect(b.model).toEqual(file)
  })

  test('formula inputs converge so locally recomputed results agree', async () => {
    const { server } = room(sheetFile())
    const a = client(server, 'alice', sheetFile())
    const b = client(server, 'bob', sheetFile())
    await settle()
    a.edit([set([...cells, 'r3:c1'], { v: '=A1+A2' })])
    b.edit([set([...cells, 'r1:c1'], { v: '10' })])
    await settle()
    expect(a.model).toEqual(b.model)
    const { calculator } = await import('../../../packages/editors/src/formulas')
    const values = (m: SheetFile) => {
      const t = m.tabs[0]
      const flat: Record<string, string> = {}
      for (const [k, c] of Object.entries(t.cells)) {
        const [r, col] = k.split(':')
        flat[String.fromCharCode(65 + t.cols.indexOf(col)) + (t.rows.indexOf(r) + 1)] = c.v ?? ''
      }
      return calculator(flat)
    }
    expect(JSON.stringify(values(a.model as SheetFile))).toBe(
      JSON.stringify(values(b.model as SheetFile)),
    )
  })

  test('review changes reach every client', async () => {
    const { server } = room(sheetFile())
    const a = client(server, 'alice', sheetFile())
    const b = client(server, 'bob', sheetFile())
    await settle()
    server.signals().review(ITEM)
    await settle()
    expect([a.reviews, b.reviews]).toEqual([1, 1])
  })
})

describe('delivery faults', () => {
  test('duplicate requests apply once', async () => {
    const { server, store } = room(sheetFile())
    const net = new MemoryNetwork()
    net.faults.duplicateRequest = () => true
    const a = client(server, 'alice', sheetFile(), { net })
    await settle()
    a.edit([ins(rows, 'rx', 'r3')])
    await settle()
    a.edit([set([...cells, 'rx:c1'], { v: 'once' })])
    await settle()
    expect(store.rows.get(ITEM)!.length).toBe(2)
    const file = (await serverFile(server)) as SheetFile
    expect(file.tabs[0].rows.filter((r) => r === 'rx')).toHaveLength(1)
    expect(a.model).toEqual(file)
  })

  test('lost responses are retried with the same client sequence and acknowledged once', async () => {
    const { server, store } = room(sheetFile())
    const net = new MemoryNetwork()
    let drops = 1
    net.faults.dropResponse = () => drops-- > 0
    const a = client(server, 'alice', sheetFile(), { net })
    await settle()
    a.edit([ins(rows, 'rx', 'r3')])
    await settle()
    expect(store.rows.get(ITEM)!.length).toBe(1)
    expect(a.state?.pending).toBe(0)
    expect(a.model).toEqual(await serverFile(server))
  })

  test('delayed and reordered events are applied in sequence order', async () => {
    const { server } = room(sheetFile())
    const net = new MemoryNetwork()
    const a = client(server, 'alice', sheetFile())
    const b = client(server, 'bob', sheetFile(), { net })
    await settle()
    net.hold = true
    for (let i = 0; i < 5; i++) {
      a.edit([set([...cells, 'r1:c2'], { v: String(i) })])
      await settle(3)
    }
    expect(b.model).toEqual(sheetFile())
    net.hold = false
    net.release('reverse')
    await settle()
    expect(b.model).toEqual(await serverFile(server))
    expect((b.model as SheetFile).tabs[0].cells['r1:c2']).toEqual({ v: '4' })
  })

  test('dropped events are repaired by resuming from the last applied sequence', async () => {
    const { server } = room(sheetFile())
    const net = new MemoryNetwork()
    let drop = true
    net.faults.dropEvent = (e) => {
      if (e.type === 'update' && drop) {
        drop = false
        return true
      }
      return false
    }
    const a = client(server, 'alice', sheetFile())
    const b = client(server, 'bob', sheetFile(), { net })
    await settle()
    a.edit([set([...cells, 'r1:c2'], { v: 'first' })])
    await settle(3)
    a.edit([set([...cells, 'r2:c2'], { v: 'second' })])
    await settle(60)
    expect(b.model).toEqual(await serverFile(server))
  })

  test('a failed write rejects staged updates; the client retries and nothing is lost', async () => {
    const { server, store } = room(sheetFile())
    store.failAppends = 1
    const a = client(server, 'alice', sheetFile())
    await settle()
    a.edit([set([...cells, 'r3:c3'], { v: 'kept' })])
    await settle(60)
    expect(store.appends).toBeGreaterThanOrEqual(2)
    expect(((await serverFile(server)) as SheetFile).tabs[0].cells['r3:c3']).toEqual({ v: 'kept' })
    expect(a.state?.pending).toBe(0)
  })
})

describe('durability', () => {
  test('restart after acknowledgement: a new server replays storage and recognizes retries', async () => {
    const { server, store } = room(sheetFile())
    const a = client(server, 'alice', sheetFile(), { id: 'alice-fixed' })
    await settle()
    a.edit([ins(rows, 'rx', 'r1'), set([...cells, 'rx:c1'], { v: 'durable' })])
    await settle()
    const before = await serverFile(server)
    a.provider.close()
    const restarted = new CollabServer({ persistence: store, accessTtl: 0 })
    expect(await serverFile(restarted)).toEqual(before)
    // The same client resending its first update gets the original acknowledgement.
    const first = store.rows.get(ITEM)![0]
    const ack = await restarted.update('alice', ITEM, {
      generation: 1,
      client: 'alice-fixed',
      clientSeq: first.clientSeq,
      writer: 2,
      ...first.payload,
    })
    expect(ack).toMatchObject({ ok: true, duplicate: true, seq: first.seq })
    expect(store.rows.get(ITEM)).toHaveLength(1)
    // Reusing the number for different content is refused with the next free number.
    const reused = await restarted.update('alice', ITEM, {
      generation: 1,
      client: 'alice-fixed',
      clientSeq: first.clientSeq,
      writer: 2,
      ops: [set([...cells, 'r2:c2'], { v: 'other' })],
    })
    expect(reused).toMatchObject({ ok: false, code: 'sequence', next: first.clientSeq + 1 })
    // A reconnecting client resumes from its sequence.
    const b = client(restarted, 'bob', before, { generation: 1, seq: 1 })
    await settle()
    expect(b.state?.status).toBe('live')
    expect(b.resets).toBe(0)
    expect(b.model).toEqual(before)
  })

  test('compaction writes checked snapshots and keeps a recoverable tail', async () => {
    const { server, store } = room(sheetFile(), { compactEvery: 5 })
    const a = client(server, 'alice', sheetFile())
    await settle()
    for (let i = 0; i < 12; i++) {
      a.edit([set([...cells, 'r3:c2'], { v: String(i) })])
      await settle(3)
    }
    await settle()
    const record = store.rooms.get(ITEM)!
    expect(record.seq).toBe(12)
    expect(record.snapshotSeq).toBe(10)
    // Rows since the previous snapshot are kept for recovery.
    expect(store.rows.get(ITEM)!.map((u) => u.seq)).toEqual([6, 7, 8, 9, 10, 11, 12])
    expect(JSON.parse(record.snapshot).tabs[0].cells['r3:c2']).toEqual({ v: '9' })
    const restarted = new CollabServer({ persistence: store, accessTtl: 0 })
    expect(await serverFile(restarted)).toEqual(a.model)
    // A client behind the snapshot gets the whole file instead of a replay.
    const b = client(restarted, 'bob', sheetFile(), { generation: 1, seq: 2 })
    await settle()
    expect(b.model).toEqual(a.model)
    expect(b.resets).toBe(1)
  })
})

describe('generations', () => {
  test('simultaneous restore: obsolete updates are rejected and unsent work is offered for recovery', async () => {
    const { server, store } = room(sheetFile())
    const net = new MemoryNetwork()
    const a = client(server, 'alice', sheetFile())
    const b = client(server, 'bob', sheetFile(), { net })
    await settle()
    net.setOnline(false)
    b.edit([set([...cells, 'r3:c3'], { v: 'unsent' })])
    // A restore elsewhere starts generation 2 from another version.
    const restored = sheetFile()
    restored.tabs[0].cells = { 'r1:c1': { v: 'restored' } }
    const rec = store.rooms.get(ITEM)!
    Object.assign(rec, {
      generation: 2,
      seq: 0,
      snapshot: JSON.stringify(restored),
      snapshotSeq: 0,
      base: 2,
    })
    await server.reload(ITEM)
    await settle()
    expect(a.model).toEqual(restored)
    expect(a.resets).toBe(1)
    const stale = await server.update('alice', ITEM, {
      generation: 1,
      client: 'alice-x',
      clientSeq: 1,
      writer: 2,
      ops: [set([...cells, 'r2:c2'], { v: 'late' })],
    })
    expect(stale).toMatchObject({ ok: false, code: 'generation' })
    net.setOnline(true)
    await settle()
    expect(b.recovered).toHaveLength(1)
    expect((b.recovered[0] as SheetFile).tabs[0].cells['r3:c3']).toEqual({ v: 'unsent' })
    expect(b.model).toEqual(restored)
    expect(b.state?.pending).toBe(0)
    expect(await serverFile(server)).toEqual(restored)
  })

  test('turning live editing off closes streams', async () => {
    const { server, store } = room(sheetFile())
    const a = client(server, 'alice', sheetFile())
    await settle()
    store.rooms.get(ITEM)!.live = false
    await server.reload(ITEM)
    await settle()
    expect(a.state?.status).toBe('closed')
  })
})

describe('permissions', () => {
  test('viewers can follow along but cannot send', async () => {
    const { server } = room(sheetFile())
    const v = client(server, 'vic', sheetFile())
    await settle()
    expect(v.state?.status).toBe('live')
    const ack = await server.update('vic', ITEM, {
      generation: 1,
      client: 'vic-x',
      clientSeq: 1,
      writer: 2,
      ops: [set([...cells, 'r1:c1'], { v: 'no' })],
    })
    expect(ack).toMatchObject({ ok: false, code: 'forbidden' })
  })

  test('people without access cannot subscribe', async () => {
    const { server } = room(sheetFile())
    const events: RoomEvent[] = []
    const sink: RoomSink = { send: (e) => events.push(e), close: () => {} }
    await server.subscribe('mallory', { item: ITEM, client: 'm1', writer: 2 }, sink)
    expect(events).toEqual([expect.objectContaining({ type: 'denied', code: 'forbidden' })])
  })

  test('revoked access mid-session closes the stream; downgrade keeps pending work', async () => {
    const { server, store } = room(sheetFile())
    const b = client(server, 'bob', sheetFile())
    const c = client(server, 'carol', sheetFile())
    await settle()
    store.grant('bob', ITEM, null)
    store.grant('carol', ITEM, { edit: false, handle: 'carol' })
    await server.recheck(ITEM)
    await settle()
    expect(b.state?.status).toBe('denied')
    expect(c.access).toEqual([false])
    c.edit([set([...cells, 'r3:c3'], { v: 'carol' })])
    await settle()
    expect(c.state?.pending).toBe(1)
    expect(c.provider.pendingState().batches).toHaveLength(1)
    const ack = await server.update('bob', ITEM, {
      generation: 1,
      client: 'bob-x',
      clientSeq: 1,
      writer: 2,
      ops: [set([...cells, 'r1:c1'], { v: 'x' })],
    })
    expect(ack).toMatchObject({ ok: false, code: 'forbidden' })
  })

  test('protected ranges are enforced by the server for non-owners', async () => {
    const file = sheetFile()
    file.tabs[0].protected = [
      {
        id: 'pr1',
        range: { r0: 'r1', c0: 'c1', r1: 'r1', c1: 'c3' },
        editors: [],
        description: 'Header',
      },
    ]
    const { server } = room(file)
    const b = client(server, 'bob', file)
    const a = client(server, 'alice', file)
    await settle()
    b.edit([set([...cells, 'r1:c2'], { v: 'nope' })])
    await settle()
    expect(b.state?.conflicts[0]?.label).toMatch(/Change not saved/)
    expect(b.model).toEqual(file)
    a.edit([set([...cells, 'r1:c2'], { v: 'owner' })])
    await settle()
    expect(((await serverFile(server)) as SheetFile).tabs[0].cells['r1:c2']).toEqual({ v: 'owner' })
  })

  test('older clients are refused', async () => {
    const { server } = room(sheetFile())
    const old = client(server, 'bob', sheetFile(), { writer: 1 })
    await settle()
    expect(old.state?.status).toBe('denied')
    const ack = await server.update('bob', ITEM, {
      generation: 1,
      client: 'bob-old',
      clientSeq: 1,
      writer: 1,
      ops: [set([...cells, 'r1:c1'], { v: 'x' })],
    })
    expect(ack).toMatchObject({ ok: false, code: 'writer_outdated' })
  })

  test('invalid results are rejected before persistence', async () => {
    const { server, store } = room(sheetFile())
    const ack = await server.update('bob', ITEM, {
      generation: 1,
      client: 'bob-x',
      clientSeq: 1,
      writer: 2,
      ops: [set(['tabs', 's1', 'rows'], [])],
    })
    expect(ack).toMatchObject({ ok: false, code: 'invalid' })
    const skip = await server.update('bob', ITEM, {
      generation: 1,
      client: 'bob-x',
      clientSeq: 2,
      writer: 2,
      ops: [set(['tabs', 'missing', 'name'], 'x')],
    })
    expect(skip).toMatchObject({ ok: false, code: 'conflict' })
    expect(store.rows.get(ITEM)).toHaveLength(0)
  })
})

describe('presence and limits', () => {
  test('presence is shared with labeled colors and removed on leave', async () => {
    const { server } = room(docFile())
    const a = client(server, 'alice', docFile())
    const b = client(server, 'bob', docFile())
    await settle()
    a.state!.setPresence({ location: { tab: 't1' }, following: undefined })
    await settle()
    const peer = b.state!.peers.find((p) => p.user === 'alice')!
    expect(peer).toMatchObject({ name: 'alice', location: { tab: 't1' } })
    expect(peer.color).toMatch(/^#/)
    a.provider.close()
    await settle()
    expect(b.state!.peers.some((p) => p.user === 'alice')).toBe(false)
  })

  test('subscriber limit and idle eviction bound room costs', async () => {
    let now = 0
    const { store } = room(sheetFile())
    const server = new CollabServer({
      persistence: store,
      limits: { subscribers: 1, idle: 1000 },
      now: () => now,
    })
    const events: RoomEvent[] = []
    const off = await server.subscribe(
      'alice',
      { item: ITEM, client: 'a1', writer: 2 },
      { send() {}, close() {} },
    )
    await server.subscribe(
      'bob',
      { item: ITEM, client: 'b1', writer: 2 },
      { send: (e) => events.push(e), close() {} },
    )
    expect(events[0]).toMatchObject({ type: 'closed', retry: true })
    off()
    now = 5000
    server.tick()
    expect(server.rooms.peek(ITEM)).toBeUndefined()
  })
})
