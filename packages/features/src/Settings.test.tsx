// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { State } from '../../contracts/src/client'
import { Settings, describeAgent } from './Settings'

const state = (admin: boolean, apiKeys: boolean): State => ({
  apiKeys,
  instance: { name: 'DevDrive', banner: '', quota: 50 * 1024 ** 3, retention: 30 },
  me: { id: 'u1', handle: 'ada', email: 'ada@example.com', admin },
  items: [],
  cursor: 0,
  next: null,
  usage: { max: 0, used: 0 },
})
const adminData = {
  users: [
    { id: 'u1', handle: 'ada', email: 'ada@example.com', quota: null, admin: true },
    { id: 'u2', handle: 'bob', email: 'bob@example.com', quota: 0, admin: false },
  ],
  events: [
    { created: '2026-12-01T10:00:00Z', action: 'quota', actor: 'u1' },
    { created: '2026-12-01T09:00:00Z', action: 'mystery', actor: 'gone' },
  ],
  jobs: [{ id: 'j1', type: 'preview', key: 'item-7', attempts: 5 }],
  storage: { _sum: { size: 1024 } },
}
const securityData = {
  keys: [
    { id: 'k1', label: 'Laptop', kind: 'ssh', write: true, created: '2026-11-02T00:00:00Z' },
    // A Git-only API key, which servers list here for older apps.
    { id: 'k2', label: 'CI', kind: 'token', write: true, created: '2026-11-02T00:00:00Z' },
  ],
  sessions: [{ id: 's1', userAgent: navigator.userAgent, expiresAt: '2027-01-01T00:00:00Z' }],
  devices: [],
}
let host: HTMLDivElement, root: Root, posts: Record<string, unknown>[]
let updates: () => Response
const upToDate = () =>
  Response.json({
    current: { version: '0.1.57', commit: 'abcdef1234567' },
    latest: { version: '0.1.57', url: 'https://github.com/o/r/releases/tag/v0.1.57', published: '' },
    available: false,
  })
const refresh = vi.fn(async () => {})
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector)!
const byText = (text: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(text))!
const submit = (form: HTMLFormElement) =>
  act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const go = vi.fn()
async function open(parts: string[], admin = true, apiKeys = true) {
  await act(async () =>
    root.render(
      // Keyed by address, as App renders it.
      <Settings
        key={[...parts, admin, apiKeys].join('/')}
        s={state(admin, apiKeys)}
        go={go}
        parts={parts}
        refresh={refresh}
        run={run}
        share={vi.fn()}
      />,
    ),
  )
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  posts = []
  updates = upToDate
  failures.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/updates') return updates()
      const body = JSON.parse(String(init?.body))
      posts.push(body)
      if (body.op === 'admin') return Response.json(adminData)
      if (body.op === 'security') return Response.json(securityData)
      if (body.op === 'apiKeys') return Response.json({ keys: [], acted: [] })
      if (body.op === 'invite') return Response.json({ code: 'c0de' })
      return Response.json({ ok: true })
    }),
  )
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  vi.unstubAllGlobals()
  expect(failures).toEqual([])
})

it('tells non-administrators the page is for administrators without asking the server', async () => {
  await open(['admin', 'users'], false)
  expect($('.empty h2').textContent).toBe('Administrators only')
  expect(posts).toEqual([])
})

