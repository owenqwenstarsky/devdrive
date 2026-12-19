// @vitest-environment jsdom
// Administration → Videos: the switch, pausing and backoff, download settings, tools, cookies, everyone's sources and failures.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bytes } from '../../../contracts/src/client'
import type { AdminSourceRow, VideoAdmin, VideoConfig } from '../../../contracts/src/videos'
import { when } from '../../../ui/src/Parts'
import { messages } from '../../../youtube/src/errors'
import { fakeApi, mount, polyfillDialog, state, type Call } from '../dom.test-utils'
import { Settings } from '../Settings'
import { AdminVideos, readCookies } from './AdminVideos'

let ui: ReturnType<typeof mount>
let restoreDialog: () => void
let api: ReturnType<typeof fakeApi>
let answers: Record<string, unknown>
const refresh = vi.fn(async () => {})
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})

const config = (over: Partial<VideoConfig> = {}): VideoConfig => ({
  concurrency: 2,
  pauseMin: 5,
  pauseMax: 20,
  requestPause: 1,
  rateLimit: null,
  maxBytes: 20e9,
  maxSeconds: 43200,
  dailyLimit: 0,
  autoUpdate: true,
  ...over,
})
const row = (over: Partial<AdminSourceRow> = {}): AdminSourceRow => ({
  id: 's1',
  owner: 'bob',
  kind: 'channel',
  title: 'Cooking',
  state: 'ready',
  paused: false,
  error: null,
  checked: null,
  counts: { listed: 0, done: 4, failed: 0, bytes: 4096 },
  ...over,
})
const status = (over: Partial<VideoAdmin> = {}): VideoAdmin => ({
  enabled: true,
  config: config(),
  server: { paused: false, until: null, reason: null, admin: false },
  tools: { version: '2026.11.01', checked: null, error: null },
  cookies: { loaded: false, at: null, count: 0 },
  sources: [],
  failures: [],
  assetBytes: 1024,
  archivedBytes: 5 * 1024 ** 3,
  ...over,
})

