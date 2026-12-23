// Making, listing and revoking API keys. People manage their own; administrators manage the
// instance's. None of this is available to a request that itself signs in with a key.
import type { ApiKey, User } from '@prisma/client'
import { z } from 'zod'
import {
  isApiScope,
  isUserScope,
  withImplied,
  type ActedAs,
  type ApiKeyInfo,
  type ApiKeyList,
  type ApiScope,
  type NewApiKey,
} from '../../contracts/src/apiKeys'
import type { Tx } from '../../database/src/client'
import { newSecret } from '../../auth/src/keys'
import { hash } from '../../auth/src/server'
import { event } from './access'
import { check, name } from './policy'

export const apiKeyOps = new Set(['apiKeys', 'createApiKey', 'revokeApiKey'])

/** How long a key lasts unless its maker chooses otherwise. */
export const DEFAULT_DAYS = 90
const listSpec = z.object({ instance: z.boolean().default(false) })
const createSpec = z.object({
  name: z.string(),
  scopes: z.array(z.string().refine(isApiScope, 'Unknown scope')).min(1, 'Choose at least one scope'),
  instance: z.boolean().default(false),
  /** Null for a key that never expires. */
  days: z.int().min(1).max(3650).nullable().default(DEFAULT_DAYS),
  anyone: z.boolean().default(false),
  users: z.array(z.string().max(100)).max(1000).default([]),
})

export async function apiKeyCommand(tx: Tx, me: User, op: string, body: unknown) {
  if (op === 'apiKeys') {
    const { instance } = listSpec.parse(body)
    check(!instance || me.admin, 'Administrators only')
    return list(tx, me, instance)
  }
  if (op === 'createApiKey') return create(tx, me, createSpec.parse(body))
  const { id } = z.object({ id: z.string().min(1).max(100) }).parse(body)
  check(await revokeKey(tx, me, id), 'Unknown API key', 404)
  return { ok: true }
}

async function list(tx: Tx, me: User, instance: boolean): Promise<ApiKeyList> {
  const rows = await tx.apiKey.findMany({
    where: { instance, revoked: null, ...(instance ? {} : { creator: me.id }) },
    orderBy: { created: 'desc' },
  })
  return { keys: await describe(tx, rows), acted: instance ? [] : await actedAs(tx, me.id) }
}

async function describe(tx: Tx, rows: ApiKey[]): Promise<ApiKeyInfo[]> {
  const uses = await tx.apiKeyUse.findMany({ where: { key: { in: rows.map((k) => k.id) } } })
  const handles = await handlesOf(
    tx,
    rows.flatMap((k) => [k.creator, ...k.users]),
  )
  return rows.map((k) => {
    const used = uses.filter((u) => u.key === k.id).map((u) => u.last.getTime())
    return {
      id: k.id,
      name: k.name,
      hint: k.hint,
      instance: k.instance,
      scopes: k.scopes.filter(isApiScope),
      anyone: k.anyone,
      users: k.users.flatMap((id) => (handles.has(id) ? [{ id, handle: handles.get(id)! }] : [])),
      creator: handles.get(k.creator) ?? '',
      created: k.created.toISOString(),
      expires: k.expires?.toISOString() ?? null,
      expired: !!k.expires && k.expires <= new Date(),
      used: used.length ? new Date(Math.max(...used)).toISOString() : null,
    }
  })
}

/** Instance keys that acted as someone, revoked ones included, most recent first. */
async function actedAs(tx: Tx, user: string): Promise<ActedAs[]> {
  const uses = await tx.apiKeyUse.findMany({ where: { user }, orderBy: { last: 'desc' } })
  const keys = await tx.apiKey.findMany({
    where: { id: { in: uses.map((u) => u.key) }, instance: true },
  })
  const handles = await handlesOf(
    tx,
    keys.map((k) => k.creator),
  )
  return uses.flatMap((u) => {
    const key = keys.find((k) => k.id === u.key)
    return key
      ? [
          {
            name: key.name,
            creator: handles.get(key.creator) ?? '',
            first: u.first.toISOString(),
            last: u.last.toISOString(),
          },
        ]
      : []
  })
}

async function handlesOf(tx: Tx, ids: string[]) {
  const users = await tx.user.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, handle: true },
  })
  return new Map(users.map((u) => [u.id, u.handle]))
}

/** Makes a key for `me`, or for the instance when an administrator asks. */
export async function create(
  tx: Tx,
  me: User,
  q: Omit<z.infer<typeof createSpec>, 'scopes'> & { scopes: ApiScope[] },
): Promise<NewApiKey> {
  const label = name(q.name)
  const scopes = withImplied(q.scopes)
  const forPeople = scopes.some(isUserScope)
  const impersonates = scopes.includes('users.impersonate')
  check(
    !scopes.includes('mcp') || scopes.includes('drive.read') || scopes.includes('git.read'),
    'MCP needs access to files or repositories too',
    400,
  )
  if (q.instance) {
    check(me.admin, 'Administrators only')
    // A person's files are only ever reached as that person, so these scopes need each other.
    check(
      forPeople === impersonates,
      forPeople
        ? 'An instance key reaches files and repositories by acting as people. Add that scope too.'
        : 'Choose what the key may do as the people it acts as',
      400,
    )
    check(!impersonates || q.anyone || q.users.length, 'Choose who this key can act as', 400)
  } else check(scopes.every(isUserScope), 'Only instance API keys can have that scope', 400)
  const users = impersonates && !q.anyone ? [...new Set(q.users)] : []
  check(
    (await tx.user.count({ where: { id: { in: users } } })) === users.length,
    'One of the people chosen no longer has an account',
    400,
  )
  const secret = newSecret()
  const key = await tx.apiKey.create({
    data: {
      digest: hash(secret),
      hint: secret.slice(-4),
      name: label,
      creator: me.id,
      instance: q.instance,
      scopes,
      anyone: impersonates && q.anyone,
      users,
      expires: q.days === null ? null : new Date(Date.now() + q.days * 86400000),
    },
  })
  await event(tx, me.id, 'createApiKey')
  return { key: (await describe(tx, [key]))[0], secret }
}

/** Revokes one of the person's keys, or any instance key for an administrator. False if there is none. */
export async function revokeKey(tx: Tx, me: User, id: string) {
  const key = await tx.apiKey.findUnique({ where: { id } })
  if (!key || key.revoked || !(key.instance ? me.admin : key.creator === me.id)) return false
  await tx.apiKey.update({ where: { id }, data: { revoked: new Date() } })
  await event(tx, me.id, 'revokeApiKey')
  return true
}

const isGitOnly = (k: ApiKey) => k.scopes.every((s) => s.startsWith('git.'))
/**
 * Keys that only work for Git, as desktop apps from before API keys expect them on their Security
 * page. Those apps call them access tokens, and make and revoke them with `token` and `revoke`.
 */
export async function gitTokens(tx: Tx, user: string) {
  const rows = await tx.apiKey.findMany({
    where: { creator: user, instance: false, revoked: null },
    orderBy: { created: 'desc' },
  })
  return rows.filter(isGitOnly).map((k) => ({
    id: k.id,
    user,
    label: k.name,
    kind: 'token',
    write: k.scopes.includes('git.write'),
    created: k.created,
  }))
}
export async function createGitToken(tx: Tx, me: User, label: string, push: boolean) {
  const { secret } = await create(tx, me, {
    name: label,
    scopes: [push ? 'git.write' : 'git.read'],
    instance: false,
    // Those apps don't show when a token ends, so it doesn't.
    days: null,
    anyone: false,
    users: [],
  })
  return secret
}
