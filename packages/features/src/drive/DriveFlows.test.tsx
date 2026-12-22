// @vitest-environment jsdom
// Drive flows beyond the basics in Drive.test.tsx: previews, the folder tree, search, uploads, the
// actions menu (rename, tags, duplicate, star, share, move, trash, restore), keyboard use and creating.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Item, State } from '../../../contracts/src/client'
import { fakeApi, item, mount, polyfillDialog, state, type Call } from '../dom.test-utils'
import { Drive } from './Drive'
import { SidebarSlot } from '../../../ui/src/Shell'

let ui: ReturnType<typeof mount>
let restoreDialog: () => void
let api: ReturnType<typeof fakeApi>
let answer: (call: Call) => unknown
const go = vi.fn()
const share = vi.fn()
const refresh = vi.fn(async () => {})
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})
const folder = (over: Partial<Item>) => item({ kind: 'folder', ...over })

beforeEach(() => {
  ui = mount()
  restoreDialog = polyfillDialog()
  failures.length = 0
  answer = (call) => item({ id: 'n1', name: call.body?.name ?? 'x', kind: call.body?.kind ?? 'folder' })
  // Drive polls for cross-storage transfers. None run here, so the polls are left out of the calls
  // these tests count.
  const raw = fakeApi((call) => (call.body?.op === 'transfers' ? [] : answer(call)))
  const counted = (c: Call) => c.body?.op !== 'transfers'
  api = {
    ...raw,
    get calls() {
      return raw.calls.filter(counted)
    },
    posts: () => raw.calls.filter((c) => c.method === 'POST' && counted(c)).map((c) => c.body),
  }
})
afterEach(async () => {
  await ui.unmount()
  restoreDialog()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.useRealTimers()
  localStorage.clear()
  sessionStorage.clear()
})

async function open(
  items: Item[],
  parts = ['files'],
  options: { tree?: boolean; max?: number; sites?: State['sites'] } = {},
) {
  const s = state(items)
  s.usage = { used: 1024, max: options.max ?? 0 }
  s.sites = options.sites
  await ui.render(
    <Drive
      key={Math.random()}
      s={s}
      go={go}
      parts={parts}
      tree={!!options.tree}
      refresh={refresh}
      run={run}
      share={share}
    />,
  )
}
const article = (name: string) => ui.$(`article[aria-label="${name}"]`)!
const actionsFor = (name: string) => ui.click(ui.$(`[aria-label="Actions for ${name}"]`))
const key = (target: HTMLElement, init: KeyboardEventInit) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  })
const pick = (input: HTMLInputElement, files: File[]) =>
  act(async () => {
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
/** Answers the resumable upload protocol and records which files were sent. */
function uploads(fallback: (call: Call) => unknown = () => ({})) {
  const sent: string[] = []
  answer = (call) => {
    if (call.url === '/api/v1/uploads') {
      sent.push(call.body.name)
      return { id: 'u' + sent.length }
    }
    if (/^\/api\/v1\/uploads\/u\d+$/.test(call.url) && call.method === 'GET') return { offset: 0 }
    if (call.method === 'PATCH') return { offset: (call.body as Blob).size }
    return fallback(call)
  }
  return sent
}

it('loads text and document previews once a tile scrolls into view', async () => {
  const observed: ((entries: { isIntersecting: boolean }[]) => void)[] = []
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private cb: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        observed.push(this.cb)
      }
      disconnect() {}
    },
  )
  const body = JSON.stringify({
    version: 1,
    kind: 'doc',
    doc: { type: 'doc', content: [{ type: 'text', text: 'Hello doc' }] },
  })
  answer = (call) => {
    if (call.url === '/api/v1/download/t?v=1') return new Response('const x = 1')
    if (call.url === '/api/v1/download/bad?v=1') return new Response('nope', { status: 500 })
    if (call.body?.op === 'detail') return { head: 1, comments: [], grants: [], revisions: [], body }
    return {}
  }
  await open([
    item({ id: 't', name: 'main.ts' }),
    item({ id: 'bad', name: 'broken.md' }),
    item({ id: 'p', name: 'pic.PNG' }),
    item({ id: 'v', name: 'clip.mp4' }),
    item({ id: 'd', name: 'Plan', kind: 'doc' }),
    item({ id: 'e', name: 'Empty', kind: 'sheet', head: 0 }),
  ])
  expect(api.calls).toEqual([])
  expect(article('pic.PNG').querySelector('img')!.getAttribute('src')).toBe('/api/v1/download/p?v=1')
  expect(article('clip.mp4').querySelector('video')!.getAttribute('src')).toBe(
    '/api/v1/download/v?v=1#t=0.2',
  )
  // An entry that is not visible loads nothing; a visible one loads once.
  await act(async () => observed.forEach((cb) => cb([{ isIntersecting: false }])))
  await act(async () => observed.forEach((cb) => cb([])))
  expect(api.calls).toEqual([])
  await act(async () => observed.forEach((cb) => cb([{ isIntersecting: true }])))
  expect(article('main.ts').querySelector('pre')!.textContent).toBe('const x = 1')
  expect((api.calls[0].init!.headers as Record<string, string>).Range).toBe('bytes=0-1499')
  expect(article('Plan').querySelector('pre')!.textContent).toBe('Hello doc')
  expect(article('broken.md').querySelector('pre')).toBeNull()
  expect(article('Empty').querySelector('pre')).toBeNull()
  expect(api.calls.map((c) => c.url).sort()).toEqual([
    '/api/v1/download/bad?v=1',
    '/api/v1/download/t?v=1',
    '/api/v1/items',
  ])
})

