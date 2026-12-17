import { afterEach, expect, test, vi } from 'vitest'
import { request, RequestError } from './client'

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
