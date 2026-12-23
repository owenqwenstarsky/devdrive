// What an API key may do on the REST API. Every operation a key can use is listed here with the scope
// it needs, and anything that isn't listed is refused. So a new operation stays closed to keys until
// someone decides; keyAccess.test.ts fails until they do.
import type { User } from '@prisma/client'
import { isUserScope, type ApiScope } from '../../contracts/src/apiKeys'
import { keyVia, namedUser, recordUse, requestKey, requireScope, subject } from '../../auth/src/keys'
import { throttle } from '../../auth/src/server'
import { db } from '../../database/src/client'
import { need } from './access'
import { forbidden } from './errors'
import { check, Fault } from './policy'
import { holdsPublished } from './sites'

/** Requests a minute for each key and person it acts as. */
export const KEY_RATE = 600

/** `null` marks an operation keys can never use. */
type Needs = Record<string, ApiScope | null>
const each = (ops: string[], scope: ApiScope | null): Needs =>
  Object.fromEntries(ops.map((op) => [op, scope]))

/** POST /items and /shares. */
export const ITEM_OPS: Needs = {
  ...each(
    [
      'detail',
      'asset',
      'links',
      'digest',
      'sizes',
      'activity',
      'comments',
      'notifications',
      'liveState',
      'transfers',
    ],
    'drive.read',
  ),
  ...each(
    [
      'create',
      'star',
      'tag',
      'rename',
      'trash',
      'restore',
      'move',
      'copy',
      'draft',
      'discardDraft',
      'save',
      'label',
      'restoreVersion',
      'comment',
      'commentEdit',
      'commentDelete',
      'commentAttach',
      'resolve',
      'assign',
      'notify',
      'notificationsRead',
      'preference',
      'live',
      'checkpoint',
      'liveRestore',
      'copyTo',
      'moveTo',
      'transferCancel',
    ],
    'drive.write',
  ),
  ...each(['share', 'unshare', 'link', 'unlink'], 'drive.share'),
  admin: 'instance.read',
  config: 'instance.write',
  ...each(['invite', 'quota'], 'users.write'),
  // Signing in, credentials and other keys, so a leaked key can't make itself another way in.
  ...each(
    [
      'security',
      'revoke',
      'token',
      'ssh',
      'agents',
      'disconnectAgent',
      'apiKeys',
      'createApiKey',
      'revokeApiKey',
      'createOauthApp',
      'deleteOauthApp',
    ],
    null,
  ),
  // Deleting for good. Trash and version history keep everything else a key does recoverable.
  ...each(['purge', 'deleteVersion'], null),
}
/** POST /sites. */
export const SITE_OPS: Needs = {
  ...each(['list', 'get', 'versions', 'version', 'files', 'file'], 'drive.read'),
  ...each(['create', 'save', 'settings', 'restore', 'push', 'upload'], 'drive.write'),
  ...each(['publish', 'unpublish', 'rollback'], 'sites.publish'),
  all: 'instance.read',
  ...each(['enable', 'adminUnpublish', 'adminDelete'], 'instance.write'),
}
/** POST /mounts: administering mounted folders. Their files are items. */
export const MOUNT_OPS: Needs = {
  ...each(['roots', 'directories', 'users', 'list'], 'instance.read'),
  ...each(['register', 'update', 'grant', 'revoke', 'rescan', 'trust', 'unregister'], 'mounts.write'),
}
/** POST /git. */
export const GIT_OPS: Needs = {
  ...each(['browse', 'log', 'commit', 'files', 'raw', 'refs', 'review'], 'git.read'),
  ...each(
    [
      'queue',
      'raise',
      'merge',
      'release',
      'unrelease',
      'close',
      'reopen',
      'delete-branch',
      'protect',
      'default',
    ],
    'git.write',
  ),
}
const OPS: Record<string, Needs> = {
  items: ITEM_OPS,
  shares: ITEM_OPS,
  sites: SITE_OPS,
  mounts: MOUNT_OPS,
  git: GIT_OPS,
}
const GETS: Needs = {
  ...each(['items', 'search', 'changes', 'browse', 'download'], 'drive.read'),
  updates: 'instance.read',
}

/** A request to /api/v1/<route>/<id>. */
export type Target = {
  route: string
  id?: string
  method: string
  params: URLSearchParams
  body: () => Promise<unknown>
}
const fields = (body: unknown) =>
  (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>

/** The scope a request needs. Refuses requests no key can make. */
async function needed(t: Target): Promise<ApiScope> {
  const pick = (needs: Needs | undefined, name: unknown) =>
    needs && typeof name === 'string' && Object.hasOwn(needs, name) ? needs[name] : null
  const scope =
    t.route === 'uploads'
      ? 'drive.write'
      : t.method === 'GET'
        ? pick(GETS, t.route)
        : t.method !== 'POST'
          ? null
          : t.route === 'sites' && t.id
            ? 'drive.write'
            : pick(Object.hasOwn(OPS, t.route) ? OPS[t.route] : undefined, fields(await t.body()).op)
  if (!scope) throw forbidden('API keys can’t be used for this')
  return scope
}

const opens = (user: string, id: string) =>
  need(db, user, id, 1, true).then(
    () => true,
    (e) => {
      if (e instanceof Fault) return false
      throw e
    },
  )
/** Whether a request changes what people see at a published site's address. */
async function publishes(t: Target, user: string) {
  if (t.route === 'sites' && t.id) return t.params.get('publish') === '1'
  if (t.method !== 'POST' || !['items', 'shares', 'sites'].includes(t.route)) return false
  const b = fields(await t.body())
  // A copy that replaces what it finds can send a published site to trash. Which items it replaces is
  // known only once it runs, so any published site in the destination counts.
  if ((b.op === 'copyTo' || b.op === 'moveTo') && b.value === 'replace')
    return typeof b.parent === 'string'
      ? (await opens(user, b.parent)) && !!(await holdsPublished(b.parent))
      : (await db.site.count({ where: { owner: user, live: { not: null } } })) > 0
  // Only for items the person can open, so the refusal doesn't reveal others; the operation then says.
  if (typeof b.id !== 'string' || !(await opens(user, b.id))) return false
  if (t.route !== 'sites')
    return (b.op === 'trash' || b.op === 'restore') && !!(await holdsPublished(b.id))
  if (b.op === 'push' || b.op === 'upload') return b.publish === true
  if (b.op !== 'settings' || b.slug === undefined) return false
  const site = await db.site.findUnique({ where: { id: b.id }, select: { live: true, slug: true } })
  return !!site && site.live !== null && site.slug !== b.slug
}

/**
 * Checks a REST request that signs in with an API key. Returns the person it runs as and the `via` to
 * record changes under. Administration runs as the administrator who made the key; everything else as
 * the key's owner, or for an instance key, the person the request names.
 */
export async function keyCaller(r: Request, t: Target): Promise<{ user: User; via: string }> {
  const found = await requestKey(r)
  const { key, creator } = found
  const named = namedUser(r)
  const scope = await needed(t)
  requireScope(key, scope)
  let user = creator
  if (isUserScope(scope)) user = await subject(found, named)
  else
    check(
      !named,
      'Administration can’t be done as someone else. Leave out the X-DevDrive-User header.',
      400,
    )
  throttle('key:' + key.id + ':' + user.id, KEY_RATE)
  if (await publishes(t, user.id)) requireScope(key, 'sites.publish')
  await recordUse(key.id, isUserScope(scope) ? user.id : '')
  return { user, via: keyVia(key.id) }
}
