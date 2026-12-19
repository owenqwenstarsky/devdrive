// @vitest-environment jsdom
// A channel's or playlist's archive settings: status, Check now, Pause and Resume, Stop archiving and Save.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bytes } from '../../../contracts/src/client'
import type { SourceInfo } from '../../../contracts/src/videos'
import { fakeApi, mount, polyfillDialog, state, type Call } from '../dom.test-utils'
import { ago } from './format'
import { optionsOf } from './SourceForm'
import { SourceSettings } from './SourceSettings'

let ui: ReturnType<typeof mount>
let restoreDialog: () => void
let api: ReturnType<typeof fakeApi>
let answers: Record<string, unknown>
const close = vi.fn()
const changed = vi.fn()
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})

const source = (over: Partial<SourceInfo> = {}): SourceInfo => ({
  tabs: ['videos'],
  backfill: 'latest',
  since: null,
  latest: 25,
  follow: true,
  preset: 'compatible',
  height: 1080,
  subLangs: [],
  autoSubs: true,
  comments: false,
  sponsor: false,
  include: null,
  exclude: null,
  minSeconds: null,
  maxSeconds: null,
  keepLatest: null,
  keepDays: null,
  watchedDays: null,
  interval: 180,
  folder: null,
  id: 's1',
  kind: 'channel',
  remote: 'UCabcdefghijklmnopqrstuv',
  input: 'https://www.youtube.com/@channel',
  title: 'A channel',
  state: 'ready',
  error: null,
  paused: false,
  count: 40,
  checked: '2026-01-01T00:00:00Z',
  created: '2026-01-01T00:00:00Z',
  avatar: null,
  folderName: null,
  counts: { listed: 30, queued: 2, done: 3, failed: 1, bytes: 2048 },
  listedSeconds: 3000,
  ...over,
})

beforeEach(() => {
  ui = mount()
  restoreDialog = polyfillDialog()
  failures.length = 0
  answers = {}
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

const open = (x: SourceInfo = source()) =>
  ui.render(
    <SourceSettings
      key={Math.random()}
      s={state()}
      source={x}
      close={close}
      run={run}
      changed={changed}
    />,
  )
const badge = () => ui.$('.badge')!.textContent
const summary = () => ui.$('.source-status small')!.textContent

it('shows the source’s status and counts', async () => {
  await open()
  expect(ui.$('dialog')!.getAttribute('aria-label')).toBe('Archive settings · A channel')
  expect(ui.$('dialog')!.className).toBe('wide')
  expect(badge()).toBe('Archiving')
  expect(ui.$('.badge')!.className).toBe('badge ok')
  expect(summary()).toBe(
    '3 archived videos · 2 queued · 1 failed · ' +
      bytes(2048) +
      ' · checked ' +
      ago('2026-01-01T00:00:00Z'),
  )
  expect(ui.$('.source-status .warn-text')).toBeNull()
  // The form starts from the source's own options.
  expect(ui.$('.source-form')).not.toBeNull()
  expect(ui.$('.estimate')!.textContent).toMatch(/^About 25 videos/)

  await open(
    source({
      title: '',
      paused: true,
      checked: null,
      counts: { listed: 0, queued: 0, done: 0, failed: 0, bytes: 0 },
    }),
  )
  expect(ui.$('dialog')!.getAttribute('aria-label')).toBe(
    'Archive settings · https://www.youtube.com/@channel',
  )
  expect(badge()).toBe('Paused')
  expect(ui.$('.badge')!.className).toBe('badge warn')
  expect(summary()).toBe('0 archived videos · 0 B · not checked yet')

  await open(source({ state: 'resolving' }))
  expect(badge()).toBe('Looking it up')

  await open(source({ state: 'error', paused: true, error: 'The channel was removed.' }))
  expect(badge()).toBe('Problem')
  expect(ui.$('.badge')!.className).toBe('badge bad')
  expect(ui.$('.source-status .warn-text')!.textContent).toBe('The channel was removed.')
})

it('checks for new videos now', async () => {
  const next = source({
    checked: new Date().toISOString(),
    counts: { listed: 31, queued: 3, done: 3, failed: 1, bytes: 2048 },
  })
  answers.checkNow = next
  await open()
  await ui.click(ui.byText('Check now'))
  expect(api.posts()).toEqual([{ op: 'checkNow', id: 's1' }])
  expect(changed).toHaveBeenCalledWith(next)
  expect(summary()).toContain('3 queued')
})

it('pauses and resumes the source', async () => {
  answers.pauseSource = (call: Call) => source({ paused: call.body.paused })
  await open()
  await ui.click(ui.byText('Pause'))
  expect(api.posts()).toEqual([{ op: 'pauseSource', id: 's1', paused: true }])
  expect(badge()).toBe('Paused')
  expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ paused: true }))
  await ui.click(ui.byText('Resume'))
  expect(api.posts().at(-1)).toEqual({ op: 'pauseSource', id: 's1', paused: false })
  expect(badge()).toBe('Archiving')
  expect(ui.byText('Pause')).toBeDefined()
})

