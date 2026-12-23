// What API keys may do on the REST API: every operation has a decision, the scopes are enforced, and
// requests run as the right person. Runs against the in-memory Prisma stand-in.
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
import { memory } from '../../database/src/memory'
import { hash } from '../../auth/src/server'
import { oauthAppOps } from '../../auth/src/apps'
import { isApiScope } from '../../contracts/src/apiKeys'
import { setup, type Who } from '../../storage/src/fixture'
import { apiKeyOps } from './apiKeys'
import { transferOps } from './crossing'
import { READS, SETTINGS, WRITES } from './git'
import { GIT_OPS, ITEM_OPS, KEY_RATE, keyCaller, MOUNT_OPS, SITE_OPS } from './keyAccess'
import { liveOps } from './live'
import { editingOps } from './mountedEditing'
import { reviewOps } from './review'
import { adminOps, ownerOps } from './sites'

beforeEach(() => {
  setup()
  ;(globalThis as { [k: symbol]: Map<string, number[]> | undefined })[
    Symbol.for('devdrive.auth.attempts')
  ]?.clear()
})

let made = 0
function key(who: Who, scopes: string[], over: object = {}) {
  const secret = 'ddkey_' + ++made
  memory.tables.apiKey.push({
    id: 'k' + made,
    digest: hash(secret),
    name: 'Script',
    creator: who,
    instance: false,
    scopes,
    anyone: false,
    users: [],
    expires: null,
    revoked: null,
    ...over,
  })
  return secret
}
const instanceKey = (scopes: string[], over: object = {}) =>
  key('admin', [...scopes, 'users.impersonate'], { instance: true, anyone: true, ...over })
type Ask = { route?: string; id?: string; method?: string; as?: string; params?: string }
const ask = (secret: string, body?: unknown, o: Ask = {}) =>
  keyCaller(
    new Request('https://drive.test/api/v1/x', {
      headers: { authorization: 'Bearer ' + secret, ...(o.as && { 'X-DevDrive-User': o.as }) },
    }),
    {
      route: o.route ?? 'items',
      id: o.id,
      method: o.method ?? 'POST',
      params: new URLSearchParams(o.params),
      body: async () => body,
    },
  )
const status = (p: Promise<unknown>) =>
  p.then(
    () => 200,
    (e: { status?: number }) => e.status,
  )

describe('every operation has a decision', () => {
  /** The operations a module's code names: `op === 'x'`, `case 'x':` and `['x', 'y'].includes(op)`. */
  const handled = (file: string) => {
    const code = readFileSync(new URL(file, import.meta.url), 'utf8')
    const lists = [...code.matchAll(/\[([^\][]*)\]\.includes\(op\)/g)].flatMap((m) =>
      [...m[1].matchAll(/'([\w-]+)'/g)].map((x) => x[1]),
    )
    const cases = [...code.matchAll(/\bcase '([\w-]+)':/g)].map((m) => m[1])
    return new Set([
      ...cases,
      ...[...code.matchAll(/(?<!typeof [\w.]*)\bop === '([\w-]+)'/g)].map((m) => m[1]),
      ...lists,
    ])
  }
  const undecided = (ops: Iterable<string>, needs: object) =>
    [...ops].filter((op) => !Object.hasOwn(needs, op))
  test('for items and shares', () => {
    for (const ops of [
      reviewOps,
      liveOps,
      transferOps,
      editingOps,
      apiKeyOps,
      oauthAppOps,
      ['activity'],
    ])
      expect(undecided(ops, ITEM_OPS)).toEqual([])
    const own = handled('./items.ts')
    expect([...own]).toEqual(expect.arrayContaining(['create', 'security', 'share', 'trash']))
    expect(undecided(own, ITEM_OPS)).toEqual([])
  })
  test('for sites, repositories and mounted folders', () => {
    expect(undecided([...Object.keys(ownerOps), ...Object.keys(adminOps)], SITE_OPS)).toEqual([])
    expect(undecided(['review', ...READS, ...WRITES, ...SETTINGS], GIT_OPS)).toEqual([])
    const own = handled('./mounts.ts')
    expect([...own]).toEqual(expect.arrayContaining(['register', 'grant', 'rename']))
    expect(undecided(own, { ...MOUNT_OPS, ...ITEM_OPS })).toEqual([])
  })
  test('and every scope named is a real one', () => {
    for (const needs of [ITEM_OPS, SITE_OPS, GIT_OPS, MOUNT_OPS])
      for (const [op, scope] of Object.entries(needs))
        expect(scope === null || isApiScope(scope), op).toBe(true)
  })
  test('administration of sites is only for instance scopes', () => {
    for (const op of Object.keys(adminOps)) expect(SITE_OPS[op]).toMatch(/^instance\./)
    for (const scope of Object.values(MOUNT_OPS)) expect(scope).toMatch(/^(instance|mounts)\./)
  })
})

