// @vitest-environment jsdom
// Videos → Add: link checks, archiving one video, looking up a channel or playlist and starting it, and forgetting lookups.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { State } from '../../../contracts/src/client'
import type { SourceInfo, SourceOptions, VideoCard, VideoSettings } from '../../../contracts/src/videos'
import { fakeApi, item, mount, polyfillDialog, state, type Call } from '../dom.test-utils'
import { AddDialog, defaults } from './AddDialog'

const VIDEO = 'https://youtu.be/dQw4w9WgXcQ'
const CHANNEL = 'https://www.youtube.com/@somechannel'
const PLAYLIST = 'https://www.youtube.com/playlist?list=PL1234567890ab'
const IN_PLAYLIST = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890ab'

let ui: ReturnType<typeof mount>
let restoreDialog: () => void
let api: ReturnType<typeof fakeApi>
let answers: Record<string, unknown>
const close = vi.fn()
const done = vi.fn()
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})

const settings = (over: Partial<VideoSettings> = {}): VideoSettings => ({
  folder: null,
  folderName: 'YouTube',
  preset: 'best',
  height: 1440,
  subLangs: ['en'],
  autoSubs: false,
  autoplay: true,
  sponsor: 'off',
  watchedAt: 92,
  paused: false,
  ...over,
})
const card = (over: Partial<VideoCard> = {}): VideoCard => ({
  id: 'dQw4w9WgXcQ',
  title: 'A video',
  channel: null,
  channelName: 'Someone',
  published: null,
  approximate: true,
  duration: null,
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
const source = (over: Partial<SourceInfo> = {}): SourceInfo => ({
  ...defaults('channel', undefined),
  backfill: 'none',
  follow: false,
  id: 's1',
  kind: 'channel',
  remote: null,
  input: CHANNEL,
  title: '',
  state: 'resolving',
  error: null,
  paused: false,
  count: 0,
  checked: null,
  created: '2026-01-01T00:00:00Z',
  avatar: null,
  folderName: null,
  counts: { listed: 0, queued: 0, done: 0, failed: 0, bytes: 0 },
  listedSeconds: 0,
  ...over,
})
const ready = (over: Partial<SourceInfo> = {}) =>
  source({
    title: 'Some Channel',
    state: 'ready',
    remote: 'UCabcdefghijklmnopqrstuv',
    counts: { listed: 40, queued: 0, done: 2, failed: 0, bytes: 0 },
    listedSeconds: 24000,
    ...over,
  })
const withFolder = (): State => state([item({ id: 'f1', name: 'Clips', kind: 'folder' })])

beforeEach(() => {
  ui = mount()
  restoreDialog = polyfillDialog()
  failures.length = 0
  answers = { settings: settings(), sources: { sources: [] } }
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

const open = (initial?: string, s: State = withFolder()) =>
  ui.render(<AddDialog s={s} close={close} run={run} done={done} initial={initial} />)
const input = () => ui.$<HTMLInputElement>('input:not([type])')!
const primary = () => ui.$<HTMLButtonElement>('.dialog-actions .primary')
const submit = () => ui.submit(ui.$<HTMLFormElement>('form'))
const ops = () => api.posts().map((p) => p.op)

it('starts from the person’s quality and ends with defaults for channels and playlists', () => {
  expect(defaults('channel', settings())).toMatchObject({
    tabs: ['videos', 'streams'],
    backfill: 'latest',
    latest: 25,
    follow: true,
    preset: 'best',
    height: 1440,
    autoSubs: false,
    interval: 180,
  })
  expect(defaults('playlist', undefined)).toMatchObject({
    backfill: 'all',
    preset: 'compatible',
    height: 1080,
    autoSubs: true,
  })
})

it('refuses links that aren’t YouTube videos, channels or playlists', async () => {
  await open()
  expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Add to Videos')
  expect(ui.$('dialog')!.className).toBe('')
  expect(primary()!.disabled).toBe(true)
  expect(primary()!.textContent).toBe(' Look up')
  expect(input().getAttribute('aria-invalid')).toBe('false')
  await ui.type(input(), 'https://example.com/watch?v=dQw4w9WgXcQ')
  expect(ui.$('[role=alert]')!.textContent).toBe('Paste a link to a YouTube video, channel or playlist.')
  expect(input().getAttribute('aria-invalid')).toBe('true')
  expect(primary()!.disabled).toBe(true)
  await submit()
  expect(ops()).toEqual(['settings'])
  // Spaces alone are no link and no complaint.
  await ui.type(input(), '   ')
  expect(ui.$('[role=alert]')).toBeNull()
  await ui.click(ui.byText('Cancel'))
  expect(close).toHaveBeenCalledTimes(1)
})

it('archives a single video at once, with the chosen quality and folder', async () => {
  const video = card()
  answers.add = { kind: 'video', video }
  await open(VIDEO)
  expect(ui.$('.add-kind')!.textContent).toBe('A video')
  expect(primary()!.textContent).toBe('Archive')
  const [quality, height, folder] = ui.$$<HTMLSelectElement>('select')
  expect(quality.value).toBe('best')
  expect(height.value).toBe('1440')
  expect(folder.options[0].textContent).toBe('Your library folder (YouTube), by channel')
  await ui.change(height, '720')
  await ui.change(folder, 'f1')
  await submit()
  expect(api.posts().slice(1)).toEqual([
    { op: 'add', link: VIDEO, mode: 'video', options: { preset: 'best', height: 720, folder: 'f1' } },
  ])
  expect(done).toHaveBeenCalledWith({ video })
  expect(close).toHaveBeenCalledTimes(1)
  expect(failures).toEqual([])
})

it('archives a video without quality choices when settings can’t be read', async () => {
  answers.settings = () => Response.json({ error: 'Videos are turned off' }, { status: 403 })
  // An answer that isn't a video only closes the dialog.
  answers.add = { kind: 'source', source: ready() }
  await open(VIDEO)
  expect(ui.$('select')).toBeNull()
  await submit()
  expect(api.posts()[1]).toEqual({ op: 'add', link: VIDEO, mode: 'video', options: { folder: null } })
  expect(done).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(1)
})

it('names the library folder only when settings name it', async () => {
  answers.settings = settings({ folderName: null })
  await open(VIDEO)
  expect(ui.$$<HTMLSelectElement>('select')[2].options[0].textContent).toBe(
    'Your library folder, by channel',
  )
})

it('shows what went wrong and lets the person try again', async () => {
  answers.add = () => Response.json({ error: 'Too many downloads today' }, { status: 409 })
  await open(VIDEO)
  await submit()
  expect(ui.$('[role=alert]')!.textContent).toBe('Too many downloads today')
  expect(primary()!.disabled).toBe(false)
  expect(close).not.toHaveBeenCalled()
  answers.add = { kind: 'video', video: card() }
  await submit()
  expect(ui.$('[role=alert]')).toBeNull()
  expect(close).toHaveBeenCalledTimes(1)
})

it('disables the button while a request is running', async () => {
  let answer!: (v: unknown) => void
  answers.add = () => new Promise((r) => (answer = r))
  await open(VIDEO)
  await submit()
  expect(primary()!.disabled).toBe(true)
  expect(primary()!.querySelector('.spin')).not.toBeNull()
  await act(async () => answer({ kind: 'video', video: card() }))
  expect(close).toHaveBeenCalledTimes(1)
})

it('looks up a channel without downloading, waits for the listing, then starts archiving', async () => {
  vi.useFakeTimers()
  answers.add = { kind: 'source', source: source() }
  let listed = source()
  answers.source = () => listed
  await open(CHANNEL)
  expect(ui.$('.add-kind')!.textContent).toBe('A channel')
  expect(ui.$('select')).toBeNull()
  await submit()
  expect(api.posts().slice(1)).toEqual([
    { op: 'sources' },
    { op: 'add', link: CHANNEL, mode: 'playlist', options: { backfill: 'none', follow: false } },
  ])
  expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Looking it up…')
  expect(ui.$('dialog')!.className).toBe('wide')
  expect(ui.$('[role=status]')!.textContent).toBe(
    ' Listing the channel’s videos. Nothing is downloaded yet.',
  )
  expect(primary()).toBeNull()

  // Polls every 1.5 seconds while the worker lists it.
  await act(async () => vi.advanceTimersByTime(1499))
  expect(ops().filter((o) => o === 'source')).toHaveLength(0)
  await act(async () => vi.advanceTimersByTime(1))
  expect(api.posts().at(-1)).toEqual({ op: 'source', id: 's1' })
  expect(ui.$('[role=status]')).not.toBeNull()
  // A failed poll is ignored and the next one tries again.
  answers.source = () => Response.json({ error: 'Busy' }, { status: 503 })
  await act(async () => vi.advanceTimersByTime(1500))
  expect(ui.$('[role=status]')).not.toBeNull()
  listed = ready({ avatar: 'av1' })
  answers.source = () => listed
  await act(async () => vi.advanceTimersByTime(1500))
  expect(ops().filter((o) => o === 'source')).toHaveLength(3)
  expect(ui.$('[role=status]')).toBeNull()

  // The options, with what was found.
  expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Some Channel')
  expect(ui.$('.source-found strong')!.textContent).toBe('Some Channel')
  expect(ui.$('.source-found small')!.textContent).toBe('42 videos found')
  expect(ui.$<HTMLImageElement>('.source-found img')!.getAttribute('src')).toBe(
    '/api/v1/video-assets/av1',
  )
  expect(ui.$('.estimate')!.textContent).toMatch(/^About 25 videos/)
  expect(primary()!.textContent).toBe('Start archiving')
  // No more polling once it's listed.
  await act(async () => vi.advanceTimersByTime(6000))
  expect(ops().filter((o) => o === 'source')).toHaveLength(3)

  const all = ui
    .$$('label')
    .find((l) => l.textContent === 'All')!
    .querySelector('input')!
  await ui.click(all)
  const saved = ready({ backfill: 'all', follow: true })
  answers.updateSource = saved
  await submit()
  const expected: SourceOptions = { ...defaults('channel', settings()), backfill: 'all' }
  expect(api.posts().at(-1)).toEqual({ op: 'updateSource', id: 's1', ...expected })
  expect(done).toHaveBeenCalledWith({ source: saved })
  expect(close).toHaveBeenCalledTimes(1)
  // Started sources are kept when the dialog goes away.
  await ui.render(null)
  expect(ops()).not.toContain('removeSource')
})

it('looks up a playlist, or the playlist of a video opened from one', async () => {
  answers.add = { kind: 'source', source: source({ kind: 'playlist', input: PLAYLIST }) }
  await open(PLAYLIST)
  expect(ui.$('.add-kind')!.textContent).toBe('A playlist')
  await submit()
  expect(ui.$('[role=status]')!.textContent).toContain('Listing the playlist’s videos.')
  await ui.render(null)

  await open(IN_PLAYLIST)
  expect(ui.$('.add-kind')!.textContent).toBe('A video in a playlist')
  expect(ui.$('legend')!.textContent).toBe('Archive')
  const radio = (text: string) =>
    ui
      .$$('label')
      .find((l) => l.textContent?.includes(text))!
      .querySelector('input')!
  expect(radio('Just this video').checked).toBe(true)
  expect(primary()!.textContent).toBe('Archive')
  expect(ui.$('select')).not.toBeNull()
  await ui.click(radio('The whole playlist'))
  expect(primary()!.textContent).toBe(' Look up')
  expect(ui.$('select')).toBeNull()
  await ui.click(radio('Just this video'))
  expect(primary()!.textContent).toBe('Archive')
  await ui.click(radio('The whole playlist'))
  answers.add = { kind: 'source', source: ready({ kind: 'playlist', title: 'Mix tape' }) }
  await submit()
  expect(api.posts().at(-1)).toEqual({
    op: 'add',
    link: IN_PLAYLIST,
    mode: 'playlist',
    options: { backfill: 'none', follow: false },
  })
  // Already listed: straight to the options, with playlist defaults.
  expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Mix tape')
  expect(ui.host.textContent).toContain('Keep in sync: archive videos added to the playlist')
  const all = ui
    .$$('label')
    .find((l) => l.textContent === 'All')!
    .querySelector('input')!
  expect(all.checked).toBe(true)
})

it('reports a channel the person already archives instead of looking it up again', async () => {
  const existing = ready()
  answers.sources = { sources: [existing] }
  answers.add = { kind: 'source', source: existing }
  await open(CHANNEL)
  await submit()
  expect(done).toHaveBeenCalledWith({ source: existing, existing: true })
  expect(close).toHaveBeenCalledTimes(1)
  await ui.render(null)
  expect(ops()).not.toContain('removeSource')
})

it('ignores a lookup that answers with a video', async () => {
  answers.add = { kind: 'video', video: card() }
  await open(CHANNEL)
  await submit()
  expect(done).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
  expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Add to Videos')
})

it('forgets a looked-up source that was never started', async () => {
  answers.add = { kind: 'source', source: ready() }
  answers.removeSource = () => Response.json({ error: 'Gone' }, { status: 404 })
  await open(CHANNEL)
  await submit()
  expect(primary()!.textContent).toBe('Start archiving')
  await ui.click(ui.byText('Cancel'))
  expect(close).toHaveBeenCalledTimes(1)
  // The parent closes the dialog by unmounting it; a failed removal is ignored.
  await ui.render(null)
  await ui.flush()
  expect(api.posts().at(-1)).toEqual({ op: 'removeSource', id: 's1' })
  expect(done).not.toHaveBeenCalled()
})

it('shows why a lookup failed, without a way to start it', async () => {
  answers.add = {
    kind: 'source',
    source: source({ state: 'error', error: 'This channel doesn’t exist.', title: '' }),
  }
  await open(CHANNEL)
  await submit()
  expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Looking it up…')
  expect(ui.$('.source-found strong')!.textContent).toBe(CHANNEL)
  expect(ui.$('.source-found small')!.textContent).toBe('This channel doesn’t exist.')
  expect(ui.$('.source-form')).toBeNull()
  expect(ui.$('.source-found img')).toBeNull()
  expect(primary()).toBeNull()
  // Its lookup is still removed on close.
  await ui.render(null)
  expect(api.posts().at(-1)).toEqual({ op: 'removeSource', id: 's1' })
})
