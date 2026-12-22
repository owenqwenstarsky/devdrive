// @vitest-environment node
// The Electron main process, driven entirely through a fake `electron` module: the drive:// protocol
// (API proxy and bundled assets), IPC (caller checks, sign-in, sync confirmation, the offline editor
// cache), window and navigation security, downloads through the authenticated proxy, the tray and the
// periodic sync. Files live in an in-memory map; nothing touches the disk or the network.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { MIN_SERVER } from '../../../packages/contracts/src/version'
import { siteHeaders } from '../../../packages/sites/src/headers'
import { PREVIEW_PAGE, PREVIEW_PATH } from '../../../packages/sites/src/preview'

type Handler = (...args: any[]) => any
type Contents = ReturnType<typeof makeContents>

const h = vi.hoisted(() => ({
  files: new Map<string, string>(),
  sizes: new Map<string, number>(),
  modes: new Map<string, number>(),
  failWrite: false,
  origin: '',
  servers: [] as { origin: string; name?: string }[],
  syncing: false,
  ready: undefined as undefined | ((...args: unknown[]) => unknown),
  appEvents: {} as Record<string, (...args: any[]) => any>,
  schemes: [] as unknown[],
  protocol: undefined as undefined | ((req: Request) => Promise<Response>),
  ipc: {} as Record<string, (...args: any[]) => any>,
  windows: [] as any[],
  trays: [] as any[],
  menus: [] as any[],
  notifications: [] as any[],
  interval: undefined as undefined | (() => Promise<void>),
  fromWebContents: null as unknown,
  makeContents: undefined as unknown as () => any,
  packaged: false,
  installed: vi.fn(async () => true),
  steps: {
    cleanup: vi.fn(async () => {}),
    writable: vi.fn(async () => true),
    prepare: vi.fn(async (_m: unknown, progress: (f: number) => void) => {
      progress(0.5)
      return '/updates/0.1.60/unpacked/DevDrive.app'
    }),
    install: vi.fn(),
  },
}))

function makeContents() {
  const handlers: Record<string, Handler> = {}
  const session = {
    handlers: {} as Record<string, Handler>,
    setPermissionRequestHandler: vi.fn((fn: Handler) => (session.handlers.request = fn)),
    setPermissionCheckHandler: vi.fn((fn: Handler) => (session.handlers.check = fn)),
    on: vi.fn((event: string, fn: Handler) => (session.handlers[event] = fn)),
    addWordToSpellCheckerDictionary: vi.fn(),
  }
  return {
    handlers,
    session,
    mainFrame: { url: 'drive://app/' },
    on: vi.fn((event: string, fn: Handler) => (handlers[event] = fn)),
    setWindowOpenHandler: vi.fn((fn: Handler) => (handlers.open = fn)),
    loadURL: vi.fn(async () => {}),
    replaceMisspelling: vi.fn(),
    send: vi.fn(),
  }
}
h.makeContents = makeContents

vi.mock('electron', () => {
  class BrowserWindow {
    static fromWebContents = vi.fn(() => h.fromWebContents)
    handlers: Record<string, Handler> = {}
    webContents = h.makeContents()
    hide = vi.fn()
    show = vi.fn()
    focus = vi.fn()
    restore = vi.fn()
    isMinimized = vi.fn(() => false)
    isDestroyed = vi.fn(() => false)
    setProgressBar = vi.fn()
    loadURL = vi.fn(async () => {})
    constructor(public options: unknown) {
      h.windows.push(this)
    }
    on(event: string, fn: Handler) {
      this.handlers[event] = fn
    }
  }
  class Tray {
    setToolTip = vi.fn()
    setContextMenu = vi.fn()
    handlers: Record<string, Handler> = {}
    on(event: string, fn: Handler) {
      this.handlers[event] = fn
    }
    constructor(public icon: unknown) {
      h.trays.push(this)
    }
  }
  class Notification {
    show = vi.fn()
    constructor(public options: unknown) {
      h.notifications.push(this)
    }
  }
  return {
    app: {
      whenReady: () => ({ then: (fn: Handler) => void (h.ready = fn) }),
      on: (event: string, fn: Handler) => void (h.appEvents[event] = fn),
      getPath: (name: string) => '/home/' + name,
      getVersion: () => '0.1.57',
      get isPackaged() {
        return h.packaged
      },
      quit: vi.fn(),
      requestSingleInstanceLock: vi.fn(() => true),
      setAppUserModelId: vi.fn(),
    },
    BrowserWindow,
    Tray,
    Notification,
    ipcMain: { handle: (channel: string, fn: Handler) => void (h.ipc[channel] = fn) },
    protocol: {
      registerSchemesAsPrivileged: (schemes: unknown[]) => void h.schemes.push(...schemes),
      handle: (_scheme: string, fn: (req: Request) => Promise<Response>) => void (h.protocol = fn),
    },
    net: { fetch: vi.fn(async (url: string) => new Response('asset ' + url)) },
    Menu: {
      buildFromTemplate: vi.fn((template: unknown[]) => {
        const menu = { template, popup: vi.fn() }
        h.menus.push(menu)
        return menu
      }),
    },
    nativeImage: {
      createFromPath: (path: string) => ({
        resize: (size: unknown) => ({ path, size }),
        crop: (area: unknown) => ({ resize: (size: unknown) => ({ path, area, size }) }),
      }),
    },
    dialog: {
      showMessageBox: vi.fn(async () => ({ response: 1 })),
      showMessageBoxSync: vi.fn(() => 1),
      showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: '/home/downloads/out.txt' })),
    },
    shell: { openExternal: vi.fn(async () => {}) },
    clipboard: { writeText: vi.fn() },
  }
})

// Signed-in servers as a small fake; the real list, tokens and file are tested in oauth.test.ts.
vi.mock('./oauth', () => ({
  get origin() {
    return h.origin
  },
  authorized: vi.fn(),
  login: vi.fn(async (url: string) => url),
  logout: vi.fn(async (target?: string) => {
    const gone = target ?? h.origin
    h.servers = h.servers.filter((s) => s.origin !== gone)
    if (gone === h.origin) h.origin = ''
  }),
  restore: vi.fn(async () => {}),
  list: vi.fn(() => ({ active: h.origin, servers: h.servers })),
  use: vi.fn(async (target: string) => void (h.origin = target)),
  renameServer: vi.fn(async () => {}),
}))
// The real update state machine, with the download, unpack and install steps replaced.
vi.mock('./updater', async (original) => ({
  ...(await original<typeof import('./updater')>()),
  systemSteps: () => h.steps,
}))
vi.mock('./updaterWindows', async (original) => ({
  ...(await original<typeof import('./updaterWindows')>()),
  windowsSteps: () => ({ ...h.steps, installed: h.installed }),
}))
vi.mock('./filesystem', () => ({
  sync: vi.fn(),
  syncing: () => h.syncing,
  unwatch: vi.fn(),
}))
// Settings → Agents: the steps themselves are tested in agents.test.ts.
const agentsMock = vi.hoisted(() => ({ deps: undefined as any, act: vi.fn() }))
vi.mock('./agents', () => ({
  systemAgents: () => ({ fake: 'system' }),
  createAgents: (deps: unknown) => {
    agentsMock.deps = deps
    return { act: agentsMock.act }
  },
}))

