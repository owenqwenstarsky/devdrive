// @vitest-environment node
// Folder sync for the desktop app (~/DevDrive): inventory paging, downloads with checksum checks,
// chunked uploads, conflicts that keep both versions, holds for view-only folders, path and
// collision guards, symlink refusal, pause, session changes and the file watcher. The disk is an
// in-memory tree and the instance a fake API behind `authorized`.
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Item, State } from '../../../packages/contracts/src/client'

type Entry = { kind: 'file'; data: Buffer } | { kind: 'dir' } | { kind: 'link' }
const h = vi.hoisted(() => ({
  disk: new Map<string, Entry>(),
  origin: 'https://drive.example',
  epoch: 1,
  watchers: [] as {
    root: string
    onChange: () => void
    events: Record<string, () => void>
    close: any
  }[],
  readError: undefined as undefined | Error,
  authorized: undefined as unknown as (path: string, init?: RequestInit) => Promise<Response>,
}))

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const enoent = (path: string) => Object.assign(Error('ENOENT ' + path), { code: 'ENOENT' })
const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/'
function fileAt(path: string) {
  const entry = h.disk.get(path)
  if (entry?.kind !== 'file') throw enoent(path)
  return entry.data
}

vi.mock('electron', () => ({ app: { getPath: (name: string) => (name === 'home' ? '/home' : '/u') } }))
vi.mock('./oauth', () => ({
  get origin() {
    return h.origin
  },
  sessionEpoch: () => h.epoch,
  authorized: (path: string, init?: RequestInit) => h.authorized(path, init),
}))
vi.mock('node:fs', () => ({
  createReadStream: (path: string) => Readable.from([fileAt(path)]),
  watch: (root: string, options: { recursive: boolean }, onChange: () => void) => {
    expect(options).toEqual({ recursive: true })
    const watcher = {
      root,
      onChange,
      events: {} as Record<string, () => void>,
      close: vi.fn(),
      on: (event: string, fn: () => void) => void (watcher.events[event] = fn),
    }
    h.watchers.push(watcher)
    return watcher
  },
}))
vi.mock('node:fs/promises', () => {
  const mkdirp = (path: string) => {
    for (let p = path; p !== '/' && !h.disk.has(p); p = parentOf(p)) h.disk.set(p, { kind: 'dir' })
  }
  const put = (path: string, data: Buffer) => {
    if (h.disk.get(parentOf(path))?.kind !== 'dir') throw enoent(parentOf(path))
    h.disk.set(path, { kind: 'file', data })
  }
  return {
    mkdir: async (path: string) => mkdirp(path),
    lstat: async (path: string) => {
      const entry = h.disk.get(path)
      if (!entry) throw enoent(path)
      return {
        isDirectory: () => entry.kind === 'dir',
        isFile: () => entry.kind === 'file',
        isSymbolicLink: () => entry.kind === 'link',
      }
    },
    readdir: async (dir: string) =>
      [...h.disk.keys()].filter((k) => parentOf(k) === dir).map((k) => k.slice(dir.length + 1)),
    readFile: async (path: string) => {
      if (h.readError) throw h.readError
      return fileAt(path).toString()
    },
    writeFile: async (path: string, data: string) => put(path, Buffer.from(data)),
    rename: async (from: string, to: string) => {
      put(to, fileAt(from))
      h.disk.delete(from)
    },
    link: async (from: string, to: string) => {
      if (h.disk.has(to)) throw Object.assign(Error('EEXIST'), { code: 'EEXIST' })
      put(to, fileAt(from))
    },
    unlink: async (path: string) => {
      fileAt(path)
      h.disk.delete(path)
    },
    open: async (path: string, flags: string) => {
      if (flags === 'wx') {
        if (h.disk.has(path)) throw Object.assign(Error('EEXIST'), { code: 'EEXIST' })
        put(path, Buffer.alloc(0))
      } else fileAt(path)
      return {
        writeFile: async (source: AsyncIterable<Uint8Array>) => {
          const chunks: Buffer[] = []
          for await (const chunk of source) chunks.push(Buffer.from(chunk))
          put(path, Buffer.concat(chunks))
        },
        sync: async () => {},
        close: vi.fn(async () => {}),
        stat: async () => ({ size: fileAt(path).length }),
        createReadStream: ({ highWaterMark }: { highWaterMark: number }) => {
          const data = fileAt(path)
          // Small chunks so multi-request uploads are exercised without megabytes of data.
          expect(highWaterMark).toBe(4194304)
          const chunks = []
          for (let i = 0; i < data.length; i += 4) chunks.push(data.subarray(i, i + 4))
          return Readable.from(chunks)
        },
      }
    },
  }
})

