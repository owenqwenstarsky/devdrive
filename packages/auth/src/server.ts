import { betterAuth } from 'better-auth'
import { prismaAdapter } from 'better-auth/adapters/prisma'
import { hashPassword } from 'better-auth/crypto'
import { oauthProvider, type ClientMetadataResourceFetch } from '@better-auth/oauth-provider'
import { cimd } from '@better-auth/cimd'
import { fetchClientMetadataResource } from '@better-auth/cimd/node'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { db, write } from '../../database/src/client'
import { check } from '../../domain/src/policy'
export const hash = (value: string) => createHash('sha256').update(value).digest('hex')
export const secret = () => randomBytes(32).toString('base64url')
export const origin = () => new URL(process.env.PUBLIC_URL!).origin
/** OAuth issuer: better-auth issues opaque tokens under its base path. */
export const issuer = () => origin() + '/api/auth'
/** The MCP endpoint agents call, and the RFC 8707 resource their tokens are issued for. */
export const mcpResource = () => origin() + '/mcp'
/**
 * Scopes for AI agents (MCP clients). The desktop app's `drive` scope is separate: agent tokens never
 * carry it, and `actor()` never accepts agent tokens. `sites.publish` lets an agent publish, unpublish
 * and roll back the person's sites; drafting them needs only `drive.write`.
 */
export const AGENT_SCOPES = ['drive.read', 'drive.write', 'drive.share', 'sites.publish'] as const
export type AgentScope = (typeof AGENT_SCOPES)[number]
export const isAgentScope = (s: string): s is AgentScope =>
  (AGENT_SCOPES as readonly string[]).includes(s)
/** The only OAuth client that may call /api/v1 and /api/collab with a bearer token. */
export const DESKTOP = 'desktop'
function create() {
  check(
    process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32,
    'Configure auth secret',
    503,
  )
  return betterAuth({
    baseURL: origin(),
    // Enrollment assigns the Git handle. Profile updates must never change it.
    user: {
      additionalFields: { handle: { type: 'string', required: true, input: false, unique: true } },
    },
    database: prismaAdapter(db, { provider: 'postgresql' }),
    emailAndPassword: { enabled: true, disableSignUp: true },
    rateLimit: { enabled: true, window: 60, max: 100 },
    plugins: plugins(),
  })
}
// Next.js can load this module once per route bundle. Keep the auth instance (and its in-memory
// rate limiter) and the attempt counters on globalThis so every route shares one copy.
const shared = globalThis as typeof globalThis & {
  [k: symbol]: unknown
}
const AUTH = Symbol.for('devdrive.auth'),
  ATTEMPTS = Symbol.for('devdrive.auth.attempts')
export const auth = () => (shared[AUTH] ??= create()) as ReturnType<typeof create>
const attempts = (shared[ATTEMPTS] ??= new Map<string, number[]>()) as Map<string, number[]>
export function throttle(key: string, max = 12) {
  const now = Date.now(),
    entries = (attempts.get(key) ?? []).filter((t) => now - t < 60000)
  check(entries.length < max, 'Try again later', 429)
  attempts.set(key, [...entries, now])
  if (attempts.size > 5000) attempts.delete(attempts.keys().next().value!)
}
export function sameOrigin(r: Request) {
  check(
    r.headers.get('origin') === origin() ||
      (!r.headers.get('origin') && r.headers.get('x-devdrive') === '1'),
    'Invalid origin',
  )
}
export async function actor(r: Request) {
  const token = r.headers.get('authorization')
  if (token) {
    check(token.startsWith('Bearer '), 'Sign in', 401)
    const t = await db.oauthAccessToken.findUnique({ where: { token: hash(token.slice(7)) } })
    check(
      t?.userId &&
        t.clientId === DESKTOP &&
        t.scopes.includes('drive') &&
        !t.revoked &&
        t.expiresAt > new Date(),
      'Sign in',
      401,
    )
    return db.user.findUniqueOrThrow({ where: { id: t.userId } })
  }
  const session = await auth().api.getSession({ headers: r.headers })
  check(session, 'Sign in', 401)
  return db.user.findUniqueOrThrow({ where: { id: session.user.id } })
}
export async function enroll(input: unknown) {
  throttle('enroll')
  const { handle, email, password, code } = z
    .object({
      handle: z.string().regex(/^[a-z][a-z0-9-]{1,38}$/),
      email: z.email().toLowerCase(),
      password: z.string().min(12).max(128),
      code: z.string().max(256),
    })
    .parse(input)
  const digest = await hashPassword(password)
  return write(async (tx) => {
    const admin = !(await tx.instance.count())
    if (admin) {
      const key = process.env.BOOTSTRAP_SECRET
      check(
        key && key.length >= 24,
        'Setup isn’t enabled. Set BOOTSTRAP_SECRET (24 or more characters) in the server configuration.',
      )
      check(
        timingSafeEqual(Buffer.from(hash(code)), Buffer.from(hash(key))),
        'Setup code is incorrect. Use the BOOTSTRAP_SECRET value from the server configuration.',
      )
      await tx.instance.create({ data: { id: 1 } })
      await tx.oauthClient.create({ data: desktopClient() })
    } else {
      const deleted = await tx.invitation.deleteMany({
        where: { id: hash(code), email, expires: { gt: new Date() } },
      })
      check(
        deleted.count === 1,
        'This invitation is invalid or expired, or it was created for a different email address.',
      )
    }
    const now = new Date(),
      id = randomUUID()
    await tx.user.create({
      data: {
        id,
        name: handle,
        handle,
        email,
        admin,
        emailVerified: false,
        createdAt: now,
        updatedAt: now,
      },
    })
    await tx.account.create({
      data: {
        id: randomUUID(),
        providerId: 'credential',
        accountId: id,
        userId: id,
        password: digest,
        createdAt: now,
        updatedAt: now,
      },
    })
    return { ok: true }
  })
}

