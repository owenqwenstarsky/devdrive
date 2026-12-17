// Paths for agents. Every item has one readable path under one of three roots:
//
//   /My Drive/…                 the person's own files
//   /Shared with me/<item>/…    items other people shared with them, from the top shared item down
//   /Mounts/<mount name>/…      mounted folders they're a member of
//
// Names aren't unique within a folder, so a path can match several items. Resolving one then fails
// with the candidates' ids, and every result carries both the id and the path.
import type { Grant, Item, User } from '@prisma/client'
import { db } from '../../database/src/client'
import { capable, path as chainOf } from '../../domain/src/access'
import { browse, mountsFor } from '../../domain/src/mounts'
import {
  access,
  capabilities,
  check,
  Fault,
  mountedCapabilities,
  type Capabilities,
} from '../../domain/src/policy'
import { unavailable } from '../../domain/src/errors'

export const ROOTS = { drive: 'My Drive', shared: 'Shared with me', mounts: 'Mounts' } as const
export type Root = keyof typeof ROOTS
type Row = Item & { grants: Grant[] }

/** How much the person may do with an item. */
export type Access = 'view' | 'comment' | 'edit' | 'full'
export const accessOf = (c: Capabilities): Access =>
  c.level >= 3 ? 'full' : c.edit ? 'edit' : c.comment ? 'comment' : 'view'

/** An item as tools return it. */
export type Entry = {
  id: string
  name: string
  kind: string
  path: string
  size: number
  version: number
  updated: string
  tags: string[]
  starred: boolean
  trashed: string | null
  live: boolean
  access: Access
  mount?: string
  repository?: 'work' | 'bare'
}
/** An item row, as stored (size as bigint) or as the mounted-folder listing returns it. */
type ItemLike = Omit<Item, 'size'> & { size: bigint | number }
export function entry(
  x: ItemLike,
  path: string,
  caps: Capabilities,
  extra: { starred?: boolean; mount?: string; repo?: string | null } = {},
): Entry {
  return {
    id: x.id,
    name: x.name,
    kind: x.kind,
    path,
    size: Number(x.size),
    version: x.head,
    updated: x.updated.toISOString(),
    tags: x.tags,
    starred: !!extra.starred,
    trashed: x.trashed?.toISOString() ?? null,
    live: !!x.live,
    access: accessOf(caps),
    ...(extra.mount && { mount: extra.mount }),
    ...((extra.repo === 'work' || extra.repo === 'bare') && { repository: extra.repo }),
  }
}

const join = (...parts: string[]) => '/' + parts.join('/')

/** The readable path of an item from its chain (the item first, then its ancestors). */
export async function pathOf(user: string, chain: Row[]): Promise<string> {
  const top = chain.at(-1)!,
    names = chain.map((n) => n.name).reverse()
  if (top.mount) {
    const m = await db.mount.findUnique({ where: { item: top.id }, select: { name: true } })
    return join(ROOTS.mounts, m?.name ?? top.name, ...names.slice(1))
  }
  if (top.owner === user) return join(ROOTS.drive, ...names)
  // Shared: start at the highest item the person can open.
  let from = chain.length - 1
  while (from > 0 && !access(chain.slice(from), user, true)) from--
  return join(ROOTS.shared, ...names.slice(chain.length - 1 - from))
}

/** Opens an item, answering "Item unavailable" whether it's missing or hidden, so nothing leaks. */
async function open(me: User, id: string, trash = true) {
  try {
    return await capable(db, me.id, id, trash)
  } catch (e) {
    throw e instanceof Fault && e.status === 404 ? unavailable() : e
  }
}

