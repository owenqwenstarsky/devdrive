import { app } from 'electron'
import { join } from 'node:path'
import { createReadStream, watch, type FSWatcher } from 'node:fs'
import { readdir, lstat, mkdir, writeFile, readFile, open, rename, link, unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { authorized, origin, sessionEpoch } from './oauth'
import { plan, safeSegment, unique, type RecordState } from '../../../packages/sync/src/planner'
import type { State, Item, Detail } from '../../../packages/contracts/src/client'
type Manifest = {
  folders: string[]
  paused: boolean
  files: Record<string, RecordState>
  cursor: number
}
let watcher: FSWatcher | undefined,
  watched = '',
  timer: NodeJS.Timeout | undefined
export function unwatch() {
  watcher?.close()
  watcher = undefined
  watched = ''
  clearTimeout(timer)
}
function observe(root: string) {
  if (watched === root) return
  unwatch()
  if (process.platform !== 'darwin') return
  watcher = watch(root, { recursive: true }, () => {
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
      await rename(manifest + '.tmp', manifest)
    }
    if (folders) {
      if (!m.cursor) {
        await mkdir(base, { recursive: true })
        await directory(base)
        await mkdir(root, { recursive: true })
      }
      m.folders = folders
    }
    if (paused !== undefined) m.paused = paused
    if (folders || paused !== undefined) await save()
    if (!m.paused && m.folders.length) {
      await directory(base)
      await directory(root)
      let holds = 0
      const items = state.items.filter(
        // Mounted folders are not synchronized yet; they need opt-in selective sync first.
        (t) => !t.trashed && !t.mount && !t.name.startsWith('.') && !t.name.includes('.devdrive-'),
      )
      async function walk(folder: Item, dir: string) {
        const nodes = items.filter((x) => x.parent === folder.id)
        unique(nodes.map((n) => n.name))
        await mkdir(dir, { recursive: true })
        await directory(dir)
        const local = (await readdir(dir)).filter((n) => !n.startsWith('.') && !n.includes('.devdrive-'))
        unique([...new Set([...local, ...nodes.map((n) => n.name)])])
        for (const nested of nodes.filter((x) => x.kind === 'folder'))
          await walk(nested, join(dir, safeSegment(nested.name)))
        for (const name of new Set([...nodes.map((n) => n.name), ...local])) {
          const x = nodes.find((n) => n.name === name)
          if (x && x.kind !== 'file') continue
          const to = join(dir, safeSegment(name)),
            prev = m.files[to]
          const stat = local.includes(name) ? await lstat(to) : null
          if (stat && !stat.isFile()) continue
          const hash = stat ? await digest(to) : undefined
          const remote = x
            ? prev?.id === x.id && prev.head === x.head
              ? prev
              : {
                  id: x.id,
                  head: x.head,
                  digest:
                    (await api<Detail>('items', { op: 'detail', id: x.id })).revisions.find(
                      (v) => v.number === x.head,
                    )?.digest || '',
                }
            : undefined
          if (activeEpoch !== sessionEpoch()) throw Error('Session changed')
          const op = plan(prev, hash, remote)
          if (op === 'hold') {
            holds++
            continue
          }
          if (op === 'upload' && folder.level > 1 && hash)
            m.files[to] = await push(to, folder.id, name, hash, x)
          else if ((op === 'conflict' || op === 'download') && remote && x) {
            if (hash) {
              const ready = to + '.devdrive-ready-' + randomUUID()
              await pull(x, ready, remote.digest)
              if ((await digest(to)) !== hash) throw Error('File changed during download')
              await link(
                to,
                to + '.devdrive-' + (op === 'conflict' ? 'conflict-' : 'previous-') + randomUUID(),
              )
              await rename(ready, to)
            } else await pull(x, to, remote.digest)
            m.files[to] = remote
          } else if (op === 'record' && remote) {
            m.files[to] = remote
            continue
          } else {
            holds++
            continue
          }
          activity = [op + ' · ' + name, ...activity].slice(0, 20)
          await save()
        }
      }
      const roots = items.filter((x) => m.folders.includes(x.id) && x.kind === 'folder' && !x.parent)
      unique(roots.map((x) => x.name))
      if (m.cursor && !folders) for (const f of roots) await directory(join(root, safeSegment(f.name)))
      if (roots.length !== m.folders.length) throw Error('Folder access changed · select folders again')
      for (const f of roots) await walk(f, join(root, safeSegment(f.name)))
      observe(root)
      m.cursor = state.cursor || 1
      await save()
      status = holds ? holds + ' files need review' : 'Up to date'
    } else {
      unwatch()
      status = m.paused ? 'Paused' : 'Choose folders'
    }
    return { root, folders: m.folders, paused: m.paused, status, activity }
  } finally {
    busy = false
  }
}
