// @vitest-environment node
// Desktop sign-in: OAuth authorization code with PKCE through a loopback listener on 127.0.0.1,
// encrypted refresh-token storage and authorized API calls. The loopback server, the system browser,
// the credential store, the disk and the instance are all fakes.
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
const CREDENTIALS = '/home/userData/credentials'
const INSTANCE = 'https://drive.example'

let oauth: typeof import('./oauth')
let fetch: ReturnType<typeof vi.fn>
const tokens = (access = 'access-1', refresh = 'refresh-1', expires_in = 3600) =>
  Response.json({ access_token: access, refresh_token: refresh, expires_in })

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
async function begin(input = INSTANCE + '/some/page') {
  const login = oauth.login(input)
  login.catch(() => {})
  await settle()
  const authorize = new URL(openExternal.mock.calls.at(-1)![0])
  return { login, authorize, state: authorize.searchParams.get('state')! }
}
function respond(query: Record<string, string>, path = '/callback') {
  const res: Res = { end: vi.fn(), writeHead: vi.fn(() => res) }
  h.server!.handler({ url: path + '?' + new URLSearchParams(query) }, res)
  return res
}
const issuer = { iss: INSTANCE + '/api/auth' }

describe('login', () => {
  test('opens the authorize page with PKCE on a loopback redirect and stores the account', async () => {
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

    const res = respond({ code: 'the-code', state, ...issuer })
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
    expect(oauth.origin).toBe(INSTANCE)
    expect(h.files.get(CREDENTIALS)!.toString()).toBe('enc:' + JSON.stringify([INSTANCE, 'refresh-1']))
    expect(h.files.has(CREDENTIALS + '.tmp')).toBe(false)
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
    await expect(oauth.login('http://drive.example')).rejects.toThrow('Use HTTPS')
    await expect(oauth.login('ftp://localhost')).rejects.toThrow('Use HTTPS')
    expect(h.server).toBeUndefined()
    const local = await begin('http://localhost:3100')
    expect(local.authorize.origin).toBe('http://localhost:3100')
    const loopback = await begin('http://127.0.0.1:3100')
    expect(loopback.authorize.origin).toBe('http://127.0.0.1:3100')
  })

  test('needs an unlocked credential store', async () => {
    h.encryption = false
    await expect(oauth.login(INSTANCE)).rejects.toThrow('Unlock the system credential store')
    expect(h.server).toBeUndefined()
  })

  test('responses with the wrong issuer, path or state are refused and the sign-in keeps waiting', async () => {
    const { login, state } = await begin()
    const bad = [
      respond({ code: 'c', state, iss: 'https://evil.example/api/auth' }),
      respond({ code: 'c', state }),
      respond({ code: 'c', state: 'forged', ...issuer }),
      respond({ code: 'c', state, ...issuer }, '/other'),
      respond({ state, ...issuer }),
      respond({ error: 'access_denied', state: 'forged', ...issuer }),
    ]
    for (const res of bad) {
      expect(res.writeHead).toHaveBeenCalledWith(400)
      expect(res.end).toHaveBeenCalledWith('Invalid authorization response')
    }
    expect(h.server!.close).not.toHaveBeenCalled()
    respond({ code: 'good', state, ...issuer })
    await login
    expect(Object.fromEntries(fetch.mock.calls[0][1].body).code).toBe('good')
  })

  test('the user can cancel in the browser', async () => {
    const { login, state } = await begin()
    const res = respond({ error: 'access_denied', state, ...issuer })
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
    const login = oauth.login(INSTANCE)
    await expect(login).rejects.toThrow('No browser')
    expect(h.server!.close).toHaveBeenCalled()
  })

  test('rejected or incomplete token responses are not stored', async () => {
    fetch.mockResolvedValueOnce(new Response(null, { status: 400 }))
    let flow = await begin()
    respond({ code: 'c', state: flow.state, ...issuer })
    await expect(flow.login).rejects.toThrow('Reconnect your account')

    fetch.mockResolvedValueOnce(Response.json({ access_token: 'a' }))
    flow = await begin()
    respond({ code: 'c', state: flow.state, ...issuer })
    await expect(flow.login).rejects.toThrow('Invalid token response')
    expect(h.files.size).toBe(0)
    expect(oauth.origin).toBe('')
  })

  test('a sign-out while the token is being saved wins', async () => {
    h.onWrite = () => oauth.logout()
    const flow = await begin()
    respond({ code: 'c', state: flow.state, ...issuer })
    await expect(flow.login).rejects.toThrow('Session changed')
    expect(h.files.has(CREDENTIALS)).toBe(false)
    expect(oauth.origin).toBe('')
  })
})

