// Sites: single Markdown or HTML documents, or folders of files such as a built Next.js app, published
// to the sites service, which serves them to the tailnet at /<handle>/<slug>. Every site is also a Drive
// item of kind 'site' with the same id: the item holds its name (the page title), folder, trash state,
// stars and sharing, and access follows Drive's rules, so people who can edit the item can change the
// draft and publish it. Drafts are otherwise private; Publish stores a numbered version and makes it
// live. Files sites have no draft: each push stores a version (siteFiles.ts), and Publish makes the
// newest one live. A site in trash, directly or through a folder, isn't served. Administrators can turn
// Sites off and remove any site.
import { z } from 'zod'
import type { Item, User } from '@prisma/client'
import { db, write, type Tx } from '../../database/src/client'
import type { ItemSite, SiteAdminRow, SiteDetail, SiteVersionInfo } from '../../contracts/src/client'
import { renderSite } from '../../sites/src/render'
import {
  bytesOf,
  siteAddress,
  siteFormats,
  slugPattern,
  TITLE_MAX,
  VERSION_KEEP,
  type PageFormat,
  type SiteFormat,
} from '../../sites/src/rules'
import { event, need, visible } from './access'
import { agentName, agentNames } from './activity'
import { stamp } from './attribution'
import { check, Fault } from './policy'
import { conflict, forbidden, unavailable } from './errors'
import { sitesUrl } from './sitesConfig'
import {
  base,
  changed,
  digestOf,
  handlesOf,
  id,
  limit,
  liveOf,
  livesOf,
  missing,
  number,
  open,
  pageOnly,
  ready,
  room,
  siteTitle,
  sizeOf,
  source,
  summary,
  taken,
  unchanged,
} from './siteCore'
import { fileOps, goLive, latestFiles, sweep } from './siteFiles'

