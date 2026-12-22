import {
  app,
  BrowserWindow,
  ipcMain,
  protocol,
  net,
  Menu,
  Tray,
  nativeImage,
  Notification,
  dialog,
  shell,
  clipboard,
  type WebContents,
  type MenuItemConstructorOptions,
} from 'electron'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { authorized, list, login, logout, origin, renameServer, restore, use } from './oauth'
import { sync, syncing, unwatch } from './filesystem'
import { createAgents, systemAgents } from './agents'
import { replace } from './files'
import {
  allowPermission,
  attachmentName,
  contextMenuItems,
  destination,
  downloadAction,
  proxyFailure,
  proxyPath,
  proxyRequestHeaders,
  proxyResponseHeaders,
  windowOpen,
  type ContextItem,
} from './policy'
import { z } from 'zod'
import {
  BUNDLE_ID,
  CHECK_EVERY,
  MAC_RELEASES,
  blockerMessage,
  bundlePath,
  createUpdater,
  installBlocker,
  menuLabel,
  releasePage,
  serverCompatibility,
  systemSteps,
  type Updater,
  type UpdaterDeps,
} from './updater'
import { WINDOWS_RELEASES, windowsBlocker, windowsSteps } from './updaterWindows'
import { MIN_SERVER } from '../../../packages/contracts/src/version'
import { siteHeaders } from '../../../packages/sites/src/headers'
import { PREVIEW_PAGE, PREVIEW_PATH } from '../../../packages/sites/src/preview'
import {
  ACCOUNT_PATTERN,
  CACHE_LIMITS,
  ITEM_PATTERN,
  SESSION_PATTERN,
  checkCacheRecord,
  mergeRecords,
  type CacheRecord,
  type CacheSummary,
} from '../../../packages/editors/src/collab/offline'
let tray: Tray,
  win: BrowserWindow,
  quitting = false,
  updater: Updater | undefined,
  // The server to make active when the window next loads a page ('' for none), set by a switch.
  next: string | undefined
