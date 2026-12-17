// Agent authentication for /mcp, the consent screen's client details and protected resource metadata.
// Prisma is a fake; no network or database.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  token: undefined as any,
  instance: { agents: true, name: 'Team Drive' } as any,
  client: undefined as any,
  findToken: vi.fn(),
  findUser: vi.fn(),
  findInstance: vi.fn(),
  findClient: vi.fn(),
}))
vi.mock('../../database/src/client', () => ({
  db: {
    oauthAccessToken: { findUnique: fake.findToken },
    user: { findUniqueOrThrow: fake.findUser },
    instance: { findUnique: fake.findInstance },
    oauthClient: { findUnique: fake.findClient },
  },
  write: vi.fn(),
}))
const { agentActor, agentFromToken, agentsEnabled, consentClient, protectedResourceMetadata } =
  await import('./agents')
const { hash } = await import('./server')

const ORIGIN = 'https://drive.example.test'
const AGENT = 'https://claude.example/oauth/client.json'
const bearer = (t = 'tok') =>
  new Request(ORIGIN + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + t } })
const denied = expect.objectContaining({ message: 'Sign in', status: 401 })
const valid = () => ({
  userId: 'u1',
  clientId: AGENT,
  scopes: ['offline_access', 'drive.read', 'drive.write'],
  resources: [ORIGIN + '/mcp'],
  revoked: null,
  expiresAt: new Date(Date.now() + 60000),
})

beforeEach(() => {
  vi.stubEnv('PUBLIC_URL', ORIGIN + '/')
  fake.token = valid()
  fake.instance = { agents: true, name: 'Team Drive' }
  fake.client = undefined
  fake.findToken.mockReset().mockImplementation(async () => fake.token)
  fake.findUser.mockReset().mockImplementation(async ({ where }) => ({ id: where.id }))
  fake.findInstance.mockReset().mockImplementation(async () => fake.instance)
  fake.findClient.mockReset().mockImplementation(async () => fake.client)
})
afterEach(() => vi.unstubAllEnvs())

describe('agentsEnabled', () => {
  test('follows the instance setting, and is off before setup', async () => {
    expect(await agentsEnabled()).toBe(true)
    expect(fake.findInstance).toHaveBeenCalledWith({ where: { id: 1 }, select: { agents: true } })
    fake.instance = { agents: false }
    expect(await agentsEnabled()).toBe(false)
    fake.instance = null
    expect(await agentsEnabled()).toBe(false)
  })
})

describe('agentActor', () => {
  test('resolves the person, client and agent scopes of a valid token', async () => {
    const agent = await agentActor(bearer('tok'))
    expect(agent).toEqual({
      user: { id: 'u1' },
      clientId: AGENT,
      scopes: ['drive.read', 'drive.write'],
      expiresAt: fake.token.expiresAt,
    })
    expect(fake.findToken).toHaveBeenCalledWith({ where: { token: hash('tok') } })
  })
  test('a token issued without a resource is accepted', async () => {
    fake.token = { ...valid(), resources: [] }
    expect((await agentActor(bearer())).clientId).toBe(AGENT)
  })
  test.each([
    ['missing', {}],
    ['not bearer', { authorization: 'Basic abc' }],
    ['empty bearer', { authorization: 'Bearer ' }],
    ['bearer with spaces', { authorization: 'Bearer a b' }],
  ])('%s authorization is refused without a lookup', async (_name, headers) => {
    await expect(agentActor(new Request(ORIGIN + '/mcp', { headers }))).rejects.toEqual(denied)
    expect(fake.findToken).not.toHaveBeenCalled()
  })
  test.each([
    ['unknown', () => null],
    ['without user', () => ({ ...valid(), userId: null })],
    ['desktop', () => ({ ...valid(), clientId: 'desktop', scopes: ['drive', 'drive.read'] })],
    ['without agent scopes', () => ({ ...valid(), scopes: ['drive', 'profile', 'offline_access'] })],
    ['revoked', () => ({ ...valid(), revoked: new Date() })],
    ['expired', () => ({ ...valid(), expiresAt: new Date(Date.now() - 1) })],
    ['for another resource', () => ({ ...valid(), resources: ['https://other.example/mcp'] })],
    ['for another origin', () => ({ ...valid(), resources: ['https://evil.test/mcp'] })],
  ])('%s tokens are refused', async (_name, token) => {
    fake.token = token()
    await expect(agentActor(bearer())).rejects.toEqual(denied)
    expect(fake.findUser).not.toHaveBeenCalled()
  })
  test('valid tokens stop working when agents are turned off', async () => {
    fake.instance = { agents: false }
    await expect(agentActor(bearer())).rejects.toEqual(
      expect.objectContaining({ message: 'AI agents are turned off on this server', status: 404 }),
    )
    expect(fake.findUser).not.toHaveBeenCalled()
  })
})

