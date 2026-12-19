// @vitest-environment jsdom
// The watch page: loading and 404, the archived video with the player, autoplay, theater mode, actions and every pending state.
import { act, forwardRef, useImperativeHandle, type Ref } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Item } from '../../../contracts/src/client'
import type { VideoCard, VideoDetail, VideoSettings } from '../../../contracts/src/videos'
import { fakeApi, item, mount, state, type Call } from '../dom.test-utils'
import { compact, date } from './format'
import type { PlayerHandle, PlayerProps } from './Player'
import type { VideoProps } from './Videos'
import { Watch } from './Watch'

// A light Player that records its props, unless a test asks for the real one.
const player = vi.hoisted(() => ({
  props: null as PlayerProps | null,
  real: false,
  seek: (() => {}) as (t: number) => void,
}))
vi.mock('./Player', async (importOriginal) => {
  const real = await importOriginal<typeof import('./Player')>()
  function Stub({ innerRef, ...props }: PlayerProps & { innerRef: Ref<PlayerHandle> }) {
    useImperativeHandle(innerRef, () => ({ seek: (t) => player.seek(t), time: () => 0 }))
    player.props = props
    return <div className="player-stub" />
  }
  return {
    ...real,
    Player: forwardRef<PlayerHandle, PlayerProps>((props, ref) =>
      player.real ? <real.Player {...props} ref={ref} /> : <Stub {...props} innerRef={ref} />,
    ),
  }
})

const card = (over: Partial<VideoCard> = {}): VideoCard => ({
  id: 'n1',
  title: 'Next one',
  channel: 'UC1',
  channelName: 'Chan',
  published: null,
  approximate: false,
  duration: 60,
  kind: 'video',
  views: null,
  thumb: null,
  gone: null,
  state: 'done',
  item: 'f2',
  mine: true,
  audio: false,
  progress: null,
  download: null,
  error: null,
  ...over,
})
const file = {
  item: 'f1',
  name: 'A talk.mp4',
  size: 1000,
  head: 3,
  mount: null,
  width: 1920,
  height: 1080,
  vcodec: 'avc1',
  acodec: 'mp4a',
}
const video = (over: Partial<VideoDetail> = {}): VideoDetail => ({
  ...card({
    id: 'v1',
    title: 'A talk',
    duration: 100,
    thumb: 'th1',
    item: 'f1',
    views: 2000,
    published: '2026-12-01T12:00:00Z',
    approximate: true,
    progress: { position: 42, duration: 100, watched: false },
  }),
  description: 'Intro at 1:05 and more.',
  tags: ['talks', 'science'],
  likes: 1500,
  chapters: [
    { start: 0, end: 60, title: 'Intro' },
    { start: 60, end: 100, title: 'Main part' },
  ],
  sponsor: [{ start: 10, end: 20, category: 'sponsor' }],
  subtitles: [],
  file,
  comments: null,
  channelInfo: { id: 'UC1', title: 'Chan', handle: '@chan', avatar: 'av1' },
  playlist: null,
  upNext: [card()],
  url: 'https://www.youtube.com/watch?v=v1',
  ...over,
})
const settings = (over: Partial<VideoSettings> = {}): VideoSettings => ({
  folder: null,
  folderName: null,
  preset: 'compatible',
  height: 1080,
  subLangs: [],
  autoSubs: false,
  autoplay: true,
  sponsor: 'skip',
  watchedAt: 0.9,
  paused: false,
  ...over,
})

let ui: ReturnType<typeof mount>
let api: ReturnType<typeof fakeApi>
let answers: Record<string, unknown>
const go = vi.fn()
const share = vi.fn()
const notify = vi.fn()
const refresh = vi.fn(async () => {})
const seek = vi.fn()
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})
const shared = item({ id: 'f1', name: 'A talk.mp4' })

