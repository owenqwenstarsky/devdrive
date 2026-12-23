// Settings → Agents: the agents connected to a person's account, and disconnecting one. Runs against
// the in-memory Prisma stand-in; consentClient reads clients through the same fake.
import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('../../database/src/client', async () => {
  const { createMemoryDb } = await import('../../database/src/memory')
  return createMemoryDb()
})
// The memory stand-in's own types: it fills in ids and timestamps that Prisma's create types require.
const { db, write } = (await import('../../database/src/client')) as unknown as ReturnType<
  typeof import('../../database/src/memory').createMemoryDb
>
const { allowAgentScopes, connectedAgents, disconnectAgent } = await import('./agents')
const { AGENT_CLIENT_SCOPES } = await import('./server')

const NOW = new Date('2026-12-17T12:00:00Z')
const at = (hours: number) => new Date(NOW.getTime() + hours * 3600000)
const CLAUDE = 'https://claude.example/oauth/client.json'
const CODEX = 'codex-registered'
const list = (user = 'u1') => write((tx) => connectedAgents(tx, user, NOW))
const disconnect = (clientId: string, user = 'u1') => write((tx) => disconnectAgent(tx, user, clientId))

async function token(
  kind: 'oauthRefreshToken' | 'oauthAccessToken',
  data: {
    clientId: string
    userId?: string
    createdAt: Date
    scopes?: string[]
    expiresAt?: Date
    revoked?: Date
  },
) {
  await (db[kind] as any).create({
    data: { userId: 'u1', scopes: ['offline_access', 'drive.read'], expiresAt: at(24), ...data },
  })
}

beforeEach(async () => {
  for (const t of ['oauthClient', 'oauthAccessToken', 'oauthRefreshToken', 'oauthConsent'] as const)
    await (db[t] as any).deleteMany({})
  await db.oauthClient.create({ data: { clientId: 'desktop', name: 'DevDrive Desktop' } })
  await db.oauthClient.create({
    data: {
      clientId: CLAUDE,
      name: 'Claude Code',
      clientDiscoveryId: 'cimd',
      uri: 'https://claude.example',
    },
  })
  await db.oauthClient.create({ data: { clientId: CODEX, name: 'Codex' } })
})

describe('connectedAgents', () => {
  test('lists agents with live tokens, newest activity first, with their approved access', async () => {
    await db.oauthConsent.create({
      data: {
        clientId: CLAUDE,
        userId: 'u1',
        scopes: ['drive.read'],
        createdAt: at(-48),
        updatedAt: at(-48),
      },
    })
    // A later approval widened the access; the first approval dates the connection.
    await db.oauthConsent.create({
      data: {
        clientId: CLAUDE,
        userId: 'u1',
        scopes: ['offline_access', 'drive.share', 'drive.read', 'drive.write'],
        createdAt: at(-5),
        updatedAt: at(-5),
      },
    })
    await token('oauthRefreshToken', { clientId: CLAUDE, createdAt: at(-5) })
    await token('oauthAccessToken', { clientId: CLAUDE, createdAt: at(-1), expiresAt: at(1) })
    // No stored approval: the tokens' agent scopes are shown, and it connected when it got a token.
    await token('oauthRefreshToken', {
      clientId: CODEX,
      createdAt: at(-2),
      scopes: ['openid', 'drive.write', 'drive.read'],
    })
    // The desktop app is listed under Security & devices, not here.
    await token('oauthRefreshToken', { clientId: 'desktop', createdAt: at(-1), scopes: ['drive.read'] })

    expect(await list()).toEqual([
      {
        clientId: CLAUDE,
        name: 'Claude Code',
        kind: 'agent',
        verified: 'claude.example',
        uri: 'https://claude.example',
        scopes: ['drive.read', 'drive.write', 'drive.share'],
        connected: at(-48).toISOString(),
        active: at(-1).toISOString(),
      },
      {
        clientId: CODEX,
        name: 'Codex',
        kind: 'agent',
        verified: null,
        uri: null,
        scopes: ['drive.read', 'drive.write'],
        connected: at(-2).toISOString(),
        active: at(-2).toISOString(),
      },
    ])
  })

  test('leaves out revoked, expired, other people’s, non-agent and removed clients', async () => {
    await token('oauthRefreshToken', { clientId: CLAUDE, createdAt: at(-3), revoked: at(-2) })
    await token('oauthAccessToken', { clientId: CLAUDE, createdAt: at(-3), expiresAt: at(-1) })
    await token('oauthRefreshToken', { clientId: CODEX, createdAt: at(-1), userId: 'u2' })
    await token('oauthRefreshToken', {
      clientId: CODEX,
      createdAt: at(-1),
      scopes: ['openid', 'profile'],
    })
    await token('oauthRefreshToken', { clientId: 'deleted-client', createdAt: at(-1) })
    await db.oauthClient.create({ data: { clientId: 'off', name: 'Off', disabled: true } })
    await token('oauthRefreshToken', { clientId: 'off', createdAt: at(-1) })
    expect(await list()).toEqual([])
    expect((await list('u2')).map((a) => a.name)).toEqual(['Codex'])
  })
})