const assets = new Set([
  'index.html',
  'renderer.js',
  'renderer.css',
  'alpine.png',
  'Geist-Variable.woff2',
  'GeistMono-Variable.woff2',
])
// Native editor offline cache: drafts and pending live operations, kept under userData (never in a
// synced folder), scoped to the signed-in instance and account, size-bounded and JSON validated.
const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32)
function accountDir(account: unknown) {
  if (!origin) throw Error('Sign in to use the offline cache')
  if (typeof account !== 'string' || !ACCOUNT_PATTERN.test(account)) throw Error('Invalid account')
  return join(app.getPath('userData'), 'editor-cache', digest(origin), digest(account))
}
function itemFile(dir: string, item: unknown) {
  if (typeof item !== 'string' || !ITEM_PATTERN.test(item)) throw Error('Invalid item')
  return join(dir, item.toLowerCase() + '.json')
}
async function readRecords(file: string): Promise<CacheRecord[]> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return []
  }
  try {
    const value = JSON.parse(text)
    if (Array.isArray(value))
      return value.filter((r) => r && typeof r === 'object' && typeof r.session === 'string')
  } catch {
    // fall through
  }
  // Keep unreadable data for recovery instead of overwriting it.
  await rename(file, file.replace(/\.json$/, '.' + Date.now() + '.corrupt')).catch(() => {})
  return []
}
async function writeRecords(file: string, records: CacheRecord[]) {
  if (!records.length) return rm(file, { force: true })
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = file + '.tmp'
  await writeFile(tmp, JSON.stringify(records), { mode: 0o600 })
  await replace(tmp, file)
}
async function accountBytes(dir: string, except: string) {
  let total = 0
  for (const name of await readdir(dir).catch(() => [] as string[]))
    if (name.endsWith('.json') && join(dir, name) !== except) total += (await stat(join(dir, name))).size
  return total
}
let cacheQueue: Promise<unknown> = Promise.resolve()
function serially<T>(run: () => Promise<T>): Promise<T> {
  const next = cacheQueue.then(run, run)
  cacheQueue = next.catch(() => {})
  return next
}
async function editorCache(op: unknown, account: unknown, item: unknown, entry: unknown) {
  const dir = accountDir(account)
  switch (op) {
    case 'get':
      return readRecords(itemFile(dir, item))
    case 'put': {
      const file = itemFile(dir, item)
      const { record, bytes } = checkCacheRecord(entry)
      const records = mergeRecords(await readRecords(file), record)
      const others = records.filter((r) => r.session !== record.session)
      if ((await accountBytes(dir, file)) + JSON.stringify(others).length + bytes > CACHE_LIMITS.account)
        throw Error('Offline cache is full')
      return writeRecords(file, records)
    }
    case 'delete': {
      const file = itemFile(dir, item)
      if (entry === undefined || entry === null) return rm(file, { force: true })
      if (typeof entry !== 'string' || !SESSION_PATTERN.test(entry))
        throw Error('Invalid editor session')
      return writeRecords(
        file,
        (await readRecords(file)).filter((r) => r.session !== entry),
      )
    }
    case 'list': {
      const out: CacheSummary[] = []
      for (const name of await readdir(dir).catch(() => [] as string[])) {
        if (!name.endsWith('.json')) continue
        const records = await readRecords(join(dir, name))
        if (!records.length) continue
        out.push({
          item: name.slice(0, -5),
          sessions: records.map((r) => r.session),
          updated: Math.max(...records.map((r) => (typeof r.updated === 'number' ? r.updated : 0))),
          bytes: (await stat(join(dir, name)).catch(() => ({ size: 0 }))).size,
        })
      }
      return out
    }
    case 'clear':
      return rm(dir, { recursive: true, force: true })
    default:
      throw Error('Unknown operation')
  }
}
// External links (validated by policy.destination) open in the system browser or mail app, never
// inside the app.
function openExternal(url: string) {
  shell.openExternal(url).catch(() => {})
}
// API file downloads (Download buttons, version downloads, the PDF viewer's save button) go through
// the authenticated proxy: the request needs the account's token, which only the main process has.
let downloading = 0
async function saveDownload(path: string) {
  const fail = (detail: string) =>
    dialog.showMessageBox(win, { type: 'error', message: 'Download failed', detail }).catch(() => {})
  let response: Response
  try {
    response = await authorized(path)
  } catch (e) {
    return fail(
      proxyFailure(e) === 'network'
        ? 'Could not reach your instance.'
        : 'Sign in to your instance again.',
    )
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {})
    return fail(
      response.status === 404 ? 'The file is no longer available.' : 'The server refused the download.',
    )
  }
  const name = attachmentName(response.headers.get('content-disposition'))
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: join(app.getPath('downloads'), name),
  })
  if (canceled || !filePath) return response.body.cancel().catch(() => {})
  const temp = filePath + '.devdrive-download'
  const total = Number(response.headers.get('content-length')) || 0
  let received = 0
  downloading++
  try {
    await pipeline(
      Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>),
      new Transform({
        transform(chunk: Buffer, _encoding, done) {
          received += chunk.length
          if (total && !win.isDestroyed()) win.setProgressBar(Math.min(1, received / total))
          done(null, chunk)
        },
      }),
      createWriteStream(temp),
    )
    await replace(temp, filePath)
  } catch {
    await rm(temp, { force: true }).catch(() => {})
    await fail('The download was interrupted.')
  } finally {
    if (--downloading === 0 && !win.isDestroyed()) win.setProgressBar(-1)
  }
}
// Native context menu for text fields and selections the renderer does not handle itself.
function showContextMenu(contents: WebContents, params: Electron.ContextMenuParams) {
  const template = contextMenuItems(params).map((item: ContextItem): MenuItemConstructorOptions => {
    switch (item.type) {
      case 'separator':
        return { type: 'separator' }
      case 'role':
        return { role: item.role, enabled: item.enabled }
      case 'spelling':
        return { label: item.word, click: () => contents.replaceMisspelling(item.word) }
      case 'learn':
        return {
          label: 'Learn Spelling',
          click: () => contents.session.addWordToSpellCheckerDictionary(item.word),
        }
      case 'copyLink':
        return { label: 'Copy Link', click: () => clipboard.writeText(item.url) }
    }
  })
  if (template.length) Menu.buildFromTemplate(template).popup()
}
// Navigation, new windows and context menus for the main window (app) and the presenter popup.
// Neither may ever leave drive://app: external links open in the system browser, API downloads
// are saved through the proxy and everything else is refused.
function secure(contents: WebContents, main: boolean) {
  contents.setWindowOpenHandler((details) => {
    const target = windowOpen(details, main)
    switch (target.kind) {
      case 'presenter':
        // Slides presenter view: a blank same-origin popup the opener renders into. Same
        // isolation as the main window; it gets no permissions and no IPC (both check the main
        // window's main frame).
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            backgroundColor: '#0c0d0f',
            autoHideMenuBar: true,
            webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
          },
        }
      case 'external':
        openExternal(target.url)
        break
      case 'download':
        void saveDownload(target.path)
        break
      case 'app':
        // In-app links ("open" on a DevDrive link in a document) show the page in the main
        // window; the editor's unload guard and the offline journal protect unsent changes.
        if (main) void contents.loadURL(target.url).catch(() => {})
        break
    }
    return { action: 'deny' }
  })
  contents.on('did-create-window', (child) => secure(child.webContents, false))
  // Renderer-initiated navigations: anchors, form submissions, dropped files, location changes.
  // Same-origin page loads are refused as well, so a stray submit or file drop cannot reload the
  // app and drop in-memory state; in-app routing uses the History API.
  contents.on('will-navigate', (e) => {
    e.preventDefault()
    const target = destination(e.url)
    if (target.kind === 'external') openExternal(target.url)
    else if (target.kind === 'download') void saveDownload(target.path)
  })
  // beforeunload in the editors (unsent changes) would otherwise silently cancel quitting and
  // reloading in Electron; ask instead, as a browser does.
  contents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(BrowserWindow.fromWebContents(contents) ?? win, {
      type: 'warning',
      buttons: ['Leave', 'Stay'],
      defaultId: 1,
      cancelId: 1,
      message: 'Leave with unsaved changes?',
      detail: 'Some changes have not been saved to the server or to this computer yet.',
    })
    if (choice === 0) e.preventDefault()
    // Staying cancels a quit: closing the window must hide it again, not destroy it. A prepared
    // update then installs at the next quit without reopening the app by surprise.
    else {
      quitting = false
      updater?.stay()
      // Staying also keeps the current server: a switch waiting for this page to go is dropped.
      if (main) next = undefined
    }
  })
  contents.on('context-menu', (_e, params) => showContextMenu(contents, params))
}
/**
 * Reloads the window onto another server ('' for none). The server changes only when the new page
 * is requested (see applySwitch), which happens after the old page's unsaved-changes question let
 * it go. Until then the old page keeps talking to its own server, so an open editor never sends one
 * server's changes to another.
 */