it('disables the actions while one runs, and recovers from a failure', async () => {
  let fail!: () => void
  answers.checkNow = () => new Promise((_, reject) => (fail = () => reject(new Error('Network down'))))
  await open()
  await ui.click(ui.byText('Check now'))
  expect(ui.byText('Check now')!.disabled).toBe(true)
  expect(ui.byText('Pause')!.disabled).toBe(true)
  expect(ui.byText('Save')!.disabled).toBe(true)
  expect(ui.byText('Save')!.querySelector('.spin')).not.toBeNull()
  await act(async () => fail())
  expect(failures).toEqual(['Network down'])
  expect(changed).not.toHaveBeenCalled()
  expect(ui.byText('Check now')!.disabled).toBe(false)
})

it('stops archiving and keeps the archived files', async () => {
  await open()
  await ui.click(ui.byText('Stop archiving'))
  expect(ui.$('form')).toBeNull()
  expect(ui.$('.danger-zone p')!.textContent).toBe(
    'DevDrive stops checking this channel and forgets the videos it listed or queued. The 3 archived videos stay in your Drive unless you move them to trash.',
  )
  // Changing one's mind goes back to the form.
  await ui.click(ui.byText('Keep archiving'))
  expect(ui.$('.danger-zone')).toBeNull()
  expect(ui.$('form')).not.toBeNull()
  await ui.click(ui.byText('Stop archiving'))
  await ui.click(ui.$('.danger-zone .primary.danger'))
  expect(api.posts()).toEqual([{ op: 'removeSource', id: 's1', trashFiles: false }])
  expect(close).toHaveBeenCalledTimes(1)
  expect(changed).toHaveBeenCalledWith(null)
})

it('stops archiving and moves the archived files to trash', async () => {
  await open()
  await ui.click(ui.byText('Stop archiving'))
  const trash = ui.$<HTMLInputElement>('.danger-zone input[type=checkbox]')!
  expect(trash.parentElement!.textContent).toBe('Also move the archived videos to trash')
  await ui.click(trash)
  await ui.click(ui.$('.danger-zone .primary.danger'))
  expect(api.posts()).toEqual([{ op: 'removeSource', id: 's1', trashFiles: true }])
  expect(changed).toHaveBeenCalledWith(null)
})

it('offers no trash choice for a playlist with nothing archived', async () => {
  await open(
    source({ kind: 'playlist', counts: { listed: 3, queued: 0, done: 0, failed: 0, bytes: 0 } }),
  )
  await ui.click(ui.byText('Stop archiving'))
  expect(ui.$('.danger-zone p')!.textContent).toBe(
    'DevDrive stops checking this playlist and forgets the videos it listed or queued. ',
  )
  expect(ui.$('.danger-zone input')).toBeNull()
  await ui.click(ui.$('.danger-zone .primary.danger'))
  expect(api.posts()).toEqual([{ op: 'removeSource', id: 's1', trashFiles: false }])
})

it('saves changed options', async () => {
  const x = source()
  answers.updateSource = (call: Call) => source({ ...call.body, op: undefined } as Partial<SourceInfo>)
  await open(x)
  const comments = ui
    .$$('label')
    .find((l) => l.textContent === 'Save the top comments')!
    .querySelector('input')!
  await ui.click(comments)
  await ui.submit(ui.$<HTMLFormElement>('form'))
  expect(api.posts()).toEqual([{ op: 'updateSource', id: 's1', ...optionsOf(x), comments: true }])
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ comments: true }))
  await ui.click(ui.byText('Close'))
  expect(close).toHaveBeenCalledTimes(1)
})
