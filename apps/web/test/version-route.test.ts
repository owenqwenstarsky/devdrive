// @vitest-environment node
// The version and update routes: the public version answer the desktop app and scripts/update read,
// and the administrator-only update status.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { MIN_DESKTOP } from '../../../packages/contracts/src/version'

const who = vi.hoisted(() => ({ user: null as null | { id: string; admin: boolean } }))
vi.mock('../../../packages/auth/src/server', async () => {
  const { Fault } = await import('../../../packages/domain/src/policy')
  return {
    actor: async () => {
      if (!who.user) throw new Fault('Sign in', 401)
      return who.user
    },
    sameOrigin: () => {},
    enroll: async () => ({}),
    hash: (v: string) => v,
  }
})
vi.mock('../../../packages/database/src/client', () => ({ db: {} }))
vi.mock('../../../packages/storage/src/local', () => ({}))
vi.mock('../../../packages/domain/src/items', () => ({}))
vi.mock('../../../packages/domain/src/git', () => ({}))

const route = await import('../app/api/v1/[...path]/route')
const get = (path: string) => route.GET(new Request('http://localhost/api/v1/' + path))
const github = vi.fn(async () =>
  Response.json({
    tag_name: 'v0.1.60',
    html_url: 'https://github.com/owenqwenstarsky/devdrive/releases/tag/v0.1.60',
    published_at: '2026-12-17T10:00:00Z',
  }),
)

beforeEach(() => {
  who.user = null
  vi.stubEnv('DEVDRIVE_VERSION', '0.1.57')
  vi.stubEnv('DEVDRIVE_COMMIT', 'abcdef1')
  vi.stubGlobal('fetch', github)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

test('anyone can read the running version, uncached', async () => {
  const res = await get('version')
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('no-store')
  expect(await res.json()).toEqual({ version: '0.1.57', commit: 'abcdef1', minDesktop: MIN_DESKTOP })
})

test('update status needs a signed-in administrator', async () => {
  expect((await get('updates')).status).toBe(401)
  who.user = { id: 'u2', admin: false }
  expect((await get('updates')).status).toBe(403)
  expect(github).not.toHaveBeenCalled()
})

test('administrators see the newest release', async () => {
  who.user = { id: 'u1', admin: true }
  const res = await get('updates')
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({
    current: { version: '0.1.57' },
    latest: { version: '0.1.60' },
    available: true,
  })
})
