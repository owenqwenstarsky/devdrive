// @vitest-environment node
// The sites service against the in-memory database: what viewers get for each address, and the
// headers that sandbox every page.
import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../packages/database/src/client', async () =>
  (await import('../../../packages/database/src/memory')).memoryClient(),
)
import { memory } from '../../../packages/database/src/memory'
import { setup } from '../../../packages/storage/src/fixture'
import { SITE_CSP } from '../../../packages/sites/src/headers'
import { SHIM } from '../../../packages/sites/src/shim'
import { respond, sitesHandler } from './server'

/** A site and its Drive item, in `parent` when given. */
function site(slug: string, live: number | null, parent: string | null = null) {
  const id = 'site-' + slug
  memory.tables.item.push({ id, owner: 'editor', parent, name: slug, kind: 'site', trashed: null })
  memory.tables.site.push({ id, owner: 'editor', slug, format: 'html', live })
  return id
}
function version(siteId: string, number: number, html: string) {
  memory.tables.siteVersion.push({ site: siteId, number, html, source: html, format: 'html' })
}
beforeEach(() => {
  setup()
  const id = site('notes', 2)
  version(id, 1, '<p>one</p>')
  version(id, 2, '<p>two</p>')
  version(site('draft', null), 1, '<p>hidden</p>')
  site('dangling', 7)
})

describe('respond', () => {
  test('serves the live version with sandbox headers and an ETag', async () => {
    const p = await respond('GET', '/ed/notes?x=1')
    expect(p.status).toBe(200)
    expect(p.body).toBe('<p>two</p>')
    expect(p.headers).toMatchObject({
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': SITE_CSP,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-cache',
      etag: '"site-notes-2"',
    })
  })
  test('a rollback serves the older version under a new ETag', async () => {
    memory.tables.site.find((s) => s.slug === 'notes')!.live = 1
    const p = await respond('GET', '/ed/notes')
    expect(p.body).toBe('<p>one</p>')
    expect(p.headers.etag).toBe('"site-notes-1"')
  })
  test('matching ETags get 304 without a body', async () => {
    const p = await respond('GET', '/ed/notes', 'W/"other", "site-notes-2"')
    expect(p).toMatchObject({ status: 304, body: '' })
    expect(p.headers.etag).toBe('"site-notes-2"')
    expect((await respond('GET', '/ed/notes', '"site-notes-1"')).status).toBe(200)
  })
  test('a trailing slash redirects to the address without it', async () => {
    const p = await respond('GET', '/ed/notes/')
    expect(p.status).toBe(308)
    expect(p.headers.location).toBe('/ed/notes')
  })
  test('anything that is not a live site is the same 404', async () => {
    const missing = await respond('GET', '/ed/nothing')
    expect(missing.status).toBe(404)
    expect(missing.headers['content-security-policy']).toBe(SITE_CSP)
    for (const path of ['/ed/draft', '/ed/dangling', '/nobody/notes', '/ed', '/ed/notes/x', '/ED/notes'])
      expect(await respond('GET', path), path).toEqual(missing)
    memory.tables.instance[0].sites = false
    expect(await respond('GET', '/ed/notes')).toEqual(missing)
  })
  test('a site in trash, or in a folder in trash, isn’t served until it’s restored', async () => {
    const missing = await respond('GET', '/ed/nothing')
    const item = memory.tables.item.find((x) => x.id === 'site-notes')!
    item.trashed = new Date()
    expect(await respond('GET', '/ed/notes')).toEqual(missing)
    item.trashed = null
    expect((await respond('GET', '/ed/notes')).status).toBe(200)
    memory.tables.item.push({
      id: 'outer',
      owner: 'editor',
      parent: null,
      name: 'Outer',
      kind: 'folder',
    })
    memory.tables.item.push({
      id: 'inner',
      owner: 'editor',
      parent: 'outer',
      name: 'In',
      kind: 'folder',
    })
    item.parent = 'inner'
    expect((await respond('GET', '/ed/notes')).status).toBe(200)
    memory.tables.item.find((x) => x.id === 'outer')!.trashed = new Date()
    expect(await respond('GET', '/ed/notes')).toEqual(missing)
  })
  test('the root page, health check and other methods', async () => {
    const root = await respond('HEAD', '/')
    expect(root.status).toBe(200)
    expect(root.body).toContain('DevDrive Sites')
    expect(await respond('GET', '/_health')).toEqual({
      status: 200,
      headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' },
      body: 'ok',
    })
    const post = await respond('POST', '/ed/notes')
    expect(post.status).toBe(405)
    expect(post.headers.allow).toBe('GET, HEAD')
  })
  test('database failures answer 503 instead of crashing', async () => {
    const spy = vi.spyOn(memory.db.user, 'findUnique').mockRejectedValueOnce(Error('down'))
    const p = await respond('GET', '/ed/notes')
    expect(p.status).toBe(503)
    expect(p.headers['retry-after']).toBe('10')
    spy.mockRestore()
  })
  test('a missing instance row serves nothing', async () => {
    memory.tables.instance.length = 0
    expect((await respond('GET', '/ed/notes')).status).toBe(404)
  })
})

