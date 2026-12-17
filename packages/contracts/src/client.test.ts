import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  action,
  api,
  bytes,
  detail,
  failure as message,
  media,
  request,
  RequestError,
  retryable,
  snapshot,
  upload,
  type Item,
} from './client'

const respond = (body: string, status: number, type = 'application/json') =>
  vi.stubGlobal('fetch', async () => new Response(body, { status, headers: { 'content-type': type } }))
const failure = async () => {
  try {
    await request('items', { op: 'save' })
  } catch (e) {
    return e as RequestError
  }
  throw new Error('did not fail')
}
afterEach(() => vi.unstubAllGlobals())

test('typed errors keep code and details', async () => {
  respond(
    JSON.stringify({ error: 'Revision changed', code: 'stale_head', details: { head: 4, base: 3 } }),
    409,
  )
  const e = await failure()
  expect(e).toBeInstanceOf(RequestError)
  expect([e.message, e.status, e.code, e.details]).toEqual([
    'Revision changed',
    409,
    'stale_head',
    { head: 4, base: 3 },
  ])
})

test('a proxy HTML error page becomes a RequestError with the status', async () => {
  respond('<html><body>502 Bad Gateway</body></html>', 502, 'text/html')
  const e = await failure()
  expect(e).toBeInstanceOf(RequestError)
  expect([e.status, e.code, e.message]).toEqual([502, undefined, 'Server unavailable. Try again.'])
})

test('empty error bodies and JSON without a message get a generic message', async () => {
  respond('', 413)
  expect((await failure()).message).toBe('Request too large')
  respond('{"code":"forbidden"}', 403)
  const e = await failure()
  expect([e.message, e.code]).toEqual(['Request failed (403)', 'forbidden'])
})

test('successful JSON is returned; a non-JSON success is an error, not a crash', async () => {
  respond('{"ok":true}', 200)
  expect(await request('items')).toEqual({ ok: true })
  respond('<html></html>', 200, 'text/html')
  expect((await failure()).message).toBe('Unexpected response from server')
})

test('generic validation failures name the first rejected field', async () => {
  respond(
    JSON.stringify({
      error: 'Check the supplied fields',
      code: 'invalid',
      details: { issues: ['retention: Too big: expected number to be <=3650', 'name: Too small'] },
    }),
    400,
  )
  expect((await failure()).message).toBe(
    'Check the supplied fields (retention: Too big: expected number to be <=3650)',
  )
  respond(
    JSON.stringify({ error: 'Invalid document', code: 'invalid', details: { issues: ['x'] } }),
    400,
  )
  expect((await failure()).message).toBe('Invalid document')
})

type Call = { url: string; method: string; body: unknown; headers: unknown; cache: unknown }
/** A scripted server: each handler answers one `METHOD url` key; every call is recorded. */
function serve(routes: Record<string, (call: Call) => [number, unknown]>) {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const call = {
      url,
      method: String(init.method),
      body:
        init.body instanceof Blob ? await init.body.text() : init.body && JSON.parse(String(init.body)),
      headers: init.headers,
      cache: init.cache,
    }
    calls.push(call)
    const handler = routes[call.method + ' ' + url]
    if (!handler) return new Response('{"error":"no route"}', { status: 404 })
    const [status, body] = handler(call)
    return new Response(JSON.stringify(body), { status })
  })
  return calls
}
const item = { id: 'i1', head: 3 } as Item

test('paths, media URLs and size labels', () => {
  expect(api('items')).toBe('/api/v1/items')
  expect(media(item)).toBe('/api/v1/download/i1?v=3')
  expect(media(item, '&inline=1')).toBe('/api/v1/download/i1?v=3&inline=1')
  expect([0, 1, 1023, 1024, 1536, 1048576, 5 * 1024 ** 3, 1024 ** 5].map(bytes)).toEqual([
    '0 B',
    '1 B',
    '1023 B',
    '1 KB',
    '1.5 KB',
    '1 MB',
    '5 GB',
    '1024 TB',
  ])
})

test('failure messages by status', () => {
  expect([401, 413, 429, 507, 500, 503, 404].map(message)).toEqual([
    'Sign in to continue',
    'Request too large',
    'Too many requests. Try again shortly.',
    'Server storage is full',
    'Server unavailable. Try again.',
    'Server unavailable. Try again.',
    'Request failed (404)',
  ])
})

