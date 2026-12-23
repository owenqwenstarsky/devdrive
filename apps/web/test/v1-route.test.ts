// @vitest-environment node
// The REST API route (/api/v1/*): routing by method and path, same-origin checks on writes, setup,
// public share links, the cursor shortcut, downloads, resumable uploads, Git and item commands, the
// request size cap and error mapping. Auth, the database, storage and the domain are fakes.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Fault } from '../../../packages/domain/src/policy'

const h = vi.hoisted(() => ({
  user: { id: 'u1' } as { id: string } | Error,
  instances: 0,
  link: null as null | { item: string; version: number },
  file: null as null | { id: string; owner: string; kind: string; mount?: string },
  latest: null as null | { id: number },
  key: null as Error | null,
  readsBody: true,
}))
vi.mock('../../../packages/auth/src/server', async () => {
  const { Fault } = await import('../../../packages/domain/src/policy')
  return {
    actor: vi.fn(async () => {
      if (h.user instanceof Error) throw h.user
      return h.user
    }),
    enroll: vi.fn(async (body: unknown) => ({ enrolled: body })),
    sameOrigin: vi.fn((r: Request) => {
      if (r.headers.get('origin') !== 'https://drive.example') throw new Fault('Invalid origin', 403)
    }),
    hash: (s: string) => 'hash:' + s,
  }
})
vi.mock('../../../packages/auth/src/agents', () => ({
  consentClient: vi.fn(async (clientId: string) => ({ clientId, name: 'Agent' })),
}))
vi.mock('../../../packages/auth/src/keys', () => ({
  bearsKey: (r: Request) => !!r.headers.get('authorization')?.startsWith('Bearer ddkey_'),
}))
// What a key may do is tested in packages/domain.
vi.mock('../../../packages/domain/src/keyAccess', () => ({
  keyCaller: vi.fn(async (_r: Request, t: { body: () => Promise<unknown> }) => {
    if (h.key instanceof Error) throw h.key
    if (h.readsBody) await t.body()
    return { user: { id: 'u2' }, via: 'key:k1' }
  }),
}))
vi.mock('../../../packages/database/src/client', () => ({
  db: {
    instance: { count: async () => h.instances },
    shareLink: { findFirst: vi.fn(async () => h.link) },
    item: { findUnique: vi.fn(async () => h.file) },
    change: { findFirst: vi.fn(async () => h.latest) },
  },
}))
vi.mock('../../../packages/domain/src/items', () => ({
  command: vi.fn(async (_user: unknown, body: unknown) => ({ command: body })),
  list: vi.fn(async (_user: unknown, params: URLSearchParams) => ({
    list: params.toString(),
    size: 5n,
  })),
}))
vi.mock('../../../packages/domain/src/git', () => ({
  gitAction: vi.fn(async (_user: string, body: unknown) => ({ git: body })),
}))
// Downloads and uploads go through the storage dispatcher, which picks My Drive or a mount.
vi.mock('../../../packages/storage/src/backend', () => ({
  begin: vi.fn(async (_user: string, body: unknown) => ({ upload: body })),
  download: vi.fn(async (_user: string, _id: string, r: Request) => new Response('file ' + r.url)),
  transfer: vi.fn(async () => ({ offset: 10 })),
}))
vi.mock('../../../packages/domain/src/mounts', () => ({
  browse: vi.fn(async (_user: unknown, id: string, params: URLSearchParams) => ({
    browse: id,
    query: params.toString(),
  })),
  manage: vi.fn(async (_user: unknown, body: unknown) => ({ manage: body })),
  publicFile: vi.fn(
    async (_file: unknown, link: { version: number }) => new Response('mounted v' + link.version),
  ),
}))
vi.mock('../../../packages/domain/src/sites', () => ({
  siteCommand: vi.fn(async (_user: unknown, body: unknown) => ({ site: body })),
}))
vi.mock('../../../packages/domain/src/siteFiles', async () => {
  const { z } = await import('zod')
  return {
    downloadFiles: vi.fn(async (_user: unknown, id: string) => new Response('files of ' + id)),
    message: z.string().trim().max(20).default(''),
  }
})
vi.mock('../../../packages/domain/src/siteUpload', () => ({
  receive: vi.fn(async (_user: unknown, id: string, r: Request, o: object) => ({
    pushed: id,
    body: await r.text(),
    ...o,
  })),
  uploadSite: vi.fn(async (r: Request) => ({ key: r.headers.get('authorization') })),
}))
vi.mock('../../../packages/storage/src/local', async () => {
  const { Fault } = await import('../../../packages/domain/src/policy')
  return {
    limited: vi.fn(async (r: Request, max: number) => {
      const data = Buffer.from(await r.arrayBuffer())
      if (data.length > max) throw new Fault('Too large', 413, 'too_large')
      return data
    }),
  }
})

