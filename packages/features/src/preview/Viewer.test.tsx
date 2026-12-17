// @vitest-environment jsdom
// The file preview: picks a renderer by extension, loads details and text, restores and uploads versions,
// and lists the other files in the same folder.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Item } from '../../../contracts/src/client'
import { fakeApi, item, mount, state, type Call } from '../dom.test-utils'
import { Viewer } from './Viewer'

const revisions = [
  { number: 2, created: '2026-02-01T00:00:00Z', size: 10 },
  { number: 1, created: '2026-01-01T00:00:00Z', size: 5 },
]
let ui: ReturnType<typeof mount>
const go = vi.fn()
const refresh = vi.fn(async () => {})
const share = vi.fn()
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})
let text: (call: Call) => unknown
let api: ReturnType<typeof fakeApi>

beforeEach(() => {
  ui = mount()
  failures.length = 0
  text = () => new Response('hello\nworld')
  api = fakeApi((call) => {
    if (call.url === '/api/v1/items' && call.body?.op === 'detail')
      return { head: 2, comments: [], grants: [], revisions }
    if (call.url.startsWith('/api/v1/download/')) return text(call)
    return {}
  })
})
afterEach(async () => {
  await ui.unmount()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  sessionStorage.clear()
})

async function open(x: Item, items: Item[] = [x], back?: string) {
  await ui.render(
    <Viewer
      x={x}
      s={state(items)}
      go={go}
      refresh={refresh}
      run={run}
      share={share}
      parts={['preview', x.id]}
      back={back}
    />,
  )
}

it('shows a text file with its details and version history', async () => {
  const folder = item({ id: 'f', name: 'Team', kind: 'folder' })
  const x = item({ id: 'a', name: 'notes.txt', parent: 'f', head: 2, size: 2048, tags: ['draft', 'q1'] })
  await open(x, [folder, x])
  expect(api.calls.find((c) => c.body?.op === 'detail')).toMatchObject({
    url: '/api/v1/items',
    method: 'POST',
    body: { op: 'detail', id: 'a' },
  })
  const read = api.calls.find((c) => c.url.startsWith('/api/v1/download/'))!
  expect(read.url).toBe('/api/v1/download/a?v=2')
  expect((read.init!.headers as Record<string, string>).Range).toBe('bytes=0-262143')
  expect(ui.$('h1')!.textContent).toBe('notes.txt')
  expect(ui.$('.title-block small')!.textContent).toContain('TXT · 2 KB')
  expect(ui.$('.code pre:not([aria-hidden])')!.textContent).toBe('hello\nworld')
  expect(ui.$('.code pre[aria-hidden]')!.textContent).toBe('1\n2')
  expect(ui.$<HTMLAnchorElement>('a.button')!.getAttribute('href')).toBe('/api/v1/download/a?v=2&save')
  expect([...ui.$$('.chip')].map((c) => c.textContent)).toEqual(['draft', 'q1'])
  // Newest revision is current and cannot be restored; the older one can.
  const rows = ui.$$('.revision')
  expect(rows.map((r) => r.querySelector('strong')!.textContent)).toEqual(['v2Current', 'v1'])
  expect(rows[0].querySelector('button')).toBeNull()
  expect(ui.$('[aria-label="Download version 1"]')!.getAttribute('href')).toBe(
    '/api/v1/download/a?v=1&save',
  )

  // Back returns to the containing folder, named after it.
  const back = ui.$('[aria-label="Back to Team"]')!
  await ui.click(back)
  expect(go).toHaveBeenCalledWith('/files/f')

  // Owners can share.
  await ui.click(ui.byText('Share'))
  expect(share).toHaveBeenCalledWith(x)
})

it('restores an older version and refreshes the drive', async () => {
  const x = item({ id: 'a', name: 'notes.md', head: 2, level: 2 })
  await open(x)
  expect(ui.byText('Share')).toBeUndefined()
  await ui.click(ui.byText('Restore'))
  expect(api.posts()).toContainEqual({ op: 'restoreVersion', id: 'a', base: 1, head: 2 })
  expect(refresh).toHaveBeenCalledTimes(1)
})

it('readers see no restore or upload controls', async () => {
  await open(item({ id: 'a', name: 'notes.md', head: 2, level: 1 }))
  expect(ui.byText('Restore')).toBeUndefined()
  expect(ui.$('input[type=file]')).toBeNull()
})

it('says a binary file must be downloaded instead of showing its bytes', async () => {
  text = () => new Response('PK\0\0garbage')
  await open(item({ id: 'a', name: 'blob.bin' }))
  expect(ui.$('.code pre:not([aria-hidden])')!.textContent).toBe('Binary file · Download to view')
})

it('lists the entries of a zip archive', async () => {
  text = (call) => {
    expect(call.url).toBe('/api/v1/download/a?v=1&archive')
    return ['src/', 'src/index.ts']
  }
  await open(item({ id: 'a', name: 'bundle.zip' }))
  expect(ui.$('.code pre:not([aria-hidden])')!.textContent).toBe('src/\nsrc/index.ts')
})