it('keeps icons when previews cannot load', async () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  await open([item({ id: 't', name: 'main.ts' })])
  expect(api.calls).toEqual([])
  expect(article('main.ts').querySelector('.tile svg')).not.toBeNull()
})

it('swallows failed previews', async () => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private cb: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.cb([{ isIntersecting: true }])
      }
      disconnect() {}
    },
  )
  answer = () => {
    throw Error('offline')
  }
  await open([item({ id: 't', name: 'main.ts' }), item({ id: 'd', name: 'Plan', kind: 'doc' })])
  await ui.flush()
  expect(api.calls).toHaveLength(2)
  expect(ui.$('pre')).toBeNull()
  expect(failures).toEqual([])
})

it('shows the folder tree sorted by path', async () => {
  const items = [
    folder({ id: 'b', name: 'Beta' }),
    folder({ id: 'a2', name: 'Inner', parent: 'a' }),
    folder({ id: 'a', name: 'Alpha' }),
    folder({ id: 'o', name: 'Theirs', owner: 'them' }),
    folder({ id: 't', name: 'Gone', trashed: '2026-01-02' }),
  ]
  await open(items, ['files', 'a2'], { tree: true, max: 4096 })
  const tree = ui.$$('.folders button')
  expect(tree.map((b) => b.textContent)).toEqual(['Alpha', 'Inner', 'Beta'])
  expect(tree[1].className).toBe('chosen')
  expect(tree[1].getAttribute('aria-current')).toBe('page')
  expect(tree[0].className).toBe('')
  // Nested folders are indented under their parents.
  expect(tree[1].style.paddingLeft).toBe('24px')
  expect(tree[0].style.paddingLeft).toBe('10px')
  await ui.click(tree[2])
  expect(go).toHaveBeenLastCalledWith('/files/b')
  // Breadcrumbs lead back up through the parents.
  const crumbs = ui.$$('.crumbs button')
  expect(crumbs.map((b) => b.textContent)).toEqual(['All files', 'Alpha'])
  expect(ui.$('h1')!.textContent).toBe('Inner')
  await ui.click(crumbs[1])
  expect(go).toHaveBeenLastCalledWith('/files/a')
  await ui.click(crumbs[0])
  expect(go).toHaveBeenLastCalledWith('/files')

  await open(items, ['files'], { tree: true })
  expect(ui.$$('.folders .chosen')).toHaveLength(0)
  // Without folders the list says where they will appear.
  await open([], ['files'], { tree: true })
  expect(ui.$('.folders .sidebar-empty')!.textContent).toBe('Folders you create appear here.')
  // Folded away, the list is not shown at all on its own.
  await open(items, ['files'], { tree: false })
  expect(ui.$('.folders')).toBeNull()
})

it('puts the folder list in the app sidebar, under a heading that folds it', async () => {
  const toggleTree = vi.fn()
  const items = [folder({ id: 'a', name: 'Alpha' })]
  const slot = document.createElement('div')
  document.body.append(slot)
  const render = (tree: boolean) =>
    ui.render(
      <SidebarSlot.Provider value={slot}>
        <Drive
          s={state(items)}
          go={go}
          parts={['files']}
          tree={tree}
          toggleTree={toggleTree}
          refresh={refresh}
          run={run}
          share={share}
        />
      </SidebarSlot.Provider>,
    )
  await render(true)
  // The list renders into the sidebar, not beside the files.
  expect(ui.$('.folders')).toBeNull()
  const heading = slot.querySelector<HTMLButtonElement>('.sidebar-heading')!
  expect(heading.getAttribute('aria-expanded')).toBe('true')
  expect(slot.querySelector('.folder-list')!.textContent).toBe('Alpha')
  await ui.click(heading)
  expect(toggleTree).toHaveBeenCalledTimes(1)
  // Folded, only the heading stays.
  await render(false)
  expect(slot.querySelector('.sidebar-heading')!.getAttribute('aria-expanded')).toBe('false')
  expect(slot.querySelector('.folder-list')).toBeNull()
  await ui.render(null)
  slot.remove()
})

it.each([
  ['repositories', 'No repositories yet', 'Use New to create a repository.'],
  ['starred', 'No starred items', 'Star a file or folder'],
  ['shared', 'Nothing shared yet', 'Items shared with you'],
  ['recent', 'No recent items', 'Your recent files'],
  ['trash', 'Trash is empty', 'stay here for 30 days'],
  ['files', 'Nothing here yet', 'Drop files here or use New'],
])('explains an empty %s view', async (view, title, hint) => {
  await open([], [view])
  expect(ui.$('.empty h2')!.textContent).toBe(title)
  expect(ui.$('.empty p')!.textContent).toContain(hint)
  expect(!!ui.byText('Upload')).toBe(view !== 'trash')
})