describe('sitesHandler', () => {
  function call(method: string | undefined, url: string | undefined, headers: object = {}) {
    const res = {
      status: 0,
      headers: {} as Record<string, string>,
      body: undefined as Buffer | undefined,
      writeHead(status: number, h: Record<string, string>) {
        this.status = status
        this.headers = h
        return this
      },
      end(body?: Buffer) {
        this.body = body
      },
    }
    return sitesHandler()({ method, url, headers } as never, res as never).then(() => res)
  }
  test('writes status, headers, length and body', async () => {
    const res = await call('GET', '/ed/notes')
    expect(res.status).toBe(200)
    expect(res.headers['content-length']).toBe('10')
    expect(res.body?.toString()).toBe('<p>two</p>')
  })
  test('binary files go out byte for byte, in the part asked for', async () => {
    const data = new Uint8Array([0, 255, 128, 7])
    const id = site('bin', 1)
    memory.tables.siteVersion.push({ site: id, number: 1, html: '', format: 'files' })
    memory.tables.siteFile.push({ site: id, version: 1, path: 'x.png', digest: 'd', size: 4 })
    memory.tables.siteBlob.push({ site: id, digest: 'd', size: 4n, data })
    expect((await call('GET', '/ed/bin/x.png')).body).toEqual(Buffer.from(data))
    const part = await call('GET', '/ed/bin/x.png', { range: 'bytes=1-2' })
    expect(part.headers['content-length']).toBe('2')
    expect(part.body).toEqual(Buffer.from([255, 128]))
  })
  test('HEAD and 304 responses have no body', async () => {
    const head = await call('HEAD', '/ed/notes')
    expect(head.headers['content-length']).toBe('10')
    expect(head.body).toBeUndefined()
    const cached = await call('GET', '/ed/notes', { 'if-none-match': ['"x"', '"site-notes-2"'] })
    expect(cached.status).toBe(304)
    expect(cached.body).toBeUndefined()
  })
  test('missing method and URL default to GET /', async () => {
    const res = await call(undefined, undefined)
    expect(res.status).toBe(200)
    expect(res.body?.toString()).toContain('DevDrive Sites')
  })
})

