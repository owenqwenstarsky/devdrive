import { describe, expect, test } from 'vitest'
import { httpTransport, sseParser, type RoomEvent } from './transport'

describe('Server-Sent Events', () => {
  test('parser handles split chunks, comments and multi-line data', () => {
    const parse = sseParser()
    expect(parse(': hello\n\ndata: {"a"')).toEqual([])
    expect(parse(':1}\n\ndata: x\r\ndata: y\r\n\r\n')).toEqual(['{"a":1}', 'x\ny'])
  })

  test('HTTP transport streams events and maps acknowledgements', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      if (url.includes('/events')) {
        const body = new ReadableStream({
          start(c) {
            const enc = new TextEncoder()
            c.enqueue(enc.encode('data: {"type":"ping"}\n\n'))
            c.enqueue(enc.encode('data: {"type":"review"}\n\n'))
            c.close()
          },
        })
        return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      if (url.includes('/presence')) return new Response('{"ok":true}')
      const req = JSON.parse(String(init!.body))
      if (req.clientSeq === 2) return new Response('', { status: 502 })
      if (req.clientSeq === 3) return new Response('{"error":"Sign in"}', { status: 401 })
      return new Response(JSON.stringify({ ok: true, generation: 1, seq: 7 }))
    }) as unknown as typeof fetch
    const t = httpTransport({ fetch: fake })
    const events: RoomEvent[] = []
    let ended = false
    t.subscribe(
      { item: 'i1', client: 'c1', since: 3, generation: 1, writer: 2 },
      {
        event: (e) => events.push(e),
        error: () => (ended = true),
      },
    )
    await new Promise((r) => setTimeout(r, 10))
    expect(events.map((e) => e.type)).toEqual(['ping', 'review'])
    expect(ended).toBe(true)
    expect(calls[0].url).toBe('/api/collab/rooms/i1/events?client=c1&writer=2&since=3&generation=1')
    const base = { generation: 1, client: 'c1', writer: 2, ops: [] }
    expect(await t.update('i1', { ...base, clientSeq: 1 })).toEqual({ ok: true, generation: 1, seq: 7 })
    await expect(t.update('i1', { ...base, clientSeq: 2 })).rejects.toThrow(/502/)
    expect(await t.update('i1', { ...base, clientSeq: 3 })).toMatchObject({
      ok: false,
      code: 'forbidden',
    })
    const post = calls.find((c) => c.url.endsWith('/updates'))!
    expect(new Headers(post.init!.headers).get('x-devdrive')).toBe('1')
    await t.presence('i1', { client: 'c1' })
  })

  test('access errors on the stream become a denied event', async () => {
    const t = httpTransport({
      fetch: (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch,
    })
    const events: RoomEvent[] = []
    t.subscribe(
      { item: 'i1', client: 'c1', writer: 2 },
      { event: (e) => events.push(e), error: () => {} },
    )
    await new Promise((r) => setTimeout(r, 10))
    expect(events[0].type).toBe('denied')
  })
})