function switchTo(target: string) {
  next = target
  void win.webContents.loadURL('drive://app/files').catch(() => {})
}
async function applySwitch() {
  if (next === undefined) return
  const target = next
  next = undefined
  unwatch()
  try {
    await use(target)
  } catch {
    // Signed out of that server in the meantime; the page shows Connect or the current server.
    return
  }
  void checkServer()
}
/** The active server's name (or host), for the tray and notifications. */
function serverLabel() {
  if (!origin) return ''
  return list().servers.find((s) => s.origin === origin)?.name || new URL(origin).host
}
/** Brings the window to the front, wherever it was. */
function showWindow() {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}
// Runs once Electron is ready: restores the session, registers the drive:// protocol, opens the main
// window and the tray, and starts periodic sync.
export async function ready() {
  const onWindows = process.platform === 'win32'
  await restore()
  protocol.handle('drive', async (req) => {
    const url = new URL(req.url)
    if (url.host !== 'app') return new Response(null, { status: 403 })
    const path = proxyPath(url)
    if (path) {
      if (!origin) return Response.json({ error: 'Sign in' }, { status: 401 })
      try {
        const r = await authorized(path, {
          method: req.method,
          headers: proxyRequestHeaders(req.headers),
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer(),
        })
        // Streams pass through, including live editing's Server-Sent Events.
        return new Response([204, 205, 304].includes(r.status) ? null : r.body, {
          status: r.status,
          headers: proxyResponseHeaders(r.headers),
        })
      } catch (e) {
        // Offline or unreachable: a network error, as fetch() reports it on the web, so callers
        // retry and keep unsent changes. Only credential failures ask to sign in again.
        if (proxyFailure(e) === 'network') return Response.error()
        return Response.json({ error: 'Reconnect to your instance' }, { status: 401 })
      }
    }
    // The site editor's preview frame, with a published site's headers rather than the app's policy.
    if (url.pathname === PREVIEW_PATH) return new Response(PREVIEW_PAGE, { headers: siteHeaders() })
    // Other API routes (web sign-in and sign-out) are not available here.
    if (url.pathname === '/api' || url.pathname.startsWith('/api/'))
      return Response.json({ error: 'Not available in the desktop app' }, { status: 404 })
    const file = url.pathname.slice(1)
    const page = !assets.has(file) || file === 'index.html'
    // A new page: the old one has gone, so a waiting server switch applies before anything of the
    // new page reaches the proxy.
    if (page) await applySwitch()
    return net.fetch(pathToFileURL(join(__dirname, page ? 'index.html' : file)).href)
  })
  win = new BrowserWindow({
    width: 1380,
    height: 920,
    minWidth: 760,
    minHeight: 520,
    backgroundColor: '#0c0d0f',
    // The app draws its own title bar (back and forward, search, help and the account menu). The
    // traffic lights stay, centred in its 44px height; the renderer leaves room for them.
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 16, y: 15 },
    // Windows draws its minimize, maximize and close buttons over the bar's right end, in the bar's
    // colours (--chrome and --text in tokens.css) and one pixel short of its bottom line.
    ...(onWindows && { titleBarOverlay: { color: '#111215', symbolColor: '#f2f2f3', height: 43 } }),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Enables Chromium's built-in PDF viewer for file previews (Viewer.tsx shows PDFs in an
      // iframe). No third-party plugins exist in current Chromium.
      plugins: true,
      preload: join(__dirname, 'preload.cjs'),
    },
  })
  secure(win.webContents, true)
  // Permissions: see ALLOWED_PERMISSIONS in policy.ts for the decision on each permission. Only
  // the main frame of the main window at drive://app gets clipboard access and fullscreen.
  const ses = win.webContents.session
  ses.setPermissionRequestHandler((contents, permission, done, details) =>
    done(
      allowPermission(permission, {
        appWindow: contents === win.webContents,
        isMainFrame: details.isMainFrame,
        url: details.requestingUrl,
      }),
    ),
  )
  ses.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
    allowPermission(permission, {
      appWindow: !!contents && contents === win.webContents,
      isMainFrame: details.isMainFrame,
      origin: requestingOrigin,
      url: details.requestingUrl,
      embeddingOrigin: details.embeddingOrigin,
    }),
  )
  // Exports the renderer builds (blob: URLs) use the normal save dialog. API file downloads are
  // redirected through the authenticated proxy; anything else is cancelled.
  ses.on('will-download', (e, item) => {
    const action = downloadAction(item.getURL())
    if (action === 'allow') return
    e.preventDefault()
    if (action === 'proxy') {
      const target = destination(item.getURL())
      if (target.kind === 'download') void saveDownload(target.path)
    }
  })
  // The traffic lights hide in full screen, so the title bar can use the space they take.
  for (const [event, fullScreen] of [
    ['enter-full-screen', true],
    ['leave-full-screen', false],
  ] as const)
    win.on(event as 'enter-full-screen', () => win.webContents.send('window', { fullScreen }))
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault()
      win.hide()
    }
  })
  // Claude Code and Codex setup. Questions are asked in native dialogs, which the page can't fake.
  const agents = createAgents({
    system: systemAgents(),
    origin: () => origin,
    fetch: (url, init) => fetch(url, init),
    confirm: async (q) =>
      (
        await dialog.showMessageBox(win, {
          type: 'question',
          message: q.message,
          detail: q.detail,
          buttons: ['Cancel', q.button],
          defaultId: 1,
          cancelId: 0,
        })
      ).response === 1,
  })
  ipcMain.handle('drive', async (e, op: string, value: unknown, extra: unknown) => {
    if (e.senderFrame !== win.webContents.mainFrame || !e.senderFrame.url.startsWith('drive://app/'))
      throw Error('Invalid caller')
    // Changing the active server stops its sync, so it waits for a running one to finish.
    const busy = () => {
      if (syncing()) throw Error('Wait for the current sync to complete')
    }
    if (op === 'connect' || op === 'switch') busy()
    switch (op) {
      case 'instance':
        return origin
      case 'servers':
        return list()
      case 'connect': {
        const instance = await login(z.url().parse(value), z.string().parse(extra))
        showWindow()
        // Signed out: the Connect screen loads the new server itself. Signed in elsewhere: the
        // window moves over once the current page lets go.
        if (!origin) {
          await use(instance)
          void checkServer()
        } else if (instance !== origin) switchTo(instance)
        return instance
      }
      case 'switch': {
        const target = z.url().parse(value)
        if (!list().servers.some((s) => s.origin === target)) throw Error('Not signed in to that server')
        if (target !== origin) switchTo(target)
        return
      }
      case 'rename':
        await renameServer(z.url().parse(value), z.string().parse(extra))
        return list()
      case 'logout': {
        const target = value == null ? origin : z.url().parse(value)
        // Another server isn't syncing, so signing out of it needn't wait.
        if (target !== origin) return logout(target)
        busy()
        unwatch()
        await logout(target)
        // On to the next signed-in server, or the Connect screen when none is left.
        switchTo(list().servers[0]?.origin ?? '')
        return
      }
      case 'sync': {
        const folders = z.array(z.uuid()).optional().parse(value)
        if (
          folders?.length &&
          (
            await dialog.showMessageBox(win, {
              message:
                'Synchronize selected folders in ' +
                (onWindows ? 'the DevDrive folder in your user folder' : '~/DevDrive') +
                '? Local files in those folders are uploaded wherever you can edit.',
              buttons: ['Cancel', 'Enable sync'],
            })
          ).response !== 1
        )
          throw Error('Canceled')
        return sync(folders, z.boolean().optional().parse(extra))
      }
      case 'agents':
        return agents.act(
          z.enum(['status', 'setup', 'signIn', 'cancel', 'remove']).parse(value),
          z.enum(['claude', 'codex']).optional().parse(extra),
        )
      // Settings › Desktop app. Checking is awaited; downloading reports progress through
      // 'update' events instead, and restarting quits the app.
      case 'update': {
        const action = z.enum(['check', 'install', 'restart']).optional().parse(value)
        if (action === 'check') await updater!.refresh()
        else if (action === 'install') void updater!.install()
        else if (action === 'restart') updater!.restart()
        return updater!.snapshot()
      }
    }
  })
  ipcMain.handle('editor-cache', (e, op: unknown, account: unknown, item: unknown, entry: unknown) => {
    if (e.senderFrame !== win.webContents.mainFrame || !e.senderFrame.url.startsWith('drive://app/'))
      throw Error('Invalid caller')
    return serially(() => editorCache(op, account, item, entry))
  })
  const artwork = nativeImage.createFromPath(join(__dirname, 'alpine.png'))
  // Windows squeezes tray icons into a square, so it gets the sun from the middle of the artwork.
  tray = new Tray(
    onWindows
      ? artwork.crop({ x: 842, y: 235, width: 300, height: 300 }).resize({ width: 32, height: 32 })
      : artwork.resize({ width: 22, height: 16 }),
  )
  // On Windows a click opens the app and a right click the menu; macOS opens the menu for both.
  if (onWindows) tray.on('click', showWindow)
  tray.setToolTip('DevDrive')
  updater = createDesktopUpdater()
  trayMenu()
  app.on('activate', () => win.show())
  await win.loadURL('drive://app/')
  // Release builds look for updates shortly after starting and every few hours after that, and
  // check that the signed-in server and this app still work together.
  if (app.isPackaged) {
    const periodic = () => {
      void updater?.check()
      void checkServer()
    }
    setTimeout(periodic, 15000)
    setInterval(periodic, CHECK_EVERY)
  }
  let last = ''
  setInterval(async () => {
    if (origin)
      try {
        const s = await sync()
        // Only the active server syncs; the tray and notifications say which one that is.
        const label = serverLabel()
        if (s.activity[0] && last !== s.activity[0]) {
          last = s.activity[0]
          new Notification({ title: 'DevDrive · ' + label, body: last }).show()
        }
        tray.setToolTip(label + ' · ' + s.status)
      } catch {
        tray.setToolTip(serverLabel() + ' · Sync needs attention')
      }
  }, 60000)
}
// Process bootstrap. The drive:// scheme must be registered before the app is ready.
export function start() {
  if (process.platform === 'win32') {
    // Closing the window leaves DevDrive in the tray, so people open it again from the Start menu.
    // That shows the running copy instead of starting a second one that syncs the same folders.
    if (!app.requestSingleInstanceLock()) return app.quit()
    app.on('second-instance', () => {
      if (win) showWindow()
    })
    // The name the installer gives the Start menu shortcut; Windows shows notifications only for it.
    app.setAppUserModelId(BUNDLE_ID)
  }
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'drive',
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
    },
  ])
  app.whenReady().then(ready)
  app.on('before-quit', () => (quitting = true))
  // The quit can no longer be cancelled here, so a prepared update is handed to the install helper.
  app.on('will-quit', () => updater?.quitting())
}
function trayMenu() {
  const state = updater?.state ?? { kind: 'idle' as const }
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open DevDrive', click: () => win.show() },
      { type: 'separator' },
      { label: 'DevDrive ' + app.getVersion(), enabled: false },
      {
        label: menuLabel(state),
        enabled: state.kind !== 'checking' && state.kind !== 'downloading',
        click: () => void updater?.act(),
      },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  )
}
/** Shows an alert even while the window is hidden (DevDrive keeps running in the menu bar or tray). */
const ask = async (options: Electron.MessageBoxOptions) =>
  (await dialog.showMessageBox(options)).response
