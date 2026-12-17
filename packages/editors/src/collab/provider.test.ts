// Live provider against a scripted transport: connection lifecycle, sending and acknowledging
// structured batches, rebasing remote updates, gap repair, every acknowledgement code, Docs text
// channels, conflicts, and the pending-state journal.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { applyOps, getPath, set, type Op } from '../model/ops'
import type { NativeFile } from '../model/v2'
import type { LiveSession, Peer } from '../session/types'
import { connectLive, LiveError, type ConnectOptions, type PendingState } from './provider'
import {
  docFile,
  flushMicrotasks,
  manualClock,
  richDoc,
  scriptedTransport,
  sheetFile,
  typeAt,
  textOf,
} from './live.test-utils'
import type { RoomEvent, UpdateEvent } from './transport'

const hello = (over: Partial<Extract<RoomEvent, { type: 'hello' }>> = {}): RoomEvent => ({
  type: 'hello',
  generation: 1,
  seq: 0,
  peers: [],
  edit: true,
  checkpoint: 0,
  ...over,
})

const update = (seq: number, over: Partial<UpdateEvent> = {}): UpdateEvent => ({
  type: 'update',
  generation: 1,
  seq,
  user: 'u2',
  client: 'other',
  clientSeq: seq,
  ...over,
})

const peer = (client: string, extra: Partial<Peer> = {}): Peer => ({
  client,
  user: client,
  name: client,
  color: '#5b9cff',
  ...extra,
})

function setup(opts: Partial<ConnectOptions> = {}, file: NativeFile = sheetFile()) {
  const net = scriptedTransport()
  const time = manualClock()
  const log = {
    state: null as LiveSession | null,
    remote: [] as Op[][],
    resets: [] as { file: NativeFile; seq: number }[],
    recovery: [] as { local: NativeFile; reason: string }[],
    access: [] as boolean[],
    checkpoints: [] as [number, number][],
    reviews: 0,
    pending: [] as number[],
  }
  let model = file
  const p = connectLive({
    item: 'f1',
    kind: file.kind,
    client: 'me',
    user: { id: 'u1', handle: 'u1' },
    base: file,
    head: 1,
    transport: net.transport,
    clock: time.clock,
    random: () => 0.5,
    backoff: { base: 100, max: 1000 },
    timing: { watchdog: 5000, gap: 200 },
    onRemote: (ops) => {
      log.remote.push(ops)
      model = applyOps(model, ops).root
    },
    onState: (s) => (log.state = s),
    onReset: (f, seq) => {
      log.resets.push({ file: f, seq })
      model = f
    },
    onRecovery: (local, reason) => log.recovery.push({ local, reason }),
    onAccess: (e) => log.access.push(e),
    onCheckpoint: (h, s) => log.checkpoints.push([h, s]),
    onReview: () => log.reviews++,
    onPending: (n) => log.pending.push(n),
    ...opts,
  })
  /** Apply a local edit the way a session does. */
  const edit = (ops: Op[]) => {
    model = applyOps(model, ops).root
    p.send(ops)
  }
  return { p, net, time, log, edit, model: () => model }
}

/** Connect and go live at generation 1, sequence `seq`. */
async function live(opts: Partial<ConnectOptions> = {}, file?: NativeFile, seq = 0) {
  const s = setup(opts, file)
  s.net.emit(hello({ seq }))
  await flushMicrotasks()
  return s
}

const cell = (v: string) => set(['tabs', 's1', 'cells', 'b'], { v })

