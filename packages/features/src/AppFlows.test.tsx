// @vitest-environment jsdom
// App shell flows beyond App.test.tsx: desktop consent, the sign-in form's modes, error recovery,
// expired sessions, routing to each screen, the folder tree, signing out and the share dialog.
import type { ReactNode } from 'react'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RequestError, type Item } from '../../contracts/src/client'
import { fakeApi, item, mount, state, type Call } from './dom.test-utils'
import App, { type Open, type Props } from './App'

const seen = vi.hoisted(() => ({ props: undefined as any, shell: undefined as any }))
vi.mock('../../ui/src/Shell', () => ({
  Brand: () => null,
  WindowDrag: () => null,
  Shell: (p: { children: ReactNode; logout: () => void; view: string; item?: Item }) => {
    seen.shell = p
    return (
      <>
        <button id="logout" onClick={p.logout} />
        {p.children}
      </>
    )
  },
  Dialog: ({ title, children, close }: { title: string; children: ReactNode; close: () => void }) => (
    <div role="dialog" aria-label={title}>
      <button aria-label="Close" onClick={close} />
      {children}
    </div>
  ),
}))
vi.mock('./drive/Drive', () => ({
  Drive: (p: Props & { tree: boolean; toggleTree: () => void }) => {
    seen.props = p
    return (
      <>
        <button id="tree" onClick={p.toggleTree} />
        <section id="drive">{p.s.items.map((x) => x.name).join(',') + (p.tree ? ' tree' : '')}</section>
      </>
    )
  },
}))
vi.mock('./preview/Viewer', () => ({
  Viewer: ({ x, back }: Open) => <section id="viewer">{x.name + ' ' + back}</section>,
}))
vi.mock('./git/Repository', () => ({
  Repository: ({ x }: Open) => <section id="repo">{x.name}</section>,
}))
vi.mock('../../editors/src/Editors', () => ({
  Editors: ({ x }: Open) => <section id="editor">{x.name}</section>,
}))
vi.mock('./Settings', () => ({
  Settings: ({ parts }: Props) => <section id="settings">{parts.join('/')}</section>,
}))

let ui: ReturnType<typeof mount>
let api: ReturnType<typeof fakeApi>
let answer: (call: Call) => unknown
let items: Item[]
const signedIn = () => state(items)