beforeEach(() => {
  ui = mount()
  restoreDialog = polyfillDialog()
  failures.length = 0
  answers = { adminStatus: status() }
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

const open = () =>
  ui.render(<AdminVideos key={Math.random()} s={state([], true)} run={run} refresh={refresh} />)
const card = (title: string) =>
  ui.$$('section.card').find((c) => c.querySelector('h3')?.textContent === title)!
const labelled = <T extends HTMLElement = HTMLInputElement>(text: string) =>
  ui
    .$$('label')
    .find((l) => l.textContent?.trim().startsWith(text))
    ?.querySelector<T>('input, select')
const ops = () => api.posts().map((p) => p.op)
const pick = async (input: HTMLInputElement, files: File[]) =>
  act(async () => {
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })

it('reads cookie files up to the size limit', async () => {
  await expect(readCookies(new File(['# Netscape HTTP Cookie File\n'], 'cookies.txt'))).resolves.toBe(
    '# Netscape HTTP Cookie File\n',
  )
  const big = new File(['x'.repeat(1000001)], 'cookies.txt')
  await expect(readCookies(big)).rejects.toThrow('Cookie files can be at most ' + bytes(1000000))
  await expect(readCookies(new File(['x'.repeat(1000000)], 'cookies.txt'))).resolves.toHaveLength(
    1000000,
  )
})

it('shows a loading state, then the status', async () => {
  let answer!: (v: unknown) => void
  answers.adminStatus = () => new Promise((r) => (answer = r))
  await open()
  expect(ui.$('[role=status]')!.textContent).toBe('Loading…')
  await act(async () => answer(status()))
  expect(api.posts()).toEqual([{ op: 'adminStatus' }])
  expect(ui.$$('h3').map((h) => h.textContent)).toEqual([
    'Videos',
    'Downloading',
    'Download tools',
    'YouTube cookies',
  ])
  expect(labelled('Turn on Videos for everyone')!.checked).toBe(true)
  expect(card('Videos').querySelector('p.muted')!.textContent).toBe(
    bytes(5 * 1024 ** 3) +
      ' of archived videos · ' +
      bytes(1024) +
      ' of thumbnails, subtitles and details',
  )
  expect(card('Downloading').querySelector('.card-head p')!.textContent).toBe('Running.')
  expect(card('Download tools').querySelector('.card-head p')!.textContent).toBe('yt-dlp 2026.11.01')
  // Before the worker has recorded them, ffmpeg and the runtime aren't mentioned.
  expect(card('Download tools').querySelector('.card-head p.muted')).toBeNull()
  expect(card('YouTube cookies').textContent).toContain('No cookies added.')
  expect(card('YouTube cookies').querySelector('label.button')!.textContent).toBe(' Add cookies.txt')
  expect(ui.byText('Remove cookies')).toBeUndefined()
  expect(ui.$('.empty h2')!.textContent).toBe('No one archives a channel or playlist yet')
  expect(ui.byText('Recent failures', 'h2')).toBeUndefined()
  expect(ui.$('[role=status]')).toBeNull()
})

it('turns Videos off and on, then refreshes the app', async () => {
  answers.enable = (call: Call) => status({ enabled: call.body.enabled })
  await open()
  const box = () => labelled('Turn on Videos for everyone')!
  await ui.click(box())
  expect(api.posts().at(-1)).toEqual({ op: 'enable', enabled: false })
  expect(box().checked).toBe(false)
  expect(refresh).toHaveBeenCalledTimes(1)
  await ui.click(box())
  expect(api.posts().at(-1)).toEqual({ op: 'enable', enabled: true })
  expect(box().checked).toBe(true)
  expect(refresh).toHaveBeenCalledTimes(2)
})

it('reports a failed switch without refreshing', async () => {
  answers.enable = () => Response.json({ error: 'Administrators only' }, { status: 403 })
  await open()
  await ui.click(labelled('Turn on Videos for everyone'))
  expect(failures).toEqual(['Administrators only'])
  expect(refresh).not.toHaveBeenCalled()
})

it('pauses and resumes all downloads', async () => {
  answers.adminPause = (call: Call) =>
    status({ server: { paused: call.body.paused, until: null, reason: null, admin: call.body.paused } })
  await open()
  await ui.click(ui.byText('Pause all downloads'))
  expect(api.posts().at(-1)).toEqual({ op: 'adminPause', paused: true })
  expect(card('Downloading').querySelector('.card-head p')!.textContent).toBe(
    'Paused. Nothing is downloaded until you resume.',
  )
  expect(ui.byText('Resume now')).toBeUndefined()
  await ui.click(ui.byText('Resume downloads'))
  expect(api.posts().at(-1)).toEqual({ op: 'adminPause', paused: false })
  expect(card('Downloading').querySelector('.card-head p')!.textContent).toBe('Running.')
  // The answer replaced the status without reloading it.
  expect(ops().filter((o) => o === 'adminStatus')).toHaveLength(1)
})

it('explains a backoff from YouTube and resumes early on request', async () => {
  const until = '2026-12-20T10:00:00Z'
  answers.adminStatus = status({ server: { paused: true, until, reason: 'botCheck', admin: false } })
  answers.adminPause = status()
  await open()
  expect(card('Downloading').querySelector('.card-head p')!.textContent).toBe(
    'Paused until ' + new Date(until).toLocaleString() + ': ' + messages.botCheck,
  )
  expect(ui.$('[role=note]')!.textContent).toBe(
    ' DevDrive waits longer after each warning from YouTube. Resuming early can make it worse.',
  )
  // The admin's own pause is off, so the main button still pauses.
  expect(ui.byText('Pause all downloads')).toBeDefined()
  await ui.click(ui.byText('Resume now'))
  expect(api.posts().at(-1)).toEqual({ op: 'adminPause', paused: false, clearBackoff: true })
  expect(ui.byText('Resume now')).toBeUndefined()
  expect(ui.$('[role=note]')).toBeNull()
})

it('names an unknown backoff reason generically', async () => {
  answers.adminStatus = status({
    server: { paused: true, until: '2026-12-20T10:00:00Z', reason: null, admin: false },
  })
  await open()
  expect(card('Downloading').querySelector('.card-head p')!.textContent).toMatch(
    /: YouTube is limiting this server\.$/,
  )
})

it('saves download settings and starts the form over from the answer', async () => {
  answers.adminConfig = (call: Call) => status({ config: config({ ...call.body, op: undefined }) })
  await open()
  const save = () => ui.byText('Save')!
  expect(save().disabled).toBe(true)
  expect(ui.byText('Discard changes')).toBeUndefined()
  const concurrency = labelled<HTMLSelectElement>('Downloads at once')!
  expect([...concurrency.options].map((o) => o.value)).toEqual(['1', '2', '3', '4'])
  await ui.change(concurrency, '3')
  expect(save().disabled).toBe(false)
  await ui.change(ui.$<HTMLInputElement>('[aria-label="Shortest pause"]'), '10')
  await ui.change(ui.$<HTMLInputElement>('[aria-label="Longest pause"]'), '60')
  await ui.change(labelled('Pause between requests (seconds)'), '2.5')
  await ui.type(labelled('Speed limit per download'), ' 8M ')
  await ui.change(labelled('Largest video (GB)'), '5')
  await ui.change(labelled('Longest video (hours)'), '2')
  await ui.change(labelled('Videos per day'), '50')
  await ui.click(labelled('Keep the download tools up to date automatically'))
  await ui.submit(ui.$<HTMLFormElement>('form'))
  expect(api.posts().at(-1)).toEqual({
    op: 'adminConfig',
    concurrency: 3,
    pauseMin: 10,
    pauseMax: 60,
    requestPause: 2.5,
    rateLimit: '8M',
    maxBytes: 5e9,
    maxSeconds: 7200,
    dailyLimit: 50,
    autoUpdate: false,
  })
  expect(ui.$('p[role=status]')!.textContent).toBe('Saved')
  expect(save().disabled).toBe(true)
  expect(labelled('Speed limit per download')!.value).toBe('8M')
  expect(labelled('Longest video (hours)')!.value).toBe('2')
})

it('falls back to earlier values for blank numbers and discards changes', async () => {
  answers.adminStatus = status({ config: config({ rateLimit: '4M', dailyLimit: 9 }) })
  answers.adminConfig = (call: Call) => status({ config: config({ ...call.body, op: undefined }) })
  await open()
  await ui.change(ui.$<HTMLInputElement>('[aria-label="Shortest pause"]'), '')
  await ui.change(ui.$<HTMLInputElement>('[aria-label="Longest pause"]'), '')
  await ui.change(labelled('Pause between requests (seconds)'), '')
  await ui.type(labelled('Speed limit per download'), '  ')
  await ui.change(labelled('Largest video (GB)'), '')
  await ui.change(labelled('Longest video (hours)'), '')
  await ui.change(labelled('Videos per day'), '')
  await ui.submit(ui.$<HTMLFormElement>('form'))
  expect(api.posts().at(-1)).toEqual({
    op: 'adminConfig',
    ...config({ pauseMin: 0, pauseMax: 0, requestPause: 0, rateLimit: null, dailyLimit: 0 }),
  })

  await ui.change(labelled('Videos per day'), '7')
  expect(labelled('Videos per day')!.value).toBe('7')
  await ui.click(ui.byText('Discard changes'))
  expect(labelled('Videos per day')!.value).toBe('0')
  expect(ui.byText('Save')!.disabled).toBe(true)
})

it('shows the ffmpeg and JavaScript runtime versions the worker recorded', async () => {
  answers.adminStatus = status({
    tools: {
      version: '2026.11.23',
      checked: null,
      error: null,
      ffmpeg: '7.1.1',
      runtime: 'node v22.12.0',
    },
  })
  await open()
  expect(card('Download tools').querySelector('.card-head p.muted')!.textContent).toBe(
    'ffmpeg 7.1.1 · JavaScript runtime: node v22.12.0',
  )
  await ui.unmount()
  ui = mount()
  answers.adminStatus = status({
    tools: { version: '2026.11.23', checked: null, error: null, ffmpeg: null, runtime: 'node v22.12.0' },
  })
  await open()
  expect(card('Download tools').querySelector('.card-head p.muted')!.textContent).toBe(
    'JavaScript runtime: node v22.12.0',
  )
})

it('shows the download tools and updates them now', async () => {
  answers.adminStatus = status({
    tools: { version: null, checked: '2026-12-01T00:00:00Z', error: 'yt-dlp failed to start' },
  })
  await open()
  expect(card('Download tools').querySelector('.card-head p')!.textContent).toBe(
    'yt-dlp version unknown · checked ' + when('2026-12-01T00:00:00Z'),
  )
  expect(card('Download tools').querySelector('[role=alert]')!.textContent).toBe(
    ' yt-dlp failed to start',
  )
  await ui.click(ui.byText('Update now'))
  // An answer without the status reloads it.
  expect(api.posts().slice(1)).toEqual([{ op: 'adminUpdate' }, { op: 'adminStatus' }])
  expect(ui.$('p[role=status]')!.textContent).toBe('Checking for a new version. This takes a minute.')
})

it('adds, replaces and removes YouTube cookies', async () => {
  const at = '2026-12-02T00:00:00Z'
  answers.adminCookies = status({ cookies: { loaded: true, at, count: 12 } })
  answers.adminClearCookies = status()
  await open()
  const input = () => card('YouTube cookies').querySelector<HTMLInputElement>('input[type=file]')!
  expect(input().accept).toBe('.txt,text/plain')
  // Picking nothing does nothing.
  await pick(input(), [])
  expect(ops()).toEqual(['adminStatus'])
  await pick(input(), [new File(['.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tabc\n'], 'cookies.txt')])
  await ui.flush()
  expect(api.posts().at(-1)).toEqual({
    op: 'adminCookies',
    text: '.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tabc\n',
  })
  expect(input().value).toBe('')
  expect(card('YouTube cookies').textContent).toContain('12 cookies, added ' + when(at))
  expect(card('YouTube cookies').querySelector('label.button')!.textContent).toBe(' Replace cookies.txt')
  await ui.click(ui.byText('Remove cookies'))
  expect(api.posts().at(-1)).toEqual({ op: 'adminClearCookies' })
  expect(card('YouTube cookies').textContent).toContain('No cookies added.')
})

it('refuses a cookie file that is too large without sending it', async () => {
  await open()
  const input = card('YouTube cookies').querySelector<HTMLInputElement>('input[type=file]')!
  await pick(input, [new File(['x'.repeat(1000001)], 'cookies.txt')])
  await ui.flush()
  expect(failures).toEqual(['Cookie files can be at most ' + bytes(1000000)])
  expect(ops()).toEqual(['adminStatus'])
})

it('lists everyone’s channels and playlists, pauses them and stops them after confirming', async () => {
  let sources = [
    row({ checked: '2026-12-03T00:00:00Z', counts: { listed: 6, done: 4, failed: 2, bytes: 4096 } }),
    row({
      id: 's2',
      owner: '',
      kind: 'playlist',
      title: 'Lectures',
      paused: true,
      error: 'Playlist is private',
    }),
  ]
  answers.adminStatus = () => status({ sources })
  answers.adminPauseSource = (call: Call) => {
    sources = sources.map((x) => (x.id === call.body.id ? { ...x, paused: call.body.paused } : x))
    return status({ sources })
  }
  answers.adminRemoveSource = (call: Call) => {
    sources = sources.filter((x) => x.id !== call.body.id)
    return status({ sources })
  }
  await open()
  const rows = () => ui.$$('.rows > div')
  const [cooking, lectures] = rows()
  expect(cooking.querySelector('.main span')!.textContent).toBe('Cooking')
  expect(cooking.querySelector('small')!.textContent).toBe(
    'bob · Channel · 4 archived · 6 not archived · ' +
      bytes(4096) +
      ' · checked ' +
      when('2026-12-03T00:00:00Z'),
  )
  expect([...cooking.querySelectorAll('.badge')].map((b) => b.textContent)).toEqual(['2 failed'])
  expect(lectures.querySelector('small')!.textContent).toBe(
    'Unknown account · Playlist · 4 archived · ' + bytes(4096),
  )
  expect(lectures.querySelector('.video-error')!.textContent).toBe('Playlist is private')
  expect([...lectures.querySelectorAll('.badge')].map((b) => b.textContent)).toEqual(['Paused'])

  await ui.click([...cooking.querySelectorAll('button')].find((b) => b.textContent?.includes('Pause')))
  expect(api.posts().at(-1)).toEqual({ op: 'adminPauseSource', id: 's1', paused: true })
  expect([...rows()[0].querySelectorAll('.badge')].map((b) => b.textContent)).toEqual([
    'Paused',
    '2 failed',
  ])
  await ui.click(
    [...rows()[1].querySelectorAll('button')].find((b) => b.textContent?.includes('Resume')),
  )
  expect(api.posts().at(-1)).toEqual({ op: 'adminPauseSource', id: 's2', paused: false })

  // Stop asks first; Cancel changes nothing.
  await ui.click([...rows()[1].querySelectorAll('button')].find((b) => b.textContent?.includes('Stop')))
  expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Stop archiving this?')
  expect(ui.$('dialog p')!.textContent).toBe(
    '“Lectures” by an unknown account stops being checked and its queued downloads are dropped. Videos already archived stay in their drive.',
  )
  await ui.click(ui.byText('Cancel'))
  expect(ui.$('dialog')).toBeNull()
  expect(ops()).not.toContain('adminRemoveSource')

  await ui.click([...rows()[0].querySelectorAll('button')].find((b) => b.textContent?.includes('Stop')))
  expect(ui.$('dialog p')!.textContent).toMatch(/^“Cooking” by bob stops/)
  await ui.click(ui.$('dialog .primary.danger'))
  expect(api.posts().at(-1)).toEqual({ op: 'adminRemoveSource', id: 's1' })
  expect(ui.$('dialog')).toBeNull()
  expect(rows().map((r) => r.querySelector('.main span')!.textContent)).toEqual(['Lectures'])
})

it('lists recent failures with their reasons', async () => {
  answers.adminStatus = status({
    failures: [
      {
        video: 'aaaaaaaaaaa',
        owner: 'bob',
        reason: 'private',
        error: 'Sign in to view',
        when: '2026-12-04T00:00:00Z',
      },
      { video: 'bbbbbbbbbbb', owner: '', reason: 'ageRestricted', error: null, when: null },
      { video: 'aaaaaaaaaaa', owner: 'carol', reason: null, error: null, when: null },
    ],
  })
  await open()
  expect(ui.byText('Recent failures', 'h2')).toBeDefined()
  const rows = ui.$$('.rows > div')
  expect(rows.map((r) => r.querySelector('.mono')!.textContent)).toEqual([
    'aaaaaaaaaaa',
    'bbbbbbbbbbb',
    'aaaaaaaaaaa',
  ])
  expect(rows.map((r) => [...r.querySelectorAll('small')].map((s) => s.textContent))).toEqual([
    ['bob · ' + when('2026-12-04T00:00:00Z'), 'Sign in to view'],
    ['Unknown account', messages.ageRestricted],
    ['carol', messages.unknown],
  ])
})

it('is the Videos tab of Administration', async () => {
  answers.admin = { users: [], events: [], jobs: [], storage: { _sum: { size: 0 } } }
  await ui.render(
    <Settings
      s={state([], true)}
      go={vi.fn()}
      parts={['admin', 'videos']}
      refresh={refresh}
      run={run}
      share={vi.fn()}
    />,
  )
  expect(ui.$('h1')!.textContent).toBe('Videos')
  expect(ui.$('.lede')!.textContent).toBe(
    'Archiving YouTube videos, channels and playlists into people’s drives.',
  )
  expect(ui.$('aside button[aria-current=page]')!.textContent).toBe('Videos')
  expect(api.posts()).toContainEqual({ op: 'adminStatus' })
  expect(api.calls.find((c) => c.body?.op === 'adminStatus')!.url).toBe('/api/v1/videos')
  expect(ui.$$('h3').map((h) => h.textContent)).toContain('YouTube cookies')
})
