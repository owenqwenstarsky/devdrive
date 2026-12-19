// @vitest-environment jsdom
// The channel and playlist form: languages, destination folders, quality, size estimates, every field and optionsOf.
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bytes, type MountSummary, type State } from '../../../contracts/src/client'
import type { Preset, SourceInfo, SourceOptions } from '../../../contracts/src/videos'
import { estimateBytes } from '../../../youtube/src/rules'
import { item, mount, state } from '../dom.test-utils'
import {
  estimate,
  EstimateLine,
  FolderSelect,
  folderOptions,
  LangsInput,
  optionsOf,
  parseLangs,
  QualityFields,
  SourceForm,
} from './SourceForm'

let ui: ReturnType<typeof mount>
beforeEach(() => {
  ui = mount()
})
afterEach(async () => {
  await ui.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const options = (over: Partial<SourceOptions> = {}): SourceOptions => ({
  tabs: ['videos', 'streams'],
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
  ...over,
})
const source = (over: Partial<SourceInfo> = {}): SourceInfo => ({
  ...options(),
  id: 's1',
  kind: 'channel',
  remote: 'UCabcdefghijklmnopqrstuv',
  input: 'https://www.youtube.com/@channel',
  title: 'A channel',
  state: 'ready',
  error: null,
  paused: false,
  count: 40,
  checked: null,
  created: '2026-01-01T00:00:00Z',
  avatar: null,
  folderName: null,
  counts: { listed: 40, queued: 0, done: 0, failed: 0, bytes: 0 },
  listedSeconds: 40 * 600,
  ...over,
})
const disk = (over: Partial<MountSummary> = {}): MountSummary => ({
  id: 'm1',
  item: 'mr',
  name: 'Disk',
  writable: true,
  available: true,
  seen: '2026-01-01T00:00:00Z',
  level: 3,
  error: null,
  sync: false,
  ...over,
})
/** Folders in My Drive and on mounts, plus ones that can't hold archived videos. */
function drive(): State {
  const s = state([
    item({ id: 'a', name: 'Alpha', kind: 'folder' }),
    item({ id: 'b', name: 'Beta', kind: 'folder', parent: 'a' }),
    item({ id: 't', name: 'Trashed', kind: 'folder', trashed: '2026-01-02T00:00:00Z' }),
    item({ id: 'v', name: 'View only', kind: 'folder', level: 1 }),
    item({ id: 'file', name: 'notes.txt' }),
    item({ id: 'mr', name: 'disk-root', kind: 'folder', mount: 'm1' }),
    item({ id: 'mc', name: 'Clips', kind: 'folder', parent: 'mr', mount: 'm1' }),
    item({ id: 'ro', name: 'Read only', kind: 'folder', mount: 'm2' }),
    item({ id: 'off', name: 'Offline', kind: 'folder', mount: 'm3' }),
    item({ id: 'low', name: 'Viewer', kind: 'folder', mount: 'm4' }),
    item({ id: 'lost', name: 'Unknown mount', kind: 'folder', mount: 'm9' }),
  ])
  s.mounts = [
    disk(),
    disk({ id: 'm2', name: 'RO', writable: false }),
    disk({ id: 'm3', name: 'Off', available: false }),
    disk({ id: 'm4', name: 'Low', level: 1 }),
  ]
  return s
}
const labelled = <T extends HTMLElement = HTMLInputElement>(text: string) =>
  ui
    .$$('label')
    .find((l) =>
      [...l.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim() === text),
    )
    ?.querySelector<T>('input, select')
const optionTexts = (select: HTMLSelectElement) => [...select.options].map((o) => o.textContent)

it('parses languages from commas and spaces', () => {
  expect(parseLangs('en, es  fr,,de ')).toEqual(['en', 'es', 'fr', 'de'])
  expect(parseLangs(' , ')).toEqual([])
})

it('keeps typed commas until the language field loses focus', async () => {
  const onChange = vi.fn()
  await ui.render(<LangsInput value={['en', 'fr']} onChange={onChange} placeholder="en" />)
  const input = ui.$<HTMLInputElement>('input')!
  expect(input.value).toBe('en, fr')
  expect(input.placeholder).toBe('en')
  await ui.type(input, 'en,')
  expect(input.value).toBe('en,')
  expect(onChange).toHaveBeenLastCalledWith(['en'])
  await ui.type(input, 'en, de  pt')
  expect(onChange).toHaveBeenLastCalledWith(['en', 'de', 'pt'])
  await act(async () => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  })
  expect(input.value).toBe('en, de, pt')
})

it('offers folders the person can edit on writable storage, by path', () => {
  expect(folderOptions(drive())).toEqual([
    { id: 'mr', label: 'Disk' },
    { id: 'mc', label: 'Disk / Clips' },
    { id: 'a', label: 'My Drive / Alpha' },
    { id: 'b', label: 'My Drive / Alpha / Beta' },
  ])
  // Without mounts, mounted folders are left out.
  const plain = drive()
  delete plain.mounts
  expect(folderOptions(plain).map((o) => o.id)).toEqual(['a', 'b'])
})

it('selects a folder, the default, or a folder that is no longer offered', async () => {
  const onChange = vi.fn()
  const s = drive()
  await ui.render(<FolderSelect s={s} value={null} onChange={onChange} defaultLabel="Library" />)
  expect(ui.$('label')!.firstChild!.textContent).toBe('Destination')
  const select = () => ui.$<HTMLSelectElement>('select')!
  expect(optionTexts(select())).toEqual([
    'Library',
    'Disk',
    'Disk / Clips',
    'My Drive / Alpha',
    'My Drive / Alpha / Beta',
  ])
  expect(select().value).toBe('')
  await ui.change(select(), 'b')
  expect(onChange).toHaveBeenLastCalledWith('b')

  await ui.render(
    <FolderSelect s={s} value="b" onChange={onChange} defaultLabel="Library" label="Folder" />,
  )
  expect(ui.$('label')!.firstChild!.textContent).toBe('Folder')
  expect(select().value).toBe('b')
  expect(optionTexts(select())).not.toContain('The folder chosen before')
  await ui.change(select(), '')
  expect(onChange).toHaveBeenLastCalledWith(null)

  // A folder that was moved to trash or unshared still shows as the current choice.
  await ui.render(<FolderSelect s={s} value="t" onChange={onChange} defaultLabel="Library" />)
  expect(optionTexts(select())[1]).toBe('The folder chosen before')
  expect(select().value).toBe('t')
})

function Quality({
  initial,
  spy,
}: {
  initial: { preset: Preset; height: number }
  spy: (v: unknown) => void
}) {
  const [q, setQ] = useState(initial)
  return (
    <QualityFields
      preset={q.preset}
      height={q.height}
      onChange={(v) => {
        spy(v)
        setQ(v)
      }}
    />
  )
}

it('caps Compatible at 1080p and hides resolutions for audio', async () => {
  const spy = vi.fn()
  await ui.render(<Quality initial={{ preset: 'best', height: 2160 }} spy={spy} />)
  const selects = () => ui.$$<HTMLSelectElement>('select')
  expect(optionTexts(selects()[0])).toEqual([
    'Compatible (H.264, plays everywhere)',
    'Best available (VP9 or AV1)',
    'Audio only (M4A)',
  ])
  expect(optionTexts(selects()[1])).toEqual(['2160p', '1440p', '1080p', '720p', '480p', '360p'])
  await ui.change(selects()[0], 'compatible')
  expect(spy).toHaveBeenLastCalledWith({ preset: 'compatible', height: 1080 })
  expect(optionTexts(selects()[1])).toEqual(['1080p', '720p', '480p', '360p'])
  await ui.change(selects()[1], '720')
  expect(spy).toHaveBeenLastCalledWith({ preset: 'compatible', height: 720 })
  // Lower heights survive the switch to Compatible, and Best keeps the height.
  await ui.change(selects()[0], 'best')
  expect(spy).toHaveBeenLastCalledWith({ preset: 'best', height: 720 })
  await ui.change(selects()[0], 'compatible')
  expect(spy).toHaveBeenLastCalledWith({ preset: 'compatible', height: 720 })
  await ui.change(selects()[0], 'audio')
  expect(spy).toHaveBeenLastCalledWith({ preset: 'audio', height: 720 })
  expect(selects()).toHaveLength(1)
  expect(ui.host.textContent).not.toContain('Highest resolution')
})

it('estimates how much each choice of existing videos downloads', () => {
  const info = source({
    counts: { listed: 40, queued: 0, done: 0, failed: 0, bytes: 0 },
    listedSeconds: 24000,
  })
  const all = estimateBytes(24000, 'compatible', 1080)
  expect(all).toBeGreaterThan(0)
  const o = { preset: 'compatible' as const, height: 1080, latest: 10 }
  expect(estimate({ ...o, backfill: 'none' }, info)).toEqual({ videos: 0, bytes: 0, upTo: false })
  expect(estimate({ ...o, backfill: 'all' }, info)).toEqual({ videos: 40, bytes: all, upTo: false })
  expect(estimate({ ...o, backfill: 'since' }, info)).toEqual({ videos: 40, bytes: all, upTo: true })
  expect(estimate({ ...o, backfill: 'latest' }, info)).toEqual({
    videos: 10,
    bytes: Math.round(all / 4),
    upTo: false,
  })
  // More than were listed is all of them; no number is none.
  expect(estimate({ ...o, backfill: 'latest', latest: 100 }, info).videos).toBe(40)
  expect(estimate({ ...o, backfill: 'latest', latest: null }, info)).toEqual({
    videos: 0,
    bytes: 0,
    upTo: false,
  })
  // Nothing listed yet estimates nothing.
  const empty = source({
    counts: { listed: 0, queued: 0, done: 0, failed: 0, bytes: 0 },
    listedSeconds: 0,
  })
  expect(estimate({ ...o, backfill: 'all' }, empty)).toEqual({ videos: 0, bytes: 0, upTo: false })
})

it('states the estimate and warns when it doesn’t fit the storage left', async () => {
  const info = source({ listedSeconds: 24000 })
  const all = estimateBytes(24000, 'compatible', 1080)
  const s = state()
  const line = (o: SourceOptions, st: State = s, mounted = false) =>
    ui.render(<EstimateLine o={o} info={info} s={st} mounted={mounted} />)

  await line(options({ backfill: 'none' }))
  expect(ui.host.textContent).toBe('Nothing is downloaded now; new uploads are.')
  await line(options({ backfill: 'none', follow: false }))
  expect(ui.host.textContent).toBe('Nothing is downloaded now.')

  // No quota means unlimited room.
  await line(options({ backfill: 'all' }))
  expect(ui.$('.estimate')!.textContent).toBe('About 40 videos · about ' + bytes(all) + ' at 1080p')
  expect(ui.$('[role=alert]')).toBeNull()

  await line(options({ backfill: 'since', preset: 'audio' }))
  expect(ui.$('.estimate')!.textContent).toBe(
    'Up to 40 videos · ' + bytes(estimateBytes(24000, 'audio', 1080)) + ' as audio',
  )

  const tight = { ...s, usage: { max: 1e9, used: 4e8 } }
  await line(options({ backfill: 'all' }), tight)
  expect(ui.$('[role=alert]')!.textContent).toBe(
    'That’s more than the ' +
      bytes(6e8) +
      ' left in your storage. Choose fewer videos or a mounted folder.',
  )
  // Over quota already shows no room at all.
  await line(options({ backfill: 'all' }), { ...s, usage: { max: 1e9, used: 2e9 } })
  expect(ui.$('[role=alert]')!.textContent).toContain('the 0 B left')
  // A small choice fits.
  await line(options({ backfill: 'latest', latest: 1 }), { ...s, usage: { max: 1e12, used: 0 } })
  expect(ui.$('.estimate')!.textContent).toBe(
    'About 1 video · about ' + bytes(Math.round(all / 40)) + ' at 1080p',
  )
  expect(ui.$('[role=alert]')).toBeNull()
  // Mounted folders don't count against the quota; DevDrive can't see their free space.
  await line(options({ backfill: 'all' }), tight, true)
  expect(ui.$('[role=alert]')).toBeNull()
  expect(ui.$('.muted')!.textContent).toBe('Check that the mounted disk has room for this.')
})

function Form({
  initial,
  kind = 'channel',
  s = drive(),
  info,
  spy,
}: {
  initial: SourceOptions
  kind?: 'channel' | 'playlist'
  s?: State
  info?: SourceInfo
  spy: (v: SourceOptions) => void
}) {
  const [v, setV] = useState(initial)
  return (
    <SourceForm
      kind={kind}
      value={v}
      s={s}
      info={info}
      onChange={(next) => {
        spy(next)
        setV(next)
      }}
    />
  )
}

it('chooses channel tabs, but never none of them', async () => {
  const spy = vi.fn()
  await ui.render(<Form initial={options({ tabs: ['videos'] })} spy={spy} />)
  expect(ui.$('legend')!.textContent).toBe('Include')
  const tab = (name: string) => labelled(name)!
  expect(ui.$$('fieldset')[0].textContent).toBe('IncludeVideosShortsPast live streams')
  expect(tab('Videos').checked).toBe(true)
  expect(tab('Videos').disabled).toBe(true)
  await ui.click(tab('Shorts'))
  expect(spy.mock.lastCall![0].tabs).toEqual(['videos', 'shorts'])
  expect(tab('Videos').disabled).toBe(false)
  await ui.click(tab('Videos'))
  expect(spy.mock.lastCall![0].tabs).toEqual(['shorts'])
  expect(tab('Shorts').disabled).toBe(true)
  expect(labelled('Keep downloading new uploads')!.checked).toBe(true)
})

it('has no tabs for playlists and says Keep in sync', async () => {
  const spy = vi.fn()
  await ui.render(<Form kind="playlist" initial={options({ follow: false })} spy={spy} />)
  expect(ui.$$('legend').map((l) => l.textContent)).not.toContain('Include')
  const follow = labelled('Keep in sync: archive videos added to the playlist')!
  expect(follow.checked).toBe(false)
  await ui.click(follow)
  expect(spy.mock.lastCall![0].follow).toBe(true)
  // The default destination names the kind.
  expect(ui.host.textContent).toContain('Your library folder, in a folder named after the playlist')
})

it('chooses which existing videos to download', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-06-15T12:00:00Z'))
  const spy = vi.fn()
  await ui.render(<Form initial={options({ backfill: 'none', latest: null })} spy={spy} />)
  const radio = (name: string) => labelled(name)!
  const since = () => ui.$<HTMLInputElement>('[aria-label="Uploaded since"]')!
  const latest = () => ui.$<HTMLInputElement>('[aria-label="How many of the latest videos"]')!
  expect(radio('None, only new uploads').checked).toBe(true)
  expect(since().disabled).toBe(true)
  expect(latest().disabled).toBe(true)

  // Since starts a year back.
  await ui.click(radio('Uploaded since'))
  expect(spy.mock.lastCall![0]).toMatchObject({ backfill: 'since', since: '2025-06-15' })
  expect(since().disabled).toBe(false)
  await ui.change(since(), '2024-01-02')
  expect(spy.mock.lastCall![0].since).toBe('2024-01-02')
  await ui.change(since(), '')
  expect(spy.mock.lastCall![0].since).toBeNull()
  await ui.change(since(), '2023-03-04')

  // The latest starts at 25; empty or below 1 means no number, and fractions are dropped.
  await ui.click(radio('The latest'))
  expect(spy.mock.lastCall![0]).toMatchObject({ backfill: 'latest', latest: 25 })
  expect(latest().value).toBe('25')
  await ui.change(latest(), '7.8')
  expect(spy.mock.lastCall![0].latest).toBe(7)
  await ui.change(latest(), '0')
  expect(spy.mock.lastCall![0].latest).toBeNull()
  await ui.change(latest(), '')
  expect(spy.mock.lastCall![0].latest).toBeNull()
  await ui.change(latest(), '12')

  await ui.click(radio('All'))
  expect(spy.mock.lastCall![0].backfill).toBe('all')
  // Earlier choices are kept when switching back.
  await ui.click(radio('Uploaded since'))
  expect(spy.mock.lastCall![0].since).toBe('2023-03-04')
  await ui.click(radio('The latest'))
  expect(spy.mock.lastCall![0].latest).toBe(12)
  await ui.click(radio('None, only new uploads'))
  expect(spy.mock.lastCall![0].backfill).toBe('none')
})

