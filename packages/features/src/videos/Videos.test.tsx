// @vitest-environment jsdom
// The Videos section: status text, where adding leads, the header (tabs, search, status pill, Add
// and its shortcut), notices and the routing to each page, with the pages themselves stubbed.
import { act, useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SourceInfo, VideoCard, VideoStatus } from '../../../contracts/src/videos'
import { fakeApi, mount, state, type Call } from '../dom.test-utils'
import { browserLangs, firstRun, sourcePath, statusText, Videos, type VideoProps } from './Videos'

const seen = vi.hoisted(() => ({ mounts: [] as string[], props: {} as Record<string, any> }))

vi.mock('./AddDialog', () => ({
  AddDialog: (p: {
    close: () => void
    done: (r: { video?: Partial<VideoCard>; source?: Partial<SourceInfo>; existing?: boolean }) => void
  }) => (
    <div className="add-stub">
      <button onClick={p.close}>stub close</button>
      <button onClick={() => p.done({ video: { title: 'Clip' } })}>stub video</button>
      <button onClick={() => p.done({ source: { title: 'Chan', kind: 'channel', remote: 'UC9' } })}>
        stub channel
      </button>
      <button onClick={() => p.done({ source: { title: '', kind: 'playlist', remote: null } })}>
        stub untitled
      </button>
      <button
        onClick={() =>
          p.done({ source: { title: 'Chan', kind: 'channel', remote: 'UC9' }, existing: true })
        }
      >
        stub existing
      </button>
      <button onClick={() => p.done({})}>stub nothing</button>
    </div>
  ),
}))
function stub(name: string) {
  return function Stub(p: VideoProps & Record<string, unknown>) {
    seen.props[name] = p
    useEffect(() => {
      seen.mounts.push(name)
    }, [])
    return (
      <div className="page-stub" data-page={name}>
        {name}
        <button onClick={() => p.notify('Hello from ' + name)}>stub notify</button>
        <button
          onClick={() => p.notify('Undoable', { label: 'Undo', run: () => seen.mounts.push('undo') })}
        >
          stub undo
        </button>
      </div>
    )
  }
}
vi.mock('./ChannelPage', () => ({ ChannelView: stub('channel') }))
vi.mock('./Downloads', () => ({ DownloadsView: stub('downloads') }))
vi.mock('./Home', () => ({ Home: stub('home') }))
vi.mock('./LibrarySettings', () => ({ LibrarySettings: stub('settings') }))
vi.mock('./PlaylistPage', () => ({ PlaylistView: stub('playlist') }))
vi.mock('./Watch', () => ({ Watch: stub('watch') }))

const status = (
  over: Partial<VideoStatus> = {},
  server: Partial<VideoStatus['server']> = {},
): VideoStatus => ({
  active: 0,
  queued: 0,
  failed: 0,
  paused: false,
  ...over,
  server: { paused: false, until: null, reason: null, ...server },
})
const source = (over: Partial<SourceInfo>) => ({ kind: 'channel', remote: null, ...over }) as SourceInfo

let ui: ReturnType<typeof mount>
let api: ReturnType<typeof fakeApi>
let answers: Record<string, unknown>
const go = vi.fn()
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  await fn()
})

beforeEach(() => {
  ui = mount()
  seen.mounts.length = 0
  seen.props = {}
  answers = { status: status() }
  api = fakeApi((call: Call) => {
    const out = answers[call.body?.op]
    return typeof out === 'function' ? out(call) : (out ?? { ok: true })
  })
})
afterEach(async () => {
  await ui.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const open = (parts: string[]) =>
  ui.render(
    <Videos s={state()} go={go} parts={parts} refresh={async () => {}} run={run} share={vi.fn()} />,
  )
const page = () => ui.$('.page-stub')?.getAttribute('data-page')
const statusCalls = () => api.posts().filter((b) => b.op === 'status').length
const press = (key: string, init: KeyboardEventInit = {}, target: EventTarget = window) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
  })

