// Auth server helpers: instance configuration, request origin checks, bearer/session actors and throttling.
// better-auth and Prisma are replaced with fakes; no network or database.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Fault } from '../../domain/src/policy'

const fake = vi.hoisted(() => ({
  config: undefined as any,
  providerOptions: undefined as any,
  cimdOptions: undefined as any,
  transport: vi.fn(),
  session: null as null | { user: { id: string } },
  getSession: vi.fn(),
  token: undefined as any,
  findToken: vi.fn(),
  findUser: vi.fn(),
}))
vi.mock('better-auth', () => ({
  betterAuth: (config: unknown) => {
    fake.config = config
    return { api: { getSession: fake.getSession } }
  },
}))
vi.mock('better-auth/adapters/prisma', () => ({
  prismaAdapter: (db: unknown, options: unknown) => ({ adapter: 'prisma', db, options }),
}))
vi.mock('@better-auth/oauth-provider', () => ({
  oauthProvider: (options: unknown) => {
    fake.providerOptions = options
    return { id: 'oauth-provider' }
  },
}))
vi.mock('@better-auth/cimd', () => ({
  cimd: (options: unknown) => {
    fake.cimdOptions = options
    return { id: 'cimd' }
  },
}))
vi.mock('@better-auth/cimd/node', () => ({ fetchClientMetadataResource: fake.transport }))
vi.mock('../../database/src/client', () => ({
  db: {
    oauthAccessToken: { findUnique: fake.findToken },
    user: { findUniqueOrThrow: fake.findUser },
  },
  write: vi.fn(),
}))

const server = await import('./server')
const { actor, auth, hash, origin, sameOrigin, throttle, provider, plugins } = server

const ORIGIN = 'https://drive.example.test'
const request = (headers: Record<string, string>) => new Request(ORIGIN + '/api/v1/items', { headers })
const AUTH = Symbol.for('devdrive.auth')

beforeEach(() => {
  vi.stubEnv('PUBLIC_URL', ORIGIN + '/some/path')
  vi.stubEnv('BETTER_AUTH_SECRET', 's'.repeat(32))
  fake.getSession.mockReset().mockImplementation(async () => fake.session)
  fake.session = null
  fake.token = undefined
  fake.findToken.mockReset().mockImplementation(async () => fake.token)
  fake.findUser.mockReset().mockImplementation(async ({ where }) => ({ id: where.id, handle: 'h' }))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
  delete (globalThis as Record<symbol, unknown>)[AUTH]
})

describe('auth instance', () => {
  test('refuses to start without a strong secret', () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'short')
    expect(() => auth()).toThrow(
      expect.objectContaining({ message: 'Configure auth secret', status: 503 }),
    )
    vi.stubEnv('BETTER_AUTH_SECRET', '')
    expect(() => auth()).toThrow(Fault)
  })
  test('is configured from PUBLIC_URL, Prisma and the OAuth provider, and created once', () => {
    const first = auth()
    expect(auth()).toBe(first)
    expect(fake.config).toMatchObject({
      baseURL: ORIGIN,
      user: {
        additionalFields: { handle: { type: 'string', required: true, input: false, unique: true } },
      },
      database: { adapter: 'prisma', options: { provider: 'postgresql' } },
      emailAndPassword: { enabled: true, disableSignUp: true },
      rateLimit: { enabled: true, window: 60, max: 100 },
      plugins: [{ id: 'oauth-provider' }, { id: 'cimd' }],
    })
    expect(fake.cimdOptions).toEqual({
      fetchClientMetadataResource: fake.transport,
      metadataProfile: 'mcp-2026-07-28',
    })
  })
  test('OAuth provider hashes stored tokens and grants no client privileges', () => {
    provider()
    expect(fake.providerOptions).toMatchObject({
      loginPage: '/login',
      consentPage: '/consent',
      disableJwtPlugin: true,
      scopes: [
        'profile',
        'offline_access',
        'drive',
        'drive.read',
        'drive.write',
        'drive.share',
        'sites.publish',
      ],
    })
    expect(fake.providerOptions.storeTokens.hash('abc')).toBe(hash('abc'))
    expect(fake.providerOptions.clientPrivileges()).toBe(false)
  })
  test('agents register or identify themselves and are limited to agent scopes for /mcp', () => {
    provider()
    const agent = ['offline_access', 'drive.read', 'drive.write', 'drive.share', 'sites.publish']
    expect(fake.providerOptions).toMatchObject({
      advertisedMetadata: { scopes_supported: agent },
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultScopes: agent,
      clientRegistrationDefaultApplicationType: 'infer',
      resources: [{ identifier: ORIGIN + '/mcp', name: 'DevDrive agents', allowedScopes: agent }],
      resourceSeedMode: 'overwrite',
      enforcePerClientResources: false,
    })
    expect(fake.providerOptions.clientRegistrationDefaultScopes).not.toContain('drive')
  })
  test('a metadata transport can be supplied', () => {
    const other = vi.fn()
    expect(plugins(other)).toEqual([{ id: 'oauth-provider' }, { id: 'cimd' }])
    expect(fake.cimdOptions.fetchClientMetadataResource).toBe(other)
  })
  test('DEVDRIVE_AGENT_DISCOVERY=0 turns metadata discovery off', () => {
    expect(server.clientDiscovery()).toBe(true)
    vi.stubEnv('DEVDRIVE_AGENT_DISCOVERY', '0')
    expect(server.clientDiscovery()).toBe(false)
    expect(plugins()).toEqual([{ id: 'oauth-provider' }])
  })
  test('origin is the PUBLIC_URL origin', () => expect(origin()).toBe(ORIGIN))
  test('the issuer, MCP resource and agent scopes derive from it', () => {
    expect(server.issuer()).toBe(ORIGIN + '/api/auth')
    expect(server.mcpResource()).toBe(ORIGIN + '/mcp')
    expect(server.AGENT_SCOPES).toEqual(['drive.read', 'drive.write', 'drive.share', 'sites.publish'])
    expect(['drive.read', 'drive.share', 'drive', 'profile'].map(server.isAgentScope)).toEqual([
      true,
      true,
      false,
      false,
    ])
  })
})

