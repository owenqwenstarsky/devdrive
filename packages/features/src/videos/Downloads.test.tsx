// @vitest-environment jsdom
// The download queue: sections, row details and actions, Retry all, pausing, the server pause banner, the empty state and polling.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bytes } from '../../../contracts/src/client'
import type { DownloadRow, Downloads, VideoCard, VideoStatus } from '../../../contracts/src/videos'
import { messages } from '../../../youtube/src/errors'
import { fakeApi, mount, state, type Call } from '../dom.test-utils'
import { DownloadsView } from './Downloads'
import { ago } from './format'

const card = (id: string, over: Partial<VideoCard> = {}): VideoCard => ({
  id,
  title: 'Video ' + id,
  channel: 'UC1',
  channelName: 'Chan',
  published: null,
  approximate: false,
  duration: 60,
  kind: 'video',
  views: null,
  thumb: null,
  gone: null,
  state: 'queued',
  item: null,
  mine: true,
  audio: false,
  progress: null,
  download: null,
  error: null,
  ...over,
})
const row = (id: string, over: Partial<DownloadRow> = {}): DownloadRow => ({
  copy: 'c-' + id,
  video: card(id),
  state: 'queued',
  priority: 0,
  attempts: 0,
  error: null,
  reason: null,
  source: null,
  queued: '2026-12-19T10:00:00Z',
  finished: null,
  bytes: null,
  download: null,
  ...over,
})
const status = (over: Partial<VideoStatus> = {}): VideoStatus => ({
  active: 0,
  queued: 0,
  failed: 0,
  paused: false,
  server: { paused: false, until: null, reason: null },
  ...over,
})
const downloads = (over: Partial<Downloads> = {}): Downloads => ({
  active: [],
  queued: [],
  failed: [],
  done: [],
  status: status(),
  ...over,
})
const full = () =>
  downloads({
    active: [
      row('a1', {
        state: 'downloading',
        source: 'Talks channel',
        download: { phase: 'audio', progress: 0.5, speed: 2_500_000, eta: 30 },
      }),
      row('a2', { state: 'downloading', download: null }),
    ],
    queued: [row('q1'), row('q2', { attempts: 2 }), row('q3', { attempts: 1 })],
    failed: [
      row('f1', { state: 'failed', error: 'Custom error', finished: '2026-12-19T09:00:00Z' }),
      row('f2', { state: 'failed', reason: 'private' }),
      row('f3', { state: 'failed', reason: 'weird' }),
    ],
    done: [
      row('d1', { state: 'done', bytes: 5_000_000, finished: '2026-12-19T08:00:00Z' }),
      row('d2', { state: 'done' }),
    ],
    status: status({ active: 2, queued: 3, failed: 3 }),
  })

let ui: ReturnType<typeof mount>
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

beforeEach(() => {
  ui = mount()
  failures.length = 0
  answers = { downloads: full() }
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

const open = () =>
  ui.render(
    <DownloadsView
      s={state()}
      go={go}
      refresh={vi.fn(async () => {})}
      run={run}
      parts={['videos', 'downloads']}
      share={vi.fn()}
      notify={vi.fn()}
    />,
  )
const posts = () => api.posts()
const section = (name: string) => ui.$(`section[aria-label="${name}"]`)!
const rowOf = (id: string) =>
  ui.$$('li.download-row').find((li) => li.querySelector('.video-title')!.textContent === 'Video ' + id)!
const buttons = (el: Element) => [...el.querySelectorAll('.actions button')].map((b) => b.textContent)
const small = (el: Element) => [...el.querySelectorAll('small')].map((s) => s.textContent)
const tick = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms)
  })

