// Sites: single Markdown or HTML documents published to the sites service, which serves them to the
// tailnet at /<handle>/<slug>. Every site is also a Drive item of kind 'site' with the same id: the
// item holds its name (the page title), folder, trash state, stars and sharing, and access follows
// Drive's rules, so people who can edit the item can change the draft and publish it. Drafts are
// otherwise private; Publish stores a numbered version and makes it live. A site in trash, directly
// or through a folder, isn't served. Administrators can turn Sites off and remove any site.
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Item, Site, SiteVersion, User } from '@prisma/client'
import { db, write, type Tx } from '../../database/src/client'
import type {
  ItemSite,
  SiteAdminRow,
  SiteDetail,
  SiteSummary,
  SiteVersionInfo,
} from '../../contracts/src/client'
import { renderSite } from '../../sites/src/render'
import {
  bytesOf,
  SITE_LIMIT,
  SITES_PER_USER,
  siteAddress,
  siteFormats,
  slugPattern,
  TITLE_MAX,
  TITLE_RULE,
  titleAllowed,
  VERSION_KEEP,
  type SiteFormat,
} from '../../sites/src/rules'
import { capable, event, need, quota, visible } from './access'
import { agentName, agentNames } from './activity'
import { stamp } from './attribution'
import { check, Fault } from './policy'
import { conflict, forbidden, quotaExceeded, tooLarge, unavailable } from './errors'
import { sitesUrl } from './sitesConfig'

const id = z.string().min(1).max(100)
export const siteTitle = z
  .string()
  .transform((s) => s.normalize('NFC').trim())
  .pipe(z.string().min(1).max(TITLE_MAX).refine(titleAllowed, TITLE_RULE))
const slug = z.string().regex(slugPattern, 'Use lowercase letters, digits and hyphens')
const format = z.enum(siteFormats)
const source = z.string().max(SITE_LIMIT * 4)
const number = z.int().min(1).max(2147483647)
/** The draft's digest as the caller last saw it. Optional, so callers that don't send it save as before. */
const base = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .optional()

export const digestOf = (f: string, text: string) =>
  createHash('sha256')
    .update(f + '\n' + text)
    .digest('hex')

const missing = () => unavailable('Site unavailable')
/** Fails when the draft changed since the caller read it (`base`), so neither side overwrites the other. */
export function unchanged(s: Pick<Site, 'digest'>, seen: string | undefined) {
  if (seen !== undefined && seen !== s.digest)
    throw new Fault('This draft changed since you last loaded it', 409, 'stale_draft', {
      digest: s.digest,
    })
}
const sizeOf = (text: string) => {
  const n = bytesOf(text)
  if (n > SITE_LIMIT) throw tooLarge(n, SITE_LIMIT)
  return n
}
/** Fails unless the owner's quota has room for `extra` more bytes (negative means freeing space). */
async function room(tx: Tx, owner: string, extra: number) {
  if (extra > 0 && !(await quota(tx, owner, BigInt(extra))).allowed) throw quotaExceeded()
}
type Live = Pick<SiteVersion, 'digest'> | null | undefined
/** What every summary needs besides the site row: its item's name and the owner's handle. */
type Names = { name: string; handle: string; level?: number }
function summary(s: Site, n: Names, origin: string, live: Live): SiteSummary {
  return {
    id: s.id,
    title: n.name,
    slug: s.slug,
    format: s.format as SiteFormat,
    live: s.live,
    changed: live ? live.digest !== s.digest : s.draftBytes > 0,
    address: siteAddress(origin, n.handle, s.slug),
    bytes: s.draftBytes,
    created: s.created.toISOString(),
    edited: s.edited.toISOString(),
    digest: s.digest,
    ...(n.level !== undefined && { level: n.level }),
  }
}
async function liveOf(tx: Tx, s: Site) {
  return s.live === null
    ? null
    : tx.siteVersion.findUnique({
        where: { site_number: { site: s.id, number: s.live } },
        select: { digest: true },
      })
}
/** The live versions' digests of several sites, keyed by site id. */
async function livesOf(tx: Tx, sites: Site[]) {
  const live = sites.filter((s) => s.live !== null)
  const rows = live.length
    ? await tx.siteVersion.findMany({
        where: { OR: live.map((s) => ({ site: s.id, number: s.live! })) },
        select: { site: true, digest: true },
      })
    : []
  return new Map(rows.map((r) => [r.site, r]))
}
/** Handles of several accounts, keyed by user id. */
async function handlesOf(tx: Tx, ids: string[]) {
  const users = await tx.user.findMany({ where: { id: { in: [...new Set(ids)] } } })
  return new Map(users.map((u) => [u.id, u]))
}
/**
 * A site and its item, when the caller can open the item: view access for reading, edit access
 * (`edit`) for changing the draft, settings or what's live. Sites the caller can't see, and sites in
 * trash, are reported as missing, so ids don't reveal what exists.
 */
