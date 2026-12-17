import { betterAuth } from 'better-auth'
import { prismaAdapter } from 'better-auth/adapters/prisma'
import { hashPassword } from 'better-auth/crypto'
import { oauthProvider } from '@better-auth/oauth-provider'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { db, write } from '../../database/src/client'
import { check } from '../../domain/src/policy'
export const hash = (value: string) => createHash('sha256').update(value).digest('hex')
export const secret = () => randomBytes(32).toString('base64url')
export const origin = () => new URL(process.env.PUBLIC_URL!).origin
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
    plugins: [provider()],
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
        t.clientId === 'desktop' &&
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

export const provider = () =>
  oauthProvider({
    loginPage: '/login',
    consentPage: '/consent',
    disableJwtPlugin: true,
    storeTokens: { hash },
    scopes: ['profile', 'offline_access', 'drive'],
    clientPrivileges: () => false,
  })
export const desktopClient = () => ({
  id: randomUUID(),
  clientId: 'desktop',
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