const missing = (path: string) => Object.assign(Error('ENOENT: ' + path), { code: 'ENOENT' })
vi.mock('node:fs/promises', () => ({
  readFile: async (path: string) => {
    if (!h.files.has(path)) throw missing(path)
    return h.files.get(path)
  },
  writeFile: async (path: string, data: string, options: { mode: number }) => {
    h.files.set(path, data)
    h.modes.set(path, options.mode)
  },
  rename: async (from: string, to: string) => {
    if (!h.files.has(from)) throw missing(from)
    h.files.set(to, h.files.get(from)!)
    h.files.delete(from)
  },
  rm: async (path: string, options?: { recursive?: boolean }) => {
    for (const key of [...h.files.keys()])
      if (key === path || (options?.recursive && key.startsWith(path + '/'))) h.files.delete(key)
  },
  mkdir: async (path: string, options: { mode: number }) => void h.modes.set(path, options.mode),
  readdir: async (dir: string) => {
    const names = [...h.files.keys()]
      .filter((key) => key.startsWith(dir + '/'))
      .map((key) => key.slice(dir.length + 1))
    if (!names.length) throw missing(dir)
    return names
  },
  stat: async (path: string) => {
    if (!h.files.has(path)) throw missing(path)
    return { size: h.sizes.get(path) ?? Buffer.byteLength(h.files.get(path)!) }
  },
}))
vi.mock('node:fs', async () => {
  const { Writable } = await import('node:stream')
  return {
    createWriteStream: (path: string) => {
      const chunks: Buffer[] = []
      return new Writable({
        write(chunk: Buffer, _encoding, done) {
          if (h.failWrite) return done(Error('disk full'))
          chunks.push(chunk)
          done()
        },
        final(done) {
          h.files.set(path, Buffer.concat(chunks).toString())
          done()
        },
      })
    },
  }
})

const electron = await import('electron')
const oauth = await import('./oauth')
const filesystem = await import('./filesystem')
const dialog = vi.mocked(electron.dialog)
const authorized = vi.mocked(oauth.authorized)

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
}

let main: typeof import('./main')
let win: any
let contents: Contents

async function boot() {
  vi.resetModules()
  h.ready = undefined
  h.appEvents = {}
  h.schemes = []
  h.protocol = undefined
  h.ipc = {}
  h.windows = []
  h.trays = []
  h.menus = []
  h.notifications = []
  main = await import('./main')
  expect(h.ready).toBe(main.ready)
  await h.ready!()
  win = h.windows[0]
  contents = win.webContents
}

beforeEach(async () => {
  vi.clearAllMocks()
  h.files.clear()
  h.sizes.clear()
  h.modes.clear()
  h.failWrite = false
  h.origin = 'https://drive.example'
  h.servers = [
    { origin: 'https://drive.example', name: 'Work' },
    { origin: 'https://other.example', name: 'Home' },
  ]
  h.syncing = false
  h.fromWebContents = null
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => Promise<void>) => {
    h.interval = fn
    return 0
  }) as unknown as typeof setInterval)
  await boot()
})
afterEach(() => vi.restoreAllMocks())

describe('startup', () => {
  test('registers the privileged drive scheme before the app is ready', () => {
    expect(h.schemes).toEqual([
      {
        scheme: 'drive',
        privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
      },
    ])
    expect(h.appEvents['before-quit']).toBeTypeOf('function')
  })

  test('restores the session and opens a sandboxed main window at drive://app', () => {
    expect(oauth.restore).toHaveBeenCalledTimes(1)
    expect(win.options).toMatchObject({
      width: 1380,
      height: 920,
      // The app draws its own title bar; macOS keeps the traffic lights, centred in it.
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 16, y: 15 },
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        plugins: true,
        preload: expect.stringMatching(/preload\.cjs$/),
      },
    })
    expect(win.loadURL).toHaveBeenCalledWith('drive://app/')
  })

  test('the tray opens and quits the app; activating shows the window', () => {
    const [tray] = h.trays
    expect(tray.icon).toMatchObject({ size: { width: 22, height: 16 } })
    expect(tray.setToolTip).toHaveBeenCalledWith('DevDrive')
    const [open, , version, update, , quit] = h.menus[0].template
    expect(open.label).toBe('Open DevDrive')
    expect(version).toMatchObject({ label: 'DevDrive 0.1.57', enabled: false })
    expect(update).toMatchObject({ label: 'Check for Updates…', enabled: true })
    expect(quit.label).toBe('Quit')
    open.click()
    expect(win.show).toHaveBeenCalledTimes(1)
    quit.click()
    expect(electron.app.quit).toHaveBeenCalled()
    h.appEvents.activate()
    expect(win.show).toHaveBeenCalledTimes(2)
  })

  test('tells the page when the window enters or leaves full screen', () => {
    win.webContents.send.mockClear()
    win.handlers['enter-full-screen']()
    win.handlers['leave-full-screen']()
    expect(win.webContents.send.mock.calls).toEqual([
      ['window', { fullScreen: true }],
      ['window', { fullScreen: false }],
    ])
  })

  test('closing hides the window until the app quits', () => {
    const close = { preventDefault: vi.fn() }
    win.handlers.close(close)
    expect(close.preventDefault).toHaveBeenCalled()
    expect(win.hide).toHaveBeenCalled()
    h.appEvents['before-quit']()
    const quit = { preventDefault: vi.fn() }
    win.handlers.close(quit)
    expect(quit.preventDefault).not.toHaveBeenCalled()
    expect(win.hide).toHaveBeenCalledTimes(1)
  })
})

