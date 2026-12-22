// What every site operation shares: loading a site with the caller's access, summaries, and the size,
// quota, address and draft checks. Used by sites.ts (documents and publishing) and siteFiles.ts (files).
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Site, SiteVersion, User } from '@prisma/client'
import { db, type Tx } from '../../database/src/client'
import type { SiteSummary } from '../../contracts/src/client'
import {
  bytesOf,
  SITE_LIMIT,
  SITES_PER_USER,
  siteAddress,
  TITLE_MAX,
  TITLE_RULE,
  titleAllowed,
  type SiteFormat,
} from '../../sites/src/rules'
import { capable, quota } from './access'
import { check, Fault } from './policy'
import { conflict, forbidden, quotaExceeded, tooLarge, unavailable } from './errors'
import { sitesUrl } from './sitesConfig'

export const id = z.string().min(1).max(100)
export const siteTitle = z
  .string()
  .transform((s) => s.normalize('NFC').trim())
  .pipe(z.string().min(1).max(TITLE_MAX).refine(titleAllowed, TITLE_RULE))
export const source = z.string().max(SITE_LIMIT * 4)
export const number = z.int().min(1).max(2147483647)
/** The draft's digest as the caller last saw it. Optional, so callers that don't send it save as before. */
export const base = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .optional()

export const digestOf = (f: string, text: string) =>
  createHash('sha256')
    .update(f + '\n' + text)
    .digest('hex')

export const missing = () => unavailable('Site unavailable')
/** Fails when the draft changed since the caller read it (`base`), so neither side overwrites the other. */
export function unchanged(s: Pick<Site, 'digest'>, seen: string | undefined) {
  if (seen !== undefined && seen !== s.digest)
    throw new Fault('This draft changed since you last loaded it', 409, 'stale_draft', {
      digest: s.digest,
    })
}
export const sizeOf = (text: string) => {
  const n = bytesOf(text)
  if (n > SITE_LIMIT) throw tooLarge(n, SITE_LIMIT)
  return n
}
/** Fails unless the owner's quota has room for `extra` more bytes (negative means freeing space). */
export async function room(tx: Tx, owner: string, extra: number) {
  if (extra > 0 && !(await quota(tx, owner, BigInt(extra))).allowed) throw quotaExceeded()
}
export type Live = Pick<SiteVersion, 'digest'> | null | undefined
/** What every summary needs besides the site row: its item's name and size, and the owner's handle. */
export type Names = { name: string; handle: string; size: bigint | number; level?: number }
/** Whether publishing would change the live page. For files sites, `digest` is the newest version's. */
export const changed = (s: Site, live: Live) =>
  live ? live.digest !== s.digest : s.format === 'files' ? s.digest !== '' : s.draftBytes > 0
export function summary(s: Site, n: Names, origin: string, live: Live): SiteSummary {
  return {
    id: s.id,
    title: n.name,
    slug: s.slug,
    format: s.format as SiteFormat,
    live: s.live,
    changed: changed(s, live),
    address: siteAddress(origin, n.handle, s.slug),
    // A files site's item has the size of its newest version.
    bytes: s.format === 'files' ? Number(n.size) : s.draftBytes,
    created: s.created.toISOString(),
    edited: s.edited.toISOString(),
    digest: s.digest,
    ...(n.level !== undefined && { level: n.level }),
  }
}
export async function liveOf(tx: Tx, s: Site) {
  return s.live === null
    ? null
    : tx.siteVersion.findUnique({
        where: { site_number: { site: s.id, number: s.live } },
        select: { digest: true },
      })
}
/** The live versions' digests of several sites, keyed by site id. */
export async function livesOf(tx: Tx, sites: Site[]) {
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
export async function handlesOf(tx: Tx, ids: string[]) {
  const users = await tx.user.findMany({ where: { id: { in: [...new Set(ids)] } } })
  return new Map(users.map((u) => [u.id, u]))
}
/**
 * A site and its item, when the caller can open the item: view access for reading, edit access
 * (`edit`) for changing the draft, settings or what's live. Sites the caller can't see, and sites in
 * trash, are reported as missing, so ids don't reveal what exists.
 */
export async function open(tx: Tx, me: User, siteId: string, edit = false) {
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
  const names: Names = {
    name: found.item.name,
    size: found.item.size,
    handle,
    level: found.caps.level,
  }
  return { s, item: found.item, names }
}
/** Fails for files sites, which have no draft to change or publish. */
export const pageOnly = (s: Pick<Site, 'format'>) =>
  check(
    s.format !== 'files',
    'This site holds files and has no draft. Push files to it instead.',
    400,
    'invalid',
  )
/** The sites address, or a failure when Sites aren't set up or are turned off. */
export async function ready() {
  const origin = sitesUrl()
  if (!origin) throw new Fault('Sites aren’t set up on this server', 404, 'unavailable')
  const instance = await db.instance.findFirstOrThrow()
  if (!instance.sites) throw forbidden('Sites are turned off on this server')
  return origin
}
/** Fails while the owner already has `count` sites or more. */
export async function limit(tx: Tx, owner: string) {
  const count = await tx.site.count({ where: { owner } })
  check(count < SITES_PER_USER, 'You can have at most ' + SITES_PER_USER + ' sites', 409, 'conflict')
}

/** Fails when the owner already has a site at this address. */
export async function taken(tx: Tx, user: string, value: string, mine = true) {
  const other = await tx.site.findFirst({ where: { owner: user, slug: value } })
  if (other)
    throw conflict(
      mine
        ? 'You already have a site at this address'
        : 'This folder’s owner already has a site at this address',
      { slug: value },
    )
}
