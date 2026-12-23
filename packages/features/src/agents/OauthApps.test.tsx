// @vitest-environment jsdom
// OAuth applications in Settings → AI agents: creating one, showing its secret once, and deleting it.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OauthApp } from '../../../contracts/src/client'
import { fakeApi, mount } from '../dom.test-utils'
import type { Ask } from './AgentsSettings'
import { OauthApps } from './OauthApps'

const app: OauthApp = {
  clientId: 'abc123',
  name: 'Team assistant',
  redirects: ['https://client.example.com/callback'],
  secret: true,
  created: '2026-12-01T10:00:00Z',
}
let ui: ReturnType<typeof mount>
let api: ReturnType<typeof fakeApi>
let secret: string | null
const ask = vi.fn<Ask>()
const note = vi.fn()
const load = vi.fn(async () => {})
const run = async (fn: () => Promise<unknown>) => void (await fn())
beforeEach(() => {
  ui = mount()
  secret = 's3cret'
  api = fakeApi(({ body }) => (body.op === 'createOauthApp' ? { app, secret } : { ok: true }))
})
afterEach(async () => {
  await ui.unmount()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
const open = (apps: OauthApp[] = []) => ui.render(<OauthApps {...{ apps, load, run, ask, note }} />)
const fill = async () => {
  await ui.click(ui.byText('New application'))
  await ui.type(ui.$<HTMLInputElement>('input[name=name]'), ' Team assistant ')
  await ui.type(
    ui.$<HTMLTextAreaElement>('textarea'),
    'https://client.example.com/callback\n\n http://localhost/cb ',
  )
}

it('creates an application and shows its ID and secret once', async () => {
  await open()
  expect(ui.$('form')).toBeNull()
  await fill()
  await ui.submit(ui.$<HTMLFormElement>('form'))
  expect(api.posts()).toEqual([
    {
      op: 'createOauthApp',
      name: 'Team assistant',
      redirects: ['https://client.example.com/callback', 'http://localhost/cb'],
      secret: true,
    },
  ])
  expect(load).toHaveBeenCalled()
  expect(ui.$('form')).toBeNull()
  expect(ui.$$('.callout .copy-field code').map((c) => c.textContent)).toEqual(['abc123', 's3cret'])
})

it('creates one without a secret', async () => {
  secret = null
  await open()
  await fill()
  await ui.click(ui.$('input[name=secret]'))
  await ui.submit(ui.$<HTMLFormElement>('form'))
  expect(api.posts()[0]).toMatchObject({ secret: false })
  expect(ui.$$('.callout .copy-field code').map((c) => c.textContent)).toEqual(['abc123'])
})

it('lists applications and asks before deleting one', async () => {
  await open([app])
  expect(ui.$('.rows')!.textContent).toContain('Client ID abc123')
  await ui.click(ui.byText('Delete'))
  expect(api.posts()).toEqual([])
  await act(async () => void (await ask.mock.calls[0][0].run()))
  expect(api.posts()).toEqual([{ op: 'deleteOauthApp', value: 'abc123' }])
  expect(note).toHaveBeenCalledWith('Team assistant deleted')
})
