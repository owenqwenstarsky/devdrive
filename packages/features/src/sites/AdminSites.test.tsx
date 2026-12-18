// @vitest-environment jsdom
// Administration → Sites: setup steps, the instance switch and every site with Unpublish and Delete.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bytes, type SiteAdminRow, type State } from '../../../contracts/src/client'
import { when } from '../../../ui/src/Parts'
import { fakeApi, mount, polyfillDialog, state, type Call } from '../dom.test-utils'
import { Settings } from '../Settings'
import { AdminSites } from './AdminSites'

let ui: ReturnType<typeof mount>
let restoreDialog: () => void
let api: ReturnType<typeof fakeApi>
let answers: Record<string, unknown>
const refresh = vi.fn(async () => {})
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})

const url = 'https://sites.example.ts.net'
const row = (over: Partial<SiteAdminRow> = {}): SiteAdminRow => ({
  id: 'a',
  title: 'Team notes',
  slug: 'team-notes',
  format: 'markdown',
  live: null,
  changed: true,
  address: url + '/bob/team-notes',
  bytes: 2048,
  created: '2026-01-01T00:00:00Z',
  edited: '2026-01-02T00:00:00Z',
  owner: { id: 'u2', handle: 'bob', email: 'bob@example.com' },
  trashed: false,
  ...over,
})
const all = (over: Record<string, unknown> = {}) => ({ enabled: true, url, sites: [], ...over })
const withSites = (sites?: State['sites']): State => ({ ...state([], true), sites })