const auth = await import('../../../packages/auth/src/server')
const { db } = await import('../../../packages/database/src/client')
const items = await import('../../../packages/domain/src/items')
const git = await import('../../../packages/domain/src/git')
const storage = {
  ...(await import('../../../packages/storage/src/local')),
  ...(await import('../../../packages/storage/src/backend')),
}
const mounts = await import('../../../packages/domain/src/mounts')
const sites = await import('../../../packages/domain/src/sites')
const route = await import('../app/api/v1/[...path]/route')

const ORIGIN = { origin: 'https://drive.example' }
const call = (method: string, path: string, body?: unknown, headers: HeadersInit = ORIGIN) =>
  route.GET(
    new Request('https://drive.example/api/v1/' + path, {
      method,
      headers,
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    }),
  )

beforeEach(() => {
  vi.clearAllMocks()
  h.user = { id: 'u1' }
  h.instances = 0
  h.link = null
  h.file = null
  h.latest = null
  h.key = null
  h.readsBody = true
})

test('one handler serves every method and the route is dynamic Node', () => {
  expect(route.dynamic).toBe('force-dynamic')
  expect(route.runtime).toBe('nodejs')
  expect(route.POST).toBe(route.GET)
  expect(route.PATCH).toBe(route.GET)
  expect(route.DELETE).toBe(route.GET)
})

describe('setup', () => {
  test('reports whether the instance exists, without signing in', async () => {
    let res = await call('GET', 'setup')
    expect(await res.json()).toEqual({ ready: false })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-type')).toBe('application/json')
    h.instances = 1
    res = await call('GET', 'setup')
    expect(await res.json()).toEqual({ ready: true })
    expect(auth.actor).not.toHaveBeenCalled()
  })

  test('enrolls the first administrator from a same-origin post', async () => {
    const res = await call('POST', 'setup', { email: 'a@example.com' })
    expect(await res.json()).toEqual({ enrolled: { email: 'a@example.com' } })
    const cross = await call(
      'POST',
      'setup',
      { email: 'a@example.com' },
      { origin: 'https://evil.example' },
    )
    expect(cross.status).toBe(403)
    expect(auth.enroll).toHaveBeenCalledTimes(1)
  })
})

describe('public links', () => {
  test('a valid link downloads the shared version as the owner', async () => {
    h.link = { item: 'f1', version: 3 }
    h.file = { id: 'f1', owner: 'owner-1', kind: 'file' }
    const res = await call('GET', 'public/secret-token', undefined, { range: 'bytes=0-1' })
    expect(db.shareLink.findFirst).toHaveBeenCalledWith({
      where: { id: 'hash:secret-token', expires: { gt: expect.any(Date) } },
    })
    const [owner, id, req] = vi.mocked(storage.download).mock.calls[0]
    expect([owner, id]).toEqual(['owner-1', 'f1'])
    expect(req.url).toBe('https://drive.example/api/v1/public/secret-token?save&v=3')
    expect(req.headers.get('range')).toBe('bytes=0-1')
    expect(res.status).toBe(200)
    expect(auth.actor).not.toHaveBeenCalled()
  })

  test('expired links and links to anything but a file are unavailable', async () => {
    let res = await call('GET', 'public/old')
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ error: 'Link expired' })
    h.link = { item: 'folder', version: 1 }
    h.file = { id: 'folder', owner: 'o', kind: 'folder' }
    res = await call('GET', 'public/tok')
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ error: 'File unavailable' })
    h.file = null
    expect((await call('GET', 'public/tok')).status).toBe(404)
    expect(storage.download).not.toHaveBeenCalled()
  })
})