describe('the queue', () => {
  it('shows Loading, then every section with its count', async () => {
    let release!: (v: unknown) => void
    answers.downloads = () => new Promise((r) => (release = r))
    await open()
    expect(ui.$('[role=status]')!.textContent).toBe('Loading…')
    await act(async () => release(full()))
    expect(posts()).toEqual([{ op: 'downloads' }])
    expect(ui.$('h1')!.textContent).toBe('Downloads')
    expect(ui.$('p.lede')!.textContent).toBe('Downloading 2 · 3 queued · 3 failed')
    expect(ui.$$('section h2').map((h) => h.textContent)).toEqual([
      'Downloading 2',
      'Queued 3',
      'Failed 3',
      'Recently archived 2',
    ])
    expect(ui.$('.banner')).toBeNull()
  })

  it('shows what each row is doing', async () => {
    await open()
    expect(small(rowOf('a1'))).toEqual([
      'Chan · from Talks channel',
      'Downloading audio · 50% · 2.5 MB/s · under a minute left',
    ])
    const bar = rowOf('a1').querySelector('progress')!
    expect(bar.value).toBe(0.5)
    expect(bar.getAttribute('aria-label')).toBe('Download progress for Video a1')
    expect(small(rowOf('a2'))).toEqual(['Chan', 'Starting'])
    expect(rowOf('a2').querySelector('progress')!.hasAttribute('value')).toBe(false)
    expect(small(rowOf('q1'))).toEqual(['Chan', 'Queued ' + ago('2026-12-19T10:00:00Z')])
    expect(small(rowOf('q2'))[1]).toBe('Retrying after 2 attempts')
    expect(small(rowOf('q3'))[1]).toBe('Retrying after 1 attempt')
    expect(small(rowOf('f1'))[1]).toBe('Custom error · ' + ago('2026-12-19T09:00:00Z'))
    expect(small(rowOf('f2'))[1]).toBe(messages.private)
    expect(small(rowOf('f3'))[1]).toBe(messages.unknown)
    expect(small(rowOf('d1'))[1]).toBe(bytes(5_000_000) + ' · archived ' + ago('2026-12-19T08:00:00Z'))
    expect(small(rowOf('d2'))[1]).toBe('')
    expect(rowOf('a1').querySelector('.thumb')).not.toBeNull()
  })

  it('shows a phase without progress', async () => {
    answers.downloads = downloads({
      active: [
        row('a1', {
          state: 'downloading',
          download: { phase: 'merging', progress: null, speed: null, eta: null },
        }),
      ],
    })
    await open()
    expect(small(rowOf('a1'))[1]).toBe('Merging')
  })

  it('offers the right actions for each state', async () => {
    await open()
    expect(buttons(rowOf('a1'))).toEqual([' Cancel'])
    expect(rowOf('a1').querySelector('.actions button')!.getAttribute('aria-label')).toBe(
      'Cancel Video a1',
    )
    // The first queued video is already at the top.
    expect(buttons(rowOf('q1'))).toEqual([' Cancel'])
    expect(buttons(rowOf('q2'))).toEqual([' Move to top', ' Cancel'])
    expect(buttons(rowOf('f1'))).toEqual([' Retry', 'Don’t archive'])
    expect(buttons(rowOf('d1'))).toEqual([])
  })

  it('opens a video from its thumbnail or title', async () => {
    await open()
    await ui.click(rowOf('q2').querySelector<HTMLElement>('.download-thumb'))
    expect(go).toHaveBeenCalledWith('/videos/watch/q2')
    expect(rowOf('q2').querySelector('.download-thumb')!.getAttribute('aria-label')).toBe(
      'Open Video q2',
    )
    await ui.click(rowOf('d1').querySelector<HTMLElement>('.video-title'))
    expect(go).toHaveBeenLastCalledWith('/videos/watch/d1')
  })

  it('moves a video to the top, cancels, retries and ignores, reloading each time', async () => {
    await open()
    const click = async (id: string, text: string) => {
      await ui.click(
        [...rowOf(id).querySelectorAll('button')].find((b) => b.textContent!.includes(text)),
      )
      return posts().slice(-2)
    }
    expect(await click('q3', 'Move to top')).toEqual([
      { op: 'prioritize', id: 'q3' },
      { op: 'downloads' },
    ])
    expect(await click('a1', 'Cancel')).toEqual([{ op: 'cancel', ids: ['a1'] }, { op: 'downloads' }])
    expect(await click('q1', 'Cancel')).toEqual([{ op: 'cancel', ids: ['q1'] }, { op: 'downloads' }])
    expect(await click('f2', 'Retry')).toEqual([{ op: 'retry', ids: ['f2'] }, { op: 'downloads' }])
    expect(await click('f3', 'Don’t archive')).toEqual([
      { op: 'ignore', ids: ['f3'], value: true },
      { op: 'downloads' },
    ])
    expect(failures).toEqual([])
  })

  it('shows the queue as the server returns it after an action', async () => {
    await open()
    answers.downloads = downloads({ queued: [row('q3'), row('q1')] })
    await ui.click(ui.byText('Move to top'))
    expect(ui.$$('section[aria-label=Queued] .video-title').map((t) => t.textContent)).toEqual([
      'Video q3',
      'Video q1',
    ])
    expect(buttons(rowOf('q3'))).toEqual([' Cancel'])
    expect(ui.$('section[aria-label=Downloading]')).toBeNull()
  })

  it('reports a failed action', async () => {
    answers.cancel = () => Response.json({ error: 'Already finished' }, { status: 409 })
    await open()
    await ui.click(rowOf('a1').querySelector<HTMLElement>('button.small'))
    expect(failures).toEqual(['Already finished'])
  })

  it('retries every failed download at once, only when there are several', async () => {
    await open()
    await ui.click(ui.byText('Retry all', '[aria-label=Failed] button'))
    expect(posts().slice(-2)).toEqual([{ op: 'retry', ids: ['f1', 'f2', 'f3'] }, { op: 'downloads' }])
    answers.downloads = downloads({ failed: [row('f1', { state: 'failed' })] })
    await ui.click(ui.byText('Retry', '[aria-label=Failed] .download-row button'))
    expect(ui.byText('Retry all')).toBeUndefined()
    expect(section('Failed').querySelector('h2')!.textContent).toBe('Failed 1')
  })

  it('retries at most 500 at once', async () => {
    answers.downloads = downloads({
      failed: Array.from({ length: 501 }, (_, i) => row('f' + i, { state: 'failed' })),
    })
    await open()
    await ui.click(ui.byText('Retry all'))
    expect(posts().at(-2).ids).toHaveLength(500)
    expect(posts().at(-2).ids.at(-1)).toBe('f499')
  })
})