async function open(tx: Tx, me: User, siteId: string, edit = false) {
  const s = await tx.site.findUnique({ where: { id: siteId } })
  if (!s) throw missing()
  const found = await capable(tx, me.id, s.id).catch((e: unknown) => {
    throw e instanceof Fault && e.status === 404 ? missing() : e
  })
  if (found.item.kind !== 'site') throw missing()
  if (edit && !found.caps.edit) throw forbidden('You can view this site but not change it')
  const handle =
    s.owner === me.id
      ? me.handle
      : ((await tx.user.findUnique({ where: { id: s.owner } }))?.handle ?? '')
  const names: Names = { name: found.item.name, handle, level: found.caps.level }
  return { s, item: found.item, names }
}
/** Fails while the owner already has `count` sites or more. */
async function limit(tx: Tx, owner: string) {
  const count = await tx.site.count({ where: { owner } })
  check(count < SITES_PER_USER, 'You can have at most ' + SITES_PER_USER + ' sites', 409, 'conflict')
}

const owner = {
  /** Every site the caller can open, newest edit first. */
  async list(me: User, origin: string) {
    return db.$transaction(async (tx) => {
      const items = (await visible(tx, me.id)).filter((x) => x.kind === 'site' && !x.trashed)
      const byId = new Map(items.map((x) => [x.id, x]))
      const sites = await tx.site.findMany({
        where: { id: { in: [...byId.keys()] } },
        orderBy: { edited: 'desc' },
      })
      const live = await livesOf(tx, sites)
      const people = await handlesOf(
        tx,
        sites.map((s) => s.owner),
      )
      return {
        sites: sites.map((s) => {
          const x = byId.get(s.id)!
          return summary(
            s,
            { name: x.name, handle: people.get(s.owner)?.handle ?? '', level: x.level },
            origin,
            live.get(s.id),
          )
        }),
      }
    })
  },
  async get(me: User, origin: string, b: unknown) {
    const q = z.object({ id }).parse(b)
    return db.$transaction(async (tx) => {
      const { s, names } = await open(tx, me, q.id)
      const versions = await tx.siteVersion.count({ where: { site: s.id } })
      return {
        ...summary(s, names, origin, await liveOf(tx, s)),
        draft: s.draft,
        versions,
      } satisfies SiteDetail
    })
  },
  /**
   * Creates a site and its item, in the caller's My Drive root or in a folder they can edit. A site
   * in someone else's shared folder belongs to that folder's owner, like any item created there, so
   * it uses their address, quota and site limit.
   */
  async create(me: User, origin: string, b: unknown) {
    const q = z
      .object({ title: siteTitle, slug, format, source: source.default(''), parent: id.nullish() })
      .parse(b)
    const draftBytes = sizeOf(q.source)
    const made = await write(async (tx) => {
      const folder = q.parent
        ? await need(tx, me.id, q.parent, 2).catch((e: unknown) => {
            throw e instanceof Fault && e.status === 404 ? unavailable('Folder unavailable') : e
          })
        : null
      check(
        !folder || (folder.kind === 'folder' && !folder.mount && !folder.trashed),
        'Sites can only be created in folders in My Drive',
        400,
        'invalid',
      )
      const owner = folder?.owner ?? me.id
      await limit(tx, owner)
      await taken(tx, owner, q.slug, owner === me.id)
      await room(tx, owner, draftBytes)
      const item = await tx.item.create({
        data: {
          owner,
          parent: folder?.id ?? null,
          name: q.title,
          kind: 'site',
          size: BigInt(draftBytes),
        },
      })
      await event(tx, me.id, 'siteCreate', item.id)
      const site = await tx.site.create({
        data: {
          id: item.id,
          owner,
          slug: q.slug,
          format: q.format,
          draft: q.source,
          draftBytes,
          digest: digestOf(q.format, q.source),
        },
      })
      const handle =
        owner === me.id
          ? me.handle
          : ((await tx.user.findUnique({ where: { id: owner } }))?.handle ?? '')
      return { site, names: { name: item.name, handle, level: owner === me.id ? 3 : 2 } }
    })
    return {
      ...summary(made.site, made.names, origin, null),
      draft: made.site.draft,
      versions: 0,
    } satisfies SiteDetail
  },
  /** Autosave. Writes no Change row: open clients refresh on every change, and drafts are private. */
  async save(me: User, origin: string, b: unknown) {
    const q = z.object({ id, source, base }).parse(b)
    const draftBytes = sizeOf(q.source)
    return write(async (tx) => {
      const { s, names } = await open(tx, me, q.id, true)
      unchanged(s, q.base)
      await room(tx, s.owner, draftBytes - s.draftBytes)
      const next = await tx.site.update({
        where: { id: s.id },
        data: { draft: q.source, draftBytes, digest: digestOf(s.format, q.source) },
      })
      // The item's size and modified time follow the draft, for Drive's lists and sorting.
      await tx.item.update({ where: { id: s.id }, data: { size: BigInt(draftBytes) } })
      return summary(next, names, origin, await liveOf(tx, next))
    })
  },
  async settings(me: User, origin: string, b: unknown) {
    const q = z
      .object({
        id,
        title: siteTitle.optional(),
        slug: slug.optional(),
        format: format.optional(),
        base,
      })
      .parse(b)
    return write(async (tx) => {
      const { s, names } = await open(tx, me, q.id, true)
      // A format change changes the digest, so a caller that saw an older draft can't adopt the new one.
      unchanged(s, q.base)
      if (q.slug && q.slug !== s.slug) await taken(tx, s.owner, q.slug, s.owner === me.id)
      if (q.title !== undefined && q.title !== names.name) {
        await tx.item.update({ where: { id: s.id }, data: { name: q.title } })
        names.name = q.title
      }
      const f = q.format ?? (s.format as SiteFormat)
      const next = await tx.site.update({
        where: { id: s.id },
        data: { slug: q.slug, format: f, digest: digestOf(f, s.draft) },
      })
      await event(tx, me.id, 'siteSettings', s.id)
      return summary(next, names, origin, await liveOf(tx, next))
    })
  },
  async publish(me: User, origin: string, b: unknown) {
    const q = z.object({ id, base }).parse(b)
    // Render outside the write lock; a large Markdown document can take a moment.
    const before = await db.$transaction((tx) => open(tx, me, q.id, true))
    // Publish only the draft the caller saw. A change during rendering is caught below.
    unchanged(before.s, q.base)
    const html = renderSite({
      format: before.s.format as SiteFormat,
      source: before.s.draft,
      title: before.names.name,
    })
    const bytes = before.s.draftBytes + bytesOf(html)
    return write(async (tx) => {
      const { s, names } = await open(tx, me, q.id, true)
      if (s.digest !== before.s.digest || names.name !== before.names.name)
        throw conflict('The draft changed while publishing. Publish again.')
      const latest = await tx.siteVersion.findFirst({
        where: { site: s.id },
        orderBy: { number: 'desc' },
        select: { number: true },
      })
      const n = (latest?.number ?? 0) + 1
      const old = await tx.siteVersion.findMany({
        where: { site: s.id },
        orderBy: { number: 'desc' },
        select: { number: true, bytes: true },
      })
      // The new version is live, so the previous live one may be pruned along with the oldest.
      const pruned = old.slice(VERSION_KEEP - 1)
      await room(tx, s.owner, bytes - pruned.reduce((sum, v) => sum + v.bytes, 0))
      await tx.siteVersion.create({
        data: stamp({
          site: s.id,
          number: n,
          format: s.format,
          source: s.draft,
          html,
          bytes,
          digest: s.digest,
          author: me.id,
        }),
      })
      if (pruned.length)
        await tx.siteVersion.deleteMany({
          where: { site: s.id, number: { in: pruned.map((v) => v.number) } },
        })
      const next = await tx.site.update({ where: { id: s.id }, data: { live: n } })
      await event(tx, me.id, 'sitePublish', s.id)
      return summary(next, names, origin, { digest: s.digest })
    })
  },
  async unpublish(me: User, origin: string, b: unknown) {
    const q = z.object({ id }).parse(b)
    return write(async (tx) => {
      const { s, names } = await open(tx, me, q.id, true)
      const next = await tx.site.update({ where: { id: s.id }, data: { live: null } })
      await event(tx, me.id, 'siteUnpublish', s.id)
      return summary(next, names, origin, null)
    })
  },
  async versions(me: User, _origin: string, b: unknown) {
    const q = z.object({ id }).parse(b)
    return db.$transaction(async (tx) => {
      const { s } = await open(tx, me, q.id)
      const rows = await tx.siteVersion.findMany({
        where: { site: s.id },
        orderBy: { number: 'desc' },
        select: { number: true, format: true, bytes: true, created: true, author: true, via: true },
      })
      const handles = await handlesOf(
        tx,
        rows.map((r) => r.author),
      )
      const agents = await agentNames(
        tx,
        rows.map((r) => r.via),
      )
      return {
        versions: rows.map((r): SiteVersionInfo => ({
          number: r.number,
          format: r.format as SiteFormat,
          bytes: r.bytes,
          created: r.created.toISOString(),
          author: handles.get(r.author)?.handle ?? '',
          via: agentName(agents, r.via),
          live: r.number === s.live,
        })),
      }
    })
  },
  async version(me: User, _origin: string, b: unknown) {
    const q = z.object({ id, number }).parse(b)
    return db.$transaction(async (tx) => {
      const { s } = await open(tx, me, q.id)
      const v = await tx.siteVersion.findUnique({
        where: { site_number: { site: s.id, number: q.number } },
      })
      if (!v) throw unavailable('Version unavailable')
      return { number: v.number, format: v.format as SiteFormat, source: v.source }
    })
  },
  /** Makes an earlier version live again. The draft is left as it is. */
  async rollback(me: User, origin: string, b: unknown) {
    const q = z.object({ id, number }).parse(b)
    return write(async (tx) => {
      const { s, names } = await open(tx, me, q.id, true)
      const v = await tx.siteVersion.findUnique({
        where: { site_number: { site: s.id, number: q.number } },
        select: { digest: true },
      })
      if (!v) throw unavailable('Version unavailable')
      const next = await tx.site.update({ where: { id: s.id }, data: { live: q.number } })
      await event(tx, me.id, 'siteRollback', s.id)
      return summary(next, names, origin, v)
    })
  },
  /** Replaces the draft (and format) with an earlier version's source. */
  async restore(me: User, origin: string, b: unknown) {
    const q = z.object({ id, number, base }).parse(b)
    return write(async (tx) => {
      const { s, names } = await open(tx, me, q.id, true)
      unchanged(s, q.base)
      const v = await tx.siteVersion.findUnique({
        where: { site_number: { site: s.id, number: q.number } },
      })
      if (!v) throw unavailable('Version unavailable')
      const draftBytes = bytesOf(v.source)
      await room(tx, s.owner, draftBytes - s.draftBytes)
      const next = await tx.site.update({
        where: { id: s.id },
        data: { draft: v.source, draftBytes, format: v.format, digest: v.digest },
      })
      await tx.item.update({ where: { id: s.id }, data: { size: BigInt(draftBytes) } })
      return {
        ...summary(next, names, origin, await liveOf(tx, next)),
        draft: next.draft,
        versions: await tx.siteVersion.count({ where: { site: s.id } }),
      } satisfies SiteDetail
    })
  },
}
/** Fails when the owner already has a site at this address. */
async function taken(tx: Tx, user: string, value: string, mine = true) {
  const other = await tx.site.findFirst({ where: { owner: user, slug: value } })
  if (other)
    throw conflict(
      mine
        ? 'You already have a site at this address'
        : 'This folder’s owner already has a site at this address',
      { slug: value },
    )
}
/** The first free address for a copy: `<slug>-copy`, then `<slug>-copy-2`, and so on. */
async function copySlug(tx: Tx, owner: string, from: string) {
  const used = new Set(
    (await tx.site.findMany({ where: { owner }, select: { slug: true } })).map((s) => s.slug),
  )
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '-copy' : '-copy-' + n
    const candidate = from.slice(0, 63 - suffix.length) + suffix
    if (!used.has(candidate)) return candidate
  }
}
/**
 * Duplicate for a site item: a new, unpublished site beside the original with a copy of its draft,
 * at the first free `-copy` address. Called by the items `copy` operation, which has checked access.
 */
