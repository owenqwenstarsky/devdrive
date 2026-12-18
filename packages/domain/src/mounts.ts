// Mounted folders: administration, browsing and item commands. Authorization is decided here,
// from the current administrator flag and MountGrant rows, before any storage adapter runs.
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Item, Mount, User } from '@prisma/client'
import { db, write, type Tx } from '../../database/src/client'
import { capable, event, members as people, mountRole, need, path } from './access'
import {
  check,
  Fault,
  isNativeKind,
  mountLevel,
  mountOwner,
  mountWrites,
  name as validName,
} from './policy'
import { hash, secret } from '../../auth/src/server'
import { toCommentInfo, wants, type Preference } from './review'
import type { MountAdmin } from '../../contracts/src/client'
import { room } from '../../storage/src/capacity'
import { fs } from '../../storage/src/fs'
import {
  hidden,
  inside,
  internal,
  joinRel,
  overlaps,
  parseRoots,
  RESERVED,
  root,
  segment,
  segments,
  under,
} from '../../storage/src/paths'
import * as mounted from '../../storage/src/mounted'
import * as bin from '../../storage/src/trash'
import { detail as editDetail, edit, editingOps, type EditCommand } from './mountedEditing'

export type Summary = ReturnType<typeof summary>
export const summary = (m: Mount, level: number, admin: boolean) => ({
  id: m.id,
  item: m.item,
  name: m.name,
  // Members see a mount without a capacity as read-only, because nobody can change it yet.
  writable: mountWrites(m),
  available: m.available,
  seen: m.seen,
  level,
  error: admin ? m.error : null,
  sync: m.sync,
})
/** Mounts the user can open. Administrators see every enabled mount. */
export async function mountsFor(tx: Tx, me: Pick<User, 'id' | 'admin'>) {
  const mounts = await tx.mount.findMany({ where: { disabled: false }, orderBy: { name: 'asc' } })
  const grants = await tx.mountGrant.findMany({ where: { user: me.id } })
  return mounts.flatMap((m) => {
    const level = mountLevel(
      m,
      grants.find((g) => g.mount === m.id),
      me.admin,
    )
    return level ? [summary(m, level, me.admin)] : []
  })
}
async function serialize(user: string, rows: Item[], level: number) {
  const stars = new Set(
    (await db.favorite.findMany({ where: { user, item: { in: rows.map((x) => x.id) } } })).map(
      (f) => f.item,
    ),
  )
  const repos = new Map(
    (
      await db.mountedEntry.findMany({
        where: { item: { in: rows.map((x) => x.id) }, repo: { not: null } },
      })
    ).map((e) => [e.item, e.repo]),
  )
  return rows.map((x) => ({
    ...x,
    size: Number(x.size),
    level,
    star: stars.has(x.id),
    repo: repos.get(x.id) ?? null,
  }))
}

// Browsing ------------------------------------------------------------------------------------

/**
 * Lists a mounted folder page straight from disk, reconciling metadata as it goes. An outage is
 * reported as offline with the last successful connection, never as an empty folder.
 */
export async function browse(me: User, id: string, p: URLSearchParams) {
  const x = await need(db, me.id, id)
  check(x.mount, 'Item unavailable', 404)
  const chain = (await path(db, id)).reverse()
  const folder = x.kind === 'folder' ? x : chain.at(-2)!
  const { mount, level } = await mountRole(db, me.id, x.mount)
  check(mount, 'Item unavailable', 404)
  let items: Item[] = [],
    next: string | null = null,
    total = 0
  try {
    const base = await mounted.connect(mount)
    const limit = Math.min(5000, Math.max(1, Number(p.get('limit')) || mounted.PAGE))
    ;({ items, next, total } = await mounted.page(mount, base, folder, p.get('after') || '', limit))
  } catch (e) {
    if (!(e instanceof Fault && e.status === 503)) throw e
  }
  const current = (await db.mount.findUnique({ where: { id: mount.id } }))!
  return {
    items: await serialize(me.id, [...chain.map(({ grants, ...rest }) => rest), ...items], level),
    next,
    total,
    folder: folder.id,
    mount: summary(current, level, me.admin),
  }
}