it('shows the estimate when the listing is known, treating mounted folders as unmetered', async () => {
  const spy = vi.fn()
  const s = { ...drive(), usage: { max: 1000, used: 0 } }
  const info = source()
  await ui.render(<Form initial={options({ backfill: 'all' })} s={s} info={info} spy={spy} />)
  expect(ui.$('.estimate')!.textContent).toContain('About 40 videos')
  expect(ui.$('[role=alert]')).not.toBeNull()
  await ui.change(labelled<HTMLSelectElement>('Destination')!, 'mc')
  expect(spy.mock.lastCall![0].folder).toBe('mc')
  expect(ui.$('[role=alert]')).toBeNull()
  expect(ui.host.textContent).toContain('Check that the mounted disk has room for this.')
  // A My Drive folder counts against the quota again.
  await ui.change(labelled<HTMLSelectElement>('Destination')!, 'a')
  expect(ui.$('[role=alert]')).not.toBeNull()
  await ui.change(labelled<HTMLSelectElement>('Destination')!, '')
  expect(spy.mock.lastCall![0].folder).toBeNull()
  // Without the listing there is no estimate.
  await ui.render(<Form initial={options({ backfill: 'all' })} key="other" spy={spy} />)
  expect(ui.$('.estimate')).toBeNull()
})