beforeEach(() => {
  ui = mount()
  failures.length = 0
  player.props = null
  player.real = false
  player.seek = seek
  localStorage.clear()
  document.title = ''
  answers = { video: video(), settings: settings() }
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

const open = (
  over: Partial<VideoProps & { id: string; playlist?: string }> = {},
  items: Item[] = [shared],
) =>
  ui.render(
    <Watch
      s={state(items)}
      go={go}
      refresh={refresh}
      run={run}
      parts={[]}
      share={share}
      notify={notify}
      id="v1"
      {...over}
    />,
  )
const posts = () => api.posts()
const ops = () => posts().map((b) => b.op)
const props = () => player.props!
const deferred = () => {
  let resolve!: (v: unknown) => void
  const promise = new Promise((r) => (resolve = r))
  return { promise, resolve }
}
const tick = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms)
  })

describe('loading', () => {
  it('shows Loading, then the video with the player', async () => {
    const v = deferred()
    answers.video = () => v.promise
    await open()
    expect(ui.$('[role=status]')!.textContent).toBe('Loading…')
    expect(player.props).toBeNull()
    await act(async () => v.resolve(video()))
    expect(posts()).toEqual([{ op: 'video', id: 'v1' }, { op: 'settings' }])
    expect(ui.$('h1')!.textContent).toBe('A talk')
    expect(document.title).toBe('A talk')
    expect(props()).toMatchObject({
      src: '/api/v1/download/f1?v=3',
      poster: '/api/v1/video-assets/th1',
      title: 'A talk',
      channel: 'Chan',
      audio: false,
      short: false,
      sponsorMode: 'skip',
      start: 42,
      theater: false,
      globalKeys: true,
      notify,
    })
    expect(props().chapters).toHaveLength(2)
    expect(props().sponsor).toEqual([{ start: 10, end: 20, category: 'sponsor' }])
    expect(props().subtitles).toEqual([])
    expect(props().onNext).toEqual(expect.any(Function))
    expect(ui.$('.watch')!.className).toBe('watch')
  })

  it('marks sponsors until the settings arrive, and starts over near the end', async () => {
    const s = deferred()
    answers.settings = () => s.promise
    answers.video = video({ thumb: null, progress: { position: 95, duration: 100, watched: false } })
    await open()
    expect(props().sponsorMode).toBe('mark')
    expect(props().poster).toBeUndefined()
    expect(props().start).toBe(0)
    expect(ui.$<HTMLInputElement>('.side-panel input[type=checkbox]')!.checked).toBe(false)
    await act(async () => s.resolve(settings({ sponsor: 'off', autoplay: true })))
    expect(props().sponsorMode).toBe('off')
    expect(ui.$<HTMLInputElement>('.side-panel input[type=checkbox]')!.checked).toBe(true)
  })

  it('asks for the video within its playlist', async () => {
    await open({ playlist: 'PL1' })
    expect(posts()[0]).toEqual({ op: 'video', id: 'v1', playlist: 'PL1' })
  })

  it('says when the video isn’t available', async () => {
    answers.video = () => Response.json({ error: 'Not found' }, { status: 404 })
    await open()
    expect(ui.$('.empty h2')!.textContent).toBe('This video isn’t available')
    expect(ui.$('.empty')!.textContent).toContain('It isn’t archived where you can see it.')
    expect(failures).toEqual([])
    await ui.click(ui.byText('Back to Videos'))
    expect(go).toHaveBeenCalledWith('/videos')
  })

  it('reports other failures', async () => {
    answers.video = () => Response.json({ error: 'Server trouble' }, { status: 500 })
    await open()
    expect(failures).toEqual(['Server trouble'])
    expect(ui.$('[role=status]')!.textContent).toBe('Loading…')
    expect(ops()).toEqual(['video'])
  })
})

