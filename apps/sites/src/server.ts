// The sites service: serves each site's live version at /<handle>/<slug> to the tailnet.
//
// It only reads PostgreSQL. Every page goes out with the sandbox headers from packages/sites, and
// anything that isn't a live site (unpublished, in trash, deleted, unknown, or Sites turned off) gets
// the same 404, so viewers can't tell what exists. Request paths are never logged.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { db } from '../../../packages/database/src/client'
import { siteHeaders } from '../../../packages/sites/src/headers'

export type Page = { status: number; headers: Record<string, string>; body: string }

const route = /^\/([a-z][a-z0-9-]{1,38})\/([a-z0-9][a-z0-9-]{0,62})(\/?)$/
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
const page = (status: number, body: string, extra: Record<string, string> = {}): Page => ({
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

/** The live document for a handle and slug, or null when nothing is published there. */
export async function live(handle: string, slug: string) {
  const instance = await db.instance.findFirst()
  if (!instance?.sites) return null
  const owner = await db.user.findUnique({ where: { handle } })
  if (!owner) return null
  const site = await db.site.findUnique({ where: { owner_slug: { owner: owner.id, slug } } })
  if (!site || site.live === null || (await trashed(site.id))) return null
  const version = await db.siteVersion.findUnique({
    where: { site_number: { site: site.id, number: site.live } },
    select: { number: true, html: true },
  })
  return version && { tag: '"' + site.id + '-' + version.number + '"', html: version.html }
}

/** Answers one request. Separate from the HTTP plumbing so it can be tested in memory. */
export async function respond(method: string, url: string, etag?: string): Promise<Page> {
  if (method !== 'GET' && method !== 'HEAD')
    return { ...page(405, ''), headers: siteHeaders({ allow: 'GET, HEAD' }) }
  const path = new URL(url, 'http://sites').pathname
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
  const [, handle, slug, slash] = m
  if (slash) return page(308, '', { location: '/' + handle + '/' + slug })
  try {
    const doc = await live(handle, slug)
    if (!doc) return notFound()
    if (etag && etag.split(',').some((t) => t.trim() === doc.tag))
      return page(304, '', { etag: doc.tag })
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
  const p = await respond(method, req.url || '/', Array.isArray(header) ? header.join(',') : header)
  const body = Buffer.from(p.body)
  res.writeHead(p.status, { ...p.headers, 'content-length': String(body.length) })
  res.end(method === 'HEAD' || p.status === 304 ? undefined : body)
}
