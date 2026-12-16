// @vitest-environment node
// The live-editing event stream route: streaming headers, runtime config, and that a client that goes
// away releases its room subscription (otherwise rooms keep dead subscribers until the next ping).
import { beforeEach, expect, test, vi } from 'vitest'

const room = vi.hoisted(() => ({ unsubscribe: vi.fn(), subscribed: 0 }))
vi.mock('../../../packages/auth/src/server', () => ({
  actor: async () => ({ id: 'user' }),
  sameOrigin: () => {},
}))
vi.mock('../../../apps/collab/src/server', () => ({
  collab: async () => ({
    subscribe: async () => {
      room.subscribed++
      return room.unsubscribe
    },
  }),
}))

const route = await import('../app/api/collab/[...path]/route')
const ITEM = '00000000-0000-4000-8000-000000000000'
const events = (signal: AbortSignal) =>
  new Request(`http://localhost/api/collab/rooms/${ITEM}/events?client=c1&writer=1`, { signal })
const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  room.unsubscribe.mockClear()
  room.subscribed = 0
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