describe('statusText', () => {
  it('explains server pauses', () => {
    expect(statusText(status({}, { paused: true, reason: 'botCheck' }))).toBe(
      'Paused: YouTube asked to confirm this server isn’t a bot',
    )
    expect(statusText(status({}, { paused: true, reason: 'rateLimited' }))).toBe(
      'Paused: YouTube is limiting requests',
    )
    expect(statusText(status({ paused: true }, { paused: true, reason: null }))).toBe(
      'Paused by an administrator',
    )
  })
  it('says when the viewer paused', () => {
    expect(statusText(status({ paused: true, active: 3 }))).toBe('Your downloads are paused')
  })
  it('counts what is happening', () => {
    expect(statusText(status({ active: 2, queued: 14, failed: 1 }))).toBe(
      'Downloading 2 · 14 queued · 1 failed',
    )
    expect(statusText(status({ queued: 3 }))).toBe('3 queued')
    expect(statusText(status())).toBe('')
  })
})

describe('first run', () => {
  beforeEach(() => sessionStorage.clear())

  it('turns browser languages into subtitle codes, English first, at most three', () => {
    expect(browserLangs(['de-DE', 'de', 'fr-CA', 'es'])).toEqual(['en', 'de', 'fr'])
    expect(browserLangs(['en-GB'])).toEqual(['en'])
    expect(browserLangs(['x'.repeat(20), 'pt-BR'])).toEqual(['en', 'pt'])
    expect(browserLangs([])).toEqual(['en'])
    vi.stubGlobal('navigator', { languages: ['ja-JP'] })
    expect(browserLangs()).toEqual(['en', 'ja'])
    vi.stubGlobal('navigator', {})
    expect(browserLangs()).toEqual(['en'])
    vi.stubGlobal('navigator', undefined)
    expect(browserLangs()).toEqual(['en'])
  })

  it('saves English plus the browser languages for someone who never saved settings', async () => {
    vi.stubGlobal('navigator', { languages: ['de-DE'] })
    answers.settings = { saved: false, subLangs: ['en'] }
    await firstRun()
    expect(api.posts()).toEqual([{ op: 'settings' }, { op: 'saveSettings', subLangs: ['en', 'de'] }])
    // Once a session.
    await firstRun()
    expect(api.posts()).toHaveLength(2)
  })

  it('leaves saved settings and matching languages alone', async () => {
    vi.stubGlobal('navigator', { languages: ['de-DE'] })
    answers.settings = { saved: true, subLangs: ['en'] }
    await firstRun()
    sessionStorage.clear()
    vi.stubGlobal('navigator', { languages: ['en-US'] })
    answers.settings = { saved: false, subLangs: ['en'] }
    await firstRun()
    expect(api.posts()).toEqual([{ op: 'settings' }, { op: 'settings' }])
  })

  it('runs when Videos opens and ignores failures', async () => {
    answers.settings = () => Response.json({ error: 'Down' }, { status: 500 })
    await open(['videos'])
    expect(api.posts().filter((b) => b.op === 'settings')).toHaveLength(1)
    expect(sessionStorage.getItem('videos.firstRun')).toBe('1')
  })
})

describe('sourcePath', () => {
  it('opens the channel or playlist, or Downloads while it resolves', () => {
    expect(sourcePath(source({ kind: 'channel', remote: 'UC1' }))).toBe('/videos/channel/UC1')
    expect(sourcePath(source({ kind: 'playlist', remote: 'PL1' }))).toBe('/videos/playlist/PL1')
    expect(sourcePath(source({ kind: 'playlist', remote: null }))).toBe('/videos/downloads')
  })
})