// ───────────── fake instance ─────────────
const ME = 'user-1'
const KEY = createHash('sha256')
  .update('https://drive.example/' + ME)
  .digest('hex')
  .slice(0, 16)
const ROOT = '/home/DevDrive/' + KEY
const MANIFEST = '/u/' + KEY + '.json'

type Server = {
  items: Item[]
  pages: Record<string, { items: Item[]; next: string | null }>
  next: string | null
  blobs: Map<string, string>
  digests: Map<string, string>
  requests: { path: string; method: string; body?: unknown; headers?: HeadersInit }[]
  finalize: number
  me: string
}
let server: Server
const item = (over: Partial<Item> & { id: string; name: string }): Item => ({
  parent: null,
  kind: 'file',
  owner: ME,
  level: 3,
  head: 1,
  size: 0,
  updated: '',
  trashed: null,
  star: false,
  tags: [],
  ...over,
})
const folder = (id: string, name: string, over: Partial<Item> = {}) =>
  item({ id, name, kind: 'folder', ...over })
/** A remote file with content at its head revision. */
function remote(id: string, name: string, parent: string, content: string, over: Partial<Item> = {}) {
  const x = item({ id, name, parent, ...over })
  server.blobs.set(id + ':' + x.head, content)
  server.digests.set(id + ':' + x.head, sha(content))
  server.items.push(x)
  return x
}
function local(path: string, content: string) {
  h.disk.set(parentOf(path), h.disk.get(parentOf(path)) ?? { kind: 'dir' })
  h.disk.set(path, { kind: 'file', data: Buffer.from(content) })
}
const read = (path: string) => fileAt(path).toString()
const manifest = () => JSON.parse(read(MANIFEST))

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const method = init.method ?? 'GET'
  const body =
    init.body instanceof Uint8Array
      ? Buffer.from(init.body).toString()
      : init.body && JSON.parse(String(init.body))
  server.requests.push({ path, method, body, headers: init.headers })
  const url = new URL(path, 'https://drive.example')
  if (url.pathname === '/api/v1/changes') {
    const after = url.searchParams.get('after')
    if (after) return Response.json(server.pages[after])
    const state: Partial<State> = {
      me: { id: server.me, handle: 'me', email: 'me@example.com', admin: false },
      items: structuredClone(server.items),
      next: server.next,
      cursor: 7,
    }
    return Response.json(state)
  }
  if (url.pathname === '/api/v1/items') {
    const { id } = body as { id: string }
    const revisions = [...server.digests]
      .filter(([k]) => k.startsWith(id + ':'))
      .map(([k, digest]) => ({ number: Number(k.split(':')[1]), digest }))
    return Response.json({ revisions })
  }
  if (url.pathname.startsWith('/api/v1/download/')) {
    const blob = server.blobs.get(url.pathname.split('/').pop() + ':' + url.searchParams.get('v'))
    return blob === undefined ? new Response(null, { status: 404 }) : new Response(blob)
  }
  if (url.pathname === '/api/v1/uploads') return Response.json({ id: 'up1' })
  if (url.pathname === '/api/v1/uploads/up1') {
    if (method === 'POST')
      return server.finalize === 200
        ? Response.json({ result: 'new-id' })
        : new Response(null, { status: server.finalize })
    return Response.json({})
  }
  return new Response(null, { status: 500 })
}

let fs: typeof import('./filesystem')
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
beforeEach(async () => {
  vi.resetModules()
  h.disk.clear()
  h.disk.set('/u', { kind: 'dir' })
  h.disk.set('/home', { kind: 'dir' })
  h.origin = 'https://drive.example'
  h.epoch = 1
  h.watchers = []
  h.readError = undefined
  server = {
    items: [folder('F', 'Projects')],
    pages: {},
    next: null,
    blobs: new Map(),
    digests: new Map(),
    requests: [],
    finalize: 200,
    me: ME,
  }
  h.authorized = vi.fn(api)
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  fs = await import('./filesystem')
})
afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  vi.useRealTimers()
})