// Item commands -------------------------------------------------------------------------------

type Command = EditCommand & {
  parent: string | null
  kind: string
  name: string
  edit: boolean
  note?: string
}
/** Plain moves stay within one storage location; crossing locations is a verified transfer. */
const CROSS = 'Moving between storage locations runs as a transfer. Use Move to… instead.'
/** Public link lifetime, matching My Drive download links. */
const LINK_TTL = 86400000
/**
 * Whether someone may create or manage public links in a mount: the mount must allow links and
 * the person must be an administrator or an Editor. Re-checked whenever a link is used.
 */
export async function mayLink(tx: Tx, user: string | null, mount: string) {
  if (!user) return false
  const m = await tx.mount.findUnique({ where: { id: mount } })
  if (!m || m.disabled || !m.links) return false
  const me = await tx.user.findUnique({ where: { id: user } })
  if (me?.admin) return true
  return !!(await tx.mountGrant.findUnique({ where: { mount_user: { mount, user } } }))?.edit
}
/** Active public links for an item, newest first, without their secret codes. */
export async function linksOf(tx: Tx, item: string) {
  const rows = await tx.shareLink.findMany({
    where: { item, expires: { gt: new Date() } },
    orderBy: { created: 'desc' },
  })
  const handles = new Map(
    (
      await tx.user.findMany({
        where: { id: { in: rows.flatMap((r) => (r.creator ? [r.creator] : [])) } },
        select: { id: true, handle: true },
      })
    ).map((u) => [u.id, u.handle]),
  )
  return rows.map((r) => ({
    id: r.id,
    version: r.version,
    created: r.created,
    expires: r.expires,
    creator: (r.creator && handles.get(r.creator)) || null,
  }))
}
/**
 * Serves a mounted file through a public link. Current policy applies on every request: the mount
 * must allow links, the link's creator must still be an administrator or Editor, the file must not
 * be in trash, and it must be exactly the version that was shared.
 */