describe('routing', () => {
  it('shows home by default', async () => {
    await open(['videos'])
    expect(page()).toBe('home')
    expect(seen.props.home.query).toBe('')
  })

  it('passes a decoded search query to home', async () => {
    await open(['videos', 'search', encodeURIComponent('cats & dogs')])
    expect(page()).toBe('home')
    expect(seen.props.home.query).toBe('cats & dogs')
    expect(ui.$<HTMLInputElement>('input[type=search]')!.value).toBe('cats & dogs')
    expect(ui.byText('Home', '.videos-tabs button')!.getAttribute('aria-current')).toBe('page')
  })

  it('treats search without a query as home', async () => {
    await open(['videos', 'search'])
    expect(seen.props.home.query).toBe('')
  })

  it('opens a video, optionally in a playlist', async () => {
    await open(['videos', 'watch', 'dQw4w9WgXcQ', 'PL1'])
    expect(page()).toBe('watch')
    expect(seen.props.watch).toMatchObject({ id: 'dQw4w9WgXcQ', playlist: 'PL1' })
    expect(ui.$('.videos-tabs [aria-current]')).toBeNull()
    await open(['videos', 'watch', 'dQw4w9WgXcQ'])
    expect(seen.props.watch.playlist).toBeUndefined()
  })

  it('opens channels and playlists', async () => {
    await open(['videos', 'channel', 'UC1'])
    expect(page()).toBe('channel')
    expect(seen.props.channel.id).toBe('UC1')
    await open(['videos', 'playlist', 'PL1'])
    expect(page()).toBe('playlist')
    expect(seen.props.playlist.id).toBe('PL1')
  })

  it('falls back to home for pages missing their id or unknown pages', async () => {
    await open(['videos', 'watch'])
    expect(page()).toBe('home')
    await open(['videos', 'channel'])
    expect(page()).toBe('home')
    await open(['videos', 'playlist'])
    expect(page()).toBe('home')
    await open(['videos', 'nowhere'])
    expect(page()).toBe('home')
    expect(ui.$('.videos-tabs [aria-current]')).toBeNull()
  })

  it('opens downloads and settings with their tabs marked', async () => {
    await open(['videos', 'downloads'])
    expect(page()).toBe('downloads')
    expect(ui.byText('Downloads', '.videos-tabs button')!.className).toBe('active')
    await open(['videos', 'settings'])
    expect(page()).toBe('settings')
    expect(ui.byText('Library settings', '.videos-tabs button')!.getAttribute('aria-current')).toBe(
      'page',
    )
    expect(ui.byText('Home', '.videos-tabs button')!.className).toBe('')
  })

  it('shows notices from pages, with actions, and closes them', async () => {
    await open(['videos'])
    await ui.click(ui.byText('stub notify'))
    expect(ui.$('.notice')!.textContent).toBe('Hello from home')
    await ui.click(ui.byText('stub undo'))
    expect(ui.$('.notice span')!.textContent).toBe('Undoable')
    await ui.click(ui.byText('Undo', '.notice button'))
    expect(seen.mounts).toContain('undo')
    expect(ui.$('.notice')).toBeNull()
  })
})