it('lets readers of a shared folder look but not add files', async () => {
  const shared = folder({ id: 's', name: 'Shared', owner: 'them', level: 1 })
  await open([shared], ['files', 's'])
  expect(ui.$('.empty p')!.textContent).toBe('This folder is empty.')
  expect(ui.byText('Upload')).toBeUndefined()
  expect(ui.byText('New')).toBeUndefined()
  const over = new Event('dragover', { bubbles: true, cancelable: true })
  Object.defineProperty(over, 'dataTransfer', { value: { types: ['Files'] } })
  await act(async () => ui.$('.drive')!.dispatchEvent(over))
  expect(ui.$('.drive')!.className).toBe('split drive')
  const drop = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', {
    value: { types: ['Files'], files: [new File(['x'], 'a.txt')] },
  })
  await act(async () => ui.$('.drive')!.dispatchEvent(drop))
  expect(ui.$('.notice')!.textContent).toContain('You can view this folder but not add files to it.')
  expect(api.calls).toEqual([])
})

it('searches names locally and file contents on the server', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const items = [
    item({ id: 'a', name: 'alpha.txt' }),
    item({ id: 'b', name: 'beta.txt', tags: ['alpha-tag'] }),
    item({ id: 'c', name: 'gamma.txt' }),
  ]
  answer = (call) => ({
    items: [
      items[2],
      item({ id: 'srv', name: 'from-server.md' }),
      item({ id: 'old', name: 'old.md', trashed: '2026-01-02' }),
      item({ id: 'doc', name: 'Doc', kind: 'doc' }),
      items[0],
    ],
    q: call.url,
  })
  await open(items)
  const input = ui.$<HTMLInputElement>('[aria-label="Search files, text and tags"]')!
  await ui.change(input, 'al')
  await ui.change(input, 'alpha')
  expect(ui.$$('article').map((a) => a.ariaLabel)).toEqual(['alpha.txt', 'beta.txt'])
  await act(async () => vi.advanceTimersByTime(250))
  // Only the last query was sent.
  expect(api.calls.map((c) => c.url)).toEqual(['/api/v1/search?q=alpha'])
  expect(ui.$$('article').map((a) => a.ariaLabel)).toEqual([
    'alpha.txt',
    'beta.txt',
    'gamma.txt',
    'from-server.md',
    'Doc',
  ])
  await ui.change(ui.$<HTMLSelectElement>('[aria-label=Type]'), 'file')
  expect(ui.$$('article').map((a) => a.ariaLabel)).not.toContain('Doc')
  await ui.click(ui.$('[aria-label="Clear search"]'))
  expect(input.value).toBe('')
  expect(ui.$('[aria-label="Clear search"]')).toBeNull()
})

it('ignores a failed or superseded server search', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let release!: (v: unknown) => void
  answer = (call) =>
    call.url.endsWith('=one')
      ? new Promise((r) => (release = r))
      : Response.json({ error: 'down' }, { status: 503 })
  await open([item({ id: 'a', name: 'one' })])
  const input = ui.$<HTMLInputElement>('[aria-label="Search files, text and tags"]')!
  await ui.change(input, 'one')
  await act(async () => vi.advanceTimersByTime(250))
  await ui.change(input, 'two')
  await act(async () => release({ items: [item({ id: 'late', name: 'late one' })] }))
  expect(ui.$$('article').map((a) => a.ariaLabel)).toEqual([])
  await act(async () => vi.advanceTimersByTime(250))
  expect(ui.$('.empty h2')!.textContent).toBe('No matching items')
  expect(failures).toEqual([])
})

it('uploads several picked files into the open folder and reports progress', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const sent = uploads()
  const base = answer
  answer = async (call) => {
    if (call.method === 'PATCH' && call.url.startsWith('/api/v1/uploads/u2')) await gate
    return base(call)
  }
  await open([folder({ id: 'f', name: 'Team' })], ['files', 'f'])
  const input = ui.$<HTMLInputElement>('input[type=file]')!
  const click = vi.spyOn(input, 'click').mockImplementation(() => {})
  await ui.click(ui.byText('Upload'))
  expect(click).toHaveBeenCalled()
  const files = [new File(['aa'], 'a.txt'), new File(['bbb'], 'b.txt')]
  await act(async () => {
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(ui.$('.upload-status')!.textContent).toBe(' Uploading b.txt (2 of 2)')
  await act(async () => release())
  expect(sent).toEqual(['a.txt', 'b.txt'])
  expect(api.calls.find((c) => c.url === '/api/v1/uploads')!.body).toMatchObject({ parent: 'f' })
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(ui.$('.upload-status')).toBeNull()
  expect(ui.$('.notice')!.textContent).toContain('2 files uploaded to Team')
  await ui.click(ui.$('.notice [aria-label=Dismiss]'))
  expect(ui.$('.notice')).toBeNull()
})

it('uploads dropped files to All files and highlights the drop target', async () => {
  const sent = uploads()
  await open([])
  const drive = ui.$('.drive')!
  const over = new Event('dragover', { bubbles: true, cancelable: true })
  Object.defineProperty(over, 'dataTransfer', { value: { types: ['Files'] } })
  await act(async () => drive.dispatchEvent(over))
  expect(drive.className).toBe('split drive dropping')
  // Moving between children keeps the highlight; leaving the drive clears it.
  const inside = new MouseEvent('dragleave', { bubbles: true, relatedTarget: ui.$('main') })
  await act(async () => drive.dispatchEvent(inside))
  expect(drive.className).toBe('split drive dropping')
  await act(async () => drive.dispatchEvent(new MouseEvent('dragleave', { bubbles: true })))
  expect(drive.className).toBe('split drive')

  const empty = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(empty, 'dataTransfer', { value: { types: ['Files'], files: [] } })
  await act(async () => drive.dispatchEvent(empty))
  expect(api.calls).toEqual([])

  const drop = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', {
    value: { types: ['Files'], files: [new File(['x'], 'one.txt')] },
  })
  await act(async () => drive.dispatchEvent(drop))
  expect(sent).toEqual(['one.txt'])
  expect(api.calls.find((c) => c.url === '/api/v1/uploads')!.body).toMatchObject({ parent: null })
  expect(ui.$('.notice')!.textContent).toContain('“one.txt” uploaded to All files')
})