export async function publicFile(
  file: Item,
  link: { version: number; creator: string | null },
  r: Request,
) {
  check(await mayLink(db, link.creator, file.mount!), 'Link unavailable', 404)
  const chain = await path(db, file.id)
  check(!chain.some((n) => n.trashed), 'File unavailable', 404)
  const entry = await db.mountedEntry.findUnique({ where: { item: file.id } })
  check(entry && !entry.missing, 'File unavailable', 404)
  check(link.version === file.head, 'This file changed after the link was created', 410)
  const url = new URL(r.url)
  url.search = '?save'
  return mounted.download(file, new Request(url, { headers: r.headers }), true)
}
/** Handles item operations whose target or destination is inside a mounted folder. */
export async function command(me: User, b: Command) {
  const user = me.id
  if (b.op === 'share' || b.op === 'unshare')
    throw new Fault(
      'Administrators manage access to mounted folders. Use Notify to point a member to this item.',
      400,
    )
  if (b.op === 'create') {
    check(
      b.kind === 'folder' || isNativeKind(b.kind),
      'Repositories can’t be created in mounted folders',
      400,
    )
    const folder = await need(db, user, b.parent!, 2)
    check(folder.kind === 'folder', 'Choose a folder', 400)
    const m = await mounted.mountOf(db, folder)
    const base = await mounted.connect(m)
    return b.kind === 'folder'
      ? mounted.mkdir(user, m, base, folder, b.name)
      : mounted.createNative(user, m, base, folder, b.name, b.kind)
  }
  const target = await db.item.findUnique({ where: { id: b.id } })
  check(target, 'Item unavailable', 404)
  if (!target.mount)
    // A managed item with a mounted destination.
    throw new Fault(CROSS, 409)
  const linking = ['link', 'unlink', 'links'].includes(b.op)
  // Editing checks its own capabilities, so viewers get a clear refusal rather than "unavailable".
  const level =
    ['detail', 'star', 'notify', 'digest', 'sizes'].includes(b.op) || linking || editingOps.has(b.op)
      ? 1
      : b.op === 'purge'
        ? 3
        : 2
  const x = await need(db, user, b.id, level, ['restore', 'purge'].includes(b.op))
  const m = await mounted.mountOf(db, x)
  if (linking) {
    check(x.kind === 'file', 'Only files can have public links', 400)
    check(
      await mayLink(db, user, m.id),
      m.links
        ? 'Only administrators and Editors can manage public links'
        : 'Public links are turned off for this mounted folder',
      403,
    )
  }
  if (editingOps.has(b.op)) return edit(me, b, x, m)
  switch (b.op) {
    case 'detail': {
      const d = await editDetail(me, x, m, b.base)
      return { ...d.detail, links: d.x.kind === 'file' && (await mayLink(db, user, m.id)) }
    }
    case 'links':
      return linksOf(db, x.id)
    // Desktop sync: a file's current digest, and folder sizes for choosing what to sync.
    case 'digest': {
      check(m.sync, 'Desktop sync is turned off for this mounted folder', 403)
      check(x.kind === 'file', 'Only files are synchronized', 400)
      const base = await mounted.connect(m)
      return { id: x.id, head: x.head, digest: await mounted.digest(base, x) }
    }
    case 'sizes':
      check(x.kind === 'folder', 'Choose a folder', 400)
      return mounted.sizes(m, x)
    case 'link': {
      check(x.head > 0, 'File unavailable', 404)
      // The link serves only this exact version; a later change on the host ends it.
      const code = secret()
      await write(async (tx) => {
        await tx.shareLink.create({
          data: {
            id: hash(code),
            item: x.id,
            version: x.head,
            expires: new Date(Date.now() + LINK_TTL),
            creator: user,
          },
        })
        await event(tx, user, 'link', x.id, m.id)
      })
      return { code }
    }
    case 'unlink':
      return write(async (tx) => {
        await event(tx, user, 'unlink', x.id, m.id)
        return tx.shareLink.deleteMany({
          where: { item: x.id, ...(b.value ? { id: b.value } : {}) },
        })
      })
    case 'notify':
      return write(async (tx) => {
        const { path: rows } = await capable(tx, user, x.id)
        const list = await people(tx, rows, false)
        check(
          b.value !== user && list.some((p) => p.id === b.value),
          'Choose someone who can open this mounted folder',
          400,
        )
        const pref = await tx.preference.findUnique({ where: { user: b.value } })
        // A direct notice is treated like a mention: only "Nothing" turns it off.
        if (wants(pref?.notify as Preference | undefined, 'share'))
          await tx.notification.create({
            data: {
              user: b.value,
              item: x.id,
              comment: '',
              kind: 'share',
              actor: user,
              note: b.note?.trim().slice(0, 500) || null,
            },
          })
        await event(tx, user, 'notify', x.id, m.id)
        return { ok: true }
      })
    case 'star':
      return write(async (tx) => {
        await event(tx, user, 'star', x.id)
        return b.edit
          ? tx.favorite.upsert({
              where: { user_item: { user, item: x.id } },
              create: { user, item: x.id },
              update: {},
            })
          : tx.favorite.deleteMany({ where: { user, item: x.id } })
      })
    case 'tag':
      return write(async (tx) => {
        await event(tx, user, 'tag', x.id)
        return tx.item.update({
          where: { id: x.id },
          data: {
            tags: b.value
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean)
              .slice(0, 20),
          },
        })
      })
  }
  check(x.id !== m.item, 'Change the mount itself in Administration', 400)
  const base = await mounted.connect(m)
  switch (b.op) {
    case 'rename':
      return mounted.relocate(user, m, base, x, await parentOf(x), validName(b.name), 'fail')
    case 'move': {
      check(b.parent, CROSS, 409)
      const destination = await need(db, user, b.parent, 2)
      check(destination.mount === m.id, CROSS, 409)
      check(
        destination.kind === 'folder' && !(await path(db, destination.id)).some((n) => n.id === x.id),
        'Invalid destination',
        400,
      )
      if (destination.id === x.parent) return x
      const loc = await mounted.locate(db, base, destination)
      const clash = await mounted.exists(join(loc.abs, x.name))
      if (clash && b.value === 'skip') return x
      if (clash && b.value === 'replace') {
        const existing = await db.item.findFirst({
          where: { parent: destination.id, name: x.name, trashed: null },
        })
        check(existing, 'Refresh the folder before replacing this item', 409)
        await bin.trash(user, m, base, existing)
      }
      return mounted.relocate(user, m, base, x, destination, x.name, 'keep')
    }
    case 'copy':
      return mounted.copy(user, m, base, x, b.name)
    case 'trash':
      return bin.trash(user, m, base, x)
    case 'restore': {
      let destination: Item | undefined
      if (b.parent) {
        destination = await need(db, user, b.parent, 2)
        check(destination.mount === m.id && destination.kind === 'folder', 'Invalid destination', 400)
      }
      return bin.restore(user, m, base, x, { destination, replace: b.value === 'replace' })
    }
    case 'purge': {
      const entry = await db.mountTrashEntry.findUnique({ where: { item: x.id } })
      check(entry && x.trashed, 'Only items in trash can be deleted permanently', 400)
      await bin.purge(user, m, base, entry)
      return { ok: true }
    }
  }
  throw new Fault('Unknown operation')
}
async function parentOf(x: Item) {
  return db.item.findUniqueOrThrow({ where: { id: x.parent! } })
}
/** True when an item command must go to the mounted adapter. */
export async function targetsMount(b: { op: string; id: string; parent?: string | null }) {
  const ids = [b.id, ['create', 'move'].includes(b.op) ? b.parent : null].filter(Boolean) as string[]
  if (!ids.length) return false
  return (await db.item.count({ where: { id: { in: ids }, mount: { not: null } } })) > 0
}

