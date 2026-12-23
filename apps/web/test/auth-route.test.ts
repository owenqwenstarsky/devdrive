// @vitest-environment node
// The better-auth catch-all route: only the endpoints the app uses are exposed, and password sign-in
// is throttled before it reaches better-auth.
import { beforeEach, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({
  throttled: false,
  agents: true,
  handler: vi.fn(async (_r: Request) => new Response('auth')),
}))
vi.mock('../../../packages/auth/src/server', () => ({
  auth: () => ({ handler: h.handler }),
  throttle: vi.fn(() => {
    if (h.throttled) throw Error('Try again later')
  }),
}))
const allowAgentScopes = vi.hoisted(() => vi.fn(async (_client: string | null) => {}))
vi.mock('../../../packages/auth/src/agents', () => ({
  agentsEnabled: async () => h.agents,
  allowAgentScopes,
}))
const eitherSecret = vi.hoisted(() => vi.fn(async (r: Request) => r))
vi.mock('../../../packages/auth/src/apps', () => ({ eitherSecret }))
const { throttle } = await import('../../../packages/auth/src/server')
const route = await import('../app/api/auth/[...all]/route')
const call = (path: string, method = 'POST') =>
  route.POST(new Request('https://drive.example/api/auth/' + path, { method }))

beforeEach(() => {
  vi.clearAllMocks()
  h.throttled = false
  h.agents = true
})

test('GET and POST share the handler', () => expect(route.GET).toBe(route.POST))

test('the endpoints the app uses reach better-auth', async () => {
  for (const path of [
    'sign-in/email',
    'sign-out',
    'get-session',
    'oauth2/authorize',
    'oauth2/token',
    'oauth2/consent',
    'oauth2/revoke',
    'oauth2/register',
  ]) {
    const res = await call(path)
    expect(await res.text()).toBe('auth')
  }
  expect(h.handler).toHaveBeenCalledTimes(8)
  expect(h.handler.mock.calls[0][0].url).toBe('https://drive.example/api/auth/sign-in/email')
})

test('only token and revoke requests may carry an application’s secret in the form', async () => {
  const converted = new Request('https://drive.example/converted')
  eitherSecret.mockResolvedValue(converted)
  for (const path of ['oauth2/token', 'oauth2/revoke']) await call(path)
  expect(h.handler.mock.calls.map(([r]) => r)).toEqual([converted, converted])
  for (const path of ['oauth2/register', 'oauth2/consent', 'sign-in/email']) await call(path)
  expect(eitherSecret).toHaveBeenCalledTimes(2)
})

test('every other better-auth endpoint is hidden', async () => {
  for (const path of [
    'sign-up/email',
    'reset-password',
    'oauth2/userinfo',
    'oauth2/introspect',
    'oauth2/create-client',
    '.well-known/oauth-authorization-server',
    'get-session/x',
    '',
  ])
    expect((await call(path)).status).toBe(404)
  expect(h.handler).not.toHaveBeenCalled()
})

test('password sign-in is limited to 60 attempts a minute; other endpoints are not throttled', async () => {
  await call('get-session', 'GET')
  expect(throttle).not.toHaveBeenCalled()
  await call('sign-in/email')
  expect(throttle).toHaveBeenCalledWith('signin', 60)
  h.throttled = true
  const res = await call('sign-in/email')
  expect(res.status).toBe(429)
  expect(h.handler).toHaveBeenCalledTimes(2)
})

test('agents register at most 20 times a minute, and only while agents are allowed', async () => {
  await call('oauth2/register')
  expect(throttle).toHaveBeenCalledWith('register', 20)
  h.throttled = true
  expect((await call('oauth2/register')).status).toBe(429)
  h.throttled = false
  h.agents = false
  expect((await call('oauth2/register')).status).toBe(404)
  expect(h.handler).toHaveBeenCalledTimes(1)
  // Turning agents off never affects the desktop app or the browser.
  expect(await (await call('oauth2/token')).text()).toBe('auth')
})

test('before an agent authorizes, its client may ask for every agent scope', async () => {
  const authorize = (q: string) =>
    route.GET(new Request('https://drive.example/api/auth/oauth2/authorize' + q))
  await authorize('?client_id=agent-1&scope=drive.read')
  expect(allowAgentScopes).toHaveBeenCalledWith('agent-1')
  await authorize('')
  expect(allowAgentScopes).toHaveBeenLastCalledWith(null)
  expect(h.handler).toHaveBeenCalledTimes(2)
  // Not while agents are off, and not for other endpoints.
  allowAgentScopes.mockClear()
  h.agents = false
  await authorize('?client_id=agent-1')
  await call('oauth2/token')
  expect(allowAgentScopes).not.toHaveBeenCalled()
})
