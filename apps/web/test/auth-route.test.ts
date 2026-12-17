// @vitest-environment node
// The better-auth catch-all route: only the endpoints the app uses are exposed, and password sign-in
// is throttled before it reaches better-auth.
import { beforeEach, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({
  throttled: false,
  handler: vi.fn(async (_r: Request) => new Response('auth')),
}))
vi.mock('../../../packages/auth/src/server', () => ({
  auth: () => ({ handler: h.handler }),
  throttle: vi.fn(() => {
    if (h.throttled) throw Error('Try again later')
  }),
}))
const { throttle } = await import('../../../packages/auth/src/server')
const route = await import('../app/api/auth/[...all]/route')
const call = (path: string, method = 'POST') =>
  route.POST(new Request('https://drive.example/api/auth/' + path, { method }))

beforeEach(() => {
  vi.clearAllMocks()
  h.throttled = false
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
  ]) {
    const res = await call(path)
    expect(await res.text()).toBe('auth')
  }
  expect(h.handler).toHaveBeenCalledTimes(7)
  expect(h.handler.mock.calls[0][0].url).toBe('https://drive.example/api/auth/sign-in/email')
})

test('every other better-auth endpoint is hidden', async () => {
  for (const path of ['sign-up/email', 'reset-password', 'oauth2/register', 'get-session/x', ''])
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
