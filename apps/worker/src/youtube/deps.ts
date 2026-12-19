// What the YouTube worker reaches outside the process for: running tools and fetching from the web.
// Tests pass fakes, so nothing is spawned or fetched.
import { spawnRunner, type Runner } from '../../../../packages/youtube/src/run'

export type Deps = {
  run: Runner
  fetch: typeof fetch
  /** Waits between thumbnail requests and between downloads. */
  sleep: (ms: number) => Promise<void>
}
export const realDeps = (): Deps => ({
  run: spawnRunner,
  fetch: globalThis.fetch,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
})
