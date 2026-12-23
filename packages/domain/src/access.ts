import type { Tx } from '../../database/src/client'
import type { Member } from '../../contracts/src/client'
import { stamp } from './attribution'
import {
  check,
  access,
  chain,
  capabilities,
  canComment,
  mountLevel,
  mountedAccess,
  mountedCapabilities,
  type NodeInfo,
} from './policy'
export async function path(tx: Tx, id: string) {
  const list = [],
    seen = new Set<string>()
  let key: string | null = id
  while (key) {
    const x: (import('@prisma/client').Item & { grants: import('@prisma/client').Grant[] }) | null =
      await tx.item.findUnique({ where: { id: key }, include: { grants: true } })
    check(x && !seen.has(key), 'Unknown item', 404)
    list.push(x)
    seen.add(key)
    key = x.parent
  }
  return list
}
export async function need(tx: Tx, user: string, id: string, level = 1, trash = false) {
  const rows = await path(tx, id)
  const effective = rows[0].mount ? await mountedLevel(tx, user, rows, trash) : access(rows, user, trash)
  check(effective >= level, 'Item unavailable', 404)
  return rows[0]
}
/**
 * Load an item and the caller's capabilities; 404 when the caller cannot view it. Mounted items
 * take their capabilities from the caller's current mount role, so comments, activity and
 * notifications follow mount membership and revocation applies at once.
 */
export async function capable(tx: Tx, user: string, id: string, trash = false) {
  const rows = await path(tx, id)
  const caps = rows[0].mount
    ? mountedCapabilities(await mountedLevel(tx, user, rows, trash))
    : capabilities(rows, user, trash)
  check(caps.view, 'Item unavailable', 404)
  return { item: rows[0], caps, path: rows }
}
/**
 * Whether an item is a published site, or a folder with one in it: trashing it takes the site offline
 * and restoring it puts the site back. Sites are never in mounted folders, so those aren't searched.
 */
export async function holdsPublished(tx: Tx, id: string): Promise<'site' | 'folder' | null> {
  const x = await tx.item.findUnique({ where: { id }, select: { kind: true, mount: true } })
  if (!x || x.mount) return null
  const sites: string[] = x.kind === 'site' ? [id] : []
  let frontier = x.kind === 'folder' ? [id] : []
  // Trashing marks only the folder, so its contents go offline and come back with it. Items
  // trashed on their own stay in trash either way.
  while (frontier.length) {
    const children = await tx.item.findMany({
      where: { parent: { in: frontier }, trashed: null },
      select: { id: true, kind: true },
    })
    sites.push(...children.filter((c) => c.kind === 'site').map((c) => c.id))
    frontier = children.filter((c) => c.kind === 'folder').map((c) => c.id)
  }
  if (!sites.length) return null
  const live = await tx.site.count({ where: { id: { in: sites }, live: { not: null } } })
  return live ? (x.kind === 'site' ? 'site' : 'folder') : null
}

/** The caller's level for a mount, re-read on every request so revocation applies at once. */
export async function mountRole(tx: Tx, user: string, mount: string) {
  const m = await tx.mount.findUnique({ where: { id: mount } })
  if (!m) return { mount: null, level: 0 }
  const grant = await tx.mountGrant.findUnique({ where: { mount_user: { mount, user } } })
  const me = await tx.user.findUnique({ where: { id: user } })
  return { mount: m, level: mountLevel(m, grant, !!me?.admin) }
}
async function mountedLevel(
  tx: Tx,
  user: string,
  rows: Awaited<ReturnType<typeof path>>,
  trash: boolean,
) {
  const entry = await tx.mountedEntry.findUnique({ where: { item: rows[0].id } })
  if (entry?.missing) return 0
  return mountedAccess(rows, (await mountRole(tx, user, rows[0].mount!)).level, trash)
}
export async function visible(tx: Tx, user: string, q = '', hits: string[] = []) {
  const rows = await tx.item.findMany({
    where: { mount: null },
    include: { grants: true },
    orderBy: [{ updated: 'desc' }, { id: 'asc' }],
  })
  const map = new Map(rows.map((x) => [x.id, x]))
  const stars = new Set((await tx.favorite.findMany({ where: { user } })).map((x) => x.item))
  const managed = rows.flatMap(({ grants, ...x }) => {
    const list = chain(map, x.id),
      level = access(list, user, true)
    if (!level || list.slice(1).some((n) => n.trashed)) return []
    return [
      {
        ...x,
        parent: list.length > 1 && access(list.slice(1), user) ? x.parent : null,
        size: Number(x.size),
        level,
        comment: canComment(list, user, true),
        live: x.live,
        star: stars.has(x.id),
        // My Drive trash expiry follows instance retention and is derived by the client.
        expires: null as Date | null,
      },
    ]
  })
  return [...managed, ...(await mountedVisible(tx, user, stars, q, hits))]
}
/**
 * Mounted content is browsed per folder, so the inventory only carries mount roots, starred
 * and recent mounted items, Git repositories, top-level mounted trash, and name and full-text
 * matches for a search.
 */
