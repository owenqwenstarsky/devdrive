// @vitest-environment node
// Discovery for AI agents: RFC 9728 protected resource metadata for /mcp and RFC 8414 authorization
// server metadata for the /api/auth issuer, each at its path form and the root form.
import { beforeEach, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({
  agents: true,
  metadata: vi.fn(async (_r: Request) => Response.json({ issuer: 'https://drive.example/api/auth' })),
}))
vi.mock('../../../packages/auth/src/agents', () => ({
  agentsEnabled: async () => h.agents,
  protectedResourceMetadata: async () => ({ resource: 'https://drive.example/mcp' }),
}))
vi.mock('../../../packages/auth/src/server', () => ({ auth: () => ({ api: {} }) }))
vi.mock('@better-auth/oauth-provider', () => ({
  oauthProviderAuthServerMetadata: () => h.metadata,
}))
const resource = await import('../app/.well-known/oauth-protected-resource/[[...path]]/route')
const server = await import('../app/.well-known/oauth-authorization-server/[[...path]]/route')
const get = (route: { GET: (r: Request) => Promise<Response> }, path: string) =>
  route.GET(new Request('https://drive.example' + path))

beforeEach(() => {
  h.agents = true
  h.metadata.mockClear()
})

test('protected resource metadata is public, uncached and readable from other origins', async () => {
  for (const path of [
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp/',
  ]) {
    const res = await get(resource, path)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ resource: 'https://drive.example/mcp' })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  }
})

test('protected resource metadata exists only for /mcp, and only while agents are allowed', async () => {
  expect((await get(resource, '/.well-known/oauth-protected-resource/api/v1')).status).toBe(404)
  h.agents = false
  expect((await get(resource, '/.well-known/oauth-protected-resource/mcp')).status).toBe(404)
})

test('authorization server metadata is served for the /api/auth issuer and at the root', async () => {
  for (const path of [
    '/.well-known/oauth-authorization-server/api/auth',
    '/.well-known/oauth-authorization-server',
  ]) {
    const res = await get(server, path)
    expect(await res.json()).toEqual({ issuer: 'https://drive.example/api/auth' })
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  }
  expect(h.metadata).toHaveBeenCalledTimes(2)
  expect((await get(server, '/.well-known/oauth-authorization-server/other')).status).toBe(404)
  expect(h.metadata).toHaveBeenCalledTimes(2)
})
