import { expect, test, vi } from 'vitest'

vi.mock('../../database/src/client', () => ({ db: {}, write: async () => {} }))

test('rate limits are shared by every copy of the module (one per Next route bundle)', async () => {
  const first = await import('./server')
  vi.resetModules()
  const second = await import('./server')
  expect(second).not.toBe(first)
  first.throttle('shared-test', 2)
  second.throttle('shared-test', 2)
  expect(() => first.throttle('shared-test', 2)).toThrow('Try again later')
  expect(() => second.throttle('shared-test', 2)).toThrow('Try again later')
})
