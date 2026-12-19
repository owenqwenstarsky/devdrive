// @vitest-environment jsdom
// Videos → Library settings: loading, changing, saving the person's defaults and discarding changes.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { VideoSettings } from '../../../contracts/src/videos'
import { fakeApi, item, mount, state, type Call } from '../dom.test-utils'
import { clampWatched, LibrarySettings } from './LibrarySettings'

let ui: ReturnType<typeof mount>
let api: ReturnType<typeof fakeApi>
let answers: Record<string, unknown>
const notify = vi.fn()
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
  folderName: null,
  preset: 'compatible',
  height: 1080,
  subLangs: ['en'],
  autoSubs: true,
  autoplay: true,
  sponsor: 'off',
  watchedAt: 92,
  paused: false,
  ...over,
})

beforeEach(() => {
  ui = mount()
  failures.length = 0
  answers = { settings: settings() }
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
    <LibrarySettings
      s={state([item({ id: 'f1', name: 'Archive', kind: 'folder' })])}
      go={vi.fn()}
      refresh={vi.fn(async () => {})}
      run={run}
      parts={['videos', 'settings']}
      share={vi.fn()}
      notify={notify}
    />,
  )
const labelled = <T extends HTMLElement = HTMLInputElement>(text: string) =>
  ui
    .$$('label')
    .find((l) => l.textContent?.trim().startsWith(text))
    ?.querySelector<T>('input, select')
const save = () => ui.byText('Save')!
const langs = () => labelled('Subtitle languages')!

it('loads the settings, then shows them', async () => {
  let answer!: (v: unknown) => void
  answers.settings = () => new Promise((r) => (answer = r))
  await open()
  expect(ui.$('[role=status]')!.textContent).toBe('Loading…')
  await act(async () => answer(settings({ folder: 'f1', sponsor: 'mark', subLangs: ['en', 'de'] })))
  expect(api.posts()).toEqual([{ op: 'settings' }])
  expect(ui.$('h1')!.textContent).toBe('Library settings')
  expect(ui.$$('h2').map((h) => h.textContent)).toEqual(['Where videos go', 'Quality', 'Watching'])
  const folder = labelled<HTMLSelectElement>('Folder')!
  expect(folder.value).toBe('f1')
  expect(folder.options[0].textContent).toBe('My Drive / YouTube')
  expect(langs().value).toBe('en, de')
  expect(langs().placeholder).toBe('en')
  expect(ui.$<HTMLInputElement>('[aria-label="Percent watched"]')!.value).toBe('92')
  const sponsor = ui.$$<HTMLInputElement>('input[name=sponsor]')
  expect(sponsor.map((r) => r.checked)).toEqual([false, true, false])
  expect(sponsor.map((r) => r.parentElement!.textContent)).toEqual([
    'Off · Play everything',
    'Show · Mark sponsors, intros and reminders on the seek bar',
    'Skip · Skip them automatically, with Undo',
  ])
  // Nothing changed yet.
  expect(save().disabled).toBe(true)
  expect(ui.byText('Discard changes')).toBeUndefined()
})

it('saves every change with only the fields the server accepts', async () => {
  answers.saveSettings = (call: Call) => settings({ ...call.body, op: undefined, folderName: 'Archive' })
  await open()
  await ui.change(labelled<HTMLSelectElement>('Folder')!, 'f1')
  expect(save().disabled).toBe(false)
  await ui.change(labelled<HTMLSelectElement>('Quality')!, 'best')
  await ui.change(labelled<HTMLSelectElement>('Highest resolution')!, '2160')
  await ui.type(langs(), 'fr, ja,')
  expect(langs().value).toBe('fr, ja,')
  await ui.click(labelled('Automatic captions when there are no others'))
  await ui.click(labelled('Play the next video automatically'))
  await ui.click(ui.$$<HTMLInputElement>('input[name=sponsor]')[2])
  const percent = ui.$<HTMLInputElement>('[aria-label="Percent watched"]')!
  await ui.change(percent, '75')
  expect(percent.value).toBe('75')
  await ui.submit(ui.$<HTMLFormElement>('form'))
  expect(api.posts().at(-1)).toEqual({
    op: 'saveSettings',
    folder: 'f1',
    preset: 'best',
    height: 2160,
    subLangs: ['fr', 'ja'],
    autoSubs: false,
    autoplay: false,
    sponsor: 'skip',
    watchedAt: 75,
  })
  expect(notify).toHaveBeenCalledWith('Settings saved')
  expect(failures).toEqual([])
  // The saved settings are the new baseline, and the language field starts over from them.
  expect(save().disabled).toBe(true)
  expect(langs().value).toBe('fr, ja')
})

it('lets the watched percentage be typed, then keeps it between 50 and 100', async () => {
  answers.saveSettings = (call: Call) => settings({ ...call.body, op: undefined })
  await open()
  const percent = () => ui.$<HTMLInputElement>('[aria-label="Percent watched"]')!
  const blur = () =>
    act(async () => void percent().dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
  // Typing digit by digit isn't clamped along the way.
  await ui.change(percent(), '7')
  expect(percent().value).toBe('7')
  await ui.change(percent(), '75')
  expect(percent().value).toBe('75')
  await blur()
  expect(percent().value).toBe('75')
  await ui.change(percent(), '120')
  await blur()
  expect(percent().value).toBe('100')
  await ui.change(percent(), '10')
  await blur()
  expect(percent().value).toBe('50')
  // Blank goes back to the saved value.
  await ui.change(percent(), '')
  await blur()
  expect(percent().value).toBe('92')
  await blur()
  expect(percent().value).toBe('92')
  // Saving with Enter, before the field loses focus, clamps too.
  await ui.change(percent(), '30')
  await ui.submit(ui.$<HTMLFormElement>('form'))
  expect(api.posts().at(-1)).toMatchObject({ op: 'saveSettings', watchedAt: 50 })
  expect(percent().value).toBe('50')
})

it('clampWatched rounds and clamps typed values', () => {
  expect(clampWatched('80.6', 90)).toBe(81)
  expect(clampWatched('abc', 90)).toBe(90)
  expect(clampWatched(' ', 70)).toBe(70)
  expect(clampWatched('101', 90)).toBe(100)
})

it('saves English subtitles when the language list is left empty', async () => {
  answers.saveSettings = settings()
  await open()
  await ui.type(langs(), ' , ')
  await ui.submit(ui.$<HTMLFormElement>('form'))
  expect(api.posts().at(-1)).toMatchObject({ op: 'saveSettings', subLangs: ['en'] })
})

it('discards changes, resetting the language field too', async () => {
  await open()
  await ui.type(langs(), 'fr, de')
  await ui.change(labelled<HTMLSelectElement>('Quality')!, 'audio')
  expect(labelled('Highest resolution')).toBeUndefined()
  await ui.click(ui.byText('Discard changes'))
  expect(langs().value).toBe('en')
  expect(labelled<HTMLSelectElement>('Quality')!.value).toBe('compatible')
  expect(save().disabled).toBe(true)
  expect(ui.byText('Discard changes')).toBeUndefined()
  expect(api.posts()).toEqual([{ op: 'settings' }])
})

it('reports a failed save and keeps the changes', async () => {
  answers.saveSettings = () => Response.json({ error: 'Choose a folder' }, { status: 400 })
  await open()
  await ui.change(labelled<HTMLSelectElement>('Folder')!, 'f1')
  await ui.submit(ui.$<HTMLFormElement>('form'))
  expect(failures).toEqual(['Choose a folder'])
  expect(notify).not.toHaveBeenCalled()
  expect(save().disabled).toBe(false)
})
