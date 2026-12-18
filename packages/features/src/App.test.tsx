// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { Item } from '../../contracts/src/client'
import App, { afterSignIn, readInvite, signInFailure, type Open, type Props } from './App'

const seen = vi.hoisted(() => ({
  focused: [] as (boolean | undefined)[],
  back: [] as (string | undefined)[],
}))
vi.mock('../../ui/src/Shell', () => ({
  Brand: () => null,
  WindowDrag: () => null,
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
vi.mock('./sites/Sites', () => ({
  Sites: ({ parts }: Props) => <p id="sites">{'Sites at ' + parts.join('/')}</p>,
}))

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
    container.querySelector<HTMLInputElement>('input[name=url]')!.value = url
    container.querySelector<HTMLInputElement>('input[name=name]')!.value = 'Work'
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(connect).toHaveBeenCalledWith(url, 'Work')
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

it('returns to the requested page after sign-in, but never to the sign-in pages themselves', () => {
  expect(afterSignIn('/docs/d1')).toBe('/docs/d1')
  expect(afterSignIn('/settings/security')).toBe('/settings/security')
  for (const p of ['/', '/login', '/join', '/join/', '/consent', '/setup'])
    expect(afterSignIn(p)).toBe('/files')
  expect(readInvite('#code=abc%2B1&email=a%40b.example')).toEqual({
    code: 'abc+1',
    email: 'a@b.example',
  })
  expect(readInvite('')).toEqual({ code: '', email: '' })
  expect(signInFailure(401)).toBe('Email or password is incorrect.')
  expect(signInFailure(429)).toMatch(/Too many attempts/)
  expect(signInFailure(502)).toMatch(/couldn’t complete sign-in/)
})

/** Renders the app signed out: the inventory answers 401 and setup reports `ready`. */
async function signedOut(ready: boolean, signIn = vi.fn(async () => Response.json({}))) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const calls: { url: string; body?: unknown }[] = []
  let signedIn = false
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body && JSON.parse(String(init.body)) })
      if (url === '/api/v1/setup') return Response.json(init?.body ? { ok: true } : { ready })
      if (url === '/api/auth/sign-in/email') {
        const r = await signIn()
        signedIn = r.ok
        return r
      }
      if (url === '/api/v1/items' && !signedIn)
        return Response.json({ error: 'Sign in' }, { status: 401 })
      return Response.json({
        instance: { name: 'DevDrive', banner: '', quota: 0, retention: 30 },
        me: { id: 'me', handle: 'me', email: 'me@example.com', admin: false },
        items: [],
        cursor: 0,
        next: null,
        usage: { max: 0, used: 0 },
      })
    }),
  )
  vi.stubGlobal('scrollTo', () => {})
  const container = document.createElement('div')
  const root = createRoot(container)
  await act(async () => root.render(<App />))
  return { container, root, calls }
}
const field = (c: HTMLElement, name: string) => c.querySelector<HTMLInputElement>(`input[name=${name}]`)!

it('opens an invitation link as a filled-in sign-up form and lands in the drive', async () => {
  history.replaceState({}, '', '/join#code=secret-code&email=new%40example.com')
  const { container, root, calls } = await signedOut(true)
  try {
    expect(container.querySelector('h1')!.textContent).toBe('Create your account')
    expect(field(container, 'code').value).toBe('secret-code')
    expect(field(container, 'email').value).toBe('new@example.com')
    expect(container.textContent).toContain('Filled in from your invitation link.')
    field(container, 'handle').value = 'newbie'
    field(container, 'password').value = 'correct horse battery'
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(calls.find((c) => c.url === '/api/v1/setup' && c.body)?.body).toMatchObject({
      code: 'secret-code',
      email: 'new@example.com',
      handle: 'newbie',
    })
    expect(location.pathname).toBe('/files')
    expect(location.hash).toBe('')
    expect(container.textContent).toContain('My files')
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})

it('names first-run setup and says why a sign-in failed', async () => {
  history.replaceState({}, '', '/')
  const setup = await signedOut(false)
  try {
    expect(setup.container.querySelector('h1')!.textContent).toBe('Set up DevDrive')
    expect(setup.container.textContent).toContain('Setup code')
    expect(setup.container.textContent).toContain('BOOTSTRAP_SECRET')
    // Nobody has an account yet, so there is nothing to switch to.
    expect(setup.container.textContent).not.toContain('Sign in')
  } finally {
    await act(async () => setup.root.unmount())
    vi.unstubAllGlobals()
  }
  history.replaceState({}, '', '/docs/d1')
  const login = await signedOut(
    true,
    vi.fn(async () => Response.json({}, { status: 401 })),
  )
  try {
    expect(login.container.querySelector('h1')!.textContent).toBe('Welcome back')
    field(login.container, 'email').value = 'me@example.com'
    field(login.container, 'password').value = 'wrong password!'
    await act(async () => {
      login.container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(login.container.querySelector('[role=alert]')!.textContent).toBe(
      'Email or password is incorrect.',
    )
    expect(location.pathname).toBe('/docs/d1')
  } finally {
    await act(async () => login.root.unmount())
    vi.unstubAllGlobals()
  }
})

it('opens Sites, Settings and Admin pages without reading their paths as mounted folders', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('scrollTo', () => {})
  const urls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url)
      if (url.startsWith('/api/v1/browse/'))
        return Response.json({ error: 'Not found' }, { status: 404 })
      return Response.json({
        instance: { name: 'DevDrive', banner: '', quota: 0, retention: 30 },
        me: { id: 'me', handle: 'me', email: 'me@example.com', admin: false },
        items: [],
        cursor: 0,
        next: null,
        usage: { max: 0, used: 0 },
        sites: { url: 'https://sites.example.ts.net', enabled: true },
      })
    }),
  )
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    // The old Sites page address goes to All files, without a history entry to come back to.
    history.replaceState({}, '', '/sites')
    await act(async () => root.render(<App />))
    expect(container.querySelector('#sites')).toBeNull()
    expect(container.textContent).toContain('My files')
    expect(location.pathname).toBe('/files')
    await act(async () => root.unmount())

    history.replaceState({}, '', '/sites/s1')
    const again = createRoot(container)
    await act(async () => again.render(<App />))
    expect(container.querySelector('#sites')!.textContent).toBe('Sites at sites/s1')
    expect(urls).toEqual(['/api/v1/items', '/api/v1/items'])
    await act(async () => again.unmount())

    // Settings and admin pages (/settings/agents, /admin/storage) aren't items either.
    for (const page of [
      '/settings/agents',
      '/settings/security',
      '/admin/storage',
      '/admin/storage/add',
    ]) {
      urls.length = 0
      history.replaceState({}, '', page)
      const other = createRoot(container)
      await act(async () => other.render(<App />))
      expect(urls).toEqual(['/api/v1/items'])
      await act(async () => other.unmount())
    }

    // An unknown id elsewhere is still looked up as a mounted folder.
    history.replaceState({}, '', '/files/s1')
    const files = createRoot(container)
    await act(async () => files.render(<App />))
    expect(urls.some((u) => u.startsWith('/api/v1/browse/s1'))).toBe(true)
    await act(async () => files.unmount())
  } finally {
    vi.unstubAllGlobals()
  }
})
