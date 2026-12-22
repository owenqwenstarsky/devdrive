// @vitest-environment jsdom
// The site editor: loading, autosave, the sandboxed preview, publishing, files, versions and settings.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bytes,
  type SiteDetail,
  type SiteSummary,
  type SiteVersionInfo,
} from '../../../contracts/src/client'
import { when } from '../../../ui/src/Parts'
import { COPY_FAILED } from '../../../ui/src/platform'
import { SANDBOX } from '../../../sites/src/headers'
import { PREVIEW_PATH, PREVIEW_READY, PREVIEW_RENDER } from '../../../sites/src/preview'
import { SITE_LIMIT } from '../../../sites/src/rules'
import { fakeApi, mount, polyfillDialog, state, type Call } from '../dom.test-utils'
import { PREVIEW_DELAY, SAVE_DELAY, SiteEditor } from './SiteEditor'

const mocks = vi.hoisted(() => ({
  copyText: vi.fn(async (_text: string) => true),
  downloadBlob: vi.fn((_blob: Blob, _name: string) => true),
}))
vi.mock('../../../ui/src/platform', async (orig) => ({
  ...(await orig<object>()),
  copyText: mocks.copyText,
  downloadBlob: mocks.downloadBlob,
}))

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

const address = 'https://sites.example.ts.net/me/team-notes'
const summary = (over: Partial<SiteSummary> = {}): SiteSummary => ({
  id: 's1',
  title: 'Team notes',
  slug: 'team-notes',
  format: 'markdown',
  live: null,
  changed: true,
  address,
  bytes: 7,
  created: '2026-01-01T00:00:00Z',
  edited: '2026-01-02T00:00:00Z',
  ...over,
})
const detail = (over: Partial<SiteDetail> = {}): SiteDetail => ({
  ...summary(),
  draft: '# Hello',
  versions: 0,
  ...over,
})
const live = (over: Partial<SiteDetail> = {}) =>
  detail({ live: 2, changed: false, versions: 2, ...over })
const fail =
  (error: string, status = 500) =>
  () =>
    Response.json({ error }, { status })
