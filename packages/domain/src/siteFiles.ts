// Files sites: a site whose content is a folder of files, such as a built Next.js or Vite app. There is
// no draft. Each push stores a new numbered version, and one version is live, so publishing and rolling
// back only move a pointer.
//
// A version is a list of SiteFile rows (path and digest). Contents are SiteBlob rows, stored once per
// site, so pushing a build that changed a little adds little. A push stores its contents first, outside
// the write lock, then records the version under it. Contents no version uses are removed when a push
// fails or finishes; what a crashed push leaves goes with the site's next push an hour later.
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { z } from 'zod'
import type { Site, User } from '@prisma/client'
import { db, write, type Tx } from '../../database/src/client'
import type { SiteFileContent, SiteFiles, SitePush, SiteUpload } from '../../contracts/src/client'
import { fileTooLarge, pushTooLarge, readArchive } from '../../sites/src/archive'
import {
  basePath,
  buildNotes,
  cleanPath,
  clutter,
  contentType,
  ignored,
  wrapper,
} from '../../sites/src/files'
import {
  FILE_LIMIT,
  FILES_MAX,
  MESSAGE_MAX,
  PUSH_LIMIT,
  SITE_LIMIT,
  siteAddress,
  VERSION_KEEP,
} from '../../sites/src/rules'
import { entry, padding, trailer } from '../../sites/src/tar'
import { event, quota } from './access'
import { stamp } from './attribution'
import { conflict, quotaExceeded, unavailable } from './errors'
import { check, Fault } from './policy'
import { base, id, livesOf, number, open, ready, summary, unchanged } from './siteCore'
import { uploadCommand } from './siteUpload'

type Stored = { digest: string; size: number }
type Entries = Map<string, Stored>
export type PushOptions = { publish?: boolean; message?: string }
export const message = z.string().trim().max(MESSAGE_MAX).default('')
const invalid = (text: string) => new Fault(text, 400, 'invalid')
const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')
function* batches<T>(list: T[], size: number) {
  for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size)
}

const NO_INDEX =
  'There is no index.html at the top level, so there’s nothing to show at the site’s address. Push the folder the build makes, such as out or dist.'

/** The newest pushed version, or null before the first push. */
export const latestFiles = (tx: Tx, site: string) =>
  tx.siteVersion.findFirst({
    where: { site, format: 'files' },
    orderBy: { number: 'desc' },
    select: { number: true, digest: true, bytes: true, format: true },
  })
/** Makes a version live. A files version needs a page to show at the site's address. */
export async function goLive(
  tx: Tx,
  me: User,
  s: Site,
  v: { number: number; format: string },
  action: 'sitePublish' | 'siteRollback',
) {
  if (v.format === 'files') {
    const index = await tx.siteFile.findUnique({
      where: { site_version_path: { site: s.id, version: v.number, path: 'index.html' } },
      select: { path: true },
    })
    check(index, NO_INDEX, 400, 'invalid')
  }
  const next = await tx.site.update({ where: { id: s.id }, data: { live: v.number } })
  await event(tx, me.id, action, s.id)
  return next
}
/**
 * Removes contents that no version uses: those last pushed over an hour ago, which no push in progress
 * can be counting on, and those with the given digests. Call it under the write lock.
 */
export const sweep = (tx: Tx, site: string, digests: string[] = []) =>
  tx.$executeRaw`DELETE FROM "SiteBlob" b WHERE b."site" = ${site}
    AND (b."seen" < (now() AT TIME ZONE 'UTC') - interval '1 hour' OR b."digest" = ANY(${digests}::text[]))
    AND NOT EXISTS (SELECT 1 FROM "SiteFile" f WHERE f."site" = b."site" AND f."digest" = b."digest")`