describe('agentFromToken', () => {
  test('checks a bare token the same way, hashing it for lookup', async () => {
    expect(await agentFromToken('tok')).toMatchObject({ user: { id: 'u1' }, clientId: AGENT })
    expect(fake.findToken).toHaveBeenCalledWith({ where: { token: hash('tok') } })
  })
  test.each(['', 'two words', 'tab\there'])(
    'refuses a malformed token %j without a lookup',
    async (t) => {
      await expect(agentFromToken(t)).rejects.toEqual(denied)
      expect(fake.findToken).not.toHaveBeenCalled()
    },
  )
})

describe('consentClient', () => {
  test('the desktop app', async () => {
    fake.client = { clientId: 'desktop', name: 'DevDrive Desktop', clientDiscoveryId: null, uri: null }
    expect(await consentClient('desktop')).toEqual({
      clientId: 'desktop',
      name: 'DevDrive Desktop',
      kind: 'desktop',
      verified: null,
      uri: null,
    })
    expect(fake.findClient).toHaveBeenCalledWith({ where: { clientId: 'desktop' } })
  })
  test('an agent identified by a metadata document is vouched for by its host', async () => {
    fake.client = {
      clientId: AGENT,
      name: ' Claude Code ',
      clientDiscoveryId: 'cimd',
      uri: 'https://claude.example/code',
    }
    expect(await consentClient(AGENT)).toEqual({
      clientId: AGENT,
      name: 'Claude Code',
      kind: 'agent',
      verified: 'claude.example',
      uri: 'https://claude.example/code',
    })
  })
  test('a self-registered agent is unverified; only HTTPS websites are shown', async () => {
    fake.client = { clientId: 'abc', name: 'Codex', clientDiscoveryId: null, uri: 'javascript:x' }
    expect(await consentClient('abc')).toMatchObject({ name: 'Codex', verified: null, uri: null })
    fake.client = { clientId: 'abc', name: '', clientDiscoveryId: null, uri: 'http://x.example' }
    expect(await consentClient('abc')).toMatchObject({ name: 'Unnamed app', uri: null })
    fake.client = { clientId: AGENT, name: null, clientDiscoveryId: 'cimd', uri: null }
    expect((await consentClient(AGENT)).name).toBe('claude.example')
  })
  test('unknown and disabled clients are unavailable', async () => {
    const missing = expect.objectContaining({ message: 'Unknown app', status: 404 })
    await expect(consentClient('nope')).rejects.toEqual(missing)
    fake.client = { clientId: 'abc', name: 'X', disabled: true }
    await expect(consentClient('abc')).rejects.toEqual(missing)
  })
})

describe('protectedResourceMetadata', () => {
  test('points agents at the issuer and lists the agent scopes', async () => {
    expect(await protectedResourceMetadata()).toEqual({
      resource: ORIGIN + '/mcp',
      authorization_servers: [ORIGIN + '/api/auth'],
      scopes_supported: ['drive.read', 'drive.write', 'drive.share', 'sites.publish'],
      bearer_methods_supported: ['header'],
      resource_name: 'Team Drive',
    })
    fake.instance = null
    expect((await protectedResourceMetadata()).resource_name).toBe('DevDrive')
  })
})