// Administration ---------------------------------------------------------------------------------

const capacity = z.int().min(1).max(Number.MAX_SAFE_INTEGER)
const settings = z.object({
  name: z.string().min(1).max(80),
  writable: z.boolean().default(false),
  hidden: z.boolean().default(false),
  watch: z.boolean().default(true),
  retention: z.int().min(1).max(3650).default(30),
  links: z.boolean().default(false),
  versions: z.boolean().default(true),
  versionCount: z.int().min(1).max(1000).default(30),
  versionDays: z.int().min(1).max(3650).default(30),
  versionShare: z.int().min(0).max(90).default(10),
  sync: z.boolean().default(true),
  /** Most bytes the mount may hold. Required: the disk's own figures aren't always true. */
  capacityBytes: capacity,
})
/** Partial settings for update. No defaults, so omitted fields keep their current values. */
const changes = z
  .object({
    name: z.string().min(1).max(80),
    writable: z.boolean(),
    hidden: z.boolean(),
    watch: z.boolean(),
    retention: z.int().min(1).max(3650),
    links: z.boolean(),
    disabled: z.boolean(),
    versions: z.boolean(),
    versionCount: z.int().min(1).max(1000),
    versionDays: z.int().min(1).max(3650),
    versionShare: z.int().min(0).max(90),
    sync: z.boolean(),
    capacityBytes: capacity,
  })
  .partial()
const member = z.object({ user: z.string().min(1), edit: z.boolean().default(false) })
async function realOrSelf(p: string) {
  return fs()
    .realpath(p)
    .catch(() => p)
}
async function internals() {
  return Promise.all(internal().map(realOrSelf))
}
const overlapsRel = (a: string, b: string) =>
  a === b || !a || !b || a.startsWith(b + '/') || b.startsWith(a + '/')
/**
 * Validates a candidate directory: inside a configured root, a real directory rather than a
 * link, clear of internal storage and of every registered mount, and writable when required.
 */