/** Opens a files site for pushing to it. */
async function openFiles(tx: Tx, me: User, site: string) {
  const found = await open(tx, me, site, true)
  check(
    found.s.format === 'files',
    'This site is a single page. Change its format to Files to push files to it.',
    400,
    'invalid',
  )
  return found
}
/** Stores one file's content unless the site has it already. New digests are added to `added`. */
async function store(site: string, data: Buffer, added: string[]): Promise<Stored> {
  const digest = sha256(data)
  const seen = new Date()
  const known = await db.siteBlob.updateMany({ where: { site, digest }, data: { seen } })
  if (!known.count) {
    added.push(digest)
    // createMany, because create would send the content back.
    await db.siteBlob.createMany({
      data: [{ site, digest, size: BigInt(data.length), data: new Uint8Array(data), seen }],
      skipDuplicates: true,
    })
  }
  return { digest, size: data.length }
}
/** Runs a push, removing the contents it stored if it fails. */
async function pushing<T>(site: string, run: (added: string[]) => Promise<T>) {
  const added: string[] = []
  try {
    return await run(added)
  } catch (e) {
    if (added.length) await write((tx) => sweep(tx, site, added)).catch(() => {})
    throw e
  }
}
function add(entries: Entries, path: string, file: Stored) {
  if (!entries.has(path) && entries.size >= FILES_MAX)
    throw new Fault(`A site can have at most ${FILES_MAX} files`, 413, 'too_large', { limit: FILES_MAX })
  entries.set(path, file)
}

/** Records stored files as a new version, and makes it live when asked. */
async function commit(
  me: User,
  origin: string,
  site: string,
  entries: Entries,
  o: PushOptions & { base?: string; skipped?: string[] },
): Promise<SitePush> {
  check(entries.size, 'There are no files to push', 400, 'invalid')
  check(!o.publish || entries.has('index.html'), NO_INDEX, 400, 'invalid')
  const rows = [...entries]
    .map(([path, f]) => ({ path, ...f }))
    .sort((a, b) => (a.path < b.path ? -1 : 1))
  const bytes = rows.reduce((sum, r) => sum + r.size, 0)
  if (bytes > PUSH_LIMIT) throw pushTooLarge()
  const digest = sha256('files\n' + rows.map((r) => r.path + '\0' + r.digest + '\n').join(''))
  const home = entries.get('index.html')
  const index = !home
    ? null
    : home.size > SITE_LIMIT
      ? ''
      : (await content(site, home.digest)).toString()
  return write(async (tx) => {
    const { s, names } = await openFiles(tx, me, site)
    if (o.base !== undefined && o.base !== s.digest)
      throw conflict('Another push changed this site’s files. Read them again, then push again.')
    const newest = await latestFiles(tx, site)
    const created = newest?.digest !== digest
    let version = newest?.number ?? 0
    let next = s
    if (created) {
      const digests = [...new Set(rows.map((r) => r.digest))]
      let found = 0
      for (const some of batches(digests, 5000))
        found += await tx.siteBlob.count({ where: { site, digest: { in: some } } })
      if (found !== digests.length) throw conflict('Another push changed this site’s files. Push again.')
      const old = await tx.siteVersion.findMany({
        where: { site },
        orderBy: { number: 'desc' },
        select: { number: true },
      })
      version = (old[0]?.number ?? 0) + 1
      await tx.siteVersion.create({
        data: stamp({
          site,
          number: version,
          format: 'files',
          source: '',
          html: '',
          bytes,
          digest,
          author: me.id,
          files: rows.length,
          message: o.message ?? '',
        }),
      })
      for (const some of batches(rows, 2000))
        await tx.siteFile.createMany({ data: some.map((r) => ({ site, version, ...r })) })
      // The live version stays, unless this one replaces it.
      const pruned = old
        .slice(VERSION_KEEP - 1)
        .map((v) => v.number)
        .filter((n) => o.publish || n !== s.live)
      if (pruned.length) await tx.siteVersion.deleteMany({ where: { site, number: { in: pruned } } })
      names.size = BigInt(bytes)
      await tx.item.update({ where: { id: site }, data: { size: names.size } })
      next = await tx.site.update({ where: { id: site }, data: { digest } })
      await event(tx, me.id, 'sitePush', site)
    }
    if (o.publish && s.live !== version)
      next = await goLive(tx, me, next, { number: version, format: 'files' }, 'sitePublish')
    await sweep(tx, site)
    // The new contents are stored already, so they're part of what's used.
    if (created && !(await quota(tx, s.owner, 0n)).allowed) throw quotaExceeded()
    const live = (await livesOf(tx, [next])).get(site)
    const address = siteAddress(origin, names.handle, s.slug)
    return {
      site: summary(next, names, origin, live),
      version,
      created,
      files: rows.length,
      notes: buildNotes({
        paths: rows.map((r) => r.path),
        index,
        base: basePath(address),
        skipped: o.skipped,
      }),
    }
  })
}

