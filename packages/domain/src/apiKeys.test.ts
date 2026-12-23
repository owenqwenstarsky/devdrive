// Making, listing and revoking API keys, and the Git access tokens older desktop apps expect. Runs
// against the in-memory Prisma stand-in.
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
import { memory } from '../../database/src/memory'
import type { ApiKeyList, NewApiKey } from '../../contracts/src/apiKeys'
import { findKey } from '../../auth/src/keys'
import { hash } from '../../auth/src/server'
import { setup, user, type Who } from '../../storage/src/fixture'
import { actingVia } from './attribution'
import { command } from './items'
import { activity } from './activity'

beforeEach(() => void setup())
const run = <T>(who: Who, op: string, b: object = {}) => command(user(who), { op, ...b }) as Promise<T>
const create = (who: Who, b: object = {}) =>
  run<NewApiKey>(who, 'createApiKey', { name: 'Script', scopes: ['drive.read'], ...b })
const list = (who: Who, instance = false) => run<ApiKeyList>(who, 'apiKeys', { instance })
const refused = (p: Promise<unknown>) =>
  p.then(
    () => expect.unreachable(),
    (e) => e.message as string,
  )
const acting = { instance: true, scopes: ['drive.read', 'users.impersonate'] }

describe('personal keys', () => {
  test('are shown once, stored as a digest, and last 90 days unless asked otherwise', async () => {
    const { key, secret } = await create('editor', { name: '  Work laptop ' })
    expect(key).toMatchObject({
      name: 'Work laptop',
      hint: secret.slice(-4),
      instance: false,
      scopes: ['drive.read'],
      creator: 'ed',
      expired: false,
      used: null,
    })
    const days = (new Date(key.expires!).getTime() - Date.now()) / 86400000
    expect(Math.round(days)).toBe(90)
    expect(memory.tables.apiKey[0].digest).toBe(hash(secret))
    expect(JSON.stringify([memory.tables.apiKey, await list('editor')])).not.toContain(secret)
    expect((await findKey(secret)).key.id).toBe(key.id)
    expect((await create('editor', { days: null })).key.expires).toBeNull()
    expect(memory.tables.change.map((c) => [c.action, c.actor])).toEqual([
      ['createApiKey', 'editor'],
      ['createApiKey', 'editor'],
    ])
  })
  test('get the reading their scopes need', async () => {
    const { key } = await create('editor', { scopes: ['mcp', 'drive.write', 'git.write'] })
    expect(key.scopes).toEqual(['mcp', 'drive.read', 'drive.write', 'git.read', 'git.write'])
  })
  test('can’t hold instance scopes, be for nobody, or act as others, whoever asks', async () => {
    for (const scope of [
      'users.impersonate',
      'instance.read',
      'instance.write',
      'users.write',
      'mounts.write',
    ])
      for (const who of ['editor', 'admin'] as const)
        expect(await refused(create(who, { scopes: ['drive.read', scope], anyone: true }))).toBe(
          'Only instance API keys can have that scope',
        )
    await create('admin', { anyone: true, users: ['editor'] })
    expect(memory.tables.apiKey).toMatchObject([{ anyone: false, users: [] }])
  })
  test('need a name, a known scope, a sensible lifetime, and something for MCP to reach', async () => {
    for (const b of [
      { name: '' },
      { scopes: [] },
      { scopes: ['everything'] },
      { days: 0 },
      { days: 1.5 },
    ])
      await expect(create('editor', b)).rejects.toBeTruthy()
    expect(await refused(create('editor', { scopes: ['mcp'] }))).toContain('MCP needs access')
    expect((await create('editor', { scopes: ['mcp', 'git.read'] })).key.scopes).toContain('mcp')
    expect(memory.tables.apiKey).toHaveLength(1)
  })
  test('are listed and revoked only by their owner', async () => {
    const { key, secret } = await create('editor')
    expect((await list('viewer')).keys).toEqual([])
    for (const who of ['viewer', 'admin'] as const)
      await expect(run(who, 'revokeApiKey', { id: key.id })).rejects.toMatchObject({ status: 404 })
    // The operation older apps revoke credentials with doesn't reach other people's either.
    await run('viewer', 'revoke', { id: key.id })
    expect((await list('editor')).keys).toHaveLength(1)
    await run('editor', 'revokeApiKey', { id: key.id })
    expect((await list('editor')).keys).toEqual([])
    await expect(findKey(secret)).rejects.toMatchObject({ status: 401 })
    await expect(run('editor', 'revokeApiKey', { id: key.id })).rejects.toMatchObject({ status: 404 })
  })
})

