// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { State } from '../../contracts/src/client'
import { Settings, describeAgent } from './Settings'

const state = (admin: boolean): State => ({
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
  keys: [{ id: 'k1', label: 'Laptop', kind: 'token', write: true, created: '2026-11-02T00:00:00Z' }],
  sessions: [{ id: 's1', userAgent: navigator.userAgent, expiresAt: '2027-01-01T00:00:00Z' }],
  devices: [],
}
let host: HTMLDivElement, root: Root, posts: Record<string, unknown>[]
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
async function open(parts: string[], admin = true) {
  await act(async () =>
    root.render(
      <Settings
        s={state(admin)}
        go={vi.fn()}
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
  failures.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      posts.push(body)
      if (body.op === 'admin') return Response.json(adminData)
      if (body.op === 'security') return Response.json(securityData)
      if (body.op === 'invite' || body.op === 'token') return Response.json({ code: 'c0de' })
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

it('separates HTTPS tokens from SSH keys and explains how to use a new token', async () => {
  await open(['settings', 'security'])
  expect($('.rows').textContent).toContain('HTTPS token · Can push')
  expect(host.querySelector('input[name=ssh]')).toBeNull()
  await act(async () => byText('SSH key').click())
  expect($<HTMLInputElement>('input[name=ssh]').required).toBe(true)
  await act(async () => byText('HTTPS access token').click())
  await type($<HTMLInputElement>('input[name=name]'), 'CI')
  await submit($<HTMLFormElement>('form.card'))
  expect(posts).toContainEqual({ op: 'token', name: 'CI', value: '', edit: false })
  expect($('.callout').textContent).toContain('Any username works')
  expect($('.callout code').textContent).toBe('c0de')
})

it('describes browsers by name and system', () => {
  expect(
    describeAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    ),
  ).toBe('Safari on macOS')
  expect(describeAgent(null)).toBe('Browser')
})
