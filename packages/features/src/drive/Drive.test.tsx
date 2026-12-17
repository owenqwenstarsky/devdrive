// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { onTestFinished, afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { State } from '../../../contracts/src/client'
import { Shell } from '../../../ui/src/Shell'
import { Drive } from './Drive'

const s: State = {
  instance: { name: 'DevDrive', banner: '', quota: 0, retention: 0 },
  me: { id: 'me', handle: 'test', email: 'me@example.com', admin: false },
  items: [
    {
      id: 'a',
      name: 'Project files',
      owner: 'me',
      parent: null,
      head: 0,
      kind: 'folder',
      size: 0,
      level: 3,
      updated: '2026-01-01',
      trashed: null,
      tags: [],
      star: false,
    },
  ],
  cursor: 0,
  next: null,
  usage: { max: 0, used: 0 },
}
const go = vi.fn()
const run = vi.fn(async (fn: () => Promise<unknown>) => void (await fn()))
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const find = (selector: string) => host.querySelector<HTMLElement>(selector)!
const click = async (selector: string) => act(() => find(selector).click())
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(() =>
    root.render(
      <Shell s={s} go={go} view="files" tree={vi.fn()} logout={vi.fn()}>
        <Drive
          s={s}
          go={go}
          parts={['files']}
          tree={false}
          refresh={vi.fn()}
          run={run}
          share={vi.fn()}
        />
      </Shell>,
    ),
  )
})
afterEach(async () => {
  await act(() => root.unmount())
  host.remove()
  localStorage.clear()
  go.mockClear()
  run.mockClear()

  vi.unstubAllGlobals()
})
it('preserves selection across layouts and clears it without opening the folder', async () => {
  await click('article')
  await click('[aria-label="list"]')
  expect(find('.list article.chosen')).toBeTruthy()
  expect(find('[aria-pressed=true]').ariaLabel).toBe('list')
  await click('[aria-label="Clear selection"]')
  expect(find('.chosen')).toBeNull()
  expect(go).not.toHaveBeenCalled()
})
it('recovers from an empty filtered view', async () => {
  const type = find('[aria-label="Type"]') as HTMLSelectElement
  await act(() => {
    type.value = 'sheet'
    type.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(find('.empty').textContent).toContain('No matching items')
  await click('.empty button')
  expect(type.value).toBe('')
  expect(find('.title').textContent).toBe('Project files')
})
it('reports empty search results and resets the search on close', async () => {
  const original = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  onTestFinished(() => {
    if (original) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', original)
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  })
  await click('[aria-label="Search"]')
  const input = find('dialog input')
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'missing')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(find('dialog [role=status]').textContent).toBe('No matching files or pages')
  await click('[aria-label=Close]')
  await click('[aria-label=Search]')
  expect((find('dialog input') as HTMLInputElement).value).toBe('')
  const search = find('dialog input')
  expect(document.activeElement).toBe(search)
  await act(() => {
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  })
  expect(document.activeElement).toBe(find('.menu button'))
  await click('.menu button')
  expect(go).toHaveBeenCalledWith('/files')
})
it('creates a file from a template and opens it', async () => {
  const original = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  onTestFinished(() => {
    if (original) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', original)
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  })
  const posts: Record<string, unknown>[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      posts.push(body)
      if (body.op === 'create')
        return Response.json({ ...s.items[0], id: 'n1', name: body.name, kind: body.kind, head: 0 })
      return Response.json({ ...s.items[0], id: 'n1', kind: 'doc', head: 1 })
    }),
  )
  const byText = (text: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(text))!
  await act(() => byText('New').click())
  await act(() => byText('From template').click())
  const groups = [...host.querySelectorAll('.ed-templates section h3')].map((h) => h.textContent)
  expect(groups).toEqual(['Document', 'Spreadsheet', 'Presentation'])
  expect(byText('Blank document')).toBeTruthy()
  await act(async () => byText('Project brief').click())
  expect(posts[0]).toMatchObject({ op: 'create', name: 'Project brief', kind: 'doc' })
  expect(posts[1]).toMatchObject({ op: 'save', id: 'n1', base: 0, sequence: 1, writer: 2 })
  const saved = JSON.parse(String(posts[1].value))
  expect(saved).toMatchObject({ version: 2, kind: 'doc' })
  expect(go).toHaveBeenCalledWith('/docs/n1')
})

