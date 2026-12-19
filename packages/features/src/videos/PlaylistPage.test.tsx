// @vitest-environment jsdom
// Playlist pages: the header, Play all, the channel link and archived count, the description, paging,
// the unavailable state and the archive settings dialog (stubbed).
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlaylistPage, SourceInfo, VideoCard } from '../../../contracts/src/videos'
import { fakeApi, mount, state, type Call } from '../dom.test-utils'
import { PlaylistView } from './PlaylistPage'

const seen = vi.hoisted(() => ({ props: {} as Record<string, any> }))
vi.mock('./SourceSettings', () => ({
  SourceSettings: (p: {
    source: SourceInfo
    close: () => void
    changed: (x: SourceInfo | null) => void
  }) => {
    seen.props.settings = p
    return (
      <div className="settings-stub">
        <button onClick={p.close}>stub close</button>
        <button onClick={() => p.changed(p.source)}>stub changed</button>
        <button onClick={() => p.changed(null)}>stub removed</button>
      </div>
    )
  },
}))

const PLAYLIST = 'PLabcdefghij'
type Entry = VideoCard & { position: number }
const card = (over: Partial<Entry> = {}): Entry => ({
  id: 'dQw4w9WgXcQ',
  title: 'First video',
  channel: 'UCuAXFkgsw1L7xaCfnd5JJOw',
  channelName: 'Rick',
  published: '2026-12-01T00:00:00Z',
  approximate: false,
  duration: 213,
  kind: 'video',
  views: 1500,
  thumb: null,
  gone: null,
  state: 'done',
  item: 'f1',
  mine: true,
  audio: false,
  progress: null,
  download: null,
  error: null,
  position: 0,
  ...over,
})
const sourceInfo = (done: number) =>
  ({
    id: 'src1',
    kind: 'playlist',
    remote: PLAYLIST,
    counts: { listed: 0, queued: 0, done, failed: 0, bytes: 0 },
  }) as SourceInfo
const head = (
  over: Partial<PlaylistPage> = {},
  playlist: Partial<PlaylistPage['playlist']> = {},
): PlaylistPage => ({
  playlist: {
    id: PLAYLIST,
    title: 'Greatest hits',
    description: 'Best of, from 0:30',
    channel: { id: 'UC1', title: 'Rick', handle: null, avatar: null },
    url: 'https://www.youtube.com/playlist?list=' + PLAYLIST,
    ...playlist,
  },
  source: null,
  page: {
    items: [
      card({ id: 'aaaaaaaaaaa', title: 'Not yet', state: 'listed', item: null, position: 0 }),
      card({ id: 'dQw4w9WgXcQ', position: 1 }),
    ],
    next: null,
  },
  ...over,
})

let ui: ReturnType<typeof mount>
let api: ReturnType<typeof fakeApi>
let answers: Record<string, unknown>
const go = vi.fn()
const notify = vi.fn()
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})