describe('restore and logout', () => {
  test('restore reads the instance from the encrypted credentials', async () => {
    h.files.set(CREDENTIALS, Buffer.from('enc:' + JSON.stringify([INSTANCE, 'r'])))
    await oauth.restore()
    expect(oauth.origin).toBe(INSTANCE)
    h.files.set(CREDENTIALS, Buffer.from('garbage'))
    await oauth.restore()
    expect(oauth.origin).toBe('')
  })

  test('logout forgets the account and starts a new session epoch', async () => {
    const flow = await begin()
    respond({ code: 'c', state: flow.state, ...issuer })
    await flow.login
    const epoch = oauth.sessionEpoch()
    await oauth.logout()
    expect(oauth.sessionEpoch()).toBe(epoch + 1)
    expect(oauth.origin).toBe('')
    expect(h.files.has(CREDENTIALS)).toBe(false)
    await expect(oauth.authorized('/api/v1/items')).rejects.toThrow('Connection required')
  })
})

describe('authorized', () => {
  async function signIn() {
    const flow = await begin()
    respond({ code: 'c', state: flow.state, ...issuer })
    await flow.login
    fetch.mockClear()
    fetch.mockImplementation(async () => new Response('ok'))
  }

  test('only API and live-editing routes of the signed-in instance are reachable', async () => {
    await expect(oauth.authorized('/api/v1/items')).rejects.toThrow('Connection required')
    await signIn()
    for (const path of ['/api/auth/sign-out', '/other', 'https://evil.example/api/v1/x'])
      await expect(oauth.authorized(path)).rejects.toThrow('Connection required')
    expect(fetch).not.toHaveBeenCalled()
  })

  test('adds the bearer token, drops cookies and origin, and refuses redirects', async () => {
    await signIn()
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

  test('refreshes an expiring token once for concurrent requests', async () => {
    h.files.set(CREDENTIALS, Buffer.from('enc:' + JSON.stringify([INSTANCE, 'refresh-0'])))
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
    expect(h.files.get(CREDENTIALS)!.toString()).toContain('refresh-2')
  })

  test('tokens close to expiry are refreshed before use', async () => {
    fetch.mockImplementationOnce(async () => tokens('short', 'refresh-1', 30))
    const flow = await begin()
    respond({ code: 'c', state: flow.state, ...issuer })
    await flow.login
    fetch.mockImplementation(async (url: string) =>
      url.endsWith('/oauth2/token') ? tokens('fresh') : new Response('ok'),
    )
    await oauth.authorized('/api/v1/items')
    expect((fetch.mock.calls.at(-1)![1].headers as Headers).get('authorization')).toBe('Bearer fresh')
  })

  test('refuses stored credentials for a different instance', async () => {
    h.files.set(CREDENTIALS, Buffer.from('enc:' + JSON.stringify([INSTANCE, 'r'])))
    await oauth.restore()
    h.files.set(CREDENTIALS, Buffer.from('enc:' + JSON.stringify(['https://other.example', 'r'])))
    await expect(oauth.authorized('/api/v1/items')).rejects.toThrow('Instance changed')
    expect(fetch).not.toHaveBeenCalled()
  })

  test('a request whose session ended during the refresh is not sent', async () => {
    h.files.set(CREDENTIALS, Buffer.from('enc:' + JSON.stringify([INSTANCE, 'r'])))
    await oauth.restore()
    h.onRename = async () => {
      h.onRename = undefined
      await oauth.logout()
    }
    await expect(oauth.authorized('/api/v1/items')).rejects.toThrow('Session changed')
    expect(fetch.mock.calls.every(([url]) => String(url).endsWith('/oauth2/token'))).toBe(true)
  })
})
