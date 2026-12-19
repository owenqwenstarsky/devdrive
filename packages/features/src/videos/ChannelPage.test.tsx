// @vitest-environment jsdom
// Channel pages: the header and counts, source controls, tabs, filters and sort, selection and the
// selection bar, playlists, About, the unavailable state, and the Add and settings dialogs (stubbed).
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChannelPage, SourceInfo, VideoCard } from '../../../contracts/src/videos'
import { fakeApi, mount, state, type Call } from '../dom.test-utils'
import { ChannelView, SelectionBar } from './ChannelPage'

const seen = vi.hoisted(() => ({ props: {} as Record<string, any> }))
vi.mock('./AddDialog', () => ({
  AddDialog: (p: { initial: string; close: () => void; done: () => void }) => {
    seen.props.add = p
    return (
      <div className="add-stub">
        <button onClick={p.close}>stub close</button>
        <button onClick={p.done}>stub done</button>
      </div>
    )
  },
}))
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

const CHANNEL = 'UCuAXFkgsw1L7xaCfnd5JJOw'
const card = (over: Partial<VideoCard> = {}): VideoCard => ({
  id: 'dQw4w9WgXcQ',
  title: 'First video',
  channel: CHANNEL,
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
  ...over,
})
const sourceInfo = (over: Partial<SourceInfo> = {}) =>
  ({
    id: 'src1',
    kind: 'channel',
    remote: CHANNEL,
    title: 'Rick',
    state: 'ready',
    error: null,
    paused: false,
    ...over,
  }) as SourceInfo