export async function duplicateSite(tx: Tx, x: Item, title: string) {
  if (!sitesUrl()) throw new Fault('Sites aren’t set up on this server', 404, 'unavailable')
  const instance = await tx.instance.findFirstOrThrow()
  if (!instance.sites) throw forbidden('Sites are turned off on this server')
  const s = await tx.site.findUnique({ where: { id: x.id } })
  if (!s) throw missing()
  // "Copy of …" can run past the title limit; the copy keeps as much of the name as fits.
  const name = siteTitle.parse(title.normalize('NFC').trim().slice(0, TITLE_MAX))
  await limit(tx, x.owner)
  await room(tx, x.owner, s.draftBytes)
  const item = await tx.item.create({
    data: { kind: 'site', owner: x.owner, parent: x.parent, name, size: BigInt(s.draftBytes) },
  })
  await tx.site.create({
    data: {
      id: item.id,
      owner: x.owner,
      slug: await copySlug(tx, x.owner, s.slug),
      format: s.format,
      draft: s.draft,
      draftBytes: s.draftBytes,
      digest: s.digest,
    },
  })
  return item
}
/** Publishing state of site items for Drive lists, keyed by item id. */
export async function siteStates(tx: Tx, ids: string[], origin: string) {
  if (!ids.length) return new Map<string, ItemSite>()
  const sites = await tx.site.findMany({ where: { id: { in: ids } } })
  const live = await livesOf(tx, sites)
  const people = await handlesOf(
    tx,
    sites.map((s) => s.owner),
  )
  return new Map(
    sites.map((s): [string, ItemSite] => [
      s.id,
      {
        live: s.live,
        changed: live.get(s.id) ? live.get(s.id)!.digest !== s.digest : s.draftBytes > 0,
        address: siteAddress(origin, people.get(s.owner)?.handle ?? '', s.slug),
      },
    ]),
  )
}
/** Whether an item or any folder above it is in trash. */
async function inTrash(tx: Tx, id: string) {
  const seen = new Set<string>()
  let key: string | null = id
  while (key && !seen.has(key)) {
    seen.add(key)
    const x: Pick<Item, 'trashed' | 'parent'> | null = await tx.item.findUnique({
      where: { id: key },
      select: { trashed: true, parent: true },
    })
    if (!x || x.trashed) return true
    key = x.parent
  }
  return false
}