test('an OAuth application says who set it up', async () => {
  await db.user.create({ data: { id: 'u9', handle: 'ada' } } as never)
  await db.oauthClient.update({ where: { clientId: CODEX }, data: { userId: 'u9' } })
  await token('oauthRefreshToken', { clientId: CODEX, createdAt: at(-1) })
  expect(await list()).toMatchObject([{ name: 'Codex', by: 'ada' }])
})

describe('disconnectAgent', () => {
  test('revokes the agent’s tokens and forgets its approval, and nothing else', async () => {
    await token('oauthRefreshToken', { clientId: CLAUDE, createdAt: at(-2) })
    await token('oauthAccessToken', { clientId: CLAUDE, createdAt: at(-1) })
    await token('oauthRefreshToken', { clientId: CLAUDE, createdAt: at(-1), userId: 'u2' })
    await token('oauthRefreshToken', { clientId: CODEX, createdAt: at(-1) })
    await db.oauthConsent.create({ data: { clientId: CLAUDE, userId: 'u1', scopes: ['drive.read'] } })
    await db.oauthConsent.create({ data: { clientId: CLAUDE, userId: 'u2', scopes: ['drive.read'] } })

    expect(await disconnect(CLAUDE)).toEqual({ ok: true })
    expect((await list()).map((a) => a.name)).toEqual(['Codex'])
    expect((await list('u2')).map((a) => a.name)).toEqual(['Claude Code'])
    expect(await db.oauthConsent.findMany({ where: { clientId: CLAUDE } })).toMatchObject([
      { userId: 'u2' },
    ])
    const revoked = await db.oauthRefreshToken.findMany({ where: { userId: 'u1', clientId: CLAUDE } })
    expect(revoked.every((t: { revoked: unknown }) => t.revoked instanceof Date)).toBe(true)
  })

  test('an approval alone is enough to disconnect', async () => {
    await db.oauthConsent.create({ data: { clientId: CODEX, userId: 'u1', scopes: ['drive.read'] } })
    expect(await disconnect(CODEX)).toEqual({ ok: true })
    expect(await db.oauthConsent.count()).toBe(0)
  })

  test.each([
    ['an unknown agent', 'nobody'],
    ['an agent already disconnected', CODEX],
    ['the desktop app', 'desktop'],
    ['no agent', ''],
  ])('%s is a 404', async (_, clientId) => {
    await token('oauthRefreshToken', { clientId: 'desktop', createdAt: at(-1) })
    await token('oauthRefreshToken', { clientId: CODEX, createdAt: at(-1), revoked: at(-1) })
    await expect(disconnect(clientId)).rejects.toMatchObject({ message: 'Unknown agent', status: 404 })
    expect(
      (await db.oauthRefreshToken.findMany({ where: { clientId: 'desktop' } }))[0].revoked,
    ).toBeNull()
  })
})

describe('allowAgentScopes', () => {
  const OLD = ['offline_access', 'drive.read', 'drive.write', 'drive.share']
  const scopesOf = async (clientId: string) =>
    (await db.oauthClient.findMany({ where: { clientId } }))[0]?.scopes
  test('widens an agent registered before a scope existed to every agent scope', async () => {
    await db.oauthClient.create({ data: { clientId: 'old-agent', name: 'Old', scopes: OLD } })
    await allowAgentScopes('old-agent')
    expect(await scopesOf('old-agent')).toEqual([...AGENT_CLIENT_SCOPES])
  })
  test('leaves the desktop app, disabled, unknown and up-to-date clients alone', async () => {
    await db.oauthClient.update({
      where: { clientId: 'desktop' },
      data: { scopes: ['drive', 'profile'] },
    })
    await db.oauthClient.create({ data: { clientId: 'off', disabled: true, scopes: OLD } })
    await db.oauthClient.create({ data: { clientId: 'new', scopes: [...AGENT_CLIENT_SCOPES] } })
    const before = (await db.oauthClient.findMany({ where: { clientId: 'new' } }))[0]
    for (const id of ['desktop', 'off', 'new', 'missing', '', null]) await allowAgentScopes(id)
    expect(await scopesOf('desktop')).toEqual(['drive', 'profile'])
    expect(await scopesOf('off')).toEqual(OLD)
    expect((await db.oauthClient.findMany({ where: { clientId: 'new' } }))[0]).toEqual(before)
    expect(await scopesOf('missing')).toBeUndefined()
  })
})