describe('header', () => {
  it('navigates with the tabs', async () => {
    await open(['videos', 'downloads'])
    await ui.click(ui.byText('Home', '.videos-tabs button'))
    expect(go).toHaveBeenLastCalledWith('/videos')
    await ui.click(ui.byText('Downloads', '.videos-tabs button'))
    expect(go).toHaveBeenLastCalledWith('/videos/downloads')
    await ui.click(ui.byText('Library settings', '.videos-tabs button'))
    expect(go).toHaveBeenLastCalledWith('/videos/settings')
  })

  it('searches for the trimmed query, encoded', async () => {
    await open(['videos'])
    const input = ui.$<HTMLInputElement>('input[type=search]')!
    await ui.submit(ui.$<HTMLFormElement>('form[role=search]'))
    expect(go).not.toHaveBeenCalled()
    await ui.type(input, '   ')
    await ui.submit(ui.$<HTMLFormElement>('form[role=search]'))
    expect(go).not.toHaveBeenCalled()
    await ui.type(input, '  a/b & c ')
    await ui.submit(ui.$<HTMLFormElement>('form[role=search]'))
    expect(go).toHaveBeenCalledWith('/videos/search/' + encodeURIComponent('a/b & c'))
  })

  describe('status pill', () => {
    it('is hidden while nothing is happening', async () => {
      await open(['videos'])
      expect(statusCalls()).toBe(1)
      expect(ui.$('.status-pill')).toBeNull()
    })

    it('is hidden when status fails to load', async () => {
      answers.status = () => Response.json({ error: 'down' }, { status: 500 })
      await open(['videos'])
      await ui.flush()
      expect(ui.$('.status-pill')).toBeNull()
    })

    it('shows activity and opens Downloads', async () => {
      answers.status = status({ active: 1, queued: 2 })
      await open(['videos'])
      const pill = ui.$('.status-pill')!
      expect(pill.className).toBe('status-pill')
      expect(pill.textContent).toBe('Downloading 1 · 2 queued')
      await ui.click(pill)
      expect(go).toHaveBeenCalledWith('/videos/downloads')
    })

    it('warns when paused by the viewer or the server', async () => {
      answers.status = status({ paused: true })
      await open(['videos'])
      expect(ui.$('.status-pill')!.className).toBe('status-pill warn')
      expect(ui.$('.status-pill')!.textContent).toBe('Your downloads are paused')
      await ui.unmount()
      ui = mount()
      answers.status = status({}, { paused: true, reason: 'rateLimited' })
      await open(['videos'])
      expect(ui.$('.status-pill')!.className).toBe('status-pill warn')
    })

    it('polls every 15 seconds while the page is visible, and stops on unmount', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      await open(['videos'])
      expect(statusCalls()).toBe(1)
      answers.status = status({ failed: 4 })
      await act(async () => vi.advanceTimersByTime(15000))
      expect(statusCalls()).toBe(2)
      expect(ui.$('.status-pill')!.textContent).toBe('4 failed')

      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      await act(async () => vi.advanceTimersByTime(15000))
      expect(statusCalls()).toBe(2)
      visibility.mockRestore()

      await ui.unmount()
      vi.advanceTimersByTime(30000)
      expect(statusCalls()).toBe(2)
      ui = mount()
    })

    it('ignores an answer that arrives after unmount', async () => {
      let finish!: (v: unknown) => void
      answers.status = () => new Promise((r) => (finish = r))
      await open(['videos'])
      await ui.unmount()
      await act(async () => finish(status({ active: 1 })))
      ui = mount()
    })
  })

  describe('adding', () => {
    it('opens Add from the button and closes it', async () => {
      await open(['videos'])
      expect(ui.$('.add-stub')).toBeNull()
      await ui.click(ui.byText('Add', 'button.primary'))
      expect(ui.$('.add-stub')).not.toBeNull()
      await ui.click(ui.byText('stub close'))
      expect(ui.$('.add-stub')).toBeNull()
    })

    it('opens Add with the a key', async () => {
      await open(['videos'])
      await press('a')
      expect(ui.$('.add-stub')).not.toBeNull()
    })

    it('leaves the a key alone with modifiers, other keys, while typing or with a dialog open', async () => {
      await open(['videos'])
      await press('b')
      await press('a', { metaKey: true })
      await press('a', { ctrlKey: true })
      await press('a', { altKey: true })
      await press('a', {}, ui.$('input[type=search]')!)
      const editable = document.createElement('div')
      editable.setAttribute('contenteditable', 'true')
      document.body.append(editable)
      await press('a', {}, editable)
      editable.remove()
      expect(ui.$('.add-stub')).toBeNull()
      const dialog = document.createElement('dialog')
      dialog.setAttribute('open', '')
      document.body.append(dialog)
      await press('a')
      dialog.remove()
      expect(ui.$('.add-stub')).toBeNull()
    })

    it('stops listening for the shortcut on unmount', async () => {
      await open(['videos'])
      await ui.unmount()
      const add = vi.spyOn(KeyboardEvent.prototype, 'preventDefault')
      await press('a')
      expect(add).not.toHaveBeenCalled()
      add.mockRestore()
      ui = mount()
    })

    it('announces an added video and refreshes the page', async () => {
      await open(['videos'])
      expect(seen.mounts).toEqual(['home'])
      await ui.click(ui.byText('Add', 'button.primary'))
      await ui.click(ui.byText('stub video'))
      expect(ui.$('.notice')!.textContent).toBe('Archiving “Clip”')
      expect(go).not.toHaveBeenCalled()
      expect(seen.mounts).toEqual(['home', 'home'])
    })

    it('opens an added channel or playlist', async () => {
      await open(['videos'])
      await ui.click(ui.byText('Add', 'button.primary'))
      await ui.click(ui.byText('stub channel'))
      expect(ui.$('.notice')!.textContent).toBe('Archiving from Chan')
      expect(go).toHaveBeenLastCalledWith('/videos/channel/UC9')
      await ui.click(ui.byText('stub untitled'))
      expect(ui.$('.notice')!.textContent).toBe('Archiving from the playlist')
      expect(go).toHaveBeenLastCalledWith('/videos/downloads')
      await ui.click(ui.byText('stub existing'))
      expect(ui.$('.notice')!.textContent).toBe('You already archive this. Here are its settings.')
    })

    it('refreshes even when nothing was reported', async () => {
      await open(['videos', 'downloads'])
      await ui.click(ui.byText('Add', 'button.primary'))
      await ui.click(ui.byText('stub nothing'))
      expect(ui.$('.notice')).toBeNull()
      expect(seen.mounts).toEqual(['downloads', 'downloads'])
    })
  })
})