describe('enabling sync', () => {
  test('downloads the selected folders into ~/DevDrive, verified, and records them', async () => {
    const docs = folder('D', 'Docs', { parent: 'F' })
    server.items.push(docs)
    remote('a', 'a.txt', 'F', 'alpha')
    remote('b', 'b.md', 'D', 'beta', { head: 3 })
    server.items.push(
      folder('X', 'Not selected'),
      item({ id: 'n', name: 'note', kind: 'doc', parent: 'F' }),
    )
    const result = await fs.sync(['F'])
    expect(result).toEqual({
      root: ROOT,
      folders: ['F'],
      paused: false,
      status: 'Up to date',
      // Nested folders sync first; the newest activity comes first.
      activity: ['download · a.txt', 'download · b.md'],
    })
    expect(read(ROOT + '/Projects/a.txt')).toBe('alpha')
    expect(read(ROOT + '/Projects/Docs/b.md')).toBe('beta')
    expect(h.disk.has(ROOT + '/Not selected')).toBe(false)
    expect(h.disk.has(ROOT + '/Projects/note')).toBe(false)
    expect([...h.disk.keys()].some((k) => k.includes('.devdrive-'))).toBe(false)
    expect(manifest()).toMatchObject({
      folders: ['F'],
      paused: false,
      cursor: 7,
      files: {
        [ROOT + '/Projects/a.txt']: { id: 'a', head: 1, digest: sha('alpha') },
        [ROOT + '/Projects/Docs/b.md']: { id: 'b', head: 3, digest: sha('beta') },
      },
    })
    expect(h.watchers.map((w) => w.root)).toEqual([ROOT])
  })

  test('reads every page of the inventory and stops on a cycle', async () => {
    server.next = 'p1'
    server.pages.p1 = { items: [], next: 'p2' }
    server.pages.p2 = { items: [], next: null }
    remote('a', 'a.txt', 'F', 'alpha')
    server.pages.p2.items.push(server.items.pop()!)
    await fs.sync(['F'])
    expect(read(ROOT + '/Projects/a.txt')).toBe('alpha')
    expect(
      server.requests.filter((r) => r.path.startsWith('/api/v1/changes')).map((r) => r.path),
    ).toEqual(['/api/v1/changes', '/api/v1/changes?after=p1', '/api/v1/changes?after=p2'])
    server.pages.p2.next = 'p1'
    await expect(fs.sync()).rejects.toThrow('Inventory changed')
    expect(fs.syncing()).toBe(false)
  })

  test('a second sync with nothing changed does nothing', async () => {
    remote('a', 'a.txt', 'F', 'alpha')
    await fs.sync(['F'])
    const before = server.requests.length
    const result = await fs.sync()
    expect(result.status).toBe('Up to date')
    expect(server.requests.slice(before).map((r) => r.path)).toEqual(['/api/v1/changes'])
  })

  test('without folders it asks to choose; paused stops watching', async () => {
    expect((await fs.sync()).status).toBe('Choose folders')
    expect(h.disk.has(MANIFEST)).toBe(false)
    await fs.sync(['F'])
    const [watcher] = h.watchers
    const paused = await fs.sync(undefined, true)
    expect(paused).toMatchObject({ status: 'Paused', paused: true, folders: ['F'] })
    expect(watcher.close).toHaveBeenCalled()
    expect(manifest().paused).toBe(true)
    expect((await fs.sync(undefined, false)).status).toBe('Up to date')
  })

  test('only one sync runs at a time', async () => {
    let release!: () => void
    h.authorized = vi.fn(async (path, init) => {
      await new Promise<void>((r) => (release = r))
      return api(path, init)
    })
    const first = fs.sync()
    expect(fs.syncing()).toBe(true)
    await expect(fs.sync()).rejects.toThrow('Sync in progress')
    release()
    await first
    expect(fs.syncing()).toBe(false)
  })

  test('API errors pause the transfer', async () => {
    h.authorized = vi.fn(async () => new Response(null, { status: 503 }))
    await expect(fs.sync(['F'])).rejects.toThrow('Transfer paused · 503')
  })

  test('an unreadable manifest is an error, not a fresh start', async () => {
    h.readError = Object.assign(Error('EACCES'), { code: 'EACCES' })
    await expect(fs.sync(['F'])).rejects.toThrow('EACCES')
  })

  test('folders that are no longer shared must be selected again', async () => {
    await expect(fs.sync(['F', 'gone'])).rejects.toThrow('Folder access changed')
  })

  test('activity belongs to one account and resets when the account changes', async () => {
    remote('a', 'a.txt', 'F', 'alpha')
    expect((await fs.sync(['F'])).activity).toHaveLength(1)
    server.me = 'user-2'
    expect((await fs.sync()).activity).toEqual([])
  })
})