beforeEach(() => {
  ui = mount()
  restoreDialog = polyfillDialog()
  failures.length = 0
  answers = { all: all() }
  api = fakeApi((call: Call) => {
    const out = answers[call.body?.op]
    return typeof out === 'function' ? out(call) : (out ?? { ok: true })
  })
})
afterEach(async () => {
  await ui.unmount()
  restoreDialog()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const open = (s: State = withSites({ url, enabled: true })) =>
  ui.render(<AdminSites key={Math.random()} s={s} run={run} refresh={refresh} />)
const rows = () => ui.$$('.rows.sites > div')
const buttons = (el: Element) => [...el.querySelectorAll('button')].map((b) => b.textContent)

it('explains how to set sites up when the server has no sites address', async () => {
  await open(withSites(undefined))
  expect(ui.$('h3')!.textContent).toBe('Sites aren’t set up')
  expect(ui.$$('ol.steps li')).toHaveLength(2)
  expect(ui.$('ol.steps')!.textContent).toContain(
    'tailscale serve --service=svc:sites --https=443 http://127.0.0.1:3100',
  )
  expect(ui.$('ol.steps')!.textContent).toContain('SITES_URL=https://sites.<tailnet>.ts.net')
  expect(ui.$('p.muted')!.textContent).toContain('docs/self-hosting/sites.md')
  expect(api.calls).toEqual([])
})

it('shows a loading state, then the address, the switch and an empty list', async () => {
  let answer!: (v: unknown) => void
  answers.all = () => new Promise((r) => (answer = r))
  await open()
  expect(ui.$('[role=status]')!.textContent).toBe('Loading…')
  await act(async () => answer(all({ enabled: false })))
  expect(api.posts()).toEqual([{ op: 'all' }])
  expect(ui.$('.copy-field code')!.textContent).toBe(url)
  expect(ui.$('[aria-label="Copy Sites address"]')).not.toBeNull()
  expect(ui.$<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false)
  expect(ui.$('.empty h2')!.textContent).toBe('No one has created a site yet')
})

it('turns publishing on and off, then reloads the list and the app state', async () => {
  let enabled = true
  answers.all = () => all({ enabled })
  answers.enable = (call: Call) => {
    enabled = call.body.value
    return { ok: true }
  }
  await open()
  const box = () => ui.$<HTMLInputElement>('input[type=checkbox]')!
  expect(box().checked).toBe(true)
  await ui.click(box())
  expect(api.posts().slice(1)).toEqual([{ op: 'enable', value: false }, { op: 'all' }])
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(box().checked).toBe(false)
  await ui.click(box())
  expect(api.posts().at(-2)).toEqual({ op: 'enable', value: true })
  expect(box().checked).toBe(true)
  expect(refresh).toHaveBeenCalledTimes(2)
})

it('reports a failed switch without refreshing', async () => {
  answers.enable = () => Response.json({ error: 'Not allowed' }, { status: 403 })
  await open()
  await ui.click(ui.$('input[type=checkbox]'))
  expect(failures).toEqual(['Not allowed'])
  expect(refresh).not.toHaveBeenCalled()
})

it('lists every site with its owner and status', async () => {
  answers.all = all({
    sites: [
      row(),
      row({ id: 'b', title: 'Live page', live: 3, changed: false, format: 'html' }),
      row({ id: 'c', title: 'Orphan', live: 1, owner: { id: 'x', handle: '', email: '' } }),
    ],
  })
  await open()
  const [draft, published, orphan] = rows()
  expect(rows().map((r) => r.querySelector('.main span')!.textContent)).toEqual([
    'Team notes',
    'Live page',
    'Orphan',
  ])
  expect(draft.querySelector('.mono')!.textContent).toBe(url + '/bob/team-notes')
  expect(draft.querySelectorAll('small')[1].textContent).toBe(
    'bob · Markdown · ' + bytes(2048) + ' draft · Edited ' + when('2026-01-02T00:00:00Z'),
  )
  expect(published.querySelectorAll('small')[1].textContent).toMatch(/^bob · HTML · /)
  expect(orphan.querySelectorAll('small')[1].textContent).toMatch(/^Unknown account · Markdown/)
  expect(rows().map((r) => r.querySelector('.badge')!.textContent)).toEqual([
    'Draft',
    'Live · v3',
    'Live · v1 · Unpublished changes',
  ])
  // Drafts can only be deleted; published sites can be opened and unpublished.
  expect(buttons(draft)).toEqual([' Delete'])
  expect(buttons(published)).toEqual([' Unpublish', ' Delete'])
  expect(draft.querySelector('a')).toBeNull()
  expect(published.querySelector('a')!.getAttribute('href')).toBe(url + '/bob/team-notes')
  expect(published.querySelector('a')!.getAttribute('target')).toBe('_blank')
})

it('marks sites in trash, which aren’t served, and offers no Open link for them', async () => {
  answers.all = all({ sites: [row({ live: 2, changed: false, trashed: true })] })
  await open()
  const [trashed] = rows()
  expect([...trashed.querySelectorAll('.badge')].map((b) => b.textContent)).toEqual([
    'Live · v2',
    'In trash',
  ])
  expect(trashed.querySelector('a')).toBeNull()
  expect(buttons(trashed)).toEqual([' Unpublish', ' Delete'])
})

it('offers no Open link while publishing is off', async () => {
  answers.all = all({ enabled: false, sites: [row({ live: 2, changed: false })] })
  await open()
  expect(rows()[0].querySelector('a')).toBeNull()
  expect(buttons(rows()[0])).toEqual([' Unpublish', ' Delete'])
})

it('unpublishes someone’s site after confirming, then reloads', async () => {
  let sites = [row({ live: 2, changed: false })]
  answers.all = () => all({ sites })
  answers.adminUnpublish = () => {
    sites = [row({ live: null })]
    return { ok: true }
  }
  await open()
  await ui.click(ui.byText('Unpublish'))
  expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Unpublish this site?')
  expect(ui.$('dialog p')!.textContent).toBe(
    '“Team notes” by bob stops being published. The owner keeps the draft and versions and can publish again.',
  )
  expect(ui.$('dialog .primary')!.className).toBe('primary')
  await ui.click(ui.byText('Cancel'))
  expect(ui.$('dialog')).toBeNull()
  expect(api.posts()).toEqual([{ op: 'all' }])
  await ui.click(ui.byText('Unpublish'))
  await ui.click(ui.$('dialog .primary'))
  expect(api.posts().slice(1)).toEqual([{ op: 'adminUnpublish', id: 'a' }, { op: 'all' }])
  expect(ui.$('dialog')).toBeNull()
  expect(rows()[0].querySelector('.badge')!.textContent).toBe('Draft')
})

it('deletes someone’s site after confirming, then reloads', async () => {
  let sites = [row()]
  answers.all = () => all({ sites })
  answers.adminDelete = () => {
    sites = []
    return { ok: true }
  }
  await open()
  await ui.click(ui.byText('Delete'))
  expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Delete this site?')
  expect(ui.$('dialog p')!.textContent).toBe(
    '“Team notes” by bob, its draft and every version are deleted for good, without going to trash first.',
  )
  await ui.click(ui.$('dialog .primary.danger'))
  expect(api.posts().slice(1)).toEqual([{ op: 'adminDelete', id: 'a' }, { op: 'all' }])
  expect(ui.$('.empty h2')!.textContent).toBe('No one has created a site yet')
})

it('names sites whose owner account is gone as an unknown account in confirmations', async () => {
  answers.all = all({ sites: [row({ live: 1, owner: { id: 'gone', handle: '', email: '' } })] })
  await open()
  await ui.click(ui.byText('Unpublish'))
  expect(ui.$('dialog p')!.textContent).toBe(
    '“Team notes” by an unknown account stops being published. The owner keeps the draft and versions and can publish again.',
  )
  await ui.click(ui.byText('Cancel'))
  await ui.click(ui.byText('Delete'))
  expect(ui.$('dialog p')!.textContent).toBe(
    '“Team notes” by an unknown account, its draft and every version are deleted for good, without going to trash first.',
  )
})

it('reports a failed delete and keeps the list', async () => {
  answers.all = all({ sites: [row()] })
  answers.adminDelete = () => Response.json({ error: 'Gone already' }, { status: 404 })
  await open()
  await ui.click(ui.byText('Delete'))
  await ui.click(ui.$('dialog .primary.danger'))
  expect(failures).toEqual(['Gone already'])
  expect(api.posts().map((p) => p.op)).toEqual(['all', 'adminDelete'])
  expect(rows()).toHaveLength(1)
})

it('is the Sites tab of Administration', async () => {
  answers.admin = { users: [], events: [], jobs: [], storage: { _sum: { size: 0 } } }
  await ui.render(
    <Settings
      s={withSites({ url, enabled: true })}
      go={vi.fn()}
      parts={['admin', 'sites']}
      refresh={refresh}
      run={run}
      share={vi.fn()}
    />,
  )
  expect(ui.$('h1')!.textContent).toBe('Sites')
  expect(ui.$('.lede')!.textContent).toBe('Markdown and HTML pages people publish to your tailnet.')
  expect(ui.$('aside button[aria-current=page]')!.textContent).toBe('Sites')
  expect(api.posts()).toContainEqual({ op: 'all' })
  expect(ui.$('.copy-field code')!.textContent).toBe(url)
})
