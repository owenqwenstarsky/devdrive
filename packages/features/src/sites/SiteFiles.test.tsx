// @vitest-environment jsdom
// A files site's page: pushing a folder or an archive, the terminal command, browsing files, versions
// and publishing.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SiteDetail, SiteSummary } from '../../../contracts/src/client'
import { FILE_LIMIT } from '../../../sites/src/rules'
import { fakeApi, mount, polyfillDialog, state, type Call } from '../dom.test-utils'
import { SiteEditor } from './SiteEditor'
import { listing, packFolder } from './SiteFiles'

let ui: ReturnType<typeof mount>
let restoreDialog: () => void
let api: ReturnType<typeof fakeApi>
let answers: Record<string, unknown>
let pushed: unknown
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})
const [D1, D2] = ['1'.repeat(64), '2'.repeat(64)]
const summary = (over: Partial<SiteSummary> = {}): SiteSummary => ({
  id: 's1',
  title: 'My app',
  slug: 'app',
  format: 'files',
  live: 1,
  changed: true,
  address: 'https://sites.test/me/app',
  bytes: 30,
  created: '2026-01-01T00:00:00Z',
  edited: '2026-01-02T00:00:00Z',
  digest: D1,
  level: 3,
  ...over,
})
const detail = (over: Partial<SiteDetail> = {}): SiteDetail => ({
  ...summary(),
  draft: '',
  versions: 2,
  ...over,
})
const FILES = [
  { path: '_next/static/a.js', size: 10 },
  { path: '_next/static/b.css', size: 5 },
  { path: 'index.html', size: 15 },
]

