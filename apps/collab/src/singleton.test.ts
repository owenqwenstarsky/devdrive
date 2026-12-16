// @vitest-environment node
// Next.js can load a module once per route bundle, so /api/v1 (which sends room signals from domain
// transactions) and /api/collab (which hosts the rooms) may hold separate copies of live.ts and
// server.ts. These tests load separate module instances and check that the signals and the room
// server are shared through globalThis, and that a failed start is not cached.
import { afterEach, expect, test, vi } from 'vitest'

const persistence = vi.hoisted(() => ({ fail: 0 }))
vi.mock('./persistence', () => ({
  prismaPersistence: async () => {
    if (persistence.fail > 0) {
      persistence.fail--
      throw new Error('database unavailable')
    }
    return {}
  },
}))

type Holder = { devdriveCollab?: Promise<unknown> }
afterEach(async () => {
  const live = await import('../../../packages/domain/src/live')
  live.registerRoomSignals(null)
  delete (globalThis as Holder).devdriveCollab
  persistence.fail = 0
  vi.resetModules()
})

test('room signals registered by one module instance reach another', async () => {
  vi.resetModules()
  const collabSide = await import('../../../packages/domain/src/live')
  vi.resetModules()
  const domainSide = await import('../../../packages/domain/src/live')
  expect(domainSide).not.toBe(collabSide)

  const revoke = vi.fn()
  collabSide.registerRoomSignals({ reload() {}, revoke, review() {}, checkpoint() {} })
  domainSide.roomSignals().revoke('item')
  expect(revoke).toHaveBeenCalledWith('item')
})

test('every copy of the collab server module shares one server and its signals', async () => {
  vi.resetModules()
  const a = await import('./server')
  vi.resetModules()
  const b = await import('./server')
  expect(b).not.toBe(a)

  const server = await a.collab()
  expect(await b.collab()).toBe(server)

  vi.resetModules()
  const live = await import('../../../packages/domain/src/live')
  const recheck = vi.spyOn(server, 'recheck').mockResolvedValue(undefined)
  live.roomSignals().revoke('item')
  expect(recheck).toHaveBeenCalledWith('item')
})

test('a failed start is retried by the next request', async () => {
  vi.resetModules()
  const { collab } = await import('./server')
  persistence.fail = 1
  await expect(collab()).rejects.toThrow('database unavailable')
  const server = await collab()
  expect(server).toBeTruthy()
  expect(await collab()).toBe(server)
})
