import { app } from 'electron'
import { join } from 'node:path'
import { createReadStream, watch, type FSWatcher } from 'node:fs'
import { readdir, lstat, mkdir, writeFile, readFile, open, rename, link, unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { authorized, origin, sessionEpoch } from './oauth'
import { checkReplaceable, inUse, replace } from './files'
import {
  plan,
  safeSegment,
  unique,
  windowsName,
  type RecordState,
} from '../../../packages/sync/src/planner'
import type { State, Item, Detail, Listing } from '../../../packages/contracts/src/client'
type Manifest = {
  /** Top-level My Drive folders. */
  folders: string[]
  /** Folders in mounted folders: a whole mount (its root folder) or any folder inside one. */
  mounted?: string[]
  paused: boolean
  files: Record<string, RecordState>
  cursor: number
}
/** Docs, Sheets and Slides stored on a host are edited in DevDrive, not synchronized. */
const NATIVE_FILE = /\.dev(doc|sheet|slides)$/i
/** Lists every page of a mounted folder, refusing to read an offline mount as empty. */
async function browseAll(id: string) {
  const out: Item[] = []
  let after = '',
    first: Listing | undefined
  for (;;) {
    const page = await api<Listing>(
      'browse/' + id + (after ? '?after=' + encodeURIComponent(after) : ''),
    )
    if (!page.mount.available) throw Error(page.mount.name + ' is offline')
    first ??= page
    out.push(...page.items.filter((x) => x.parent === page.folder))
    if (!page.next || page.next === after) return { first, children: out }
    after = page.next
  }
}
let watcher: FSWatcher | undefined,
  watched = '',
  timer: NodeJS.Timeout | undefined,
  // When the last sync ended, for telling its own file events from the person's.
  ended = 0
export function unwatch() {
  watcher?.close()
  watcher = undefined
  watched = ''
  clearTimeout(timer)
}
function observe(root: string) {
  if (watched === root) return
  unwatch()
  const onWindows = process.platform === 'win32'
  if (process.platform !== 'darwin' && !onWindows) return
  watcher = watch(root, { recursive: true }, () => {
    // Windows also reports files being read, so a sync would set off the next one without end. A
    // change made during a sync is picked up by the periodic one.
    if (onWindows && (busy || Date.now() - ended < 1000)) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (!busy && origin)
        void sync().catch(() => {
          status = 'Sync needs attention'
        })
    }, 2500)
  })
  watcher.on('error', unwatch)
  watched = root
}
let activeEpoch = -1,
  previousKey = ''
export function syncing() {
  return busy
}
let status = 'Idle',
  activity: string[] = [],
  busy = false
