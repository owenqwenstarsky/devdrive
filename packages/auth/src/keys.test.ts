// API keys: which ones work, who a request acts as, and recording their use. Runs against the
// in-memory Prisma stand-in.
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
import { memory } from '../../database/src/memory'
import { setup, type Who } from '../../storage/src/fixture'
import {
  bearsKey,
  findKey,
  keyActsAs,
  keyAgent,
  keyOfVia,
  keyVia,
  newSecret,
  recordUse,
  subject,
} from './keys'
import { hash } from './server'

beforeEach(() => void setup())

let made = 0
type Row = Record<string, unknown>
/** A key's row, and its secret. Instance keys act as anyone unless told otherwise. */
function key(who: Who, over: Row = {}) {
  const secret = newSecret()
  const row = {
    id: 'k' + ++made,
    digest: hash(secret),
    hint: secret.slice(-4),
    name: 'Script',
    creator: who,
    instance: false,
    scopes: ['mcp', 'drive.read'],
    anyone: false,
    users: [],
    created: new Date(),
    expires: null,
    revoked: null,
    ...over,
  }
  memory.tables.apiKey.push(row)
  return { secret, id: row.id, row: row as Row }
}
const instanceKey = (over: Row = {}) =>
  key('admin', {
    instance: true,
    scopes: ['mcp', 'drive.read', 'users.impersonate'],
    anyone: true,
    ...over,
  })
const request = (secret: string, as?: string) =>
  new Request('https://drive.test/mcp', {
    headers: { authorization: 'Bearer ' + secret, ...(as && { 'X-DevDrive-User': as }) },
  })
const actsAs = async (secret: string, named: string | null) =>
  (await subject(await findKey(secret), named)).id

describe('finding a key', () => {
  test('secrets are long, prefixed and stored only as a digest', () => {
    const { secret, row } = key('editor')
    expect(secret).toMatch(/^ddkey_[\w-]{40,}$/)
    expect(JSON.stringify(row)).not.toContain(secret)
  })
  test('works until it expires or is revoked', async () => {
    expect((await findKey(key('editor').secret)).creator.id).toBe('editor')
    expect(await findKey(key('editor', { expires: new Date(Date.now() + 60000) }).secret)).toBeTruthy()
    for (const { secret } of [
      { secret: '' },
      { secret: 'ddkey_unknown' },
      key('editor', { expires: new Date(Date.now() - 1) }),
      key('editor', { revoked: new Date() }),
      key('editor', { creator: 'deleted' }),
    ])
      await expect(findKey(secret)).rejects.toMatchObject({ status: 401 })
  })
  test('an instance key stops when its maker is no longer an administrator', async () => {
    const { secret } = instanceKey()
    expect((await findKey(secret)).creator.id).toBe('admin')
    memory.tables.user.find((u) => u.id === 'admin')!.admin = false
    await expect(findKey(secret)).rejects.toMatchObject({ status: 401 })
  })
  test('only a Bearer token with the key prefix counts as one', () => {
    const bears = (authorization?: string) =>
      bearsKey(new Request('https://drive.test/', { headers: authorization ? { authorization } : {} }))
    expect(bears('Bearer ' + newSecret())).toBe(true)
    for (const other of [undefined, 'Bearer abc', 'Bearer ddsite_x', 'Basic ddkey_x'])
      expect(bears(other)).toBe(false)
  })
})

