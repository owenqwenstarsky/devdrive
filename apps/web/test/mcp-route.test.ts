// @vitest-environment node
// The /mcp endpoint's gate: agents switch, Origin check, Bearer token with RFC 9728 discovery,
// the per-agent rate limit, and the stateless methods. The MCP handler itself is tested in
// packages/agents.
import { beforeEach, expect, test, vi } from 'vitest'
import { Fault } from '../../../packages/domain/src/policy'

const h = vi.hoisted(() => ({
  agents: true,
  token: vi.fn(),
  limited: false,
  fetch: vi.fn(),
  keyAgent: vi.fn(),
  limit: 'mcp:u1:agent',
}))
vi.mock('../../../packages/auth/src/agents', () => ({
  agentsEnabled: async () => h.agents,
  agentFromToken: h.token,
}))
vi.mock('../../../packages/auth/src/keys', () => ({
  bearsKey: (r: Request) => !!r.headers.get('authorization')?.startsWith('Bearer ddkey_'),
  keyAgent: h.keyAgent,
}))
vi.mock('../../../packages/auth/src/server', () => ({
  mcpResource: () => 'https://drive.example/mcp',
  throttle: (key: string, max: number) => {
    expect([key, max]).toEqual([h.limit, 300])
    if (h.limited) throw new Error('Try again later')
  },
}))
vi.mock('../../../packages/agents/src/server', () => ({ mcpHandler: () => ({ fetch: h.fetch }) }))
const route = await import('../app/mcp/route')
const { verifier } = await import('../../../packages/agents/src/auth')

const agent = {
  user: { id: 'u1' },
  clientId: 'agent',
  scopes: ['drive.read'],
  expiresAt: new Date(4102444800000),
}
const post = (headers: Record<string, string> = {}) =>
  route.POST(
    new Request('https://drive.example/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: '{}',
    }),
  )
const bearer = { authorization: 'Bearer good' }

beforeEach(() => {
  h.agents = true
  h.limited = false
  h.limit = 'mcp:u1:agent'
  h.token.mockReset().mockImplementation(async (t: string) => {
    if (t === 'good') return agent
    throw new Fault('Sign in', 401)
  })
  h.fetch.mockReset().mockImplementation(async (_r: Request, o: unknown) => Response.json(o))
})

test('a valid token reaches the MCP handler with the agent in AuthInfo', async () => {
  const res = await post(bearer)
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({
    authInfo: {
      token: 'good',
      clientId: 'agent',
      scopes: ['drive.read'],
      expiresAt: 4102444800,
      resource: 'https://drive.example/mcp',
      resourceMetadataUrl: 'https://drive.example/.well-known/oauth-protected-resource/mcp',
      extra: { agent: { ...agent, expiresAt: agent.expiresAt.toISOString() } },
    },
  })
})

test('missing or bad tokens get a 401 pointing at the resource metadata', async () => {
  for (const headers of [{}, { authorization: 'Bearer bad' }] as Record<string, string>[]) {
    const res = await post(headers)
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toContain(
      'resource_metadata="https://drive.example/.well-known/oauth-protected-resource/mcp"',
    )
  }
  expect(h.fetch).not.toHaveBeenCalled()
})

test('verifier failures other than a bad token are server errors', async () => {
  h.token.mockRejectedValueOnce(new Error('database down'))
  await expect(verifier.verifyAccessToken('x')).rejects.toThrow('database down')
  h.token.mockRejectedValueOnce(new Error('database down'))
  expect((await post(bearer)).status).toBe(500)
})

test('pages on other sites can’t call it; DevDrive’s own origin and no origin can', async () => {
  expect((await post({ ...bearer, origin: 'https://evil.example' })).status).toBe(403)
  expect((await post({ ...bearer, origin: 'https://drive.example' })).status).toBe(200)
  expect(h.fetch).toHaveBeenCalledTimes(1)
})

test('the endpoint is gone while agents are turned off', async () => {
  h.agents = false
  expect((await post(bearer)).status).toBe(404)
})

test('each agent is limited per minute', async () => {
  h.limited = true
  const res = await post(bearer)
  expect(res.status).toBe(429)
  expect(res.headers.get('retry-after')).toBe('60')
  expect(await res.json()).toMatchObject({ error: { message: 'Too many requests. Wait a minute.' } })
})

test('an API key is checked on its own, without the OAuth server', async () => {
  h.limit = 'mcp:u1:key:k1'
  const keyed = { ...agent, clientId: 'key:k1', expiresAt: null, key: { name: 'CI', scopes: ['mcp'] } }
  h.keyAgent.mockResolvedValue(keyed)
  const res = await post({ authorization: 'Bearer ddkey_x' })
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({
    authInfo: { token: 'ddkey_x', clientId: 'key:k1', extra: { agent: keyed } },
  })
  expect(h.token).not.toHaveBeenCalled()
  h.limited = true
  expect((await post({ authorization: 'Bearer ddkey_x' })).status).toBe(429)
  h.keyAgent.mockRejectedValue(new Fault('No', 401))
  const refused = await post({ authorization: 'Bearer ddkey_x' })
  expect(refused.status).toBe(401)
  expect(refused.headers.get('www-authenticate')).not.toContain('resource_metadata')
  // Turning agents off turns keys away too, and so does another site's Origin.
  h.agents = false
  expect((await post({ authorization: 'Bearer ddkey_x' })).status).toBe(404)
  h.agents = true
  const elsewhere = { authorization: 'Bearer ddkey_x', origin: 'https://evil.example' }
  expect((await post(elsewhere)).status).toBe(403)
})

test('GET and DELETE are not allowed (stateless)', async () => {
  for (const method of [route.GET, route.DELETE]) {
    const res = method()
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe('POST')
  }
})