describe('connection lifecycle', () => {
  test('subscribes, goes live on hello and reports peers and presence', async () => {
    const s = setup()
    expect(s.net.stream.params).toEqual({
      item: 'f1',
      client: 'me',
      since: undefined,
      generation: undefined,
      writer: expect.any(Number),
    })
    expect(s.p.session().status).toBe('connecting')
    expect(s.p.session().textExtension).toBeUndefined()
    s.p.session().setPresence({ location: { tab: 's1' } })
    s.net.emit(hello({ peers: [peer('me'), peer('p2')] }))
    await flushMicrotasks()
    expect(s.log.state?.status).toBe('live')
    expect(s.log.state?.peers.map((x) => x.client)).toEqual(['p2'])
    // Presence set before connecting is sent again once live.
    expect(s.net.presence.at(-1)).toMatchObject({ client: 'me', location: { tab: 's1' } })

    s.net.emit({ type: 'presence', peer: peer('p3') })
    s.net.emit({ type: 'presence', peer: peer('me') })
    await flushMicrotasks()
    expect(s.log.state?.peers.map((x) => x.client)).toEqual(['p2', 'p3'])
    s.net.emit({ type: 'leave', client: 'p2' })
    s.net.emit({ type: 'ping' })
    await flushMicrotasks()
    expect(s.log.state?.peers.map((x) => x.client)).toEqual(['p3'])
  })

  test('the first hello with a different file replaces the model', async () => {
    const s = setup()
    const server = applyOps(sheetFile(), [cell('server')]).root
    s.net.emit(hello({ seq: 4, file: server }))
    await flushMicrotasks()
    expect(s.log.resets).toEqual([{ file: server, seq: 4 }])
    expect(s.p.session().seq).toBe(4)
    // Reconnects resume from the applied sequence.
    s.p.reconnect()
    expect(s.net.stream.params).toMatchObject({ since: 4, generation: 1 })
    // A hello with an identical file does not reset.
    s.net.emit(hello({ seq: 4, file: server }))
    await flushMicrotasks()
    expect(s.log.resets).toHaveLength(1)
  })

  test('starts offline when the device has no connection, connects when it returns', async () => {
    const net = scriptedTransport()
    net.setOnline(false, false)
    const s = setup({ transport: net.transport })
    await flushMicrotasks()
    expect(net.streams).toHaveLength(0)
    expect(s.log.state?.status).toBe('offline')
    await expect(s.p.flush()).rejects.toMatchObject({ status: 'offline' })
    net.setOnline(true)
    expect(net.streams).toHaveLength(1)
    await flushMicrotasks()
    expect(s.log.state?.status).toBe('reconnecting')
  })

  test('going offline closes the stream; pending flushes are rejected', async () => {
    const s = await live()
    s.edit([cell('x')])
    // The batch is in flight; flush waits for it.
    const waiting = s.p.flush()
    s.net.setOnline(false)
    expect(s.net.stream.closed).toBe(true)
    await expect(waiting).rejects.toBeInstanceOf(LiveError)
    await expect(waiting).rejects.toThrow(/Offline/)
    // Back online: reconnect at once (again while still reconnecting), but not once live.
    s.net.setOnline(true)
    expect(s.net.streams).toHaveLength(2)
    s.net.setOnline(true)
    expect(s.net.streams).toHaveLength(3)
    s.net.emit(hello())
    await flushMicrotasks()
    s.net.setOnline(true)
    expect(s.net.streams).toHaveLength(3)
  })

  test('stream errors reconnect with backoff; a silent stream trips the watchdog', async () => {
    const s = await live()
    s.net.stream.handlers.error(new Error('boom'))
    await flushMicrotasks()
    expect(s.log.state?.status).toBe('reconnecting')
    expect(s.net.streams).toHaveLength(1)
    s.time.advance(50)
    // base 100 * 2^0 * (0.5 + 0.25) = 75 ms
    expect(s.net.streams).toHaveLength(1)
    s.time.advance(25)
    expect(s.net.streams).toHaveLength(2)
    s.net.emit(hello())
    await flushMicrotasks()
    expect(s.log.state?.status).toBe('live')
    // No events for the watchdog interval: the stream is replaced.
    s.time.advance(5000)
    expect(s.net.streams[1].closed).toBe(true)
    s.time.advance(100)
    expect(s.net.streams).toHaveLength(3)
  })

  test('a stream error while offline reports offline', async () => {
    const s = await live()
    s.net.setOnline(false, false)
    s.net.stream.handlers.error(new Error('down'))
    await flushMicrotasks()
    expect(s.log.state?.status).toBe('offline')
  })

  test('closed with retry reconnects; closed without retry and denied stop for good', async () => {
    const s = await live()
    s.net.emit({ type: 'closed', reason: 'restarting', retry: true })
    await flushMicrotasks()
    expect(s.log.state?.status).toBe('reconnecting')
    s.time.advance(1000)
    expect(s.net.streams).toHaveLength(2)
    s.net.emit({ type: 'closed', reason: 'live editing off' })
    await flushMicrotasks()
    expect(s.log.state?.status).toBe('closed')
    await expect(s.p.flush()).rejects.toThrow(/unavailable/)
    s.p.reconnect()
    expect(s.net.streams).toHaveLength(2)
    // Errors after stopping are ignored.
    s.net.streams[1].handlers.error(new Error('late'))
    expect(s.time.pending).toBe(0)

    const d = await live()
    d.net.emit({ type: 'denied', reason: 'gone' })
    await flushMicrotasks()
    expect(d.log.state?.status).toBe('denied')
    expect(d.log.access).toEqual([false])
    const w = await live()
    w.net.emit({ type: 'denied', reason: 'old', code: 'writer_outdated' })
    await flushMicrotasks()
    expect(w.log.state?.status).toBe('denied')
    expect(w.log.access).toEqual([])
  })

  test('access, checkpoint and review events are forwarded', async () => {
    const s = await live()
    s.net.emit({ type: 'access', edit: false })
    s.edit([cell('blocked')])
    await flushMicrotasks()
    expect(s.net.updates).toHaveLength(0)
    s.net.emit({ type: 'access', edit: true })
    await flushMicrotasks()
    expect(s.log.access).toEqual([false, true])
    expect(s.net.updates).toHaveLength(1)
    s.net.emit({ type: 'checkpoint', head: 3, seq: 9 })
    s.net.emit({ type: 'review' })
    expect(s.log.checkpoints).toEqual([[3, 9]])
    expect(s.log.reviews).toBe(1)
  })

  test('close stops timers, rejects waiters and ignores later events', async () => {
    const s = await live()
    s.edit([cell('x')])
    await flushMicrotasks()
    const waiting = s.p.flush()
    const before = s.net.watchers
    s.p.close()
    await expect(waiting).rejects.toThrow(/closed/)
    expect(s.net.watchers).toBe(before - 1)
    expect(s.net.stream.closed).toBe(true)
    s.p.close()
    s.p.send([cell('after')])
    s.net.stream.handlers.event(update(1, { ops: [cell('remote')] }))
    s.net.setOnline(false)
    // The in-flight acknowledgement arrives after closing.
    s.net.next().resolve({ ok: true, generation: 1, seq: 1 })
    await flushMicrotasks()
    expect(s.log.remote).toEqual([])
    expect(s.net.updates).toHaveLength(0)
  })

  test('the watchdog and gap timers do nothing once their stream is gone', async () => {
    const s = await live()
    s.net.emit(update(3, { ops: [cell('later')] }))
    s.p.close()
    s.time.advance(10_000)
    expect(s.net.streams).toHaveLength(1)
  })
})