/** Pushes an archive (tar, .tar.gz or .zip) as a whole new version. */
export async function pushArchive(
  me: User,
  site: string,
  body: AsyncIterable<Uint8Array>,
  o: PushOptions = {},
): Promise<SitePush> {
  const origin = await ready()
  await db.$transaction((tx) => openFiles(tx, me, site))
  return pushing(site, async (added) => {
    let entries: Entries = new Map()
    const skipped: string[] = []
    for await (const f of readArchive(body)) {
      const path = cleanPath(f.path)
      if (!path) throw invalid('A site can’t store a file at ' + JSON.stringify(f.path.slice(0, 200)))
      if (clutter(path)) continue
      if (!f.data || ignored(path)) skipped.push(path)
      else add(entries, path, await store(site, f.data, added))
    }
    const folder = wrapper(entries.keys())
    if (folder) entries = new Map([...entries].map(([path, f]) => [path.slice(folder.length), f]))
    return commit(me, origin, site, entries, { ...o, skipped })
  })
}

/** One file's content, or a failure when it's gone. */
async function content(site: string, digest: string) {
  const blob = await db.siteBlob.findUnique({
    where: { site_digest: { site, digest } },
    select: { data: true },
  })
  if (!blob) throw unavailable('File unavailable')
  return Buffer.from(blob.data)
}
/** The version asked for, or the newest one; null when nothing was pushed yet. */
async function versionOf(tx: Tx, site: string, n: number | undefined) {
  if (n === undefined) return latestFiles(tx, site)
  const v = await tx.siteVersion.findUnique({
    where: { site_number: { site, number: n } },
    select: { number: true, digest: true, bytes: true, format: true },
  })
  if (!v) throw unavailable('Version unavailable')
  check(v.format === 'files', 'This version is a single page, not files', 400, 'invalid')
  return v
}
const filesOf = (tx: Tx, site: string, version: number) =>
  tx.siteFile.findMany({ where: { site, version }, orderBy: { path: 'asc' } })
/** One file of a version (the newest by default), checking that the caller can open the site. */
async function fileAt(me: User, site: string, n: number | undefined, path: string) {
  const found = await db.$transaction(async (tx) => {
    const { s } = await open(tx, me, site)
    const v = await versionOf(tx, s.id, n)
    return (
      v &&
      (await tx.siteFile.findUnique({
        where: { site_version_path: { site: s.id, version: v.number, path } },
      }))
    )
  })
  if (!found) throw unavailable('File unavailable')
  return found
}
/** Text for showing, or null for anything else. */
function textOf(data: Buffer) {
  if (data.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    return null
  }
}