const admin = {
  async all(_me: User, origin: string) {
    return db.$transaction(async (tx) => {
      const sites = await tx.site.findMany({ orderBy: { edited: 'desc' } })
      const people = await handlesOf(
        tx,
        sites.map((s) => s.owner),
      )
      const items = new Map(
        (await tx.item.findMany({ where: { id: { in: sites.map((s) => s.id) } } })).map((x) => [
          x.id,
          x,
        ]),
      )
      const live = await livesOf(tx, sites)
      const instance = await tx.instance.findFirstOrThrow()
      const rows: SiteAdminRow[] = []
      for (const s of sites) {
        const u = people.get(s.owner)
        rows.push({
          ...summary(
            s,
            { name: items.get(s.id)?.name ?? '', handle: u?.handle ?? '' },
            origin,
            live.get(s.id),
          ),
          owner: { id: s.owner, handle: u?.handle ?? '', email: u?.email ?? '' },
          trashed: await inTrash(tx, s.id),
        })
      }
      return { enabled: instance.sites, url: origin, sites: rows }
    })
  },
  async enable(me: User, _origin: string, b: unknown) {
    const q = z.object({ value: z.boolean() }).parse(b)
    return write(async (tx) => {
      await tx.instance.update({ where: { id: 1 }, data: { sites: q.value } })
      await event(tx, me.id, q.value ? 'sitesOn' : 'sitesOff')
      return { enabled: q.value }
    })
  },
  async adminUnpublish(me: User, _origin: string, b: unknown) {
    const q = z.object({ id }).parse(b)
    return write(async (tx) => {
      const s = await tx.site.findUnique({ where: { id: q.id } })
      if (!s) throw missing()
      await tx.site.update({ where: { id: s.id }, data: { live: null } })
      await event(tx, me.id, 'siteAdminUnpublish', s.id)
      return { ok: true }
    })
  },
  /** Deletes a site for good: its item, draft, versions, and anything attached to the item. */
  async adminDelete(me: User, _origin: string, b: unknown) {
    const q = z.object({ id }).parse(b)
    return write(async (tx) => {
      const s = await tx.site.findUnique({ where: { id: q.id } })
      if (!s) throw missing()
      // As when trash is emptied: rows without a foreign key to the item are removed explicitly.
      const item = s.id
      await tx.notification.deleteMany({ where: { item } })
      await tx.comment.deleteMany({ where: { item } })
      await tx.favorite.deleteMany({ where: { item } })
      await tx.shareLink.deleteMany({ where: { item } })
      // Grants, the site and its versions go with the item.
      await tx.item.delete({ where: { id: item } })
      await event(tx, me.id, 'siteAdminDelete', item)
      return { ok: true }
    })
  },
}
type Op = (me: User, origin: string, b: unknown) => Promise<unknown>
const ownerOps: Record<string, Op> = owner
const adminOps: Record<string, Op> = admin

/** POST /api/v1/sites: `{op, ...}`. */
export async function siteCommand(me: User, body: unknown) {
  const { op } = z.object({ op: z.string() }).passthrough().parse(body)
  const origin = sitesUrl()
  if (!origin) throw new Fault('Sites aren’t set up on this server', 404, 'unavailable')
  if (Object.hasOwn(adminOps, op)) {
    if (!me.admin) throw forbidden('Administrators only')
    return adminOps[op](me, origin, body)
  }
  if (!Object.hasOwn(ownerOps, op)) throw new Fault('Unknown operation', 400, 'invalid')
  // While Sites are off, people can still see their list, but nothing else.
  const instance = await db.instance.findFirstOrThrow()
  if (!instance.sites && op !== 'list') throw forbidden('Sites are turned off on this server')
  return ownerOps[op](me, origin, body)
}
