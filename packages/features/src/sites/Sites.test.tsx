// @vitest-environment jsdom
// Sites: the unavailable states, the list of your sites, the New site dialog and the source reader.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bytes, type SiteSummary, type State } from '../../../contracts/src/client'
import { when } from '../../../ui/src/Parts'
import { SITE_LIMIT } from '../../../sites/src/rules'
import { fakeApi, mount, polyfillDialog, state, type Call } from '../dom.test-utils'
import { readSource, siteStatus, Sites } from './Sites'

let ui: ReturnType<typeof mount>
let restoreDialog: () => void
let api: ReturnType<typeof fakeApi>
let answers: Record<string, unknown>
const go = vi.fn()
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})

const summary = (over: Partial<SiteSummary> = {}): SiteSummary => ({
  id: 's1',
  title: 'Team notes',
  slug: 'team-notes',
  format: 'markdown',
  live: null,
  changed: false,
  address: 'https://sites.example.ts.net/me/team-notes',
  bytes: 2048,
  created: '2026-01-01T00:00:00Z',
  edited: '2026-01-02T00:00:00Z',
  ...over,
})
const withSites = (sites: State['sites'], admin = false) => ({ ...state([], admin), sites })
const on = { url: 'https://sites.example.ts.net', enabled: true }

beforeEach(() => {
  ui = mount()
  restoreDialog = polyfillDialog()
  failures.length = 0
  answers = { list: { sites: [] } }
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

async function open(s: State, parts = ['sites']) {
  await ui.render(
    <Sites
      key={Math.random()}
      s={s}
      go={go}
      parts={parts}
      refresh={async () => {}}
      run={run}
      share={vi.fn()}
    />,
  )
}
/** Picks `files` in a file input, as the browser does. */
const pick = (input: HTMLInputElement | null, files: File[]) =>
  act(async () => {
    Object.defineProperty(input!, 'files', { value: files, configurable: true })
    input!.dispatchEvent(new Event('change', { bubbles: true }))
  })

describe('availability', () => {
  it('explains when the server has no sites address', async () => {
    await open(withSites(undefined, true))
    expect(ui.$('.empty h2')!.textContent).toBe('Sites aren’t set up on this server')
    expect(ui.$('.empty p')!.textContent).toBe(
      'Ask an administrator of this server about publishing sites.',
    )
    expect(api.calls).toEqual([])
  })

  it('tells administrators where to turn sites on, and others whom to ask', async () => {
    await open(withSites({ ...on, enabled: false }, true))
    expect(ui.$('.empty h2')!.textContent).toBe('Sites are turned off on this server')
    expect(ui.$('.empty p')!.textContent).toBe('Turn them on in Administration → Sites.')
    await open(withSites({ ...on, enabled: false }, false))
    expect(ui.$('.empty p')!.textContent).toBe(
      'Ask an administrator of this server about publishing sites.',
    )
    expect(api.calls).toEqual([])
  })

  it('opens /sites/<id> in the editor', async () => {
    answers.get = () => new Promise(() => {})
    await open(withSites(on), ['sites', 's9'])
    expect(ui.$('main [role=status]')!.textContent).toBe('Loading…')
    expect(api.posts()).toEqual([{ op: 'get', id: 's9' }])
  })
})

describe('list', () => {
  it('shows a loading state, then an empty state that offers a new site', async () => {
    let answer!: (v: unknown) => void
    answers.list = () => new Promise((r) => (answer = r))
    await open(withSites(on))
    expect(ui.$('h1')!.textContent).toBe('Sites')
    expect(ui.$('.lede .mono')!.textContent).toBe(on.url)
    expect(ui.$('[role=status]')!.textContent).toBe('Loading…')
    await act(async () => answer({ sites: [] }))
    expect(ui.$('.empty h2')!.textContent).toBe('No sites yet')
    await ui.click(ui.$('.empty button'))
    expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('New site')
    await ui.click(ui.byText('Cancel'))
    expect(ui.$('dialog')).toBeNull()
    await ui.click(ui.$('.page-head button'))
    expect(ui.$('dialog')).not.toBeNull()
  })

  it('lists sites with their status, opening live ones and editing any', async () => {
    answers.list = {
      sites: [
        summary({ id: 'a', title: 'Draft page' }),
        summary({ id: 'b', title: 'Live page', live: 3, format: 'html', address: 'https://s/me/b' }),
        summary({ id: 'c', title: 'Changed page', live: 2, changed: true, address: 'https://s/me/c' }),
      ],
    }
    await open(withSites(on))
    const rows = ui.$$('.rows.sites > div')
    expect(rows.map((r) => r.querySelector('.badge')!.textContent)).toEqual([
      'Draft',
      'Live · v3',
      'Live · v2 · Unpublished changes',
    ])
    expect(rows.map((r) => r.querySelector('.badge')!.className)).toEqual([
      'badge ',
      'badge ok',
      'badge warn',
    ])
    expect(rows[0].querySelector('.mono')!.textContent).toBe(summary().address)
    expect(rows[1].querySelectorAll('small')[1].textContent).toBe(
      'HTML · ' + bytes(2048) + ' · Edited ' + when(summary().edited),
    )
    expect(rows[0].querySelectorAll('small')[1].textContent).toMatch(/^Markdown · /)
    // Only published sites have a link to open.
    expect(rows.map((r) => r.querySelector('a')?.getAttribute('href') ?? null)).toEqual([
      null,
      'https://s/me/b',
      'https://s/me/c',
    ])
    expect(rows[1].querySelector('a')!.getAttribute('target')).toBe('_blank')
    expect(rows[1].querySelector('a')!.getAttribute('rel')).toBe('noreferrer')
    await ui.click(rows[1].querySelector<HTMLElement>('.row-link'))
    expect(go).toHaveBeenLastCalledWith('/sites/b')
    await ui.click([...rows[2].querySelectorAll('button')].find((b) => b.textContent === ' Edit'))
    expect(go).toHaveBeenLastCalledWith('/sites/c')
  })

  it('hands a failed list to run', async () => {
    answers.list = () => Response.json({ error: 'Sites are down' }, { status: 503 })
    await open(withSites(on))
    expect(failures).toEqual(['Sites are down'])
    expect(ui.$('[role=status]')!.textContent).toBe('Loading…')
  })
})

describe('new site', () => {
  async function dialog() {
    await open(withSites(on))
    await ui.click(ui.$('.page-head button'))
    return {
      title: ui.$<HTMLInputElement>('dialog input[name=title]')!,
      slug: ui.$<HTMLInputElement>('dialog input[name=slug]')!,
      format: ui.$<HTMLSelectElement>('dialog select[name=format]')!,
      file: ui.$<HTMLInputElement>('dialog input[type=file]')!,
      create: ui.byText('Create site')!,
      address: () => ui.$('dialog label:nth-of-type(3) small.mono')!.textContent,
    }
  }

  it('suggests the address from the title until one is typed', async () => {
    const d = await dialog()
    expect(d.slug.value).toBe('site')
    expect(d.address()).toBe(on.url + '/me/site')
    // A title is required.
    expect(d.create.disabled).toBe(true)
    await ui.type(d.title, 'Team Notes 2027!')
    expect(d.slug.value).toBe('team-notes-2027')
    expect(d.address()).toBe(on.url + '/me/team-notes-2027')
    expect(d.create.disabled).toBe(false)
    await ui.type(d.slug, 'Notes')
    expect(d.slug.value).toBe('notes')
    await ui.type(d.title, 'Something else')
    expect(d.slug.value).toBe('notes')
    // Clearing the typed address leaves it empty rather than suggesting one again.
    await ui.type(d.slug, '')
    expect(d.slug.value).toBe('')
    expect(d.address()).toBe(on.url + '/me/…')
    expect(d.slug.getAttribute('aria-invalid')).toBe('false')
    expect(ui.$('dialog .danger-text')).toBeNull()
    expect(d.create.disabled).toBe(true)
  })

  it('rejects an invalid address', async () => {
    const d = await dialog()
    await ui.type(d.title, 'Notes')
    await ui.type(d.slug, '-notes')
    expect(d.slug.getAttribute('aria-invalid')).toBe('true')
    expect(ui.$('dialog .danger-text')!.textContent).toBe(
      'Use lowercase letters, digits and hyphens, starting with a letter or digit.',
    )
    expect(d.create.disabled).toBe(true)
    // Submitting anyway (Enter) does nothing.
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(api.posts().map((p) => p.op)).toEqual(['list'])
  })

  it('creates a site and opens it in the editor', async () => {
    let release!: () => void
    answers.create = (call: Call) =>
      new Promise<void>((r) => (release = r)).then(() => ({
        ...summary({ id: 'new', title: call.body.title }),
        draft: '',
        versions: 0,
      }))
    const d = await dialog()
    await ui.type(d.title, '  Launch plan ')
    await ui.change(d.format, 'html')
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(ui.byText('Creating…')!.disabled).toBe(true)
    await act(async () => release())
    expect(api.posts().at(-1)).toEqual({
      op: 'create',
      title: 'Launch plan',
      slug: 'launch-plan',
      format: 'html',
      source: '',
    })
    expect(go).toHaveBeenLastCalledWith('/sites/new')
    expect(ui.byText('Create site')!.disabled).toBe(false)
  })

  it('re-enables Create after a failed create', async () => {
    answers.create = () => Response.json({ error: 'That address is taken' }, { status: 409 })
    const d = await dialog()
    await ui.type(d.title, 'Notes')
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(failures).toEqual(['That address is taken'])
    expect(go).not.toHaveBeenCalled()
    expect(ui.byText('Create site')!.disabled).toBe(false)
  })

  it('starts from a Markdown or HTML file, taking its format and name', async () => {
    const d = await dialog()
    expect(ui.$('dialog label small')!.textContent).toBe('Without a file the site starts empty.')
    await pick(d.file, [new File(['<h1>Hi</h1>'], 'Launch Page.html', { type: 'text/html' })])
    expect(d.format.value).toBe('html')
    expect(d.title.value).toBe('Launch Page')
    expect(d.slug.value).toBe('launch-page')
    // A later file keeps a title that is already filled in.
    await pick(d.file, [new File(['# Notes'], 'other.md')])
    expect(d.format.value).toBe('markdown')
    expect(d.title.value).toBe('Launch Page')
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(api.posts().at(-1)).toMatchObject({ op: 'create', format: 'markdown', source: '# Notes' })
  })

  it('forgets the file when the choice is cleared', async () => {
    const d = await dialog()
    await pick(d.file, [new File(['# Notes'], 'notes.md')])
    await pick(d.file, [])
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(api.posts().at(-1)).toMatchObject({ op: 'create', title: 'notes', source: '' })
  })

  it('refuses files that are not Markdown or HTML, or are too large', async () => {
    const d = await dialog()
    await pick(d.file, [new File(['# Notes'], 'notes.md')])
    await pick(d.file, [new File(['x'], 'photo.png')])
    expect(ui.$('dialog [role=alert]')!.textContent).toBe(
      'Choose a Markdown (.md) or HTML (.html) file.',
    )
    expect(d.title.value).toBe('notes')
    await pick(d.file, [new File(['x'.repeat(SITE_LIMIT + 1)], 'big.md')])
    expect(ui.$('dialog [role=alert]')!.textContent).toBe(
      'That file is larger than ' + bytes(SITE_LIMIT) + '.',
    )
    // The refused file's source is not used.
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(api.posts().at(-1)).toMatchObject({ op: 'create', source: '' })
    // Choosing a good file clears the problem.
    await pick(d.file, [new File(['# Fine'], 'fine.md')])
    expect(ui.$('dialog [role=alert]')).toBeNull()
  })
})

describe('readSource', () => {
  it('reads Markdown and HTML files with a title from the name', async () => {
    await expect(readSource(new File(['# A'], 'Read Me.markdown'))).resolves.toEqual({
      format: 'markdown',
      text: '# A',
      title: 'Read Me',
    })
    await expect(readSource(new File(['<p>'], 'index.HTM'))).resolves.toEqual({
      format: 'html',
      text: '<p>',
      title: 'index',
    })
  })

  it('refuses other files and sources over the limit', async () => {
    await expect(readSource(new File([''], 'notes.txt'))).rejects.toThrow(
      'Choose a Markdown (.md) or HTML (.html) file.',
    )
    await expect(readSource(new File([''], 'README'))).rejects.toThrow('Choose a Markdown')
    const big = 'That file is larger than ' + bytes(SITE_LIMIT) + '.'
    await expect(readSource(new File(['x'.repeat(SITE_LIMIT + 1)], 'a.md'))).rejects.toThrow(big)
    // A file can decode to more UTF-8 than its size: each invalid byte becomes a 3-byte U+FFFD.
    const invalid = new Uint8Array(Math.ceil(SITE_LIMIT / 3) + 1).fill(0xff)
    await expect(readSource(new File([invalid], 'a.md'))).rejects.toThrow(big)
    await expect(readSource(new File(['x'.repeat(SITE_LIMIT)], 'a.md'))).resolves.toMatchObject({
      format: 'markdown',
    })
  })
})

describe('siteStatus', () => {
  it('labels drafts, live sites and live sites with unpublished changes', () => {
    expect(siteStatus({ live: null, changed: true })).toEqual({ label: 'Draft', tone: '' })
    expect(siteStatus({ live: 1, changed: false })).toEqual({ label: 'Live · v1', tone: 'ok' })
    expect(siteStatus({ live: 4, changed: true })).toEqual({
      label: 'Live · v4 · Unpublished changes',
      tone: 'warn',
    })
  })
})