describe('local changes', () => {
  const synced = async () => {
    remote('a', 'a.txt', 'F', 'alpha')
    await fs.sync(['F'])
    server.requests = []
  }

  test('new local files upload in chunks with their checksum', async () => {
    await synced()
    local(ROOT + '/Projects/new.txt', 'hello world!')
    const result = await fs.sync()
    const uploads = server.requests.filter((r) => r.path.startsWith('/api/v1/uploads'))
    expect(uploads[0]).toMatchObject({
      path: '/api/v1/uploads',
      method: 'POST',
      body: { size: 12, parent: 'F', name: 'new.txt' },
    })
    expect(uploads.slice(1, 4).map((r) => [r.path, r.method, r.body])).toEqual([
      ['/api/v1/uploads/up1?offset=0', 'PATCH', 'hell'],
      ['/api/v1/uploads/up1?offset=4', 'PATCH', 'o wo'],
      ['/api/v1/uploads/up1?offset=8', 'PATCH', 'rld!'],
    ])
    expect(uploads[4]).toMatchObject({
      path: '/api/v1/uploads/up1',
      method: 'POST',
      headers: { 'x-sha256': sha('hello world!') },
    })
    expect(manifest().files[ROOT + '/Projects/new.txt']).toEqual({
      id: 'new-id',
      head: 1,
      digest: sha('hello world!'),
    })
    expect(result.activity[0]).toBe('upload · new.txt')
  })

  test('edits to a synced file upload against its current revision', async () => {
    await synced()
    local(ROOT + '/Projects/a.txt', 'alpha 2')
    await fs.sync()
    expect(server.requests.find((r) => r.path === '/api/v1/uploads')!.body).toEqual({
      size: 7,
      parent: 'F',
      name: 'a.txt',
      id: 'a',
      base: 1,
    })
    expect(manifest().files[ROOT + '/Projects/a.txt']).toMatchObject({ id: 'new-id', head: 2 })
  })

  test('a rejected upload is cancelled on the server and the sync fails', async () => {
    await synced()
    server.finalize = 409
    local(ROOT + '/Projects/a.txt', 'alpha 2')
    await expect(fs.sync()).rejects.toThrow('Remote revision changed')
    expect(server.requests.at(-1)).toMatchObject({ path: '/api/v1/uploads/up1', method: 'DELETE' })
    expect(manifest().files[ROOT + '/Projects/a.txt'].head).toBe(1)
  })

  test('view-only folders never upload; their local changes wait for review', async () => {
    server.items[0] = folder('F', 'Projects', { level: 1 })
    await synced()
    local(ROOT + '/Projects/mine.txt', 'local only')
    const result = await fs.sync()
    expect(result.status).toBe('1 files need review')
    expect(server.requests.some((r) => r.path.startsWith('/api/v1/uploads'))).toBe(false)
  })

  test('a file deleted remotely after syncing is held, not deleted locally', async () => {
    await synced()
    server.items = server.items.filter((x) => x.id !== 'a')
    expect((await fs.sync()).status).toBe('1 files need review')
    expect(read(ROOT + '/Projects/a.txt')).toBe('alpha')
  })

  test('hidden files, temporary files and symlinks are ignored', async () => {
    await synced()
    local(ROOT + '/Projects/.DS_Store', 'x')
    local(ROOT + '/Projects/a.txt.devdrive-123', 'x')
    h.disk.set(ROOT + '/Projects/link', { kind: 'link' })
    expect((await fs.sync()).status).toBe('Up to date')
    expect(server.requests.some((r) => r.path.startsWith('/api/v1/uploads'))).toBe(false)
  })
})