it('names a folder it cannot see as this folder, and clears progress after a failed upload', async () => {
  uploads()
  await open([], ['files', 'hidden'])
  await pick(ui.$<HTMLInputElement>('input[type=file]')!, [new File(['x'], 'a.txt')])
  expect(ui.$('.notice')!.textContent).toContain('uploaded to this folder')
  answer = () => Response.json({ error: 'Over quota' }, { status: 507 })
  await pick(ui.$<HTMLInputElement>('input[type=file]')!, [new File(['y'], 'b.txt')])
  expect(failures).toEqual(['Over quota'])
  expect(ui.$('.upload-status')).toBeNull()
  // A cancelled picker uploads nothing.
  const before = api.calls.length
  await pick(ui.$<HTMLInputElement>('input[type=file]')!, [])
  expect(api.calls.length).toBe(before)
})

it('renames, retags and duplicates from the actions menu', async () => {
  const x = item({ id: 'r', name: 'report.final.txt', tags: ['a', 'b'], head: 2 })
  await open([x])
  await actionsFor('report.final.txt')
  const menu = ui.$('dialog .menu')!
  expect(menu.querySelector('p')!.textContent).toBe('report.final.txt')
  expect(menu.querySelector('a')!.getAttribute('href')).toBe('/api/v1/download/r?v=2&save')

  await ui.click(ui.byText('Rename', 'dialog button'))
  const name = ui.$<HTMLInputElement>('dialog input[name=value]')!
  expect(name.value).toBe('report.final.txt')
  expect(name.required).toBe(true)
  // The name is selected without its extension.
  expect([name.selectionStart, name.selectionEnd]).toEqual([0, 12])
  await ui.type(name, 'summary.txt')
  await ui.submit(ui.$<HTMLFormElement>('dialog form'))
  expect(api.posts()).toEqual([{ op: 'rename', id: 'r', name: 'summary.txt' }])
  expect(ui.$('dialog')).toBeNull()
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(ui.$('.notice')).toBeNull()

  await actionsFor('report.final.txt')
  await ui.click(ui.byText('Edit tags', 'dialog button'))
  const tags = ui.$<HTMLInputElement>('dialog input[name=value]')!
  expect(tags.value).toBe('a, b')
  expect(tags.required).toBe(false)
  expect(ui.$('dialog label')!.textContent).toBe('Comma-separated tags')
  await ui.type(tags, 'q3')
  await ui.submit(ui.$<HTMLFormElement>('dialog form'))
  expect(api.posts().at(-1)).toEqual({ op: 'tag', id: 'r', value: 'q3' })

  await actionsFor('report.final.txt')
  await ui.click(ui.byText('Duplicate', 'dialog button'))
  expect(ui.$<HTMLInputElement>('dialog input[name=value]')!.value).toBe('Copy of report.final.txt')
  expect(ui.byText('Duplicate', 'dialog form button')).toBeDefined()
  await ui.submit(ui.$<HTMLFormElement>('dialog form'))
  expect(api.posts().at(-1)).toEqual({ op: 'copy', id: 'r', name: 'Copy of report.final.txt' })

  // Cancel leaves the item alone.
  await actionsFor('report.final.txt')
  await ui.click(ui.byText('Rename', 'dialog button'))
  await ui.click(ui.byText('Cancel', 'dialog button'))
  expect(ui.$('dialog')).toBeNull()
  expect(api.posts()).toHaveLength(3)
})

it('does not select a dotless or folder name on rename', async () => {
  await open([folder({ id: 'f', name: 'my.folder' }), item({ id: 'n', name: 'README' })])
  await actionsFor('my.folder')
  await ui.click(ui.byText('Rename', 'dialog button'))
  const input = ui.$<HTMLInputElement>('dialog input[name=value]')!
  expect(input.selectionEnd).toBe(input.value.length)
  await ui.click(ui.$('dialog [aria-label=Close]'))
  await actionsFor('README')
  await ui.click(ui.byText('Rename', 'dialog button'))
  expect(ui.$<HTMLInputElement>('dialog input[name=value]')!.selectionEnd).toBe(6)
})