it.each([
  ['photo.JPG', 'img'],
  ['clip.webm', 'video'],
  ['song.mp3', 'audio'],
  ['paper.pdf', 'iframe'],
])('renders %s with a <%s> pointing at the download', async (name, tag) => {
  await open(item({ id: 'a', name }))
  const el = ui.$('.preview ' + tag)!
  expect(el.getAttribute('src')).toBe('/api/v1/download/a?v=1')
  // Media is streamed by the element itself; only the details and the Activity panel were requested.
  expect(api.calls.map((c) => c.url + ' ' + c.body?.op).sort()).toEqual([
    '/api/v1/items activity',
    '/api/v1/items detail',
  ])
})

it('reports a failed load through run', async () => {
  text = () => {
    throw Error('offline')
  }
  await open(item({ id: 'a', name: 'notes.txt' }))
  expect(failures).toEqual(['offline'])
})

it('uploads a new version with progress, then refreshes and clears the picker', async () => {
  const x = item({ id: 'a', name: 'notes.txt', parent: 'f', head: 2 })
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  api = fakeApi(async (call) => {
    if (call.body?.op === 'detail') return { head: 2, comments: [], grants: [], revisions }
    if (call.url.startsWith('/api/v1/download/')) return new Response('text')
    if (call.url === '/api/v1/uploads') return { id: 'u1' }
    if (call.url === '/api/v1/uploads/u1' && call.method === 'GET') return { offset: 0 }
    if (call.method === 'PATCH') {
      await gate
      return { offset: 3 }
    }
    return {}
  })
  await open(x)
  const input = ui.$<HTMLInputElement>('input[type=file]')!
  const file = new File(['abc'], 'notes.txt')
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(ui.$('[role=status]')!.textContent).toContain('Uploading new version · 0%')
  expect(api.calls.find((c) => c.url === '/api/v1/uploads')!.body).toEqual({
    parent: 'f',
    name: 'notes.txt',
    size: 3,
    id: 'a',
    base: 2,
  })
  await act(async () => release())
  expect(api.calls.some((c) => c.method === 'PATCH' && c.url === '/api/v1/uploads/u1?offset=0')).toBe(
    true,
  )
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(ui.$('[role=status]')).toBeNull()
  expect(ui.$('input[type=file]')).not.toBeNull()
})

it('ignores a file picker that was cancelled', async () => {
  await open(item({ id: 'a', name: 'notes.txt' }))
  const before = api.calls.length
  const input = ui.$<HTMLInputElement>('input[type=file]')!
  Object.defineProperty(input, 'files', { value: [], configurable: true })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(api.calls.length).toBe(before)
  expect(run).toHaveBeenCalledTimes(1)
})

it('hides the upload progress again when the upload fails', async () => {
  api = fakeApi((call) => {
    if (call.body?.op === 'detail') return { head: 1, comments: [], grants: [], revisions: [] }
    if (call.url.startsWith('/api/v1/download/')) return new Response('text')
    if (call.url === '/api/v1/uploads')
      return Response.json({ error: 'Quota exceeded' }, { status: 507 })
    return {}
  })
  await open(item({ id: 'a', name: 'notes.txt' }))
  const input = ui.$<HTMLInputElement>('input[type=file]')!
  Object.defineProperty(input, 'files', { value: [new File(['abc'], 'n.txt')], configurable: true })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(failures).toEqual(['Quota exceeded'])
  expect(ui.$('[role=status]')).toBeNull()
  expect(refresh).not.toHaveBeenCalled()
})

it('lists the other files in the folder and opens them by kind', async () => {
  const x = item({ id: 'a', name: 'a.txt', parent: 'f' })
  const items = [
    x,
    item({ id: 'd', name: 'Doc', kind: 'doc', parent: 'f' }),
    item({ id: 'r', name: 'Repo', kind: 'repo', parent: 'f' }),
    item({ id: 'u', name: 'Odd', kind: 'mystery', parent: 'f' }),
    item({ id: 't', name: 'Gone', parent: 'f', trashed: '2026-01-02' }),
    item({ id: 'o', name: 'Elsewhere', parent: 'other' }),
  ]
  await open(x, items, '/recent')
  const buttons = ui.$$('.siblings button')
  expect(buttons.map((b) => b.textContent)).toEqual(['a.txt', 'Doc', 'Repo', 'Odd'])
  expect(buttons[0].getAttribute('aria-current')).toBe('page')
  expect(buttons[1].getAttribute('aria-current')).toBeNull()
  await ui.click(buttons[1])
  expect(go).toHaveBeenLastCalledWith('/docs/d')
  await ui.click(buttons[2])
  expect(go).toHaveBeenLastCalledWith('/repositories/r')
  // Opened from Recent, Back goes there.
  await ui.click(ui.$('[aria-label="Back to Recent"]'))
  expect(go).toHaveBeenLastCalledWith('/recent')
})

it('shows no folder strip for a file alone in its folder', async () => {
  await open(item({ id: 'a', name: 'a.txt' }))
  expect(ui.$('.siblings')).toBeNull()
})