describe('files sites', () => {
  /** A published files site at /ed/app holding `files`. */
  function app(files: Record<string, string | Buffer>) {
    const id = site('app', 1)
    memory.tables.siteVersion.push({ site: id, number: 1, html: '', source: '', format: 'files' })
    for (const [path, content] of Object.entries(files)) {
      const data = new Uint8Array(Buffer.from(content as string))
      const digest = createHash('sha256').update(data).digest('hex')
      memory.tables.siteFile.push({ site: id, version: 1, path, digest, size: data.length })
      memory.tables.siteBlob.push({ site: id, digest, size: BigInt(data.length), data })
    }
  }
  const NEXT = {
    'index.html': '<!doctype html><html><head><title>Home</title></head></html>',
    'about.html': '<p>About</p>',
    '404.html': '<p>Lost</p>',
    'docs/index.html': '<p>Docs</p>',
    '_next/static/chunks/main-1.js': 'main()',
    '[id]/é b.txt': 'odd name',
    'clip.mp4': '0123456789',
    'paper.pdf': '%PDF',
  }
  const body = (p: { body: string | Uint8Array }) => Buffer.from(p.body as string).toString()

  test('the home page gets a trailing slash, the sandbox and the compatibility script', async () => {
    app(NEXT)
    expect(await respond('GET', '/ed/app?a=1')).toMatchObject({
      status: 308,
      headers: { location: '/ed/app/?a=1', 'cache-control': 'no-cache' },
    })
    const p = await respond('GET', '/ed/app/')
    expect(p.status).toBe(200)
    expect(body(p)).toBe('<!doctype html><html><head>' + SHIM + '<title>Home</title></head></html>')
    expect(p.headers).toMatchObject({
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': SITE_CSP,
    })
    // Pages can't be read by other websites; only what they load can.
    expect(p.headers).not.toHaveProperty('access-control-allow-origin')
  })
  test('assets are served as they are, readable from the page’s opaque origin', async () => {
    app(NEXT)
    const p = await respond('GET', '/ed/app/_next/static/chunks/main-1.js?v=2')
    expect(body(p)).toBe('main()')
    expect(p.headers).toMatchObject({
      'content-type': 'text/javascript; charset=utf-8',
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff',
      'content-security-policy': SITE_CSP,
    })
    expect(body(await respond('GET', '/ed/app/%5Bid%5D/e%CC%81%20b.txt'))).toBe('odd name')
    expect((await respond('GET', '/ed/app/paper.pdf')).headers).not.toHaveProperty(
      'content-security-policy',
    )
  })
  test('clean addresses, folders and the site’s own 404 page', async () => {
    app(NEXT)
    expect(body(await respond('GET', '/ed/app/about'))).toContain('About')
    expect((await respond('GET', '/ed/app/about/?q')).headers.location).toBe('/ed/app/about?q')
    expect((await respond('GET', '/ed/app/docs')).headers.location).toBe('/ed/app/docs/')
    const lost = await respond('GET', '/ed/app/nowhere')
    expect(lost.status).toBe(404)
    expect(body(lost)).toContain('Lost')
    expect(lost.headers).not.toHaveProperty('etag')
  })
  test('a single-page app’s index answers its own routes', async () => {
    app({ 'index.html': '<p>SPA</p>' })
    expect(body(await respond('GET', '/ed/app/users/7'))).toContain('SPA')
    expect((await respond('GET', '/ed/app/gone.js')).status).toBe(404)
  })
  test('ETags follow the content', async () => {
    app(NEXT)
    for (const path of ['/ed/app/', '/ed/app/clip.mp4']) {
      const { etag } = (await respond('GET', path)).headers
      expect(await respond('GET', path, 'W/' + etag)).toMatchObject({ status: 304, body: '' })
      expect((await respond('GET', path, '"other"')).status).toBe(200)
    }
  })
  test('parts of files, for video', async () => {
    app(NEXT)
    const at = (range: string, ifRange?: string) =>
      respond('GET', '/ed/app/clip.mp4', undefined, { range, ifRange })
    const part = await at('bytes=2-4')
    expect(part.status).toBe(206)
    expect(body(part)).toBe('234')
    expect(part.headers['content-range']).toBe('bytes 2-4/10')
    expect(body(await at('bytes=7-'))).toBe('789')
    expect(body(await at('bytes=-2'))).toBe('89')
    expect(await at('bytes=20-')).toMatchObject({
      status: 416,
      headers: { 'content-range': 'bytes */10' },
    })
    for (const whole of [await at('bytes=0-1,3-4'), await at('bytes=2-4', '"older"')])
      expect(body(whole)).toBe('0123456789')
    expect(body(await at('bytes=2-4', part.headers.etag))).toBe('234')
  })
  test('nothing outside the live version is reachable', async () => {
    app(NEXT)
    const missing = await respond('GET', '/ed/nothing')
    memory.tables.siteFile.push({
      site: 'site-app',
      version: 2,
      path: 'draft.txt',
      digest: 'd',
      size: 1,
    })
    memory.tables.siteFile = memory.tables.siteFile.filter((f) => f.path !== '404.html')
    for (const path of ['draft.txt', '..%2f..%2fnotes.x', '%', '%00.x', 'x%2F..%2Findex.html'])
      expect(await respond('GET', '/ed/app/' + path), path).toEqual(missing)
    // A row whose content is missing.
    memory.tables.siteBlob = []
    expect(await respond('GET', '/ed/app/clip.mp4')).toEqual(missing)
    memory.tables.site.find((s) => s.slug === 'app')!.live = null
    expect(await respond('GET', '/ed/app/')).toEqual(missing)
    expect(await respond('GET', '/ed/app')).toEqual(missing)
  })
  test('preflights get the same answer everywhere', async () => {
    app(NEXT)
    const p = await respond('OPTIONS', '/ed/app/about.txt')
    expect(p).toMatchObject({ status: 204, headers: { 'access-control-allow-headers': '*' } })
    expect(await respond('OPTIONS', '/nobody/none')).toEqual(p)
  })
})