describe('instance keys', () => {
  test('are for administrators, any of whom can revoke them', async () => {
    const reading = { instance: true, scopes: ['instance.read'] }
    expect(await refused(create('editor', reading))).toBe('Administrators only')
    expect(await refused(list('editor', true))).toBe('Administrators only')
    const { key, secret } = await create('admin', reading)
    expect((await list('admin')).keys).toEqual([])
    expect((await list('admin', true)).keys.map((k) => k.id)).toEqual([key.id])
    await expect(run('editor', 'revokeApiKey', { id: key.id })).rejects.toMatchObject({ status: 404 })
    memory.tables.user.find((u) => u.id === 'stranger')!.admin = true
    await command({ ...(user('stranger') as object), admin: true } as never, {
      op: 'revokeApiKey',
      id: key.id,
    })
    await expect(findKey(secret)).rejects.toMatchObject({ status: 401 })
  })
  test('reach people’s files only by acting as them, and only chosen people unless told anyone', async () => {
    expect(await refused(create('admin', { instance: true, scopes: ['drive.read'] }))).toContain(
      'acting as people',
    )
    expect(await refused(create('admin', { instance: true, scopes: ['users.impersonate'] }))).toContain(
      'as the people it acts as',
    )
    expect(await refused(create('admin', acting))).toBe('Choose who this key can act as')
    expect(await refused(create('admin', { ...acting, users: ['gone'] }))).toContain(
      'no longer has an account',
    )
    const some = await create('admin', { ...acting, users: ['editor', 'editor', 'viewer'] })
    expect(some.key).toMatchObject({ anyone: false, creator: 'admin' })
    expect(some.key.users.map((u) => u.handle)).toEqual(['ed', 'vi'])
    expect((await create('admin', { ...acting, anyone: true, users: ['editor'] })).key).toMatchObject({
      anyone: true,
      users: [],
    })
  })
  test('show the people they acted as, even after they’re revoked', async () => {
    const { key } = await create('admin', { ...acting, name: 'Backup', anyone: true })
    const own = await create('editor')
    memory.tables.apiKeyUse.push(
      { key: key.id, user: 'editor', first: new Date(1000), last: new Date(2000) },
      { key: own.key.id, user: 'editor', first: new Date(3000), last: new Date(4000) },
    )
    await run('admin', 'revokeApiKey', { id: key.id })
    const seen = await list('editor')
    expect(seen.acted).toEqual([
      {
        name: 'Backup',
        creator: 'admin',
        first: new Date(1000).toISOString(),
        last: new Date(2000).toISOString(),
      },
    ])
    expect(seen.keys[0].used).toBe(new Date(4000).toISOString())
    expect((await list('viewer')).acted).toEqual([])
  })
})

test('activity names the key a change was made with', async () => {
  const { key } = await create('editor', { name: 'Nightly' })
  const made = await actingVia('key:' + key.id, () =>
    run<{ id: string }>('editor', 'create', { name: 'Notes', kind: 'folder' }),
  )
  const entries = () => activity(memory.db as never, user('editor'), made.id)
  expect((await entries())[0].via).toBe('Nightly')
  await run('editor', 'revokeApiKey', { id: key.id })
  expect((await entries())[0].via).toBe('Nightly')
})

test('desktop apps from before API keys make, see and revoke Git-only keys', async () => {
  await create('editor')
  const { code } = await run<{ code: string }>('editor', 'token', { name: 'Laptop', edit: true })
  type Listed = { keys: { id: string; kind: string; label: string; write: boolean }[] }
  const { keys } = await run<Listed>('editor', 'security')
  expect(keys).toMatchObject([{ kind: 'token', label: 'Laptop', write: true }])
  expect((await findKey(code)).key).toMatchObject({ scopes: ['git.read', 'git.write'], expires: null })
  await run('editor', 'revoke', { id: keys[0].id })
  await expect(findKey(code)).rejects.toMatchObject({ status: 401 })
})
