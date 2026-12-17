// @vitest-environment node
// The live-editing event stream route: streaming headers, runtime config, and that a client that goes
// away releases its room subscription (otherwise rooms keep dead subscribers until the next ping).
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Fault } from '../../../packages/domain/src/policy'

const room = vi.hoisted(() => ({
  unsubscribe: vi.fn(),
  subscribed: 0,
  subscribe: vi.fn(),
  update: vi.fn(),
  presence: vi.fn(),
  sink: undefined as undefined | { send(e: unknown): void; close(): void },
  denied: undefined as undefined | Error,
  crossOrigin: undefined as undefined | Error,
}))
vi.mock('../../../packages/auth/src/server', () => ({
  actor: async () => {
    if (room.denied) throw room.denied
    return { id: 'user' }
  },
  sameOrigin: () => {
    if (room.crossOrigin) throw room.crossOrigin
  },
}))
vi.mock('../../../apps/collab/src/server', () => ({
  collab: async () => ({
    subscribe: async (...args: [string, unknown, { send(e: unknown): void; close(): void }]) => {
      room.subscribed++
      room.subscribe(...args)
      room.sink = args[2]
      return room.unsubscribe
    },
    update: room.update,
    presence: room.presence,
  }),
}))

const route = await import('../app/api/collab/[...path]/route')
const ITEM = '00000000-0000-4000-8000-000000000000'
const events = (signal: AbortSignal) =>
  new Request(`http://localhost/api/collab/rooms/${ITEM}/events?client=c1&writer=1`, { signal })
const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  vi.clearAllMocks()
  room.subscribed = 0
  room.sink = undefined
  room.denied = undefined
  room.crossOrigin = undefined
})

test('the route is dynamic, Node-only and streams without buffering or caching', async () => {
  expect(route.dynamic).toBe('force-dynamic')
  expect(route.runtime).toBe('nodejs')
  const ac = new AbortController()
  const res = await route.GET(events(ac.signal))
  expect(res.headers.get('content-type')).toContain('text/event-stream')
  expect(res.headers.get('cache-control')).toContain('no-transform')
  expect(res.headers.get('x-accel-buffering')).toBe('no')
  const first = await res.body!.getReader().read()
  expect(new TextDecoder().decode(first.value)).toBe(': live\n\n')
  ac.abort()
})

test('a client disconnect releases the room subscription', async () => {
  const ac = new AbortController()
  await route.GET(events(ac.signal))
  await settle()
  expect(room.subscribed).toBe(1)
  ac.abort()
  expect(room.unsubscribe).toHaveBeenCalledTimes(1)
})

test('a request that is already aborted never keeps a subscription', async () => {
  const ac = new AbortController()
  ac.abort()
  await route.GET(events(ac.signal))
  await settle()
  expect(room.unsubscribe).toHaveBeenCalledTimes(1)
})

test('cancelling the stream releases the subscription', async () => {
  const res = await route.GET(events(new AbortController().signal))
  await settle()
  await res.body!.cancel()
  expect(room.unsubscribe).toHaveBeenCalledTimes(1)
})

describe('event stream', () => {
  const decoder = new TextDecoder()

  test('passes the resume position and writer version to the room', async () => {
    const url = `http://localhost/api/collab/rooms/${ITEM}/events?client=c9&since=12&generation=3&writer=2`
    await route.GET(new Request(url))
    await settle()
    expect(room.subscribe.mock.calls[0].slice(0, 2)).toEqual([
      'user',
      { item: ITEM, client: 'c9', since: 12, generation: 3, writer: 2 },
    ])
    await route.GET(
      new Request(`http://localhost/api/collab/rooms/${ITEM}/events?since=-1&generation=1e3&writer=x`),
    )
    await settle()
    expect(room.subscribe.mock.calls[1][1]).toEqual({
      item: ITEM,
      client: '',
      since: undefined,
      generation: undefined,
      writer: 1,
    })
  })

  test('room events are sent as SSE data until the room closes the stream', async () => {
    const res = await route.GET(events(new AbortController().signal))
    const reader = res.body!.getReader()
    await reader.read()
    await settle()
    room.sink!.send({ type: 'update', seq: 1 })
    expect(decoder.decode((await reader.read()).value)).toBe('data: {"type":"update","seq":1}\n\n')
    room.sink!.close()
    expect(room.unsubscribe).toHaveBeenCalledTimes(1)
    expect((await reader.read()).done).toBe(true)
    // Late events and a second close are ignored.
    room.sink!.send({ type: 'update', seq: 2 })
    room.sink!.close()
    expect(room.unsubscribe).toHaveBeenCalledTimes(1)
  })

  test('a refused subscription ends the stream', async () => {
    room.subscribe.mockImplementationOnce(() => {
      throw new Fault('Item unavailable', 404)
    })
    const res = await route.GET(events(new AbortController().signal))
    const reader = res.body!.getReader()
    await reader.read()
    await settle()
    expect((await reader.read()).done).toBe(true)
    expect(room.unsubscribe).not.toHaveBeenCalled()
  })

  test('unknown routes, other actions and signed-out readers get JSON errors', async () => {
    for (const path of [
      'other/' + ITEM + '/events',
      'rooms/not-an-id/events',
      'rooms/' + ITEM + '/updates',
    ]) {
      const res = await route.GET(new Request('http://localhost/api/collab/' + path))
      expect(res.status).toBe(404)
      expect(await res.json()).toMatchObject({ error: 'Unknown route' })
    }
    room.denied = new Fault('Sign in', 401)
    const res = await route.GET(events(new AbortController().signal))
    expect(res.status).toBe(401)
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(room.subscribe).not.toHaveBeenCalled()
  })
})

describe('posts', () => {
  const post = (action: string, body: string) =>
    route.POST(
      new Request(`http://localhost/api/collab/rooms/${ITEM}/${action}`, { method: 'POST', body }),
    )

  test('updates return the room acknowledgement', async () => {
    room.update.mockResolvedValue({ seq: 5 })
    const res = await post('updates', '{"client":"c1","ops":[]}')
    expect(await res.json()).toEqual({ seq: 5 })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(room.update).toHaveBeenCalledWith('user', ITEM, { client: 'c1', ops: [] })
  })

  test('presence is relayed', async () => {
    const res = await post('presence', '{"cursor":1}')
    expect(await res.json()).toEqual({ ok: true })
    expect(room.presence).toHaveBeenCalledWith('user', ITEM, { cursor: 1 })
  })

  test('unknown actions, cross-origin posts, signed-out writers and invalid JSON are refused', async () => {
    expect((await post('events', '{}')).status).toBe(404)
    expect((await post('updates', '{nope')).status).toBe(400)
    room.denied = new Fault('Sign in', 401)
    expect((await post('updates', '{}')).status).toBe(401)
    room.crossOrigin = new Fault('Invalid origin', 403)
    expect((await post('updates', '{}')).status).toBe(403)
    expect(room.update).not.toHaveBeenCalled()
    const bad = await route.POST(
      new Request('http://localhost/api/collab/rooms/x/updates', { method: 'POST' }),
    )
    expect(bad.status).toBe(404)
  })

  test('room failures map to their status', async () => {
    room.update.mockRejectedValue(new Fault('Revision changed', 409, 'conflict'))
    const res = await post('updates', '{}')
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'conflict' })
  })
})
