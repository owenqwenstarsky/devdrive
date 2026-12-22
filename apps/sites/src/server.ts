// The sites service: serves each site's live version at /<handle>/<slug> to the tailnet.
//
// A single-page site is one document at that address. A files site is a folder there, served as static
// hosts do (packages/sites/src/files.ts decides which file answers an address).
//
// It only reads PostgreSQL. Everything goes out with the sandbox headers from packages/sites, and
// anything that isn't a live site (unpublished, in trash, deleted, unknown, or Sites turned off) gets
// the same 404, so viewers can't tell what exists. Request paths are never logged.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { db } from '../../../packages/database/src/client'
import { candidates, contentType, isHtml, resolve } from '../../../packages/sites/src/files'
import { siteHeaders } from '../../../packages/sites/src/headers'
import { SHIM_VERSION, withShim } from '../../../packages/sites/src/shim'

export type Page = { status: number; headers: Record<string, string>; body: string | Uint8Array }

const route = /^\/([a-z][a-z0-9-]{1,38})\/([a-z0-9][a-z0-9-]{0,62})(\/.*)?$/
const shell = (title: string, text: string) =>
  '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<meta name="color-scheme" content="light dark"><title>' +
  title +
  '</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;' +
  'font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;' +
  'color:#59636e;text-align:center}h1{margin:0 0 .25em;font-size:1.25em;color:CanvasText}</style>' +
  '</head><body><main><h1>' +
  title +
  '</h1><p>' +
  text +
  '</p></main></body></html>\n'
const page = (status: number, body: string | Uint8Array, extra: Record<string, string> = {}): Page => ({
  status,
  headers: siteHeaders(extra),
  body,
})
const notFound = () => page(404, shell('Page not found', 'There’s no published site at this address.'))

/** Whether a site's Drive item, or any folder above it, is in trash. Trashed sites aren't served. */
async function trashed(id: string) {
  const seen = new Set<string>()
  let key: string | null = id
  while (key && !seen.has(key)) {
    seen.add(key)
    const x: { trashed: Date | null; parent: string | null } | null = await db.item.findUnique({
      where: { id: key },
      select: { trashed: true, parent: true },
    })
    if (!x || x.trashed) return true
    key = x.parent
  }
  return false
}

/** The live version for a handle and slug, or null when nothing is published there. */
export async function live(handle: string, slug: string) {
  const instance = await db.instance.findFirst()
  if (!instance?.sites) return null
  const owner = await db.user.findUnique({ where: { handle } })
  if (!owner) return null
  const site = await db.site.findUnique({ where: { owner_slug: { owner: owner.id, slug } } })
  if (!site || site.live === null || (await trashed(site.id))) return null
  const version = await db.siteVersion.findUnique({
    where: { site_number: { site: site.id, number: site.live } },
    select: { number: true, format: true, html: true },
  })
  return version && { ...version, site: site.id, tag: '"' + site.id + '-' + version.number + '"' }
}