beforeEach(() => {
  ui = mount()
  restoreDialog = polyfillDialog()
  failures.length = 0
  answers = { get: detail(), files: { number: 2, files: FILES } }
  pushed = { site: summary({ digest: D2 }), version: 3, created: true, files: 1, notes: [] }
  api = fakeApi((call: Call) => {
    const out = call.body?.op ? answers[call.body.op] : pushed
    return typeof out === 'function' ? out(call) : (out ?? { ok: true })
  })
})
afterEach(async () => {
  await ui.unmount()
  restoreDialog()
  vi.unstubAllGlobals()
})
async function open(site = detail()) {
  answers.get = site
  await ui.render(
    <SiteEditor
      s={{ ...state(), sites: { url: 'https://sites.test', enabled: true, files: true } }}
      go={vi.fn()}
      parts={['sites', 's1']}
      refresh={vi.fn(async () => {})}
      run={run}
      share={vi.fn()}
      id="s1"
    />,
  )
}
const inFolder = (path: string, content = 'x') => {
  const file = new File([content], path.split('/').pop()!)
  Object.defineProperty(file, 'webkitRelativePath', { value: path })
  return file
}
const choose = (label: string, files: File[]) =>
  act(async () => {
    const input = ui.$<HTMLInputElement>(`input[aria-label="${label}"]`)!
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
const rows = () => ui.$$('.site-file > span').map((x) => x.textContent)
const uploads = () => api.calls.filter((c) => c.url.startsWith('/api/v1/sites/'))
const notice = () => ui.$('.notice span')?.textContent ?? null
const ops = () => api.posts().map((b) => b?.op)

describe('packing a folder', () => {
  it('drops the folder’s own name, clutter and secrets', async () => {
    const { body, left } = packFolder([
      inFolder('out/index.html', 'hello'),
      inFolder('out/.DS_Store'),
      inFolder('out/.env'),
    ])
    expect(left).toBe(1)
    // One header, one block of content and the end.
    expect(body.size).toBe(512 * 4)
  })
  it('explains what can’t be uploaded', () => {
    expect(() => packFolder([inFolder('out/.git/HEAD')])).toThrow('no files to upload')
    const big = inFolder('out/film.mp4')
    Object.defineProperty(big, 'size', { value: FILE_LIMIT + 1 })
    expect(() => packFolder([big])).toThrow('film.mp4 is larger than')
    expect(() => packFolder(Array.from({ length: 10001 }, (_, i) => inFolder('p/src/' + i)))).toThrow(
      '10,001 files',
    )
    expect(() => packFolder([inFolder('out/a\\b')])).toThrow('can’t store')
  })
})

it('groups files by folder', () => {
  expect(listing(FILES, '')).toEqual({
    folders: [{ name: '_next', count: 2, size: 15 }],
    files: [{ name: 'index.html', path: 'index.html', size: 15 }],
  })
})

describe('the page', () => {
  it('shows the newest version’s files, not an editor', async () => {
    await open()
    expect(ui.$('textarea')).toBeNull()
    expect(ui.$('iframe')).toBeNull()
    expect(ui.byText('Download source')).toBeUndefined()
    expect(rows()).toEqual(['_next', 'index.html'])
    await ui.click(ui.byText('_next', '.site-file'))
    await ui.click(ui.byText('static', '.site-file'))
    expect(rows()).toEqual(['Up one folder', 'a.js', 'b.css'])
    await ui.click(ui.byText('Up one folder'))
    expect(rows()).toEqual(['Up one folder', 'static'])
    await ui.click(ui.byText('Version 2'))
    expect(rows()).toEqual(['_next', 'index.html'])
    expect(ui.byText('Download all', 'a')!.getAttribute('href')).toBe('/api/v1/download/s1?site=1&v=2')
    expect(ui.$('.site-files')!.textContent).toContain("basePath: '/me/app'")
  })
  it('opens text files and offers others as downloads', async () => {
    answers.file = { number: 2, path: 'index.html', size: 15, type: 'text/html', text: '<h1>Hi</h1>' }
    await open()
    await ui.click(ui.byText('index.html', '.site-file'))
    expect(ui.$('dialog pre')!.textContent).toBe('<h1>Hi</h1>')
    expect(ui.byText('Download', 'dialog a')!.getAttribute('href')).toContain('path=index.html')
    await ui.click(ui.$('dialog button'))
    answers.file = { number: 2, path: 'index.html', size: 15, type: 'x', text: null }
    await ui.click(ui.byText('index.html', '.site-file'))
    expect(ui.$('dialog')!.textContent).toContain('can’t be shown as text')
  })
  it('is read-only for viewers', async () => {
    await open(detail({ level: 1 }))
    expect(ui.byText('Upload folder')).toBeUndefined()
    expect(ui.byText('Publish')).toBeUndefined()
    expect(rows()).toEqual(['_next', 'index.html'])
  })
})

describe('pushing', () => {
  it('uploads a folder, then shows the new version', async () => {
    answers.files = { number: null, files: [] }
    await open(detail({ live: null, digest: '', changed: false, versions: 0 }))
    expect(ui.$('.empty')!.textContent).toContain('Nothing has been pushed yet')
    expect(ui.byText('Publish', '.viewer-head button')).toHaveProperty('disabled', true)
    answers.files = { number: 3, files: [{ path: 'index.html', size: 1 }] }
    await choose('Build folder', [inFolder('out/index.html'), inFolder('out/.env')])
    expect(uploads()).toHaveLength(1)
    expect(uploads()[0]).toMatchObject({ url: '/api/v1/sites/s1?publish=0', method: 'POST' })
    expect(uploads()[0].init!.body).toBeInstanceOf(Blob)
    expect(notice()).toBe('Pushed version 3')
    expect(rows()).toEqual(['index.html'])
    expect(ui.$('.callout')!.textContent).toContain('Left out 1 file ')
  })
  it('uploads an archive as it is, published at once when asked, and shows the notes', async () => {
    await open()
    await ui.click(ui.$('.site-files input[type=checkbox]'))
    pushed = {
      site: summary({ live: 3, changed: false, digest: D2 }),
      version: 3,
      created: true,
      files: 1,
      notes: ['index.html loads /x.js from outside'],
    }
    const zip = new File(['PK'], 'build.zip')
    await choose('Build archive', [zip])
    expect(uploads()[0].url).toBe('/api/v1/sites/s1?publish=1')
    expect(uploads()[0].init!.body).toBe(zip)
    expect(notice()).toBe('Published version 3')
    expect(ui.$('.callout')!.textContent).toContain('index.html loads /x.js from outside')
  })
  it('says when nothing changed, and why a push failed', async () => {
    await open()
    pushed = { site: summary(), version: 2, created: false, files: 3, notes: [] }
    await choose('Build folder', [inFolder('out/index.html')])
    expect(notice()).toBe('These files are the same as version 2')
    pushed = () => Response.json({ error: 'Quota exceeded', code: 'quota' }, { status: 409 })
    await choose('Build folder', [inFolder('out/index.html')])
    expect(ui.$('.site-files [role=alert]')!.textContent).toBe('Quota exceeded')
    await choose('Build folder', [inFolder('out/.env')])
    expect(ui.$('.site-files [role=alert]')!.textContent).toBe('That folder has no files to upload.')
    expect(uploads()).toHaveLength(2)
  })
  it('makes a command for a terminal', async () => {
    answers.upload = { command: 'tar | curl', url: 'u', token: 't', expires: '' }
    await open()
    await ui.click(ui.byText('Use a terminal'))
    await ui.type(ui.$<HTMLInputElement>('dialog input[name=folder]'), 'dist')
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(api.posts().at(-1)).toEqual({ op: 'upload', id: 's1', folder: 'dist', publish: false })
    expect(ui.$('dialog code')!.textContent).toBe('tar | curl')
    await ui.click(ui.byText('Done'))
    expect(ui.$('dialog')).toBeNull()
  })
})

describe('publishing and versions', () => {
  it('publishes the newest version it shows', async () => {
    answers.publish = summary({ live: 2, changed: false })
    await open()
    await ui.click(ui.byText('Publish', '.viewer-head button'))
    expect(api.posts().at(-1)).toEqual({ op: 'publish', id: 's1', base: D1 })
    expect(ops()).not.toContain('save')
    expect(notice()).toBe('Published version 2')
  })
  it('shows a version pushed meanwhile instead of publishing it unseen', async () => {
    answers.publish = () =>
      Response.json({ error: 'changed', code: 'stale_draft', details: { digest: D2 } }, { status: 409 })
    await open()
    answers.get = detail({ digest: D2 })
    answers.files = { number: 3, files: [{ path: 'new.html', size: 1 }] }
    await ui.click(ui.byText('Publish', '.viewer-head button'))
    expect(notice()).toContain('A new version was pushed meanwhile')
    expect(ui.$('.site-conflict')).toBeNull()
    expect(rows()).toEqual(['new.html'])
    expect(failures).toEqual([])
  })
  it('follows pushes made elsewhere when the window comes back', async () => {
    await open()
    answers.get = detail({ digest: D2, versions: 3 })
    answers.files = { number: 3, files: [{ path: 'new.html', size: 1 }] }
    await act(async () => void window.dispatchEvent(new Event('focus')))
    expect(notice()).toBe('A new version was pushed. Showing its files.')
    expect(rows()).toEqual(['new.html'])
  })
  it('lists files versions with their notes, for download or rollback', async () => {
    const version = { format: 'files', bytes: 9, created: '2026-01-03T00:00:00Z', author: 'me' }
    answers.versions = {
      versions: [
        { ...version, number: 2, live: false, files: 3, message: 'Faster build' },
        { ...version, number: 1, live: true, files: 1, message: '' },
      ],
    }
    answers.rollback = summary({ live: 2, changed: false })
    await open()
    await ui.click(ui.byText('Versions'))
    const dialog = ui.$('dialog')!.textContent
    expect(dialog).toContain('3 files')
    expect(dialog).toContain('1 file ·')
    expect(dialog).toContain('Faster build')
    expect(ui.byText('Copy to draft')).toBeUndefined()
    expect(ui.byText('Download', 'dialog a')!.getAttribute('href')).toContain('v=2')
    await ui.click(ui.byText('Make live'))
    expect(ops()).toContain('rollback')
  })
  it('warns that moving the site breaks its build', async () => {
    await open()
    await ui.click(ui.byText('Settings'))
    await ui.type(ui.$<HTMLInputElement>('dialog input[name=slug]'), 'other')
    expect(ui.$('dialog .callout')!.textContent).toContain('push one made for the new address')
  })
  it('can turn the site back into a page', async () => {
    const last = () => api.posts().findLast((x: any) => x.op === 'settings')
    answers.settings = summary({ digest: D2 })
    await open()
    await ui.click(ui.byText('Settings'))
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(last()).toMatchObject({ op: 'settings', format: 'files' })
    expect(last()).not.toHaveProperty('leaveFiles')
    answers.settings = summary({ format: 'html', digest: D2, bytes: 0 })
    await ui.click(ui.byText('Settings'))
    await ui.change(ui.$<HTMLSelectElement>('dialog select'), 'html')
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(last()).toMatchObject({ format: 'html', leaveFiles: true, base: D2 })
    expect(ui.$('textarea')).not.toBeNull()
  })
})