describe('drive:// protocol', () => {
  const request = (path: string, init?: RequestInit) =>
    h.protocol!(new Request('drive://app' + path, init))

  test('only the app host is served', async () => {
    const res = await h.protocol!(new Request('drive://other/index.html'))
    expect(res.status).toBe(403)
  })

  test('API calls need a signed-in instance', async () => {
    h.origin = ''
    const res = await request('/api/v1/items')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Sign in' })
    expect(authorized).not.toHaveBeenCalled()
  })

  test('API calls are proxied with forwarded headers, body and sanitized response headers', async () => {
    authorized.mockResolvedValue(
      new Response('{"ok":true}', {
        status: 201,
        headers: { 'content-type': 'application/json', 'set-cookie': 'a=b' },
      }),
    )
    const res = await request('/api/v1/items?x=1', {
      method: 'POST',
      body: '{"op":"create"}',
      headers: { 'content-type': 'application/json', cookie: 'secret', range: 'bytes=0-1' },
    })
    const [path, init] = authorized.mock.calls[0]
    expect(path).toBe('/api/v1/items?x=1')
    expect(init!.method).toBe('POST')
    expect(new TextDecoder().decode(init!.body as ArrayBuffer)).toBe('{"op":"create"}')
    const sent = init!.headers as Headers
    expect(sent.get('content-type')).toBe('application/json')
    expect(sent.get('range')).toBe('bytes=0-1')
    expect(sent.get('cookie')).toBeNull()
    expect(res.status).toBe(201)
    expect(await res.text()).toBe('{"ok":true}')
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  test('GET requests send no body and empty statuses pass through without one', async () => {
    authorized.mockResolvedValue(new Response(null, { status: 204 }))
    const res = await request('/api/collab/rooms/x/events')
    expect(authorized.mock.calls[0][1]!.body).toBeUndefined()
    expect(res.status).toBe(204)
    expect(res.body).toBeNull()
  })

  test('network failures look like fetch network errors; credential failures ask to reconnect', async () => {
    authorized.mockRejectedValueOnce(new TypeError('fetch failed'))
    expect((await request('/api/v1/items')).type).toBe('error')
    authorized.mockRejectedValueOnce(Error('Reconnect your account'))
    const res = await request('/api/v1/items')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Reconnect to your instance' })
  })

  test('other API routes are not available in the desktop app', async () => {
    for (const path of ['/api', '/api/auth/sign-out']) {
      const res = await request(path)
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: 'Not available in the desktop app' })
    }
    expect(authorized).not.toHaveBeenCalled()
  })

  test('the site preview page is served with a published site’s headers', async () => {
    const res = await request(PREVIEW_PATH)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(PREVIEW_PAGE)
    expect(Object.fromEntries(res.headers)).toEqual(siteHeaders())
    expect(electron.net.fetch).not.toHaveBeenCalled()
    expect(authorized).not.toHaveBeenCalled()
  })

  test('bundled assets are served from disk and every other path gets index.html', async () => {
    const fetch = vi.mocked(electron.net.fetch)
    await request('/renderer.js')
    expect(fetch.mock.calls[0][0]).toMatch(/^file:\/\/.*\/renderer\.js$/)
    await request('/repositories/abc')
    expect(fetch.mock.calls[1][0]).toMatch(/^file:\/\/.*\/index\.html$/)
    await request('/../../etc/passwd')
    expect(fetch.mock.calls[2][0]).toMatch(/^file:\/\/.*\/index\.html$/)
  })
})

