// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { Item } from '../../contracts/src/client'
import App, { type Open, type Props } from './App'

const seen = vi.hoisted(() => ({
  focused: [] as (boolean | undefined)[],
  back: [] as (string | undefined)[],
}))
vi.mock('../../ui/src/Shell', () => ({
  Brand: () => null,
  Shell: ({ children, focused }: { children: ReactNode; focused?: boolean }) => {
    seen.focused.push(focused)
    return children
  },
  Dialog: ({ title, children }: { title: string; children: ReactNode }) => (
    <div role="dialog" aria-label={title}>
      {children}
    </div>
  ),
}))
vi.mock('./drive/Drive', () => ({
  Drive: ({ go }: Props) => (
    <>
      My files
      <button id="open-doc" onClick={() => go('/docs/d1')} />
    </>
  ),
}))
vi.mock('./preview/Viewer', () => ({ Viewer: () => null }))
vi.mock('./git/Repository', () => ({ Repository: () => null }))
vi.mock('../../editors/src/Editors', () => ({
  Editors: ({ x, back, share }: Open) => {
    seen.back.push(back)
    return <button id="share" onClick={() => share(x)} />
  },
}))
vi.mock('./Settings', () => ({ Settings: () => null }))

it('opens the workspace in the same renderer once desktop OAuth finishes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let finish!: (url: string) => void
  const auth = new Promise<string>((resolve) => {
    finish = resolve
  })
  let instance = ''
  const connect = vi.fn(async () => (instance = await auth))
  window.desktop = { connect, instance: async () => instance, logout: vi.fn(), sync: vi.fn() }
  const fetch = vi.fn(async () => Response.json({ items: [] }))
  vi.stubGlobal('fetch', fetch)
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(async () => root.render(<App />))
    const url = 'http://localhost:3100'
    container.querySelector('input')!.value = url
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(connect).toHaveBeenCalledWith(url)
    expect(fetch).not.toHaveBeenCalled()
    await act(async () => finish(url))
    expect(fetch).toHaveBeenCalledWith('/api/v1/items', expect.anything())
    expect(container.textContent).toContain('My files')
    expect(container.querySelector('form')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    delete window.desktop
    vi.unstubAllGlobals()
  }
})

const entry = (over: Partial<Item>): Item => ({
  id: 'x',
  name: 'x',
  owner: 'me',
  parent: null,
  head: 1,
  kind: 'folder',
  size: 0,
  level: 3,
  updated: '2026-01-01',
  trashed: null,
  tags: [],
  star: false,
  ...over,
})

it('opens editors focused, remembers the folder for Back, and shares with view, comment or edit roles', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  history.pushState({}, '', '/files/f1')
  const state = {
    instance: { name: 'DevDrive', banner: '', quota: 0, retention: 0 },
    me: { id: 'me', handle: 'me', email: 'me@example.com', admin: false },
    items: [
      entry({ id: 'f1', name: 'Team' }),
      entry({ id: 'd1', name: 'Plan', kind: 'doc', parent: 'f1' }),
    ],
    cursor: 0,
    next: null,
    usage: { max: 0, used: 0 },
  }
  const posts: Record<string, unknown>[] = []
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init?.body) return Response.json(state)
    const body = JSON.parse(String(init.body))
    posts.push(body)
    if (body.op === 'detail')
      return Response.json({ grants: [{ email: 'bob@example.com', edit: false, comment: true }] })
    return Response.json({})
  })
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('scrollTo', () => {})
  const container = document.createElement('div')
  const root = createRoot(container)
  const $ = <T extends HTMLElement>(selector: string) => container.querySelector<T>(selector)!
  const change = async (select: HTMLSelectElement, value: string) =>
    act(async () => {
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  try {
    await act(async () => root.render(<App />))
    expect(container.textContent).toContain('My files')
    expect(seen.focused.at(-1)).toBe(false)
    await act(async () => $('#open-doc').click())
    expect(seen.focused.at(-1)).toBe(true)
    expect(seen.back.at(-1)).toBe('/files/f1')

    await act(async () => $('#share').click())
    const member = $<HTMLSelectElement>('[aria-label="Access for bob@example.com"]')
    expect(member.value).toBe('comment')
    expect([...member.options].map((o) => o.text)).toEqual(['Can view', 'Can comment', 'Can edit'])

    $<HTMLInputElement>('input[name=email]').value = 'cat@example.com'
    await change($('[aria-label="Access for new person"]'), 'edit')
    await act(async () => {
      $('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(posts).toContainEqual({
      op: 'share',
      id: 'd1',
      value: 'cat@example.com',
      edit: true,
      comment: true,
    })

    await change($('[aria-label="Access for bob@example.com"]'), 'view')
    expect(posts).toContainEqual({
      op: 'share',
      id: 'd1',
      value: 'bob@example.com',
      edit: false,
      comment: false,
    })
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})