/** Whether an If-None-Match header names this ETag. */
const matches = (header: string | undefined, tag: string) =>
  !!header && header.split(',').some((t) => t.trim().replace(/^W\//, '') === tag)

/** The part of a file a Range header asks for: null for all of it, 'none' when it can't be met. */
function rangeOf(header: string | undefined, size: number) {
  const m = header && /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!m || (!m[1] && !m[2])) return null
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1
  return start > end ? 'none' : { start, end }
}

/** Request headers that decide how much of a file is sent. */
export type Conditions = { etag?: string; range?: string; ifRange?: string }

/** Answers an address inside a files site. `path` is as requested, `rest` the part after the slug. */
async function file(
  site: string,
  version: number,
  path: string,
  rest: string,
  o: Conditions,
): Promise<Page> {
  let wanted: string
  try {
    wanted = decodeURIComponent(rest).normalize('NFC')
  } catch {
    return notFound()
  }
  const found = new Map(
    (await db.siteFile.findMany({ where: { site, version, path: { in: candidates(wanted) } } })).map(
      (f) => [f.path, f],
    ),
  )
  const answer = resolve(wanted, (p) => found.has(p))
  if (!answer) return notFound()
  if ('redirect' in answer)
    return page(308, '', { location: answer.redirect === 'slash' ? path + '/' : path.slice(0, -1) })
  const f = found.get(answer.path)!
  const html = isHtml(f.path)
  const tag = '"' + f.digest.slice(0, 32) + (html ? '-' + SHIM_VERSION : '') + '"'
  const headers = siteHeaders({
    'content-type': contentType(f.path),
    ...(answer.status === 200 && { etag: tag }),
    // Pages have an opaque origin, so their module scripts, fonts and data requests count as coming
    // from another site and need this. HTML documents don't, and leaving them out keeps other websites
    // a viewer has open from reading the pages themselves.
    ...(!html && { 'access-control-allow-origin': '*', 'accept-ranges': 'bytes' }),
  })
  // Browsers' PDF viewers refuse to run in a sandboxed document.
  if (f.path.toLowerCase().endsWith('.pdf')) delete headers['content-security-policy']
  if (answer.status === 200 && matches(o.etag, tag)) return { status: 304, headers, body: '' }
  // A part is only sent from the content the rest came from; after a new publish it's the whole file.
  const range = html || (o.ifRange && o.ifRange !== tag) ? null : rangeOf(o.range, f.size)
  if (range === 'none')
    return { status: 416, headers: { ...headers, 'content-range': 'bytes */' + f.size }, body: '' }
  const blob = await db.siteBlob.findUnique({
    where: { site_digest: { site, digest: f.digest } },
    select: { data: true },
  })
  if (!blob) return notFound()
  if (html) return { status: answer.status, headers, body: withShim(Buffer.from(blob.data)) }
  if (!range) return { status: 200, headers, body: blob.data }
  return {
    status: 206,
    headers: { ...headers, 'content-range': `bytes ${range.start}-${range.end}/${f.size}` },
    body: blob.data.subarray(range.start, range.end + 1),
  }
}

/** Answers one request. Separate from the HTTP plumbing so it can be tested in memory. */
export async function respond(
  method: string,
  url: string,
  etag?: string,
  part: Omit<Conditions, 'etag'> = {},
): Promise<Page> {
  // Asked before a page's script requests data with headers of its own, as Next.js does. The answer is
  // the same for every address, so it says nothing about what exists.
  if (method === 'OPTIONS')
    return {
      status: 204,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, HEAD',
        'access-control-allow-headers': '*',
        'access-control-max-age': '86400',
      },
      body: '',
    }
  if (method !== 'GET' && method !== 'HEAD')
    return { ...page(405, ''), headers: siteHeaders({ allow: 'GET, HEAD' }) }
  const { pathname: path, search } = new URL(url, 'http://sites')
  if (path === '/_health')
    return {
      status: 200,
      headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' },
      body: 'ok',
    }
  if (path === '/')
    return page(200, shell('DevDrive Sites', 'Open the link someone shared with you to see their site.'))
  const m = route.exec(path)
  if (!m) return notFound()
  const [, handle, slug, rest] = m
  const home = '/' + handle + '/' + slug
  try {
    const doc = await live(handle, slug)
    if (!doc) return notFound()
    if (doc.format === 'files') {
      // With the slash, relative addresses in index.html point into the site.
      if (!rest) return page(308, '', { location: home + '/' + search })
      const p = await file(doc.site, doc.number, path, rest, { etag, ...part })
      if (p.headers.location) p.headers.location += search
      return p
    }
    if (rest === '/') return page(308, '', { location: home })
    if (rest) return notFound()
    if (matches(etag, doc.tag)) return page(304, '', { etag: doc.tag })
    return page(200, doc.html, { etag: doc.tag })
  } catch {
    return page(503, shell('Unavailable', 'Sites can’t be reached right now. Try again shortly.'), {
      'retry-after': '10',
    })
  }
}

export const sitesHandler = () => async (req: IncomingMessage, res: ServerResponse) => {
  const method = req.method || 'GET'
  const header = req.headers['if-none-match']
  const p = await respond(method, req.url || '/', Array.isArray(header) ? header.join(',') : header, {
    range: req.headers.range,
    ifRange: req.headers['if-range'] as string | undefined,
  })
  const body =
    typeof p.body === 'string'
      ? Buffer.from(p.body)
      : Buffer.from(p.body.buffer, p.body.byteOffset, p.body.byteLength)
  res.writeHead(p.status, { ...p.headers, 'content-length': String(body.length) })
  res.end(method === 'HEAD' || p.status === 304 ? undefined : body)
}