describe('drive IPC', () => {
  const call = (...args: unknown[]) => h.ipc.drive({ senderFrame: contents.mainFrame }, ...args)

  test('rejects callers other than the main frame of the app', async () => {
    await expect(h.ipc.drive({ senderFrame: { url: 'drive://app/' } }, 'instance')).rejects.toThrow(
      'Invalid caller',
    )
    contents.mainFrame.url = 'https://evil.example/'
    await expect(call('instance')).rejects.toThrow('Invalid caller')
  })

  test('returns the signed-in instance', async () => {
    expect(await call('instance')).toBe('https://drive.example')
    expect(await call('unknown')).toBeUndefined()
  })

  /** The window loading a new page, as a reload or loadURL does once the old page lets go. */
  const loadPage = () => h.protocol!(new Request('drive://app/files'))

  test('lists the signed-in servers', async () => {
    expect(await call('servers')).toEqual({ active: 'https://drive.example', servers: h.servers })
  })

  test('connect signs in with a valid URL and name and brings the window forward', async () => {
    win.isMinimized.mockReturnValue(true)
    expect(await call('connect', 'https://drive.example', 'Work')).toBe('https://drive.example')
    expect(oauth.login).toHaveBeenCalledWith('https://drive.example', 'Work')
    expect(win.restore).toHaveBeenCalled()
    expect(win.show).toHaveBeenCalled()
    expect(win.focus).toHaveBeenCalled()
    // Signing in again to the server already shown changes nothing else.
    expect(contents.loadURL).not.toHaveBeenCalled()
    expect(oauth.use).not.toHaveBeenCalled()
    await expect(call('connect', 'not a url', 'Work')).rejects.toThrow()
    await expect(call('connect', 'https://drive.example')).rejects.toThrow()
    expect(oauth.login).toHaveBeenCalledTimes(1)
  })

  test('connect while signed out makes the new server active straight away', async () => {
    h.origin = ''
    await call('connect', 'https://other.example', 'Home')
    expect(oauth.use).toHaveBeenCalledWith('https://other.example')
    expect(h.origin).toBe('https://other.example')
    expect(contents.loadURL).not.toHaveBeenCalled()
  })

  test('connect while another server is shown moves the window once the page lets go', async () => {
    await call('connect', 'https://other.example', 'Home')
    expect(contents.loadURL).toHaveBeenCalledWith('drive://app/files')
    // The old page keeps its server until the new page is requested.
    expect(h.origin).toBe('https://drive.example')
    await loadPage()
    expect(oauth.use).toHaveBeenCalledWith('https://other.example')
    expect(h.origin).toBe('https://other.example')
    expect(filesystem.unwatch).toHaveBeenCalled()
  })

  test('switching applies when the next page loads, not before and not twice', async () => {
    await call('switch', 'https://other.example')
    expect(contents.loadURL).toHaveBeenCalledWith('drive://app/files')
    expect(oauth.use).not.toHaveBeenCalled()
    // Assets and API calls of the old page don't apply it.
    await h.protocol!(new Request('drive://app/renderer.js'))
    expect(oauth.use).not.toHaveBeenCalled()
    await loadPage()
    expect(oauth.use).toHaveBeenCalledTimes(1)
    expect(h.origin).toBe('https://other.example')
    expect(filesystem.unwatch).toHaveBeenCalledTimes(1)
    await loadPage()
    expect(oauth.use).toHaveBeenCalledTimes(1)
  })

  test('staying at the unsaved-changes question keeps the current server', async () => {
    await call('switch', 'https://other.example')
    dialog.showMessageBoxSync.mockReturnValueOnce(1)
    contents.handlers['will-prevent-unload']({ preventDefault: vi.fn() })
    await loadPage()
    expect(oauth.use).not.toHaveBeenCalled()
    expect(h.origin).toBe('https://drive.example')
    // Leaving lets the switch through.
    await call('switch', 'https://other.example')
    dialog.showMessageBoxSync.mockReturnValueOnce(0)
    contents.handlers['will-prevent-unload']({ preventDefault: vi.fn() })
    await loadPage()
    expect(h.origin).toBe('https://other.example')
  })

  test('switching needs a signed-in server and no running sync', async () => {
    await expect(call('switch', 'not a url')).rejects.toThrow()
    await expect(call('switch', 'https://unknown.example')).rejects.toThrow(
      'Not signed in to that server',
    )
    await call('switch', 'https://drive.example')
    h.syncing = true
    await expect(call('switch', 'https://other.example')).rejects.toThrow(
      'Wait for the current sync to complete',
    )
    expect(contents.loadURL).not.toHaveBeenCalled()
  })

  test('connect and logout wait for a running sync', async () => {
    h.syncing = true
    await expect(call('connect', 'https://other.example', 'Home')).rejects.toThrow(
      'Wait for the current sync to complete',
    )
    await expect(call('logout')).rejects.toThrow('Wait for the current sync to complete')
    expect(oauth.login).not.toHaveBeenCalled()
    expect(oauth.logout).not.toHaveBeenCalled()
  })

  test('renaming passes the server and name on and returns the list', async () => {
    expect(await call('rename', 'https://other.example', 'Garage')).toEqual({
      active: 'https://drive.example',
      servers: h.servers,
    })
    expect(oauth.renameServer).toHaveBeenCalledWith('https://other.example', 'Garage')
    await expect(call('rename', 'nope', 'Garage')).rejects.toThrow()
    await expect(call('rename', 'https://other.example', 3)).rejects.toThrow()
  })

  test('signing out of another server leaves the window and sync alone', async () => {
    h.syncing = true
    await call('logout', 'https://other.example')
    expect(oauth.logout).toHaveBeenCalledWith('https://other.example')
    expect(filesystem.unwatch).not.toHaveBeenCalled()
    expect(contents.loadURL).not.toHaveBeenCalled()
    expect(h.origin).toBe('https://drive.example')
    await expect(call('logout', 'not a url')).rejects.toThrow()
  })

  test('signing out of the shown server stops sync and moves to the next server', async () => {
    await call('logout')
    expect(filesystem.unwatch).toHaveBeenCalled()
    expect(oauth.logout).toHaveBeenCalledWith('https://drive.example')
    expect(contents.loadURL).toHaveBeenCalledWith('drive://app/files')
    await loadPage()
    expect(oauth.use).toHaveBeenLastCalledWith('https://other.example')
    expect(h.origin).toBe('https://other.example')
    // The last one leaves the Connect screen.
    await call('logout', 'https://other.example')
    await loadPage()
    expect(oauth.use).toHaveBeenLastCalledWith('')
    expect(h.origin).toBe('')
  })

  test('enabling sync for folders asks first and can be canceled', async () => {
    const folder = '00000000-0000-4000-8000-000000000001'
    dialog.showMessageBox.mockResolvedValueOnce({ response: 0 } as never)
    await expect(call('sync', [folder])).rejects.toThrow('Canceled')
    expect(filesystem.sync).not.toHaveBeenCalled()
    vi.mocked(filesystem.sync).mockResolvedValue({ status: 'Up to date' } as never)
    expect(await call('sync', [folder], true)).toEqual({ status: 'Up to date' })
    expect(filesystem.sync).toHaveBeenCalledWith([folder], true)
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(2)
  })

  test('sync without folders runs without asking and validates input', async () => {
    await call('sync', undefined, undefined)
    expect(dialog.showMessageBox).not.toHaveBeenCalled()
    expect(filesystem.sync).toHaveBeenCalledWith(undefined, undefined)
    await expect(call('sync', ['../etc'])).rejects.toThrow()
    await expect(call('sync', undefined, 'yes')).rejects.toThrow()
  })
})

describe('agents IPC', () => {
  const call = (...args: unknown[]) => h.ipc.drive({ senderFrame: contents.mainFrame }, ...args)

  test('passes a known step and tool to the agents module', async () => {
    agentsMock.act.mockResolvedValue({ url: null, tools: [] })
    expect(await call('agents', 'setup', 'codex')).toEqual({ url: null, tools: [] })
    expect(agentsMock.act).toHaveBeenCalledWith('setup', 'codex')
    await call('agents', 'status')
    expect(agentsMock.act).toHaveBeenLastCalledWith('status', undefined)
  })

  test('refuses unknown steps and tools', async () => {
    await expect(call('agents', 'install', 'codex')).rejects.toThrow()
    await expect(call('agents', 'setup', 'cursor')).rejects.toThrow()
    await expect(call('agents', 'setup', '--help')).rejects.toThrow()
    expect(agentsMock.act).not.toHaveBeenCalled()
  })

  test('uses the real system, the signed-in server and a native question', async () => {
    const { system, origin, fetch, confirm } = agentsMock.deps
    expect(system).toEqual({ fake: 'system' })
    expect(origin()).toBe('https://drive.example')
    h.origin = 'https://other.example'
    expect(origin()).toBe('https://other.example')
    const real = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'))
    await fetch('https://other.example/x', { method: 'GET' })
    expect(real).toHaveBeenCalledWith('https://other.example/x', { method: 'GET' })
    const q = { message: 'Set up Codex?', detail: 'Adds a server.', button: 'Set up' }
    dialog.showMessageBox.mockResolvedValueOnce({ response: 1 } as never)
    expect(await confirm(q)).toBe(true)
    expect(dialog.showMessageBox).toHaveBeenCalledWith(win, {
      type: 'question',
      message: 'Set up Codex?',
      detail: 'Adds a server.',
      buttons: ['Cancel', 'Set up'],
      defaultId: 1,
      cancelId: 0,
    })
    dialog.showMessageBox.mockResolvedValueOnce({ response: 0 } as never)
    expect(await confirm(q)).toBe(false)
  })
})

