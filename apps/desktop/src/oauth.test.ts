// @vitest-environment node
// Desktop sign-in: OAuth authorization code with PKCE through a loopback listener on 127.0.0.1,
// several named servers in one encrypted file (migrated from the old single sign-in), switching the
// active server and authorized API calls. The loopback server, the system browser, the credential
// store, the disk and the instances are all fakes.
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

type Res = { end: ReturnType<typeof vi.fn>; writeHead: ReturnType<typeof vi.fn> }
const h = vi.hoisted(() => ({
  files: new Map<string, Buffer>(),
  encryption: true,
  server: undefined as
    | undefined
    | {
        handler: (req: { url: string }, res: unknown) => void
        events: Record<string, (e: Error) => void>
        listen: ReturnType<typeof import('vitest').vi.fn>
        close: ReturnType<typeof import('vitest').vi.fn>
      },
  onRename: undefined as undefined | (() => void | Promise<void>),
  onWrite: undefined as undefined | (() => void | Promise<void>),
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/home/userData' },
  shell: { openExternal: vi.fn(async () => {}) },
  safeStorage: {
    isEncryptionAvailable: () => h.encryption,
    encryptString: (s: string) => Buffer.from('enc:' + s),
    decryptString: (b: Buffer) => {
      const s = b.toString()
      if (!s.startsWith('enc:')) throw Error('Cannot decrypt')
      return s.slice(4)
    },
  },
}))
vi.mock('node:http', () => ({
  createServer: (handler: (req: { url: string }, res: unknown) => void) => {
    const server = {
      handler,
      events: {} as Record<string, (e: Error) => void>,
      listen: vi.fn((_port: number, _host: string, cb: () => void) => queueMicrotask(cb)),
      close: vi.fn(),
      address: () => ({ port: 50123 }),
      on: (event: string, fn: (e: Error) => void) => void (server.events[event] = fn),
    }
    h.server = server
    return server
  },
}))
vi.mock('node:fs/promises', () => ({
  readFile: async (path: string) => {
    if (!h.files.has(path)) throw Object.assign(Error('ENOENT'), { code: 'ENOENT' })
    return h.files.get(path)
  },
  writeFile: async (path: string, data: Buffer, options: { mode: number }) => {
    expect(options.mode).toBe(0o600)
    h.files.set(path, data)
    await h.onWrite?.()
  },
  rename: async (from: string, to: string) => {
    await h.onRename?.()
    h.files.set(to, h.files.get(from)!)
    h.files.delete(from)
  },
  rm: async (path: string) => void h.files.delete(path),
}))

const { shell } = await import('electron')
const openExternal = vi.mocked(shell.openExternal)
const SERVERS = '/home/userData/servers'
const LEGACY = '/home/userData/credentials'
const INSTANCE = 'https://drive.example'
const OTHER = 'https://other.example'

let oauth: typeof import('./oauth')
let fetch: ReturnType<typeof vi.fn>
const tokens = (access = 'access-1', refresh = 'refresh-1', expires_in = 3600) =>
  Response.json({ access_token: access, refresh_token: refresh, expires_in })
const encrypt = (value: unknown) => Buffer.from('enc:' + JSON.stringify(value))
/** The decrypted `servers` file. */
const stored = () => JSON.parse(h.files.get(SERVERS)!.toString().slice(4))
const seed = (active: string, servers: { origin: string; refresh: string; name?: string }[]) =>
  h.files.set(SERVERS, encrypt({ v: 2, active, servers }))

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  h.files.clear()
  h.encryption = true
  h.server = undefined
  h.onRename = undefined
  h.onWrite = undefined
  fetch = vi.fn(async () => tokens())
  vi.stubGlobal('fetch', fetch)
  oauth = await import('./oauth')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}
/** Start a sign-in and wait until the browser has been sent to the authorize page. */
async function begin(input = INSTANCE + '/some/page', name = 'Work') {
  const login = oauth.login(input, name)
  login.catch(() => {})
  await settle()
  const authorize = new URL(openExternal.mock.calls.at(-1)![0])
  return { login, authorize, state: authorize.searchParams.get('state')!, server: h.server! }
}
function respond(query: Record<string, string>, path = '/callback', server = h.server!) {
  const res: Res = { end: vi.fn(), writeHead: vi.fn(() => res) }
  server.handler({ url: path + '?' + new URLSearchParams(query) }, res)
  return res
}
const issuer = (url = INSTANCE) => ({ iss: url + '/api/auth' })
/** Completes a whole sign-in. */
async function signIn(url = INSTANCE, name = 'Work') {
  const flow = await begin(url, name)
  respond({ code: 'c', state: flow.state, ...issuer(url) })
  return flow.login
}
/** A token response that waits until the test lets it go. */
function held() {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  return { release, response: async () => (await gate, tokens('access-2', 'refresh-2')) }
}