it('stars, shares and trashes with notices', async () => {
  const x = item({ id: 'a', name: 'a.txt', star: true })
  await open([x, item({ id: 'b', name: 'b.txt' })])
  expect(article('a.txt').querySelector('[aria-label=Starred]')).not.toBeNull()
  await actionsFor('a.txt')
  await ui.click(ui.byText('Unstar', 'dialog button'))
  expect(api.posts()).toEqual([{ op: 'star', id: 'a', edit: false }])

  await actionsFor('b.txt')
  await ui.click(ui.byText('Star', 'dialog button'))
  expect(api.posts().at(-1)).toEqual({ op: 'star', id: 'b', edit: true })

  await actionsFor('a.txt')
  await ui.click(ui.byText('Share', 'dialog button'))
  expect(share).toHaveBeenCalledWith(x)
  expect(ui.$('dialog')).toBeNull()

  await actionsFor('a.txt')
  await ui.click(ui.byText('Move to trash', 'dialog button'))
  expect(api.posts().at(-1)).toEqual({ op: 'trash', id: 'a' })
  expect(ui.$('.notice')!.textContent).toContain('“a.txt” moved to trash')
})

it('moves several items and names the destination', async () => {
  const items = [
    folder({ id: 'f', name: 'Team' }),
    item({ id: 'a', name: 'a.txt' }),
    item({ id: 'b', name: 'b.txt' }),
  ]
  await open(items)
  await ui.click(article('a.txt'))
  await act(async () => {
    article('b.txt').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))
  })
  await ui.click(ui.byText('2 selected · Actions'))
  const menu = ui.$('dialog .menu')!
  expect(menu.querySelector('p')!.textContent).toBe('2 items selected')
  expect(ui.byText('Rename', 'dialog button')).toBeUndefined()
  await ui.click(ui.byText('Move', 'dialog button'))
  expect(ui.$('dialog p')!.textContent).toContain('Moving 2 items')
  // Staying in place closes without a request.
  await ui.submit(ui.$<HTMLFormElement>('dialog form'))
  expect(ui.$('dialog')).toBeNull()
  expect(api.posts()).toEqual([])

  await ui.click(ui.byText('2 selected · Actions'))
  await ui.click(ui.byText('Move', 'dialog button'))
  await ui.change(ui.$<HTMLSelectElement>('dialog select[name=parent]'), 'f')
  await ui.submit(ui.$<HTMLFormElement>('dialog form'))
  expect(api.posts()).toEqual([
    { op: 'move', id: 'a', parent: 'f', edit: true, value: 'keep' },
    { op: 'move', id: 'b', parent: 'f', edit: true, value: 'keep' },
  ])
  expect(ui.$('.notice')!.textContent).toContain('2 items moved to Team')
  expect(ui.$('.selection')).toBeNull()
})

it('moves an item back to All files', async () => {
  const items = [folder({ id: 'f', name: 'Team' }), item({ id: 'a', name: 'a.txt', parent: 'f' })]
  await open(items, ['files', 'f'])
  await actionsFor('a.txt')
  await ui.click(ui.byText('Move', 'dialog button'))
  expect(ui.$('dialog p')!.textContent).toContain('Moving this item')
  expect(ui.$<HTMLSelectElement>('dialog select[name=parent]')!.value).toBe('f')
  await ui.change(ui.$<HTMLSelectElement>('dialog select[name=parent]'), '')
  await ui.submit(ui.$<HTMLFormElement>('dialog form'))
  expect(api.posts()).toEqual([{ op: 'move', id: 'a', parent: null, edit: true, value: 'keep' }])
  expect(ui.$('.notice')!.textContent).toContain('“a.txt” moved to All files')
  await actionsFor('a.txt')
  await ui.click(ui.byText('Move', 'dialog button'))
  await ui.click(ui.byText('Cancel', 'dialog button'))
  expect(ui.$('dialog')).toBeNull()
})

it('restores trashed items opened from Trash', async () => {
  const items = [
    item({ id: 'a', name: 'a.txt', trashed: '2026-01-02' }),
    item({ id: 'b', name: 'b.txt', trashed: '2026-01-02' }),
  ]
  await open(items, ['trash'])
  await ui.click(ui.byText('a.txt', 'article button'))
  expect(go).not.toHaveBeenCalled()
  await ui.click(ui.byText('Restore', 'dialog button'))
  expect(api.posts()).toEqual([{ op: 'restore', id: 'a' }])
  expect(ui.$('.notice')!.textContent).toContain('“a.txt” restored')
  // Restoring several at once.
  await key(article('a.txt'), { key: 'a', metaKey: true })
  await ui.click(ui.byText('2 selected · Actions'))
  await ui.click(ui.byText('Restore', 'dialog button'))
  expect(ui.$('.notice')!.textContent).toContain('2 items restored')
})