describe('offline editor cache IPC', () => {
  const ITEM = '0000000A-0000-4000-8000-000000000001'
  const OTHER = '00000000-0000-4000-8000-000000000002'
  const cache = (...args: unknown[]) =>
    h.ipc['editor-cache']({ senderFrame: contents.mainFrame }, ...args)
  const record = (session: string, extra = {}) => ({ session, updated: 5, ...extra })
  const itemFiles = () => [...h.files.keys()].filter((k) => k.startsWith('/home/userData/editor-cache/'))

  test('rejects other callers, signed-out use and invalid account or item ids', async () => {
    expect(() => h.ipc['editor-cache']({ senderFrame: {} }, 'get', 'acct', ITEM)).toThrow(
      'Invalid caller',
    )
    await expect(cache('get', '../acct', ITEM)).rejects.toThrow('Invalid account')
    await expect(cache('get', 'acct', '../../credentials')).rejects.toThrow('Invalid item')
    await expect(cache('bogus', 'acct', ITEM)).rejects.toThrow('Unknown operation')
    h.origin = ''
    await expect(cache('get', 'acct', ITEM)).rejects.toThrow('Sign in to use the offline cache')
  })

  test('put stores validated records privately per instance and account; get reads them back', async () => {
    expect(await cache('get', 'acct', ITEM)).toEqual([])
    await cache('put', 'acct', ITEM, record('s1', { body: 'x' }))
    await cache('put', 'acct', ITEM, record('s2'))
    await cache('put', 'acct', ITEM, record('s1', { body: 'y' }))
    expect(await cache('get', 'acct', ITEM)).toEqual([record('s2'), record('s1', { body: 'y' })])
    const [file] = itemFiles()
    expect(file).toMatch(/\/[0-9a-f]{32}\/[0-9a-f]{32}\/0000000a-0000-4000-8000-000000000001\.json$/)
    expect(h.modes.get(file + '.tmp')).toBe(0o600)
    expect([...h.files.keys()].some((k) => k.endsWith('.tmp'))).toBe(false)
    // Another account on the same instance sees nothing.
    expect(await cache('get', 'other', ITEM)).toEqual([])
    await expect(cache('put', 'acct', ITEM, { session: 's3' })).rejects.toThrow(
      'Invalid cache entry time',
    )
  })

  test('the account size limit counts the other items and refuses writes beyond it', async () => {
    await cache('put', 'acct', OTHER, record('s1'))
    const [other] = itemFiles()
    h.sizes.set(other, 200_000_000)
    await expect(cache('put', 'acct', ITEM, record('s1'))).rejects.toThrow('Offline cache is full')
    expect(itemFiles()).toEqual([other])
  })

  test('delete removes one session or the whole item', async () => {
    await cache('put', 'acct', ITEM, record('s1'))
    await cache('put', 'acct', ITEM, record('s2'))
    await expect(cache('delete', 'acct', ITEM, 'bad session!')).rejects.toThrow('Invalid editor session')
    await cache('delete', 'acct', ITEM, 's1')
    expect(await cache('get', 'acct', ITEM)).toEqual([record('s2')])
    await cache('delete', 'acct', ITEM, 's2')
    expect(itemFiles()).toEqual([])
    await cache('put', 'acct', ITEM, record('s3'))
    await cache('delete', 'acct', ITEM, null)
    expect(itemFiles()).toEqual([])
  })

  test('list summarizes cached items; clear removes the account', async () => {
    expect(await cache('list', 'acct')).toEqual([])
    await cache('put', 'acct', ITEM, record('s1', { updated: 3 }))
    await cache('put', 'acct', ITEM, record('s2', { updated: 9 }))
    await cache('put', 'acct', OTHER, record('s1'))
    const dir = itemFiles()[0].replace(/\/[^/]+$/, '')
    h.files.set(dir + '/notes.txt', 'ignored')
    h.files.set(dir + '/00000000-0000-4000-8000-000000000003.json', '[]')
    h.files.set(dir + '/00000000-0000-4000-8000-000000000004.json', '[{"session":"s","updated":"x"}]')
    const list = await cache('list', 'acct')
    expect(list).toHaveLength(3)
    expect(list).toContainEqual({
      item: ITEM.toLowerCase(),
      sessions: ['s1', 's2'],
      updated: 9,
      bytes: expect.any(Number),
    })
    expect(list).toContainEqual(
      expect.objectContaining({ item: '00000000-0000-4000-8000-000000000004', updated: 0 }),
    )
    await cache('clear', 'acct')
    expect(itemFiles()).toEqual([])
  })

  test('unreadable cache files are kept aside for recovery instead of being overwritten', async () => {
    await cache('put', 'acct', ITEM, record('s1'))
    const [file] = itemFiles()
    h.files.set(file, '{not json')
    expect(await cache('get', 'acct', ITEM)).toEqual([])
    expect(h.files.has(file)).toBe(false)
    expect([...h.files.keys()].some((k) => /\.\d+\.corrupt$/.test(k))).toBe(true)
    h.files.set(file, '{"session":"s1"}')
    expect(await cache('get', 'acct', ITEM)).toEqual([])
  })

  test('operations run one at a time and a failure does not block the queue', async () => {
    const results = await Promise.allSettled([
      cache('put', 'acct', ITEM, record('s1')),
      cache('put', 'acct', ITEM, 'not an object'),
      cache('put', 'acct', ITEM, record('s2')),
      cache('get', 'acct', ITEM),
    ])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled'])
    expect((results[3] as PromiseFulfilledResult<unknown>).value).toEqual([record('s1'), record('s2')])
  })
})