it('changes quality from the form', async () => {
  const spy = vi.fn()
  await ui.render(<Form initial={options()} spy={spy} />)
  await ui.change(labelled<HTMLSelectElement>('Quality')!, 'audio')
  expect(spy.mock.lastCall![0]).toMatchObject({ preset: 'audio', height: 1080 })
  await ui.change(labelled<HTMLSelectElement>('Quality')!, 'best')
  await ui.change(labelled<HTMLSelectElement>('Highest resolution')!, '1440')
  expect(spy.mock.lastCall![0]).toMatchObject({ preset: 'best', height: 1440 })
})

it('sets the advanced rules', async () => {
  const spy = vi.fn()
  await ui.render(<Form initial={options({ minSeconds: 120, maxSeconds: 5400 })} spy={spy} />)
  expect(ui.$('details.advanced summary')!.textContent).toBe('Advanced')
  const last = () => spy.mock.lastCall![0] as SourceOptions

  const langs = labelled('Subtitle languages')!
  expect(langs.placeholder).toBe('Your library languages')
  await ui.type(langs, 'en, ja')
  expect(last().subLangs).toEqual(['en', 'ja'])
  await ui.click(labelled('Automatic captions too'))
  expect(last().autoSubs).toBe(false)

  await ui.type(labelled('Only titles matching'), 'tutorial|review')
  expect(last().include).toBe('tutorial|review')
  await ui.type(labelled('Only titles matching'), '')
  expect(last().include).toBeNull()
  await ui.type(labelled('Skip titles matching'), '#shorts')
  expect(last().exclude).toBe('#shorts')
  await ui.type(labelled('Skip titles matching'), '')
  expect(last().exclude).toBeNull()

  // Lengths are typed in minutes and kept in seconds.
  expect(labelled('Shortest, in minutes')!.value).toBe('2')
  expect(labelled('Longest, in minutes')!.value).toBe('90')
  await ui.change(labelled('Shortest, in minutes'), '1.5')
  expect(last().minSeconds).toBe(90)
  await ui.change(labelled('Shortest, in minutes'), '')
  expect(last().minSeconds).toBeNull()
  expect(labelled('Shortest, in minutes')!.value).toBe('')
  await ui.change(labelled('Longest, in minutes'), '30')
  expect(last().maxSeconds).toBe(1800)
  await ui.change(labelled('Longest, in minutes'), '')
  expect(last().maxSeconds).toBeNull()

  // Keep rules: counts and days start at 1, days after watching at 0.
  await ui.change(labelled('Only the latest'), '50')
  expect(last().keepLatest).toBe(50)
  await ui.change(labelled('Only the latest'), '0')
  expect(last().keepLatest).toBeNull()
  await ui.change(labelled('Only uploads from the last … days'), '30')
  expect(last().keepDays).toBe(30)
  await ui.change(labelled('Only uploads from the last … days'), '')
  expect(last().keepDays).toBeNull()
  await ui.change(labelled('Remove … days after watching'), '0')
  expect(last().watchedDays).toBe(0)
  await ui.change(labelled('Remove … days after watching'), '-1')
  expect(last().watchedDays).toBeNull()
  await ui.change(labelled('Remove … days after watching'), '3')
  expect(last().watchedDays).toBe(3)

  await ui.click(labelled('Fetch SponsorBlock segments'))
  expect(last().sponsor).toBe(true)
  await ui.click(labelled('Save the top comments'))
  expect(last().comments).toBe(true)

  const interval = labelled<HTMLSelectElement>('Check for new videos every')!
  expect(optionTexts(interval)).toEqual([
    '1 hour',
    '3 hours',
    '6 hours',
    '12 hours',
    '1 day',
    '3 days',
    '7 days',
  ])
  expect(interval.value).toBe('180')
  await ui.change(interval, '1440')
  expect(last().interval).toBe(1440)
  // Everything else is untouched.
  expect(last()).toMatchObject({
    tabs: ['videos', 'streams'],
    backfill: 'latest',
    latest: 25,
    folder: null,
  })
})

it('picks the option fields out of a source', () => {
  const x = source({
    backfill: 'since',
    since: '2026-01-01',
    folder: 'a',
    subLangs: ['de'],
    keepDays: 9,
  })
  const o = optionsOf(x)
  expect(o).toEqual(
    options({ backfill: 'since', since: '2026-01-01', folder: 'a', subLangs: ['de'], keepDays: 9 }),
  )
  expect(Object.keys(o).sort()).toEqual(Object.keys(options()).sort())
})