describe('sameOrigin', () => {
  test('accepts the configured origin', () => {
    expect(() => sameOrigin(request({ origin: ORIGIN }))).not.toThrow()
  })
  test('accepts origin-less requests only from the desktop/CLI marker', () => {
    expect(() => sameOrigin(request({ 'x-devdrive': '1' }))).not.toThrow()
    expect(() => sameOrigin(request({}))).toThrow(
      expect.objectContaining({ message: 'Invalid origin', status: 403 }),
    )
    expect(() => sameOrigin(request({ 'x-devdrive': '0' }))).toThrow('Invalid origin')
  })
  test('rejects other origins even with the marker', () => {
    expect(() => sameOrigin(request({ origin: 'https://evil.test', 'x-devdrive': '1' }))).toThrow(
      'Invalid origin',
    )
  })
})

describe('actor', () => {
  const valid = () => ({
    userId: 'u1',
    clientId: 'desktop',
    scopes: ['profile', 'drive'],
    revoked: null,
    expiresAt: new Date(Date.now() + 60000),
  })
  const bearer = (t = 'tok') => request({ authorization: 'Bearer ' + t })
  const denied = expect.objectContaining({ message: 'Sign in', status: 401 })

  test('a valid desktop bearer token resolves its user by hashed token', async () => {
    fake.token = valid()
    expect(await actor(bearer('tok'))).toEqual({ id: 'u1', handle: 'h' })
    expect(fake.findToken).toHaveBeenCalledWith({ where: { token: hash('tok') } })
    expect(fake.findUser).toHaveBeenCalledWith({ where: { id: 'u1' } })
    expect(fake.getSession).not.toHaveBeenCalled()
  })
  test('non-bearer authorization is refused without a lookup', async () => {
    await expect(actor(request({ authorization: 'Basic abc' }))).rejects.toEqual(denied)
    expect(fake.findToken).not.toHaveBeenCalled()
  })
  test.each([
    ['unknown', () => null],
    ['without user', () => ({ ...valid(), userId: null })],
    ['other client', () => ({ ...valid(), clientId: 'web' })],
    [
      'agent',
      () => ({
        ...valid(),
        clientId: 'https://agent.example/c.json',
        scopes: ['drive.read', 'drive.write'],
      }),
    ],
    ['missing drive scope', () => ({ ...valid(), scopes: ['profile'] })],
    ['revoked', () => ({ ...valid(), revoked: new Date() })],
    ['expired', () => ({ ...valid(), expiresAt: new Date(Date.now() - 1) })],
  ])('%s tokens are refused', async (_name, token) => {
    fake.token = token()
    await expect(actor(bearer())).rejects.toEqual(denied)
    expect(fake.findUser).not.toHaveBeenCalled()
  })
  test('cookie sessions resolve through better-auth', async () => {
    fake.session = { user: { id: 'u2' } }
    const r = request({ cookie: 'a=b' })
    expect(await actor(r)).toEqual({ id: 'u2', handle: 'h' })
    expect(fake.getSession).toHaveBeenCalledWith({ headers: r.headers })
  })
  test('no session means sign in', async () => {
    await expect(actor(request({}))).rejects.toEqual(denied)
    expect(fake.findUser).not.toHaveBeenCalled()
  })
})

describe('throttle', () => {
  test('allows max attempts per minute, then recovers', () => {
    vi.useFakeTimers({ now: 0 })
    throttle('window', 2)
    throttle('window', 2)
    expect(() => throttle('window', 2)).toThrow(
      expect.objectContaining({ message: 'Try again later', status: 429 }),
    )
    vi.setSystemTime(60000)
    expect(() => throttle('window', 2)).not.toThrow()
  })
  test('keys are independent and default to 12 attempts', () => {
    for (let i = 0; i < 12; i++) throttle('twelve')
    expect(() => throttle('twelve')).toThrow('Try again later')
    expect(() => throttle('other')).not.toThrow()
  })
  test('forgets the oldest key once more than 5000 are tracked', () => {
    throttle('oldest', 1)
    expect(() => throttle('oldest', 1)).toThrow()
    for (let i = 0; i < 5000; i++) throttle('filler' + i, 1)
    expect(() => throttle('oldest', 1)).not.toThrow()
  })
})