test('only transient failures are retryable', () => {
  expect(retryable(new TypeError('network'))).toBe(true)
  expect(retryable(new RequestError('x', 500))).toBe(true)
  expect(retryable(new RequestError('x', 408))).toBe(true)
  expect(retryable(new RequestError('x', 429))).toBe(true)
  expect(retryable(new RequestError('x', 409))).toBe(false)
  expect(retryable(new RequestError('x', 404))).toBe(false)
})

test('requests mark themselves as DevDrive calls and never use the HTTP cache', async () => {
  const calls = serve({
    'GET /api/v1/items': () => [200, { a: 1 }],
    'POST /api/v1/items': () => [200, {}],
  })
  await request('items')
  await action('rename', { id: 'i1', name: 'n' })
  expect(calls).toEqual([
    {
      url: '/api/v1/items',
      method: 'GET',
      body: undefined,
      headers: { 'x-devdrive': '1' },
      cache: 'no-store',
    },
    {
      url: '/api/v1/items',
      method: 'POST',
      body: { id: 'i1', name: 'n', op: 'rename' },
      headers: { 'x-devdrive': '1' },
      cache: 'no-store',
    },
  ])
})

test('detail asks for an item at an optional base', async () => {
  const calls = serve({ 'POST /api/v1/items': () => [200, { head: 3 }] })
  expect(await detail('i1', 2)).toEqual({ head: 3 })
  expect(calls[0].body).toEqual({ id: 'i1', base: 2, op: 'detail' })
})

test('snapshot follows every page of the inventory', async () => {
  const calls = serve({
    'GET /api/v1/items': () => [200, { items: [{ id: 'a' }], next: 'a', cursor: 9 }],
    'GET /api/v1/items?after=a': () => [200, { items: [{ id: 'b' }], next: 'b' }],
    'GET /api/v1/items?after=b': () => [200, { items: [{ id: 'c' }], next: null }],
  })
  const s = await snapshot()
  expect(s.items.map((x) => x.id)).toEqual(['a', 'b', 'c'])
  expect(s).toMatchObject({ next: null, cursor: 9 })
  expect(calls).toHaveLength(3)
})

test('snapshot stops when the inventory loops instead of paging forever', async () => {
  serve({
    'GET /api/v1/items': () => [200, { items: [], next: 'a' }],
    'GET /api/v1/items?after=a': () => [200, { items: [], next: 'a' }],
  })
  await expect(snapshot()).rejects.toThrow('Inventory changed. Refresh to retry.')
})