it('shows quotas in readable units and saves them as bytes', async () => {
  await open(['admin', 'users'])
  const rows = [...host.querySelectorAll('.rows form')]
  expect(rows[0].textContent).toContain('ada (you)')
  expect(rows[0].textContent).toContain('Default quota (50 GB)')
  expect(rows[0].querySelector('.badge')!.textContent).toBe('Admin')
  expect(rows[1].textContent).toContain('Unlimited storage')
  const amount = $<HTMLInputElement>('[aria-label="Storage quota for ada"]')
  await type(amount, '2')
  const unit = $<HTMLSelectElement>('[aria-label="Storage quota for ada unit"]')
  await act(async () => {
    unit.value = 'TB'
    unit.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await submit(rows[0] as HTMLFormElement)
  expect(posts).toContainEqual({ op: 'quota', id: 'u1', value: String(2 * 1024 ** 4) })
  expect($('.notice').textContent).toContain('Quota updated for ada')
})

it('turns an invitation into a private sign-up link', async () => {
  await open(['admin', 'users'])
  await type($<HTMLInputElement>('input[name=email]'), 'New@Example.com')
  await submit($<HTMLFormElement>('form.card'))
  expect(posts).toContainEqual({ op: 'invite', value: 'new@example.com' })
  const values = [...host.querySelectorAll('.copy-field code')].map((c) => c.textContent)
  expect(values).toEqual([location.origin + '/join#code=c0de&email=new%40example.com', 'c0de'])
})

it('names accounts and actions in the activity log', async () => {
  await open(['admin', 'logs'])
  const cells = [...host.querySelectorAll('tbody tr')].map((r) =>
    [...r.querySelectorAll('td')].slice(1).map((td) => td.textContent),
  )
  expect(cells).toEqual([
    ['ada', 'Changed a storage quota'],
    ['gone', 'mystery'],
  ])
  expect($('.rows').textContent).toContain('item-7 · 5 attempts')
})

it('falls back to the first page for an unknown address', async () => {
  await open(['settings', 'nope'])
  expect($('h1').textContent).toBe('Security & devices')
  expect(posts[0]).toEqual({ op: 'security' })
})

it('asks before revoking, and marks the current browser', async () => {
  await open(['settings', 'security'])
  expect($('.badge.ok').textContent).toBe('This browser')
  await act(async () => byText('Revoke').click())
  expect(posts.map((p) => p.op)).toEqual(['security'])
  expect($('dialog').getAttribute('aria-label')).toBe('Revoke “Laptop”?')
  await act(async () => $<HTMLButtonElement>('dialog .primary.danger').click())
  expect(posts).toContainEqual({ op: 'revoke', id: 'k1' })
  expect($('.notice').textContent).toContain('Access revoked')

  await act(async () => byText('Sign out').click())
  await act(async () => $<HTMLButtonElement>('dialog .primary.danger').click())
  expect(posts).toContainEqual({ op: 'revoke', id: 's1' })
  expect(refresh).toHaveBeenCalled()
})

it('keeps SSH keys on the Security page and sends people to API keys for the rest', async () => {
  await open(['settings', 'security'])
  const rows = $('.rows').textContent
  expect(rows).toContain('Laptop')
  expect(rows).toContain('Can push')
  expect(rows).not.toContain('CI')
  expect($<HTMLInputElement>('input[name=ssh]').required).toBe(true)
  await act(async () => $<HTMLButtonElement>('form.card .card-head button').click())
  expect(go).toHaveBeenLastCalledWith('/settings/keys')
})

it('has pages for personal and instance keys, only on servers with API keys', async () => {
  await open(['settings', 'keys'])
  expect($('h1').textContent).toBe('API keys')
  expect(posts).toEqual([{ op: 'apiKeys', instance: false }])
  await open(['admin', 'instance-keys'])
  expect($('h1').textContent).toBe('Instance API keys')
  expect(posts.at(-1)).toEqual({ op: 'apiKeys', instance: true })
  await open(['settings', 'keys'], true, false)
  expect($('h1').textContent).toBe('Security & devices')
  await open(['admin', 'instance-keys'], true, false)
  expect($('h1').textContent).not.toBe('Instance API keys')
  posts = []
  await open(['admin', 'instance-keys'], false)
  expect($('.empty h2').textContent).toBe('Administrators only')
  expect(posts).toEqual([])
})

it('describes browsers by name and system', () => {
  expect(
    describeAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    ),
  ).toBe('Safari on macOS')
  expect(describeAgent(null)).toBe('Browser')
})

describe('version on the Instance page', () => {
  const card = () =>
    [...host.querySelectorAll('section.card')].find(
      (c) => c.querySelector('h3')?.textContent === 'Version',
    )!
  it('shows the running release and that it is current', async () => {
    await open(['admin', 'instance'])
    expect(card().textContent).toContain('DevDrive 0.1.57 · commit abcdef1')
    expect(card().querySelector('.badge.ok')!.textContent!.trim()).toBe('Up to date')
  })
  it('gives the exact command and the release notes for a newer release', async () => {
    updates = () =>
      Response.json({
        current: { version: '0.1.57', commit: 'unknown' },
        latest: { version: '0.1.60', url: 'https://github.com/o/r/releases/tag/v0.1.60', published: '' },
        available: true,
      })
    await open(['admin', 'instance'])
    expect(card().textContent).toContain('DevDrive 0.1.57')
    expect(card().textContent).not.toContain('commit')
    expect(card().querySelector('.callout strong')!.textContent).toBe('DevDrive 0.1.60 is available.')
    expect(card().querySelector('.copy-field code')!.textContent).toBe('scripts/update 0.1.60')
    expect(card().querySelector('a')!.getAttribute('href')).toBe(
      'https://github.com/o/r/releases/tag/v0.1.60',
    )
  })
  it('explains when checking is off, GitHub is unreachable, or the server is a source build', async () => {
    updates = () =>
      Response.json({
        current: { version: 'dev', commit: 'unknown' },
        latest: null,
        available: false,
        problem: 'disabled',
      })
    await open(['admin', 'instance'])
    expect(card().textContent).toContain('Development build')
    expect(card().textContent).toContain('DEVDRIVE_UPDATE_CHECK=0')
    await act(async () => root.unmount())
    root = createRoot(host)
    updates = () =>
      Response.json({
        current: { version: '0.1.57', commit: 'x' },
        latest: null,
        available: false,
        problem: 'unreachable',
      })
    await open(['admin', 'instance'])
    expect(card().textContent).toContain('Couldn’t reach GitHub')
  })
  it('keeps the page usable when the check itself fails', async () => {
    updates = () => Response.json({ error: 'Server unavailable' }, { status: 502 })
    await open(['admin', 'instance'])
    expect(card().textContent).toContain('Couldn’t check for updates')
    expect(host.querySelector('input[name=name]')).not.toBeNull()
  })
  it('only asks administrators, and only on the Instance page', async () => {
    const calls = () => vi.mocked(fetch).mock.calls.filter(([u]) => u === '/api/v1/updates').length
    await open(['admin', 'users'])
    expect(card()).toBeUndefined()
    await act(async () => root.unmount())
    root = createRoot(host)
    await open(['admin', 'instance'], false)
    expect(calls()).toBe(0)
    expect(card()).toBeUndefined()
  })
})