function createDesktopUpdater(): Updater {
  const root = join(app.getPath('userData'), 'updates')
  const packaged = app.isPackaged
  if (process.platform === 'win32') {
    const steps = windowsSteps({ root, get: fetch, execPath: process.execPath })
    if (packaged) void steps.cleanup()
    return createUpdater({
      ...updaterBasics(),
      releases: WINDOWS_RELEASES,
      blocker: async () =>
        windowsBlocker({
          packaged,
          installed: await steps.installed(),
          writable: await steps.writable(),
        }),
      prepare: steps.prepare,
      install: steps.install,
    })
  }
  const bundle = bundlePath(process.execPath)
  const steps = systemSteps({ root, get: fetch, bundle })
  if (packaged) void steps.cleanup()
  return createUpdater({
    ...updaterBasics(),
    releases: MAC_RELEASES,
    blocker: async () =>
      installBlocker({
        packaged,
        platform: process.platform,
        bundle,
        writable: await steps.writable(),
      }),
    prepare: steps.prepare,
    install: steps.install,
  })
}
/** What the updater needs on every platform: this version, the network, quitting and its dialogs. */
function updaterBasics(): Pick<UpdaterDeps, 'version' | 'fetch' | 'quit' | 'ui'> {
  return {
    version: app.getVersion(),
    fetch,
    quit: () => app.quit(),
    ui: {
      async offer(manifest, current) {
        const choice = await ask({
          type: 'info',
          message: 'DevDrive ' + manifest.version + ' is available',
          detail:
            'You have ' +
            current +
            '. DevDrive downloads the update in the background, then asks before restarting.',
          buttons: ['Update', 'What’s New', 'Later'],
          defaultId: 0,
          cancelId: 2,
        })
        if (choice === 1) void shell.openExternal(releasePage(manifest.version))
        return choice === 0 ? 'update' : 'later'
      },
      async ready(manifest) {
        const choice = await ask({
          type: 'info',
          message: 'DevDrive ' + manifest.version + ' is ready to install',
          detail:
            'Restart now to finish. If you choose Later, it installs the next time you quit DevDrive.',
          buttons: ['Restart Now', 'Later'],
          defaultId: 0,
          cancelId: 1,
        })
        return choice === 0 ? 'restart' : 'later'
      },
      upToDate: (version) =>
        void ask({
          type: 'info',
          message: 'DevDrive is up to date',
          detail: 'You have the newest version, ' + version + '.',
        }),
      blocked: (manifest, blocker) =>
        void ask({
          type: 'warning',
          message: 'DevDrive ' + manifest.version + ' can’t be installed automatically',
          detail: blockerMessage[blocker],
          buttons: ['Open Release Page', 'Cancel'],
          defaultId: 0,
          cancelId: 1,
        }).then((choice) => {
          if (choice === 0) void shell.openExternal(releasePage(manifest.version))
        }),
      failed: (message) => void ask({ type: 'warning', message: 'Update failed', detail: message }),
      changed(state) {
        trayMenu()
        if (win.isDestroyed()) return
        win.setProgressBar(state.kind === 'downloading' ? state.fraction : -1)
        // Keeps Settings › Desktop app current, including changes the tray or a dialog started.
        if (updater) win.webContents.send('update', updater.snapshot())
      },
    },
  }
}
/** Warns once per server and problem when this app and the signed-in server don't fit together. */
const warned = new Set<string>()
async function checkServer() {
  if (!app.isPackaged || !origin) return
  const instance = origin
  const { server, result } = await serverCompatibility(fetch, instance, app.getVersion())
  if (!server || (result !== 'update-app' && result !== 'update-server')) return
  const key = [instance, result, server.version].join(' ')
  if (warned.has(key)) return
  warned.add(key)
  if (result === 'update-app') {
    const choice = await ask({
      type: 'warning',
      message: 'This server needs a newer DevDrive',
      detail:
        new URL(instance).host +
        ' runs DevDrive ' +
        server.version +
        ', which needs DevDrive ' +
        server.minDesktop +
        ' or later. You have ' +
        app.getVersion() +
        '. Some things may not work until you update.',
      buttons: ['Check for Updates', 'Later'],
      defaultId: 0,
      cancelId: 1,
    })
    if (choice === 0) void updater?.check(true)
  } else
    await ask({
      type: 'warning',
      message: 'Your DevDrive server needs an update',
      detail:
        new URL(instance).host +
        ' runs DevDrive ' +
        server.version +
        '. This app needs ' +
        MIN_SERVER +
        ' or later, so some things may not work. Ask the server’s administrator to update it.',
    })
}
start()