describe('who a request acts as', () => {
  test('a personal key is always its owner, and refuses to name anyone, even an administrator’s', async () => {
    expect(await actsAs(key('editor').secret, null)).toBe('editor')
    await expect(actsAs(key('editor').secret, 'ed')).rejects.toMatchObject({ status: 403 })
    // Fields only instance keys use give a personal key nothing.
    const odd = key('admin', { scopes: ['drive.read', 'users.impersonate'], anyone: true })
    await expect(actsAs(odd.secret, 'ed')).rejects.toMatchObject({ status: 403 })
    expect(await keyActsAs(odd.id, 'editor')).toBe(false)
  })
  test('an instance key acts as the person named by handle or email', async () => {
    const { secret } = instanceKey()
    expect(await actsAs(secret, 'ed')).toBe('editor')
    expect(await actsAs(secret, ' ED@Example.com ')).toBe('editor')
  })
  test('it must name someone, and never falls back to the administrator who made it', async () => {
    const { secret } = instanceKey()
    for (const none of [null, ''])
      await expect(actsAs(secret, none)).rejects.toMatchObject({ status: 400 })
  })
  test('a limited key acts only as its people, and doesn’t say who else exists', async () => {
    const { secret } = instanceKey({ anyone: false, users: ['editor'] })
    expect(await actsAs(secret, 'ed')).toBe('editor')
    const refusal = (named: string) => actsAs(secret, named).catch((e) => [e.status, e.message])
    expect(await refusal('vi')).toEqual([403, 'This API key can’t act as that person'])
    expect(await refusal('nobody')).toEqual(await refusal('vi'))
    expect(await refusal('nobody@example.com')).toEqual(await refusal('vi'))
  })
  test('without users.impersonate it acts as nobody', async () => {
    const { secret } = instanceKey({ scopes: ['instance.read'] })
    await expect(actsAs(secret, 'ed')).rejects.toMatchObject({ status: 403 })
  })
  test('later work checks that the key still may', async () => {
    const mine = key('editor')
    expect(await keyActsAs(mine.id, 'editor')).toBe(true)
    expect(await keyActsAs(mine.id, 'viewer')).toBe(false)
    const limited = instanceKey({ anyone: false, users: ['editor'] })
    expect(await keyActsAs(limited.id, 'editor')).toBe(true)
    expect(await keyActsAs(limited.id, 'viewer')).toBe(false)
    expect(await keyActsAs(limited.id, 'deleted')).toBe(false)
    limited.row.revoked = new Date()
    expect(await keyActsAs(limited.id, 'editor')).toBe(false)
    expect(await keyActsAs('missing', 'editor')).toBe(false)
  })
})

test('use is recorded for each person at most once a minute', async () => {
  const { id } = instanceKey()
  const at = Date.now()
  await recordUse(id, 'editor', at)
  await recordUse(id, 'viewer', at)
  await recordUse(id, 'editor', at + 30000)
  const uses = memory.tables.apiKeyUse
  expect(uses.map((u) => [u.key, u.user])).toEqual([
    [id, 'editor'],
    [id, 'viewer'],
  ])
  const first = uses[0].first
  await recordUse(id, 'editor', at + 61000)
  expect(uses).toHaveLength(2)
  expect(uses[0]).toMatchObject({ first, last: new Date(at + 61000) })
})

test('a key’s id in `via` is told apart from an agent’s client id', () => {
  expect(keyOfVia(keyVia('k1'))).toBe('k1')
  expect(keyOfVia('https://claude.example/client.json')).toBeNull()
})

describe('MCP', () => {
  test('a key with the mcp scope is an agent acting as its person', async () => {
    const mine = key('editor', { scopes: ['mcp', 'drive.read', 'drive.write', 'git.read'] })
    expect(await keyAgent(request(mine.secret))).toMatchObject({
      user: { id: 'editor' },
      clientId: 'key:' + mine.id,
      // Agent scopes only; the rest are kept with the key.
      scopes: ['drive.read', 'drive.write'],
      expiresAt: null,
      key: { name: 'Script', scopes: ['mcp', 'drive.read', 'drive.write', 'git.read'] },
    })
    const shared = instanceKey()
    expect((await keyAgent(request(shared.secret, 'vi'))).user.id).toBe('viewer')
    expect(memory.tables.apiKeyUse.map((u) => u.user)).toEqual(['editor', 'viewer'])
  })
  test('is refused without the scope, or without someone to act as', async () => {
    const plain = key('editor', { scopes: ['drive.read'] })
    await expect(keyAgent(request(plain.secret))).rejects.toMatchObject({ status: 403 })
    await expect(keyAgent(request(instanceKey().secret))).rejects.toMatchObject({ status: 400 })
    expect(memory.tables.apiKeyUse).toHaveLength(0)
  })
})