const filePath = z.string().transform((raw, ctx) => {
  const path = cleanPath(raw)
  if (path !== null) return path
  ctx.addIssue({ code: 'custom', message: 'Use a relative path such as assets/app.js' })
  return z.NEVER
})
/** Operations of /api/v1/sites for files sites, beside the ones in sites.ts. */
export const fileOps = {
  /** Files of a version (the newest by default), by path. */
  async files(me: User, _origin: string, b: unknown): Promise<SiteFiles> {
    const q = z.object({ id, number: number.optional() }).parse(b)
    return db.$transaction(async (tx) => {
      const { s } = await open(tx, me, q.id)
      const v = await versionOf(tx, s.id, q.number)
      if (!v) return { number: null, files: [] }
      const files = await filesOf(tx, s.id, v.number)
      return { number: v.number, files: files.map((f) => ({ path: f.path, size: f.size })) }
    })
  },
  async file(me: User, _origin: string, b: unknown): Promise<SiteFileContent> {
    const q = z.object({ id, number: number.optional(), path: z.string().max(4096) }).parse(b)
    const f = await fileAt(me, q.id, q.number, q.path)
    const text = f.size <= SITE_LIMIT ? textOf(await content(f.site, f.digest)) : null
    return { number: f.version, path: f.path, size: f.size, type: contentType(f.path), text }
  },
  /**
   * Pushes files sent in the request, on top of the newest version unless `replace` is set. `base` is
   * the site's digest as the caller last saw it.
   */
  async push(me: User, origin: string, b: unknown): Promise<SitePush> {
    const q = z
      .object({
        id,
        files: z
          .array(
            z.object({ path: filePath, text: z.string().optional(), base64: z.base64().optional() }),
          )
          .max(1000)
          .default([]),
        remove: z.array(z.string().max(4096)).max(1000).default([]),
        replace: z.boolean().default(false),
        publish: z.boolean().default(false),
        message,
        base,
      })
      .parse(b)
    const { digest, entries } = await db.$transaction(async (tx) => {
      const { s } = await openFiles(tx, me, q.id)
      unchanged(s, q.base)
      const newest = q.replace ? null : await latestFiles(tx, s.id)
      const files = newest ? await filesOf(tx, s.id, newest.number) : []
      return {
        digest: s.digest,
        entries: new Map(files.map((f) => [f.path, { digest: f.digest, size: f.size }])) as Entries,
      }
    })
    for (const path of q.remove) {
      const gone = [...entries.keys()].filter(
        (p) => p === path || p.startsWith(path.replace(/\/*$/, '/')),
      )
      if (!gone.length) throw invalid('There is no ' + JSON.stringify(path) + ' to remove')
      for (const p of gone) entries.delete(p)
    }
    return pushing(q.id, async (added) => {
      for (const f of q.files) {
        if ((f.text === undefined) === (f.base64 === undefined))
          throw invalid('Give text or base64 for ' + f.path)
        if (ignored(f.path) || clutter(f.path)) throw invalid('Sites don’t store ' + f.path)
        const data = f.text !== undefined ? Buffer.from(f.text) : Buffer.from(f.base64!, 'base64')
        if (data.length > FILE_LIMIT) throw fileTooLarge(f.path)
        add(entries, f.path, await store(q.id, data, added))
      }
      return commit(me, origin, q.id, entries, {
        publish: q.publish,
        message: q.message,
        // A push that keeps earlier files must build on the version it read.
        base: q.replace ? q.base : digest,
      })
    })
  },
  /** A command that pushes a folder from a terminal, for people and agents working on a build. */
  async upload(me: User, _origin: string, b: unknown): Promise<SiteUpload> {
    const q = z
      .object({
        id,
        folder: z.string().min(1).max(1000).default('out'),
        publish: z.boolean().default(false),
        message,
      })
      .parse(b)
    await db.$transaction((tx) => openFiles(tx, me, q.id))
    return uploadCommand(me, q)
  },
}

/** GET /api/v1/download/<site>?site&v=<version>[&path=<file>]: one file, or a whole version as a tar. */
export async function downloadFiles(me: User, site: string, params: URLSearchParams) {
  await ready()
  const n = params.has('v') ? number.parse(Number(params.get('v'))) : undefined
  const path = params.get('path')
  if (path !== null) {
    const f = await fileAt(me, site, n, path)
    const data = await content(f.site, f.digest)
    return attachment(path.split('/').pop()!, data.length, new Uint8Array(data))
  }
  const { slug, version, files } = await db.$transaction(async (tx) => {
    const { s } = await open(tx, me, site)
    const v = await versionOf(tx, s.id, n)
    if (!v) throw unavailable('Nothing was pushed to this site yet')
    return { slug: s.slug, version: v.number, files: await filesOf(tx, s.id, v.number) }
  })
  const parts = files.map((f) => ({ f, head: entry(f.path, f.size), pad: padding(f.size) }))
  const end = trailer()
  const size = parts.reduce(
    (sum, p) => sum + p.head.reduce((n, h) => n + h.length, 0) + p.f.size + p.pad.length,
    end.length,
  )
  async function* tar() {
    for (const { f, head, pad } of parts) {
      yield* head
      if (f.size) yield await content(f.site, f.digest)
      if (pad.length) yield pad
    }
    yield end
  }
  return attachment(
    `${slug}-v${version}.tar`,
    size,
    Readable.toWeb(Readable.from(tar())) as ReadableStream,
  )
}
/** Files are always downloads here: nothing pushed to a site may run on DevDrive's own origin. */
const attachment = (name: string, size: number, body: BodyInit) =>
  new Response(body, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(size),
      'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name),
      'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff',
      'cache-control': 'private,no-store',
    },
  })