describe('the archived video', () => {
  it('saves progress through the progress op and ignores failures', async () => {
    await open()
    await act(async () => props().onProgress!(30, 100))
    expect(posts().at(-1)).toEqual({ op: 'progress', id: 'v1', position: 30, duration: 100 })
    answers.progress = () => Response.json({ error: 'Offline' }, { status: 503 })
    await act(async () => props().onProgress!(31, 100))
    await ui.flush()
    expect(posts().at(-1)).toEqual({ op: 'progress', id: 'v1', position: 31, duration: 100 })
    expect(failures).toEqual([])
  })

  it('passes the playback time to the side panel', async () => {
    await open()
    await ui.click(ui.byText('Chapters', '[role=tab]'))
    expect(ui.$('ol.chapters li.current')!.textContent).toContain('Intro')
    await act(async () => props().onTime!(75))
    expect(ui.$('ol.chapters li.current')!.textContent).toContain('Main part')
    // Chapters seek the player.
    await ui.click(ui.$$('ol.chapters button')[1])
    expect(seek).toHaveBeenCalledWith(60)
  })

  it('counts down to the next video after the end, then plays it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    answers.video = video({ playlist: { id: 'PL1', title: 'Talks', position: 1, count: 3 } })
    await open()
    await act(async () => props().onEnded!())
    expect(ui.$('.up-next-overlay')!.textContent).toContain('Up next in 5: Next one')
    expect(ui.$('.up-next-overlay strong')!.textContent).toBe('Next one')
    for (const n of [4, 3, 2, 1, 0]) {
      await tick(1000)
      expect(ui.$('.up-next-overlay p')!.textContent).toBe(`Up next in ${n}: Next one`)
    }
    expect(go).toHaveBeenCalledWith('/videos/watch/n1/PL1')
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('cancels the countdown, or plays the next video now', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await open()
    await act(async () => props().onEnded!())
    await tick(1000)
    await ui.click(ui.byText('Cancel', '.up-next-overlay button'))
    expect(ui.$('.up-next-overlay')).toBeNull()
    await tick(10000)
    expect(go).not.toHaveBeenCalled()
    await act(async () => props().onEnded!())
    await ui.click(ui.byText('Play now'))
    expect(go).toHaveBeenCalledWith('/videos/watch/n1')
    // Next (Shift+N and the media keys) goes there too.
    act(() => props().onNext!())
    expect(go).toHaveBeenCalledTimes(2)
  })

  it('doesn’t count down with autoplay off or nothing up next', async () => {
    answers.settings = settings({ autoplay: false })
    await open()
    await act(async () => props().onEnded!())
    expect(ui.$('.up-next-overlay')).toBeNull()
    await ui.unmount()
    ui = mount()
    answers.settings = settings()
    answers.video = video({ upNext: [] })
    await open()
    expect(props().onNext).toBeUndefined()
    await act(async () => props().onEnded!())
    expect(ui.$('.up-next-overlay')).toBeNull()
  })

  it('switches theater mode and remembers it', async () => {
    localStorage.setItem('videos.theater', '1')
    await open()
    expect(ui.$('.watch')!.className).toBe('watch theater')
    expect(props().theater).toBe(true)
    await act(async () => props().onTheater!())
    expect(localStorage.getItem('videos.theater')).toBe('0')
    expect(ui.$('.watch')!.className).toBe('watch')
    expect(props().theater).toBe(false)
    await act(async () => props().onTheater!())
    expect(localStorage.getItem('videos.theater')).toBe('1')
    expect(ui.$('.watch')!.className).toBe('watch theater')
  })

  it('lays out shorts without theater mode', async () => {
    localStorage.setItem('videos.theater', '1')
    answers.video = video({ kind: 'short' })
    await open()
    expect(ui.$('.watch')!.className).toBe('watch short')
    expect(props().short).toBe(true)
    // Descriptions start collapsed for shorts too.
    expect(ui.$('.description-body')!.className).toBe('description-body clamped')
  })

  it('passes the audio flag', async () => {
    answers.video = video({ audio: true })
    await open()
    expect(props().audio).toBe(true)
  })

  it('shows a banner when the video is gone from YouTube', async () => {
    answers.video = video({ gone: { since: '2026-11-02T12:00:00Z', availability: 'removed' } })
    await open()
    expect(ui.$('.banner[role=note]')!.textContent).toBe(
      ` No longer on YouTube since ${date('2026-11-02T12:00:00Z')}. YouTube says it was removed. Your archived copy is safe.`,
    )
    await ui.unmount()
    ui = mount()
    answers.video = video({ gone: { since: '', availability: 'removed' }, file: null, state: null })
    await open()
    expect(ui.$('.banner[role=note]')!.textContent).toBe(
      ' No longer on YouTube. YouTube says it was removed. ',
    )
    expect(ui.$('.pending-body')!.textContent).toBe(
      'This video isn’t archived, and it’s no longer on YouTube.',
    )
    expect(ui.$('.pending-body button')).toBeNull()
  })

  it('shows the channel, date, views, likes and the actions', async () => {
    await open()
    const chip = ui.$('.channel-chip')!
    expect(chip.querySelector('img')!.getAttribute('src')).toBe('/api/v1/video-assets/av1')
    expect(chip.textContent).toBe('Chan')
    await ui.click(chip)
    expect(go).toHaveBeenCalledWith('/videos/channel/UC1')
    const meta = ui.$$('.watch-meta > span.muted')
    expect(meta[0].textContent).toBe(`About ${date('2026-12-01T12:00:00Z')} · ${compact(2000)} views`)
    expect(meta[1].textContent).toBe(` ${compact(1500)} likes`)
    expect(ui.byText('Download', 'a')!.getAttribute('href')).toBe('/api/v1/download/f1?save')
    const youtube = ui.byText('Open on YouTube', 'a')!
    expect(youtube.getAttribute('href')).toBe('https://www.youtube.com/watch?v=v1')
    expect(youtube.getAttribute('target')).toBe('_blank')
    expect(youtube.getAttribute('rel')).toBe('noreferrer noopener')
    await ui.click(ui.byText('Open in Drive'))
    expect(go).toHaveBeenLastCalledWith('/preview/f1')
    await ui.click(ui.byText('Share'))
    expect(share).toHaveBeenCalledWith(shared)
  })

  it('shows the channel initial, or just its name, and leaves out unknown counts', async () => {
    answers.video = video({
      channelInfo: { id: 'UC1', title: 'Zed', handle: null, avatar: null },
      published: '2026-12-01T12:00:00Z',
      approximate: false,
      views: null,
      likes: null,
    })
    await open()
    expect(ui.$('.channel-chip .avatar-blank')!.textContent).toBe('Z')
    expect(ui.$$('.watch-meta > span.muted').map((s) => s.textContent)).toEqual([
      date('2026-12-01T12:00:00Z'),
    ])
    await ui.unmount()
    ui = mount()
    answers.video = video({ channelInfo: null, channelName: 'Plain name', published: null, views: 5 })
    await open()
    expect(ui.$('.channel-chip')).toBeNull()
    expect(ui.$('.watch-meta > span:not(.muted)')!.textContent).toBe('Plain name')
    expect(ui.$('.watch-meta > span.muted')!.textContent).toBe(compact(5) + ' views')
    await ui.unmount()
    ui = mount()
    answers.video = video({ channelInfo: null, channelName: '' })
    await open()
    expect(ui.$('.watch-meta > span:not(.muted)')).toBeNull()
  })

  it('offers Share only when the file is in the drive listing', async () => {
    await open({}, [item({ id: 'other' })])
    expect(ui.byText('Share')).toBeUndefined()
    expect(ui.byText('Open in Drive')).toBeDefined()
  })

  it('marks the video as watched and back', async () => {
    await open()
    const button = () => ui.byText('atched')!
    expect(button().textContent).toBe(' Mark as watched')
    expect(button().getAttribute('aria-pressed')).toBe('false')
    answers.video = video({ progress: { position: 100, duration: 100, watched: true } })
    await ui.click(button())
    expect(posts().slice(-2)).toEqual([
      { op: 'watched', ids: ['v1'], value: true },
      { op: 'video', id: 'v1' },
    ])
    expect(button().textContent).toBe(' Watched')
    expect(button().getAttribute('aria-pressed')).toBe('true')
    answers.video = video()
    await ui.click(button())
    expect(posts().at(-2)).toEqual({ op: 'watched', ids: ['v1'], value: false })
    expect(button().textContent).toBe(' Mark as watched')
  })

  it('shows the description with timestamps that seek, and the tags under Show more', async () => {
    await open()
    const about = ui.$('section.watch-description')!
    expect(about.getAttribute('aria-label')).toBe('Description')
    expect(about.querySelector('.description')!.textContent).toBe('Intro at 1:05 and more.')
    // A short description isn't faded, but the tags wait behind Show more.
    expect(ui.$('.description-body')!.className).toBe('description-body clamped')
    expect(ui.$('ul.chips')).toBeNull()
    await ui.click(ui.$('button.timestamp'))
    expect(seek).toHaveBeenCalledWith(65)
    const more = ui.byText('Show more')!
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(more.getAttribute('aria-controls')).toBe(ui.$('.description-body')!.id)
    await ui.click(more)
    expect(ui.$('.description-body')!.className).toBe('description-body')
    expect(ui.$$('ul.chips li').map((l) => l.textContent)).toEqual(['talks', 'science'])
    expect(ui.$('ul.chips')!.getAttribute('aria-label')).toBe('Tags')
    expect(more.textContent).toBe('Show less')
    expect(more.getAttribute('aria-expanded')).toBe('true')
    await ui.click(more)
    expect(ui.$('ul.chips')).toBeNull()
  })

  it('collapses a description longer than four lines to four, faded, with Show more', async () => {
    answers.video = video({ description: 'one\ntwo\nthree\nfour\nfive', tags: [] })
    await open()
    const body = ui.$('.description-body')!
    expect(body.className).toBe('description-body clamped fade')
    expect(body.style.getPropertyValue('--lines')).toBe('4')
    await ui.click(ui.byText('Show more'))
    expect(body.className).toBe('description-body')
  })

  it('measures wrapped lines: an overflowing description gets Show more', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200)
    const client = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(96)
    try {
      answers.video = video({ description: 'x'.repeat(400), tags: [] })
      await open()
      expect(ui.$('.description-body')!.className).toBe('description-body clamped fade')
      expect(ui.byText('Show more')).toBeDefined()
    } finally {
      height.mockRestore()
      client.mockRestore()
    }
  })

  it('shows at most 30 tags, no Show more for a short description alone, and leaves out an empty one', async () => {
    answers.video = video({
      description: 'x'.repeat(400),
      tags: Array.from({ length: 40 }, (_, i) => 't' + i),
    })
    await open()
    await ui.click(ui.byText('Show more'))
    expect(ui.$$('ul.chips li')).toHaveLength(30)
    await ui.unmount()
    ui = mount()
    answers.video = video({ description: 'Only text', tags: [] })
    await open()
    expect(ui.$('ul.chips')).toBeNull()
    expect(ui.byText('Show more')).toBeUndefined()
    expect(ui.$('.description-body')!.className).toBe('description-body clamped')
    await ui.unmount()
    ui = mount()
    answers.video = video({ description: '', tags: [] })
    await open()
    expect(ui.$('.watch-description')).toBeNull()
  })

  it('saves the autoplay choice from the side panel', async () => {
    answers.saveSettings = (call: Call) => settings({ autoplay: call.body.autoplay })
    await open()
    const box = ui.$<HTMLInputElement>('.side-panel input[type=checkbox]')!
    expect(box.checked).toBe(true)
    await ui.click(box)
    expect(posts().at(-1)).toEqual({ op: 'saveSettings', autoplay: false })
    expect(box.checked).toBe(false)
  })

  it('works with the real player', async () => {
    player.real = true
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    await open()
    const media = ui.$<HTMLVideoElement>('video')!
    expect(media.getAttribute('src')).toBe('/api/v1/download/f1?v=3')
    expect(media.getAttribute('poster')).toBe('/api/v1/video-assets/th1')
    expect(ui.$('[aria-label="Play (k)"]')).not.toBeNull()
    expect(ui.$('[aria-label="Theater mode (t)"]')!.getAttribute('aria-pressed')).toBe('false')
    await ui.click(ui.$('[aria-label="Theater mode (t)"]'))
    expect(ui.$('.watch')!.className).toBe('watch theater')
    // The description's timestamps seek the real player.
    await ui.click(ui.$('button.timestamp'))
    expect(media.currentTime).toBe(65)
    expect(play).toHaveBeenCalled()
    play.mockRestore()
  })
})