/** An item the person can open, with their capabilities, its chain and its path. Trashed items too. */
export async function describe(me: User, id: string) {
  const { item, caps, path: chain } = await open(me, id)
  const [path, star, entryRow, mount] = await Promise.all([
    pathOf(me.id, chain),
    db.favorite.findUnique({ where: { user_item: { user: me.id, item: id } } }),
    item.mount ? db.mountedEntry.findUnique({ where: { item: id } }) : null,
    item.mount ? db.mount.findUnique({ where: { id: item.mount }, select: { name: true } }) : null,
  ])
  return {
    item,
    caps,
    chain,
    path,
    entry: entry(item, path, caps, { starred: !!star, mount: mount?.name, repo: entryRow?.repo }),
  }
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A folder-like place: one of the roots, or an item. */
export type Place = { root: Root | null } | { id: string }

function ambiguous(path: string, rows: ItemLike[]): never {
  throw new Fault('Several items match ' + path + '. Use one of their ids.', 409, 'conflict', {
    candidates: rows.slice(0, 20).map((x) => ({
      id: x.id,
      kind: x.kind,
      size: Number(x.size),
      updated: x.updated.toISOString(),
    })),
  })
}
/** One item by exact name, else by name ignoring case; several matches are ambiguous. */
function pick<T extends ItemLike>(rows: T[], name: string, path: string): T | null {
  for (const list of [
    rows.filter((x) => x.name === name),
    rows.filter((x) => x.name.toLowerCase() === name.toLowerCase()),
  ]) {
    if (list.length > 1) ambiguous(path, list)
    if (list.length) return list[0]
  }
  return null
}

/** Top shared items: shared with the person directly, with nothing above them they can open. */
export async function sharedRoots(me: User) {
  const grants = await db.grant.findMany({ where: { user: me.id } })
  const out: { row: Row; caps: Capabilities }[] = []
  for (const g of grants) {
    const chain = await chainOf(db, g.item).catch(() => null)
    if (!chain || chain[0].owner === me.id || chain[0].mount) continue
    if (!access(chain, me.id) || access(chain.slice(1), me.id)) continue
    out.push({ row: chain[0], caps: capabilities(chain, me.id) })
  }
  return out.sort((a, b) => a.row.name.localeCompare(b.row.name))
}

/** The child of a mounted folder with this name, listing the folder from the host when needed. */
async function mountedChild(
  me: User,
  folder: string,
  name: string,
  path: string,
): Promise<ItemLike | null> {
  const known = await db.item.findMany({ where: { parent: folder, trashed: null } })
  const ids = new Set(
    (
      await db.mountedEntry.findMany({
        where: { item: { in: known.map((x) => x.id) }, missing: null },
        select: { item: true },
      })
    ).map((e) => e.item),
  )
  const hit = pick(
    known.filter((x) => ids.has(x.id)),
    name,
    path,
  )
  if (hit) return hit
  // Folders are reconciled with the host as they're listed; list it so new entries are known.
  let after = ''
  for (let i = 0; i < 4; i++) {
    const page = await browse(me, folder, new URLSearchParams({ after, limit: '5000' }))
    const found = pick(
      page.items.filter((x) => x.parent === folder && !x.trashed),
      name,
      path,
    )
    if (found) return found
    if (!page.next) break
    after = page.next
  }
  return null
}

/**
 * Resolves an id or a path. Paths start with /My Drive, /Shared with me or /Mounts, or with a
 * folder's id ("<id>/notes.md"); a path that starts with anything else is read from My Drive.
 * Matching is exact, then ignoring case.
 */
export async function resolve(me: User, ref: string): Promise<Place> {
  const text = ref.trim()
  if (UUID.test(text)) return { id: text.toLowerCase() }
  const parts = text.split('/').filter(Boolean)
  if (!parts.length) return { root: null }
  const rootName = parts[0].toLowerCase()
  const byId = UUID.test(parts[0])
  const root = (Object.keys(ROOTS) as Root[]).find((k) => ROOTS[k].toLowerCase() === rootName)
  const rest = root ? parts.slice(1) : parts
  const where = (n: number) =>
    byId ? join(...rest.slice(0, n)) : join(root ? ROOTS[root] : ROOTS.drive, ...rest.slice(0, n))
  if (!rest.length) return { root: root ?? 'drive' }
  let current: ItemLike | null
  let i = 1
  if (byId) current = (await open(me, rest[0].toLowerCase(), false)).item
  else if (root === 'mounts') {
    // Mount names may contain "/": take the longest matching prefix.
    const mounts = await mountsFor(db, me)
    let m: (typeof mounts)[number] | undefined
    for (let n = rest.length; n > 0 && !m; n--) {
      const name = rest.slice(0, n).join('/').toLowerCase()
      m = mounts.find((x) => x.name.toLowerCase() === name)
      if (m) i = n
    }
    if (!m) throw unavailable('No mounted folder matches ' + where(1))
    current = await db.item.findUnique({ where: { id: m.item } })
  } else if (root === 'shared') {
    const top = pick(
      (await sharedRoots(me)).map((s) => s.row),
      rest[0],
      where(1),
    )
    current = top
  } else
    current = pick(
      await db.item.findMany({
        where: {
          owner: me.id,
          parent: null,
          mount: null,
          trashed: null,
          name: { equals: rest[0], mode: 'insensitive' },
        },
      }),
      rest[0],
      where(1),
    )
  for (; current && i < rest.length; i++) {
    check(current.kind === 'folder', where(i) + ' is not a folder', 400, 'invalid')
    current = current.mount
      ? await mountedChild(me, current.id, rest[i], where(i + 1))
      : pick(
          await db.item.findMany({
            where: {
              parent: current.id,
              trashed: null,
              name: { equals: rest[i], mode: 'insensitive' },
            },
          }),
          rest[i],
          where(i + 1),
        )
  }
  if (!current) throw unavailable('Nothing matches ' + where(rest.length))
  // Opening checks access, so a path never reveals more than the id would.
  await open(me, current.id, false)
  return { id: current.id }
}

/** Resolves a reference that must name an item, not a root. */
export async function itemRef(me: User, ref: string) {
  const place = await resolve(me, ref)
  if (!('id' in place))
    throw new Fault('Name an item, not a top-level folder', 400, 'invalid', {
      roots: Object.values(ROOTS).map((r) => '/' + r),
    })
  // Ids aren't checked by resolve; check them here, trash included, so hidden and missing look alike.
  await open(me, place.id)
  return place.id
}

const page = <T>(rows: T[], after: string, limit: number) => {
  const start = Math.max(0, Number(after) || 0)
  return {
    items: rows.slice(start, start + limit),
    next: start + limit < rows.length ? String(start + limit) : null,
    total: rows.length,
  }
}
const order = (a: Entry, b: Entry) =>
  Number(b.kind === 'folder') - Number(a.kind === 'folder') || a.name.localeCompare(b.name)

/** A folder's contents, a root's contents, or the roots themselves. */
export async function listFolder(me: User, place: Place, after: string, limit: number) {
  if ('root' in place) {
    if (!place.root)
      return {
        folder: { path: '/' },
        ...page(
          Object.values(ROOTS).map((name) => ({ name, path: '/' + name, kind: 'root' })),
          after,
          limit,
        ),
      }
    const stars = new Set((await db.favorite.findMany({ where: { user: me.id } })).map((f) => f.item))
    let rows: Entry[]
    if (place.root === 'drive') {
      const own = await db.item.findMany({
        where: { owner: me.id, parent: null, mount: null, trashed: null },
        include: { grants: true },
      })
      rows = own.map((x) =>
        entry(x, join(ROOTS.drive, x.name), capabilities([x], me.id), { starred: stars.has(x.id) }),
      )
    } else if (place.root === 'shared')
      rows = (await sharedRoots(me)).map(({ row, caps }) =>
        entry(row, join(ROOTS.shared, row.name), caps, { starred: stars.has(row.id) }),
      )
    else {
      const mounts = await mountsFor(db, me)
      const items = new Map(
        (await db.item.findMany({ where: { id: { in: mounts.map((m) => m.item) } } })).map((x) => [
          x.id,
          x,
        ]),
      )
      rows = mounts.flatMap((m) => {
        const x = items.get(m.item)
        return x
          ? [
              entry(x, join(ROOTS.mounts, m.name), mountedCapabilities(m.level), {
                starred: stars.has(x.id),
                mount: m.name,
              }),
            ]
          : []
      })
    }
    return { folder: { path: '/' + ROOTS[place.root] }, ...page(rows.sort(order), after, limit) }
  }
  const folder = await describe(me, place.id)
  check(folder.item.kind === 'folder', folder.path + ' is not a folder', 400, 'invalid')
  if (folder.item.mount) {
    const listed = await browse(me, folder.item.id, new URLSearchParams({ after, limit: String(limit) }))
    const rows = listed.items.filter((x) => x.parent === folder.item.id && !x.trashed)
    return {
      folder: folder.entry,
      items: rows.map((x) =>
        entry(x, folder.path + '/' + x.name, mountedCapabilities(x.level), {
          starred: x.star,
          mount: folder.entry.mount,
          repo: x.repo,
        }),
      ),
      next: listed.next,
      total: listed.total,
    }
  }
  const children = await db.item.findMany({
    where: { parent: folder.item.id, trashed: null },
    include: { grants: true },
  })
  const stars = new Set(
    (
      await db.favorite.findMany({
        where: { user: me.id, item: { in: children.map((c) => c.id) } },
      })
    ).map((f) => f.item),
  )
  const rows = children.map((x) =>
    entry(x, folder.path + '/' + x.name, capabilities([x, ...folder.chain], me.id), {
      starred: stars.has(x.id),
    }),
  )
  return { folder: folder.entry, ...page(rows.sort(order), after, limit) }
}
