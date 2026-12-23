// API keys: which key a request carries, who it acts as, and recording its use. A personal key always
// acts as its owner. Only an instance key can act as other people, and only as the people it was made
// for. What a key may do on the REST API is in packages/domain/src/keyAccess.ts.
import type { ApiKey, User } from '@prisma/client'
import { ACT_AS_HEADER, type ApiScope } from '../../contracts/src/apiKeys'
import { db } from '../../database/src/client'
import { check, Fault } from '../../domain/src/policy'
import type { Agent } from './agents'
import { hash, isAgentScope, secret } from './server'

const PREFIX = 'ddkey_'
export const newSecret = () => PREFIX + secret()

/** Whether a request signs in with an API key. Browsers never add one by themselves. */
export const bearsKey = (r: Request) =>
  (r.headers.get('authorization') ?? '').startsWith('Bearer ' + PREFIX)

/** Changes made with a key carry this in `via`, where an agent's OAuth client id would be. */
export const keyVia = (id: string) => 'key:' + id
export const keyOfVia = (via: string) => (via.startsWith('key:') ? via.slice(4) : null)

/** A working key and the person who made it. */
export type LiveKey = { key: ApiKey; creator: User }

/**
 * The key if it still works: not revoked or expired, and for an instance key, made by someone who is
 * still an administrator.
 */
async function live(key: ApiKey | null, now = new Date()): Promise<LiveKey | null> {
  if (!key || key.revoked || (key.expires && key.expires <= now)) return null
  const creator = await db.user.findUnique({ where: { id: key.creator } })
  return creator && (!key.instance || creator.admin) ? { key, creator } : null
}

/** The key behind a secret; 401 when it doesn't work. */
export async function findKey(value: string): Promise<LiveKey> {
  const found = await live(await db.apiKey.findUnique({ where: { digest: hash(value) } }))
  check(found, 'This API key isn’t valid. It may have expired or been revoked.', 401)
  return found
}
/** The key in a request's `Authorization: Bearer` header. */
export const requestKey = (r: Request) =>
  findKey((r.headers.get('authorization') ?? '').slice('Bearer '.length))

export function requireScope(key: ApiKey, scope: ApiScope) {
  check(key.scopes.includes(scope), 'This API key doesn’t have the ' + scope + ' scope', 403)
}

const mayActAs = (key: ApiKey, user: User) =>
  key.instance && key.scopes.includes('users.impersonate') && (key.anyone || key.users.includes(user.id))

/**
 * The person a request with this key acts as. `named` is who the request asks for, if anyone. Personal
 * keys refuse a name, so a script never believes it acts as someone it doesn't.
 */
export async function subject({ key, creator }: LiveKey, named: string | null): Promise<User> {
  if (!key.instance) {
    check(!named, 'Only instance API keys can act as someone else', 403)
    return creator
  }
  requireScope(key, 'users.impersonate')
  if (!named) throw new Fault('Name the person to act as in the ' + ACT_AS_HEADER + ' header', 400)
  // Handles can't contain "@", so a name is never both.
  const who = named.trim().toLowerCase()
  const user = await db.user.findUnique({
    where: who.includes('@') ? { email: who } : { handle: who },
  })
  // The same answer for people who don't exist, so a limited key can't be used to look for accounts.
  check(user && mayActAs(key, user), 'This API key can’t act as that person', 403)
  return user
}
export const namedUser = (r: Request) => r.headers.get(ACT_AS_HEADER)

/** Whether a key can still act as someone, for work that outlasts the request that started it. */
export async function keyActsAs(id: string, user: string) {
  const found = await live(await db.apiKey.findUnique({ where: { id } }))
  if (!found) return false
  if (!found.key.instance) return found.creator.id === user
  const who = await db.user.findUnique({ where: { id: user } })
  return !!who && mayActAs(found.key, who)
}

const EVERY = 60000
const recorded = new Map<string, number>()
/** Records that a key was used as `user` (empty for administration), at most once a minute. */
export async function recordUse(key: string, user: string, now = Date.now()) {
  const id = key + ':' + user
  if (now - (recorded.get(id) ?? -Infinity) < EVERY) return
  await db.apiKeyUse.upsert({
    where: { key_user: { key, user } },
    create: { key, user },
    update: { last: new Date(now) },
  })
  recorded.delete(id)
  recorded.set(id, now)
  if (recorded.size > 5000) recorded.delete(recorded.keys().next().value!)
}

/** The agent behind an MCP request that signs in with a key. */
export async function keyAgent(r: Request): Promise<Agent> {
  const found = await requestKey(r)
  const { key } = found
  requireScope(key, 'mcp')
  const user = await subject(found, namedUser(r))
  await recordUse(key.id, user.id)
  return {
    user,
    clientId: keyVia(key.id),
    scopes: key.scopes.filter(isAgentScope),
    expiresAt: key.expires,
    key: { name: key.name, scopes: key.scopes as ApiScope[] },
  }
}