export { digestOf, siteTitle, unchanged }
const slug = z.string().regex(slugPattern, 'Use lowercase letters, digits and hyphens')
const format = z.enum(siteFormats)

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
            { name: x.name, size: x.size, handle: people.get(s.owner)?.handle ?? '', level: x.level },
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
    check(
      q.format !== 'files' || !q.source,
      'A files site has no source. Push files to it.',
      400,
      'invalid',
    )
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
          digest: q.format === 'files' ? '' : digestOf(q.format, q.source),
        },
      })
      const handle =
        owner === me.id
          ? me.handle
          : ((await tx.user.findUnique({ where: { id: owner } }))?.handle ?? '')
      return {
        site,
        names: { name: item.name, size: item.size, handle, level: owner === me.id ? 3 : 2 },
      }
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
      pageOnly(s)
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
        leaveFiles: z.boolean().default(false),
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
      let digest = s.digest
      // Apps from before files sites show their format as Markdown and send that with any change.
      check(
        f === s.format || s.format !== 'files' || q.leaveFiles,
        'This site holds files. Update the DevDrive app to change its settings.',
        400,
        'invalid',
      )
      if (f !== s.format) {
        // The draft stays when a site becomes a files site, and pushed versions stay when it stops
        // being one, so changing the format loses nothing either way.
        const pushed = f === 'files' ? await latestFiles(tx, s.id) : null
        digest = f === 'files' ? (pushed?.digest ?? '') : digestOf(f, s.draft)
        names.size = BigInt(f === 'files' ? (pushed?.bytes ?? 0) : s.draftBytes)
        await tx.item.update({ where: { id: s.id }, data: { size: names.size } })
      }
      const next = await tx.site.update({
        where: { id: s.id },
        data: { slug: q.slug, format: f, digest },
      })
      await event(tx, me.id, 'siteSettings', s.id)
      return summary(next, names, origin, await liveOf(tx, next))
    })
  },
  /** Publishes the draft as a new version, or makes a files site's newest version live. */
  async publish(me: User, origin: string, b: unknown) {
    const q = z.object({ id, base }).parse(b)
    // Render outside the write lock; a large Markdown document can take a moment.
    const before = await db.$transaction((tx) => open(tx, me, q.id, true))
    // Publish only the draft the caller saw. A change during rendering is caught below.
    unchanged(before.s, q.base)
    if (before.s.format === 'files')
      return write(async (tx) => {
        const { s, names } = await open(tx, me, q.id, true)
        unchanged(s, q.base)
        const newest = s.format === 'files' ? await latestFiles(tx, s.id) : null
        check(newest, 'Push files to this site before publishing it', 400, 'invalid')
        const next = await goLive(tx, me, s, newest, 'sitePublish')
        return summary(next, names, origin, newest)
      })
    const html = renderSite({
      format: before.s.format as PageFormat,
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
        select: { number: true, bytes: true, format: true },
      })
      // The new version is live, so the previous live one may be pruned along with the oldest.
      const pruned = old.slice(VERSION_KEEP - 1)
      // The files of a site that used to hold some are counted, and freed, separately.
      const freed = pruned.reduce((sum, v) => sum + (v.format === 'files' ? 0 : v.bytes), 0)
      await room(tx, s.owner, bytes - freed)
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
      if (pruned.some((v) => v.format === 'files')) await sweep(tx, s.id)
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
        select: {
          number: true,
          format: true,
          bytes: true,
          created: true,
          author: true,
          via: true,
          files: true,
          message: true,
        },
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
          ...(r.format === 'files' && { files: r.files, message: r.message }),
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
      check(v.format !== 'files', 'This version holds files, not one document', 400, 'invalid')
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
        select: { number: true, format: true, digest: true },
      })
      if (!v) throw unavailable('Version unavailable')
      const next = await goLive(tx, me, s, v, 'siteRollback')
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
      check(
        v.format !== 'files',
        'This version holds files, so it can’t become a draft. Make it live instead.',
        400,
        'invalid',
      )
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
  await ready()
  const s = await tx.site.findUnique({ where: { id: x.id } })
  if (!s) throw missing()
  // A build only works at the address it was made for, so a copy at another one would be broken.
  check(
    s.format !== 'files',
    'Sites that hold files can’t be duplicated. Create a new site and push a build made for its address.',
    400,
    'invalid',
  )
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
        changed: changed(s, live.get(s.id)),
        address: siteAddress(origin, people.get(s.owner)?.handle ?? '', s.slug),
        format: s.format as SiteFormat,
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
            {
              name: items.get(s.id)?.name ?? '',
              size: items.get(s.id)?.size ?? 0,
              handle: u?.handle ?? '',
            },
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
export const ownerOps: Record<string, Op> = { ...owner, ...fileOps }
export const adminOps: Record<string, Op> = admin

/**
 * Whether an item is a published site, or a folder with one in it: trashing it takes the site offline
 * and restoring it puts the site back. Sites are never in mounted folders, so those aren't searched.
 */
export async function holdsPublished(id: string): Promise<'site' | 'folder' | null> {
  const x = await db.item.findUnique({ where: { id }, select: { kind: true, mount: true } })
  if (!x || x.mount) return null
  const sites: string[] = x.kind === 'site' ? [id] : []
  let frontier = x.kind === 'folder' ? [id] : []
  // Trashing marks only the folder, so its contents go offline and come back with it. Items
  // trashed on their own stay in trash either way.
  while (frontier.length) {
    const children = await db.item.findMany({
      where: { parent: { in: frontier }, trashed: null },
      select: { id: true, kind: true },
    })
    sites.push(...children.filter((c) => c.kind === 'site').map((c) => c.id))
    frontier = children.filter((c) => c.kind === 'folder').map((c) => c.id)
  }
  if (!sites.length) return null
  const live = await db.site.count({ where: { id: { in: sites }, live: { not: null } } })
  return live ? (x.kind === 'site' ? 'site' : 'folder') : null
}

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