describe('scopes', () => {
  test('each operation needs its own, and the refusal names it', async () => {
    const reader = key('editor', ['drive.read'])
    expect(await status(ask(reader, { op: 'detail', id: 'x' }))).toBe(200)
    await expect(ask(reader, { op: 'rename', id: 'x' })).rejects.toMatchObject({
      status: 403,
      message: 'This API key doesn’t have the drive.write scope',
    })
    expect(await status(ask(reader, { op: 'share', id: 'x' }))).toBe(403)
    expect(await status(ask(reader, { op: 'browse', id: 'x' }, { route: 'git' }))).toBe(403)
    const git = key('editor', ['git.read'])
    expect(await status(ask(git, { op: 'browse', id: 'x' }, { route: 'git' }))).toBe(200)
    expect(await status(ask(git, { op: 'merge', id: 'x' }, { route: 'git' }))).toBe(403)
    expect(await status(ask(git, undefined, { method: 'GET' }))).toBe(403)
  })
  test('GET routes and uploads', async () => {
    const reader = key('editor', ['drive.read'])
    const writer = key('editor', ['drive.read', 'drive.write'])
    for (const route of ['items', 'search', 'changes', 'browse', 'download'])
      expect(await status(ask(reader, undefined, { route, method: 'GET' })), route).toBe(200)
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      expect(await status(ask(reader, {}, { route: 'uploads', id: 'u', method }))).toBe(403)
      expect(await status(ask(writer, {}, { route: 'uploads', id: 'u', method }))).toBe(200)
    }
  })
  test('what isn’t listed is refused to every key', async () => {
    const all = key('admin', ['drive.read', 'drive.write', 'drive.share', 'git.write', 'instance.write'])
    for (const op of ['nope', 'constructor', '__proto__', 'toString', undefined, 7, ['detail'], null])
      expect(await status(ask(all, { op })), String(op)).toBe(403)
    for (const body of [undefined, null, [], 'detail']) expect(await status(ask(all, body))).toBe(403)
    for (const route of ['consent', 'setup', 'session', 'constructor', ''])
      for (const method of ['GET', 'POST'])
        expect(await status(ask(all, { op: 'detail' }, { route, method })), route).toBe(403)
    expect(await status(ask(all, { op: 'detail' }, { method: 'DELETE' }))).toBe(403)
  })
  test('keys never manage credentials, other keys or agents, or delete for good', async () => {
    const all = instanceKey([
      'drive.write',
      'drive.share',
      'instance.read',
      'instance.write',
      'users.write',
    ])
    const never = Object.keys(ITEM_OPS).filter((op) => ITEM_OPS[op] === null)
    expect(never).toEqual(expect.arrayContaining(['security', 'token', 'ssh', 'revoke', 'purge']))
    expect(never).toEqual(expect.arrayContaining([...apiKeyOps, ...oauthAppOps, 'deleteVersion']))
    for (const op of never) expect(await status(ask(all, { op }, { as: 'ed' })), op).toBe(403)
  })
})