describe('sending structured batches', () => {
  test('a batch is sent, acknowledged and confirmed by its own sequenced update', async () => {
    const s = await live()
    s.edit([cell('x')])
    s.edit([set(['tabs', 's1', 'cells', 'c'], { v: 'y' })])
    await flushMicrotasks()
    expect(s.log.state?.pending).toBe(1)
    const u = s.net.next()
    expect(u.req).toMatchObject({ generation: 1, client: 'me', clientSeq: 1 })
    expect(u.req.ops).toHaveLength(2)
    const flushed = s.p.flush()
    u.resolve({ ok: true, generation: 1, seq: 1 })
    await flushMicrotasks()
    // Acknowledged but not yet received: still pending; the gap timer will resubscribe if needed.
    expect(s.p.session().pending).toBe(1)
    s.net.emit(update(1, { client: 'me', clientSeq: 1, ops: u.req.ops }))
    await expect(flushed).resolves.toBe(1)
    expect(s.p.session().pending).toBe(0)
    expect(s.log.remote).toEqual([])
    expect(await s.p.flush()).toBe(1)
    expect(s.log.pending.at(-1)).toBe(0)
  })

  test('an acknowledgement carrying its event confirms immediately', async () => {
    const s = await live()
    s.edit([cell('x')])
    await flushMicrotasks()
    const u = s.net.next()
    u.resolve({
      ok: true,
      generation: 1,
      seq: 1,
      event: update(1, { client: 'me', clientSeq: 1, ops: u.req.ops }),
    })
    await flushMicrotasks()
    expect(s.p.session().pending).toBe(0)
    expect(s.p.pendingState().batches).toEqual([])
  })

  test('local ops that do not apply are not sent; doc text ops are filtered', async () => {
    const s = await live()
    s.p.send([])
    s.p.send([set(['missing', 'x'], 1)])
    await flushMicrotasks()
    expect(s.net.updates).toHaveLength(0)
    const d = await live({}, docFile())
    d.p.send([set(['tabs', 't1', 'doc'], richDoc('replaced'))])
    await flushMicrotasks()
    expect(d.net.updates).toHaveLength(0)
    d.p.send([set(['tabs', 't1', 'title'], 'Renamed')])
    await flushMicrotasks()
    expect(d.net.next().req.ops).toEqual([set(['tabs', 't1', 'title'], 'Renamed')])
  })

  test('network failures retry with the same client sequence', async () => {
    const s = await live()
    s.edit([cell('x')])
    await flushMicrotasks()
    s.net.next().reject(new Error('lost'))
    await flushMicrotasks()
    expect(s.net.updates).toHaveLength(0)
    // Edits during the retry wait start a new batch only after the first is sent.
    s.time.advance(1000)
    await flushMicrotasks()
    const retry = s.net.next()
    expect(retry.req.clientSeq).toBe(1)
    // Lost while the device went offline: status follows.
    s.net.setOnline(false, false)
    retry.reject(new Error('offline'))
    await flushMicrotasks()
    expect(s.log.state?.status).toBe('offline')
  })

  test('remote updates are rebased under pending work', async () => {
    const s = await live()
    s.edit([cell('mine')])
    await flushMicrotasks()
    const u = s.net.next()
    // A remote change elsewhere is applied around the pending batch.
    s.net.emit(update(1, { ops: [set(['tabs', 's1', 'cells', 'z'], { v: 'theirs' })] }))
    await flushMicrotasks()
    expect(s.log.remote).toHaveLength(1)
    expect(getPath(s.model(), ['tabs', 's1', 'cells', 'z'])).toEqual({ v: 'theirs' })
    expect(getPath(s.model(), ['tabs', 's1', 'cells', 'b'])).toEqual({ v: 'mine' })
    // A competing remote value for the same cell becomes a conflict.
    s.net.emit(update(2, { ops: [cell('competing')] }))
    await flushMicrotasks()
    const c = s.log.state!.conflicts
    expect(c).toHaveLength(1)
    expect(c[0]).toMatchObject({ mine: { v: 'mine' }, theirs: { v: 'competing' } })
    expect(c[0]).not.toHaveProperty('resolve')
    u.resolve({ ok: true, generation: 1, seq: 3 })
    s.net.emit(update(3, { client: 'me', clientSeq: 1, ops: u.req.ops }))
    await flushMicrotasks()
    // Choosing theirs sends the competing value back.
    s.p.session().resolveConflict(c[0].id, 'theirs')
    await flushMicrotasks()
    expect(s.log.state!.conflicts).toEqual([])
    expect(getPath(s.model(), ['tabs', 's1', 'cells', 'b'])).toEqual({ v: 'competing' })
    expect(s.net.next().req.ops).toEqual([cell('competing')])
    // Unknown conflicts are ignored.
    s.p.session().resolveConflict('nope', 'mine')
  })

  test('resolving with mine keeps the current value without sending', async () => {
    const s = await live()
    s.edit([cell('mine')])
    await flushMicrotasks()
    s.net.emit(update(1, { ops: [cell('theirs')] }))
    await flushMicrotasks()
    const [c] = s.log.state!.conflicts
    s.p.session().resolveConflict(c.id, 'mine')
    await flushMicrotasks()
    expect(s.log.state!.conflicts).toEqual([])
    expect(s.net.updates).toHaveLength(1)
  })

  test('remote updates with no pending work are emitted; stale ones are ignored', async () => {
    const s = await live({}, undefined, 0)
    s.net.emit(update(1, { ops: [cell('r1')] }))
    s.net.emit(update(1, { ops: [cell('dup')] }))
    s.net.emit(update(2, { generation: 9, ops: [cell('old generation')] }))
    // A text-less, op-less update just advances the sequence.
    s.net.emit(update(2))
    await flushMicrotasks()
    expect(s.log.remote).toEqual([[cell('r1')]])
    expect(s.p.session().seq).toBe(2)
  })

  test('out-of-order updates are buffered until the gap closes', async () => {
    const s = await live()
    s.net.emit(update(3, { ops: [cell('three')] }))
    s.net.emit(update(2, { ops: [cell('two')] }))
    await flushMicrotasks()
    expect(s.log.remote).toEqual([])
    s.net.emit(update(1, { ops: [cell('one')] }))
    await flushMicrotasks()
    expect(s.log.remote.map((o) => (o[0] as { v: { v: string } }).v.v)).toEqual(['one', 'two', 'three'])
    expect(s.p.session().seq).toBe(3)
    // A gap that never fills resubscribes from the last applied sequence.
    s.net.emit(update(5, { ops: [cell('five')] }))
    s.time.advance(200)
    expect(s.net.streams).toHaveLength(2)
    expect(s.net.stream.params.since).toBe(3)
  })

  test('an acknowledgement ahead of the stream arms gap repair', async () => {
    const s = await live()
    s.edit([cell('x')])
    await flushMicrotasks()
    s.net.next().resolve({ ok: true, generation: 1, seq: 2 })
    await flushMicrotasks()
    // Nothing buffered: the gap timer expires quietly.
    s.time.advance(200)
    expect(s.net.streams).toHaveLength(1)
  })

  test('a remote deletion of something edited locally offers to restore it', async () => {
    const s = await live()
    s.edit([set(['tabs', 's1', 'cells', 'a', 'v'], 'edited')])
    await flushMicrotasks()
    const u = s.net.next()
    // Another person removed the cell this batch edits.
    s.net.emit(update(1, { ops: [set(['tabs', 's1', 'cells', 'a'])] }))
    await flushMicrotasks()
    // Both the competing value and the edit that no longer applies are reported.
    expect(s.log.state!.conflicts.map((c) => c.label)).toEqual([
      'You and someone else changed this',
      'Your change could not be applied',
    ])
    // The batch that lost all its ops is dropped once its acknowledgement settles.
    u.resolve({ ok: true, generation: 1, seq: 2 })
    s.net.emit(update(2, { client: 'me', clientSeq: 1, ops: [] }))
    await flushMicrotasks()
    expect(s.p.session().pending).toBe(0)
  })

  test('batches merge until sent and split at the batch limit', async () => {
    const s = await live()
    s.net.emit({ type: 'access', edit: false })
    const many = Array.from({ length: 1999 }, (_, i) => set(['tabs', 's1', 'cells', 'k' + i], { v: i }))
    s.edit(many)
    s.edit([cell('a'), cell('b')])
    await flushMicrotasks()
    expect(s.p.pendingState().batches.map((b) => b.ops.length)).toEqual([1999, 2])
  })
})

