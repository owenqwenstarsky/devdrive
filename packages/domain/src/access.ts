import type { Tx } from '../../database/src/client'
import type { Member } from '../../contracts/src/client'
import { check, access, chain, capabilities, canComment, type NodeInfo } from './policy'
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
  check(access(rows, user, trash) >= level, 'Item unavailable', 404)
  return rows[0]
}
/** Load an item and the caller's capabilities; 404 when the caller cannot view it. */
export async function capable(tx: Tx, user: string, id: string, trash = false) {
  const rows = await path(tx, id)
  const caps = capabilities(rows, user, trash)
  check(caps.view, 'Item unavailable', 404)
  return { item: rows[0], caps, path: rows }
}
export async function visible(tx: Tx, user: string) {
  const rows = await tx.item.findMany({
    include: { grants: true },
    orderBy: [{ updated: 'desc' }, { id: 'asc' }],
  })
  const map = new Map(rows.map((x) => [x.id, x]))
  const stars = new Set((await tx.favorite.findMany({ where: { user } })).map((x) => x.item))
  return rows.flatMap(({ grants, ...x }) => {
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
      },
    ]
  })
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
/** Resolve members to handles. Emails are shown only to people who can share (they manage access). */
export async function members(tx: Tx, path: NodeInfo[], showEmail: boolean): Promise<Member[]> {
  const list = memberAccess(path)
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
  const used =
    (await tx.revision.aggregate({ where: { target: { owner } }, _sum: { size: true } }))._sum.size ?? 0n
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
export async function event(tx: Tx, actor: string, action: string, item?: string) {
  await tx.change.create({ data: { action, actor, item } })
}