describe('mounted folders', () => {
  test('a public link to a mounted file is served by the mount, which re-checks its policy', async () => {
    h.link = { item: 'f1', version: 3 }
    h.file = { id: 'f1', owner: 'owner-1', kind: 'file', mount: 'm1' }
    const res = await call('GET', 'public/secret-token')
    expect(await res.text()).toBe('mounted v3')
    expect(vi.mocked(mounts.publicFile).mock.calls[0].slice(0, 2)).toEqual([h.file, h.link])
    expect(storage.download).not.toHaveBeenCalled()
  })

  test('browse pages a mounted folder and mounts runs management commands', async () => {
    expect(await (await call('GET', 'browse/folder-1?cursor=c')).json()).toEqual({
      browse: 'folder-1',
      query: 'cursor=c',
    })
    expect(vi.mocked(mounts.browse).mock.calls[0][0]).toEqual({ id: 'u1' })
    expect(await (await call('POST', 'mounts', { op: 'list' })).json()).toEqual({
      manage: { op: 'list' },
    })
    expect(mounts.manage).toHaveBeenCalledWith({ id: 'u1' }, { op: 'list' })
  })

  test('a site’s files are pushed with a session from DevDrive’s own pages', async () => {
    const push = (path: string, headers?: HeadersInit) =>
      route.POST(
        new Request('https://drive.example/api/v1/' + path, {
          method: 'POST',
          body: 'archive',
          headers: headers ?? ORIGIN,
        }),
      )
    expect(await (await push('sites/s1?publish=1&message=%20hi%20')).json()).toEqual({
      pushed: 's1',
      body: 'archive',
      publish: true,
      message: 'hi',
    })
    expect(await (await push('sites/s1')).json()).toMatchObject({ publish: false, message: '' })
    expect((await push('sites/s1?message=' + 'x'.repeat(21))).status).toBe(400)
    expect((await push('sites/s1', { origin: 'https://evil.example' })).status).toBe(403)
    h.user = new Fault('Sign in', 401)
    expect((await push('sites/s1')).status).toBe(401)
    // An upload command carries its own key: no session, and no Origin.
    const upload = await push('site-upload', { authorization: 'Bearer k' })
    expect(await upload.json()).toEqual({ key: 'Bearer k' })
    const get = new Request('https://drive.example/api/v1/site-upload')
    expect((await route.GET(get)).status).toBe(401)
  })
  test('downloads of site files are told apart from other downloads', async () => {
    expect(await (await call('GET', 'download/s1?site&v=2')).text()).toBe('files of s1')
    expect(await (await call('GET', 'download/f1?v=2')).text()).toContain('file https')
  })
  test('sites commands need a session and the same origin', async () => {
    expect(await (await call('POST', 'sites', { op: 'list' })).json()).toEqual({
      site: { op: 'list' },
    })
    expect(sites.siteCommand).toHaveBeenCalledWith({ id: 'u1' }, { op: 'list' })
    vi.mocked(sites.siteCommand).mockClear()
    const foreign = await call('POST', 'sites', { op: 'list' }, { origin: 'https://evil.example' })
    expect(foreign.status).toBe(403)
    h.user = new Fault('Sign in', 401)
    expect((await call('POST', 'sites', { op: 'list' })).status).toBe(401)
    expect(sites.siteCommand).not.toHaveBeenCalled()
  })
})