it('lets editors rename but not share, move or trash; readers only star', async () => {
  await open([
    item({ id: 'a', name: 'a.txt', level: 2, head: 1 }),
    item({ id: 'b', name: 'b.txt', level: 1 }),
  ])
  await actionsFor('a.txt')
  expect(ui.byText('Rename', 'dialog button')).toBeDefined()
  expect(ui.byText('Share', 'dialog button')).toBeUndefined()
  expect(ui.byText('Duplicate', 'dialog button')).toBeUndefined()
  expect(ui.byText('Move', 'dialog button')).toBeUndefined()
  await ui.click(ui.$('dialog [aria-label=Close]'))
  await actionsFor('b.txt')
  expect(ui.$$('dialog .menu button').map((b) => b.textContent)).toEqual(['Star'])
  // Delete does nothing for items the person can't trash.
  await ui.click(ui.$('dialog [aria-label=Close]'))
  await key(article('b.txt'), { key: 'Delete' })
  expect(api.posts()).toEqual([])
})

it('reports a failed action and still closes the dialog and refreshes', async () => {
  answer = () => Response.json({ error: 'Name taken' }, { status: 409 })
  await open([item({ id: 'a', name: 'a.txt' })])
  await actionsFor('a.txt')
  await ui.click(ui.byText('Move to trash', 'dialog button'))
  expect(failures).toEqual(['Name taken'])
  expect(ui.$('dialog')).toBeNull()
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(ui.$('.notice')).toBeNull()
})

it('opens items by double click, Enter or title, and opens actions on right click', async () => {
  const items = [folder({ id: 'f', name: 'Team' }), item({ id: 'd', name: 'Plan', kind: 'doc' })]
  await open(items)
  await act(async () => {
    article('Team').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })
  expect(go).toHaveBeenLastCalledWith('/files/f')
  await key(article('Plan'), { key: 'Enter' })
  expect(go).toHaveBeenLastCalledWith('/docs/d')
  await ui.click(ui.byText('Team', 'article button'))
  expect(go).toHaveBeenLastCalledWith('/files/f')
  // Keys pressed inside a tile's buttons are not tile shortcuts.
  go.mockClear()
  await key(article('Plan').querySelector('button')!, { key: 'Enter' })
  expect(go).not.toHaveBeenCalled()

  await act(async () => {
    article('Plan').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  })
  expect(ui.$('dialog .menu p')!.textContent).toBe('Plan')
  expect(ui.$('dialog .menu a')).toBeNull()
  await ui.click(ui.$('dialog [aria-label=Close]'))
  // Right-clicking inside an existing selection keeps it.
  await key(article('Plan'), { key: 'a', ctrlKey: true })
  await act(async () => {
    article('Team').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  })
  expect(ui.$('dialog .menu p')!.textContent).toBe('2 items selected')
})