describe('remote changes', () => {
  test('a newer remote revision replaces an unchanged local copy and keeps the previous one', async () => {
    const a = remote('a', 'a.txt', 'F', 'alpha')
    await fs.sync(['F'])
    a.head = 2
    server.blobs.set('a:2', 'alpha 2')
    server.digests.set('a:2', sha('alpha 2'))
    const result = await fs.sync()
    expect(read(ROOT + '/Projects/a.txt')).toBe('alpha 2')
    const kept = [...h.disk.keys()].filter((k) => k.includes('a.txt.devdrive-previous-'))
    expect(kept.map(read)).toEqual(['alpha'])
    expect(result.activity[0]).toBe('download · a.txt')
    expect(manifest().files[ROOT + '/Projects/a.txt']).toMatchObject({ head: 2 })
  })

  test('both sides changed: the remote version wins and the local one is kept as a conflict copy', async () => {
    const a = remote('a', 'a.txt', 'F', 'alpha')
    await fs.sync(['F'])
    local(ROOT + '/Projects/a.txt', 'mine')
    a.head = 2
    server.blobs.set('a:2', 'theirs')
    server.digests.set('a:2', sha('theirs'))
    const result = await fs.sync()
    expect(read(ROOT + '/Projects/a.txt')).toBe('theirs')
    const kept = [...h.disk.keys()].filter((k) => k.includes('a.txt.devdrive-conflict-'))
    expect(kept.map(read)).toEqual(['mine'])
    expect(result.activity[0]).toBe('conflict · a.txt')
  })

  test('identical local and remote files are only recorded', async () => {
    remote('a', 'a.txt', 'F', 'same')
    local(ROOT + '/Projects/a.txt', 'same')
    h.disk.set('/home/DevDrive', { kind: 'dir' })
    h.disk.set(ROOT, { kind: 'dir' })
    const result = await fs.sync(['F'])
    expect(result.activity).toEqual([])
    expect(manifest().files[ROOT + '/Projects/a.txt']).toEqual({ id: 'a', head: 1, digest: sha('same') })
    expect(server.requests.some((r) => r.path.startsWith('/api/v1/download/'))).toBe(false)
  })

  test('a download that fails its checksum leaves nothing behind', async () => {
    remote('a', 'a.txt', 'F', 'alpha')
    server.digests.set('a:1', sha('something else'))
    await expect(fs.sync(['F'])).rejects.toThrow('Checksum failed')
    expect([...h.disk.keys()].filter((k) => k.startsWith(ROOT + '/Projects/'))).toEqual([])
  })

  test('an interrupted download is an error', async () => {
    remote('a', 'a.txt', 'F', 'alpha')
    server.blobs.delete('a:1')
    await expect(fs.sync(['F'])).rejects.toThrow('Download interrupted')
  })

  test('a local edit during the download is not overwritten', async () => {
    const a = remote('a', 'a.txt', 'F', 'alpha')
    await fs.sync(['F'])
    a.head = 2
    server.blobs.set('a:2', 'alpha 2')
    server.digests.set('a:2', sha('alpha 2'))
    h.authorized = vi.fn(async (path, init) => {
      if (path.startsWith('/api/v1/download/')) local(ROOT + '/Projects/a.txt', 'edited meanwhile')
      return api(path, init)
    })
    await expect(fs.sync()).rejects.toThrow('File changed during download')
    expect(read(ROOT + '/Projects/a.txt')).toBe('edited meanwhile')
  })
})

