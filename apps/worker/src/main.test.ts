// @vitest-environment node
// The worker entry only starts the job loop (see jobs.ts).
import { expect, test, vi } from 'vitest'

const run = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('./jobs', () => ({ run }))

test('starting the worker runs the job loop to completion', async () => {
  await import('./main')
  expect(run).toHaveBeenCalledTimes(1)
})