it('selects with Space, moves focus with arrows and clears on the background', async () => {
  const items = ['a', 'b', 'c'].map((n, i) =>
    item({ id: n, name: n + '.txt', updated: '2026-01-0' + (3 - i) }),
  )
  await open(items)
  await ui.click(ui.$('[aria-label=list]'))
  expect(localStorage.getItem('layout')).toBe('list')
  expect(ui.$('article .tile')).toBeNull()
  article('a.txt').focus()
  await key(article('a.txt'), { key: 'ArrowDown' })
  expect(document.activeElement).toBe(article('b.txt'))
  await key(article('b.txt'), { key: 'ArrowRight' })
  expect(document.activeElement).toBe(article('c.txt'))
  await key(article('c.txt'), { key: 'ArrowUp' })
  expect(document.activeElement).toBe(article('b.txt'))
  await key(article('b.txt'), { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(article('a.txt'))
  // Past the ends nothing breaks.
  await key(article('a.txt'), { key: 'ArrowLeft' })
  await key(article('a.txt'), { key: 'ArrowRight', shiftKey: true })
  await key(article('a.txt'), { key: ' ' })
  await key(article('b.txt'), { key: ' ' })
  expect(ui.$$('article.chosen').map((a) => a.ariaLabel)).toEqual(['a.txt', 'b.txt'])
  await key(article('b.txt'), { key: ' ' })
  expect(ui.$$('article.chosen').map((a) => a.ariaLabel)).toEqual(['a.txt'])
  // Escape with nothing selected is ignored; clicking a tile's inside keeps the selection.
  await ui.click(article('a.txt').querySelector('small'))
  await ui.click(ui.$('.list'))
  expect(ui.$$('article.chosen')).toEqual([])
  await key(article('a.txt'), { key: 'Escape' })

  // The layout choice is remembered.
  await open(items)
  expect(ui.$('[aria-label=list]')!.getAttribute('aria-pressed')).toBe('true')
})

it('moves focus by grid rows using the rendered column count', async () => {
  const items = ['a', 'b', 'c', 'd'].map((n, i) =>
    item({ id: n, name: n + '.txt', updated: '2026-01-0' + (5 - i) }),
  )
  vi.stubGlobal('getComputedStyle', () => ({ gridTemplateColumns: '100px 100px' }))
  await open(items)
  await key(article('a.txt'), { key: 'ArrowDown' })
  expect(document.activeElement).toBe(article('c.txt'))
  await key(article('c.txt'), { key: 'Home' })
  expect(document.activeElement).toBe(article('c.txt'))
})

it('sorts by name or size and shows sizes', async () => {
  const items = [
    item({ id: 'a', name: 'b-small', size: 10, updated: '2026-01-03' }),
    item({ id: 'b', name: 'a-big', size: 5000, updated: '2026-01-01' }),
    item({ id: 'c', name: 'c-empty', size: 0, updated: '2026-01-02' }),
  ]
  await open(items)
  const order = () => ui.$$('article').map((a) => a.ariaLabel)
  expect(order()).toEqual(['b-small', 'c-empty', 'a-big'])
  const sort = ui.$<HTMLSelectElement>('[aria-label=Sort]')!
  await ui.change(sort, 'Name')
  expect(order()).toEqual(['a-big', 'b-small', 'c-empty'])
  await ui.change(sort, 'Largest')
  expect(order()).toEqual(['a-big', 'b-small', 'c-empty'])
  expect(article('a-big').querySelector('small')!.textContent).toContain('4.9 KB')
  expect(article('c-empty').querySelector('small')!.textContent).not.toContain(' B')
})

it('creates a named item in the open folder and opens it', async () => {
  await open([folder({ id: 'f', name: 'Team' })], ['files', 'f'])
  await ui.click(ui.byText('New'))
  expect(ui.$<HTMLInputElement>('input[value=folder]')!.checked).toBe(true)
  await ui.click(ui.$('input[value=sheet]'))
  await ui.type(ui.$<HTMLInputElement>('dialog input[name=name]'), '  Budget  ')
  answer = () => item({ id: 'n1', name: 'Budget', kind: 'sheet' })
  await ui.submit(ui.$<HTMLFormElement>('dialog form'))
  expect(api.posts()).toEqual([{ op: 'create', kind: 'sheet', name: 'Budget', parent: 'f' }])
  expect(refresh).toHaveBeenCalled()
  expect(go).toHaveBeenLastCalledWith('/sheets/n1')
})

it('starts repositories in the Repositories view but not in other people’s folders', async () => {
  await open([], ['repositories'])
  await ui.click(ui.byText('New'))
  expect(ui.$<HTMLInputElement>('input[value=repo]')!.checked).toBe(true)
  await ui.click(ui.byText('Cancel', 'dialog button'))
  expect(ui.$('dialog')).toBeNull()

  await open([folder({ id: 's', name: 'Shared', owner: 'them', level: 2 })], ['files', 's'])
  await ui.click(ui.byText('New'))
  expect(ui.$('input[value=repo]')).toBeNull()
  expect(ui.$$('dialog input[type=radio]').map((r) => (r as HTMLInputElement).value)).toEqual([
    'folder',
    'doc',
    'sheet',
    'slides',
  ])
})

const sitesOn = { url: 'https://sites.example.ts.net', enabled: true }
const site = (over: Partial<Item> = {}) =>
  item({
    id: 'w',
    name: 'Launch page',
    kind: 'site',
    head: 0,
    size: 12,
    site: { live: null, changed: true, address: sitesOn.url + '/me/launch' },
    ...over,
  })

it('lists sites with their publishing state and opens them in the site editor', async () => {
  await open(
    [
      site(),
      site({
        id: 'l',
        name: 'Live page',
        site: { live: 2, changed: false, address: sitesOn.url + '/me/l' },
      }),
      site({
        id: 'c',
        name: 'Changed',
        site: { live: 1, changed: true, address: sitesOn.url + '/me/c' },
      }),
    ],
    ['files'],
    { sites: sitesOn },
  )
  const state = (name: string) => article(name).querySelector('.site-state')!
  expect(article('Launch page').dataset.kind).toBe('site')
  expect(article('Launch page').querySelector('small span')!.textContent).toBe('Site')
  expect(state('Launch page').textContent).toBe('Draft')
  expect([state('Live page').textContent, state('Live page').className]).toEqual([
    'Live',
    'site-state ok',
  ])
  expect([state('Changed').textContent, state('Changed').className]).toEqual([
    'Live · changes',
    'site-state warn',
  ])
  await ui.click(article('Live page').querySelector<HTMLElement>('.title'))
  expect(go).toHaveBeenLastCalledWith('/sites/l')
  // The type filter offers sites where the server has them.
  expect(ui.$$('[aria-label=Type] option').map((o) => o.textContent)).toContain('Site')
  await ui.change(ui.$<HTMLSelectElement>('[aria-label=Type]'), 'site')
  expect(ui.$$('article').length).toBe(3)
})

it('offers the published site, Duplicate and Move for a site, but not Download or Copy to', async () => {
  await open(
    [site({ site: { live: 1, changed: false, address: sitesOn.url + '/me/launch' } })],
    ['files'],
    {
      sites: sitesOn,
    },
  )
  await actionsFor('Launch page')
  const open_ = ui.byText<HTMLAnchorElement>('Open published site', 'dialog a')!
  expect(open_.getAttribute('href')).toBe(sitesOn.url + '/me/launch')
  expect(open_.getAttribute('target')).toBe('_blank')
  expect(ui.byText('Download', 'dialog a')).toBeUndefined()
  expect(ui.byText('Copy to', 'dialog button')).toBeUndefined()
  for (const text of ['Share', 'Rename', 'Move', 'Move to trash'])
    expect(ui.byText(text, 'dialog button'), text).toBeDefined()
  await ui.click(ui.byText('Duplicate', 'dialog button'))
  expect(ui.$<HTMLInputElement>('dialog input[name=value]')!.value).toBe('Copy of Launch page')
  await ui.submit(ui.$<HTMLFormElement>('dialog form'))
  expect(api.posts().at(-1)).toEqual({ op: 'copy', id: 'w', name: 'Copy of Launch page' })
  // Without Sites turned on there's nothing to duplicate into.
  await open([site()], ['files'], { sites: { ...sitesOn, enabled: false } })
  await actionsFor('Launch page')
  expect(ui.byText('Duplicate', 'dialog button')).toBeUndefined()
})

it('creates a site in the open folder from New, where sites can live', async () => {
  answer = (call) => ({
    id: 'w2',
    title: call.body.title,
    slug: call.body.slug,
    format: call.body.format,
    live: null,
    changed: false,
    address: sitesOn.url + '/me/' + call.body.slug,
    bytes: 0,
    created: '2026-01-01T00:00:00Z',
    edited: '2026-01-01T00:00:00Z',
    draft: '',
    versions: 0,
  })
  await open([folder({ id: 'f', name: 'Team' })], ['files', 'f'], { sites: sitesOn })
  await ui.click(ui.byText('New'))
  await ui.click(ui.$('input[value=site]'))
  // The type picker stays, above the site's own fields.
  expect(ui.$<HTMLInputElement>('dialog form input[value=site]')!.checked).toBe(true)
  expect(ui.$('dialog input[name=slug]')).not.toBeNull()
  expect(ui.byText('From template', 'dialog button')).toBeUndefined()
  await ui.type(ui.$<HTMLInputElement>('dialog input[name=title]'), 'Launch')
  await ui.submit(ui.$<HTMLFormElement>('dialog form'))
  expect(api.posts()).toEqual([
    { op: 'create', title: 'Launch', slug: 'launch', format: 'markdown', source: '', parent: 'f' },
  ])
  expect(refresh).toHaveBeenCalled()
  expect(go).toHaveBeenLastCalledWith('/sites/w2')
  expect(ui.$('dialog')).toBeNull()
  // Switching back to another type shows the usual form.
  await ui.click(ui.byText('New'))
  await ui.click(ui.$('input[value=site]'))
  await ui.click(ui.$('input[value=doc]'))
  expect(ui.$('dialog input[name=slug]')).toBeNull()
  expect(ui.$('dialog input[name=name]')).not.toBeNull()
})

it('offers New → Site only where Sites are on and outside mounted folders', async () => {
  const kinds = () => ui.$$('dialog input[type=radio]').map((r) => (r as HTMLInputElement).value)
  await open([], ['files'])
  await ui.click(ui.byText('New'))
  expect(kinds()).not.toContain('site')
  await open([], ['files'], { sites: { ...sitesOn, enabled: false } })
  await ui.click(ui.byText('New'))
  expect(kinds()).not.toContain('site')
  await open([], ['files'], { sites: sitesOn })
  await ui.click(ui.byText('New'))
  expect(kinds()).toContain('site')
  // Other people's shared folders can hold sites; they belong to the folder's owner.
  await open([folder({ id: 's', name: 'Shared', owner: 'them', level: 2 })], ['files', 's'], {
    sites: sitesOn,
  })
  await ui.click(ui.byText('New'))
  await ui.click(ui.$('input[value=site]'))
  await ui.type(ui.$<HTMLInputElement>('dialog input[name=title]'), 'Ours')
  expect(ui.$('dialog label:nth-of-type(4) small.mono')!.textContent).toBe(sitesOn.url + '/…/ours')
})

it('creates a blank file from the template picker and can go back', async () => {
  answer = (call) => item({ id: 'n1', name: call.body.name, kind: call.body.kind, head: 0 })
  await open([folder({ id: 'f', name: 'Team' })], ['files', 'f'])
  await ui.click(ui.byText('New'))
  await ui.click(ui.byText('From template'))
  await ui.click(ui.byText('Back', 'dialog button'))
  expect(ui.$('dialog[aria-label=New]')).not.toBeNull()
  await ui.click(ui.byText('From template'))
  await ui.click(ui.byText('Blank spreadsheet'))
  expect(api.posts()).toEqual([
    { op: 'create', name: 'Untitled spreadsheet', kind: 'sheet', parent: 'f' },
  ])
  expect(go).toHaveBeenLastCalledWith('/sheets/n1')
  expect(ui.$('dialog')).toBeNull()
})

it('keeps the template picker open when creating fails', async () => {
  answer = () => Response.json({ error: 'Quota' }, { status: 507 })
  await open([])
  await ui.click(ui.byText('New'))
  await ui.click(ui.byText('From template'))
  await ui.click(ui.byText('Blank document'))
  expect(failures).toEqual(['Quota'])
  expect(ui.byText('Blank document')!.disabled).toBe(false)
  expect(go).not.toHaveBeenCalled()
})