describe('videos that aren’t archived', () => {
  const pending = (over: Partial<VideoDetail>) => video({ file: null, item: null, ...over })
  const body = () => ui.$('.pending-body')!

  it('shows the download in progress and cancels it', async () => {
    answers.video = pending({
      state: 'downloading',
      download: { phase: 'video', progress: 0.425, speed: 4_200_000, eta: 125 },
    })
    await open()
    expect(ui.$('.player.pending .player-art')!.getAttribute('src')).toBe('/api/v1/video-assets/th1')
    expect(body().querySelector('p.row')!.textContent).toBe(' Downloading video · 42%')
    const bar = ui.$<HTMLProgressElement>('progress')!
    expect(bar.value).toBe(0.425)
    expect(bar.getAttribute('aria-label')).toBe('Download progress')
    expect(bar.textContent).toBe('42%')
    expect(body().querySelector('p.muted')!.textContent).toBe('4.2 MB/s · 2 min left')
    // No watched, download, Drive or Share actions without a file.
    expect(ui.byText('atched')).toBeUndefined()
    expect(ui.byText('Open in Drive')).toBeUndefined()
    expect(ui.byText('Share')).toBeUndefined()
    expect(ui.byText('Download', 'a')).toBeUndefined()
    expect(ui.$('button.timestamp')).toBeNull()
    expect(ui.$('.description')!.textContent).toBe('Intro at 1:05 and more.')
    answers.video = pending({ state: null })
    await ui.click(ui.byText('Cancel download'))
    expect(posts().slice(-2)).toEqual([
      { op: 'cancel', ids: ['v1'] },
      { op: 'video', id: 'v1' },
    ])
    expect(body().textContent).toContain('This video isn’t archived yet.')
  })

  it('shows a download without details', async () => {
    answers.video = pending({ state: 'downloading', download: null, thumb: null })
    await open()
    expect(ui.$('.player-art')).toBeNull()
    expect(body().querySelector('p.row')!.textContent).toBe(' Downloading')
    expect(ui.$('progress')).toBeNull()
    expect(body().querySelector('p.muted')!.textContent).toBe('')
    await ui.unmount()
    ui = mount()
    answers.video = pending({
      state: 'downloading',
      download: { phase: null, progress: 0.5, speed: null, eta: null },
    })
    await open()
    expect(body().querySelector('p.row')!.textContent).toBe(' Downloading · 50%')
  })

  it('shows a queued download and cancels it', async () => {
    answers.video = pending({ state: 'queued' })
    await open()
    expect(body().querySelector('p')!.textContent).toBe(
      'Waiting to download. It will play here once it’s archived.',
    )
    await ui.click(ui.byText('Cancel download'))
    expect(posts().at(-2)).toEqual({ op: 'cancel', ids: ['v1'] })
  })

  it('retries a failed download', async () => {
    answers.video = pending({ state: 'failed', error: 'This video is private.' })
    await open()
    expect(body().querySelector('p')!.textContent).toBe('The download failed: This video is private.')
    await ui.click(ui.byText('Retry'))
    expect(posts().slice(-2)).toEqual([
      { op: 'retry', ids: ['v1'] },
      { op: 'video', id: 'v1' },
    ])
    await ui.unmount()
    ui = mount()
    answers.video = pending({ state: 'failed', error: null })
    await open()
    expect(body().querySelector('p')!.textContent).toBe('The download failed.')
  })

  it('archives a removed video again', async () => {
    answers.video = pending({ state: 'deleted' })
    await open()
    expect(body().querySelector('p')!.textContent).toBe('You removed this video from your archive.')
    await ui.click(ui.byText('Archive again'))
    expect(posts().at(-2)).toEqual({ op: 'retry', ids: ['v1'] })
  })

  it('restores an archived file from trash', async () => {
    answers.video = pending({ state: 'done', trashed: true })
    await open()
    expect(body().querySelector('p')!.textContent).toBe('The archived file is in trash.')
    await ui.click(ui.byText('Restore from trash'))
    expect(posts().at(-2)).toEqual({ op: 'restore', ids: ['v1'] })
  })

  it('allows archiving an ignored video', async () => {
    answers.video = pending({ state: 'ignored' })
    await open()
    expect(body().querySelector('p')!.textContent).toBe('You chose not to archive this video.')
    await ui.click(ui.byText('Allow archiving'))
    expect(posts().at(-2)).toEqual({ op: 'ignore', ids: ['v1'], value: false })
  })

  it('adds a video it doesn’t know by its link, and archives a listed one', async () => {
    answers.video = pending({ state: null })
    await open()
    // Once added, the video is listed, and Archive it archives it.
    answers.video = pending({ state: 'listed' })
    await ui.click(ui.byText('Archive it'))
    expect(posts().slice(-2)).toEqual([
      { op: 'add', link: 'https://www.youtube.com/watch?v=v1' },
      { op: 'video', id: 'v1' },
    ])
    await ui.click(ui.byText('Archive it'))
    expect(posts().at(-2)).toEqual({ op: 'archive', ids: ['v1'] })
  })

  it('reports a failed action', async () => {
    answers.video = pending({ state: 'failed' })
    answers.retry = () => Response.json({ error: 'Not yours' }, { status: 403 })
    await open()
    await ui.click(ui.byText('Retry'))
    expect(failures).toEqual(['Not yours'])
  })

  it('checks back every 3 seconds while queued or downloading, until it plays', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    answers.video = pending({ state: 'queued' })
    await open()
    expect(ops()).toEqual(['video', 'settings'])
    await tick(2999)
    expect(ops()).toHaveLength(2)
    await tick(1)
    expect(ops()).toEqual(['video', 'settings', 'video'])
    answers.video = pending({
      state: 'downloading',
      download: { phase: 'merging', progress: null, speed: null, eta: null },
    })
    await tick(3000)
    expect(body().querySelector('p.row')!.textContent).toBe(' Merging')
    // A failed check is ignored and the next one still runs.
    answers.video = () => Response.json({ error: 'Busy' }, { status: 503 })
    await tick(3000)
    expect(failures).toEqual([])
    // Hidden pages don't check.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    await tick(3000)
    Reflect.deleteProperty(document, 'visibilityState')
    expect(ops().filter((o) => o === 'video')).toHaveLength(4)
    answers.video = video()
    await tick(3000)
    expect(props().src).toBe('/api/v1/download/f1?v=3')
    expect(ops().filter((o) => o === 'video')).toHaveLength(5)
    await tick(30000)
    expect(ops().filter((o) => o === 'video')).toHaveLength(5)
  })

  it('doesn’t check back for other states', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    answers.video = pending({ state: 'failed' })
    await open()
    await tick(30000)
    expect(ops()).toEqual(['video', 'settings'])
  })
})
