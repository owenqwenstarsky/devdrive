// @vitest-environment jsdom
// Where Videos meets the rest of the app: the sidebar page, /videos while it's off, Open in Videos and the Drive icon.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Item, State } from '../../../contracts/src/client'
import { pages, Shell, titleOf } from '../../../ui/src/Shell'
import App from '../App'
import { Drive } from '../drive/Drive'
import { fakeApi, item, mount, polyfillDialog, state, type Call } from '../dom.test-utils'
import { Viewer } from '../preview/Viewer'

vi.mock('./Videos', () => ({
  Videos: ({ parts }: { parts: string[] }) => <p id="videos">{'Videos at ' + parts.join('/')}</p>,
}))

let ui: ReturnType<typeof mount>
let restoreDialog: () => void
const go = vi.fn()
const run = vi.fn(async (fn: () => Promise<unknown>) => void (await fn()))
const withVideos = (videos: State['videos'], items: Item[] = []): State => ({ ...state(items), videos })
const clip = item({ id: 'c1', name: 'Never gonna.mp4', size: 2048, video: { id: 'dQw4w9WgXcQ' } })

beforeEach(() => {
  ui = mount()
  restoreDialog = polyfillDialog()
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('scrollTo', () => {})
})
afterEach(async () => {
  await ui.unmount()
  restoreDialog()
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState({}, '', '/')
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('lists Videos above Trash only while the server has it on', () => {
  const routes = (s: State) => pages(s).map((p) => p.route)
  expect(routes(withVideos(undefined))).not.toContain('videos')
  expect(routes(withVideos({ enabled: false }))).not.toContain('videos')
  const on = routes(withVideos({ enabled: true }))
  expect(on.slice(-2)).toEqual(['videos', 'trash'])
  expect(pages(withVideos({ enabled: true })).at(-2)).toMatchObject({ name: 'Videos', route: 'videos' })
  expect(on).toHaveLength(routes(withVideos(undefined)).length + 1)
  expect(titleOf(withVideos({ enabled: true }), 'videos').name).toBe('Videos')
  // While off, a stray /videos title falls back to the instance name.
  expect(titleOf(withVideos(undefined), 'videos').name).toBe('DevDrive')
})

it('names the Videos page in the sidebar', async () => {
  await ui.render(
    <Shell s={withVideos({ enabled: true })} go={go} view="videos" logout={vi.fn()}>
      <p />
    </Shell>,
  )
  const link = ui.$$('nav button, nav a').find((b) => b.textContent === 'Videos')
  expect(link).toBeDefined()
  expect(document.title).toBe('Videos · DevDrive')
})

async function openApp(path: string, videos: State['videos']) {
  const api = fakeApi((call: Call) => {
    if (call.url.startsWith('/api/v1/browse/'))
      return Response.json({ error: 'Not found' }, { status: 404 })
    if (call.url === '/api/v1/items' && call.method === 'GET') return withVideos(videos)
    if (call.body?.op === 'transfers') return []
    return {}
  })
  history.replaceState({}, '', path)
  await ui.render(<App />)
  return api
}

it('says Videos are turned off at /videos while the switch is off', async () => {
  const api = await openApp('/videos/watch/dQw4w9WgXcQ', undefined)
  expect(ui.$('#videos')).toBeNull()
  expect(ui.$('.empty h2')!.textContent).toBe('Videos are turned off')
  expect(ui.$('.empty')!.textContent).toContain(
    'An administrator can turn on YouTube archiving in Administration → Videos.',
  )
  // Video ids in the path are never looked up as mounted folders.
  expect(api.calls.some((c) => c.url.startsWith('/api/v1/browse/'))).toBe(false)
  await ui.click(ui.byText('Back to all files'))
  expect(location.pathname).toBe('/files')
})

it('opens the Videos section at /videos while the switch is on', async () => {
  const api = await openApp('/videos/watch/dQw4w9WgXcQ', { enabled: true })
  expect(ui.$('#videos')!.textContent).toBe('Videos at videos/watch/dQw4w9WgXcQ')
  expect(ui.$('.empty')).toBeNull()
  expect(api.calls.some((c) => c.url.startsWith('/api/v1/browse/'))).toBe(false)
})

const detail = {
  id: 'dQw4w9WgXcQ',
  title: 'Never gonna',
  channelName: 'Rick',
  thumb: null,
  audio: false,
  kind: 'video',
  duration: 212,
  progress: { position: 30, duration: 212, watched: false },
  chapters: [{ start: 0, end: 212, title: 'Song' }],
  sponsor: [],
  subtitles: [],
}
async function preview(x: Item, s: State, video: unknown = detail) {
  const api = fakeApi((call) => {
    if (call.body?.op === 'detail') return { head: 1, comments: [], grants: [], revisions: [] }
    if (call.body?.op === 'video') return video
    return {}
  })
  await ui.render(
    <Viewer
      key={Math.random()}
      x={x}
      s={s}
      go={go}
      refresh={vi.fn(async () => {})}
      run={run}
      share={vi.fn()}
      parts={['preview', x.id]}
    />,
  )
  return api
}

it('opens an archived video’s file in Videos from its preview', async () => {
  await preview(clip, withVideos({ enabled: true }, [clip]))
  const button = ui.byText('Open in Videos')!
  expect(button.className).toBe('primary')
  await ui.click(button)
  expect(go).toHaveBeenCalledWith('/videos/watch/dQw4w9WgXcQ')

  // Not while Videos is off, and never for ordinary files.
  await preview(clip, withVideos(undefined, [clip]))
  expect(ui.byText('Open in Videos')).toBeUndefined()
  await preview(clip, withVideos({ enabled: false }, [clip]))
  expect(ui.byText('Open in Videos')).toBeUndefined()
  const plain = item({ id: 'p1', name: 'holiday.mp4' })
  await preview(plain, withVideos({ enabled: true }, [plain]))
  expect(ui.byText('Open in Videos')).toBeUndefined()
})

it('plays an archived video’s file in the Videos player, or the plain one when its details fail', async () => {
  const api = await preview(clip, withVideos({ enabled: true }, [clip]))
  expect(api.posts()).toContainEqual({ op: 'video', id: 'dQw4w9WgXcQ' })
  expect(ui.$('.player video')!.getAttribute('src')).toBe('/api/v1/download/c1?v=1')
  expect(ui.$('[aria-label="Seek"]')).not.toBeNull()
  await preview(
    clip,
    withVideos({ enabled: true }, [clip]),
    Response.json({ error: 'Gone' }, { status: 404 }),
  )
  expect(ui.$('.player')).toBeNull()
  expect(ui.$('video[controls]')!.getAttribute('src')).toBe('/api/v1/download/c1?v=1')
  // Audio-only archives fall back to <audio>.
  const song = item({ id: 'a1', name: 'Never gonna.m4a', video: { id: 'dQw4w9WgXcQ' } })
  await preview(
    song,
    withVideos({ enabled: true }, [song]),
    Response.json({ error: 'Gone' }, { status: 404 }),
  )
  expect(ui.$('audio[controls]')).not.toBeNull()
  // Ordinary files and Videos turned off keep the plain player without asking for details.
  const offApi = await preview(clip, withVideos({ enabled: false }, [clip]))
  expect(offApi.posts().some((b) => b.op === 'video')).toBe(false)
  expect(ui.$('video[controls]')).not.toBeNull()
})

it('marks archived videos in Drive lists and grids', async () => {
  const other = item({ id: 'o1', name: 'notes.txt' })
  const s = withVideos({ enabled: true }, [clip, other])
  fakeApi((call) => (call.body?.op === 'transfers' ? [] : {}))
  await ui.render(
    <Shell s={s} go={go} view="files" logout={vi.fn()}>
      <Drive
        s={s}
        go={go}
        parts={['files']}
        tree={false}
        refresh={vi.fn(async () => {})}
        run={run}
        share={vi.fn()}
      />
    </Shell>,
  )
  const marked = () =>
    ui
      .$$('[aria-label="Archived YouTube video"]')
      .map((m) => m.closest('article')!.querySelector('.title')!.textContent)
  expect(marked()).toEqual(['Never gonna.mp4'])
  await ui.click(ui.$('[aria-label="list"]'))
  expect(ui.$('.list')).not.toBeNull()
  expect(marked()).toEqual(['Never gonna.mp4'])
})
