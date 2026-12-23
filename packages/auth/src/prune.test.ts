// Housekeeping for agent clients: clients that never got a token are deleted after a day; used ones
// and the desktop client stay. Runs against the in-memory Prisma stand-in.
import { expect, test } from 'vitest'
import { createMemoryDb } from '../../database/src/memory'
import { pruneAgentClients } from './agents'

const ids = (rows: { clientId: string }[]) => rows.map((r) => r.clientId)

const NOW = new Date('2026-12-17T12:00:00Z')
const old = new Date(NOW.getTime() - 2 * 86400000)
const fresh = new Date(NOW.getTime() - 3600000)

test('deletes only agent clients that never got a token and are over a day old', async () => {
  const { db, write } = createMemoryDb()
  for (const [clientId, createdAt] of [
    ['desktop', old],
    ['never-used', old],
    ['just-registered', fresh],
    ['revoked-agent', old],
    ['expired-agent', old],
    ['https://agent.example/c.json', old],
  ] as const)
    await db.oauthClient.create({ data: { clientId, createdAt } })
  // An OAuth application someone set up and hasn't used yet.
  await db.oauthClient.create({ data: { clientId: 'app', userId: 'u', createdAt: old } })
  await db.oauthRefreshToken.create({
    data: { clientId: 'revoked-agent', userId: 'u', revoked: old, expiresAt: NOW },
  })
  await db.oauthAccessToken.create({
    data: { clientId: 'expired-agent', userId: 'u', expiresAt: old },
  })
  await db.oauthConsent.create({ data: { clientId: 'never-used', userId: 'u' } })
  await db.oauthClientResource.create({ data: { clientId: 'never-used', resourceId: 'r' } })
  await db.oauthConsent.create({ data: { clientId: 'revoked-agent', userId: 'u' } })

  expect(await write((tx) => pruneAgentClients(tx, NOW))).toBe(2)
  expect(ids(await db.oauthClient.findMany({}))).toEqual([
    'desktop',
    'just-registered',
    'revoked-agent',
    'expired-agent',
    'app',
  ])
  expect(ids(await db.oauthConsent.findMany({}))).toEqual(['revoked-agent'])
  expect(await db.oauthClientResource.count()).toBe(0)
  // Nothing left to prune.
  expect(await write((tx) => pruneAgentClients(tx, NOW))).toBe(0)
})