export async function mountedVisible(
  tx: Tx,
  user: string,
  stars: Set<string>,
  q = '',
  hits: string[] = [],
) {
  const me = await tx.user.findUnique({ where: { id: user } })
  const mounts = await tx.mount.findMany({ where: { disabled: false } })
  const grants = await tx.mountGrant.findMany({ where: { user } })
  const levels = new Map<string, number>()
  for (const m of mounts) {
    const level = mountLevel(
      m,
      grants.find((g) => g.mount === m.id),
      !!me?.admin,
    )
    if (level) levels.set(m.id, level)
  }
  if (!levels.size) return []
  const ids = [...levels.keys()],
    scope = { mount: { in: ids } }
  // Repositories found on the host, for the Repositories view.
  const repos = await tx.mountedEntry.findMany({
    where: { ...scope, repo: { not: null }, missing: null },
    take: 200,
  })
  const batches = await Promise.all([
    tx.item.findMany({
      where: { id: { in: mounts.filter((m) => levels.has(m.id)).map((m) => m.item) } },
    }),
    tx.item.findMany({ where: { ...scope, id: { in: [...stars] } } }),
    tx.item.findMany({ where: { ...scope, trashed: null, id: { in: repos.map((e) => e.item) } } }),
    tx.item.findMany({
      where: { ...scope, trashed: null, kind: 'file' },
      orderBy: [{ updated: 'desc' }, { id: 'asc' }],
      take: 50,
    }),
    tx.item.findMany({ where: { ...scope, trashed: { not: null } }, take: 500 }),
    q
      ? tx.item.findMany({
          where: { ...scope, trashed: null, name: { contains: q, mode: 'insensitive' } },
          take: 100,
        })
      : [],
    hits.length
      ? tx.item.findMany({ where: { ...scope, trashed: null, id: { in: hits.slice(0, 500) } } })
      : [],
  ])
  const seen = new Set<string>(),
    out = []
  for (const x of batches.flat()) {
    if (seen.has(x.id)) continue
    seen.add(x.id)
    const chain = await path(tx, x.id)
    const entry = await tx.mountedEntry.findUnique({ where: { item: x.id } })
    if (entry?.missing || mountedAccess(chain, 1, true) === 0) continue
    const expires = x.trashed
      ? ((await tx.mountTrashEntry.findUnique({ where: { item: x.id } }))?.expires ?? null)
      : null
    out.push({
      ...x,
      expires,
      size: Number(x.size),
      level: levels.get(x.mount!)!,
      star: stars.has(x.id),
      repo: entry?.repo ?? null,
    })
  }
  return out
}
/** People with access through this path (owner plus grants up the folder chain), for mentions. */
export function memberAccess(path: NodeInfo[]) {
  if (!path.length) return []
  const ids = new Set([path[0].owner, ...path.flatMap((x) => x.grants.map((g) => g.user))])
  return [...ids].flatMap((id) => {
    const caps = capabilities(path, id)
    return caps.view ? [{ id, level: caps.level, comment: caps.comment }] : []
  })
}
/**
 * People who can open an item. Mounted items list every administrator plus the mount's members,
 * with their current mount level; everyone with access may comment.
 */
export async function accessList(tx: Tx, path: (NodeInfo & { mount?: string | null })[]) {
  const mount = path[0]?.mount
  if (!mount) return memberAccess(path)
  const m = await tx.mount.findUnique({ where: { id: mount } })
  if (!m || mountedAccess(path, 1, true) === 0) return []
  const grants = await tx.mountGrant.findMany({ where: { mount } })
  const admins = await tx.user.findMany({ where: { admin: true }, select: { id: true } })
  const out = new Map<string, { id: string; level: number; comment: boolean }>()
  for (const a of admins) out.set(a.id, { id: a.id, level: mountLevel(m, null, true), comment: true })
  for (const g of grants)
    if (!out.has(g.user)) {
      const level = mountLevel(m, g, false)
      if (level) out.set(g.user, { id: g.user, level, comment: true })
    }
  return [...out.values()].filter((x) => x.level > 0)
}
/** Resolve members to handles. Emails are shown only to people who can share (they manage access). */
export async function members(
  tx: Tx,
  path: (NodeInfo & { mount?: string | null })[],
  showEmail: boolean,
): Promise<Member[]> {
  const list = await accessList(tx, path)
  const users = new Map(
    (
      await tx.user.findMany({
        where: { id: { in: list.map((m) => m.id) } },
        select: { id: true, handle: true, email: true },
      })
    ).map((u) => [u.id, u]),
  )
  return list.flatMap((m) => {
    const u = users.get(m.id)
    return u ? [{ ...m, handle: u.handle, ...(showEmail && { email: u.email }) }] : []
  })
}
export async function quota(tx: Tx, owner: string, extra: bigint, except?: string) {
  const user = await tx.user.findUniqueOrThrow({ where: { id: owner } })
  const files =
    (await tx.revision.aggregate({ where: { target: { owner } }, _sum: { size: true } }))._sum.size ?? 0n
  // Sites count their drafts, every stored document version (source plus rendered page), and the files
  // of files versions, each stored once per site however many versions use it.
  const drafts = (await tx.site.aggregate({ where: { owner }, _sum: { draftBytes: true } }))._sum
    .draftBytes
  const versions = (
    await tx.siteVersion.aggregate({
      where: { target: { owner }, format: { not: 'files' } },
      _sum: { bytes: true },
    })
  )._sum.bytes
  const blobs =
    (await tx.siteBlob.aggregate({ where: { target: { owner } }, _sum: { size: true } }))._sum.size ?? 0n
  const used = files + BigInt(drafts ?? 0) + BigInt(versions ?? 0) + blobs
  const pending =
    (
      await tx.upload.aggregate({
        where: { owner, result: null, id: { not: except } },
        _sum: { size: true },
      })
    )._sum.size ?? 0n
  const max = user.quota ?? (await tx.instance.findFirstOrThrow()).quota
  return { used, pending, max, allowed: !max || used + pending + extra <= max }
}
export async function event(tx: Tx, actor: string, action: string, item?: string, mount?: string) {
  await tx.change.create({ data: stamp({ action, actor, item, mount }) })
}