const folder = (over: Partial<State['items'][number]>) => ({ ...s.items[0], ...over })
/** Remounts the Drive with other items or another view. */
async function mount(items: State['items'], parts = ['files'], refresh = vi.fn(async () => {})) {
  const state = { ...s, instance: { ...s.instance, retention: 30 }, items }
  await act(() =>
    root.render(
      <Drive
        key={Math.random()}
        s={state}
        go={go}
        parts={parts}
        tree={false}
        refresh={refresh}
        run={run}
        share={vi.fn()}
      />,
    ),
  )
}
function modalDialogs() {
  const original = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  onTestFinished(() => {
    if (original) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', original)
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  })
}
function recordPosts() {
  const posts: Record<string, unknown>[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      posts.push(body)
      return Response.json({
        ...s.items[0],
        id: 'n1',
        name: body.name ?? 'x',
        kind: body.kind ?? 'folder',
      })
    }),
  )
  return posts
}
const key = (target: HTMLElement, init: KeyboardEventInit) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
  })
const byText = (text: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(text))!

it('moves the focused item to trash with Delete and offers Undo', async () => {
  const posts = recordPosts()
  await click('article')
  await key(find('article'), { key: 'Delete' })
  expect(posts).toEqual([{ op: 'trash', id: 'a' }])
  expect(find('.notice').textContent).toContain('“Project files” moved to trash')
  await act(async () => byText('Undo').click())
  expect(posts.at(-1)).toEqual({ op: 'restore', id: 'a' })
  expect(find('.notice').textContent).toContain('“Project files” restored')
})

it('selects everything with Ctrl+A and clears the selection with Escape', async () => {
  await mount([folder({ id: 'a', name: 'One' }), folder({ id: 'b', name: 'Two' })])
  await key(find('article'), { key: 'a', ctrlKey: true })
  expect(host.querySelectorAll('article.chosen').length).toBe(2)
  expect(find('.selection').textContent).toContain('2 selected')
  await key(find('article'), { key: 'Escape' })
  expect(host.querySelectorAll('article.chosen').length).toBe(0)
})

it('refuses files dropped on Trash instead of uploading them to All files', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await mount([folder({ trashed: '2026-01-02' })], ['trash'])
  expect(find('.trash-note').textContent).toContain('deleted permanently after 30 days')
  const drop = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', {
    value: { files: [new File(['hi'], 'a.txt')], types: ['Files'] },
  })
  await act(async () => find('.drive').dispatchEvent(drop))
  // Drive also checks for background transfers; nothing may be uploaded.
  expect(fetch.mock.calls.filter(([url]) => String(url).includes('uploads'))).toEqual([])
  expect(find('.notice').textContent).toContain('can’t be uploaded to Trash')
})

it('names untitled items by kind and explains repository names', async () => {
  modalDialogs()
  const posts = recordPosts()
  await act(async () => byText('New').click())
  await act(async () => find('input[value=repo]').click())
  const repoName = find('dialog input[name=name]') as HTMLInputElement
  expect(repoName.pattern).toBe('[a-z0-9][a-z0-9._\\-]{0,80}')
  expect(find('dialog form').textContent).toContain('test/name.git')
  await act(async () => find('input[value=doc]').click())
  expect((find('dialog input[name=name]') as HTMLInputElement).placeholder).toBe('Untitled document')
  await act(async () => {
    find('dialog form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  expect(posts[0]).toMatchObject({ op: 'create', kind: 'doc', name: 'Untitled document', parent: null })
})

it('offers only valid Move destinations: never the folder itself or anything inside it', async () => {
  modalDialogs()
  await mount([
    folder({ id: 'a', name: 'Alpha' }),
    folder({ id: 'b', name: 'Beta', parent: 'a' }),
    folder({ id: 'c', name: 'Gamma' }),
  ])
  await click('[aria-label="Actions for Alpha"]')
  await act(async () => byText('Move').click())
  const options = [...host.querySelectorAll('dialog select[name=parent] option')].map(
    (o) => o.textContent,
  )
  expect(options).toEqual(['All files', 'Gamma'])
})
