// HTTP transport edge cases (stream failures, closing mid-stream, response mapping, connectivity)
// and the in-memory network with its fault injection.
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  collabPath,
  httpTransport,
  MemoryNetwork,
  memoryTransport,
  sseParser,
  type Ack,
  type PresenceRequest,
  type RoomEndpoint,
  type RoomEvent,
  type RoomSink,
  type SubscribeParams,
  type UpdateRequest,
} from './transport'

afterEach(() => {
  vi.unstubAllGlobals()
})

const wait = async (rounds = 30) => {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setTimeout(r, 0))
}

const enc = new TextEncoder()

/** A fetch whose event stream is fed by the test. */
function streamingFetch() {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>
  const inits: RequestInit[] = []
  const urls: string[] = []
  const f = (async (url: string, init: RequestInit) => {
    urls.push(url)
    inits.push(init)
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c) })
    init.signal?.addEventListener('abort', () => {
      try {
        ctrl.error(new DOMException('aborted', 'AbortError'))
      } catch {
        // already closed
      }
    })
    return new Response(body, { status: 200 })
  }) as unknown as typeof fetch
  return {
    f,
    urls,
    inits,
    push: (text: string) => ctrl.enqueue(enc.encode(text)),
    end: () => ctrl.close(),
  }
}

describe('sseParser', () => {
  test('accepts data without a space, CR line endings and ignores other fields', () => {
    const parse = sseParser()
    expect(parse('event: x\rid: 1\rdata:{"a":1}\r\r')).toEqual(['{"a":1}'])
    expect(parse('retry: 10\n\n')).toEqual([])
    expect(parse('data: tail')).toEqual([])
    expect(parse('\n\n')).toEqual(['tail'])
  })

  test('collabPath encodes the item', () => {
    expect(collabPath('a/b c', 'presence')).toBe('/api/collab/rooms/a%2Fb%20c/presence')
  })
})

