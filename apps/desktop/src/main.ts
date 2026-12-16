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
} from 'electron'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { authorized, login, logout, restore, origin } from './oauth'
import { sync, syncing, unwatch } from './filesystem'
import { z } from 'zod'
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
protocol.registerSchemesAsPrivileged([
  { scheme: 'drive', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
])
let tray: Tray,
  win: BrowserWindow,
  quitting = false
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
  await rename(tmp, file)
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
app.whenReady().then(async () => {
  await restore()
  protocol.handle('drive', async (req) => {
    const url = new URL(req.url)
    if (url.host !== 'app') return new Response(null, { status: 403 })
    if (url.pathname.startsWith('/api/v1/') || url.pathname.startsWith('/api/collab/')) {
      if (!origin) return Response.json({ error: 'Sign in' }, { status: 401 })
      const headers = new Headers()
      const range = req.headers.get('range')
      if (range) headers.set('Range', range)
      // Live editing posts JSON and reads Server-Sent Events.
      for (const k of ['content-type', 'accept']) {
        const v = req.headers.get(k)
        if (v && url.pathname.startsWith('/api/collab/')) headers.set(k, v)
      }
      try {
        const r = await authorized(url.pathname + url.search, {
          method: req.method,
          headers,
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer(),
        })
        const h = new Headers()
        for (const k of [
          'content-type',
          'cache-control',
          'content-range',
          'accept-ranges',
          'content-length',
          'content-disposition',
        ]) {
          const v = r.headers.get(k)
          if (v) h.set(k, v)
        }
        h.set('content-security-policy', "sandbox; default-src 'none'")
        return new Response(r.body, { status: r.status, headers: h })
      } catch {
        return Response.json({ error: 'Reconnect to your instance' }, { status: 401 })
      }
    }
    const file = url.pathname.slice(1)
    return net.fetch(pathToFileURL(join(__dirname, assets.has(file) ? file : 'index.html')).href)
  })
  win = new BrowserWindow({
    width: 1380,
    height: 920,
    backgroundColor: '#0c0d0f',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: join(__dirname, 'preload.cjs'),
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_c, _p, done) => done(false))
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault()
      win.hide()
    }
  })
  ipcMain.handle('drive', async (e, op: string, value: unknown, paused: unknown) => {
    if (e.senderFrame !== win.webContents.mainFrame || !e.senderFrame.url.startsWith('drive://app/'))
      throw Error('Invalid caller')
    if ((op === 'connect' || op === 'logout') && syncing())
      throw Error('Wait for the current sync to complete')
    switch (op) {
      case 'instance':
        return origin
      case 'connect': {
        const instance = await login(z.url().parse(value))
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
        return instance
      }
      case 'logout':
        unwatch()
        return logout()
      case 'sync': {
        const folders = z.array(z.uuid()).optional().parse(value)
        if (
          folders?.length &&
          (
            await dialog.showMessageBox(win, {
              message:
                'Synchronize selected folders in ~/DevDrive? Local files in those folders can be uploaded.',
              buttons: ['Cancel', 'Enable sync'],
            })
          ).response !== 1
        )
          throw Error('Canceled')
        return sync(folders, z.boolean().optional().parse(paused))
      }
    }
  })
  ipcMain.handle('editor-cache', (e, op: unknown, account: unknown, item: unknown, entry: unknown) => {
    if (e.senderFrame !== win.webContents.mainFrame || !e.senderFrame.url.startsWith('drive://app/'))
      throw Error('Invalid caller')
    return serially(() => editorCache(op, account, item, entry))
  })
  const icon = nativeImage
    .createFromPath(join(__dirname, 'alpine.png'))
    .resize({ width: 22, height: 16 })
  tray = new Tray(icon)
  tray.setToolTip('DevDrive')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open DevDrive', click: () => win.show() },
      { label: 'Quit', click: () => app.quit() },
    ]),
  )
  app.on('activate', () => win.show())
  await win.loadURL('drive://app/')
  let last = ''
  setInterval(async () => {
    if (origin)
      try {
        const s = await sync()
        if (s.activity[0] && last !== s.activity[0]) {
          last = s.activity[0]
          new Notification({ title: 'DevDrive', body: last }).show()
        }
        tray.setToolTip(s.status)
      } catch {
        tray.setToolTip('Sync needs attention')
      }
  }, 60000)
})
app.on('before-quit', () => (quitting = true))
