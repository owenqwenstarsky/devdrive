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
          run={vi.fn()}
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
