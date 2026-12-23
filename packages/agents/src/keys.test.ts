// MCP with an API key: signing in with it, the tools its scopes give, and whose files it reaches.
// Requests go through the real key check and handler, against the in-memory database.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
const blobs = vi.hoisted(() => {
  const key = Symbol.for('devdrive.test.blobs')
  const g = globalThis as { [key]?: Map<string, Buffer> }
  return (g[key] ??= new Map<string, Buffer>())
})
vi.mock('node:fs', async (load) => {
  const real = await load<typeof import('node:fs')>()
  const { Readable } = await import('node:stream')
  const createReadStream = (path: string, o?: { start: number; end: number }) =>
    Readable.from([blobs.get(path)!.subarray(o?.start ?? 0, (o?.end ?? Infinity) + 1)])
  return { ...real, default: { ...real, createReadStream }, createReadStream }
})
import { memory } from '../../database/src/memory'
import { hash } from '../../auth/src/server'
import type { Who } from '../../storage/src/fixture'
import { keyAuth } from './auth'
import { instructions, mcpHandler } from './server'
import { META, put, reset, type Result } from './testing'

beforeEach(() => {
  reset()
  vi.stubEnv('PUBLIC_URL', 'https://drive.test')
  vi.stubEnv('SITES_URL', 'https://sites.test')
})
afterEach(() => vi.unstubAllEnvs())

let made = 0
function key(who: Who, scopes: string[], over: object = {}) {
  const secret = 'ddkey_' + ++made
  memory.tables.apiKey.push({
    id: 'k' + made,
    digest: hash(secret),
    name: 'Nightly agent',
    creator: who,
    instance: false,
    scopes: ['mcp', ...scopes],
    anyone: false,
    users: [],
    expires: null,
    revoked: null,
    ...over,
  })
  return secret
}
async function send(secret: string, method: string, params: object = {}, as?: string, name?: string) {
  const request = new Request('https://drive.test/mcp', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + secret,
      ...(as && { 'X-DevDrive-User': as }),
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': method,
      ...(name && { 'mcp-name': name }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: META } }),
  })
  const authInfo = await keyAuth(request)
  if (authInfo instanceof Response) return authInfo
  return mcpHandler().fetch(request, { authInfo })
}
const tools = async (secret: string) => {
  const { result } = await (await send(secret, 'tools/list')).json()
  return (result.tools as { name: string }[]).map((t) => t.name).sort()
}
async function call(secret: string, tool: string, args: object = {}, as?: string) {
  const res = await send(secret, 'tools/call', { name: tool, arguments: args }, as, tool)
  const body = await res.json()
  return { status: res.status, error: body.error, result: body.result as Result | undefined }
}
const REPO_TOOLS = ['browse_repository', 'diff_repository', 'read_commit', 'repository_history']

describe('the tools a key gets', () => {
  test('follow its scopes', async () => {
    const reader = await tools(key('editor', ['drive.read']))
    expect(reader).toContain('read_file')
    for (const other of ['write_file', 'share_item', 'publish_site', ...REPO_TOOLS])
      expect(reader).not.toContain(other)
    const writer = await tools(key('editor', ['drive.read', 'drive.write']))
    expect(writer).toEqual(expect.arrayContaining(['read_file', 'write_file']))
    expect(writer).not.toContain('share_item')
    expect(await tools(key('editor', ['drive.read', 'drive.share']))).toContain('share_item')
    expect(await tools(key('editor', ['drive.read', 'sites.publish']))).toContain('publish_site')
  })
  test('git.read alone gives the repository tools and nothing about files', async () => {
    expect(await tools(key('editor', ['git.read']))).toEqual(REPO_TOOLS)
  })
  test('one it doesn’t have can’t be called either, and there’s no prompt to sign in for more', async () => {
    const reader = key('editor', ['drive.read'])
    const r = await call(reader, 'write_file', { path: 'a.txt', content: 'x' })
    expect(r.status).not.toBe(403)
    expect(r.error ?? r.result?.isError).toBeTruthy()
    expect(memory.tables.item).toHaveLength(0)
  })
  test('the instructions name its scopes; agents that signed in see none of that', () => {
    const text = instructions(false, { name: 'x', scopes: ['mcp', 'drive.read'] })
    expect(text).toContain('API key with these scopes: mcp, drive.read')
    expect(instructions(false)).not.toContain('API key')
  })
})

describe('whose drive it is', () => {
  test('a personal key reaches its owner’s, and changes are recorded under the key', async () => {
    const mine = key('editor', ['drive.read', 'drive.write'])
    const notes = await put('editor', 'notes.txt', 'hello')
    const read = await call(mine, 'read_file', { item: notes.id })
    expect(JSON.stringify(read.result)).toContain('hello')
    await call(mine, 'create_folder', { path: 'Reports' })
    expect(memory.tables.item.find((x) => x.name === 'Reports')).toMatchObject({ owner: 'editor' })
    expect(memory.tables.change.at(-1)).toMatchObject({ actor: 'editor', via: 'key:k' + made })
    const who = (await call(mine, 'whoami')).result!.structuredContent
    expect(who).toMatchObject({
      user: { handle: 'ed' },
      client: 'Nightly agent',
      scopes: ['mcp', 'drive.read', 'drive.write'],
    })
  })
  test('an instance key reaches only the drive of the person it names', async () => {
    const shared = key('admin', ['drive.read', 'users.impersonate'], { instance: true, anyone: true })
    const notes = await put('editor', 'notes.txt', 'hello')
    const as = async (who: string) => (await call(shared, 'read_file', { item: notes.id }, who)).result
    expect((await as('ed'))!.isError).toBeFalsy()
    expect((await as('vi'))!.isError).toBe(true)
  })
})

describe('refusals', () => {
  const refused = async (secret: string, as?: string) => {
    const res = await send(secret, 'tools/list', {}, as)
    return [res.status, (await res.json()).error?.message, res.headers.get('www-authenticate')]
  }
  test('say what is wrong with the key and never point at the OAuth server', async () => {
    expect(await refused('ddkey_none')).toEqual([
      401,
      'This API key isn’t valid. It may have expired or been revoked.',
      'Bearer error="invalid_token"',
    ])
    expect(await refused(key('editor', [], { scopes: ['drive.read'] }))).toEqual([
      403,
      'This API key doesn’t have the mcp scope',
      null,
    ])
    expect((await refused(key('editor', ['drive.read']), 'vi'))[0]).toBe(403)
  })
})