describe('who it runs as', () => {
  test('a personal key runs as its owner and is recorded', async () => {
    const found = await ask(key('editor', ['drive.read']), undefined, { method: 'GET' })
    expect(found).toMatchObject({ user: { id: 'editor' }, via: 'key:k' + made })
    expect(memory.tables.apiKeyUse).toMatchObject([{ key: 'k' + made, user: 'editor' }])
  })
  test('only instance keys act as someone else', async () => {
    const get = { method: 'GET', as: 'vi' }
    for (const who of ['editor', 'admin'] as const)
      expect(await status(ask(key(who, ['drive.read']), undefined, get))).toBe(403)
    const shared = instanceKey(['drive.read'])
    expect((await ask(shared, undefined, get)).user.id).toBe('viewer')
    expect(await status(ask(shared, undefined, { method: 'GET' }))).toBe(400)
    const limited = instanceKey(['drive.read'], { anyone: false, users: ['editor'] })
    expect(await status(ask(limited, undefined, get))).toBe(403)
  })
  test('administration runs as the administrator, never as someone named', async () => {
    const k = instanceKey(['drive.read', 'instance.read', 'users.write', 'mounts.write'])
    expect((await ask(k, { op: 'admin' })).user.id).toBe('admin')
    expect((await ask(k, { op: 'invite' })).user.id).toBe('admin')
    expect((await ask(k, { op: 'list' }, { route: 'mounts' })).user.id).toBe('admin')
    expect(await status(ask(k, { op: 'admin' }, { as: 'ed' }))).toBe(400)
    expect(await status(ask(k, { op: 'config' }))).toBe(403)
    expect(memory.tables.apiKeyUse.map((u) => u.user)).toEqual([''])
  })
  test('a key is limited per person it acts as', async () => {
    const shared = instanceKey(['drive.read'])
    const get = (as: string) => status(ask(shared, undefined, { method: 'GET', as }))
    for (let i = 0; i < KEY_RATE; i++) await get('ed')
    expect(await get('ed')).toBe(429)
    expect(await get('vi')).toBe(200)
  })
})

describe('changing what a published site shows needs sites.publish', () => {
  const item = (id: string, over: object = {}) =>
    memory.tables.item.push({
      id,
      name: id,
      owner: 'editor',
      kind: 'folder',
      parent: null,
      trashed: null,
      mount: null,
      ...over,
    })
  beforeEach(() => {
    item('folder')
    item('live', { kind: 'site', parent: 'folder' })
    item('draft', { kind: 'site' })
    memory.tables.site.push(
      { id: 'live', owner: 'editor', slug: 'live', live: 1 },
      { id: 'draft', owner: 'editor', slug: 'draft', live: null },
    )
  })
  const both = async (body: object, o: Ask = {}) => {
    const write = ['drive.read', 'drive.write']
    return [
      await status(ask(key('editor', write), body, o)),
      await status(ask(key('editor', [...write, 'sites.publish']), body, o)),
    ]
  }
  const site = { route: 'sites' }
  test('trashing and restoring one, or a folder with one', async () => {
    for (const op of ['trash', 'restore']) {
      for (const id of ['live', 'folder']) expect(await both({ op, id })).toEqual([403, 200])
      expect(await both({ op, id: 'draft' })).toEqual([200, 200])
    }
    expect(await both({ op: 'rename', id: 'live' })).toEqual([200, 200])
  })
  test('moving its address, or publishing with a push', async () => {
    const settings = (id: string, slug?: string) => ({ op: 'settings', id, slug })
    expect(await both(settings('live', 'other'), site)).toEqual([403, 200])
    expect(await both(settings('live', 'live'), site)).toEqual([200, 200])
    expect(await both(settings('live'), site)).toEqual([200, 200])
    expect(await both(settings('draft', 'other'), site)).toEqual([200, 200])
    for (const op of ['push', 'upload']) {
      expect(await both({ op, id: 'live', publish: true }, site)).toEqual([403, 200])
      expect(await both({ op, id: 'live' }, site)).toEqual([200, 200])
    }
    expect(await both({}, { ...site, id: 'live', params: 'publish=1' })).toEqual([403, 200])
    expect(await both({}, { ...site, id: 'live' })).toEqual([200, 200])
    expect(await both({ op: 'publish', id: 'live' }, site)).toEqual([403, 200])
  })
  test('replacing what is in a folder with one, or in My Drive', async () => {
    for (const op of ['copyTo', 'moveTo']) {
      const into = (parent: string | null, value: string) => ({ op, ids: ['x'], parent, value })
      expect(await both(into('folder', 'replace'))).toEqual([403, 200])
      expect(await both(into(null, 'replace'))).toEqual([403, 200])
      expect(await both(into('folder', 'keep'))).toEqual([200, 200])
    }
  })
  test('without revealing other people’s sites', async () => {
    const stranger = key('stranger', ['drive.read', 'drive.write'])
    // The check passes and the operation itself answers, as it would for an item that doesn't exist.
    expect(await status(ask(stranger, { op: 'trash', id: 'live' }))).toBe(200)
    expect(await status(ask(stranger, { op: 'trash', id: 'missing' }))).toBe(200)
  })
})