async function candidate(rootName: string, rel: string, except?: string) {
  const r = root(rootName)
  check(r, 'Unknown storage root', 404)
  const clean = segments(rel).join('/')
  const abs = under(r.path, clean)
  const st = await fs()
    .lstat(abs)
    .catch(() => null)
  check(st?.kind === 'dir', 'Choose an existing directory. Links aren’t supported.', 400)
  const real = await fs().realpath(abs)
  check(inside(await fs().realpath(r.path), real), 'This directory resolves outside its root', 400)
  check(
    !(await internals()).some((i) => overlaps(i, real)),
    'DevDrive’s internal storage can’t be mounted',
    400,
  )
  for (const m of await db.mount.findMany({ where: except ? { id: { not: except } } : {} })) {
    const other = root(m.root)
    const clash =
      (m.root === rootName && overlapsRel(m.path, clean)) ||
      (other && overlaps(await realOrSelf(join(other.path, m.path)), real))
    check(!clash, 'This directory overlaps the mounted folder “' + m.name + '”', 409)
  }
  return { r, rel: clean, real, st, writable: await fs().writable(real) }
}
async function mark(real: string, id: string) {
  try {
    await fs().mkdir(join(real, RESERVED), true)
    await fs().writeFile(
      join(real, RESERVED, 'mount.json'),
      JSON.stringify({ id, note: 'DevDrive mounted folder marker. Do not edit.' }),
    )
  } catch {
    throw new Fault(
      'DevDrive can’t write to this directory. Check the volume mode (:rw) and host permissions.',
      409,
    )
  }
}
async function members(tx: Tx, list: z.infer<typeof member>[], writable: boolean) {
  const out = []
  for (const g of list) {
    check(!g.edit || writable, 'Enable writes before adding Editors', 400)
    const u = await tx.user.findUnique({ where: { id: g.user } })
    check(u, 'Unknown account', 400)
    if (!u.admin) out.push(g)
  }
  return out
}
function enqueue(tx: Tx, type: string, key: string) {
  return tx.job.upsert({ where: { type_key: { type, key } }, create: { type, key }, update: {} })
}
async function audit(tx: Tx, actor: string, action: string, mount: string) {
  await tx.change.create({ data: { actor, action, mount } })
}

