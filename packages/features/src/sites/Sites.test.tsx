// @vitest-environment jsdom
// Sites: the unavailable states, the editor route, the new site form (shown in Drive's New dialog)
// and the source reader.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bytes, type SiteSummary, type State } from '../../../contracts/src/client'
import { SITE_LIMIT } from '../../../sites/src/rules'
import { fakeApi, mount, polyfillDialog, state, type Call } from '../dom.test-utils'
import { NewSiteForm, readSource, siteStatus, Sites } from './Sites'

let ui: ReturnType<typeof mount>
let restoreDialog: () => void
let api: ReturnType<typeof fakeApi>
let answers: Record<string, unknown>
const go = vi.fn()
const close = vi.fn()
const created = vi.fn()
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
  answers = {}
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

async function open(s: State, parts = ['sites', 's1']) {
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

describe('new site form', () => {
  async function form(options: { handle?: string; parent?: string | null; files?: boolean } = {}) {
    await ui.render(
      <dialog open>
        <NewSiteForm
          origin={on.url}
          handle={'handle' in options ? options.handle : 'me'}
          parent={options.parent ?? null}
          files={options.files}
          before={<p id="before">Type picker</p>}
          close={close}
          run={run}
          created={created}
        />
      </dialog>,
    )
    return {
      title: ui.$<HTMLInputElement>('dialog input[name=title]')!,
      slug: ui.$<HTMLInputElement>('dialog input[name=slug]')!,
      format: ui.$<HTMLSelectElement>('dialog select[name=format]')!,
      file: ui.$<HTMLInputElement>('dialog input[type=file]')!,
      create: ui.byText('Create site')!,
      address: () => ui.$('dialog label:nth-of-type(4) small.mono')!.textContent,
    }
  }

  it('shows what goes before it, and Cancel closes', async () => {
    await form()
    expect(ui.$('dialog form > #before')!.textContent).toBe('Type picker')
    await ui.click(ui.byText('Cancel'))
    expect(close).toHaveBeenCalled()
  })

  it('suggests the address from the title until one is typed', async () => {
    const d = await form()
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

  it('in someone else’s folder, says the site uses the folder owner’s address', async () => {
    const d = await form({ handle: undefined, parent: 'f1' })
    await ui.type(d.title, 'Notes')
    expect(d.address()).toBe(on.url + '/…/notes')
    expect(ui.$('dialog label:nth-of-type(4)')!.textContent).toContain(
      'This folder’s owner owns sites created here, so the site uses their address.',
    )
  })

  it('rejects an invalid address', async () => {
    const d = await form()
    await ui.type(d.title, 'Notes')
    await ui.type(d.slug, '-notes')
    expect(d.slug.getAttribute('aria-invalid')).toBe('true')
    expect(ui.$('dialog .danger-text')!.textContent).toBe(
      'Use lowercase letters, digits and hyphens, starting with a letter or digit.',
    )
    expect(d.create.disabled).toBe(true)
    // Submitting anyway (Enter) does nothing.
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(api.posts()).toEqual([])
  })

  it('rejects titles with slashes, since the title is the item’s name', async () => {
    const d = await form()
    expect(ui.$('dialog label:nth-of-type(3) small')!.textContent).toBe(
      'Also the site’s name in your files.',
    )
    await ui.type(d.title, 'Q1/Q2')
    expect(d.title.getAttribute('aria-invalid')).toBe('true')
    expect(ui.$('dialog .danger-text')!.textContent).toBe('Titles can’t contain slashes.')
    expect(d.create.disabled).toBe(true)
  })

  it('offers built websites on servers that have them, without a source file', async () => {
    const options = () => [...ui.$<HTMLSelectElement>('dialog select')!.options].map((o) => o.value)
    await form()
    expect(options()).toEqual(['markdown', 'html'])
    const d = await form({ files: true })
    expect(options()).toEqual(['markdown', 'html', 'files'])
    await ui.type(d.title, 'My app')
    await ui.change(d.format, 'files')
    expect(ui.$('dialog input[type=file]')).toBeNull()
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(api.posts()).toEqual([
      { op: 'create', title: 'My app', slug: 'my-app', format: 'files', source: '', parent: null },
    ])
  })

  it('creates a site in the folder it was given', async () => {
    let release!: () => void
    answers.create = (call: Call) =>
      new Promise<void>((r) => (release = r)).then(() => ({
        ...summary({ id: 'new', title: call.body.title }),
        draft: '',
        versions: 0,
      }))
    const d = await form({ parent: 'f1' })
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
      parent: 'f1',
    })
    expect(created).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'new' }))
    expect(ui.byText('Create site')!.disabled).toBe(false)
  })

  it('re-enables Create after a failed create', async () => {
    answers.create = () => Response.json({ error: 'That address is taken' }, { status: 409 })
    const d = await form()
    await ui.type(d.title, 'Notes')
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(failures).toEqual(['That address is taken'])
    expect(created).not.toHaveBeenCalled()
    expect(ui.byText('Create site')!.disabled).toBe(false)
  })

  it('starts from a Markdown or HTML file, taking its format and name', async () => {
    const d = await form()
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
    const d = await form()
    await pick(d.file, [new File(['# Notes'], 'notes.md')])
    await pick(d.file, [])
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(api.posts().at(-1)).toMatchObject({ op: 'create', title: 'notes', source: '' })
  })

  it('refuses files that are not Markdown or HTML, or are too large', async () => {
    const d = await form()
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