describe('window security', () => {
  const open = (url: string, frameName = '', target = contents) =>
    target.handlers.open({ url, frameName })

  test('only the presenter popup may open, with the same sandbox', () => {
    expect(open('about:blank', 'devdrive-presenter')).toEqual({
      action: 'allow',
      overrideBrowserWindowOptions: expect.objectContaining({
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      }),
    })
    expect(open('drive://app/files', '_blank')).toEqual({ action: 'deny' })
    expect(contents.loadURL).toHaveBeenCalledWith('drive://app/files')
    expect(open('file:///etc/passwd')).toEqual({ action: 'deny' })
    expect(electron.shell.openExternal).not.toHaveBeenCalled()
  })

  test('external links open in the system browser, never inside the app', () => {
    vi.mocked(electron.shell.openExternal).mockRejectedValueOnce(Error('no handler'))
    expect(open('https://example.com/a')).toEqual({ action: 'deny' })
    expect(electron.shell.openExternal).toHaveBeenCalledWith('https://example.com/a')
  })

  test('popups are secured as secondary windows: no presenter and no in-app navigation', () => {
    const child = h.makeContents()
    contents.handlers['did-create-window']({ webContents: child })
    expect(open('about:blank', 'devdrive-presenter', child)).toEqual({ action: 'deny' })
    expect(open('drive://app/files', '', child)).toEqual({ action: 'deny' })
    expect(child.loadURL).not.toHaveBeenCalled()
  })

  test('renderer navigations are always cancelled; external targets open outside', () => {
    for (const url of ['drive://app/other', 'https://example.com/', 'javascript:alert(1)']) {
      const e = { url, preventDefault: vi.fn() }
      contents.handlers['will-navigate'](e)
      expect(e.preventDefault).toHaveBeenCalled()
    }
    expect(electron.shell.openExternal).toHaveBeenCalledTimes(1)
    expect(electron.shell.openExternal).toHaveBeenCalledWith('https://example.com/')
  })

  test('leaving with unsaved changes asks; staying cancels a pending quit', () => {
    dialog.showMessageBoxSync.mockReturnValueOnce(0)
    const leave = { preventDefault: vi.fn() }
    contents.handlers['will-prevent-unload'](leave)
    expect(leave.preventDefault).toHaveBeenCalled()
    expect(dialog.showMessageBoxSync.mock.calls[0][0]).toBe(win)

    h.appEvents['before-quit']()
    h.fromWebContents = { other: true }
    const stay = { preventDefault: vi.fn() }
    contents.handlers['will-prevent-unload'](stay)
    expect(dialog.showMessageBoxSync.mock.calls[1][0]).toEqual({ other: true })
    expect(stay.preventDefault).not.toHaveBeenCalled()
    const close = { preventDefault: vi.fn() }
    win.handlers.close(close)
    expect(close.preventDefault).toHaveBeenCalled()
  })

  test('context menu offers spelling fixes, edit roles and Copy Link', () => {
    const params = {
      isEditable: true,
      selectionText: '',
      misspelledWord: 'teh',
      dictionarySuggestions: ['the'],
      linkURL: 'https://example.com/x',
      editFlags: { canCut: true, canCopy: true, canPaste: false, canSelectAll: true },
    }
    contents.handlers['context-menu']({}, params)
    const menu = h.menus.at(-1)
    expect(menu.popup).toHaveBeenCalled()
    const labels = menu.template.map((i: any) => i.label ?? i.role ?? i.type)
    expect(labels).toEqual([
      'the',
      'Learn Spelling',
      'separator',
      'cut',
      'copy',
      'paste',
      'selectAll',
      'separator',
      'Copy Link',
    ])
    expect(menu.template.find((i: any) => i.role === 'paste').enabled).toBe(false)
    menu.template[0].click()
    expect(contents.replaceMisspelling).toHaveBeenCalledWith('the')
    menu.template[1].click()
    expect(contents.session.addWordToSpellCheckerDictionary).toHaveBeenCalledWith('teh')
    menu.template.at(-1).click()
    expect(electron.clipboard.writeText).toHaveBeenCalledWith('https://example.com/x')
  })

  test('no context menu when there is nothing to offer', () => {
    const before = h.menus.length
    contents.handlers['context-menu'](
      {},
      {
        isEditable: false,
        selectionText: ' ',
        misspelledWord: '',
        dictionarySuggestions: [],
        linkURL: '',
        editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: false },
      },
    )
    expect(h.menus).toHaveLength(before)
  })

  test('permissions are granted only to the main frame of the main window', () => {
    const done = vi.fn()
    const details = { isMainFrame: true, requestingUrl: 'drive://app/' }
    contents.session.handlers.request(contents, 'clipboard-read', done, details)
    contents.session.handlers.request(h.makeContents(), 'clipboard-read', done, details)
    contents.session.handlers.request(contents, 'geolocation', done, details)
    expect(done.mock.calls).toEqual([[true], [false], [false]])
    const check = contents.session.handlers.check
    expect(check(contents, 'fullscreen', 'drive://app', details)).toBe(true)
    expect(check(null, 'fullscreen', 'drive://app', details)).toBe(false)
    expect(check(contents, 'fullscreen', 'drive://app', { ...details, embeddingOrigin: 'x' })).toBe(
      false,
    )
  })
})

describe('downloads', () => {
  const PATH = '/api/v1/download/abc?v=2'
  const file = (body: string, headers: Record<string, string> = {}) =>
    new Response(body, {
      headers: { 'content-disposition': 'attachment; filename="report.pdf"', ...headers },
    })
  const download = async () => {
    contents.handlers['will-navigate']({ url: 'drive://app' + PATH, preventDefault() {} })
    await flush()
  }
  const failure = () =>
    ((dialog.showMessageBox.mock.calls.at(-1) as unknown[])[1] as { detail: string }).detail

  test('API downloads stream through the authenticated proxy to the chosen file', async () => {
    authorized.mockResolvedValue(file('hello world', { 'content-length': '11' }))
    await download()
    expect(authorized).toHaveBeenCalledWith(PATH)
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(win, {
      defaultPath: '/home/downloads/report.pdf',
    })
    expect(h.files.get('/home/downloads/out.txt')).toBe('hello world')
    expect(h.files.has('/home/downloads/out.txt.devdrive-download')).toBe(false)
    expect(win.setProgressBar).toHaveBeenCalledWith(1)
    expect(win.setProgressBar).toHaveBeenLastCalledWith(-1)
    expect(dialog.showMessageBox).not.toHaveBeenCalled()
  })

  test('without a length no progress is shown, and a destroyed window is left alone', async () => {
    authorized.mockResolvedValue(file('abc'))
    win.isDestroyed.mockReturnValue(true)
    await download()
    expect(h.files.get('/home/downloads/out.txt')).toBe('abc')
    expect(win.setProgressBar).not.toHaveBeenCalled()
  })

  test('canceling the save dialog discards the response', async () => {
    const res = file('abc')
    const cancel = vi.spyOn(res.body!, 'cancel')
    authorized.mockResolvedValue(res)
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' } as never)
    await download()
    expect(cancel).toHaveBeenCalled()
    expect([...h.files.keys()]).toEqual([])
  })

  test('an interrupted transfer removes the partial file and reports it', async () => {
    authorized.mockResolvedValue(file('abc'))
    h.failWrite = true
    await download()
    expect([...h.files.keys()]).toEqual([])
    expect(failure()).toBe('The download was interrupted.')
    expect(win.setProgressBar).toHaveBeenLastCalledWith(-1)
  })

  test('explains unreachable instances, expired credentials, missing and refused files', async () => {
    authorized.mockRejectedValueOnce(new TypeError('fetch failed'))
    await download()
    expect(failure()).toBe('Could not reach your instance.')
    authorized.mockRejectedValueOnce(Error('Reconnect your account'))
    await download()
    expect(failure()).toBe('Sign in to your instance again.')
    authorized.mockResolvedValueOnce(new Response('gone', { status: 404 }))
    await download()
    expect(failure()).toBe('The file is no longer available.')
    authorized.mockResolvedValueOnce(new Response(null, { status: 500 }))
    await download()
    expect(failure()).toBe('The server refused the download.')
    expect(dialog.showSaveDialog).not.toHaveBeenCalled()
  })

  test('window.open of a download and the download manager also use the proxy', async () => {
    authorized.mockResolvedValue(file('x'))
    expect(contents.handlers.open({ url: 'drive://app' + PATH, frameName: '' })).toEqual({
      action: 'deny',
    })
    await flush()
    expect(authorized).toHaveBeenCalledTimes(1)

    const will = contents.session.handlers['will-download']
    const event = () => ({ preventDefault: vi.fn() })
    const blob = event()
    will(blob, { getURL: () => 'blob:drive://app/123' })
    expect(blob.preventDefault).not.toHaveBeenCalled()
    const denied = event()
    will(denied, { getURL: () => 'https://example.com/file' })
    expect(denied.preventDefault).toHaveBeenCalled()
    const proxied = event()
    will(proxied, { getURL: () => 'drive://app' + PATH })
    expect(proxied.preventDefault).toHaveBeenCalled()
    await flush()
    expect(authorized).toHaveBeenCalledTimes(2)
  })
})