describe('pausing', () => {
  it('pauses and resumes the viewer’s own downloads', async () => {
    await open()
    expect(ui.byText('my downloads')!.textContent).toBe(' Pause my downloads')
    answers.downloads = downloads({ queued: [row('q1')], status: status({ paused: true }) })
    await ui.click(ui.byText('Pause my downloads'))
    expect(posts().slice(-2)).toEqual([{ op: 'pauseMine', paused: true }, { op: 'downloads' }])
    expect(ui.byText('my downloads')!.textContent).toBe(' Resume my downloads')
    expect(ui.$('p.lede')!.textContent).toBe('Your downloads are paused')
    answers.downloads = downloads({ queued: [row('q1')] })
    await ui.click(ui.byText('Resume my downloads'))
    expect(posts().at(-2)).toEqual({ op: 'pauseMine', paused: false })
    expect(ui.byText('my downloads')!.textContent).toBe(' Pause my downloads')
    expect(ui.$('p.lede')).toBeNull()
  })

  it('reports a failed pause', async () => {
    answers.pauseMine = () => Response.json({ error: 'Nope' }, { status: 500 })
    await open()
    await ui.click(ui.byText('Pause my downloads'))
    expect(failures).toEqual(['Nope'])
  })

  it('explains a server pause, with when it ends', async () => {
    const until = '2026-12-19T15:30:00Z'
    answers.downloads = downloads({
      queued: [row('q1')],
      status: status({
        queued: 1,
        paused: true,
        server: { paused: true, until, reason: 'rateLimited' },
      }),
    })
    await open()
    const time = new Date(until).toLocaleTimeString(undefined, { timeStyle: 'short' })
    expect(ui.$('p.lede')!.textContent).toBe('Paused: YouTube is limiting requests')
    expect(ui.$('.banner[role=note]')!.textContent).toBe(
      ` Paused: YouTube is limiting requests until ${time}. Downloads continue on their own afterwards.`,
    )
  })

  it('explains a server pause without an end time', async () => {
    answers.downloads = downloads({
      status: status({ server: { paused: true, until: null, reason: null } }),
    })
    await open()
    expect(ui.$('.banner[role=note]')!.textContent).toBe(
      ' Paused by an administrator. Downloads continue on their own afterwards.',
    )
  })
})

describe('the empty state and polling', () => {
  it('says when nothing is downloading', async () => {
    answers.downloads = downloads()
    await open()
    expect(ui.$('.empty h2')!.textContent).toBe('Nothing downloading')
    expect(ui.$('.empty')!.textContent).toContain('appear here while they download')
    expect(ui.$('section')).toBeNull()
    expect(ui.$('p.lede')).toBeNull()
  })

  it('reloads every 2 seconds while visible and stops on unmount', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    answers.downloads = downloads()
    await open()
    expect(posts()).toHaveLength(1)
    await tick(1999)
    expect(posts()).toHaveLength(1)
    answers.downloads = downloads({ queued: [row('q1')] })
    await tick(1)
    expect(posts()).toEqual([{ op: 'downloads' }, { op: 'downloads' }])
    expect(section('Queued')).not.toBeNull()
    // Failed reloads are ignored.
    answers.downloads = () => Response.json({ error: 'Busy' }, { status: 503 })
    await tick(2000)
    expect(posts()).toHaveLength(3)
    expect(failures).toEqual([])
    expect(section('Queued')).not.toBeNull()
    // Hidden pages don't reload.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    await tick(10000)
    Reflect.deleteProperty(document, 'visibilityState')
    expect(posts()).toHaveLength(3)
    await ui.unmount()
    await tick(10000)
    expect(posts()).toHaveLength(3)
    ui = mount()
  })

  it('ignores a reload that finishes after leaving', async () => {
    let release!: (v: unknown) => void
    answers.downloads = () => new Promise((r) => (release = r))
    await open()
    await ui.unmount()
    await act(async () => release(full()))
    expect(ui.host.textContent).toBe('')
    ui = mount()
  })
})