describe('acknowledgement codes for batches', () => {
  test('generation: resubscribe; sequence: take a new client sequence', async () => {
    const s = await live()
    s.edit([cell('x')])
    await flushMicrotasks()
    s.net.next().resolve({ ok: false, code: 'generation', message: 'restored' })
    await flushMicrotasks()
    expect(s.net.streams).toHaveLength(2)
    expect(s.net.stream.params).toMatchObject({ since: 0, generation: 1 })
    s.net.emit(hello())
    await flushMicrotasks()
    s.net.next().resolve({ ok: false, code: 'sequence', message: 'used', next: 7 })
    await flushMicrotasks()
    expect(s.net.next().req.clientSeq).toBe(7)
    s.edit([cell('y')])
  })

  test('sequence without a hint keeps counting', async () => {
    const s = await live()
    s.edit([cell('x')])
    await flushMicrotasks()
    s.net.next().resolve({ ok: false, code: 'sequence', message: 'used' })
    await flushMicrotasks()
    expect(s.net.next().req.clientSeq).toBe(2)
  })

  test('conflict: wait for the newer sequence, then give up after three tries', async () => {
    const s = await live()
    s.edit([cell('x')])
    await flushMicrotasks()
    s.net.next().resolve({ ok: false, code: 'conflict', message: 'newer', seq: 1 })
    await flushMicrotasks()
    // Waits for sequence 1 before resending.
    expect(s.net.updates).toHaveLength(0)
    s.net.emit(update(1, { ops: [set(['tabs', 's1', 'name'], 'Renamed')] }))
    await flushMicrotasks()
    for (const next of [2, 3]) {
      s.net.next().resolve({ ok: false, code: 'conflict', message: 'newer', seq: next })
      await flushMicrotasks()
      s.net.emit(update(next, { ops: [set(['tabs', 's1', 'name'], 'R' + next)] }))
      await flushMicrotasks()
    }
    s.net.next().resolve({ ok: false, code: 'conflict', message: 'still newer', seq: 9 })
    await flushMicrotasks()
    const [c] = s.log.state!.conflicts
    expect(c.label).toBe('Change not saved: still newer')
    expect(getPath(s.model(), ['tabs', 's1', 'cells', 'b'])).toBeUndefined()
    expect(s.p.session().pending).toBe(0)
  })

  test('invalid: the batch is dropped and later batches rebuilt on the confirmed model', async () => {
    const s = await live()
    s.edit([cell('first')])
    await flushMicrotasks()
    const u = s.net.next()
    s.edit([
      set(['tabs', 's1', 'cells', 'b', 'v'], 'second'),
      set(['tabs', 's1', 'cells', 'c'], { v: 3 }),
    ])
    u.resolve({ ok: false, code: 'invalid', message: 'bad' })
    await flushMicrotasks()
    // The second batch edited the rejected cell (skipped now); its other op is kept and sent.
    expect(getPath(s.model(), ['tabs', 's1', 'cells', 'b'])).toBeUndefined()
    expect(getPath(s.model(), ['tabs', 's1', 'cells', 'c'])).toEqual({ v: 3 })
    expect(s.net.next().req.ops).toEqual([set(['tabs', 's1', 'cells', 'c'], { v: 3 })])
    expect(s.log.state!.conflicts[0].label).toBe('Change not saved: bad')
  })

  test('forbidden makes the session read-only; writer_outdated denies', async () => {
    const s = await live()
    s.edit([cell('x')])
    await flushMicrotasks()
    s.net.next().resolve({ ok: false, code: 'forbidden', message: 'no' })
    await flushMicrotasks()
    expect(s.log.access).toEqual([false])
    expect(s.net.updates).toHaveLength(0)
    const w = await live()
    w.edit([cell('x')])
    await flushMicrotasks()
    w.net.next().resolve({ ok: false, code: 'writer_outdated', message: 'update the app' })
    await flushMicrotasks()
    expect(w.log.state?.status).toBe('denied')
  })

  test('busy and unavailable retry later with backoff', async () => {
    const s = await live()
    s.edit([cell('x')])
    await flushMicrotasks()
    s.net.next().resolve({ ok: false, code: 'busy', message: 'later' })
    await flushMicrotasks()
    expect(s.net.updates).toHaveLength(0)
    // A remote update does not bypass the retry timer.
    s.net.emit(update(1, { ops: [set(['tabs', 's1', 'name'], 'n')] }))
    await flushMicrotasks()
    expect(s.net.updates).toHaveLength(0)
    s.time.advance(1000)
    await flushMicrotasks()
    expect(s.net.next().req.clientSeq).toBe(1)
  })

  test('an acknowledgement for an earlier generation is ignored', async () => {
    const s = await live()
    s.edit([cell('x')])
    await flushMicrotasks()
    const u = s.net.next()
    s.net.emit({ type: 'reset', generation: 2, seq: 10, file: sheetFile() })
    await flushMicrotasks()
    expect(s.log.recovery).toHaveLength(1)
    expect(s.log.recovery[0].reason).toBe('reset')
    u.resolve({ ok: true, generation: 1, seq: 1 })
    await flushMicrotasks()
    expect(s.net.updates).toHaveLength(0)
    expect(s.p.session().seq).toBe(10)
  })
})