describe('periodic sync', () => {
  test('notifies about new activity once and shows the status in the tray', async () => {
    const [tray] = h.trays
    vi.mocked(filesystem.sync).mockResolvedValue({
      activity: ['upload · a.txt'],
      status: 'Up to date',
    } as never)
    await h.interval!()
    await h.interval!()
    expect(h.notifications).toHaveLength(1)
    expect(h.notifications[0].options).toEqual({ title: 'DevDrive · Work', body: 'upload · a.txt' })
    expect(h.notifications[0].show).toHaveBeenCalled()
    expect(tray.setToolTip).toHaveBeenLastCalledWith('Work · Up to date')
    vi.mocked(filesystem.sync).mockResolvedValue({ activity: [], status: 'Paused' } as never)
    await h.interval!()
    expect(h.notifications).toHaveLength(1)
    expect(tray.setToolTip).toHaveBeenLastCalledWith('Work · Paused')
    // A server without a name yet is shown by its address.
    h.servers = [{ origin: 'https://drive.example' }]
    await h.interval!()
    expect(tray.setToolTip).toHaveBeenLastCalledWith('drive.example · Paused')
  })

  test('failures are shown in the tray and signed-out instances are skipped', async () => {
    const [tray] = h.trays
    vi.mocked(filesystem.sync).mockRejectedValue(Error('offline'))
    await h.interval!()
    expect(tray.setToolTip).toHaveBeenLastCalledWith('Work · Sync needs attention')
    h.origin = ''
    vi.mocked(filesystem.sync).mockClear()
    await h.interval!()
    expect(filesystem.sync).not.toHaveBeenCalled()
  })
})

describe('on Windows', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  beforeEach(async () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    vi.clearAllMocks()
    await boot()
  })
  afterEach(() => {
    h.packaged = false
    Object.defineProperty(process, 'platform', platform)
    vi.unstubAllGlobals()
  })

  test('Windows draws its own window buttons in the app’s title bar', () => {
    expect(win.options).toMatchObject({
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#111215', symbolColor: '#f2f2f3', height: 43 },
    })
  })
  test('the tray icon is square, and a click opens the window', () => {
    const [tray] = h.trays
    expect(tray.icon.size).toEqual({ width: 32, height: 32 })
    win.isMinimized.mockReturnValue(true)
    tray.handlers.click()
    expect(win.restore).toHaveBeenCalled()
    expect(win.show).toHaveBeenCalled()
  })
  test('opening the app again shows the running copy; notifications carry its name', () => {
    expect(electron.app.setAppUserModelId).toHaveBeenCalledWith('local.devdrive.desktop')
    h.appEvents['second-instance']()
    expect(win.focus).toHaveBeenCalled()
  })
  test('a second copy quits without starting anything', async () => {
    vi.resetModules()
    h.ready = undefined
    h.windows = []
    vi.mocked(electron.app.requestSingleInstanceLock).mockReturnValueOnce(false)
    await import('./main')
    expect(electron.app.quit).toHaveBeenCalled()
    expect(h.ready).toBeUndefined()
    expect(h.windows).toEqual([])
  })
  test('asking to sync names the folder the way Windows does', async () => {
    dialog.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    const id = '11111111-1111-4111-8111-111111111111'
    await expect(h.ipc.drive({ senderFrame: contents.mainFrame }, 'sync', [id])).rejects.toThrow(
      'Canceled',
    )
    const [, options] = dialog.showMessageBox.mock.calls[0] as unknown as [unknown, { message: string }]
    expect(options.message).toContain('the DevDrive folder in your user folder')
  })
  test('updates come from the Windows manifest, for installed copies only', async () => {
    h.packaged = true
    const exe = { name: 'DevDrive-Setup-0.1.60-x64.exe', size: 10, sha256: 'a'.repeat(64) }
    const fetch = vi.fn(async (_url: string) =>
      Response.json({ version: '0.1.60', commit: 'abc', publishedAt: '', exe }),
    )
    vi.stubGlobal('fetch', fetch)
    vi.spyOn(globalThis, 'setTimeout').mockImplementationOnce((() => 0) as never)
    await boot()
    expect(h.steps.cleanup).toHaveBeenCalled()
    const update = (op?: string) => h.ipc.drive({ senderFrame: contents.mainFrame }, 'update', op)
    expect(await update('check')).toMatchObject({ state: 'available', latest: '0.1.60' })
    expect(fetch.mock.calls[0][0]).toMatch(/latest-win\.json$/)
    h.installed.mockResolvedValueOnce(false)
    await update('install')
    await flush()
    expect(await update()).toMatchObject({ problem: expect.stringContaining('its installer') })
    await update('install')
    await flush()
    h.appEvents['will-quit']()
    expect(h.steps.install).toHaveBeenCalledTimes(1)
  })
})