/** A promise answer that waits for `release`. */
function gate<T>(value: (call: Call) => T) {
  let release!: () => void
  const wait = new Promise<void>((r) => (release = r))
  return {
    answer: (call: Call) => wait.then(() => value(call)),
    release: () => act(async () => release()),
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  ui = mount()
  restoreDialog = polyfillDialog()
  failures.length = 0
  answers = {
    get: detail(),
    save: (call: Call) => summary({ bytes: call.body.source.length }),
  }
  api = fakeApi((call: Call) => {
    const out = answers[call.body?.op]
    return typeof out === 'function' ? out(call) : (out ?? { ok: true })
  })
})
afterEach(async () => {
  await ui.unmount()
  restoreDialog()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const refresh = vi.fn(async () => {})
async function open(site: unknown = detail(), back?: string) {
  answers.get = site
  await ui.render(
    <SiteEditor
      s={state()}
      go={go}
      parts={['sites', 's1']}
      refresh={refresh}
      run={run}
      share={vi.fn()}
      back={back}
      id="s1"
    />,
  )
}
/** Leaves the editor, as navigating to another page does. */
const leave = () => ui.render(<p>Elsewhere</p>)
const tick = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
const source = () => ui.$<HTMLTextAreaElement>('textarea')!
const status = () => ui.$('.site-status > span')!.textContent!.trim()
const notice = () => ui.$('.notice span')?.textContent ?? null
const badge = () => ui.$('.viewer-head .badge')!.textContent
const frame = () => ui.$<HTMLIFrameElement>('iframe')!
/** Sends what the preview frame's page sends when it loads, from `source`; returns the replies it got. */
async function ask(source: Window, data: unknown = { type: PREVIEW_READY }) {
  const post = vi.spyOn(source, 'postMessage').mockImplementation(() => {})
  await act(async () => void window.dispatchEvent(new MessageEvent('message', { data, source })))
  const calls = post.mock.calls.slice()
  post.mockRestore()
  return calls
}
/** The rendered draft the current preview frame gets when its page loads. */
async function shown() {
  const calls = await ask(frame().contentWindow!)
  expect(calls).toEqual([[{ type: PREVIEW_RENDER, html: expect.any(String) }, '*']])
  return (calls[0][0] as { html: string }).html
}
const ops = () => api.posts().map((p) => p.op)
const saves = () => api.posts().filter((p) => p.op === 'save')
const tool = (text: string) => ui.byText(text)!
const pick = (files: File[]) =>
  act(async () => {
    const input = ui.$<HTMLInputElement>('input[aria-label="Replacement file"]')!
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })

describe('loading', () => {
  it('shows the site, its status and a sandboxed preview of the rendered draft', async () => {
    await open()
    expect(api.posts()).toEqual([{ op: 'get', id: 's1' }])
    expect(ui.$('h1')!.textContent).toBe('Team notes')
    expect(ui.$('.title-block small')!.textContent).toBe(address + ' · Markdown')
    expect(badge()).toBe('Draft')
    expect(source().value).toBe('# Hello')
    expect(source().placeholder).toBe(
      '# Hello\n\nWrite your page in Markdown. You can add HTML, and CSS in a <style> block.',
    )
    expect(ui.$('.sr-only')!.textContent).toBe('Markdown source')
    expect(frame().getAttribute('sandbox')).toBe(SANDBOX.join(' '))
    expect(frame().getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(frame().getAttribute('src')).toBe(PREVIEW_PATH)
    expect(frame().hasAttribute('srcdoc')).toBe(false)
    expect(await shown()).toContain('<h1>Hello</h1>')
    expect(await shown()).toContain('<title>Team notes</title>')
    expect(status()).toBe('Draft saved')
    expect(ui.$('.site-status .muted')!.textContent).toBe(
      bytes(7) + ' of ' + bytes(SITE_LIMIT) + ' · Edited ' + when(detail().edited),
    )
    // A draft that was never published has no versions, link or Unpublish.
    expect(tool('Versions').disabled).toBe(true)
    expect(tool('Publish').disabled).toBe(false)
    expect(ui.$('.viewer-head a')).toBeNull()
    expect(ui.byText('Copy link')).toBeUndefined()
    expect(ui.byText('Unpublish')).toBeUndefined()
    expect(ui.byText('View only', '.badge')).toBeUndefined()
    // Back returns to All files, or to the folder the site was opened from.
    await ui.click(ui.$('[aria-label="Back"]'))
    expect(go).toHaveBeenLastCalledWith('/files')
    await open(detail(), '/files/f1')
    await ui.click(ui.$('[aria-label="Back"]'))
    expect(go).toHaveBeenLastCalledWith('/files/f1')
  })

  it('shows a loading state until the site arrives', async () => {
    const g = gate(() => detail())
    await open(g.answer)
    expect(ui.$('main [role=status]')!.textContent).toBe('Loading…')
    expect(ui.$('iframe')).toBeNull()
    await g.release()
    expect(ui.$('h1')!.textContent).toBe('Team notes')
  })

  it('says when the site is missing or someone else’s', async () => {
    await open(fail('Not found', 404))
    expect(ui.$('.empty h2')!.textContent).toBe('This site isn’t available')
    expect(failures).toEqual([])
    expect(ui.$('.empty p')!.textContent).toBe(
      'It may have been moved to trash or deleted, or you no longer have access.',
    )
    await ui.click(ui.byText('Back to all files'))
    expect(go).toHaveBeenLastCalledWith('/files')
  })

  it('hands other load failures to run', async () => {
    await open(fail('Server unavailable', 503))
    expect(failures).toEqual(['Server unavailable'])
    expect(ui.$('main [role=status]')!.textContent).toBe('Loading…')
  })

  it('shows HTML sites as they are, re-rendering an empty preview right away', async () => {
    await open(detail({ format: 'html', draft: '' }))
    expect(ui.$('.title-block small')!.textContent).toBe(address + ' · HTML')
    expect(source().placeholder).toContain('<!doctype html>')
    expect(await shown()).toBe('')
    await ui.type(source(), '<p>Hi</p>')
    expect(await shown()).toBe('<p>Hi</p>')
  })

  it('sends the rendered draft only to the preview frame’s page, each time it asks', async () => {
    await open()
    const first = frame()
    // Anything else on the page, and other messages from the frame, get nothing.
    expect(await ask(window)).toEqual([])
    expect(await ask(first.contentWindow!, { type: 'other' })).toEqual([])
    expect(await ask(first.contentWindow!, 'ready')).toEqual([])
    // A reload inside the frame asks again and gets the draft again.
    expect(await shown()).toContain('<h1>Hello</h1>')
    expect(await shown()).toContain('<h1>Hello</h1>')
    // Each re-render loads a new frame (no history entries); the old one is gone.
    await ui.type(source(), '# Bye')
    await tick(PREVIEW_DELAY)
    expect(frame()).not.toBe(first)
    expect(first.isConnected).toBe(false)
    expect(frame().getAttribute('src')).toBe(PREVIEW_PATH)
    expect(await shown()).toContain('<h1>Bye</h1>')
  })
})

describe('autosave', () => {
  it('saves after a pause in typing and re-renders the preview after a shorter pause', async () => {
    await open()
    await ui.type(source(), '# Hello there')
    expect(status()).toBe('Unsaved changes')
    expect(await shown()).toContain('<h1>Hello</h1>')
    await tick(PREVIEW_DELAY - 1)
    expect(await shown()).toContain('<h1>Hello</h1>')
    await tick(1)
    expect(await shown()).toContain('<h1>Hello there</h1>')
    // Typing again restarts the save delay.
    await tick(SAVE_DELAY - PREVIEW_DELAY - 1)
    await ui.type(source(), '# Hello there!')
    await tick(SAVE_DELAY - 1)
    expect(saves()).toEqual([])
    await tick(1)
    expect(saves()).toEqual([{ op: 'save', id: 's1', source: '# Hello there!' }])
    expect(status()).toBe('Draft saved')
    expect(ui.$('.site-status .muted')!.textContent).toMatch(/^14 B of /)
    // Nothing more is sent while the draft is unchanged.
    await tick(SAVE_DELAY * 3)
    expect(saves()).toHaveLength(1)
  })

  it('runs saves one at a time and keeps later typing unsaved', async () => {
    const first = gate((call) => summary({ bytes: call.body.source.length }))
    answers.save = first.answer
    await open()
    await ui.type(source(), 'a')
    await tick(SAVE_DELAY)
    expect(status()).toBe('Saving…')
    await ui.type(source(), 'ab')
    expect(status()).toBe('Unsaved changes')
    await tick(SAVE_DELAY)
    // The second save waits for the first.
    expect(saves().map((p) => p.source)).toEqual(['a'])
    answers.save = (call: Call) => summary({ bytes: call.body.source.length })
    await first.release()
    await ui.flush()
    expect(saves().map((p) => p.source)).toEqual(['a', 'ab'])
    expect(status()).toBe('Draft saved')
  })

  it('marks the draft unsaved when typing continues during a save', async () => {
    const first = gate((call) => summary({ bytes: call.body.source.length }))
    answers.save = first.answer
    await open()
    await ui.type(source(), 'a')
    await tick(SAVE_DELAY)
    await ui.type(source(), 'ab')
    await first.release()
    expect(status()).toBe('Unsaved changes')
    await tick(SAVE_DELAY)
    expect(saves().map((p) => p.source)).toEqual(['a', 'ab'])
    expect(status()).toBe('Draft saved')
  })

  it('reports a failed save and saves again on request', async () => {
    answers.save = fail('Disk full')
    await open()
    await ui.type(source(), '# Changed')
    await tick(SAVE_DELAY)
    expect(status()).toBe('Couldn’t save the draft: Disk full Try again')
    // Autosave failures stay in the status line rather than going to run.
    expect(failures).toEqual([])
    answers.save = fail('Still full')
    await ui.click(ui.byText('Try again'))
    expect(status()).toBe('Couldn’t save the draft: Still full Try again')
    expect(failures).toEqual([])
    answers.save = () => summary()
    await ui.click(ui.byText('Try again'))
    expect(saves()).toHaveLength(3)
    expect(status()).toBe('Draft saved')
  })

  it('typing back to the saved text needs no save', async () => {
    await open()
    await ui.type(source(), '# Hello!')
    expect(status()).toBe('Unsaved changes')
    await ui.type(source(), '# Hello')
    expect(status()).toBe('Draft saved')
    await tick(SAVE_DELAY * 2)
    expect(saves()).toEqual([])
  })

  it('clears a failed save when the draft goes back to the saved text', async () => {
    answers.save = fail('Disk full')
    await open()
    await ui.type(source(), '# Changed')
    await tick(SAVE_DELAY)
    expect(status()).toBe('Couldn’t save the draft: Disk full Try again')
    await ui.type(source(), '# Hello')
    expect(status()).toBe('Draft saved')
    expect(saves()).toHaveLength(1)
  })

  it('saves the old text again when typing returns to it during a save', async () => {
    const first = gate((call) => summary({ bytes: call.body.source.length }))
    answers.save = first.answer
    await open()
    await ui.type(source(), '# Changed')
    await tick(SAVE_DELAY)
    await ui.type(source(), '# Hello')
    // The save in flight still has to finish.
    expect(status()).toBe('Saving…')
    answers.save = (call: Call) => summary({ bytes: call.body.source.length })
    await first.release()
    expect(status()).toBe('Unsaved changes')
    await tick(SAVE_DELAY)
    expect(saves().map((p) => p.source)).toEqual(['# Changed', '# Hello'])
    expect(status()).toBe('Draft saved')
  })

  it('warns about drafts over the size limit and never saves them', async () => {
    await open(detail({ format: 'html', draft: '<p>' }))
    const big = 'a'.repeat(SITE_LIMIT + 1)
    await ui.type(source(), big)
    expect(source().getAttribute('aria-invalid')).toBe('true')
    expect(status()).toBe(
      bytes(SITE_LIMIT + 1) +
        ' is over the ' +
        bytes(SITE_LIMIT) +
        ' limit. Shorten the page to save it.',
    )
    expect(tool('Publish').disabled).toBe(true)
    await tick(SAVE_DELAY)
    // Settings flush the draft first, but an oversized draft is skipped.
    await ui.click(tool('Settings'))
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(ops()).toEqual(['get', 'settings'])
    await leave()
    expect(saves()).toEqual([])
  })

  it('saves unsaved typing when leaving, and warns before the page unloads', async () => {
    await open()
    const unload = () => {
      const e = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(e)
      return e.defaultPrevented
    }
    expect(unload()).toBe(false)
    await ui.type(source(), '# Unsaved')
    expect(unload()).toBe(true)
    await leave()
    expect(saves()).toEqual([{ op: 'save', id: 's1', source: '# Unsaved' }])
    // The listener is gone with the editor.
    expect(unload()).toBe(false)
  })

  it('ignores a failed save when leaving', async () => {
    answers.save = fail('Offline')
    await open()
    await ui.type(source(), '# Unsaved')
    await leave()
    await ui.flush()
    expect(saves()).toHaveLength(1)
    expect(failures).toEqual([])
  })

  it('sends nothing when leaving a saved draft', async () => {
    await open()
    await leave()
    expect(ops()).toEqual(['get'])
  })
})

describe('publishing', () => {
  it('saves pending typing, then publishes and offers the link', async () => {
    const pub = gate(() => summary({ live: 1, changed: false }))
    answers.publish = pub.answer
    await open()
    await ui.type(source(), '# Ready')
    await ui.click(tool('Publish'))
    expect(tool('Publish').disabled).toBe(true)
    expect(tool('Move to trash').disabled).toBe(true)
    expect(tool('Replace from file').disabled).toBe(true)
    await pub.release()
    expect(api.posts().slice(1)).toEqual([
      { op: 'save', id: 's1', source: '# Ready' },
      { op: 'publish', id: 's1' },
    ])
    expect(badge()).toBe('Live · v1')
    expect(notice()).toBe('Published version 1')
    expect(tool('Versions').disabled).toBe(false)
    expect(ui.$('.viewer-head a')!.getAttribute('href')).toBe(address)
    expect(ui.byText('Unpublish')).not.toBeUndefined()
    // Nothing new to publish until the draft changes.
    expect(tool('Publish').disabled).toBe(true)
    await tick(SAVE_DELAY)
    expect(saves()).toHaveLength(1)
    await ui.type(source(), '# Ready!')
    expect(tool('Publish').disabled).toBe(false)
    // The notice goes away on its own.
    await tick(8000)
    expect(notice()).toBeNull()
  })

  it('offers Publish for a live site with unpublished changes', async () => {
    await open(live({ changed: true }))
    expect(badge()).toBe('Live · v2 · Unpublished changes')
    expect(tool('Publish').disabled).toBe(false)
  })

  it('does not publish when the pending save fails', async () => {
    answers.save = fail('Disk full')
    await open()
    await ui.type(source(), '# Ready')
    await ui.click(tool('Publish'))
    expect(ops()).toEqual(['get', 'save'])
    expect(failures).toEqual(['Disk full'])
    expect(status()).toMatch(/^Couldn’t save the draft: Disk full/)
    expect(tool('Publish').disabled).toBe(false)
  })

  it('copies the link and says when copying failed', async () => {
    await open(live())
    await ui.click(tool('Copy link'))
    expect(mocks.copyText).toHaveBeenCalledWith(address)
    expect(notice()).toBe('Link copied')
    mocks.copyText.mockResolvedValueOnce(false)
    await ui.click(tool('Copy link'))
    expect(notice()).toBe(COPY_FAILED)
    await ui.click(ui.$('.notice [aria-label=Dismiss]'))
    expect(notice()).toBeNull()
  })

  it('unpublishes after confirming', async () => {
    answers.unpublish = summary({ live: null, changed: true })
    await open(live())
    await ui.click(tool('Unpublish'))
    expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Unpublish this site?')
    expect(ui.$('dialog p')!.textContent).toBe(
      address + ' will stop working. The draft and versions are kept, so you can publish again later.',
    )
    await ui.click(ui.byText('Cancel'))
    expect(ui.$('dialog')).toBeNull()
    expect(ops()).toEqual(['get'])
    await ui.click(tool('Unpublish'))
    await ui.click(ui.$('dialog .primary'))
    expect(api.posts().at(-1)).toEqual({ op: 'unpublish', id: 's1' })
    expect(badge()).toBe('Draft')
    expect(notice()).toBe('The site is no longer published')
    expect(ui.byText('Unpublish')).toBeUndefined()
    expect(ui.$('.viewer-head a')).toBeNull()
  })

  it('moves to trash after confirming, saving typing first, then goes back', async () => {
    await open(detail(), '/files/f1')
    await ui.type(source(), '# Kept')
    await ui.click(tool('Move to trash'))
    expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Move this site to trash?')
    expect(ui.$('dialog p')!.textContent).toBe('Items in trash are deleted for good after 30 days.')
    await ui.click(ui.$('dialog .primary.danger'))
    expect(api.posts().slice(1)).toEqual([
      { op: 'save', id: 's1', source: '# Kept' },
      { op: 'trash', id: 's1' },
    ])
    expect(refresh).toHaveBeenCalled()
    expect(go).toHaveBeenLastCalledWith('/files/f1')
    await tick(SAVE_DELAY)
    await leave()
    expect(saves()).toHaveLength(1)
  })

  it('says a published site stops working while it’s in trash', async () => {
    await open(live())
    await ui.click(tool('Move to trash'))
    expect(ui.$('dialog p')!.textContent).toBe(
      address +
        ' stops working until “Team notes” is restored. Items in trash are deleted for good after 30 days.',
    )
  })

  it('stays on the site when moving to trash fails', async () => {
    answers.trash = fail('Forbidden', 403)
    await open()
    await ui.click(tool('Move to trash'))
    await ui.click(ui.$('dialog .primary.danger'))
    expect(failures).toEqual(['Forbidden'])
    expect(go).not.toHaveBeenCalled()
    expect(tool('Move to trash').disabled).toBe(false)
  })
})

describe('access', () => {
  it('people who can view see the draft and versions but nothing to change them', async () => {
    answers.versions = {
      versions: [
        {
          number: 2,
          format: 'markdown',
          bytes: 3,
          created: '2026-01-02T00:00:00Z',
          author: 'me',
          live: true,
        },
        {
          number: 1,
          format: 'markdown',
          bytes: 3,
          created: '2026-01-01T00:00:00Z',
          author: 'me',
          live: false,
        },
      ] satisfies SiteVersionInfo[],
    }
    await open(live({ level: 1 }))
    expect(ui.byText('View only', '.badge')).toBeDefined()
    expect(source().readOnly).toBe(true)
    for (const text of ['Publish', 'Settings', 'Replace from file', 'Unpublish', 'Move to trash'])
      expect(ui.byText(text), text).toBeUndefined()
    expect(ui.byText('Download source')).toBeDefined()
    expect(ui.byText('Copy link')).toBeDefined()
    await ui.click(tool('Versions'))
    expect(ui.byText('View')).toBeDefined()
    expect(ui.byText('Make live')).toBeUndefined()
    expect(ui.byText('Copy to draft')).toBeUndefined()
  })

  it('editors change and publish, and only the owner moves the site to trash', async () => {
    await open(live({ level: 2, changed: true }))
    expect(source().readOnly).toBe(false)
    expect(tool('Publish').disabled).toBe(false)
    expect(ui.byText('Settings')).toBeDefined()
    expect(ui.byText('Unpublish')).toBeDefined()
    expect(ui.byText('Move to trash')).toBeUndefined()
    expect(ui.byText('View only', '.badge')).toBeUndefined()
  })
})

describe('files', () => {
  it('downloads the draft as Markdown or HTML', async () => {
    await open()
    await ui.type(source(), '# Edited')
    await ui.click(tool('Download source'))
    const [blob, name] = mocks.downloadBlob.mock.calls[0]
    expect(name).toBe('team-notes.md')
    expect(blob.type).toBe('text/markdown')
    expect(await blob.text()).toBe('# Edited')
    await leave()
    await open(detail({ format: 'html', draft: '<p>' }))
    await ui.click(tool('Download source'))
    expect(mocks.downloadBlob.mock.calls[1][0].type).toBe('text/html')
    expect(mocks.downloadBlob.mock.calls[1][1]).toBe('team-notes.html')
  })

  it('opens the file picker from Replace from file', async () => {
    await open()
    const input = ui.$<HTMLInputElement>('input[aria-label="Replacement file"]')!
    const click = vi.spyOn(input, 'click').mockImplementation(() => {})
    await ui.click(tool('Replace from file'))
    expect(click).toHaveBeenCalled()
    expect(input.hidden).toBe(true)
  })

  it('replaces the draft from a file of the same format', async () => {
    await open()
    await pick([new File(['# From file'], 'notes.md')])
    expect(source().value).toBe('# From file')
    expect(notice()).toBe('Replaced the draft with notes.md. Publish to make it live.')
    expect(status()).toBe('Unsaved changes')
    expect(ops()).toEqual(['get'])
    expect(ui.$<HTMLInputElement>('input[aria-label="Replacement file"]')!.value).toBe('')
    await tick(SAVE_DELAY)
    expect(saves()).toEqual([{ op: 'save', id: 's1', source: '# From file' }])
  })

  it('saves pending typing and switches format for a file of the other format', async () => {
    answers.settings = summary({ format: 'html' })
    await open()
    await ui.type(source(), '# Typed')
    await pick([new File(['<p>From file</p>'], 'page.html')])
    expect(api.posts().slice(1)).toEqual([
      { op: 'save', id: 's1', source: '# Typed' },
      { op: 'settings', id: 's1', format: 'html' },
    ])
    expect(ui.$('.title-block small')!.textContent).toBe(address + ' · HTML')
    expect(source().value).toBe('<p>From file</p>')
    await tick(PREVIEW_DELAY)
    expect(await shown()).toBe('<p>From file</p>')
  })

  it('refuses other files and ignores an empty choice', async () => {
    await open()
    await pick([new File(['x'], 'photo.png')])
    expect(failures).toEqual(['Choose a Markdown (.md) or HTML (.html) file.'])
    expect(source().value).toBe('# Hello')
    await pick([])
    expect(failures).toHaveLength(1)
    expect(ops()).toEqual(['get'])
  })
})

describe('versions', () => {
  const versions = (): SiteVersionInfo[] => [
    {
      number: 2,
      format: 'markdown',
      bytes: 7,
      created: '2026-01-03T00:00:00Z',
      author: 'me',
      live: true,
    },
    { number: 1, format: 'html', bytes: 3, created: '2026-01-02T00:00:00Z', author: '', live: false },
  ]
  beforeEach(() => {
    answers.versions = () => ({ versions: versions() })
    answers.version = (call: Call) => ({ number: call.body.number, format: 'html', source: '<p>v1</p>' })
    answers.restore = (call: Call) =>
      detail({ live: 2, versions: 2, draft: '<p>v' + call.body.number + '</p>', format: 'html' })
  })

  it('lists versions, loading first', async () => {
    const g = gate(() => ({ versions: versions() }))
    answers.versions = g.answer
    await open(live())
    await ui.click(tool('Versions'))
    expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Versions')
    expect(ui.$('dialog')!.className).toBe('wide')
    expect(ui.$('dialog [role=status]')!.textContent).toBe('Loading…')
    await g.release()
    const rows = ui.$$('dialog .rows > div')
    expect(rows.map((r) => r.querySelector('.main span')!.textContent)).toEqual([
      'Version 2',
      'Version 1',
    ])
    expect(rows[0].querySelector('small')!.textContent).toBe(
      when('2026-01-03T00:00:00Z') + ' · Markdown · ' + bytes(7) + ' · me',
    )
    expect(rows[1].querySelector('small')!.textContent).toBe(
      when('2026-01-02T00:00:00Z') + ' · HTML · ' + bytes(3),
    )
    expect(rows.map((r) => r.querySelector('.badge')?.textContent ?? null)).toEqual(['Live', null])
    expect(rows.map((r) => [...r.querySelectorAll('button')].map((b) => b.textContent))).toEqual([
      ['View', 'Copy to draft'],
      ['View', 'Make live', 'Copy to draft'],
    ])
    await ui.click(ui.$('dialog [aria-label=Close]'))
    expect(ui.$('dialog')).toBeNull()
  })

  it('makes an earlier version live and reloads the list', async () => {
    answers.rollback = summary({ live: 1, changed: true })
    await open(live())
    await ui.click(tool('Versions'))
    await ui.click(ui.byText('Make live'))
    expect(api.posts().slice(-2)).toEqual([
      { op: 'rollback', id: 's1', number: 1 },
      { op: 'versions', id: 's1' },
    ])
    expect(badge()).toBe('Live · v1 · Unpublished changes')
    expect(ui.$('dialog')).not.toBeNull()
  })

  it('views a version and copies it into the draft', async () => {
    await open(live())
    await ui.type(source(), '# Typed')
    await ui.click(tool('Versions'))
    await ui.click(ui.$$('dialog .rows > div')[1].querySelector('button'))
    expect(api.posts().at(-1)).toEqual({ op: 'version', id: 's1', number: 1 })
    expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Version 1')
    expect(ui.$('dialog pre')!.textContent).toBe('<p>v1</p>')
    await ui.click(ui.byText('Back to versions'))
    expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Versions')
    await ui.click(ui.$$('dialog .rows > div')[1].querySelector('button'))
    await ui.click(ui.$('dialog .dialog-actions .primary'))
    // Pending typing is saved first, so it stays in the history of drafts.
    expect(api.posts().slice(-2)).toEqual([
      { op: 'save', id: 's1', source: '# Typed' },
      { op: 'restore', id: 's1', number: 1 },
    ])
    expect(ui.$('dialog')).toBeNull()
    expect(source().value).toBe('<p>v1</p>')
    expect(ui.$('.title-block small')!.textContent).toBe(address + ' · HTML')
    expect(status()).toBe('Draft saved')
    expect(notice()).toBe('Copied the version into the draft')
    await tick(SAVE_DELAY)
    expect(saves()).toHaveLength(1)
  })

  it('copies a version straight from the list, even when the pending save fails', async () => {
    answers.save = fail('Disk full')
    await open(live())
    await ui.type(source(), '# Typed')
    await ui.click(tool('Versions'))
    await ui.click(ui.$$('dialog .rows > div')[0].querySelectorAll('button')[1])
    expect(api.posts().at(-1)).toEqual({ op: 'restore', id: 's1', number: 2 })
    expect(failures).toEqual([])
    expect(source().value).toBe('<p>v2</p>')
    expect(status()).toBe('Draft saved')
  })
})

describe('settings', () => {
  const field = (name: string) => ui.$<HTMLInputElement>(`dialog [name=${name}]`)!
  const preview = () => ui.$('dialog label:nth-of-type(2) small.mono')!.textContent

  it('warns before moving a published site and checks the address', async () => {
    await open(live())
    await ui.click(tool('Settings'))
    expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Site settings')
    expect(field('title').value).toBe('Team notes')
    expect(field('slug').value).toBe('team-notes')
    expect(field('format').value).toBe('markdown')
    expect(ui.$('dialog label small')!.textContent).toBe(
      'Also the site’s name in your files. Shown as the page title in the browser tab.',
    )
    expect(preview()).toBe(address)
    expect(ui.$('dialog [role=alert]')).toBeNull()
    await ui.type(field('slug'), 'New-Notes')
    expect(field('slug').value).toBe('new-notes')
    expect(preview()).toBe('https://sites.example.ts.net/me/new-notes')
    expect(ui.$('dialog [role=alert] strong')!.textContent).toBe('The published site moves right away.')
    await ui.type(field('slug'), 'bad slug')
    expect(field('slug').getAttribute('aria-invalid')).toBe('true')
    expect(ui.$('dialog .danger-text')!.textContent).toBe(
      'Use lowercase letters, digits and hyphens, starting with a letter or digit.',
    )
    expect(ui.byText('Save')!.disabled).toBe(true)
    await ui.type(field('slug'), '')
    expect(preview()).toBe('https://sites.example.ts.net/me/…')
    await ui.type(field('slug'), 'team-notes')
    expect(ui.$('dialog [role=alert]')).toBeNull()
    expect(ui.$('dialog .danger-text')).toBeNull()
    await ui.click(ui.byText('Cancel'))
    expect(ui.$('dialog')).toBeNull()
    expect(ops()).toEqual(['get'])
  })

  it('does not warn when the site isn’t published', async () => {
    await open(detail({ format: 'html' }))
    await ui.click(tool('Settings'))
    expect(ui.$('dialog label small')!.textContent).toBe('Also the site’s name in your files.')
    await ui.type(field('slug'), 'elsewhere')
    expect(ui.$('dialog [role=alert]')).toBeNull()
  })

  it('refuses titles with slashes, since the title is the item’s name', async () => {
    await open()
    await ui.click(tool('Settings'))
    await ui.type(field('title'), 'a/b')
    expect(field('title').getAttribute('aria-invalid')).toBe('true')
    expect(ui.$('dialog .danger-text')!.textContent).toBe('Titles can’t contain slashes.')
    expect(ui.byText('Save')!.disabled).toBe(true)
  })

  it('saves pending typing, then the settings', async () => {
    const g = gate(() => summary({ title: 'New title', slug: 'new-notes', format: 'html' }))
    answers.settings = g.answer
    await open(live())
    await ui.type(source(), '<p>Typed</p>')
    await ui.click(tool('Settings'))
    await ui.type(field('title'), '  New title ')
    await ui.type(field('slug'), 'new-notes')
    await ui.change(ui.$<HTMLSelectElement>('dialog select[name=format]'), 'html')
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(ui.byText('Saving…')!.disabled).toBe(true)
    await g.release()
    expect(api.posts().slice(1)).toEqual([
      { op: 'save', id: 's1', source: '<p>Typed</p>' },
      { op: 'settings', id: 's1', title: 'New title', slug: 'new-notes', format: 'html' },
    ])
    expect(ui.$('dialog')).toBeNull()
    expect(notice()).toBe('Settings saved')
    expect(ui.$('h1')!.textContent).toBe('New title')
    expect(ui.$('.title-block small')!.textContent).toBe(address + ' · HTML')
    await tick(PREVIEW_DELAY)
    expect(await shown()).toBe('<p>Typed</p>')
  })

  it('keeps the dialog open when saving fails', async () => {
    answers.settings = fail('That address is taken', 409)
    await open(live())
    await ui.click(tool('Settings'))
    await ui.type(field('slug'), 'taken')
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(failures).toEqual(['That address is taken'])
    expect(ui.$('dialog')).not.toBeNull()
    expect(ui.byText('Save')!.disabled).toBe(false)
  })

  it('still saves the settings when the pending draft save fails', async () => {
    answers.save = fail('Disk full')
    answers.settings = summary({ title: 'Renamed' })
    await open(live())
    await ui.type(source(), '# Typed')
    await ui.click(tool('Settings'))
    await ui.type(field('title'), 'Renamed')
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(ops()).toEqual(['get', 'save', 'settings'])
    expect(failures).toEqual([])
    expect(ui.$('h1')!.textContent).toBe('Renamed')
    expect(status()).toMatch(/^Couldn’t save the draft: Disk full/)
  })
})

describe('drafts changed elsewhere', () => {
  const [D1, D2, D3] = ['1', '2', '3'].map((c) => c.repeat(64))
  /** The server's answer when the draft changed since the editor loaded or saved it. */
  const stale = (digest: string) => () =>
    Response.json(
      { error: 'This draft changed since you last loaded it', code: 'stale_draft', details: { digest } },
      { status: 409 },
    )
  const callout = () => ui.$('.site-conflict')
  const focus = async () => {
    await act(async () => void window.dispatchEvent(new Event('focus')))
    await ui.flush()
  }
  /** Opens a site, types, and has the autosave refused as stale. */
  async function conflicted() {
    answers.save = stale(D3)
    await open(detail({ digest: D1 }))
    await ui.type(source(), '# Mine')
    await tick(SAVE_DELAY)
  }

  it('sends the digest of the draft it loaded or last saved', async () => {
    answers.save = (call: Call) => summary({ digest: call.body.source === 'a' ? D2 : D3 })
    await open(detail({ digest: D1 }))
    await ui.type(source(), 'a')
    await tick(SAVE_DELAY)
    await ui.type(source(), 'ab')
    await tick(SAVE_DELAY)
    expect(saves()).toEqual([
      { op: 'save', id: 's1', source: 'a', base: D1 },
      { op: 'save', id: 's1', source: 'ab', base: D2 },
    ])
    // Leaving with unsaved typing saves it, checked the same way.
    await ui.type(source(), 'abc')
    await leave()
    expect(saves().at(-1)).toEqual({ op: 'save', id: 's1', source: 'abc', base: D3 })
  })

  it('stops autosaving and explains when a save is refused', async () => {
    await conflicted()
    expect(callout()!.getAttribute('role')).toBe('alert')
    expect(callout()!.querySelector('strong')!.textContent).toBe(
      'This draft was changed somewhere else, for example by an AI agent.',
    )
    expect(status()).toBe('Not saved: the draft changed somewhere else')
    expect(failures).toEqual([])
    expect(tool('Publish').disabled).toBe(true)
    await ui.type(source(), '# Mine, more')
    await tick(SAVE_DELAY * 3)
    expect(saves()).toHaveLength(1)
    expect(status()).toBe('Not saved: the draft changed somewhere else')
    // Leaving doesn't save over the other changes either.
    await leave()
    expect(saves()).toHaveLength(1)
  })

  it('loads the latest after copying the person’s version to the clipboard', async () => {
    await conflicted()
    answers.get = detail({ draft: '# From an agent', digest: D3 })
    await ui.click(tool('Load the latest'))
    expect(mocks.copyText).toHaveBeenCalledWith('# Mine')
    expect(ops().slice(-1)).toEqual(['get'])
    expect(source().value).toBe('# From an agent')
    expect(callout()).toBeNull()
    expect(status()).toBe('Draft saved')
    expect(notice()).toBe('Loaded the latest draft. Your version was copied to the clipboard.')
    answers.save = (call: Call) => summary({ bytes: call.body.source.length })
    await ui.type(source(), '# From an agent, edited')
    await tick(SAVE_DELAY)
    expect(saves().at(-1)).toEqual({
      op: 'save',
      id: 's1',
      source: '# From an agent, edited',
      base: D3,
    })
  })

  it('downloads the person’s version when it can’t be copied, and replaces nothing when neither works', async () => {
    await conflicted()
    answers.get = detail({ draft: '# From an agent', digest: D3 })
    mocks.copyText.mockResolvedValue(false)
    mocks.downloadBlob.mockReturnValueOnce(false)
    await ui.click(tool('Load the latest'))
    expect(failures).toEqual([
      'Couldn’t keep a copy of your version, so nothing was replaced. Select the text and copy it first.',
    ])
    expect(source().value).toBe('# Mine')
    expect(callout()).not.toBeNull()
    await ui.click(tool('Load the latest'))
    const [blob, name] = mocks.downloadBlob.mock.calls[1]
    expect([name, blob.type, await blob.text()]).toEqual([
      'team-notes-mine.md',
      'text/markdown',
      '# Mine',
    ])
    expect(source().value).toBe('# From an agent')
    expect(notice()).toBe('Loaded the latest draft. Your version was downloaded as a file.')
    mocks.copyText.mockResolvedValue(true)
  })

  it('keeps the callout when the latest can’t be loaded', async () => {
    await conflicted()
    answers.get = fail('Server unavailable', 503)
    await ui.click(tool('Load the latest'))
    expect(failures).toEqual(['Server unavailable'])
    expect(source().value).toBe('# Mine')
    expect(callout()).not.toBeNull()
  })

  it('keeps the person’s version by saving over the server’s', async () => {
    await conflicted()
    answers.save = (call: Call) => summary({ digest: call.body.base === D3 ? D2 : D1 })
    await ui.click(tool('Keep mine'))
    expect(saves().at(-1)).toEqual({ op: 'save', id: 's1', source: '# Mine', base: D3 })
    expect(callout()).toBeNull()
    expect(status()).toBe('Draft saved')
    // Changed yet again in the meantime: the callout comes back.
    await ui.type(source(), '# Mine!')
    answers.save = stale(D1)
    await tick(SAVE_DELAY)
    expect(saves().at(-1)).toMatchObject({ base: D2 })
    expect(callout()).not.toBeNull()
  })

  it('publishes only the draft it holds, and keeping it saves even without typing', async () => {
    answers.publish = stale(D3)
    await open(live({ changed: true, digest: D1 }))
    await ui.click(tool('Publish'))
    expect(api.posts().at(-1)).toEqual({ op: 'publish', id: 's1', base: D1 })
    expect(failures).toEqual([])
    expect(callout()).not.toBeNull()
    // Publishing waits until the person chooses.
    expect(tool('Publish').disabled).toBe(true)
    answers.save = () => summary({ digest: D2 })
    await ui.click(tool('Keep mine'))
    expect(saves()).toEqual([{ op: 'save', id: 's1', source: '# Hello', base: D3 }])
    answers.publish = () => summary({ live: 3, changed: false, digest: D2 })
    await ui.click(tool('Publish'))
    expect(api.posts().at(-1)).toEqual({ op: 'publish', id: 's1', base: D2 })
    expect(notice()).toBe('Published version 3')
  })

  it('stops other actions once the callout shows', async () => {
    await conflicted()
    answers.settings = summary({ format: 'html' })
    await pick([new File(['<p>x</p>'], 'page.html')])
    expect(ops()).not.toContain('settings')
    expect(failures).toEqual([])
    await ui.click(tool('Settings'))
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(ops()).not.toContain('settings')
    expect(ui.$('dialog')).toBeNull()
    expect(failures).toEqual([])
  })

  it('checks settings and switches of format, adopting the new digest', async () => {
    answers.settings = () => summary({ format: 'html', digest: D2 })
    answers.save = () => summary({ format: 'html', digest: D3 })
    await open(detail({ digest: D1 }))
    await pick([new File(['<p>From file</p>'], 'page.html')])
    expect(api.posts().at(-1)).toEqual({ op: 'settings', id: 's1', format: 'html', base: D1 })
    await tick(SAVE_DELAY)
    expect(saves()).toEqual([{ op: 'save', id: 's1', source: '<p>From file</p>', base: D2 }])
    answers.settings = stale(D3)
    await ui.click(tool('Settings'))
    await ui.submit(ui.$<HTMLFormElement>('dialog form'))
    expect(api.posts().at(-1)).toMatchObject({ op: 'settings', base: D3 })
    // The dialog makes way for the callout.
    expect(ui.$('dialog')).toBeNull()
    expect(callout()).not.toBeNull()
    expect(failures).toEqual([])
  })

  it('checks copying a version into the draft', async () => {
    answers.versions = () => ({
      versions: [
        {
          number: 1,
          format: 'markdown',
          bytes: 1,
          created: '2026-01-02T00:00:00Z',
          author: 'me',
          live: true,
        },
      ],
    })
    answers.restore = stale(D3)
    answers.save = () => summary({ digest: D2 })
    await open(live({ digest: D1 }))
    await ui.type(source(), '# Typed')
    await ui.click(tool('Versions'))
    await ui.click(ui.byText('Copy to draft'))
    expect(api.posts().slice(-2)).toEqual([
      { op: 'save', id: 's1', source: '# Typed', base: D1 },
      { op: 'restore', id: 's1', number: 1, base: D2 },
    ])
    // The dialog makes way for the callout, and the person's text stays.
    expect(ui.$('dialog')).toBeNull()
    expect(callout()).not.toBeNull()
    expect(failures).toEqual([])
    expect(source().value).toBe('# Typed')
    answers.restore = () => detail({ draft: 'v1', digest: D1, versions: 1 })
    answers.get = live({ draft: '# Agent', digest: D3 })
    await ui.click(tool('Load the latest'))
    await ui.click(tool('Versions'))
    await ui.click(ui.byText('Copy to draft'))
    expect(api.posts().at(-1)).toEqual({ op: 'restore', id: 's1', number: 1, base: D3 })
    expect(source().value).toBe('v1')
    await ui.type(source(), 'v1!')
    await tick(SAVE_DELAY)
    expect(saves().at(-1)).toEqual({ op: 'save', id: 's1', source: 'v1!', base: D1 })
  })

  it('shows changes made elsewhere when the window regains focus with nothing unsaved', async () => {
    await open(detail({ digest: D1 }))
    answers.get = detail({ draft: '# From an agent', digest: D2, title: 'Agent title' })
    await focus()
    expect(source().value).toBe('# From an agent')
    expect(ui.$('h1')!.textContent).toBe('Agent title')
    expect(notice()).toBe('This draft was changed somewhere else. Showing the latest.')
    expect(status()).toBe('Draft saved')
    await ui.type(source(), '# Next')
    await tick(SAVE_DELAY)
    expect(saves()).toEqual([{ op: 'save', id: 's1', source: '# Next', base: D2 }])
    // The same draft again: nothing to say.
    answers.get = detail({ draft: '# Next', digest: D3 })
    await ui.click(ui.$('.notice [aria-label=Dismiss]'))
    await focus()
    expect(notice()).toBeNull()
    expect(ops().filter((o) => o === 'get')).toHaveLength(3)
  })

  it('leaves unsaved typing alone on focus, and typing that starts during the reload', async () => {
    await open(detail({ digest: D1 }))
    await ui.type(source(), '# Unsaved')
    await focus()
    expect(ops()).toEqual(['get'])
    await tick(SAVE_DELAY)
    const g = gate(() => detail({ draft: '# From an agent', digest: D2 }))
    answers.get = g.answer
    await focus()
    await ui.type(source(), '# Typing')
    await g.release()
    expect(source().value).toBe('# Typing')
    expect(notice()).toBeNull()
  })

  it('leaves the editor alone on focus during a conflict or an action', async () => {
    await conflicted()
    await focus()
    expect(ops().filter((o) => o === 'get')).toHaveLength(1)
    await leave()
    const pub = gate(() => summary({ live: 1, changed: false }))
    answers.publish = pub.answer
    await open(detail({ digest: D1 }))
    await ui.click(tool('Publish'))
    await focus()
    await pub.release()
    expect(ops().filter((o) => o === 'get')).toHaveLength(2)
  })

  it('says the site is gone when it was deleted elsewhere, and ignores other reload failures', async () => {
    await open(detail({ digest: D1 }))
    answers.get = fail('Server unavailable', 503)
    await focus()
    expect(failures).toEqual([])
    expect(source().value).toBe('# Hello')
    answers.get = fail('Not found', 404)
    await focus()
    expect(ui.$('.empty h2')!.textContent).toBe('This site isn’t available')
  })

  it('names the agent that published a version', async () => {
    answers.versions = () => ({
      versions: [
        {
          number: 1,
          format: 'markdown',
          bytes: 7,
          created: '2026-01-03T00:00:00Z',
          author: 'me',
          via: 'Claude Code',
          live: true,
        },
      ],
    })
    await open(live())
    await ui.click(tool('Versions'))
    expect(ui.$('dialog .rows small')!.textContent).toBe(
      when('2026-01-03T00:00:00Z') + ' · Markdown · ' + bytes(7) + ' · me via Claude Code',
    )
  })
})
