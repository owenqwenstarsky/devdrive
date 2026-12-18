// @vitest-environment node
// The sites service against the in-memory database: what viewers get for each address, and the
// headers that sandbox every page.
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../packages/database/src/client', async () =>
  (await import('../../../packages/database/src/memory')).memoryClient(),
)
import { memory } from '../../../packages/database/src/memory'
import { setup } from '../../../packages/storage/src/fixture'
import { SITE_CSP } from '../../../packages/sites/src/headers'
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