describe('updates', () => {
  const manifest = (version = '0.1.60') => ({
    version,
    commit: 'abc',
    publishedAt: '2026-12-17T10:00:00Z',
    zip: { name: `DevDrive-${version}-arm64.zip`, size: 10, sha256: 'a'.repeat(64) },
    dmg: { name: `DevDrive-${version}-arm64.dmg`, size: 20, sha256: 'b'.repeat(64) },
  })
  let server: { version: string; commit: string; minDesktop: string }
  let latest: ReturnType<typeof manifest>
  let timers: (() => void)[]
  const execPath = process.execPath
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const tray = () => h.menus.at(-1).template[3]
  const messages = () =>
    dialog.showMessageBox.mock.calls.map((c) => (c[0] as { message: string }).message)
  const answer = (...responses: number[]) => {
    for (const response of responses)
      dialog.showMessageBox.mockResolvedValueOnce({ response, checkboxChecked: false })
  }

  /** Boots as an installed release build, with GitHub and the signed-in server stubbed. */
  async function release() {
    h.packaged = true
    // Installing only happens on macOS; act as an installed copy there, whatever runs the tests.
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' })
    process.execPath = '/Applications/DevDrive.app/Contents/MacOS/DevDrive'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/api/v1/version') ? Response.json(server) : Response.json(latest),
      ),
    )
    const realTimeout = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === 15000) return void timers.push(fn)
      return realTimeout(fn, ms)
    }) as unknown as typeof setTimeout)
    await boot()
  }
  beforeEach(() => {
    // The oldest server this app supports, so these tests stay about updating the app.
    server = { version: MIN_SERVER, commit: 'abc', minDesktop: '0.1.0' }
    latest = manifest()
    timers = []
  })
  afterEach(() => {
    h.packaged = false
    Object.defineProperty(process, 'platform', platform)
    process.execPath = execPath
    vi.unstubAllGlobals()
  })

  test('development builds never check by themselves', () => {
    expect(h.steps.cleanup).not.toHaveBeenCalled()
    expect(h.appEvents['will-quit']()).toBe(false)
  })

  test('asks, downloads, asks again, then installs and reopens after quitting', async () => {
    await release()
    expect(h.steps.cleanup).toHaveBeenCalled()
    answer(0, 0)
    timers[0]()
    await flush()
    expect(messages()).toEqual(['DevDrive 0.1.60 is available', 'DevDrive 0.1.60 is ready to install'])
    expect(win.setProgressBar).toHaveBeenCalledWith(0.5)
    expect(win.setProgressBar).toHaveBeenLastCalledWith(-1)
    expect(tray().label).toBe('Restart to Update')
    expect(electron.app.quit).toHaveBeenCalled()
    h.appEvents['will-quit']()
    expect(h.steps.install).toHaveBeenCalledWith('/updates/0.1.60/unpacked/DevDrive.app', true)
  })

  test('What’s New opens the release notes and downloads nothing', async () => {
    await release()
    answer(1)
    timers[0]()
    await flush()
    expect(electron.shell.openExternal).toHaveBeenCalledWith(
      'https://github.com/owenqwenstarsky/devdrive/releases/tag/v0.1.60',
    )
    expect(h.steps.prepare).not.toHaveBeenCalled()
    expect(tray().label).toBe('Update to 0.1.60…')
  })

  test('staying to keep unsaved work installs later without reopening', async () => {
    await release()
    answer(0, 0)
    timers[0]()
    await flush()
    h.appEvents['before-quit']()
    contents.handlers['will-prevent-unload']({ preventDefault: vi.fn() })
    h.appEvents['will-quit']()
    expect(h.steps.install).toHaveBeenCalledWith(expect.any(String), false)
  })

  test('Settings checks, downloads and restarts without dialogs, and hears every change', async () => {
    await release()
    const update = (op?: string) => h.ipc.drive({ senderFrame: contents.mainFrame }, 'update', op)
    expect(await update()).toEqual({ current: '0.1.57', state: 'idle' })
    expect(await update('check')).toMatchObject({ state: 'available', latest: '0.1.60' })
    await update('install')
    await flush()
    const sent = contents.send.mock.calls.map(([channel, u]) => [
      channel,
      (u as { state: string }).state,
    ])
    expect(sent).toEqual([
      ['update', 'checking'],
      ['update', 'available'],
      ['update', 'available'],
      ['update', 'downloading'],
      ['update', 'downloading'],
      ['update', 'ready'],
    ])
    expect(contents.send).toHaveBeenCalledWith('update', expect.objectContaining({ progress: 0.5 }))
    expect(tray().label).toBe('Restart to Update')
    expect(electron.app.quit).not.toHaveBeenCalled()
    expect(dialog.showMessageBox).not.toHaveBeenCalled()
    expect(await update('restart')).toMatchObject({ state: 'ready' })
    expect(electron.app.quit).toHaveBeenCalledTimes(1)
    h.appEvents['will-quit']()
    expect(h.steps.install).toHaveBeenCalledWith('/updates/0.1.60/unpacked/DevDrive.app', true)
  })

  test('Settings update operations are validated and only taken from the app window', async () => {
    await release()
    await expect(
      h.ipc.drive({ senderFrame: contents.mainFrame }, 'update', 'uninstall'),
    ).rejects.toThrow()
    await expect(
      h.ipc.drive({ senderFrame: { url: 'https://evil.example/' } }, 'update', 'check'),
    ).rejects.toThrow('Invalid caller')
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
  })

  test('the tray checks on demand and says when DevDrive is current', async () => {
    await release()
    latest = manifest('0.1.57')
    tray().click()
    await flush()
    expect(messages()).toEqual(['DevDrive is up to date'])
  })

  test('a copy that cannot replace itself offers the release page', async () => {
    await release()
    h.steps.writable.mockResolvedValueOnce(false)
    answer(0, 0)
    timers[0]()
    await flush()
    expect(messages()[1]).toBe('DevDrive 0.1.60 can’t be installed automatically')
    expect(electron.shell.openExternal).toHaveBeenCalledWith(
      'https://github.com/owenqwenstarsky/devdrive/releases/tag/v0.1.60',
    )
    expect(h.steps.prepare).not.toHaveBeenCalled()
  })

  test('a failed download is reported', async () => {
    await release()
    h.steps.prepare.mockRejectedValueOnce(Error('checksum mismatch'))
    answer(0)
    timers[0]()
    await flush()
    expect(messages()[1]).toBe('Update failed')
  })

  test('warns once when the server needs a newer app, and offers to check', async () => {
    server = { version: '0.3.0', commit: 'abc', minDesktop: '0.3.0' }
    latest = manifest('0.3.1')
    await release()
    answer(1, 0, 1)
    timers[0]()
    await flush()
    expect(messages()).toContain('This server needs a newer DevDrive')
    expect(messages().filter((m) => m === 'DevDrive 0.3.1 is available')).toHaveLength(2)
    dialog.showMessageBox.mockClear()
    await h.ipc.drive({ senderFrame: contents.mainFrame }, 'connect', 'https://drive.example', 'Work')
    await flush()
    expect(messages()).not.toContain('This server needs a newer DevDrive')
  })

  test('warns when the server is older than this app supports', async () => {
    server = { version: '0.0.1', commit: 'abc', minDesktop: '0.0.0' }
    latest = manifest('0.1.57')
    await release()
    timers[0]()
    await flush()
    expect(messages()).toEqual(['Your DevDrive server needs an update'])
  })

  test('a signed-out app does not ask any server', async () => {
    h.origin = ''
    latest = manifest('0.1.57')
    await release()
    timers[0]()
    await flush()
    expect(vi.mocked(fetch).mock.calls.map(([u]) => u)).toEqual([
      'https://github.com/owenqwenstarsky/devdrive/releases/latest/download/latest-mac.json',
    ])
  })
})
