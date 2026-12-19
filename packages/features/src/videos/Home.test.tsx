// @vitest-environment jsdom
// Videos home: the paged-list and card-action hooks, the library filters and sort, search results,
// the empty state, the shelves and the channel row.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Page, VideoCard, VideoHome } from '../../../contracts/src/videos'
import { fakeApi, mount, state, type Call } from '../dom.test-utils'
import { Home, useAct, usePaged } from './Home'
import type { Act } from './VideoCard'

const card = (over: Partial<VideoCard> = {}): VideoCard => ({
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
  ...over,
})
const home = (over: Partial<VideoHome> = {}): VideoHome => ({
  continue: [],
  fresh: [],
  channels: [],
  status: {
    active: 0,
    queued: 0,
    failed: 0,
    paused: false,
    server: { paused: false, until: null, reason: null },
  },
  sources: 0,
  archived: 0,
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
const ops = () => api.posts().map((b) => b.op)

beforeEach(() => {
  ui = mount()
  failures.length = 0
  answers = {}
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

/** A promise to resolve later. */
function later<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

describe('usePaged', () => {
  type Paged = ReturnType<typeof usePaged<string>>
  let paged: Paged
  function Harness({
    load,
    dep,
  }: {
    load: (after: string | null) => Promise<Page<string>>
    dep?: number
  }) {
    paged = usePaged(load, run, [dep])
    return <p>{paged.page ? paged.page.items.join(',') + '|' + paged.page.next : 'none'}</p>
  }

  it('loads the first page on mount and appends more', async () => {
    const load = vi.fn(async (after: string | null) =>
      after ? { items: ['c', 'd'], next: null } : { items: ['a', 'b'], next: 'n1' },
    )
    await ui.render(<Harness load={load} />)
    expect(ui.host.textContent).toBe('a,b|n1')
    await act(() => paged.more())
    expect(load).toHaveBeenLastCalledWith('n1')
    expect(ui.host.textContent).toBe('a,b,c,d|null')
    // No next page: more does nothing.
    await act(() => paged.more())
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('reloads, and lets callers set the page', async () => {
    let n = 0
    const load = vi.fn(async () => ({ items: ['v' + ++n], next: null }))
    await ui.render(<Harness load={load} />)
    expect(ui.host.textContent).toBe('v1|null')
    await act(() => paged.reload())
    expect(ui.host.textContent).toBe('v2|null')
    await act(async () => paged.set({ items: ['set'], next: 'z' }))
    expect(ui.host.textContent).toBe('set|z')
  })

  it('clears the page and ignores stale answers when its dependencies change', async () => {
    const first = later<Page<string>>(),
      second = later<Page<string>>()
    const load = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await ui.render(<Harness load={load} dep={1} />)
    await ui.render(<Harness load={load} dep={2} />)
    expect(ui.host.textContent).toBe('none')
    await act(async () => second.resolve({ items: ['new'], next: null }))
    await act(async () => first.resolve({ items: ['old'], next: null }))
    expect(ui.host.textContent).toBe('new|null')
  })

  it('drops a page of more that finishes after a reload', async () => {
    const more = later<Page<string>>()
    const load = vi
      .fn()
      .mockResolvedValueOnce({ items: ['a'], next: 'n1' })
      .mockReturnValueOnce(more.promise)
      .mockResolvedValueOnce({ items: ['fresh'], next: null })
    await ui.render(<Harness load={load} />)
    let pending!: Promise<void>
    await act(async () => {
      pending = paged.more()
    })
    await act(() => paged.reload())
    await act(async () => {
      more.resolve({ items: ['late'], next: null })
      await pending
    })
    expect(ui.host.textContent).toBe('fresh|null')
  })
})

describe('useAct', () => {
  let actFn: Act
  const reload = vi.fn(async () => {})
  function Harness() {
    actFn = useAct(run, notify, reload)
    return null
  }
  const confirm = vi.fn(() => true)
  beforeEach(async () => {
    vi.stubGlobal('confirm', confirm)
    await ui.render(<Harness />)
  })
  const fire = (op: string, ids: string[], extra?: object) =>
    act(async () => {
      actFn(op, ids, extra)
    })

  it.each([
    ['archive', undefined, 'Queued for archiving'],
    ['retry', undefined, 'Queued again'],
    ['cancel', undefined, 'Download cancelled'],
    ['restore', undefined, 'Restored from trash'],
    ['ignore', { value: true }, 'Won’t be archived'],
    ['ignore', { value: false }, 'Videos can be archived again'],
  ])('runs %s and says what happened', async (op, extra, message) => {
    await fire(op, ['a', 'b'], extra)
    expect(api.posts()).toEqual([{ op, ids: ['a', 'b'], ...extra }])
    expect(api.calls[0]!.url).toBe('/api/v1/videos')
    expect(notify).toHaveBeenCalledWith(message)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('stays quiet for ops without a message', async () => {
    await fire('watched', ['a'], { value: true })
    expect(api.posts()).toEqual([{ op: 'watched', ids: ['a'], value: true }])
    expect(notify).not.toHaveBeenCalled()
    expect(reload).toHaveBeenCalled()
  })

  it('sends a single id to prioritize', async () => {
    await fire('prioritize', ['a', 'b'])
    expect(api.posts()).toEqual([{ op: 'prioritize', id: 'a' }])
  })

  it('asks before removing one or several videos', async () => {
    await fire('remove', ['a'])
    expect(confirm).toHaveBeenLastCalledWith('Move this video to trash and stop archiving it?')
    expect(notify).toHaveBeenCalledWith('Moved to trash')
    await fire('remove', ['a', 'b', 'c'])
    expect(confirm).toHaveBeenLastCalledWith('Move 3 videos to trash and stop archiving them?')
    expect(api.posts()).toHaveLength(2)
  })

  it('does nothing when removal is not confirmed', async () => {
    confirm.mockReturnValueOnce(false)
    await fire('remove', ['a'])
    expect(api.calls).toHaveLength(0)
    expect(notify).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })

  it('reports failures through run without reloading', async () => {
    answers.archive = () => Response.json({ error: 'Nope' }, { status: 400 })
    await fire('archive', ['a'])
    expect(failures).toEqual(['Nope'])
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('Home', () => {
  const open = (query = '', add?: () => void) =>
    ui.render(
      <Home
        s={state()}
        go={go}
        parts={['videos']}
        refresh={async () => {}}
        run={run}
        share={vi.fn()}
        notify={notify}
        query={query}
        add={add}
      />,
    )
  const libraryCalls = () => api.posts().filter((b) => b.op === 'library')

  it('shows loading until home arrives', async () => {
    const pending = later<unknown>()
    answers.home = () => pending.promise
    await open()
    expect(ui.$('[role=status]')!.textContent).toBe('Loading…')
    await act(async () => pending.resolve(home()))
    expect(ui.$('.empty h2')!.textContent).toBe('Keep the videos you care about')
  })

  it('explains how to start when nothing is archived', async () => {
    answers.home = home()
    answers.settings = { folderName: null }
    await open()
    expect(ui.$('.empty')!.textContent).toContain('press A')
    expect(ui.$('.empty')!.textContent).toContain('Videos are saved to My Drive / YouTube.')
    expect(ui.$('.video-library')).toBeNull()
    expect(ops()).toEqual(['home', 'settings'])
    // Without a way to open Add, there's no button.
    expect(ui.byText('Add a video or channel')).toBeUndefined()
  })

  it('names the chosen folder and opens Add from the empty state', async () => {
    answers.home = home()
    answers.settings = { folderName: 'My Drive / Talks' }
    const add = vi.fn()
    await open('', add)
    expect(ui.$('.empty p.muted strong')!.textContent).toBe('My Drive / Talks')
    await ui.click(ui.byText('Add a video or channel'))
    expect(add).toHaveBeenCalledOnce()
  })

  it('keeps the default folder when settings fail to load', async () => {
    answers.home = home()
    answers.settings = () => Response.json({ error: 'Down' }, { status: 500 })
    await open()
    expect(ui.$('.empty')!.textContent).toContain('My Drive / YouTube')
  })

  it('ignores settings that arrive after leaving the empty state', async () => {
    answers.home = home()
    const pending = later<unknown>()
    answers.settings = () => pending.promise
    await open()
    await ui.unmount()
    await act(async () => pending.resolve({ folderName: 'Late' }))
    ui = mount()
  })

  it.each([
    ['archived', { archived: 1 }],
    ['sources', { sources: 1 }],
    ['continue', { continue: [card()] }],
    ['fresh', { fresh: [card()] }],
  ])('shows the library once there is anything (%s)', async (_, over) => {
    answers.home = home(over)
    answers.library = { items: [], next: null }
    await open()
    expect(ui.$('.empty')).toBeNull()
    expect(ui.$('.video-library')).not.toBeNull()
  })

  it('shows the shelves and channels, and opens a channel', async () => {
    answers.home = home({
      archived: 3,
      continue: [card({ progress: { position: 30, duration: 213, watched: false } })],
      fresh: [card({ id: 'aaaaaaaaaaa', title: 'Fresh one' })],
      channels: [
        { id: 'UC1', title: 'Alpha', handle: '@alpha', avatar: 'av1', unwatched: 2 },
        { id: 'UC2', title: 'beta', handle: null, avatar: null, unwatched: 1 },
        { id: 'UC3', title: 'Gamma', handle: null, avatar: null, unwatched: 0 },
      ],
    })
    answers.library = { items: [], next: null }
    await open()
    expect(ui.$('section[aria-label="Continue watching"] .video-card')).not.toBeNull()
    expect(ui.$('section[aria-label="New"]')!.textContent).toContain('Fresh one')
    const chips = ui.$$('.channel-chip')
    expect(chips).toHaveLength(3)
    expect(chips[0]!.querySelector('img')!.getAttribute('src')).toBe('/api/v1/video-assets/av1')
    expect(chips[0]!.querySelector('.count')!.getAttribute('aria-label')).toBe('2 unwatched videos')
    expect(chips[1]!.querySelector('.avatar-blank')!.textContent).toBe('b')
    expect(chips[1]!.querySelector('.count')!.getAttribute('aria-label')).toBe('1 unwatched video')
    expect(chips[2]!.querySelector('.count')).toBeNull()
    await ui.click(chips[1])
    expect(go).toHaveBeenCalledWith('/videos/channel/UC2')
  })

  it('hides empty shelves and the channel row', async () => {
    answers.home = home({ archived: 1 })
    answers.library = { items: [], next: null }
    await open()
    expect(ui.$('.video-shelf')).toBeNull()
    expect(ui.$('.video-channels')).toBeNull()
    expect(ui.$('.video-library p.muted')!.textContent).toBe('No videos here.')
  })

  it('reloads home after an action on a shelf', async () => {
    answers.home = home({ continue: [card({ state: 'listed', item: null })] })
    answers.library = { items: [], next: null }
    await open()
    await ui.click(ui.$('.video-shelf .video-cta'))
    expect(ops()).toEqual(['home', 'library', 'archive', 'home'])
    expect(notify).toHaveBeenCalledWith('Queued for archiving')
  })

  describe('library', () => {
    beforeEach(() => {
      answers.home = home({ archived: 5 })
    })

    it('loads with the default filter and sort, then changes them', async () => {
      answers.library = { items: [card()], next: null }
      await open()
      expect(libraryCalls()).toEqual([{ op: 'library', filter: 'all', sort: 'added' }])
      const all = ui.byText('All', '.segmented button')!
      expect(all.getAttribute('aria-pressed')).toBe('true')
      await ui.click(ui.byText('Shorts', '.segmented button'))
      expect(ui.byText('Shorts', '.segmented button')!.getAttribute('aria-pressed')).toBe('true')
      expect(all.getAttribute('aria-pressed')).toBe('false')
      expect(libraryCalls().at(-1)).toEqual({ op: 'library', filter: 'shorts', sort: 'added' })
      await ui.change(ui.$<HTMLSelectElement>('select[aria-label="Sort library"]'), 'longest')
      expect(libraryCalls().at(-1)).toEqual({ op: 'library', filter: 'shorts', sort: 'longest' })
      expect(ui.$$('.segmented button').map((b) => b.textContent)).toEqual([
        'All',
        'Unwatched',
        'Shorts',
        'Live',
        'Audio',
        'No longer on YouTube',
      ])
    })

    it('shows loading while a filter loads', async () => {
      answers.library = { items: [card()], next: null }
      await open()
      const pending = later<unknown>()
      answers.library = () => pending.promise
      await ui.click(ui.byText('Live', '.segmented button'))
      expect(ui.$('.video-library [role=status]')).not.toBeNull()
      await act(async () => pending.resolve({ items: [], next: null }))
      expect(ui.$('.video-library [role=status]')).toBeNull()
    })

    it('pages with Show more', async () => {
      answers.library = (c: Call) =>
        c.body.after
          ? { items: [card({ id: 'ccccccccccc', title: 'Page two' })], next: null }
          : { items: [card()], next: 'cur1' }
      await open()
      await ui.click(ui.byText('Show more'))
      expect(libraryCalls().at(-1)).toEqual({
        op: 'library',
        filter: 'all',
        sort: 'added',
        after: 'cur1',
      })
      expect(ui.$$('.video-library .video-card')).toHaveLength(2)
      expect(ui.byText('Show more')).toBeUndefined()
    })

    it('reloads the library and home after an action', async () => {
      answers.library = { items: [card({ state: 'failed', item: null })], next: null }
      await open()
      await ui.click(ui.$('.video-library .video-cta'))
      expect(ops()).toEqual(['home', 'library', 'retry', 'library', 'home'])
    })
  })

  describe('search', () => {
    it('shows results for the query without loading home', async () => {
      answers.search = { items: [card({ title: 'Found it' })], next: null }
      await open('cats & dogs')
      expect(api.posts()).toEqual([{ op: 'search', q: 'cats & dogs' }])
      expect(ui.$('h2')!.textContent).toBe('Results for “cats & dogs”')
      expect(ui.$('section[aria-label="Search results"]')!.textContent).toContain('Found it')
    })

    it('shows loading, then an explanation when nothing matched', async () => {
      const pending = later<unknown>()
      answers.search = () => pending.promise
      await open('zzz')
      expect(ui.$('[role=status]')).not.toBeNull()
      await act(async () => pending.resolve({ items: [], next: null }))
      expect(ui.$('.empty.compact h2')!.textContent).toBe('No videos found')
      expect(ui.$('.empty')!.textContent).toContain('transcripts')
    })

    it('pages results and reloads them after an action', async () => {
      answers.search = (c: Call) =>
        c.body.after
          ? {
              items: [card({ id: 'ccccccccccc', title: 'More', state: 'listed', item: null })],
              next: null,
            }
          : { items: [card()], next: 'p2' }
      await open('q')
      await ui.click(ui.byText('Show more'))
      expect(api.posts().at(-1)).toEqual({ op: 'search', q: 'q', after: 'p2' })
      await ui.click(ui.$('.video-cta'))
      expect(ops()).toEqual(['search', 'search', 'archive', 'search'])
    })
  })
})
