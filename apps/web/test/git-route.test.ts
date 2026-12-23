// @vitest-environment node
// Smart-HTTP Git route (/git/<owner>/<repo>.git/...): path and service validation, Basic token auth
// checked by transport(), content encodings, and proxying to the internal Git service with the shared
// secret. The Git service is a fetch stub.
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Fault } from '../../../packages/domain/src/policy'

vi.mock('../../../packages/domain/src/git', () => ({
  gitSecret: () => 's'.repeat(24),
  gitUrl: () => 'http://git:4100',
  transport: vi.fn(async (_remote: string, token: string) => {
    if (token === 'bad') throw new Fault('Invalid Git credential', 401)
    if (token === 'boom') throw Error('database down')
    if (_remote.startsWith('_mount/'))
      return {
        id: 'm1',
        mount: { root: 'media', path: 'code/app', bare: false, device: '1', inode: '2' },
      }
    return { id: 'item-1' }
  }),
}))
const { transport } = await import('../../../packages/domain/src/git')
const route = await import('../app/git/[...path]/route')

const basic = (user: string, token: string) =>
  'Basic ' + Buffer.from(user + ':' + token).toString('base64')
const AUTH = { authorization: basic('git', 'tok') }
const call = (method: string, path: string, init: { headers?: HeadersInit; body?: BodyInit } = {}) =>
  route.POST(
    new Request('https://drive.example/git/' + path, {
      method,
      headers: init.headers ?? AUTH,
      body: init.body,
      ...(init.body ? { duplex: 'half' } : {}),
    } as RequestInit),
  )
let fetch: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.clearAllMocks()
  fetch = vi.fn(
    async () =>
      new Response('upstream', {
        status: 200,
        headers: { 'content-type': 'application/x-git-upload-pack-advertisement' },
      }),
  )
  vi.stubGlobal('fetch', fetch)
})
afterEach(() => vi.unstubAllGlobals())

const refused = async (res: Response, status: number) => {
  expect(res.status).toBe(status)
  expect(await res.text()).toBe('Git unavailable')
  expect(res.headers.get('www-authenticate')).toBe('Basic realm="DevDrive"')
}

test('GET and POST share the handler', () => expect(route.GET).toBe(route.POST))

describe('validation', () => {
  test('only repository paths with a Git service are routed', async () => {
    for (const path of [
      'team/app/info/refs?service=git-upload-pack',
      'team/../app.git/info/refs?service=git-upload-pack',
      'Team/App.git/info/refs?service=git-upload-pack',
      'team/app.git/objects/info/packs',
      'team/app.git/git-upload-archive',
    ])
      await refused(await call('GET', path), 403)
    expect(transport).not.toHaveBeenCalled()
  })

  test('the service and method must match the endpoint', async () => {
    await refused(await call('GET', 'team/app.git/info/refs?service=git-upload-archive'), 403)
    await refused(await call('GET', 'team/app.git/info/refs'), 403)
    await refused(await call('POST', 'team/app.git/info/refs?service=git-upload-pack'), 403)
    await refused(await call('GET', 'team/app.git/git-upload-pack'), 403)
    expect(transport).not.toHaveBeenCalled()
  })

  test('a Basic token is required and checked for the repository and direction', async () => {
    const path = 'team/app.git/info/refs?service=git-receive-pack'
    await refused(await call('GET', path, { headers: {} }), 401)
    await refused(await call('GET', path, { headers: { authorization: 'Bearer tok' } }), 401)
    await refused(await call('GET', path, { headers: { authorization: basic('git', '') } }), 401)
    await refused(await call('GET', path, { headers: { authorization: basic('git', 'bad') } }), 401)
    expect(transport).toHaveBeenCalledWith('team/app.git', 'bad', 'key', true, 'git')
    expect(fetch).not.toHaveBeenCalled()
  })

  test('unexpected failures report the service as unavailable', async () => {
    const path = 'team/app.git/info/refs?service=git-upload-pack'
    await refused(await call('GET', path, { headers: { authorization: basic('git', 'boom') } }), 503)
    fetch.mockRejectedValueOnce(new TypeError('fetch failed'))
    await refused(await call('GET', path), 503)
  })
})

describe('proxying', () => {
  test('ref advertisement goes to the Git service with the shared secret', async () => {
    const res = await call('GET', 'team/app.git/info/refs?service=git-upload-pack')
    expect(transport).toHaveBeenCalledWith('team/app.git', 'tok', 'key', false, 'git')
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('http://git:4100/item-1/git-upload-pack/info')
    expect(init).toMatchObject({
      method: 'GET',
      cache: 'no-store',
      duplex: 'half',
      headers: { authorization: 's'.repeat(24) },
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/x-git-upload-pack-advertisement')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.text()).toBe('upstream')
  })

  test('pack requests stream the body; gzip bodies are decompressed', async () => {
    fetch.mockImplementation(async (_url: string, init: RequestInit) => {
      const body = await new Response(init.body).text()
      // Bytes, so the upstream response has no content type of its own.
      return new Response(new TextEncoder().encode('got ' + body), { status: 200 })
    })
    let res = await call('POST', 'team/app.git/git-receive-pack', { body: 'PACK' })
    expect(fetch.mock.calls[0][0]).toBe('http://git:4100/item-1/git-receive-pack/rpc')
    expect(await res.text()).toBe('got PACK')
    expect(res.headers.get('content-type')).toBe('text/plain')
    res = await call('POST', 'team/app.git/git-upload-pack', {
      headers: { ...AUTH, 'content-encoding': 'gzip' },
      body: gzipSync('want abc'),
    })
    expect(await res.text()).toBe('got want abc')
    res = await call('POST', 'team/app.git/git-upload-pack', {
      headers: { ...AUTH, 'content-encoding': 'identity' },
      body: 'plain',
    })
    expect(await res.text()).toBe('got plain')
  })

  test('repositories in mounted folders travel as their location in a header', async () => {
    const id = '0b6f4c3e-9a51-4c5e-9d0e-3f1a2b3c4d5e'
    const res = await call('GET', '_mount/' + id + '.git/info/refs?service=git-upload-pack')
    expect(transport).toHaveBeenCalledWith('_mount/' + id + '.git', 'tok', 'key', false, 'git')
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('http://git:4100/_mount/git-upload-pack/info')
    const header = (init.headers as Record<string, string>)['x-devdrive-repo']
    expect(JSON.parse(Buffer.from(header, 'base64').toString())).toEqual({
      root: 'media',
      path: 'code/app',
      bare: false,
      device: '1',
      inode: '2',
    })
    expect(init.headers).toMatchObject({ authorization: 's'.repeat(24) })
    expect(res.status).toBe(200)
  })

  test('ordinary repositories send no location header', async () => {
    await call('GET', 'team/app.git/info/refs?service=git-upload-pack')
    expect(fetch.mock.calls[0][1].headers).not.toHaveProperty('x-devdrive-repo')
  })

  test('other content encodings are refused', async () => {
    const res = await call('POST', 'team/app.git/git-upload-pack', {
      headers: { ...AUTH, 'content-encoding': 'br' },
      body: 'x',
    })
    await refused(res, 415)
    expect(fetch).not.toHaveBeenCalled()
  })

  test('Git service errors pass through with their status', async () => {
    fetch.mockResolvedValueOnce(new Response('denied', { status: 403 }))
    const res = await call('GET', 'team/app.git/info/refs?service=git-upload-pack')
    expect(res.status).toBe(403)
    expect(await res.text()).toBe('denied')
  })
})