describe('login', () => {
  test('opens the authorize page with PKCE on a loopback redirect and stores the named server', async () => {
    const { login, authorize, state } = await begin()
    expect(h.server!.listen).toHaveBeenCalledWith(0, '127.0.0.1', expect.any(Function))
    expect(authorize.origin + authorize.pathname).toBe(INSTANCE + '/api/auth/oauth2/authorize')
    const q = Object.fromEntries(authorize.searchParams)
    expect(q).toMatchObject({
      response_type: 'code',
      client_id: 'desktop',
      scope: 'profile drive offline_access',
      code_challenge_method: 'S256',
      redirect_uri: 'http://127.0.0.1:50123/callback',
      prompt: 'consent',
    })
    expect(state.length).toBeGreaterThanOrEqual(43)

    const res = respond({ code: 'the-code', state, ...issuer() })
    expect(res.end).toHaveBeenCalledWith('Return to DevDrive.')
    expect(await login).toBe(INSTANCE)
    expect(h.server!.close).toHaveBeenCalled()

    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe(INSTANCE + '/api/auth/oauth2/token')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    const body = Object.fromEntries(init.body as URLSearchParams)
    expect(body).toMatchObject({
      client_id: 'desktop',
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: 'http://127.0.0.1:50123/callback',
    })
    // The verifier sent with the code is the one the challenge was derived from.
    expect(createHash('sha256').update(body.code_verifier).digest('base64url')).toBe(q.code_challenge)
    // Signing in adds the server; the main process decides when it becomes active.
    expect(oauth.origin).toBe('')
    expect(stored()).toEqual({
      v: 2,
      active: '',
      servers: [{ origin: INSTANCE, refresh: 'refresh-1', name: 'Work' }],
    })
    expect(h.files.has(SERVERS + '.tmp')).toBe(false)
    // The list the page sees never includes credentials.
    expect(oauth.list()).toEqual({ active: '', servers: [{ origin: INSTANCE, name: 'Work' }] })
  })

  test('each sign-in uses a fresh state and verifier', async () => {
    const first = await begin()
    const second = await begin()
    expect(first.state).not.toBe(second.state)
    expect(first.authorize.searchParams.get('code_challenge')).not.toBe(
      second.authorize.searchParams.get('code_challenge'),
    )
  })

  test('only HTTPS instances, or plain HTTP on this machine, are accepted', async () => {
    await expect(oauth.login('http://drive.example', 'Work')).rejects.toThrow('Use HTTPS')
    await expect(oauth.login('ftp://localhost', 'Work')).rejects.toThrow('Use HTTPS')
    expect(h.server).toBeUndefined()
    const local = await begin('http://localhost:3100')
    expect(local.authorize.origin).toBe('http://localhost:3100')
    const loopback = await begin('http://127.0.0.1:3100')
    expect(loopback.authorize.origin).toBe('http://127.0.0.1:3100')
  })

  test('needs an unlocked credential store', async () => {
    h.encryption = false
    await expect(oauth.login(INSTANCE, 'Work')).rejects.toThrow('Unlock the system credential store')
    expect(h.server).toBeUndefined()
  })

  test('every server needs a name of its own before the browser opens', async () => {
    await expect(oauth.login(INSTANCE, '')).rejects.toThrow('Name this server')
    await expect(oauth.login(INSTANCE, '   ')).rejects.toThrow('Name this server')
    await expect(oauth.login(INSTANCE, undefined)).rejects.toThrow('Name this server')
    await expect(oauth.login(INSTANCE, 'x'.repeat(61))).rejects.toThrow('Use at most 60 characters')
    await expect(oauth.login(INSTANCE, 'Work\nLate')).rejects.toThrow(
      'Use letters, numbers and punctuation only',
    )
    expect(h.server).toBeUndefined()
    await signIn(INSTANCE, '  Work  ')
    expect(oauth.list().servers[0].name).toBe('Work')
    // Names are unique regardless of case; signing in to the same server again may keep its name.
    await expect(oauth.login(OTHER, 'work')).rejects.toThrow('You already have a server named work')
    await signIn(INSTANCE, 'Work')
    await signIn(OTHER, 'x'.repeat(60))
    expect(oauth.list().servers.map((s) => s.name)).toEqual(['Work', 'x'.repeat(60)])
  })

  test('a name taken while the browser was open is refused', async () => {
    await signIn(INSTANCE, 'Work')
    const flow = await begin(OTHER, 'Home')
    await oauth.renameServer(INSTANCE, 'Home')
    respond({ code: 'c', state: flow.state, ...issuer(OTHER) })
    await expect(flow.login).rejects.toThrow('You already have a server named Home')
    expect(oauth.list().servers).toEqual([{ origin: INSTANCE, name: 'Home' }])
  })

  test('responses with the wrong issuer, path or state are refused and the sign-in keeps waiting', async () => {
    const { login, state } = await begin()
    const bad = [
      respond({ code: 'c', state, iss: 'https://evil.example/api/auth' }),
      respond({ code: 'c', state }),
      respond({ code: 'c', state: 'forged', ...issuer() }),
      respond({ code: 'c', state, ...issuer() }, '/other'),
      respond({ state, ...issuer() }),
      respond({ error: 'access_denied', state: 'forged', ...issuer() }),
    ]
    for (const res of bad) {
      expect(res.writeHead).toHaveBeenCalledWith(400)
      expect(res.end).toHaveBeenCalledWith('Invalid authorization response')
    }
    expect(h.server!.close).not.toHaveBeenCalled()
    respond({ code: 'good', state, ...issuer() })
    await login
    expect(Object.fromEntries(fetch.mock.calls[0][1].body).code).toBe('good')
  })

  test('the user can cancel in the browser', async () => {
    const { login, state } = await begin()
    const res = respond({ error: 'access_denied', state, ...issuer() })
    expect(res.end).toHaveBeenCalledWith('Authorization canceled.')
    await expect(login).rejects.toThrow('Authorization canceled')
    expect(h.server!.close).toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  test('times out after three minutes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { login } = await begin()
    vi.advanceTimersByTime(179_999)
    expect(h.server!.close).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    await expect(login).rejects.toThrow('Sign-in timed out')
    expect(h.server!.close).toHaveBeenCalled()
  })

  test('listener errors and a browser that cannot open end the sign-in', async () => {
    const first = await begin()
    h.server!.events.error(Error('EADDRINUSE'))
    await expect(first.login).rejects.toThrow('EADDRINUSE')
    expect(h.server!.close).toHaveBeenCalled()

    openExternal.mockRejectedValueOnce(Error('No browser'))
    const login = oauth.login(INSTANCE, 'Work')
    await expect(login).rejects.toThrow('No browser')
    expect(h.server!.close).toHaveBeenCalled()
  })

  test('rejected or incomplete token responses are not stored', async () => {
    fetch.mockResolvedValueOnce(new Response(null, { status: 400 }))
    let flow = await begin()
    respond({ code: 'c', state: flow.state, ...issuer() })
    await expect(flow.login).rejects.toThrow('Reconnect your account')

    fetch.mockResolvedValueOnce(Response.json({ access_token: 'a' }))
    flow = await begin()
    respond({ code: 'c', state: flow.state, ...issuer() })
    await expect(flow.login).rejects.toThrow('Invalid token response')
    expect(h.files.size).toBe(0)
    expect(oauth.list().servers).toEqual([])
  })

  test('a newer sign-in wins over one still waiting for the browser', async () => {
    const first = await begin(INSTANCE, 'Work')
    await signIn(OTHER, 'Home')
    respond({ code: 'c', state: first.state, ...issuer() }, '/callback', first.server)
    await expect(first.login).rejects.toThrow('Sign-in replaced')
    expect(oauth.list().servers).toEqual([{ origin: OTHER, name: 'Home' }])
  })

  test('signing in again replaces that server’s sign-in and name and keeps its place', async () => {
    await signIn(INSTANCE, 'Work')
    await signIn(OTHER, 'Home')
    fetch.mockImplementationOnce(async () => tokens('access-9', 'refresh-9'))
    await signIn(INSTANCE, 'Office')
    expect(stored().servers).toEqual([
      { origin: INSTANCE, refresh: 'refresh-9', name: 'Office' },
      { origin: OTHER, refresh: 'refresh-1', name: 'Home' },
    ])
  })

  test('adding a server leaves the active one working', async () => {
    await signIn(INSTANCE, 'Work')
    await oauth.use(INSTANCE)
    const epoch = oauth.sessionEpoch()
    const flow = await begin(OTHER, 'Home')
    fetch.mockImplementation(async (url: string) =>
      url.endsWith('/oauth2/token') ? tokens('access-other') : new Response('ok'),
    )
    await oauth.authorized('/api/v1/items')
    respond({ code: 'c', state: flow.state, ...issuer(OTHER) })
    await flow.login
    await oauth.authorized('/api/v1/items')
    expect(oauth.sessionEpoch()).toBe(epoch)
    expect(oauth.origin).toBe(INSTANCE)
    const calls = fetch.mock.calls.filter(([url]) => String(url).includes('/api/v1/'))
    expect(calls.map(([url, init]) => [url, (init.headers as Headers).get('authorization')])).toEqual([
      [INSTANCE + '/api/v1/items', 'Bearer access-1'],
      [INSTANCE + '/api/v1/items', 'Bearer access-1'],
    ])
  })
})

describe('restore', () => {
  test('reads the servers and the active one from the encrypted file', async () => {
    seed(OTHER, [
      { origin: INSTANCE, refresh: 'r1', name: 'Work' },
      { origin: OTHER, refresh: 'r2', name: ' Home ' },
    ])
    await oauth.restore()
    expect(oauth.origin).toBe(OTHER)
    expect(oauth.list()).toEqual({
      active: OTHER,
      servers: [
        { origin: INSTANCE, name: 'Work' },
        { origin: OTHER, name: 'Home' },
      ],
    })
  })

  test('falls back to the first server and skips unusable entries', async () => {
    h.files.set(
      SERVERS,
      encrypt({
        v: 2,
        active: 'https://gone.example',
        servers: [
          null,
          { origin: INSTANCE },
          { origin: OTHER, refresh: 'r2', name: 42 },
          { origin: OTHER, refresh: 'dup', name: 'Dup' },
        ],
      }),
    )
    await oauth.restore()
    expect(oauth.origin).toBe(OTHER)
    expect(oauth.list().servers).toEqual([{ origin: OTHER }])
  })

  test('an unreadable file means signed out', async () => {
    h.files.set(SERVERS, Buffer.from('garbage'))
    await oauth.restore()
    expect(oauth.origin).toBe('')
    expect(oauth.list().servers).toEqual([])
  })

  test('moves the old single sign-in into the new file, unnamed, and deletes the old file', async () => {
    h.files.set(LEGACY, encrypt([INSTANCE, 'refresh-0']))
    await oauth.restore()
    expect(oauth.origin).toBe(INSTANCE)
    expect(oauth.list()).toEqual({ active: INSTANCE, servers: [{ origin: INSTANCE }] })
    expect(stored()).toEqual({
      v: 2,
      active: INSTANCE,
      servers: [{ origin: INSTANCE, refresh: 'refresh-0' }],
    })
    expect(h.files.has(LEGACY)).toBe(false)
    // Then it gets a name like any other server.
    await oauth.renameServer(INSTANCE, 'Work')
    expect(stored().servers[0].name).toBe('Work')
  })

  test('if the new file cannot be written, the old sign-in still works and is kept', async () => {
    h.files.set(LEGACY, encrypt([INSTANCE, 'refresh-0']))
    h.onWrite = () => {
      throw Error('disk full')
    }
    await oauth.restore()
    expect(oauth.origin).toBe(INSTANCE)
    expect(h.files.has(LEGACY)).toBe(true)
    expect(h.files.has(SERVERS)).toBe(false)
  })

  test('an unreadable old file means signed out', async () => {
    h.files.set(LEGACY, Buffer.from('garbage'))
    await oauth.restore()
    expect(oauth.origin).toBe('')
    h.files.set(LEGACY, encrypt(['https://drive.example', 7]))
    await oauth.restore()
    expect(oauth.origin).toBe('')
  })
})

describe('switching, renaming and signing out', () => {
  beforeEach(async () => {
    await signIn(INSTANCE, 'Work')
    await signIn(OTHER, 'Home')
  })

  test('use makes a signed-in server active, saves it and starts a new session epoch', async () => {
    const epoch = oauth.sessionEpoch()
    await oauth.use(INSTANCE)
    expect(oauth.origin).toBe(INSTANCE)
    expect(oauth.sessionEpoch()).toBe(epoch + 1)
    expect(stored().active).toBe(INSTANCE)
    await oauth.use(INSTANCE)
    expect(oauth.sessionEpoch()).toBe(epoch + 1)
    await oauth.use(OTHER)
    expect(stored().active).toBe(OTHER)
    await expect(oauth.use('https://unknown.example')).rejects.toThrow('Not signed in to that server')
    expect(oauth.origin).toBe(OTHER)
  })

  test('renaming checks the name like signing in does', async () => {
    await oauth.renameServer(OTHER, ' Garage ')
    expect(stored().servers[1].name).toBe('Garage')
    await expect(oauth.renameServer(OTHER, 'WORK')).rejects.toThrow('already have a server named WORK')
    await expect(oauth.renameServer(OTHER, '')).rejects.toThrow('Name this server')
    await expect(oauth.renameServer('https://unknown.example', 'X')).rejects.toThrow(
      'Not signed in to that server',
    )
    await oauth.renameServer(OTHER, 'garage')
    expect(oauth.list().servers[1].name).toBe('garage')
  })

  test('signing out of another server leaves the active one alone', async () => {
    await oauth.use(INSTANCE)
    const epoch = oauth.sessionEpoch()
    await oauth.logout(OTHER)
    expect(oauth.origin).toBe(INSTANCE)
    expect(oauth.sessionEpoch()).toBe(epoch)
    expect(stored().servers.map((s: { origin: string }) => s.origin)).toEqual([INSTANCE])
  })

  test('signing out of the active server leaves none active; the last sign-out deletes the file', async () => {
    await oauth.use(INSTANCE)
    const epoch = oauth.sessionEpoch()
    await oauth.logout()
    expect(oauth.sessionEpoch()).toBe(epoch + 1)
    expect(oauth.origin).toBe('')
    expect(stored()).toMatchObject({ active: '', servers: [{ origin: OTHER }] })
    await expect(oauth.authorized('/api/v1/items')).rejects.toThrow('Connection required')
    await oauth.logout(OTHER)
    expect(h.files.has(SERVERS)).toBe(false)
  })
})

describe('authorized', () => {
  async function active(url = INSTANCE) {
    await signIn(url)
    await oauth.use(url)
    fetch.mockClear()
    fetch.mockImplementation(async () => new Response('ok'))
  }

  test('only API and live-editing routes of the active server are reachable', async () => {
    await expect(oauth.authorized('/api/v1/items')).rejects.toThrow('Connection required')
    await signIn()
    // Signed in but not active.
    await expect(oauth.authorized('/api/v1/items')).rejects.toThrow('Connection required')
    await oauth.use(INSTANCE)
    fetch.mockClear()
    for (const path of ['/api/auth/sign-out', '/other', 'https://evil.example/api/v1/x'])
      await expect(oauth.authorized(path)).rejects.toThrow('Connection required')
    expect(fetch).not.toHaveBeenCalled()
  })

  test('adds the bearer token, drops cookies and origin, and refuses redirects', async () => {
    await active()
    await oauth.authorized('/api/collab/rooms/x/updates', {
      method: 'POST',
      body: '{}',
      headers: { cookie: 'session=1', origin: 'drive://app', accept: 'application/json' },
    })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe(INSTANCE + '/api/collab/rooms/x/updates')
    expect(init).toMatchObject({ method: 'POST', body: '{}', redirect: 'error' })
    const headers = init.headers as Headers
    expect(headers.get('authorization')).toBe('Bearer access-1')
    expect(headers.get('x-devdrive')).toBe('1')
    expect(headers.get('accept')).toBe('application/json')
    expect(headers.get('cookie')).toBeNull()
    expect(headers.get('origin')).toBeNull()
  })

  test('each server is called with its own token', async () => {
    fetch.mockImplementationOnce(async () => tokens('access-a'))
    await signIn(INSTANCE, 'Work')
    fetch.mockImplementationOnce(async () => tokens('access-b'))
    await signIn(OTHER, 'Home')
    fetch.mockClear()
    fetch.mockImplementation(async () => new Response('ok'))
    await oauth.use(INSTANCE)
    await oauth.authorized('/api/v1/items')
    await oauth.use(OTHER)
    await oauth.authorized('/api/v1/items')
    await oauth.use(INSTANCE)
    await oauth.authorized('/api/v1/items')
    expect(
      fetch.mock.calls.map(([url, init]) => [url, (init.headers as Headers).get('authorization')]),
    ).toEqual([
      [INSTANCE + '/api/v1/items', 'Bearer access-a'],
      [OTHER + '/api/v1/items', 'Bearer access-b'],
      [INSTANCE + '/api/v1/items', 'Bearer access-a'],
    ])
  })

  test('refreshes an expiring token once for concurrent requests and keeps the new refresh token', async () => {
    seed(INSTANCE, [{ origin: INSTANCE, refresh: 'refresh-0', name: 'Work' }])
    await oauth.restore()
    fetch.mockImplementation(async (url: string) =>
      url.endsWith('/oauth2/token') ? tokens('access-2', 'refresh-2') : new Response('ok'),
    )
    await Promise.all([oauth.authorized('/api/v1/a'), oauth.authorized('/api/v1/b')])
    const refreshes = fetch.mock.calls.filter(([url]) => String(url).endsWith('/oauth2/token'))
    expect(refreshes).toHaveLength(1)
    expect(Object.fromEntries(refreshes[0][1].body)).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-0',
    })
    const calls = fetch.mock.calls.filter(([url]) => String(url).includes('/api/v1/'))
    expect(calls.map(([, init]) => (init.headers as Headers).get('authorization'))).toEqual([
      'Bearer access-2',
      'Bearer access-2',
    ])
    expect(stored().servers).toEqual([{ origin: INSTANCE, refresh: 'refresh-2', name: 'Work' }])
  })

  test('tokens close to expiry are refreshed before use', async () => {
    fetch.mockImplementationOnce(async () => tokens('short', 'refresh-1', 30))
    await signIn()
    await oauth.use(INSTANCE)
    fetch.mockImplementation(async (url: string) =>
      url.endsWith('/oauth2/token') ? tokens('fresh') : new Response('ok'),
    )
    await oauth.authorized('/api/v1/items')
    expect((fetch.mock.calls.at(-1)![1].headers as Headers).get('authorization')).toBe('Bearer fresh')
  })

  test('a refresh token renewed during a switch is kept, but the old request is not sent', async () => {
    seed(INSTANCE, [
      { origin: INSTANCE, refresh: 'refresh-0', name: 'Work' },
      { origin: OTHER, refresh: 'other-0', name: 'Home' },
    ])
    await oauth.restore()
    const token = held()
    fetch.mockImplementation(async (url: string) =>
      url.endsWith('/oauth2/token') ? token.response() : new Response('ok'),
    )
    const request = oauth.authorized('/api/v1/items')
    await settle()
    await oauth.use(OTHER)
    token.release()
    await expect(request).rejects.toThrow('Session changed')
    await settle()
    expect(stored().servers[0]).toEqual({ origin: INSTANCE, refresh: 'refresh-2', name: 'Work' })
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/api/v1/'))).toBe(false)
    // Switching back uses the renewed token without refreshing again.
    await oauth.use(INSTANCE)
    fetch.mockClear()
    await oauth.authorized('/api/v1/items')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([INSTANCE + '/api/v1/items'])
  })

  test('a server signed out during its refresh does not get the new token back', async () => {
    seed(INSTANCE, [{ origin: INSTANCE, refresh: 'refresh-0', name: 'Work' }])
    await oauth.restore()
    const token = held()
    fetch.mockImplementation(async (url: string) =>
      url.endsWith('/oauth2/token') ? token.response() : new Response('ok'),
    )
    const request = oauth.authorized('/api/v1/items')
    await settle()
    await oauth.logout()
    token.release()
    await expect(request).rejects.toThrow('Session changed')
    expect(h.files.has(SERVERS)).toBe(false)
  })

  test('a request whose session ended while the refresh was being saved is not sent', async () => {
    seed(INSTANCE, [{ origin: INSTANCE, refresh: 'r', name: 'Work' }])
    await oauth.restore()
    h.onRename = () => {
      h.onRename = undefined
      void oauth.logout()
    }
    await expect(oauth.authorized('/api/v1/items')).rejects.toThrow('Session changed')
    expect(fetch.mock.calls.every(([url]) => String(url).endsWith('/oauth2/token'))).toBe(true)
  })
})