describe('upload', () => {
  const MB4 = 4194304
  const file = (size: number) => new File([new Uint8Array(size).fill(7)], 'big.bin', { lastModified: 5 })
  const storage = () => {
    const map = new Map<string, string>()
    const s = {
      getItem: vi.fn((k: string) => map.get(k) ?? null),
      setItem: vi.fn((k: string, v: string) => void map.set(k, v)),
      removeItem: vi.fn((k: string) => void map.delete(k)),
      map,
    }
    vi.stubGlobal('sessionStorage', s)
    return s
  }

  test('creates the upload, sends 4 MiB chunks from the server offset, reports progress and finishes', async () => {
    const s = storage()
    const f = file(MB4 + 10)
    const calls = serve({
      'POST /api/v1/uploads': () => [200, { id: 'u1' }],
      'GET /api/v1/uploads/u1': () => [200, { offset: 0 }],
      'PATCH /api/v1/uploads/u1?offset=0': () => [200, { offset: MB4 }],
      [`PATCH /api/v1/uploads/u1?offset=${MB4}`]: () => [200, { offset: MB4 + 10 }],
      'POST /api/v1/uploads/u1': () => [200, { ok: true }],
    })
    const progress = vi.fn()
    await upload(f, 'folder', progress, item, 'scope')
    expect(calls.map((c) => c.method + ' ' + c.url)).toEqual([
      'POST /api/v1/uploads',
      'GET /api/v1/uploads/u1',
      'PATCH /api/v1/uploads/u1?offset=0',
      `PATCH /api/v1/uploads/u1?offset=${MB4}`,
      'POST /api/v1/uploads/u1',
    ])
    expect(calls[0].body).toEqual({
      parent: 'folder',
      name: 'big.bin',
      size: MB4 + 10,
      id: 'i1',
      base: 3,
    })
    expect((calls[2].body as string).length).toBe(MB4)
    expect((calls[3].body as string).length).toBe(10)
    expect(progress.mock.calls).toEqual([[MB4 / (MB4 + 10)], [1]])
    const key = JSON.stringify(['scope', 'folder', 'i1', 3, 'big.bin', MB4 + 10, 5])
    expect(s.setItem).toHaveBeenCalledWith(key, 'u1')
    expect(s.removeItem).toHaveBeenCalledWith(key)
    expect(s.map.size).toBe(0)
  })

  test('a reload resumes the stored upload from the server offset', async () => {
    const s = storage()
    s.map.set(JSON.stringify(['', null, undefined, undefined, 'big.bin', 20, 5]), 'u9')
    const calls = serve({
      'GET /api/v1/uploads/u9': () => [200, { offset: 15 }],
      'PATCH /api/v1/uploads/u9?offset=15': () => [200, { offset: 20 }],
      'POST /api/v1/uploads/u9': () => [200, {}],
    })
    await upload(file(20), null, () => {})
    expect(calls.map((c) => c.method + ' ' + c.url)).toEqual([
      'GET /api/v1/uploads/u9',
      'PATCH /api/v1/uploads/u9?offset=15',
      'POST /api/v1/uploads/u9',
    ])
    expect((calls[1].body as string).length).toBe(5)
  })

  test('an expired or conflicting upload is forgotten and cancelled so the next try starts over', async () => {
    const s = storage()
    const calls = serve({
      'POST /api/v1/uploads': () => [200, { id: 'u2' }],
      'GET /api/v1/uploads/u2': () => [409, { error: 'Resume from current offset' }],
      'DELETE /api/v1/uploads/u2': () => [500, {}],
    })
    await expect(upload(file(3), null, () => {})).rejects.toMatchObject({ status: 409 })
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/v1/uploads/u2' })
    expect(s.map.size).toBe(0)
  })

  test('transient failures keep the upload for a later resume', async () => {
    const s = storage()
    const calls = serve({
      'POST /api/v1/uploads': () => [200, { id: 'u3' }],
      'GET /api/v1/uploads/u3': () => [503, {}],
    })
    await expect(upload(file(3), null, () => {})).rejects.toMatchObject({ status: 503 })
    expect(calls.map((c) => c.method)).toEqual(['POST', 'GET'])
    expect([...s.map.values()]).toEqual(['u3'])
  })

  test('storage that throws (private mode) only disables resuming', async () => {
    const broken = () => {
      throw new Error('SecurityError')
    }
    vi.stubGlobal('sessionStorage', { getItem: broken, setItem: broken, removeItem: broken })
    serve({
      'POST /api/v1/uploads': () => [200, { id: 'u4' }],
      'GET /api/v1/uploads/u4': () => [200, { offset: 0 }],
      'PATCH /api/v1/uploads/u4?offset=0': () => [200, { offset: 3 }],
      'POST /api/v1/uploads/u4': () => [200, {}],
    })
    await expect(upload(file(3), null, () => {})).resolves.toBeUndefined()
    serve({
      'POST /api/v1/uploads': () => [200, { id: 'u5' }],
      'GET /api/v1/uploads/u5': () => [404, {}],
      'DELETE /api/v1/uploads/u5': () => [200, {}],
    })
    await expect(upload(file(3), null, () => {})).rejects.toMatchObject({ status: 404 })
  })

  test('works without sessionStorage at all', async () => {
    vi.stubGlobal('sessionStorage', undefined)
    const calls = serve({
      'POST /api/v1/uploads': () => [200, { id: 'u6' }],
      'GET /api/v1/uploads/u6': () => [200, { offset: 0 }],
      'POST /api/v1/uploads/u6': () => [200, {}],
    })
    await upload(file(0), null, () => {})
    expect(calls.map((c) => c.method + ' ' + c.url)).toEqual([
      'POST /api/v1/uploads',
      'GET /api/v1/uploads/u6',
      'POST /api/v1/uploads/u6',
    ])
  })
})