describe('signed-in routes', () => {
  test('everything else needs a signed-in person', async () => {
    h.user = new Fault('Sign in', 401)
    const res = await call('GET', 'items')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Sign in' })
    expect(items.list).not.toHaveBeenCalled()
  })

  test('the change cursor shortcut returns the latest change id', async () => {
    expect(await (await call('GET', 'changes?cursor')).json()).toEqual({ cursor: 0 })
    h.latest = { id: 42 }
    expect(await (await call('GET', 'changes?cursor')).json()).toEqual({ cursor: 42 })
    expect(db.change.findFirst).toHaveBeenCalledWith({ orderBy: { id: 'desc' } })
  })

  test('lists items, search results and changes; bigints become numbers', async () => {
    for (const path of ['items?parent=x', 'search?q=a', 'changes?after=p']) {
      const res = await call('GET', path)
      expect(await res.json()).toEqual({ list: path.split('?')[1], size: 5 })
    }
    expect(vi.mocked(items.list).mock.calls[0][0]).toEqual({ id: 'u1' })
  })

  test('the consent screen reads the requesting app after sign-in', async () => {
    const { consentClient } = await import('../../../packages/auth/src/agents')
    const id = 'https://agent.example/c.json'
    vi.stubEnv('SITES_URL', '')
    const res = await call('GET', 'consent?client_id=' + encodeURIComponent(id))
    // Publish sites is offered only when Sites are set up.
    expect(await res.json()).toEqual({ clientId: id, name: 'Agent', sites: false })
    expect(consentClient).toHaveBeenCalledWith(id)
    vi.stubEnv('SITES_URL', 'https://sites.example.ts.net')
    expect(await (await call('GET', 'consent?client_id=a')).json()).toMatchObject({ sites: true })
    vi.unstubAllEnvs()
    for (const bad of ['consent', 'consent?client_id=', 'consent?client_id=' + 'x'.repeat(2049)])
      expect((await call('GET', bad)).status).toBe(404)
    expect(consentClient).toHaveBeenCalledTimes(2)
    h.user = new Fault('Sign in', 401)
    expect((await call('GET', 'consent?client_id=a')).status).toBe(401)
  })

  test('downloads stream for the signed-in person', async () => {
    const res = await call('GET', 'download/f1?v=2')
    expect(vi.mocked(storage.download).mock.calls[0].slice(0, 2)).toEqual(['u1', 'f1'])
    expect(await res.text()).toBe('file https://drive.example/api/v1/download/f1?v=2')
  })

  test('upload transfers pass method and offset through', async () => {
    const res = await call('PATCH', 'uploads/up1?offset=4096', 'chunk')
    expect(await res.json()).toEqual({ offset: 10 })
    const [user, id, method, offset] = vi.mocked(storage.transfer).mock.calls[0]
    expect([user, id, method, offset]).toEqual(['u1', 'up1', 'PATCH', 4096])
    await call('DELETE', 'uploads/up1')
    expect(vi.mocked(storage.transfer).mock.calls[1].slice(2, 4)).toEqual(['DELETE', 0])
  })

  test('posts start uploads, run Git actions and item or share commands', async () => {
    expect(await (await call('POST', 'uploads', { size: 1 })).json()).toEqual({ upload: { size: 1 } })
    expect(storage.begin).toHaveBeenCalledWith('u1', { size: 1 })
    expect(await (await call('POST', 'git', { op: 'browse' })).json()).toEqual({ git: { op: 'browse' } })
    expect(git.gitAction).toHaveBeenCalledWith('u1', { op: 'browse' })
    for (const path of ['items', 'shares'])
      expect(await (await call('POST', path, { op: 'x' })).json()).toEqual({ command: { op: 'x' } })
  })

  test('writes must come from the app origin or the desktop app', async () => {
    const res = await call('POST', 'items', { op: 'x' }, {})
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: 'Invalid origin' })
    expect(items.command).not.toHaveBeenCalled()
  })

  test('unknown routes and methods are 404', async () => {
    for (const [method, path] of [
      ['GET', 'nothing'],
      ['PATCH', 'items'],
      ['POST', 'nothing'],
      ['DELETE', 'git'],
    ]) {
      const res = await call(method, path, method === 'GET' ? undefined : '{}')
      expect(res.status).toBe(404)
      expect(await res.json()).toMatchObject({ error: 'Unknown route' })
    }
  })

  test('bodies over 5 MB are refused with the limit; invalid JSON is a 400', async () => {
    const big = await call('POST', 'items', 'x'.repeat(5_000_001))
    expect(big.status).toBe(413)
    expect(await big.json()).toEqual({
      error: 'Request too large',
      code: 'too_large',
      details: { limit: 5000000 },
    })
    const bad = await call('POST', 'items', '{not json')
    expect(bad.status).toBe(400)
    expect(items.command).not.toHaveBeenCalled()
  })

  test('other body read failures keep their own error', async () => {
    vi.mocked(storage.limited).mockRejectedValueOnce(new Fault('Upload stalled', 408))
    const res = await call('POST', 'items', '{}')
    expect(res.status).toBe(408)
    expect(await res.json()).toMatchObject({ error: 'Upload stalled' })
  })

  test('unexpected errors do not leak their message', async () => {
    vi.mocked(items.command).mockRejectedValueOnce(Error('connection string postgres://secret'))
    const res = await call('POST', 'items', '{}')
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain('secret')
  })
})

