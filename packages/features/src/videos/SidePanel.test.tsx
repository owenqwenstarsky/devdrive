// @vitest-environment jsdom
// The watch page's side panel: Up next, Chapters, the Transcript (loadTranscript, cueAt, search, follow, seek) and Comments.
import { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedComment, VideoCard, VideoDetail } from '../../../contracts/src/videos'
import { fakeApi, mount, type Call } from '../dom.test-utils'
import { ago } from './format'
import { cueAt, loadTranscript, SidePanel } from './SidePanel'

const vtt = `WEBVTT

00:00:01.000 --> 00:00:04.000
Hello <b>world</b>

00:00:05.000 --> 00:00:08.000
Second line

00:00:09.000 --> 00:00:10.000
<c></c>

00:00:12.000 --> 00:00:15.000
Another hello &amp; more
`

const card = (over: Partial<VideoCard> = {}): VideoCard => ({
  id: 'n1',
  title: 'Next one',
  channel: 'UC1',
  channelName: 'Channel',
  published: null,
  approximate: false,
  duration: 120,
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
const detail = (over: Partial<VideoDetail> = {}): VideoDetail => ({
  ...card({ id: 'v1', title: 'This one' }),
  description: '',
  tags: [],
  likes: null,
  chapters: [],
  sponsor: [],
  subtitles: [],
  file: null,
  comments: null,
  channelInfo: null,
  playlist: null,
  upNext: [],
  url: 'https://www.youtube.com/watch?v=v1',
  ...over,
})
const chapters = [
  { start: 0, end: 60, title: 'Intro' },
  { start: 60, end: 120, title: 'Main part' },
]
const subtitles = [
  { lang: 'en', auto: true, name: 'English', asset: 'sub-auto' },
  { lang: 'en', auto: false, name: 'English', asset: 'sub-en' },
]

let ui: ReturnType<typeof mount>
let api: ReturnType<typeof fakeApi>
let answer: (call: Call) => unknown
const seek = vi.fn()
const go = vi.fn()
const setAutoplay = vi.fn()
const scrollIntoView = vi.fn()

beforeAll(() => {
  Element.prototype.scrollIntoView = scrollIntoView
})
afterAll(() => {
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})
beforeEach(() => {
  ui = mount()
  answer = (call) => (call.url.endsWith('/sub-en') ? new Response(vtt) : [])
  api = fakeApi((call) => answer(call))
})
afterEach(async () => {
  await ui.unmount()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const open = (v: VideoDetail, time = 0, autoplay = true) =>
  ui.render(
    <SidePanel v={v} time={time} seek={seek} go={go} autoplay={autoplay} setAutoplay={setAutoplay} />,
  )
const tabs = () => ui.$$('[role=tab]').map((t) => t.textContent)
const tab = (name: string) => ui.click(ui.byText(name, '[role=tab]'))
const cues = () => ui.$$('ol.cues li').map((li) => li.querySelector('span:last-child')!.textContent)

describe('loadTranscript', () => {
  it('fetches the stored WebVTT and returns cues with plain text, dropping empty ones', async () => {
    expect(await loadTranscript('sub-en')).toEqual([
      { start: 1, end: 4, text: 'Hello world' },
      { start: 5, end: 8, text: 'Second line' },
      { start: 12, end: 15, text: 'Another hello & more' },
    ])
    expect(api.calls[0].url).toBe('/api/v1/video-assets/sub-en')
    expect(api.calls[0].init!.headers).toEqual({ 'x-devdrive': '1' })
  })
  it('fails when the file can’t be loaded', async () => {
    answer = () => new Response('', { status: 404 })
    await expect(loadTranscript('sub-en')).rejects.toThrow('Couldn’t load the transcript')
  })
})

describe('cueAt', () => {
  const list = [
    { start: 1, end: 4, text: 'a' },
    { start: 5, end: 8, text: 'b' },
    { start: 12, end: 15, text: 'c' },
  ]
  it('finds the cue playing, or the last one before the time', () => {
    expect(cueAt([], 3)).toBe(-1)
    expect(cueAt(list, 0.5)).toBe(-1)
    expect(cueAt(list, 1)).toBe(0)
    expect(cueAt(list, 4.5)).toBe(0)
    expect(cueAt(list, 5)).toBe(1)
    expect(cueAt(list, 10)).toBe(1)
    expect(cueAt(list, 12)).toBe(2)
    expect(cueAt(list, 999)).toBe(2)
  })
})

describe('tabs', () => {
  it('shows only Up next when there is nothing else', async () => {
    await open(detail())
    expect(tabs()).toEqual(['Up next'])
    expect(ui.$('[role=tab]')!.getAttribute('aria-selected')).toBe('true')
    expect(ui.$('aside')!.getAttribute('aria-label')).toBe('More about this video')
  })
  it('adds Chapters, Transcript and Comments when the video has them, and names a playlist', async () => {
    await open(
      detail({
        chapters,
        subtitles,
        comments: 'comments-1',
        playlist: { id: 'PL1', title: 'Talks', position: 2, count: 9 },
      }),
    )
    expect(tabs()).toEqual(['Playlist', 'Chapters', 'Transcript', 'Comments'])
    await tab('Chapters')
    expect(ui.byText('Chapters', '[role=tab]')!.getAttribute('aria-selected')).toBe('true')
    expect(ui.byText('Chapters', '[role=tab]')!.getAttribute('aria-pressed')).toBe('true')
    expect(ui.byText('Playlist', '[role=tab]')!.getAttribute('aria-selected')).toBe('false')
  })
  it('falls back to Up next when the chosen tab goes away', async () => {
    await open(detail({ chapters }))
    await tab('Chapters')
    expect(ui.$('ol.chapters')).not.toBeNull()
    await open(detail())
    expect(ui.$('ol.chapters')).toBeNull()
    expect(ui.$('[role=tab]')!.getAttribute('aria-selected')).toBe('true')
    expect(ui.$('[role=tabpanel]')!.textContent).toContain('Nothing else to play here.')
  })
})

describe('Up next', () => {
  it('lists the next videos, opens them and switches autoplay', async () => {
    await open(
      detail({ upNext: [card(), card({ id: 'n2', title: 'Later one', channelName: 'Other' })] }),
    )
    const items = ui.$$('.up-next-item')
    expect(
      items.map((b) => [b.querySelector('.title')!.textContent, b.querySelector('.muted')!.textContent]),
    ).toEqual([
      ['Next one', 'Channel'],
      ['Later one', 'Other'],
    ])
    expect(items[0].querySelector('.thumb')).not.toBeNull()
    await ui.click(items[1])
    expect(go).toHaveBeenCalledWith('/videos/watch/n2')
    const box = ui.$<HTMLInputElement>('input[type=checkbox]')!
    expect(box.checked).toBe(true)
    await ui.click(box)
    expect(setAutoplay).toHaveBeenCalledWith(false)
    await open(detail({ upNext: [card()] }), 0, false)
    expect(box.checked).toBe(false)
    await ui.click(box)
    expect(setAutoplay).toHaveBeenLastCalledWith(true)
  })
  it('shows the playlist with its position and keeps it when opening the next video', async () => {
    await open(
      detail({ playlist: { id: 'PL1', title: 'Talks', position: 2, count: 9 }, upNext: [card()] }),
    )
    expect(ui.$('[role=tabpanel] p.muted')!.textContent).toBe('Talks · 2 of 9')
    await ui.click(ui.byText('Talks'))
    expect(go).toHaveBeenCalledWith('/videos/playlist/PL1')
    await ui.click(ui.$('.up-next-item'))
    expect(go).toHaveBeenLastCalledWith('/videos/watch/n1/PL1')
  })
  it('says when there is nothing else to play', async () => {
    await open(detail())
    expect(ui.$('.up-next')).toBeNull()
    expect(ui.$('[role=tabpanel] p.muted')!.textContent).toBe('Nothing else to play here.')
  })
})

describe('Chapters', () => {
  it('marks the current chapter and seeks to a chapter', async () => {
    await open(detail({ chapters }), 75)
    await tab('Chapters')
    const rows = ui.$$('ol.chapters li')
    expect(rows.map((r) => r.textContent)).toEqual(['0:00Intro', '1:00Main part'])
    expect(rows.map((r) => r.getAttribute('aria-current'))).toEqual([null, 'true'])
    expect(rows[1].className).toBe('current')
    await ui.click(rows[0].querySelector('button'))
    expect(seek).toHaveBeenCalledWith(0)
    await open(detail({ chapters }), 10)
    expect(ui.$$('ol.chapters li').map((r) => r.className)).toEqual(['current', ''])
  })
})

describe('Transcript', () => {
  it('loads the manual track, follows playback and seeks on click', async () => {
    let release!: () => void
    answer = (call) =>
      call.url.endsWith('/sub-en') ? new Promise((r) => (release = () => r(new Response(vtt)))) : []
    await open(detail({ subtitles }), 0)
    await tab('Transcript')
    expect(ui.$('[role=status]')!.textContent).toBe('Loading…')
    await act(async () => release())
    expect(api.calls.map((c) => c.url)).toEqual(['/api/v1/video-assets/sub-en'])
    expect(cues()).toEqual(['Hello world', 'Second line', 'Another hello & more'])
    expect(ui.$$('ol.cues .cue-time').map((t) => t.textContent)).toEqual(['0:01', '0:05', '0:12'])
    // Before the first cue nothing is current.
    expect(ui.$('ol.cues li.current')).toBeNull()
    expect(scrollIntoView).not.toHaveBeenCalled()
    await open(detail({ subtitles }), 6)
    expect(ui.$('ol.cues li.current')!.textContent).toContain('Second line')
    expect(ui.$('ol.cues li[aria-current=true]')!.getAttribute('data-cue')).toBe('1')
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(scrollIntoView.mock.contexts[0]).toBe(ui.$('[data-cue="1"]'))
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    await open(detail({ subtitles }), 13)
    expect(scrollIntoView).toHaveBeenCalledTimes(2)
    expect(scrollIntoView.mock.contexts[1]).toBe(ui.$('[data-cue="2"]'))
    // Turning Follow off stops scrolling.
    await ui.click(ui.$('.transcript input[type=checkbox]'))
    expect(ui.$<HTMLInputElement>('.transcript input[type=checkbox]')!.checked).toBe(false)
    await open(detail({ subtitles }), 2)
    expect(scrollIntoView).toHaveBeenCalledTimes(2)
    await ui.click(ui.$$('ol.cues button')[1])
    expect(seek).toHaveBeenCalledWith(5)
  })

  it('uses the automatic track when there is no other', async () => {
    answer = (call) => (call.url.endsWith('/sub-auto') ? new Response(vtt) : [])
    await open(detail({ subtitles: [subtitles[0]] }))
    await tab('Transcript')
    expect(api.calls[0].url).toBe('/api/v1/video-assets/sub-auto')
    expect(cues()).toHaveLength(3)
  })

  it('searches the transcript without scrolling', async () => {
    await open(detail({ subtitles }), 6)
    await tab('Transcript')
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    const search = ui.$<HTMLInputElement>('input[type=search]')!
    expect(search.getAttribute('aria-label')).toBe('Search the transcript')
    await ui.type(search, 'HELLO')
    expect(cues()).toEqual(['Hello world', 'Another hello & more'])
    expect(ui.$('.transcript p.muted')!.textContent).toBe('2 matches')
    // Matches keep their place in the whole transcript.
    expect(ui.$$('ol.cues li').map((li) => li.getAttribute('data-cue'))).toEqual(['0', '2'])
    await ui.type(search, ' second ')
    expect(cues()).toEqual(['Second line'])
    expect(ui.$('.transcript p.muted')!.textContent).toBe('1 match')
    await open(detail({ subtitles }), 13)
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    await ui.type(search, 'nothing')
    expect(cues()).toEqual([])
    expect(ui.$('.transcript p.muted')!.textContent).toBe('0 matches')
    await ui.type(search, '')
    expect(cues()).toHaveLength(3)
    expect(ui.$('.transcript p.muted')).toBeNull()
  })

  it('shows why the transcript didn’t load', async () => {
    answer = () => new Response('', { status: 500 })
    await open(detail({ subtitles }))
    await tab('Transcript')
    expect(ui.$('[role=tabpanel]')!.textContent).toBe('Couldn’t load the transcript')
  })

  it('ignores a transcript or error that arrives after leaving the tab', async () => {
    const pending: ((r: Response) => void)[] = []
    answer = () => new Promise<Response>((r) => pending.push(r))
    await open(detail({ subtitles }))
    await tab('Transcript')
    await tab('Up next')
    await tab('Transcript')
    await act(async () => {
      pending[0](new Response(vtt))
      pending[1](new Response('', { status: 500 }))
    })
    expect(ui.$('[role=tabpanel]')!.textContent).toBe('Couldn’t load the transcript')
    await tab('Up next')
  })
})

describe('Comments', () => {
  const saved: SavedComment[] = [
    { author: 'Ann', text: 'Great talk', likes: 1234, time: '2026-12-01T00:00:00Z', replies: 3 },
    { author: 'Bob', text: 'One reply', likes: null, time: null, replies: 1 },
    { author: 'Cy', text: 'Quiet', likes: 0, time: null, replies: 0 },
  ]
  const withComments = () => detail({ comments: 'comments-1' })

  it('loads the saved comments', async () => {
    let release!: () => void
    answer = () => new Promise((r) => (release = () => r(saved)))
    await open(withComments())
    await tab('Comments')
    expect(ui.$('[role=status]')!.textContent).toBe('Loading…')
    await act(async () => release())
    expect(api.calls[0]).toMatchObject({ url: '/api/v1/video-assets/comments-1', method: 'GET' })
    const rows = ui.$$('ol.comments > li')
    expect(rows.map((r) => r.querySelector('strong')!.textContent)).toEqual(['Ann', 'Bob', 'Cy'])
    expect(rows[0].querySelector('.row span.muted')!.textContent).toBe(ago(saved[0].time))
    expect(rows[1].querySelector('.row span.muted')).toBeNull()
    expect(rows.map((r) => r.querySelector('.description')!.textContent)).toEqual([
      'Great talk',
      'One reply',
      'Quiet',
    ])
    expect(rows[0].querySelector('.small')!.textContent).toBe(' 1.2K likes 3 replies')
    expect(rows[1].querySelector('.small')!.textContent).toBe(' 1 reply')
    expect(rows[2].querySelector('.small')!.textContent).toBe(' 0 likes')
  })

  it('says when no comments were saved, also for a malformed file', async () => {
    await open(withComments())
    await tab('Comments')
    expect(ui.$('[role=tabpanel]')!.textContent).toBe('No comments were saved.')
    await tab('Up next')
    answer = () => ({ not: 'a list' })
    await tab('Comments')
    expect(ui.$('[role=tabpanel]')!.textContent).toBe('No comments were saved.')
  })

  it('shows why the comments didn’t load', async () => {
    answer = () => Response.json({ error: 'Comments are gone' }, { status: 404 })
    await open(withComments())
    await tab('Comments')
    expect(ui.$('[role=tabpanel]')!.textContent).toBe('Comments are gone')
  })

  it('ignores comments or an error that arrive after leaving the tab', async () => {
    const pending: ((r: Response) => void)[] = []
    answer = () => new Promise<Response>((r) => pending.push(r))
    await open(withComments())
    await tab('Comments')
    await tab('Up next')
    await tab('Comments')
    await tab('Up next')
    await act(async () => {
      pending[0](Response.json(saved))
      pending[1](Response.json({ error: 'late' }, { status: 500 }))
    })
    expect(ui.$('ol.comments')).toBeNull()
    expect(ui.$('[role=tabpanel]')!.textContent).toContain('Nothing else to play here.')
  })
})