export async function manage(me: User, body: unknown) {
  check(me.admin)
  const b = z
    .object({ op: z.string(), id: z.string().default('') })
    .passthrough()
    .parse(body)
  const raw = body as Record<string, unknown>
  const find = async () => {
    const m = await db.mount.findUnique({ where: { id: b.id } })
    check(m, 'Unknown mounted folder', 404)
    return m
  }
  switch (b.op) {
    case 'roots':
      return Promise.all(
        parseRoots().map(async (r) => {
          const st = await fs()
            .lstat(r.path)
            .catch(() => null)
          const ok = st?.kind === 'dir'
          return {
            name: r.name,
            available: ok,
            writable: ok && (await fs().writable(r.path)),
          }
        }),
      )
    case 'directories': {
      const q = z.object({ root: z.string(), path: z.string().default('') }).parse(body)
      const r = root(q.root)
      check(r, 'Unknown storage root', 404)
      const rel = segments(q.path).join('/')
      const abs = under(r.path, rel)
      const st = await fs()
        .lstat(abs)
        .catch(() => null)
      check(st?.kind === 'dir', 'Directory unavailable', 404)
      const real = await fs().realpath(abs)
      check(inside(await fs().realpath(r.path), real), 'Directory unavailable', 404)
      const blocked = await internals()
      const registered = await db.mount.findMany()
      const dirs = []
      for (const e of await fs().readdir(real)) {
        if (e.kind !== 'dir' || hidden(e.name)) continue
        let n: string
        try {
          n = segment(e.name)
        } catch {
          continue
        }
        const child = join(real, n),
          childRel = joinRel(rel, n)
        if (blocked.some((i) => inside(i, child))) continue
        const mount = registered.find((m) => m.root === q.root && overlapsRel(m.path, childRel))
        dirs.push({
          name: n,
          path: childRel,
          mount: mount?.name ?? null,
          blocked: blocked.some((i) => inside(child, i)) ? 'Contains DevDrive internal storage' : null,
        })
      }
      dirs.sort((x, y) => x.name.localeCompare(y.name))
      const here = registered.find((m) => m.root === q.root && overlapsRel(m.path, rel))
      return {
        root: q.root,
        path: rel,
        name: rel ? rel.split('/').at(-1) : r.name,
        writable: await fs().writable(real),
        mount: here?.name ?? null,
        blocked: blocked.some((i) => overlaps(i, real)) ? 'Contains DevDrive internal storage' : null,
        directories: dirs,
      }
    }
    case 'users': {
      const q = String(raw.value ?? '').trim()
      check(q.length <= 100, 'Search is too long', 400)
      const like = { contains: q, mode: 'insensitive' as const }
      return db.user.findMany({
        where: q ? { OR: [{ email: like }, { name: like }, { handle: like }] } : {},
        select: { id: true, name: true, email: true, handle: true, admin: true },
        orderBy: { email: 'asc' },
        take: 20,
      })
    }
    case 'list': {
      const mounts = await db.mount.findMany({ include: { grants: true }, orderBy: { name: 'asc' } })
      const filesystems: MountAdmin['filesystems'] = []
      const rows = []
      for (const m of mounts) {
        const users = await db.user.findMany({
          where: { id: { in: m.grants.map((g) => g.user) } },
          select: { id: true, email: true, name: true, handle: true },
        })
        const scan = await db.mountScan.findFirst({
          where: { mount: m.id },
          orderBy: { started: 'desc' },
        })
        const p = m.available && !m.disabled ? await mounted.probe(m) : null
        const cap = await room(m, p?.ok ? p.base : null)
        if (cap) filesystems.push({ ...cap, mounts: [m.name] })
        rows.push({
          ...m,
          grants: undefined,
          members: m.grants.map((g) => ({ ...g, ...users.find((u) => u.id === g.user) })),
          scan,
          capacity: cap,
          indexed: await db.mountedEntry.count({ where: { mount: m.id, missing: null } }),
          trashCount: await db.mountTrashEntry.count({ where: { mount: m.id } }),
          failed: await db.mountOperation.count({ where: { mount: m.id, state: 'failed' } }),
          trashWarning: !!cap && Number(m.trashBytes) > cap.total * 0.1,
          versionBytes: Number(m.versionBytes),
        })
      }
      return {
        roots: parseRoots().map((r) => r.name),
        mounts: rows,
        filesystems,
      }
    }
    case 'register': {
      const s = settings.parse(body)
      const where = z
        .object({
          root: z.string(),
          path: z.string().default(''),
          members: z.array(member).max(500).default([]),
        })
        .parse(body)
      const c = await candidate(where.root, where.path)
      check(
        !s.writable || c.writable,
        'This directory is read-only. Check the volume mode and host permissions.',
        409,
      )
      const id = randomUUID()
      if (s.writable) await mark(c.real, id)
      const m = await write(async (tx) => {
        const list = await members(tx, where.members, s.writable)
        const item = await tx.item.create({
          data: {
            name: validName(s.name),
            kind: 'folder',
            owner: mountOwner(id),
            mount: id,
            parent: null,
            updated: new Date(Math.floor(c.st!.mtimeMs)),
          },
        })
        const created = await tx.mount.create({
          data: {
            id,
            ...s,
            name: item.name,
            root: c.r.name,
            path: c.rel,
            item: item.id,
            device: c.st!.dev,
            inode: c.st!.ino,
            creator: me.id,
          },
        })
        await tx.mountedEntry.create({
          data: {
            item: item.id,
            mount: id,
            dir: true,
            device: c.st!.dev,
            inode: c.st!.ino,
            mtime: new Date(Math.floor(c.st!.mtimeMs)),
          },
        })
        if (list.length) await tx.mountGrant.createMany({ data: list.map((g) => ({ ...g, mount: id })) })
        await enqueue(tx, 'mount-scan', id)
        await audit(tx, me.id, 'mount-register', id)
        return created
      })
      return summary(m, 3, true)
    }
    case 'update': {
      const m = await find()
      const s = changes.parse(body)
      if (s.writable && !m.writable) {
        const p = await mounted.probe(m)
        check(p.ok, 'Bring the folder online before enabling writes', 409)
        check(
          await fs().writable(p.base),
          'This directory is read-only. Check the volume mode and host permissions.',
          409,
        )
        await mark(p.base, m.id)
      }
      return write(async (tx) => {
        if (s.name) await tx.item.update({ where: { id: m.item }, data: { name: validName(s.name) } })
        if (s.writable === false)
          await tx.mountGrant.updateMany({ where: { mount: m.id }, data: { edit: false } })
        if (s.hidden !== undefined && s.hidden !== m.hidden) await enqueue(tx, 'mount-scan', m.id)
        // Tighter limits apply soon rather than at the next hourly pass.
        if (
          (s.versionCount ?? m.versionCount) < m.versionCount ||
          (s.versionDays ?? m.versionDays) < m.versionDays ||
          (s.versionShare ?? m.versionShare) !== m.versionShare ||
          (s.capacityBytes !== undefined &&
            (m.capacityBytes === null || s.capacityBytes < Number(m.capacityBytes)))
        )
          await enqueue(tx, 'mount-versions', m.id)
        // Turning public links off revokes every existing link in this mount.
        if (s.links === false && m.links) {
          // Links are few; look them up first rather than listing every item in the mount.
          const linked = [...new Set((await tx.shareLink.findMany()).map((l) => l.item))]
          const ours = await tx.item.findMany({
            where: { id: { in: linked }, mount: m.id },
            select: { id: true },
          })
          await tx.shareLink.deleteMany({ where: { item: { in: ours.map((i) => i.id) } } })
        }
        await audit(tx, me.id, 'mount-update', m.id)
        return tx.mount.update({
          where: { id: m.id },
          data: { ...s, name: s.name && validName(s.name) },
        })
      })
    }
    case 'grant':
    case 'revoke': {
      const m = await find()
      const g = member.parse(body)
      return write(async (tx) => {
        await audit(tx, me.id, 'mount-' + b.op, m.id)
        if (b.op === 'revoke') return tx.mountGrant.deleteMany({ where: { mount: m.id, user: g.user } })
        const [ok] = await members(tx, [g], m.writable)
        check(ok, 'Administrators already have access', 400)
        return tx.mountGrant.upsert({
          where: { mount_user: { mount: m.id, user: g.user } },
          create: { mount: m.id, user: g.user, edit: g.edit },
          update: { edit: g.edit },
        })
      })
    }
    case 'rescan':
    case 'trust': {
      const m = await find()
      const p = await mounted.probe(m, b.op === 'trust')
      if (!p.ok) {
        await mounted.markOffline(m, p.error)
        throw new Fault(p.error, 409)
      }
      if (b.op === 'trust' && m.writable) await mark(p.base, m.id)
      await mounted.markOnline(m, p)
      await write(async (tx) => {
        await enqueue(tx, 'mount-scan', m.id)
        await audit(tx, me.id, 'mount-' + b.op, m.id)
      })
      return { ok: true }
    }
    case 'unregister': {
      // Removes DevDrive metadata only. Host files, including .devdrive/trash, are untouched.
      const m = await find()
      return write(async (tx) => {
        const items = (await tx.item.findMany({ where: { mount: m.id }, select: { id: true } })).map(
          (x) => x.id,
        )
        for (let i = 0; i < items.length; i += 1000) {
          const chunk = { in: items.slice(i, i + 1000) }
          await tx.favorite.deleteMany({ where: { item: chunk } })
          await tx.draft.deleteMany({ where: { item: chunk } })
          await tx.comment.deleteMany({ where: { item: chunk } })
          await tx.notification.deleteMany({ where: { item: chunk } })
          await tx.preview.deleteMany({ where: { item: chunk } })
          await tx.shareLink.deleteMany({ where: { item: chunk } })
        }
        const entries = (await tx.mountTrashEntry.findMany({ where: { mount: m.id } })).map((e) => e.id)
        await tx.job.deleteMany({
          where: { OR: [{ key: { startsWith: m.id } }, { key: { in: entries } }] },
        })
        await tx.upload.deleteMany({ where: { owner: mountOwner(m.id) } })
        await tx.item.deleteMany({ where: { mount: m.id } })
        const scope = { where: { mount: m.id } }
        await tx.mountedEntry.deleteMany(scope)
        await tx.mountTrashEntry.deleteMany(scope)
        await tx.mountScan.deleteMany(scope)
        await tx.mountOperation.deleteMany(scope)
        await tx.mount.delete({ where: { id: m.id } })
        await audit(tx, me.id, 'mount-unregister', m.id)
        return { ok: true }
      })
    }
  }
  throw new Fault('Unknown operation')
}