describe('httpTransport', () => {
  test('streams events until closed; events after close are not delivered', async () => {
    const s = streamingFetch()
    const t = httpTransport({ fetch: s.f, base: 'https://x.test' })
    const events: RoomEvent[] = []
    const errors: unknown[] = []
    const sub = t.subscribe(
      { item: 'i', client: 'c', writer: 2 },
      { event: (e) => events.push(e), error: (e) => errors.push(e) },
    )
    await wait()
    expect(s.urls[0]).toBe('https://x.test/api/collab/rooms/i/events?client=c&writer=2')
    expect(new Headers(s.inits[0].headers).get('accept')).toBe('text/event-stream')
    s.push('data: {"type":"ping"}\n\n')
    await wait()
    expect(events).toEqual([{ type: 'ping' }])
    sub.close()
    await wait()
    // Closing aborts the request; the abort is not reported as an error.
    expect((s.inits[0].signal as AbortSignal).aborted).toBe(true)
    expect(errors).toEqual([])
  })

  test('a stream that ends after close is not reported', async () => {
    const s = streamingFetch()
    const errors: unknown[] = []
    const events: RoomEvent[] = []
    // Close without aborting the body: deliver data and end after closing.
    const f = (async (url: string, init: RequestInit) => {
      const r = await s.f(url, { ...init, signal: undefined })
      return r
    }) as unknown as typeof fetch
    const sub = httpTransport({ fetch: f }).subscribe(
      { item: 'i', client: 'c', writer: 2 },
      { event: (e) => events.push(e), error: (e) => errors.push(e) },
    )
    await wait()
    sub.close()
    s.push('data: {"type":"review"}\n\n')
    s.end()
    await wait()
    expect(events).toEqual([])
    expect(errors).toEqual([])
  })

  test('failed and body-less responses are stream errors', async () => {
    const errors: unknown[] = []
    httpTransport({
      fetch: (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch,
    }).subscribe(
      { item: 'i', client: 'c', writer: 2 },
      { event: () => {}, error: (e) => errors.push(e) },
    )
    httpTransport({
      fetch: (async () => new Response(null, { status: 200 })) as unknown as typeof fetch,
    }).subscribe(
      { item: 'i', client: 'c', writer: 2 },
      { event: () => {}, error: (e) => errors.push(e) },
    )
    const rejected = httpTransport({
      fetch: (async () => {
        throw new Error('network down')
      }) as unknown as typeof fetch,
    })
    const sub = rejected.subscribe(
      { item: 'i', client: 'c', writer: 2 },
      { event: () => {}, error: (e) => errors.push(e) },
    )
    await wait()
    expect(errors.map((e) => (e as Error).message)).toEqual([
      'Live connection failed (500)',
      'Live connection failed (200)',
      'network down',
    ])
    // A failure after closing is silent.
    const late: unknown[] = []
    rejected
      .subscribe({ item: 'i', client: 'c', writer: 2 }, { event: () => {}, error: (e) => late.push(e) })
      .close()
    await wait()
    expect(late).toEqual([])
    sub.close()
  })

  test('update maps 413 and unparsable bodies; presence posts JSON', async () => {
    const bodies: unknown[] = []
    const f = (async (url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      if (url.endsWith('/presence')) return new Response('')
      const req = JSON.parse(String(init.body)) as UpdateRequest
      if (req.clientSeq === 1) return new Response('{', { status: 413 })
      if (req.clientSeq === 2) return new Response('[1]', { status: 403 })
      return new Response('"text"', { status: 500 })
    }) as unknown as typeof fetch
    const t = httpTransport({ fetch: f })
    const base = { generation: 1, client: 'c', writer: 2, ops: [] }
    expect(await t.update('i', { ...base, clientSeq: 1 })).toEqual({
      ok: false,
      code: 'too_large',
      message: 'Change too large',
    })
    expect(await t.update('i', { ...base, clientSeq: 2 })).toMatchObject({ code: 'forbidden' })
    await expect(t.update('i', { ...base, clientSeq: 3 })).rejects.toThrow('Live update failed (500)')
    await t.presence('i', { client: 'c', following: 'd' })
    expect(bodies.at(-1)).toEqual({ client: 'c', following: 'd' })
  })

  test('online and watch follow the browser', () => {
    const t = httpTransport({ fetch: (async () => new Response('')) as unknown as typeof fetch })
    vi.stubGlobal('navigator', undefined)
    expect(t.online()).toBe(true)
    vi.stubGlobal('navigator', { onLine: false })
    expect(t.online()).toBe(false)
    vi.stubGlobal('navigator', { onLine: true })
    expect(t.online()).toBe(true)

    vi.stubGlobal('window', undefined)
    const noop = t.watch(() => {})
    expect(() => noop()).not.toThrow()

    const target = new EventTarget()
    vi.stubGlobal('window', target)
    const seen: boolean[] = []
    const off = t.watch((v) => seen.push(v))
    target.dispatchEvent(new Event('offline'))
    target.dispatchEvent(new Event('online'))
    off()
    target.dispatchEvent(new Event('offline'))
    expect(seen).toEqual([false, true])
  })

  test('the default fetch is the global one', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url)
      return new Response('{"ok":true,"generation":1,"seq":1}')
    })
    const t = httpTransport()
    await t.update('i', { generation: 1, client: 'c', clientSeq: 1, writer: 2, ops: [] })
    expect(calls).toEqual(['/api/collab/rooms/i/updates'])
  })
})

/* ───────────────────────── In-memory network ───────────────────────── */

type Call =
  | { kind: 'subscribe'; user: string; params: SubscribeParams }
  | { kind: 'update'; user: string; item: string; req: UpdateRequest }
  | { kind: 'presence'; user: string; item: string; req: PresenceRequest }