const head = (
  over: Partial<ChannelPage> = {},
  channel: Partial<ChannelPage['channel']> = {},
): ChannelPage => ({
  channel: {
    id: CHANNEL,
    title: 'Rick',
    handle: '@rick',
    avatar: 'av1',
    description: 'Songs at https://example.com and 1:05',
    subscribers: 3_400_000,
    banner: 'ban1',
    url: 'https://www.youtube.com/channel/' + CHANNEL,
    ...channel,
  },
  source: null,
  counts: { archived: 3, listed: 10, bytes: 0 },
  playlists: [],
  page: { items: [card()], next: null },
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
const confirm = vi.fn(() => true)

beforeEach(() => {
  ui = mount()
  failures.length = 0
  seen.props = {}
  vi.stubGlobal('confirm', confirm)
  answers = { channel: head() }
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
    <ChannelView
      s={state()}
      go={go}
      parts={['videos', 'channel', CHANNEL]}
      refresh={async () => {}}
      run={run}
      share={vi.fn()}
      notify={notify}
      id={CHANNEL}
    />,
  )
const channelCalls = () => api.posts().filter((b) => b.op === 'channel')
const ops = () => api.posts().map((b) => b.op)
const tab = (label: string) => ui.byText(label, '.video-subtabs button')
const filter = (label: string) => ui.$$('.segmented button').find((b) => b.textContent === label)
const mine = () => {
  answers.channel = head({
    source: sourceInfo(),
    counts: { archived: 3, listed: 10, bytes: 2048 },
    page: {
      items: [card(), card({ id: 'bbbbbbbbbbb', title: 'Second', state: 'listed', item: null })],
      next: null,
    },
  })
}

describe('SelectionBar', () => {
  it('renders nothing without a selection', async () => {
    await ui.render(<SelectionBar count={0} clear={vi.fn()} act={vi.fn()} />)
    expect(ui.host.innerHTML).toBe('')
  })
  it('runs bulk actions and clears', async () => {
    const actFn = vi.fn(),
      clear = vi.fn()
    await ui.render(<SelectionBar count={1} clear={clear} act={actFn} />)
    expect(ui.$('strong')!.textContent).toBe('1 video selected')
    await ui.click(ui.byText('Archive'))
    expect(actFn).toHaveBeenLastCalledWith('archive')
    await ui.click(ui.byText('Don’t archive'))
    expect(actFn).toHaveBeenLastCalledWith('ignore', { value: true })
    await ui.click(ui.byText('Remove'))
    expect(actFn).toHaveBeenLastCalledWith('remove')
    await ui.click(ui.$('button[aria-label="Clear selection"]'))
    expect(clear).toHaveBeenCalled()
  })
})

describe('ChannelView', () => {
  it('shows loading until the channel arrives', async () => {
    let finish!: (v: unknown) => void
    answers.channel = () => new Promise((r) => (finish = r))
    await open()
    expect(ui.$('[role=status]')).not.toBeNull()
    await act(async () => finish(head()))
    expect(ui.$('h1')!.textContent).toBe('Rick')
  })

  it('explains a channel that is not available', async () => {
    answers.channel = () => Response.json({ error: 'Channel unavailable' }, { status: 404 })
    await open()
    expect(ui.$('.empty h2')!.textContent).toBe('This channel isn’t available')
    expect(failures).toEqual([])
  })

  it('reports other failures', async () => {
    answers.channel = () => Response.json({ error: 'Server unavailable' }, { status: 500 })
    await open()
    expect(failures).toEqual(['Server unavailable'])
    expect(ui.$('[role=status]')).not.toBeNull()
  })

  it('shows the channel header for a channel the viewer does not archive', async () => {
    await open()
    expect(channelCalls()).toEqual([
      { op: 'channel', id: CHANNEL, tab: 'videos', filter: 'all', sort: 'newest' },
    ])
    expect(ui.$('.channel-banner img')!.getAttribute('src')).toBe('/api/v1/video-assets/ban1')
    expect(ui.$('img.channel-avatar')!.getAttribute('src')).toBe('/api/v1/video-assets/av1')
    const smalls = ui.$$('.channel-title small')
    expect(smalls[0]!.textContent).toBe('@rick · 3.4M subscribers')
    expect(smalls[1]!.textContent).toBe('3 videos archived')
    expect(ui.byText('Archive this channel')).toBeDefined()
    expect(ui.byText('Check now')).toBeUndefined()
    const yt = ui.byText<HTMLAnchorElement>('Open on YouTube', 'a')!
    expect(yt.href).toBe('https://www.youtube.com/channel/' + CHANNEL)
    expect(yt.rel).toBe('noreferrer noopener')
    // Only the filters that make sense without a source, and no selection.
    expect(ui.$$('.segmented button').map((b) => b.textContent)).toEqual([
      'All',
      'Unwatched',
      'No longer on YouTube',
    ])
    expect(ui.$('.video-card input[type=checkbox]')).toBeNull()
    expect(ui.$('.channel-link')).toBeNull()
  })

  it('handles a channel without images, handle or subscriber count', async () => {
    answers.channel = head(
      {},
      { banner: null, avatar: null, handle: null, subscribers: null, title: 'zed' },
    )
    await open()
    expect(ui.$('.channel-banner img')).toBeNull()
    expect(ui.$('.channel-avatar.avatar-blank')!.textContent).toBe('z')
    expect(ui.$$('.channel-title small')[0]!.textContent).toBe('')
  })

  it('shows source counts, size and badges for an archived channel', async () => {
    answers.channel = head({
      source: sourceInfo({ paused: true, state: 'error', error: 'Listing failed' }),
      counts: { archived: 1, listed: 1200, bytes: 2048 },
    })
    await open()
    const counts = ui.$$('.channel-title small')[1]!
    expect(counts.textContent).toContain('1 video archived of 1,200 · 2 KB')
    expect(ui.$('.badge.warn')!.textContent).toBe('Paused')
    expect(ui.$<HTMLElement>('.badge.bad')!.title).toBe('Listing failed')
    expect(ui.byText('Resume')!.getAttribute('aria-pressed')).toBe('true')
  })

  it('leaves out the problem title when there is no error text', async () => {
    answers.channel = head({ source: sourceInfo({ state: 'error', error: null }) })
    await open()
    expect(ui.$<HTMLElement>('.badge.bad')!.title).toBe('')
    expect(ui.$('.badge.warn')).toBeNull()
  })

  it('checks now and pauses or resumes the source, then reloads', async () => {
    mine()
    await open()
    await ui.click(ui.byText('Check now'))
    expect(api.posts().at(-2)).toEqual({ op: 'checkNow', id: 'src1' })
    expect(api.posts().at(-1)!.op).toBe('channel')
    await ui.click(ui.byText('Pause'))
    expect(api.posts().at(-2)).toEqual({ op: 'pauseSource', id: 'src1', paused: true })
    answers.channel = head({ source: sourceInfo({ paused: true }) })
    await ui.click(ui.byText('Check now'))
    await ui.click(ui.byText('Resume'))
    expect(api.posts().at(-2)).toEqual({ op: 'pauseSource', id: 'src1', paused: false })
  })

  it('opens archive settings and reloads after changes', async () => {
    mine()
    await open()
    await ui.click(ui.byText('Archive settings'))
    expect(seen.props.settings.source.id).toBe('src1')
    await ui.click(ui.byText('stub changed'))
    expect(notify).not.toHaveBeenCalled()
    expect(ops().at(-1)).toBe('channel')
    await ui.click(ui.byText('stub removed'))
    expect(notify).toHaveBeenCalledWith('Stopped archiving Rick')
    await ui.click(ui.byText('stub close'))
    expect(ui.$('.settings-stub')).toBeNull()
  })

  it('archives the channel with the Add dialog', async () => {
    await open()
    await ui.click(ui.byText('Archive this channel'))
    expect(seen.props.add.initial).toBe('https://www.youtube.com/channel/' + CHANNEL)
    const before = channelCalls().length
    await ui.click(ui.byText('stub done'))
    expect(notify).toHaveBeenCalledWith('Archiving from Rick')
    expect(channelCalls().length).toBe(before + 1)
    await ui.click(ui.byText('stub close'))
    expect(ui.$('.add-stub')).toBeNull()
  })

  it('switches between the videos, Shorts and live tabs', async () => {
    await open()
    expect(tab('Videos')!.getAttribute('aria-current')).toBe('page')
    await ui.click(tab('Shorts'))
    expect(tab('Shorts')!.className).toBe('active')
    expect(channelCalls().at(-1)!.tab).toBe('shorts')
    await ui.click(tab('Live'))
    expect(channelCalls().at(-1)!.tab).toBe('live')
    await ui.click(tab('Videos'))
    expect(channelCalls().at(-1)!.tab).toBe('videos')
  })

  it('shows the description on About, or says there is none', async () => {
    await open()
    const calls = channelCalls().length
    await ui.click(tab('About'))
    expect(ui.$('.channel-about .description a')!.getAttribute('href')).toBe('https://example.com')
    expect(ui.$('.channel-about button')).toBeNull()
    expect(ui.$('.video-grid')).toBeNull()
    // About shares the videos list, so it doesn't reload.
    expect(channelCalls().length).toBe(calls)
    await ui.unmount()
    ui = mount()
    answers.channel = head({}, { description: '' })
    await open()
    await ui.click(tab('About'))
    expect(ui.$('.channel-about')!.textContent).toBe('No description.')
  })

  it('lists archived playlists and opens one', async () => {
    answers.channel = head({
      playlists: [
        { id: 'PL1', title: 'Hits', count: 1 },
        { id: 'PL2', title: 'More', count: 12 },
      ],
    })
    await open()
    await ui.click(tab('Playlists'))
    const rows = ui.$$('.row-link')
    expect(rows.map((r) => r.textContent)).toEqual(['Hits1 video', 'More12 videos'])
    await ui.click(rows[1])
    expect(go).toHaveBeenCalledWith('/videos/playlist/PL2')
  })

  it('says when none of the playlists are archived', async () => {
    await open()
    await ui.click(tab('Playlists'))
    expect(ui.host.textContent).toContain('None of this channel’s playlists are archived.')
  })

  it('filters and sorts, with the owner filters for an archived channel', async () => {
    mine()
    await open()
    expect(ui.$$('.segmented button').map((b) => b.textContent)).toEqual([
      'All',
      'Archived',
      'Not archived',
      'Unwatched',
      'No longer on YouTube',
      'Skipped',
    ])
    await ui.click(filter('Not archived'))
    expect(filter('Not archived')!.getAttribute('aria-pressed')).toBe('true')
    expect(channelCalls().at(-1)!.filter).toBe('notArchived')
    await ui.click(filter('Skipped'))
    expect(filter('Skipped')!.getAttribute('aria-pressed')).toBe('true')
    expect(channelCalls().at(-1)!.filter).toBe('ignored')
    await ui.change(ui.$<HTMLSelectElement>('select[aria-label="Sort videos"]'), 'popular')
    expect(channelCalls().at(-1)).toMatchObject({ filter: 'ignored', sort: 'popular' })
  })

  it('shows loading while the list reloads and an empty message', async () => {
    await open()
    let finish!: (v: unknown) => void
    answers.channel = () => new Promise((r) => (finish = r))
    await ui.click(filter('Unwatched'))
    expect(ui.$('[role=status]')).not.toBeNull()
    expect(ui.$('h1')!.textContent).toBe('Rick')
    await act(async () => finish(head({ page: { items: [], next: null } })))
    expect(ui.host.textContent).toContain('No videos here.')
  })

  it('pages with Show more without replacing the header', async () => {
    answers.channel = (c: Call) =>
      c.body.after
        ? head(
            { page: { items: [card({ id: 'ccccccccccc', title: 'Older' })], next: null } },
            { title: 'Changed' },
          )
        : head({ page: { items: [card()], next: 'p2' } })
    await open()
    await ui.click(ui.byText('Show more'))
    expect(channelCalls().at(-1)!.after).toBe('p2')
    expect(ui.$$('.video-card')).toHaveLength(2)
    expect(ui.$('h1')!.textContent).toBe('Rick')
  })

  it('selects videos, runs bulk actions and clears the selection', async () => {
    mine()
    await open()
    const boxes = () => ui.$$<HTMLInputElement>('.video-card input[type=checkbox]')
    expect(boxes()).toHaveLength(2)
    await ui.click(boxes()[0])
    await ui.click(boxes()[1])
    expect(ui.$('.selection-bar strong')!.textContent).toBe('2 videos selected')
    await ui.click(boxes()[1])
    expect(ui.$('.selection-bar strong')!.textContent).toBe('1 video selected')
    await ui.click(ui.byText('Archive', '.selection-bar button'))
    expect(api.posts().find((b) => b.op === 'archive')).toEqual({ op: 'archive', ids: ['dQw4w9WgXcQ'] })
    expect(notify).toHaveBeenCalledWith('Queued for archiving')
    expect(ui.$('.selection-bar')).toBeNull()

    await ui.click(boxes()[0])
    await ui.click(boxes()[1])
    await ui.click(ui.byText('Remove', '.selection-bar button'))
    expect(confirm).toHaveBeenCalledWith('Move 2 videos to trash and stop archiving them?')
    expect(api.posts().find((b) => b.op === 'remove')).toEqual({
      op: 'remove',
      ids: ['dQw4w9WgXcQ', 'bbbbbbbbbbb'],
    })

    await ui.click(boxes()[0])
    await ui.click(ui.$('button[aria-label="Clear selection"]'))
    expect(ui.$('.selection-bar')).toBeNull()
  })

  it('clears the selection when the filter changes', async () => {
    mine()
    await open()
    await ui.click(ui.$('.video-card input[type=checkbox]'))
    expect(ui.$('.selection-bar')).not.toBeNull()
    await ui.click(filter('Archived'))
    expect(ui.$('.selection-bar')).toBeNull()
  })

  it('reloads the list after a card action', async () => {
    mine()
    await open()
    await ui.click(ui.$('.video-cta'))
    expect(ops()).toEqual(['channel', 'archive', 'channel'])
  })
})