beforeEach(() => {
  ui = mount()
  vi.stubGlobal('scrollTo', () => {})
  items = [item({ id: 'f', name: 'Team', kind: 'folder' })]
  answer = () => signedIn()
  api = fakeApi((call) => answer(call))
  history.replaceState({}, '', '/files')
  localStorage.clear()
})
afterEach(async () => {
  await ui.unmount()
  delete window.desktop
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A stand-in for `location`, whose navigation methods jsdom does not implement. */
function fakeLocation(path: string, search = '') {
  history.replaceState({}, '', path + search)
  const loc = {
    pathname: path,
    search,
    hash: '',
    origin: window.location.origin,
    href: window.location.href,
    assign: vi.fn(),
    reload: vi.fn(),
  }
  vi.stubGlobal('location', loc)
  return loc
}

it('asks to authorize the desktop app and returns to it either way', async () => {
  const loc = fakeLocation('/consent', '?client_id=desktop')
  answer = (call) => {
    if (call.url === '/api/auth/oauth2/consent') return { url: 'drive://callback?code=1' }
    return signedIn()
  }
  await ui.render(<App />)
  expect(ui.$('h1')!.textContent).toBe('Authorize DevDrive Desktop?')
  expect(ui.$('input')).toBeNull()
  await ui.click(ui.byText('Deny'))
  expect(api.calls.at(-1)!.body).toEqual({ accept: false, oauth_query: 'client_id=desktop' })
  expect(loc.assign).toHaveBeenCalledWith('drive://callback?code=1')
  await ui.click(ui.byText('Allow access'))
  expect(api.calls.at(-1)!.body).toEqual({ accept: true, oauth_query: 'client_id=desktop' })
  expect(loc.assign).toHaveBeenCalledTimes(2)
})

it('explains a failed authorization', async () => {
  fakeLocation('/consent')
  let status = 400
  answer = (call) =>
    call.url === '/api/auth/oauth2/consent' ? Response.json({}, { status }) : signedIn()
  await ui.render(<App />)
  await ui.click(ui.byText('Allow access'))
  expect(api.calls.at(-1)!.body).toEqual({ accept: true })
  expect(ui.$('[role=alert]')!.textContent).toBe('Couldn’t complete authorization. Try again.')
  status = 503
  await ui.click(ui.byText('Allow access'))
  expect(ui.$('[role=alert]')!.textContent).toBe(
    'The server couldn’t complete sign-in. Try again shortly.',
  )
})

const AGENT = 'https://agent-example.com/oauth/client.json'
const agentQuery = (scope = 'offline_access drive.read drive.write drive.share') =>
  '?' + new URLSearchParams({ client_id: AGENT, scope, state: 's' })

it('lets a person choose what a verified agent may do', async () => {
  const search = agentQuery()
  const loc = fakeLocation('/consent', search)
  answer = (call) => {
    if (call.url.startsWith('/api/v1/consent'))
      return {
        clientId: AGENT,
        name: 'Example Agent',
        kind: 'agent',
        verified: 'agent-example.com',
        uri: 'https://agent-example.com/docs',
      }
    if (call.url === '/api/auth/oauth2/consent') return { url: 'http://127.0.0.1/callback?code=1' }
    return signedIn()
  }
  await ui.render(<App />)
  expect(api.calls.some((c) => c.url === '/api/v1/consent?client_id=' + encodeURIComponent(AGENT))).toBe(
    true,
  )
  expect(ui.$('h1')!.textContent).toBe('Allow Example Agent to use your DevDrive?')
  expect(ui.$('form')!.textContent).toContain('Published by agent-example.com.')
  expect(ui.$<HTMLAnchorElement>('form a')!.href).toBe('https://agent-example.com/docs')
  const boxes = ui.$$<HTMLInputElement>('input[name=scope]')
  expect(boxes.map((b) => [b.value, b.checked, b.disabled])).toEqual([
    ['drive.read', true, true],
    ['drive.write', true, false],
    ['drive.share', false, false],
  ])
  // Untick changing files, tick sharing.
  await ui.click(boxes[1])
  await ui.click(boxes[2])
  await ui.click(ui.byText('Allow access'))
  expect(api.calls.at(-1)!.body).toEqual({
    accept: true,
    scope: 'offline_access drive.read drive.share',
    oauth_query: search.slice(1),
  })
  expect(loc.assign).toHaveBeenCalledWith('http://127.0.0.1/callback?code=1')
  await ui.click(ui.byText('Deny'))
  expect(api.calls.at(-1)!.body).toEqual({ accept: false, oauth_query: search.slice(1) })
})

it('names the person who set up an OAuth application', async () => {
  fakeLocation('/consent', agentQuery('drive.read'))
  answer = (call) =>
    call.url.startsWith('/api/v1/consent')
      ? { clientId: AGENT, name: 'Assistant', kind: 'agent', verified: null, uri: null, by: 'ada' }
      : signedIn()
  await ui.render(<App />)
  expect(ui.$('form')!.textContent).toContain('Set up on this server by ada.')
  expect(ui.$('form')!.textContent).not.toContain('registered itself')
})

it('says when an agent registered itself, and offers only the scopes it asked for', async () => {
  fakeLocation('/consent', agentQuery('drive.read'))
  answer = (call) => {
    if (call.url.startsWith('/api/v1/consent'))
      return { clientId: AGENT, name: 'Codex', kind: 'agent', verified: null, uri: null }
    return signedIn()
  }
  await ui.render(<App />)
  expect(ui.$('h1')!.textContent).toBe('Allow Codex to use your DevDrive?')
  expect(ui.$('form')!.textContent).toContain('registered itself, so DevDrive can’t confirm its name')
  expect(ui.$('form a')).toBeNull()
  expect(ui.$$<HTMLInputElement>('input[name=scope]').map((b) => b.value)).toEqual(['drive.read'])
})

it('offers Publish sites, unticked, only where Sites are set up', async () => {
  const search = agentQuery('offline_access drive.read drive.write sites.publish')
  fakeLocation('/consent', search)
  let sites = true
  answer = (call) => {
    if (call.url.startsWith('/api/v1/consent'))
      return { clientId: AGENT, name: 'Claude Code', kind: 'agent', verified: null, uri: null, sites }
    if (call.url === '/api/auth/oauth2/consent') return { url: 'http://127.0.0.1/callback?code=1' }
    return signedIn()
  }
  await ui.render(<App />)
  const boxes = ui.$$<HTMLInputElement>('input[name=scope]')
  expect(boxes.map((b) => [b.value, b.checked])).toEqual([
    ['drive.read', true],
    ['drive.write', true],
    ['sites.publish', false],
  ])
  expect(ui.$('form')!.textContent).toContain('Publish your sites to everyone who can open sites')
  await ui.click(ui.byText('Allow access'))
  expect(api.calls.at(-1)!.body.scope).toBe('offline_access drive.read drive.write')
  await ui.click(boxes[2])
  await ui.click(ui.byText('Allow access'))
  expect(api.calls.at(-1)!.body.scope).toBe('offline_access drive.read drive.write sites.publish')

  // Without Sites (or on an older server that doesn't say), the choice isn't shown or granted.
  for (const value of [false, undefined]) {
    sites = value as boolean
    await ui.unmount()
    ui = mount()
    fakeLocation('/consent', search)
    await ui.render(<App />)
    expect(ui.$$<HTMLInputElement>('input[name=scope]').map((b) => b.value)).toEqual([
      'drive.read',
      'drive.write',
    ])
    await ui.click(ui.byText('Allow access'))
    expect(api.calls.at(-1)!.body.scope).toBe('offline_access drive.read drive.write')
  }
})

it('explains an unknown agent and keeps the buttons off', async () => {
  fakeLocation('/consent', agentQuery())
  answer = (call) =>
    call.url.startsWith('/api/v1/consent')
      ? Response.json({ error: 'Unknown app' }, { status: 404 })
      : signedIn()
  await ui.render(<App />)
  expect(ui.$('[role=alert]')!.textContent).toBe(
    'This app isn’t registered with DevDrive. Start connecting it again.',
  )
  expect(ui.byText('Allow access')!.disabled).toBe(true)
  expect(ui.byText('Deny')!.disabled).toBe(true)
})

it('switches between signing in and creating an account, and reveals the password', async () => {
  history.replaceState({}, '', '/login')
  answer = (call) => {
    if (call.url === '/api/v1/setup') return { ready: true }
    return Response.json({ error: 'Sign in' }, { status: 401 })
  }
  await ui.render(<App />)
  expect(ui.$('h1')!.textContent).toBe('Welcome back')
  const password = ui.$<HTMLInputElement>('input[name=password]')!
  expect(password.type).toBe('password')
  expect(password.autocomplete).toBe('current-password')
  await ui.click(ui.$('.password-toggle input'))
  expect(ui.$<HTMLInputElement>('input[name=password]')!.type).toBe('text')

  await ui.click(ui.byText('Have an invitation? Create an account'))
  expect(ui.$('h1')!.textContent).toBe('Create your account')
  expect(ui.$('form')!.textContent).toContain('Single-use and valid for 24 hours.')
  expect(ui.$('form')!.textContent).toContain('At least 12 characters.')
  expect(ui.$<HTMLInputElement>('input[name=password]')!.autocomplete).toBe('new-password')
  await ui.click(ui.byText('Already have an account? Sign in'))
  expect(ui.$('h1')!.textContent).toBe('Welcome back')
})

it('sends an existing desktop connection back to Connect when its session expired', async () => {
  window.desktop = {
    connect: vi.fn(),
    instance: async () => 'https://drive.test',
    logout: vi.fn(),
    sync: vi.fn(),
  }
  answer = () => Response.json({ error: 'Sign in' }, { status: 401 })
  await ui.render(<App />)
  expect(ui.$('h1')!.textContent).toBe('Connect to DevDrive')
  expect(api.calls.map((c) => c.url)).toEqual(['/api/v1/items'])
})

it('asks once for a name for a server signed in before names existed', async () => {
  let servers: { origin: string; name?: string }[] = [{ origin: 'https://drive.test' }]
  const renameServer = vi.fn(async (origin: string, name: string) => {
    if (name === 'Taken') throw Error('You already have a server named Taken')
    servers = [{ origin, name }]
    return { active: origin, servers }
  })
  window.desktop = {
    connect: vi.fn(),
    instance: async () => 'https://drive.test',
    logout: vi.fn(),
    sync: vi.fn(),
    servers: async () => ({ active: 'https://drive.test', servers }),
    renameServer,
  }
  await ui.render(<App />)
  expect(ui.$('h1')!.textContent).toBe('Name this server')
  expect(ui.$('#drive')).toBeNull()
  expect(api.calls).toEqual([])
  const name = ui.$<HTMLInputElement>('input[name=name]')!
  expect(name.value).toBe('drive.test')
  await ui.type(name, 'Taken')
  await ui.submit(ui.$('form') as HTMLFormElement)
  expect(ui.$('[role=alert]')!.textContent).toBe('You already have a server named Taken')
  await ui.type(name, 'Work')
  await ui.submit(ui.$('form') as HTMLFormElement)
  expect(renameServer).toHaveBeenLastCalledWith('https://drive.test', 'Work')
  expect(ui.$('#drive')!.textContent).toBe('Team tree')
})

it('a named server opens straight away', async () => {
  window.desktop = {
    connect: vi.fn(),
    instance: async () => 'https://drive.test',
    logout: vi.fn(),
    sync: vi.fn(),
    servers: async () => ({
      active: 'https://drive.test',
      servers: [{ origin: 'https://drive.test', name: 'Work' }],
    }),
  }
  await ui.render(<App />)
  expect(ui.$('#drive')!.textContent).toBe('Team tree')
})

it('Connect fills in the server to sign in to again and offers the other servers', async () => {
  const switchServer = vi.fn(async () => {})
  const connect = vi.fn(async () => 'https://drive.test')
  window.desktop = {
    connect,
    instance: async () => 'https://drive.test',
    logout: vi.fn(),
    sync: vi.fn(),
    servers: async () => ({
      active: 'https://drive.test',
      servers: [
        { origin: 'https://drive.test', name: 'Work' },
        { origin: 'https://home.test', name: 'Home' },
      ],
    }),
    switchServer,
  }
  answer = () => Response.json({ error: 'Sign in' }, { status: 401 })
  await ui.render(<App />)
  expect(ui.$('h1')!.textContent).toBe('Connect to DevDrive')
  expect(ui.$('form > p')!.textContent).toBe('Sign in to Work again, or connect to another server.')
  expect(ui.$<HTMLInputElement>('input[name=url]')!.value).toBe('https://drive.test')
  expect(ui.$<HTMLInputElement>('input[name=name]')!.value).toBe('Work')
  await ui.click(ui.byText('Home · home.test'))
  expect(switchServer).toHaveBeenCalledWith('https://home.test')
  await ui.submit(ui.$('form') as HTMLFormElement)
  expect(connect).toHaveBeenCalledWith('https://drive.test', 'Work')
})

it('offers to try again when the workspace fails to load', async () => {
  answer = () => Response.json({ error: 'Database down' }, { status: 503 })
  await ui.render(<App />)
  expect(ui.$('[role=alert]')!.textContent).toBe('Database down')
  answer = () => signedIn()
  await ui.click(ui.byText('Try again'))
  expect(ui.$('#drive')!.textContent).toBe('Team tree')
})

it('returns to sign-in when the session expires during an action', async () => {
  await ui.render(<App />)
  let ready: unknown = { ready: true }
  answer = (call) => {
    if (call.url === '/api/v1/setup') return ready
    return Response.json({ error: 'Session expired' }, { status: 401 })
  }
  await act(async () => seen.props.run(() => seen.props.refresh()))
  expect(ui.$('h1')!.textContent).toBe('Welcome back')
})

it('shows the original error when re-checking an expired session also fails', async () => {
  await ui.render(<App />)
  answer = (call) => {
    if (call.url === '/api/v1/setup') return Response.json({ error: 'down' }, { status: 503 })
    return Response.json({ error: 'Session expired' }, { status: 401 })
  }
  await act(async () =>
    seen.props.run(async () => {
      throw new RequestError('Session expired', 401)
    }),
  )
  expect(ui.$('[role=alert]')!.textContent).toBe('Session expired')
})

it('shows action failures in a dialog that can be closed', async () => {
  await ui.render(<App />)
  await act(async () =>
    seen.props.run(async () => {
      throw Error('Disk full')
    }),
  )
  expect(ui.$('[role=dialog][aria-label="Couldn’t finish"]')!.textContent).toBe('Disk full')
  await ui.click(ui.$('[aria-label="Couldn’t finish"] [aria-label=Close]'))
  expect(ui.$('[role=dialog]')).toBeNull()
})

it('keeps only the newest of overlapping refreshes', async () => {
  await ui.render(<App />)
  const pending: ((v: unknown) => void)[] = []
  answer = () => new Promise((r) => pending.push(r))
  let first!: Promise<void>, second!: Promise<void>
  await act(async () => {
    first = seen.props.refresh()
    second = seen.props.refresh()
  })
  items = [item({ id: 'n', name: 'Newest' })]
  await act(async () => pending[1](signedIn()))
  await act(async () => second)
  items = [item({ id: 'o', name: 'Oldest' })]
  await act(async () => pending[0](signedIn()))
  await act(async () => first)
  expect(ui.$('#drive')!.textContent).toBe('Newest tree')
})

it('routes to settings, repositories, files, editors and missing items', async () => {
  items = [
    item({ id: 'f', name: 'Team', kind: 'folder' }),
    item({ id: 'r', name: 'app', kind: 'repo' }),
    item({ id: 'p', name: 'a.txt', parent: 'f' }),
    item({ id: 'd', name: 'Plan', kind: 'doc' }),
    item({ id: 't', name: 'Old', trashed: '2026-01-01' }),
  ]
  history.replaceState({}, '', '/files/f')
  await ui.render(<App />)
  await act(async () => seen.props.go('/settings/security'))
  expect(ui.$('#settings')!.textContent).toBe('settings/security')
  await act(async () => seen.props.go('/repositories/r'))
  expect(ui.$('#repo')!.textContent).toBe('app')
  await act(async () => seen.shell.go('/files/f'))
  await act(async () => seen.shell.go('/preview/p'))
  // The viewer's Back returns to the last Drive location.
  expect(ui.$('#viewer')!.textContent).toBe('a.txt /files/f')
  await act(async () => seen.shell.go('/docs/d'))
  expect(ui.$('#editor')!.textContent).toBe('Plan')
  await act(async () => seen.shell.go('/preview/t'))
  expect(ui.$('main h2')!.textContent).toBe('This item isn’t available')
  await ui.click(ui.byText('Back to all files'))
  expect(location.pathname).toBe('/files')
  expect(ui.$('#drive')).not.toBeNull()

  // Browser Back/Forward follows the address.
  history.pushState({}, '', '/repositories/r')
  await act(async () => window.dispatchEvent(new PopStateEvent('popstate')))
  expect(ui.$('#repo')).not.toBeNull()
})

it('opens a Git repository in a mounted folder as a repository or as its files', async () => {
  items = [item({ id: 'w', name: 'app', kind: 'folder', mount: 'm', repo: 'work' })]
  history.replaceState({}, '', '/repositories/w')
  await ui.render(<App />)
  expect(ui.$('#repo')!.textContent).toBe('app')
  await act(async () => seen.shell.go('/files/w'))
  expect(ui.$('#repo')).toBeNull()
  expect(ui.$('#drive')).not.toBeNull()
})

it('shows the sidebar folder list open at first and remembers folding it', async () => {
  await ui.render(<App />)
  expect(ui.$('#drive')!.textContent).toBe('Team tree')
  await ui.click(ui.$('#tree'))
  expect(localStorage.getItem('tree')).toBe('closed')
  expect(ui.$('#drive')!.textContent).toBe('Team')
  await ui.unmount()
  ui = mount()
  await ui.render(<App />)
  expect(ui.$('#drive')!.textContent).toBe('Team')
  await ui.click(ui.$('#tree'))
  expect(localStorage.getItem('tree')).toBe('open')
  expect(ui.$('#drive')!.textContent).toBe('Team tree')
})

it('names the open item in the title bar', async () => {
  items.push(item({ id: 'n', name: 'notes.txt' }))
  history.replaceState({}, '', '/preview/n')
  await ui.render(<App />)
  expect(seen.shell.item?.name).toBe('notes.txt')
})

it('signs out of the web app', async () => {
  await ui.render(<App />)
  const loc = fakeLocation('/files')
  await ui.click(ui.$('#logout'))
  expect(api.calls.at(-1)).toMatchObject({ url: '/api/auth/sign-out', method: 'POST', body: {} })
  expect(loc.assign).toHaveBeenCalledWith('/login')
})

it('signs out of the desktop app, which reloads the window onto the next server itself', async () => {
  const logout = vi.fn(async () => {})
  window.desktop = {
    connect: vi.fn(),
    instance: async () => 'https://drive.test',
    logout,
    sync: vi.fn(),
  }
  await ui.render(<App />)
  const loc = fakeLocation('/files')
  await ui.click(ui.$('#logout'))
  expect(logout).toHaveBeenCalledWith()
  expect(loc.reload).not.toHaveBeenCalled()
  expect(loc.assign).not.toHaveBeenCalled()
  expect(api.calls.some((c) => c.url === '/api/auth/sign-out')).toBe(false)
})

it('shares a file: owner row, removing people, and download links', async () => {
  const file = item({ id: 'p', name: 'a.txt', owner: 'me' })
  items = [file]
  let grants = [{ email: 'bob@example.com', edit: true }]
  let links: object[] = []
  const link = { id: 'l1', version: 1, created: '2026-12-01', expires: '2026-12-02', creator: 'me' }
  answer = (call) => {
    if (call.url !== '/api/v1/items' || !call.body) return signedIn()
    if (call.body.op === 'detail') return { grants }
    if (call.body.op === 'unshare') grants = []
    if (call.body.op === 'links') return links
    if (call.body.op === 'unlink') links = []
    if (call.body.op === 'link') return ((links = [link]), { code: 'abc' })
    return {}
  }
  await ui.render(<App />)
  await act(async () => seen.props.share(file))
  const dialog = () => ui.$('[role=dialog][aria-label="Share “a.txt”"]')!
  expect(dialog().querySelector('.member')!.textContent).toBe('meme (you)Owner')
  expect(ui.$<HTMLSelectElement>('[aria-label="Access for bob@example.com"]')!.value).toBe('edit')
  await ui.click(ui.byText('Remove'))
  expect(api.posts()).toContainEqual({ op: 'unshare', id: 'p', value: 'bob@example.com' })
  expect(dialog().textContent).toContain('No one else has access yet.')

  await ui.click(ui.byText('Create link'))
  expect(ui.$('.copy-field code')!.textContent).toBe(location.origin + '/api/v1/public/abc')
  expect(ui.byText('Create another link')).toBeDefined()
  expect(ui.$('[aria-label="Active links"]')!.textContent).toContain('Version 1 · by me')
  await ui.click(ui.byText('Revoke all links'))
  expect(api.posts()).toContainEqual({ op: 'unlink', id: 'p' })
  expect(ui.$('.copy-field')).toBeNull()
  await ui.click(ui.$('[aria-label="Share “a.txt”"] [aria-label=Close]'))
  expect(ui.$('[role=dialog]')).toBeNull()
})

it('offers no download link or owner row when sharing someone else’s folder', async () => {
  const shared = item({ id: 'f', name: 'Team', kind: 'folder', owner: 'them' })
  items = [shared]
  answer = (call) => (call.body?.op === 'detail' ? { grants: [] } : signedIn())
  await ui.render(<App />)
  await act(async () => seen.props.share(shared))
  expect(ui.$('.member')).toBeNull()
  expect(ui.byText('Create link')).toBeUndefined()
})
