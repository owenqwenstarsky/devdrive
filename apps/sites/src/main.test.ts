// @vitest-environment node
// The sites entry starts one HTTP listener and stops cleanly on SIGTERM. The listener is a fake.
import { afterEach, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({
  listen: [] as unknown[],
  close: vi.fn((done: () => void) => done()),
  disconnect: vi.fn(async () => {}),
}))
vi.mock('node:http', () => ({
  createServer: () => ({ listen: (...a: unknown[]) => void h.listen.push(a), close: h.close }),
}))
vi.mock('../../../packages/database/src/client', () => ({ db: { $disconnect: h.disconnect } }))
afterEach(() => vi.unstubAllEnvs())

test('listens on SITES_PORT, or 3100, and exits after SIGTERM', async () => {
  const on = vi.spyOn(process, 'on')
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never)
  const { start } = await import('./main')
  expect(h.listen).toEqual([[3100]])
  vi.stubEnv('SITES_PORT', '4200')
  start()
  expect(h.listen.at(-1)).toEqual([4200])
  const stop = on.mock.calls.find(([event]) => event === 'SIGTERM')![1] as () => void
  stop()
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
  expect(h.close).toHaveBeenCalled()
  expect(h.disconnect).toHaveBeenCalled()
  for (const [event, fn] of on.mock.calls) if (event === 'SIGTERM') process.off('SIGTERM', fn as never)
  on.mockRestore()
  exit.mockRestore()
})