describe('generations and full replacements', () => {
  test('hello for a new generation restarts from its file; without a file it is kept', async () => {
    const s = setup({ generation: 1, seq: 5 })
    expect(s.net.stream.params).toMatchObject({ since: 5, generation: 1 })
    s.net.emit(hello({ generation: 2, seq: 1 }))
    await flushMicrotasks()
    expect(s.log.resets).toEqual([])
    const restored = applyOps(sheetFile(), [cell('restored')]).root
    s.net.emit(hello({ generation: 3, seq: 2, file: restored }))
    await flushMicrotasks()
    // generation was adopted from the previous hello, so this is a restart without local work.
    expect(s.log.resets).toEqual([{ file: restored, seq: 2 }])
    expect(s.log.recovery).toEqual([])
  })

  test('a full replacement with pending work keeps it on top and reports conflicts', async () => {
    const s = setup({ generation: 1, seq: 2 })
    s.edit([cell('mine')])
    const server = applyOps(sheetFile(), [cell('server'), set(['tabs', 's1', 'name'], 'Server')]).root
    s.net.emit(hello({ seq: 9, file: server }))
    await flushMicrotasks()
    expect(s.log.resets[0].seq).toBe(9)
    expect(getPath(s.model(), ['tabs', 's1', 'cells', 'b'])).toEqual({ v: 'mine' })
    expect(getPath(s.model(), ['tabs', 's1', 'name'])).toBe('Server')
    expect(s.log.state!.conflicts).toHaveLength(1)
    // The same conflict reported again replaces the earlier entry.
    s.net.emit(hello({ seq: 9, file: server }))
    await flushMicrotasks()
    expect(s.log.state!.conflicts).toHaveLength(1)
  })
})

