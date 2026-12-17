// Sites: single Markdown or HTML documents that their owners publish to the sites service, which serves
// them to the tailnet at /<handle>/<slug>. Drafts are private; Publish stores a numbered version and
// makes it live. Owners manage their own sites; administrators can turn Sites off and remove any site.
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Site, SiteVersion, User } from '@prisma/client'
import { db, write, type Tx } from '../../database/src/client'
import type { SiteAdminRow, SiteDetail, SiteSummary, SiteVersionInfo } from '../../contracts/src/client'
import { renderSite } from '../../sites/src/render'
import {
  bytesOf,
  SITE_LIMIT,
  SITES_PER_USER,
  siteAddress,
  siteFormats,
  slugPattern,
  TITLE_MAX,
  VERSION_KEEP,
  type SiteFormat,
} from '../../sites/src/rules'
import { event, quota } from './access'
import { agentName, agentNames } from './activity'
import { stamp } from './attribution'
import { check, Fault } from './policy'
import { conflict, forbidden, quotaExceeded, tooLarge, unavailable } from './errors'
import { sitesUrl } from './sitesConfig'

const id = z.string().min(1).max(100)
const title = z
  .string()
  .transform((s) => s.normalize('NFC').trim())
  .pipe(z.string().min(1).max(TITLE_MAX))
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
function summary(s: Site, handle: string, origin: string, live: Live): SiteSummary {
  return {
    id: s.id,
    title: s.title,
    slug: s.slug,
    format: s.format as SiteFormat,
    live: s.live,
    changed: live ? live.digest !== s.digest : s.draftBytes > 0,
    address: siteAddress(origin, handle, s.slug),
    bytes: s.draftBytes,
    created: s.created.toISOString(),
    edited: s.edited.toISOString(),
    digest: s.digest,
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
async function own(tx: Tx, me: User, siteId: string) {
  const s = await tx.site.findUnique({ where: { id: siteId } })
  // Someone else's site is reported as missing, so ids don't reveal what exists.
  if (!s || s.owner !== me.id) throw missing()
  return s
}

const owner = {
  async list(me: User, origin: string) {
    return db.$transaction(async (tx) => {
      const sites = await tx.site.findMany({ where: { owner: me.id }, orderBy: { edited: 'desc' } })
      const live = await livesOf(tx, sites)
      return { sites: sites.map((s) => summary(s, me.handle, origin, live.get(s.id))) }
    })
  },
  async get(me: User, origin: string, b: unknown) {
    const q = z.object({ id }).parse(b)
    return db.$transaction(async (tx) => {
      const s = await own(tx, me, q.id)
      const versions = await tx.siteVersion.count({ where: { site: s.id } })
      return {
        ...summary(s, me.handle, origin, await liveOf(tx, s)),
        draft: s.draft,
        versions,
      } satisfies SiteDetail
    })
  },
  async create(me: User, origin: string, b: unknown) {
    const q = z.object({ title, slug, format, source: source.default('') }).parse(b)
    const draftBytes = sizeOf(q.source)
    const s = await write(async (tx) => {
      const count = await tx.site.count({ where: { owner: me.id } })
      check(count < SITES_PER_USER, 'You can have at most ' + SITES_PER_USER + ' sites', 409, 'conflict')
      await taken(tx, me.id, q.slug)
      await room(tx, me.id, draftBytes)
      await event(tx, me.id, 'siteCreate')
      return tx.site.create({
        data: {
          owner: me.id,
          title: q.title,
          slug: q.slug,
          format: q.format,
          draft: q.source,
          draftBytes,
          digest: digestOf(q.format, q.source),
        },
      })
    })
    return { ...summary(s, me.handle, origin, null), draft: s.draft, versions: 0 } satisfies SiteDetail
  },
  /** Autosave. Writes no Change row: open clients refresh on every change, and drafts are private. */
  async save(me: User, origin: string, b: unknown) {
    const q = z.object({ id, source, base }).parse(b)
    const draftBytes = sizeOf(q.source)
    return write(async (tx) => {
      const s = await own(tx, me, q.id)
      unchanged(s, q.base)
      await room(tx, me.id, draftBytes - s.draftBytes)
      const next = await tx.site.update({
        where: { id: s.id },
        data: { draft: q.source, draftBytes, digest: digestOf(s.format, q.source) },
      })
      return summary(next, me.handle, origin, await liveOf(tx, next))
    })
  },
  async settings(me: User, origin: string, b: unknown) {
    const q = z
      .object({
        id,
        title: title.optional(),
        slug: slug.optional(),
        format: format.optional(),
        base,
      })
      .parse(b)
    return write(async (tx) => {
      const s = await own(tx, me, q.id)
      // A format change changes the digest, so a caller that saw an older draft can't adopt the new one.
      unchanged(s, q.base)
      if (q.slug && q.slug !== s.slug) await taken(tx, me.id, q.slug)
      const f = q.format ?? (s.format as SiteFormat)
      const next = await tx.site.update({
        where: { id: s.id },
        data: { title: q.title, slug: q.slug, format: f, digest: digestOf(f, s.draft) },
      })
      await event(tx, me.id, 'siteSettings')
      return summary(next, me.handle, origin, await liveOf(tx, next))
    })
  },
  async publish(me: User, origin: string, b: unknown) {
    const q = z.object({ id, base }).parse(b)
    // Render outside the write lock; a large Markdown document can take a moment.
    const before = await db.site.findUnique({ where: { id: q.id } })
    if (!before || before.owner !== me.id) throw missing()
    // Publish only the draft the caller saw. A change during rendering is caught below.
    unchanged(before, q.base)
    const html = renderSite({
      format: before.format as SiteFormat,
      source: before.draft,
      title: before.title,
    })
    const bytes = before.draftBytes + bytesOf(html)
    return write(async (tx) => {
      const s = await own(tx, me, q.id)
      if (s.digest !== before.digest || s.title !== before.title)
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
      await room(tx, me.id, bytes - pruned.reduce((sum, v) => sum + v.bytes, 0))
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
      await event(tx, me.id, 'sitePublish')
      return summary(next, me.handle, origin, { digest: s.digest })
    })
  },
  async unpublish(me: User, origin: string, b: unknown) {
    const q = z.object({ id }).parse(b)
    return write(async (tx) => {
      const s = await own(tx, me, q.id)
      const next = await tx.site.update({ where: { id: s.id }, data: { live: null } })
      await event(tx, me.id, 'siteUnpublish')
      return summary(next, me.handle, origin, null)
    })
  },
  async versions(me: User, _origin: string, b: unknown) {
    const q = z.object({ id }).parse(b)
    return db.$transaction(async (tx) => {
      const s = await own(tx, me, q.id)
      const rows = await tx.siteVersion.findMany({
        where: { site: s.id },
        orderBy: { number: 'desc' },
        select: { number: true, format: true, bytes: true, created: true, author: true, via: true },
      })
      const ids = [...new Set(rows.map((r) => r.author))]
      const users = await tx.user.findMany({ where: { id: { in: ids } } })
      const handles = new Map(users.map((u) => [u.id, u.handle]))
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
          author: handles.get(r.author) ?? '',
          via: agentName(agents, r.via),
          live: r.number === s.live,
        })),
      }
    })
  },
  async version(me: User, _origin: string, b: unknown) {
    const q = z.object({ id, number }).parse(b)
    return db.$transaction(async (tx) => {
      const s = await own(tx, me, q.id)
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
      const s = await own(tx, me, q.id)
      const v = await tx.siteVersion.findUnique({
        where: { site_number: { site: s.id, number: q.number } },
        select: { digest: true },
      })
      if (!v) throw unavailable('Version unavailable')
      const next = await tx.site.update({ where: { id: s.id }, data: { live: q.number } })
      await event(tx, me.id, 'siteRollback')
      return summary(next, me.handle, origin, v)
    })
  },
  /** Replaces the draft (and format) with an earlier version's source. */
  async restore(me: User, origin: string, b: unknown) {
    const q = z.object({ id, number, base }).parse(b)
    return write(async (tx) => {
      const s = await own(tx, me, q.id)
      unchanged(s, q.base)
      const v = await tx.siteVersion.findUnique({
        where: { site_number: { site: s.id, number: q.number } },
      })
      if (!v) throw unavailable('Version unavailable')
      const draftBytes = bytesOf(v.source)
      await room(tx, me.id, draftBytes - s.draftBytes)
      const next = await tx.site.update({
        where: { id: s.id },
        data: { draft: v.source, draftBytes, format: v.format, digest: v.digest },
      })
      return {
        ...summary(next, me.handle, origin, await liveOf(tx, next)),
        draft: next.draft,
        versions: await tx.siteVersion.count({ where: { site: s.id } }),
      } satisfies SiteDetail
    })
  },
  async delete(me: User, _origin: string, b: unknown) {
    const q = z.object({ id }).parse(b)
    return write(async (tx) => {
      const s = await own(tx, me, q.id)
      await tx.site.delete({ where: { id: s.id } })
      await event(tx, me.id, 'siteDelete')
      return { ok: true }
    })
  },
}
async function taken(tx: Tx, user: string, value: string) {
  const other = await tx.site.findFirst({ where: { owner: user, slug: value } })
  if (other) throw conflict('You already have a site at this address', { slug: value })
}