/** A tiny room: acknowledges updates with increasing sequences and fans them out to subscribers. */
function fakeRoom(opts: { failSubscribe?: boolean } = {}) {
  const calls: Call[] = []
  const sinks = new Set<RoomSink>()
  let seq = 0
  let unsubscribed = 0
  const endpoint: RoomEndpoint<string> = {
    async subscribe(user, params, sink) {
      calls.push({ kind: 'subscribe', user, params })
      if (opts.failSubscribe) throw new Error('no room')
      sinks.add(sink)
      sink.send({ type: 'hello', generation: 1, seq, peers: [], edit: true, checkpoint: 0 })
      return () => {
        unsubscribed++
        sinks.delete(sink)
      }
    },
    async update(user, item, req): Promise<Ack> {
      calls.push({ kind: 'update', user, item, req })
      seq++
      for (const s of sinks)
        s.send({
          type: 'update',
          generation: 1,
          seq,
          user,
          client: req.client,
          clientSeq: req.clientSeq,
          ops: req.ops,
        })
      return { ok: true, generation: 1, seq }
    },
    async presence(user, item, req) {
      calls.push({ kind: 'presence', user, item, req })
    },
  }
  return { endpoint, calls, sinks, unsubscribed: () => unsubscribed }
}

const params = (client = 'c1'): SubscribeParams => ({ item: 'i', client, writer: 2 })

