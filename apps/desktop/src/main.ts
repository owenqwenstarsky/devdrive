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
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { authorized, login, logout, restore, origin } from './oauth'
import { sync, syncing, unwatch } from './filesystem'
import { z } from 'zod'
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
app.whenReady().then(async () => {
  await restore()
  protocol.handle('drive', async (req) => {
    const url = new URL(req.url)
    if (url.host !== 'app') return new Response(null, { status: 403 })
    if (url.pathname.startsWith('/api/v1/')) {
      if (!origin) return Response.json({ error: 'Sign in' }, { status: 401 })
      const headers = new Headers()
      const range = req.headers.get('range')
      if (range) headers.set('Range', range)
      try {
        const r = await authorized(url.pathname + url.search, {
          method: req.method,
          headers,
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer(),
        })
        const h = new Headers()
        for (const k of [
          'content-type',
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