const admin = {
  async all(_me: User, origin: string) {
    return db.$transaction(async (tx) => {
      const sites = await tx.site.findMany({ orderBy: { edited: 'desc' } })
      const users = await tx.user.findMany({
        where: { id: { in: [...new Set(sites.map((s) => s.owner))] } },
      })
      const people = new Map(users.map((u) => [u.id, u]))
      const live = await livesOf(tx, sites)
      const instance = await tx.instance.findFirstOrThrow()
      return {
        enabled: instance.sites,
        url: origin,
        sites: sites.map((s): SiteAdminRow => {
          const u = people.get(s.owner)
          return {
            ...summary(s, u?.handle ?? '', origin, live.get(s.id)),
            owner: { id: s.owner, handle: u?.handle ?? '', email: u?.email ?? '' },
          }
        }),
      }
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
      await event(tx, me.id, 'siteAdminUnpublish')
      return { ok: true }
    })
  },
  async adminDelete(me: User, _origin: string, b: unknown) {
    const q = z.object({ id }).parse(b)
    return write(async (tx) => {
      const s = await tx.site.findUnique({ where: { id: q.id } })
      if (!s) throw missing()
      await tx.site.delete({ where: { id: s.id } })
      await event(tx, me.id, 'siteAdminDelete')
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
  // While Sites are off, owners can still see their list, but nothing else.
  const instance = await db.instance.findFirstOrThrow()
  if (!instance.sites && op !== 'list') throw forbidden('Sites are turned off on this server')
  return ownerOps[op](me, origin, body)
}