describe('resume from the journal', () => {
  test('journaled batches are resent with their original client sequence', async () => {
    const base = sheetFile()
    const ops = [cell('journaled')]
    const r = applyOps(base, ops)
    const resume: PendingState = {
      client: 'old-tab',
      generation: 1,
      seq: 3,
      nextClientSeq: 5,
      batches: [{ ops, inverse: r.inverse, client: 'old-tab', clientSeq: 4 }],
      text: [],
    }
    const s = setup({ base: r.root, resume })
    expect(s.net.stream.params).toMatchObject({ since: 3, generation: 1 })
    s.net.emit(hello({ seq: 3 }))
    await flushMicrotasks()
    const u = s.net.next()
    expect(u.req).toMatchObject({ client: 'old-tab', clientSeq: 4 })
    // A new edit from this tab starts at 1 (a different client).
    u.resolve({ ok: true, generation: 1, seq: 4 })
    s.net.emit(update(4, { client: 'old-tab', clientSeq: 4, ops }))
    await flushMicrotasks()
    expect(s.p.session().pending).toBe(0)
    expect(s.log.remote).toEqual([])
    s.edit([cell('new')])
    await flushMicrotasks()
    expect(s.net.next().req).toMatchObject({ client: 'me', clientSeq: 1 })
  })

  test('the same client continues its sequence; empty batches are skipped', async () => {
    const resume: PendingState = {
      client: 'me',
      generation: 1,
      seq: 0,
      nextClientSeq: 8,
      batches: [{ ops: [], inverse: [] }],
      text: [{ tab: 't1', base: { type: 'nope' } as never, steps: [] }],
    }
    const s = setup({ resume })
    s.net.emit(hello())
    await flushMicrotasks()
    expect(s.net.updates).toHaveLength(0)
    s.edit([cell('x')])
    await flushMicrotasks()
    expect(s.net.next().req.clientSeq).toBe(8)
  })
})