describe('path safety', () => {
  test('remote names that would escape or alias the folder are refused', async () => {
    const evil = [
      item({ id: 'evil', name: 'a/../../../.ssh', parent: 'F' }),
      item({ id: 'evil', name: 'x\\y', parent: 'F' }),
      item({ id: 'evil', name: 'c:d', parent: 'F' }),
      folder('evil', 'Projects/../..', { parent: 'F' }),
    ]
    for (const x of evil) {
      server.items = [folder('F', 'Projects'), x]
      await expect(fs.sync(['F'])).rejects.toThrow('Unsupported sync path')
    }
    expect(
      [...h.disk.keys()].filter((k) => !k.startsWith(ROOT) && !['/u', '/home'].includes(k)),
    ).toEqual(['/home/DevDrive', MANIFEST])
  })

  test('names differing only by case or normalization are a collision', async () => {
    remote('a', 'Report.txt', 'F', 'one')
    remote('b', 'report.txt', 'F', 'two')
    await expect(fs.sync(['F'])).rejects.toThrow('Filename collision')
    server.items = [folder('F', 'Projects'), folder('G', 'projects')]
    await expect(fs.sync(['F', 'G'])).rejects.toThrow('Filename collision')
  })

  test('a local file that collides with a remote name is refused', async () => {
    remote('a', 'Report.txt', 'F', 'one')
    local(ROOT + '/Projects/report.txt', 'mine')
    h.disk.set('/home/DevDrive', { kind: 'dir' })
    await expect(fs.sync(['F'])).rejects.toThrow('Filename collision')
  })

  test('symlinked sync folders are refused', async () => {
    h.disk.set('/home/DevDrive', { kind: 'link' })
    await expect(fs.sync(['F'])).rejects.toThrow('Sync folder unavailable')
    h.disk.set('/home/DevDrive', { kind: 'dir' })
    h.disk.set(ROOT, { kind: 'dir' })
    h.disk.set(ROOT + '/Projects', { kind: 'link' })
    await expect(fs.sync(['F'])).rejects.toThrow('Sync folder unavailable')
  })

  test('a synced folder replaced by a symlink stops the next sync', async () => {
    await fs.sync(['F'])
    h.disk.set(ROOT + '/Projects', { kind: 'link' })
    await expect(fs.sync()).rejects.toThrow('Sync folder unavailable')
  })
})

describe('sessions and watching', () => {
  test('signing out during a sync stops it', async () => {
    remote('a', 'a.txt', 'F', 'alpha')
    h.authorized = vi.fn(async (path, init) => {
      if (path === '/api/v1/items') h.epoch = 2
      return api(path, init)
    })
    await expect(fs.sync(['F'])).rejects.toThrow('Session changed')
    expect(h.disk.has(ROOT + '/Projects/a.txt')).toBe(false)
  })

  test('requests after the session changed are not sent', async () => {
    remote('a', 'a.txt', 'F', 'alpha')
    await fs.sync(['F'])
    local(ROOT + '/Projects/new.txt', 'x')
    h.authorized = vi.fn(async (path, init) => {
      if (path === '/api/v1/uploads') h.epoch = 2
      return api(path, init)
    })
    await expect(fs.sync()).rejects.toThrow('Session changed')
    expect(server.requests.filter((r) => r.path.includes('?offset='))).toEqual([])
  })

  test('local changes trigger a debounced sync', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await fs.sync(['F'])
    const [watcher] = h.watchers
    server.requests = []
    watcher.onChange()
    watcher.onChange()
    vi.advanceTimersByTime(2499)
    expect(server.requests).toEqual([])
    vi.advanceTimersByTime(1)
    await vi.waitFor(() => expect(server.requests.length).toBe(1))
    // A sync that already watches the same root keeps the watcher.
    await vi.waitFor(() => expect(fs.syncing()).toBe(false))
    expect(h.watchers).toHaveLength(1)
  })

  test('watcher-triggered failures surface as the sync status', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await fs.sync(['F'])
    const [watcher] = h.watchers
    // The background sync fails; the failure is caught (an unhandled rejection would fail the run).
    h.authorized = vi.fn(async () => new Response(null, { status: 500 }))
    watcher.onChange()
    vi.advanceTimersByTime(2500)
    expect(fs.syncing()).toBe(true)
    await vi.waitFor(() => expect(fs.syncing()).toBe(false))
    expect(h.authorized).toHaveBeenCalledWith('/api/v1/changes', expect.anything())
  })

  test('no sync is started while signed out or busy', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await fs.sync(['F'])
    const [watcher] = h.watchers
    server.requests = []
    h.origin = ''
    watcher.onChange()
    vi.advanceTimersByTime(2500)
    expect(server.requests).toEqual([])
  })

  test('a failing watcher is closed; unwatch cancels a pending sync', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await fs.sync(['F'])
    const [watcher] = h.watchers
    watcher.events.error()
    expect(watcher.close).toHaveBeenCalled()
    await fs.sync()
    expect(h.watchers).toHaveLength(2)
    server.requests = []
    h.watchers[1].onChange()
    fs.unwatch()
    vi.advanceTimersByTime(5000)
    expect(server.requests).toEqual([])
  })

  test('folders are not watched outside macOS', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    await fs.sync(['F'])
    expect(h.watchers).toEqual([])
  })
})