/** Scopes an agent client may hold: the agent scopes, plus refresh tokens. */
export const AGENT_CLIENT_SCOPES = ['offline_access', ...AGENT_SCOPES]
export const provider = () =>
  oauthProvider({
    loginPage: '/login',
    consentPage: '/consent',
    disableJwtPlugin: true,
    storeTokens: { hash },
    scopes: ['profile', 'offline_access', 'drive', ...AGENT_SCOPES],
    // Discovery lists what agents may ask for. `drive` and `profile` belong to the desktop client.
    advertisedMetadata: { scopes_supported: AGENT_CLIENT_SCOPES },
    clientPrivileges: () => false,
    // Agents identify themselves with a Client ID Metadata Document (the cimd plugin) or register
    // themselves (RFC 7591). Either way they are public clients limited to the agent scopes, and
    // only a person's consent grants them anything.
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    clientRegistrationDefaultScopes: AGENT_CLIENT_SCOPES,
    clientRegistrationDefaultApplicationType: 'infer',
    // Agent tokens are bound to the MCP endpoint (RFC 8707). Scopes outside allowedScopes are dropped
    // from a token for this resource, so `drive` can never reach /mcp.
    resources: [
      { identifier: mcpResource(), name: 'DevDrive agents', allowedScopes: AGENT_CLIENT_SCOPES },
    ],
    resourceSeedMode: 'overwrite',
    enforcePerClientResources: false,
  })
/**
 * Whether DevDrive fetches agents' Client ID Metadata Documents. On by default. Servers that can't
 * reach the internet set DEVDRIVE_AGENT_DISCOVERY=0: discovery isn't advertised, so agents register
 * themselves instead of failing to sign in.
 */
export const clientDiscovery = () => process.env.DEVDRIVE_AGENT_DISCOVERY !== '0'
/**
 * The oauth-provider plugin and Client ID Metadata Document discovery. `fetch` is the metadata
 * transport: the default resolves DNS once, refuses private addresses and redirects.
 */
export const plugins = (fetch: ClientMetadataResourceFetch = fetchClientMetadataResource) => [
  provider(),
  ...(clientDiscovery()
    ? [cimd({ fetchClientMetadataResource: fetch, metadataProfile: 'mcp-2026-07-28' })]
    : []),
]
export const desktopClient = () => ({
  id: randomUUID(),
  clientId: DESKTOP,
  name: 'DevDrive Desktop',
  applicationType: 'native',
  tokenEndpointAuthMethod: 'none',
  redirectUris: ['http://127.0.0.1/callback'],
  requirePKCE: true,
  grantTypes: ['authorization_code', 'refresh_token'],
  responseTypes: ['code'],
  scopes: ['profile', 'offline_access', 'drive'],
  createdAt: new Date(),
  updatedAt: new Date(),
})