describe('Docs text', () => {
  const base = richDoc('Hello')
  const typed = typeAt(base, 6, '!')

  function resumeText(): PendingState {
    return {
      client: 'me',
      generation: 1,
      seq: 0,
      nextClientSeq: 1,
      batches: [],
      text: [{ tab: 't1', base, steps: typed }],
    }
  }

  test('remote text updates apply to detached tabs', async () => {
    const s = await live({}, docFile())
    expect(typeof s.p.session().textExtension).toBe('function')
    const ext = s.p.session().textExtension!('t1')
    expect(s.p.session().textExtension!('t1')).toBe(ext)
    s.net.emit(update(1, { text: { tab: 't1', version: 0, steps: typeAt(base, 1, '>') } }))
    await flushMicrotasks()
    expect(textOf(getPath(s.model(), ['tabs', 't1', 'doc']))).toBe('>Hello')
    // Text for a tab with no stored document is ignored.
    s.net.emit(update(2, { text: { tab: 'gone', version: 1, steps: typed } }))
    await flushMicrotasks()
    expect(s.log.remote).toHaveLength(1)
  })

  test('steps that do not fit the schema force a full resynchronization', async () => {
    const s = await live({}, docFile())
    s.net.emit(update(1, { text: { tab: 't1', version: 0, steps: [{ stepType: 'bogus' }] } }))
    await flushMicrotasks()
    expect(s.net.streams).toHaveLength(2)
    expect(s.net.stream.params.since).toBeUndefined()
  })

  test('journaled text is sent, acknowledged and confirmed', async () => {
    const s = setup({ resume: resumeText() }, docFile('Hello!'))
    expect(s.p.session().pending).toBe(1)
    const [journal] = s.p.pendingState().text
    expect(journal.steps).toEqual(typed)
    expect(textOf(journal.base)).toBe('Hello')
    s.net.emit(hello())
    await flushMicrotasks()
    const u = s.net.next()
    expect(u.req.text).toEqual({ tab: 't1', version: 0, steps: typed })
    u.resolve({ ok: true, generation: 1, seq: 1 })
    await flushMicrotasks()
    // Nothing more is sent until the acknowledged update arrives.
    expect(s.net.updates).toHaveLength(0)
    s.net.emit(update(1, { client: 'me', clientSeq: 1, text: { tab: 't1', version: 0, steps: typed } }))
    await flushMicrotasks()
    expect(s.p.session().pending).toBe(0)
    expect(s.p.pendingState().text).toEqual([])
  })

  test('an acknowledgement with its event confirms text immediately', async () => {
    const s = setup({ resume: resumeText() }, docFile('Hello!'))
    s.net.emit(hello())
    await flushMicrotasks()
    const u = s.net.next()
    u.resolve({
      ok: true,
      generation: 1,
      seq: 1,
      event: update(1, { client: 'me', clientSeq: 1, text: u.req.text }),
    })
    await flushMicrotasks()
    expect(s.p.session().pending).toBe(0)
  })

  test('stale text waits for the newer update, rebases and is sent again', async () => {
    const s = setup({ resume: resumeText() }, docFile('Hello!'))
    s.net.emit(hello())
    await flushMicrotasks()
    s.net.next().resolve({ ok: false, code: 'stale', message: 'newer', seq: 1 })
    await flushMicrotasks()
    expect(s.net.updates).toHaveLength(0)
    s.net.emit(update(1, { text: { tab: 't1', version: 0, steps: typeAt(base, 1, '>') } }))
    await flushMicrotasks()
    expect(textOf(getPath(s.model(), ['tabs', 't1', 'doc']))).toBe('>Hello!')
    const again = s.net.next()
    expect(again.req.text!.version).toBe(1)
    // Stale without a sequence waits for the next one.
    again.resolve({ ok: false, code: 'stale', message: 'newer' })
    await flushMicrotasks()
    expect(s.net.updates).toHaveLength(0)
  })

  test('a used client sequence moves text to the next free one', async () => {
    const s = setup({ resume: resumeText() }, docFile('Hello!'))
    s.net.emit(hello())
    await flushMicrotasks()
    s.net.next().resolve({ ok: false, code: 'sequence', message: 'used', next: 5 })
    await flushMicrotasks()
    const seqd = s.net.next()
    expect(seqd.req.clientSeq).toBe(5)
    seqd.resolve({ ok: false, code: 'sequence', message: 'used' })
    await flushMicrotasks()
    expect(s.net.next().req.clientSeq).toBe(6)
  })

  test('text generation rejection resubscribes; forbidden makes it read-only', async () => {
    const s = setup({ resume: resumeText() }, docFile('Hello!'))
    s.net.emit(hello())
    await flushMicrotasks()
    s.net.next().resolve({ ok: false, code: 'generation', message: 'restored' })
    await flushMicrotasks()
    expect(s.net.streams).toHaveLength(2)
    s.net.emit(hello())
    await flushMicrotasks()
    s.net.next().resolve({ ok: false, code: 'forbidden', message: 'no' })
    await flushMicrotasks()
    expect(s.log.access).toEqual([false])
    const w = setup({ resume: resumeText() }, docFile('Hello!'))
    w.net.emit(hello())
    await flushMicrotasks()
    w.net.next().resolve({ ok: false, code: 'writer_outdated', message: 'old' })
    await flushMicrotasks()
    expect(w.log.state?.status).toBe('denied')
  })

  test('rejected text returns the tab to the shared text and offers a recovery copy', async () => {
    const s = setup({ resume: resumeText() }, docFile('Hello!'))
    s.net.emit(hello())
    await flushMicrotasks()
    s.net.next().resolve({ ok: false, code: 'invalid', message: 'too odd' })
    await flushMicrotasks()
    expect(s.log.recovery).toHaveLength(1)
    expect(s.log.recovery[0].reason).toBe('replaced')
    expect(textOf((s.log.recovery[0].local as { tabs: { doc: unknown }[] }).tabs[0].doc)).toBe('Hello!')
    expect(textOf(getPath(s.model(), ['tabs', 't1', 'doc']))).toBe('Hello')
    expect(s.log.state!.conflicts[0]).toMatchObject({
      path: ['tabs', 't1', 'doc'],
      label: 'Text not saved: too odd',
    })
    expect(s.p.session().pending).toBe(0)
  })

  test('busy retries later; network failures retry and may go offline', async () => {
    const s = setup({ resume: resumeText() }, docFile('Hello!'))
    s.net.emit(hello())
    await flushMicrotasks()
    s.net.next().resolve({ ok: false, code: 'unavailable', message: 'later' })
    await flushMicrotasks()
    expect(s.net.updates).toHaveLength(0)
    s.time.advance(1000)
    await flushMicrotasks()
    s.net.setOnline(false, false)
    s.net.next().reject(new Error('offline'))
    await flushMicrotasks()
    expect(s.log.state?.status).toBe('offline')
    s.net.setOnline(true, false)
    s.time.advance(1000)
    await flushMicrotasks()
  })

  test('text acknowledgements after a restart are ignored', async () => {
    const s = setup({ resume: resumeText() }, docFile('Hello!'))
    s.net.emit(hello())
    await flushMicrotasks()
    const u = s.net.next()
    s.net.emit({ type: 'reset', generation: 2, seq: 3, file: docFile('Restored') })
    await flushMicrotasks()
    expect(s.log.recovery[0].reason).toBe('reset')
    expect(textOf((s.log.recovery[0].local as { tabs: { doc: unknown }[] }).tabs[0].doc)).toBe('Hello!')
    u.resolve({ ok: true, generation: 1, seq: 1 })
    await flushMicrotasks()
    expect(s.net.updates).toHaveLength(0)
    expect(s.p.session().pending).toBe(0)
  })

  test('a full replacement while text is pending offers recovery and drops removed tabs', async () => {
    const s = setup({ resume: resumeText(), generation: 1 }, docFile('Hello!'))
    const server = docFile('Server', ['t2'])
    s.net.emit(hello({ seq: 4, file: server }))
    await flushMicrotasks()
    expect(s.log.recovery.map((r) => r.reason)).toEqual(['replaced'])
    expect(s.p.session().pending).toBe(0)
    expect(s.p.pendingState().text).toEqual([])
  })
})

