// @vitest-environment jsdom
// Settings → API keys and Administration → Instance API keys: choosing scopes and people, showing a
// new key once, and revoking.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ApiKeyInfo, ApiKeyList } from '../../../contracts/src/apiKeys'
import { fakeApi, mount } from '../dom.test-utils'
import type { Ask } from '../agents/AgentsSettings'
import { ApiKeys } from './ApiKeys'

let ui: ReturnType<typeof mount>
let api: ReturnType<typeof fakeApi>
let list: ApiKeyList
let made: Partial<ApiKeyInfo>
const failures: string[] = []
const run = async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
}
const ask = vi.fn<Ask>()
const note = vi.fn()
const key = (over: Partial<ApiKeyInfo> = {}): ApiKeyInfo => ({
  id: 'k1',
  name: 'Laptop',
  hint: 'wxyz',
  instance: false,
  scopes: ['drive.read'],
  anyone: false,
  users: [],
  creator: 'ed',
  created: '2026-12-01T10:00:00Z',
  expires: null,
  expired: false,
  used: null,
  ...over,
})
beforeEach(() => {
  ui = mount()
  failures.length = 0
  list = { keys: [], acted: [] }
  made = {}
  api = fakeApi(({ body }) => {
    if (body.op === 'apiKeys') return list
    if (body.op === 'createApiKey') return { key: key(made), secret: 'ddkey_secret' }
    return { ok: true }
  })
})
afterEach(async () => {
  await ui.unmount()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  expect(failures).toEqual([])
})
const people = [
  { id: 'u1', handle: 'ada' },
  { id: 'u2', handle: 'bob' },
]
const open = (instance = false) =>
  ui.render(
    <ApiKeys instance={instance} people={instance ? people : undefined} {...{ run, ask, note }} />,
  )
const scope = (value: string) => ui.$<HTMLInputElement>(`input[name=scope][value="${value}"]`)
const text = () => ui.host.textContent!
const button = () => ui.byText('Create key')!
const create = async (name: string) => {
  await ui.type(ui.$<HTMLInputElement>('input[name=name]'), name)
  await ui.submit(ui.$<HTMLFormElement>('form'))
  return api.posts().find((p) => p.op === 'createApiKey')
}

it('creates a personal key with the chosen scopes, and shows it once', async () => {
  await open()
  expect(text()).toContain('No API keys yet')
  expect(ui.$$('input[name=scope]').map((i) => (i as HTMLInputElement).value)).toEqual([
    'mcp',
    'drive.read',
    'drive.write',
    'drive.share',
    'sites.publish',
    'git.read',
    'git.write',
  ])
  expect(button().disabled).toBe(true)
  await ui.click(scope('drive.write'))
  // Reading comes with changing, and can't be taken off on its own.
  expect(scope('drive.read')).toMatchObject({ checked: true, disabled: true })
  await ui.click(scope('mcp'))
  made = { scopes: ['mcp', 'drive.read', 'drive.write', 'git.read'] }
  list = { keys: [key(made)], acted: [] }
  expect(await create(' Laptop ')).toEqual({
    op: 'createApiKey',
    name: 'Laptop',
    scopes: ['drive.write', 'mcp'],
    instance: false,
    days: 90,
  })
  const shown = ui.$('.callout')!.textContent
  expect(shown).toContain('won’t be shown again')
  expect(shown).toContain('ddkey_secret')
  expect(shown).toContain('Any username works')
  expect(shown).toContain("--header 'Authorization: Bearer ddkey_secret'")
  expect(shown).toContain('DEVDRIVE_API_KEY')
  expect(shown).not.toContain('X-DevDrive-User')
  expect(ui.$('.rows strong')!.textContent).toBe('Laptop …wxyz')
  // The form starts over.
  expect(scope('mcp')!.checked).toBe(false)
  expect(button().disabled).toBe(true)
})

it('makes a key that never expires when asked', async () => {
  await open()
  await ui.click(scope('git.read'))
  await ui.change(ui.$<HTMLSelectElement>('select[name=days]'), '')
  expect(await create('CI')).toMatchObject({ days: null, scopes: ['git.read'] })
})

it('an instance key acts only as chosen people, or as anyone when that is picked', async () => {
  await open(true)
  expect(scope('drive.read')).toBeNull()
  await ui.click(scope('users.impersonate'))
  await ui.click(scope('drive.read'))
  expect(button().disabled).toBe(true)
  await ui.click(ui.$('input[name=user][value=u2]'))
  expect(button().disabled).toBe(false)
  made = { instance: true, scopes: ['mcp', 'drive.read', 'git.read', 'users.impersonate'] }
  expect(await create('Backup')).toEqual({
    op: 'createApiKey',
    name: 'Backup',
    scopes: ['users.impersonate', 'drive.read'],
    instance: true,
    days: 90,
    anyone: false,
    users: ['u2'],
  })
  const shown = ui.$('.callout')!.textContent
  expect(shown).toContain('X-DevDrive-User')
  expect(shown).toContain('the username is the person to act as')

  api.calls.length = 0
  await ui.click(scope('users.impersonate'))
  await ui.click(scope('drive.read'))
  await ui.click(ui.$$('input[name=who]')[1])
  expect(text()).toContain('It can open everyone’s private files')
  expect(ui.$('input[name=user]')).toBeNull()
  expect(await create('Everyone')).toMatchObject({ anyone: true, users: [] })
})

it('dropping “act as people” drops what the key could do as them', async () => {
  await open(true)
  await ui.click(scope('users.impersonate'))
  await ui.click(scope('drive.write'))
  await ui.click(scope('users.impersonate'))
  expect(button().disabled).toBe(true)
  await ui.click(scope('instance.read'))
  const sent = await create('Monitor')
  expect(sent).toMatchObject({ scopes: ['instance.read'] })
  expect(sent).not.toHaveProperty('anyone')
})

it('lists keys with what they may do, and asks before revoking', async () => {
  list = {
    keys: [
      key({ used: '2026-12-10T10:00:00Z', expires: '2026-12-11T10:00:00Z', expired: true }),
      key({
        id: 'k2',
        name: 'Backup',
        scopes: ['drive.read', 'users.impersonate'],
        users: [people[0]],
      }),
      key({ id: 'k3', name: 'All', scopes: ['drive.read', 'users.impersonate'], anyone: true }),
    ],
    acted: [],
  }
  await open()
  const rows = ui.$$('.rows > div').map((r) => r.textContent)
  expect(rows[0]).toContain('Expired')
  expect(rows[0]).toContain('Last used')
  expect(rows[1]).toContain('Read files · Acts as ada')
  expect(rows[1]).toContain('Never used · Never expires')
  expect(rows[2]).toContain('Acts as anyone')
  await ui.click(ui.byText('Revoke'))
  expect(api.posts().map((p) => p.op)).toEqual(['apiKeys'])
  const asked = ask.mock.calls[0][0]
  expect(asked.title).toBe('Revoke “Laptop”?')
  await act(async () => void (await asked.run()))
  expect(api.posts()).toContainEqual({ op: 'revokeApiKey', id: 'k1' })
  expect(note).toHaveBeenCalledWith('API key revoked')
})

it('tells people which instance keys acted as them', async () => {
  list.acted = [
    { name: 'Backup', creator: 'ada', first: '2026-12-01T10:00:00Z', last: '2026-12-02T10:00:00Z' },
  ]
  await open()
  expect(text()).toContain('Instance keys that acted as you')
  expect(text()).toContain('Made by ada')
})