beforeEach(() => {
  ui = mount()
  failures.length = 0
  seen.props = {}
  answers = { playlist: head() }
  api = fakeApi((call: Call) => {
    const out = answers[call.body?.op]
    return typeof out === 'function' ? out(call) : (out ?? { ok: true })
  })
})
afterEach(async () => {
  await ui.unmount()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const open = () =>
  ui.render(
    <PlaylistView
      s={state()}
      go={go}
      parts={['videos', 'playlist', PLAYLIST]}
      refresh={async () => {}}
      run={run}
      share={vi.fn()}
      notify={notify}
      id={PLAYLIST}
    />,
  )
const ops = () => api.posts().map((b) => b.op)

describe('PlaylistView', () => {
  it('shows loading until the playlist arrives', async () => {
    let finish!: (v: unknown) => void
    answers.playlist = () => new Promise((r) => (finish = r))
    await open()
    expect(ui.$('[role=status]')).not.toBeNull()
    await act(async () => finish(head()))
    expect(ui.$('h1')!.textContent).toBe('Greatest hits')
  })

  it('explains a playlist that is not available', async () => {
    answers.playlist = () => Response.json({ error: 'Playlist unavailable' }, { status: 404 })
    await open()
    expect(ui.$('.empty h2')!.textContent).toBe('This playlist isn’t available')
    expect(failures).toEqual([])
  })

  it('reports other failures', async () => {
    answers.playlist = () => Response.json({ error: 'Server unavailable' }, { status: 503 })
    await open()
    expect(failures).toEqual(['Server unavailable'])
    expect(ui.$('[role=status]')).not.toBeNull()
  })

  it('shows the playlist with its channel, description and videos in order', async () => {
    await open()
    expect(api.posts()).toEqual([{ op: 'playlist', id: PLAYLIST }])
    expect(ui.$('.lede')!.textContent).toBe('Rick')
    await ui.click(ui.$('.lede .channel-link'))
    expect(go).toHaveBeenCalledWith('/videos/channel/UC1')
    expect(ui.$('.description')!.textContent).toBe('Best of, from 0:30')
    expect(ui.$('.description button')).toBeNull()
    expect(ui.$$('.video-card h3').map((h) => h.textContent)).toEqual(['Not yet', 'First video'])
    expect(ui.byText('Archive settings')).toBeUndefined()
    const yt = ui.byText<HTMLAnchorElement>('Open on YouTube', '.actions a')!
    expect(yt.href).toBe('https://www.youtube.com/playlist?list=' + PLAYLIST)
  })

  it('plays from the first archived video, following the playlist', async () => {
    await open()
    await ui.click(ui.byText('Play all'))
    expect(go).toHaveBeenCalledWith('/videos/watch/dQw4w9WgXcQ/' + PLAYLIST)
    go.mockClear()
    await ui.click(ui.$$('.video-title')[0])
    expect(go).toHaveBeenCalledWith('/videos/watch/aaaaaaaaaaa/' + PLAYLIST)
  })

  it('hides Play all, channel and description when there is nothing to show', async () => {
    answers.playlist = head({ page: { items: [], next: null } }, { channel: null, description: '' })
    await open()
    expect(ui.byText('Play all')).toBeUndefined()
    expect(ui.$('.lede')!.textContent).toBe('')
    expect(ui.$('.description')).toBeNull()
    expect(ui.host.textContent).toContain('No videos here yet.')
  })

  it('shows the archived count and settings for an archived playlist', async () => {
    answers.playlist = head({ source: sourceInfo(1) }, { channel: null })
    await open()
    expect(ui.$('.lede')!.textContent).toBe(' · 1 video archived')
    await ui.click(ui.byText('Archive settings'))
    expect(seen.props.settings.source.id).toBe('src1')
    await ui.click(ui.byText('stub changed'))
    expect(notify).not.toHaveBeenCalled()
    expect(ops()).toEqual(['playlist', 'playlist'])
    await ui.click(ui.byText('stub removed'))
    expect(notify).toHaveBeenCalledWith('Stopped archiving Greatest hits')
    await ui.click(ui.byText('stub close'))
    expect(ui.$('.settings-stub')).toBeNull()
  })

  it('counts several archived videos next to the channel', async () => {
    answers.playlist = head({ source: sourceInfo(12) })
    await open()
    expect(ui.$('.lede')!.textContent).toBe('Rick · 12 videos archived')
  })

  it('pages with Show more without replacing the header', async () => {
    answers.playlist = (c: Call) =>
      c.body.after
        ? head(
            { page: { items: [card({ id: 'ccccccccccc', title: 'Third', position: 2 })], next: null } },
            { title: 'Other' },
          )
        : head({ page: { items: [card()], next: '1' } })
    await open()
    await ui.click(ui.byText('Show more'))
    expect(api.posts().at(-1)).toEqual({ op: 'playlist', id: PLAYLIST, after: '1' })
    expect(ui.$$('.video-card')).toHaveLength(2)
    expect(ui.$('h1')!.textContent).toBe('Greatest hits')
  })

  it('reloads after a card action', async () => {
    await open()
    await ui.click(ui.$('.video-cta'))
    expect(api.posts()[1]).toEqual({ op: 'archive', ids: ['aaaaaaaaaaa'] })
    expect(ops()).toEqual(['playlist', 'archive', 'playlist'])
    expect(notify).toHaveBeenCalledWith('Queued for archiving')
  })
})