describe('edge cases', () => {
  afterEach(() => void vi.useRealTimers())

  test('defaults: real timers drive the watchdog and presence throttling', async () => {
    vi.useFakeTimers()
    const net = scriptedTransport()
    const states: string[] = []
    const p = connectLive({
      item: 'f1',
      kind: 'sheet',
      client: 'me',
      user: { id: 'u1', handle: 'u1' },
      base: sheetFile(),
      head: 1,
      transport: net.transport,
      onRemote: () => {},
      onState: (s) => states.push(s.status),
      onReset: () => {},
    })
    net.emit(hello())
    await flushMicrotasks()
    p.session().setPresence({ following: 'x' })
    expect(net.presence.at(-1)).toMatchObject({ following: 'x' })
    // Default watchdog: one minute of silence replaces the stream.
    vi.advanceTimersByTime(60_000)
    expect(net.streams[0].closed).toBe(true)
    await flushMicrotasks()
    expect(states.at(-1)).toBe('reconnecting')
    // Default backoff: at most 500 ms for the first retry.
    vi.advanceTimersByTime(500)
    expect(net.streams).toHaveLength(2)
    p.close()
  })

  test('waiting flushes are rejected when access is lost', async () => {
    const s = await live()
    s.edit([cell('x')])
    await flushMicrotasks()
    const waiting = s.p.flush()
    s.net.emit({ type: 'denied', reason: 'gone' })
    await expect(waiting).rejects.toMatchObject({
      status: 'denied',
      message: 'Live editing unavailable',
    })
    // A late generation rejection does not reconnect a denied session.
    s.net.next().resolve({ ok: false, code: 'generation', message: 'restored' })
    await flushMicrotasks()
    expect(s.net.streams).toHaveLength(1)
  })

  test('repeated stream errors schedule one reconnect', async () => {
    const s = await live()
    s.net.stream.handlers.error(new Error('a'))
    s.net.stream.handlers.error(new Error('b'))
    s.time.advance(1000)
    expect(s.net.streams).toHaveLength(2)
  })

  test('connectivity changes reported after closing are ignored', async () => {
    const net = scriptedTransport()
    let watcher: ((online: boolean) => void) | undefined
    const transport = {
      ...net.transport,
      watch: (fn: (online: boolean) => void) => ((watcher = fn), () => {}),
    }
    const s = setup({ transport })
    s.p.close()
    watcher!(false)
    watcher!(true)
    expect(net.streams).toHaveLength(1)
    expect(s.p.session().status).toBe('closed')
  })

  test('buffered updates older than a full replacement are discarded', async () => {
    const s = setup({ generation: 1 })
    // An update overtakes the hello on its way to this client.
    s.net.emit(update(5, { ops: [cell('five')] }))
    s.net.emit(hello({ seq: 6, file: applyOps(sheetFile(), [cell('six')]).root }))
    await flushMicrotasks()
    s.net.emit(update(7, { ops: [cell('seven')] }))
    await flushMicrotasks()
    expect(s.log.remote).toEqual([[cell('seven')]])
    // Nothing remains buffered, so the gap timer does not resubscribe.
    s.time.advance(1000)
    expect(s.net.streams).toHaveLength(1)
  })

  test('a restart with only structured local work recovers the visible model', async () => {
    const s = await live({}, docFile())
    s.net.emit({ type: 'access', edit: false })
    s.p.session().textExtension!('t1')
    s.edit([set(['tabs', 't1', 'title'], 'Mine')])
    s.net.emit({ type: 'reset', generation: 2, seq: 1, file: docFile('Restored') })
    await flushMicrotasks()
    expect((s.log.recovery[0].local as { tabs: { title: string }[] }).tabs[0].title).toBe('Mine')
    expect(textOf(getPath(s.model(), ['tabs', 't1', 'doc']))).toBe('Restored')
  })

  test('a queued batch emptied by a full replacement is dropped', async () => {
    const s = setup({ generation: 1 })
    s.edit([set(['tabs', 's1', 'cells', 'a', 'v'], 'edited')])
    const server = applyOps(sheetFile(), [set(['tabs', 's1', 'cells', 'a'])]).root
    s.net.emit(hello({ seq: 3, file: server }))
    await flushMicrotasks()
    expect(s.p.session().pending).toBe(0)
    expect(s.log.state!.conflicts.map((c) => c.label)).toContain(
      'You edited something someone else deleted',
    )
    expect(s.net.updates).toHaveLength(0)
  })

  test('an empty journaled batch behind a sent one is skipped', async () => {
    const ops = [cell('j')]
    const r = applyOps(sheetFile(), ops)
    const resume: PendingState = {
      client: 'me',
      generation: 1,
      seq: 0,
      nextClientSeq: 2,
      batches: [
        { ops, inverse: r.inverse, client: 'me', clientSeq: 1 },
        { ops: [], inverse: [] },
        { ops: [set(['tabs', 's1', 'name'], 'N')], inverse: [] },
      ],
      text: [],
    }
    const s = setup({ base: r.root, resume })
    s.net.emit(hello())
    await flushMicrotasks()
    s.net.next().resolve({ ok: true, generation: 1, seq: 1 })
    await flushMicrotasks()
    expect(s.net.next().req).toMatchObject({ clientSeq: 2, ops: [set(['tabs', 's1', 'name'], 'N')] })
  })
})