describe('API keys', () => {
  const KEY = { authorization: 'Bearer ddkey_x' }
  test('need no Origin or session, and run as the person the key acts as, recorded under it', async () => {
    const { via } = await import('../../../packages/domain/src/attribution')
    let seen: string | null | undefined
    vi.mocked(items.command).mockImplementationOnce(async (_user, body) => {
      seen = via()
      return { command: body } as never
    })
    // The body is read for the check and again for the operation.
    const res = await call('POST', 'items', { op: 'star', id: 'x' }, KEY)
    expect(await res.json()).toEqual({ command: { op: 'star', id: 'x' } })
    expect(items.command).toHaveBeenCalledWith({ id: 'u2' }, { op: 'star', id: 'x' })
    expect(seen).toBe('key:k1')
    expect(auth.sameOrigin).not.toHaveBeenCalled()
    expect(auth.actor).not.toHaveBeenCalled()
  })
  test('are checked against the route, method and address before anything runs', async () => {
    h.readsBody = false
    const { keyCaller } = await import('../../../packages/domain/src/keyAccess')
    await call('GET', 'download/f1?v=2', undefined, KEY)
    const target = vi.mocked(keyCaller).mock.calls[0][1]
    expect(target).toMatchObject({ route: 'download', id: 'f1', method: 'GET' })
    expect(target.params.get('v')).toBe('2')
    h.key = new Fault('No', 403)
    for (const [method, path] of [
      ['GET', 'items'],
      ['GET', 'consent?client_id=a'],
      ['POST', 'mounts'],
      ['PATCH', 'uploads/u1'],
    ])
      expect((await call(method, path, method === 'GET' ? undefined : {}, KEY)).status).toBe(403)
    expect(items.list).not.toHaveBeenCalled()
    expect(mounts.manage).not.toHaveBeenCalled()
    expect(storage.transfer).not.toHaveBeenCalled()
  })
  test('don’t set up a server, or let other tokens skip the Origin check', async () => {
    expect((await call('POST', 'setup', {}, KEY)).status).toBe(403)
    const other = { authorization: 'Bearer abc' }
    expect((await call('POST', 'items', { op: 'star' }, other)).status).toBe(403)
  })
})