async function api<T>(path: string, body?: unknown, method = body ? 'POST' : 'GET') {
  if (activeEpoch !== sessionEpoch()) throw Error('Session changed')
  const res = await authorized('/api/v1/' + path, {
    method,
    body: body instanceof Uint8Array ? new Uint8Array(body) : body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) throw Error('Transfer paused · ' + res.status)
  return (await res.json()) as T
}
async function digest(path: string) {
  const hash = createHash('sha256')
  for await (const data of createReadStream(path)) hash.update(data)
  return hash.digest('hex')
}
async function directory(path: string) {
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Sync folder unavailable')
}
async function pull(x: Item, to: string, expected: string) {
  const r = await authorized('/api/v1/download/' + x.id + '?v=' + x.head)
  if (!r.ok || !r.body) throw Error('Download interrupted')
  const temp = to + '.devdrive-' + randomUUID(),
    h = await open(temp, 'wx', 0o600)
  try {
    try {
      await h.writeFile(r.body as unknown as AsyncIterable<Uint8Array>)
      await h.sync()
    } finally {
      await h.close()
    }
    if ((await digest(temp)) !== expected) throw Error('Checksum failed')
    await link(temp, to)
  } finally {
    await unlink(temp).catch(() => {})
  }
}
async function push(path: string, parent: string, name: string, hash: string, x?: Item) {
  const h = await open(path, 'r')
  try {
    const { size } = await h.stat()
    const { id } = await api<{ id: string }>('uploads', { size, parent, name, id: x?.id, base: x?.head })
    try {
      let offset = 0
      for await (const data of h.createReadStream({ highWaterMark: 4194304, autoClose: false })) {
        await api('uploads/' + id + '?offset=' + offset, data, 'PATCH')
        offset += data.length
      }
      const r = await authorized('/api/v1/uploads/' + id, {
        method: 'POST',
        headers: { 'x-sha256': hash },
      })
      if (!r.ok) throw Error('Remote revision changed')
      return {
        id: ((await r.json()) as { result: string }).result,
        head: (x?.head || 0) + 1,
        digest: hash,
      }
    } catch (e) {
      await api('uploads/' + id, undefined, 'DELETE').catch(() => {})
      throw e
    }
  } finally {
    await h.close()
  }
}
export async function sync(folders?: string[], paused?: boolean) {
  if (busy) throw Error('Sync in progress')
  busy = true
  activeEpoch = sessionEpoch()
  try {
    const state = await api<State>('changes')
    const seen = new Set<string>()
    while (state.next) {
      if (seen.has(state.next)) throw Error('Inventory changed')
      seen.add(state.next)
      const p = await api<State>('changes?after=' + state.next)
      state.items.push(...p.items)
      state.next = p.next
    }
    const key = createHash('sha256')
      .update(origin + '/' + state.me.id)
      .digest('hex')
      .slice(0, 16)
    if (key !== previousKey) {
      activity = []
      previousKey = key
    }
    const manifest = join(app.getPath('userData'), key + '.json'),
      base = join(app.getPath('home'), 'DevDrive'),
      root = join(base, key)
    let m: Manifest
    try {
      m = JSON.parse(await readFile(manifest, 'utf8'))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      m = { folders: [], paused: false, files: {}, cursor: 0 }
    }
    const save = async () => {
      await writeFile(manifest + '.tmp', JSON.stringify(m), { mode: 0o600 })
      await replace(manifest + '.tmp', manifest)
    }
    if (folders) {
      if (!m.cursor) {
        await mkdir(base, { recursive: true })
        await directory(base)
        await mkdir(root, { recursive: true })
      }
      // Top-level My Drive folders are in the inventory; anything else must be a mounted folder.
      const drive = new Set(
        state.items.filter((x) => x.kind === 'folder' && !x.parent && !x.mount).map((x) => x.id),
      )
      m.folders = folders.filter((id) => drive.has(id))
      const chains = new Map<string, string[]>()
      for (const id of folders.filter((f) => !drive.has(f))) {
        const changed = Error('Folder access changed · select folders again')
        const page = await api<Listing>('browse/' + id + '?limit=1').catch(() => {
          throw changed
        })
        const at = page.items.findIndex((x) => x.id === id)
        if (page.folder !== id || at < 0 || !page.items[at].mount) throw changed
        chains.set(
          id,
          page.items.slice(0, at + 1).map((x) => x.id),
        )
      }
      // A folder inside another selected folder is already covered by it.
      m.mounted = [...chains.keys()].filter(
        (id) =>
          !chains
            .get(id)!
            .slice(0, -1)
            .some((a) => chains.has(a)),
      )
    }
    if (paused !== undefined) m.paused = paused
    if (folders || paused !== undefined) await save()
    if (!m.paused && (m.folders.length || m.mounted?.length)) {
      await directory(base)
      await directory(root)
      let holds = 0,
        unusable = 0
      const waiting: string[] = []
      const onWindows = process.platform === 'win32'
      const hidden = (name: string) =>
        name.startsWith('.') ||
        name.includes('.devdrive-') ||
        // Explorer's own files, as .DS_Store is on macOS.
        (onWindows && /^(desktop\.ini|thumbs\.db)$/i.test(name))
      const storable = (name: string) => !onWindows || windowsName(name)
      const shown = (t: Item) => !t.trashed && !hidden(t.name)
      // My Drive folders come from the inventory; mounted folders are read page by page.
      const items = state.items.filter((t) => shown(t) && !t.mount)
      type Source = {
        mounted: boolean
        children: (folder: Item) => Promise<Item[]>
        digest: (x: Item) => Promise<string>
      }
      const drive: Source = {
        mounted: false,
        children: async (folder) => items.filter((x) => x.parent === folder.id),
        digest: async (x) =>
          (await api<Detail>('items', { op: 'detail', id: x.id })).revisions.find(
            (v) => v.number === x.head,
          )?.digest || '',
      }
      const host: Source = {
        mounted: true,
        children: async (folder) => (await browseAll(folder.id)).children.filter(shown),
        digest: async (x) => (await api<{ digest: string }>('items', { op: 'digest', id: x.id })).digest,
      }
      async function walk(folder: Item, dir: string, source: Source) {
        const all = await source.children(folder)
        // Left alone rather than stopping the sync; the status says how many there are.
        const nodes = all.filter((n) => storable(n.name))
        unusable += all.length - nodes.length
        unique(nodes.map((n) => n.name))
        await mkdir(dir, { recursive: true })
        await directory(dir)
        const local = (await readdir(dir)).filter(
          (n) => !hidden(n) && storable(n) && !(source.mounted && NATIVE_FILE.test(n)),
        )
        unique([...new Set([...local, ...nodes.map((n) => n.name)])])
        for (const nested of nodes.filter((x) => x.kind === 'folder'))
          await walk(nested, join(dir, safeSegment(nested.name)), source)
        for (const name of new Set([...nodes.map((n) => n.name), ...local])) {
          const x = nodes.find((n) => n.name === name)
          if (x && x.kind !== 'file') continue
          try {
            const op = await file(folder, dir, name, x, source, local.includes(name))
            if (op === 'hold') holds++
            else if (op) {
              activity = [op + ' · ' + name, ...activity].slice(0, 20)
              await save()
            }
          } catch (e) {
            // A mounted file the host is changing, or one that can't be read, waits for the next
            // cycle instead of stopping every other file. So does a file another program has open.
            if (!(source.mounted || inUse(e)) || (e as Error).message === 'Session changed') throw e
            holds++
          }
        }
      }
      /** Plans and applies one file. Returns the transfer made, 'hold', or nothing. */
      async function file(
        folder: Item,
        dir: string,
        name: string,
        x: Item | undefined,
        source: Source,
        present: boolean,
      ) {
        const to = join(dir, safeSegment(name)),
          prev = m.files[to]
        const stat = present ? await lstat(to) : null
        if (stat && !stat.isFile()) return
        const hash = stat ? await digest(to) : undefined
        const remote = x
          ? prev?.id === x.id && prev.head === x.head
            ? prev
            : { id: x.id, head: x.head, digest: await source.digest(x) }
          : undefined
        if (activeEpoch !== sessionEpoch()) throw Error('Session changed')
        const op = plan(prev, hash, remote)
        if (op === 'hold') return 'hold'
        if (op === 'upload' && folder.level > 1 && hash)
          m.files[to] = await push(to, folder.id, name, hash, x)
        else if ((op === 'conflict' || op === 'download') && remote && x) {
          if (hash) {
            await checkReplaceable(to)
            const ready = to + '.devdrive-ready-' + randomUUID()
            await pull(x, ready, remote.digest)
            try {
              if ((await digest(to)) !== hash) throw Error('File changed during download')
              await link(
                to,
                to + '.devdrive-' + (op === 'conflict' ? 'conflict-' : 'previous-') + randomUUID(),
              )
              // Not retried: a version saved while waiting would be overwritten unseen.
              await rename(ready, to)
            } catch (e) {
              await unlink(ready).catch(() => {})
              throw e
            }
          } else await pull(x, to, remote.digest)
          m.files[to] = remote
        } else if (op === 'record' && remote) {
          m.files[to] = remote
          return
        } else return 'hold'
        return op
      }
      const chosen = items.filter((x) => m.folders.includes(x.id) && x.kind === 'folder' && !x.parent)
      const roots = chosen.filter((x) => storable(x.name))
      unusable += chosen.length - roots.length
      // Mounted selections sync under the mount's name, beside the My Drive folders.
      const selected: { folder: Item; dir: string; top: string }[] = []
      for (const id of m.mounted ?? []) {
        let page: Listing
        try {
          page = await api<Listing>('browse/' + id + '?limit=1')
        } catch {
          waiting.push('a mounted folder is unavailable')
          continue
        }
        const s = page.mount
        if (!s.available) waiting.push(s.name + ' is offline')
        else if (!s.sync) waiting.push('sync is off for ' + s.name)
        if (!s.available || !s.sync) continue
        const at = page.items.findIndex((x) => x.id === id)
        if (page.folder !== id || at < 0) {
          waiting.push('a mounted folder is unavailable')
          continue
        }
        const chain = page.items.slice(0, at + 1)
        if (!chain.every((n) => storable(n.name))) {
          unusable++
          continue
        }
        selected.push({
          folder: chain[at],
          dir: join(root, ...chain.map((n) => safeSegment(n.name))),
          top: chain[0].name,
        })
      }
      unique([...roots.map((x) => x.name), ...new Set(selected.map((s) => s.top))])
      if (m.cursor && !folders) for (const f of roots) await directory(join(root, safeSegment(f.name)))
      if (chosen.length !== m.folders.length) throw Error('Folder access changed · select folders again')
      for (const f of roots) await walk(f, join(root, safeSegment(f.name)), drive)
      for (const s of selected)
        try {
          await walk(s.folder, s.dir, host)
        } catch (e) {
          if ((e as Error).message === 'Session changed') throw e
          waiting.push(s.folder.name + ': ' + (e as Error).message)
        }
      observe(root)
      m.cursor = state.cursor || 1
      await save()
      status =
        [
          holds ? holds + ' files need review' : '',
          unusable ? unusable + ' skipped, with names Windows can’t use' : '',
          waiting.length ? 'Waiting: ' + waiting.join(', ') : '',
        ]
          .filter(Boolean)
          .join(' · ') || 'Up to date'
    } else {
      unwatch()
      status = m.paused ? 'Paused' : 'Choose folders'
    }
    return { root, folders: [...m.folders, ...(m.mounted ?? [])], paused: m.paused, status, activity }
  } finally {
    busy = false
    ended = Date.now()
  }
}