describe('memoryTransport', () => {
  test('subscribes, delivers copies of events and sends updates and presence', async () => {
    const room = fakeRoom()
    const net = new MemoryNetwork()
    const t = memoryTransport(room.endpoint, 'ann', net)
    const events: RoomEvent[] = []
    const sub = t.subscribe(params(), { event: (e) => events.push(e), error: () => {} })
    await wait()
    expect(events.map((e) => e.type)).toEqual(['hello'])
    const req: UpdateRequest = { generation: 1, client: 'c1', clientSeq: 1, writer: 2, ops: [] }
    const ack = await t.update('i', req)
    expect(ack).toEqual({ ok: true, generation: 1, seq: 1 })
    await wait()
    expect(events.map((e) => e.type)).toEqual(['hello', 'update'])
    await t.presence('i', { client: 'c1' })
    expect(room.calls.map((c) => c.kind)).toEqual(['subscribe', 'update', 'presence'])
    expect(t.online()).toBe(true)
    sub.close()
    expect(room.unsubscribed()).toBe(1)
    // Events sent after closing are dropped.
    for (const s of room.sinks) s.send({ type: 'ping' })
    await wait()
    expect(events).toHaveLength(2)
  })

  test('held events are released in order or reversed; dropped events never arrive', async () => {
    const room = fakeRoom()
    const net = new MemoryNetwork()
    const t = memoryTransport(room.endpoint, 'ann', net)
    const events: RoomEvent[] = []
    t.subscribe(params(), { event: (e) => events.push(e), error: () => {} })
    await wait()
    net.hold = true
    const [sink] = room.sinks
    sink.send({ type: 'checkpoint', head: 1, seq: 1 })
    sink.send({ type: 'checkpoint', head: 2, seq: 2 })
    expect(net.held.map((h) => h.client)).toEqual(['c1', 'c1'])
    net.release('reverse')
    expect(events.slice(1)).toEqual([
      { type: 'checkpoint', head: 2, seq: 2 },
      { type: 'checkpoint', head: 1, seq: 1 },
    ])
    sink.send({ type: 'review' })
    net.release()
    expect(events.at(-1)).toEqual({ type: 'review' })
    net.hold = false
    net.faults.dropEvent = (e) => e.type === 'ping'
    sink.send({ type: 'ping' })
    sink.send({ type: 'access', edit: false })
    await wait()
    expect(events.at(-1)).toEqual({ type: 'access', edit: false })
    expect(events.some((e) => e.type === 'ping')).toBe(false)
  })

  test('going offline fails streams and requests; watchers are told', async () => {
    const room = fakeRoom()
    const net = new MemoryNetwork()
    const t = memoryTransport(room.endpoint, 'ann', net)
    const errors: unknown[] = []
    const seen: boolean[] = []
    const off = t.watch((v) => seen.push(v))
    t.subscribe(params(), { event: () => {}, error: (e) => errors.push(e) })
    await wait()
    net.setOnline(false)
    expect(errors.map((e) => (e as Error).message)).toEqual(['offline'])
    expect(room.unsubscribed()).toBe(1)
    expect(seen).toEqual([false])
    expect(t.online()).toBe(false)
    const req: UpdateRequest = { generation: 1, client: 'c1', clientSeq: 1, writer: 2, ops: [] }
    await expect(t.update('i', req)).rejects.toThrow('offline')
    await expect(t.presence('i', { client: 'c1' })).rejects.toThrow('offline')
    // Subscribing while offline fails on the next tick.
    t.subscribe(params(), { event: () => {}, error: (e) => errors.push(e) })
    await wait()
    expect(errors).toHaveLength(2)
    off()
    net.setOnline(true)
    expect(seen).toEqual([false])
  })

  test('request faults: dropped requests, lost responses and duplicates', async () => {
    const room = fakeRoom()
    const net = new MemoryNetwork()
    const t = memoryTransport(room.endpoint, 'ann', net)
    const req = (clientSeq: number): UpdateRequest => ({
      generation: 1,
      client: 'c1',
      clientSeq,
      writer: 2,
      ops: [],
    })
    net.faults.dropRequest = (r) => r.clientSeq === 1
    await expect(t.update('i', req(1))).rejects.toThrow('offline')
    expect(room.calls).toHaveLength(0)
    net.faults = { dropResponse: (r) => r.clientSeq === 2 }
    await expect(t.update('i', req(2))).rejects.toThrow('response lost')
    expect(room.calls).toHaveLength(1)
    net.faults = { duplicateRequest: () => true }
    await t.update('i', req(3))
    expect(room.calls.filter((c) => c.kind === 'update')).toHaveLength(3)
    // Going offline while the server handles a request loses the response.
    net.faults = {}
    const pending = t.update('i', req(4))
    await Promise.resolve()
    await Promise.resolve()
    net.setOnline(false)
    await expect(pending).rejects.toThrow('response lost')
  })

  test('server close and subscribe failures end the stream once', async () => {
    const room = fakeRoom()
    const t = memoryTransport(room.endpoint, 'ann')
    const errors: unknown[] = []
    t.subscribe(params(), { event: () => {}, error: (e) => errors.push(e) })
    await wait()
    const [sink] = room.sinks
    sink.close()
    sink.close()
    await wait()
    expect(errors.map((e) => (e as Error).message)).toEqual(['closed by server'])

    const failing = fakeRoom({ failSubscribe: true })
    const f = memoryTransport(failing.endpoint, 'ann')
    f.subscribe(params(), { event: () => {}, error: (e) => errors.push(e) })
    await wait()
    expect((errors.at(-1) as Error).message).toBe('no room')
  })

  test('closing before or during subscription never attaches', async () => {
    const room = fakeRoom()
    const t = memoryTransport(room.endpoint, 'ann')
    // Closed before the first tick: the endpoint is never called.
    t.subscribe(params(), { event: () => {}, error: () => {} }).close()
    await wait()
    expect(room.calls).toHaveLength(0)
    // Closed while the endpoint is subscribing: the subscription is released at once.
    let release!: () => void
    const slow: RoomEndpoint<string> = {
      ...room.endpoint,
      subscribe: (u, p, s) =>
        new Promise((resolve) => {
          release = () => void room.endpoint.subscribe(u, p, s).then(resolve)
        }),
    }
    const sub = memoryTransport(slow, 'ann').subscribe(params(), { event: () => {}, error: () => {} })
    await wait()
    sub.close()
    release()
    await wait()
    expect(room.unsubscribed()).toBe(1)
  })
})
