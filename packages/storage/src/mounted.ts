// Mounted folder storage adapter. The host filesystem is authoritative for content; DevDrive
// keeps Item rows plus MountedEntry identity metadata so stars, trash and links keep working.
// Callers authorize every request in the domain layer before calling these functions.
import { dirname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { Item, Mount, MountedEntry } from '@prisma/client'
import { db, write, type Tx } from '../../database/src/client'
import { path } from '../../domain/src/access'
import { stamp } from '../../domain/src/attribution'
import {
  check,
  Fault,
  indexable,
  isNativeKind,
  mountedKind,
  mountOwner,
  nativeName,
} from '../../domain/src/policy'
import { fs, fsFault, type Entry, type Stat } from './fs'
import { hidden, inside, joinRel, keepBoth, RESERVED, root, segment, under } from './paths'
import { archive, respond } from './local'
import { record, settle } from './operations'

export const PAGE = 500
const uuid = /^[a-f0-9-]{36}$/
const now = () => new Date()

// Identity and availability ----------------------------------------------------------------

export type Probe =
  | { ok: true; base: string; dev: string; ino: string; moved: boolean }
  | { ok: false; error: string; mismatch?: boolean }
/**
 * Checks that a mount's directory exists, stays inside its configured root and is the same
 * filesystem object that was registered. An empty directory left behind by a detached disk is
 * therefore reported as unavailable instead of being read as an empty folder.
 */
export async function probe(m: Mount, trust = false): Promise<Probe> {
  const r = root(m.root)
  if (!r) return { ok: false, error: 'Storage root “' + m.root + '” is not configured' }
  let st: Stat, base: string
  try {
    const abs = under(r.path, m.path)
    st = await fs().lstat(abs)
    if (st.kind !== 'dir') return { ok: false, error: 'The registered location is not a directory' }
    base = await fs().realpath(abs)
    if (!inside(await fs().realpath(r.path), base))
      return { ok: false, error: 'The directory resolves outside its storage root' }
  } catch (e) {
    const code = (e as { code?: string }).code
    return { ok: false, error: code === 'ENOENT' ? 'Directory not found' : 'Directory unreadable' }
  }
  if (trust || (st.dev === m.device && st.ino === m.inode))
    return { ok: true, base, dev: st.dev, ino: st.ino, moved: false }
  if (m.writable)
    try {
      const marker = JSON.parse((await fs().readFile(join(base, RESERVED, 'mount.json'))).toString())
      if (marker.id === m.id) return { ok: true, base, dev: st.dev, ino: st.ino, moved: true }
    } catch {}
  return {
    ok: false,
    mismatch: true,
    error: 'Unexpected filesystem at this location. An administrator must confirm it.',
  }
}
export async function markOffline(m: Mount, error: string) {
  await write(async (tx) => {
    const cur = await tx.mount.findUnique({ where: { id: m.id } })
    if (!cur) return
    await tx.mount.update({
      where: { id: m.id },
      data: { available: false, error, checked: now(), retries: cur.available ? 0 : cur.retries },
    })
    if (cur.available)
      await tx.change.create({ data: { actor: 'filesystem', action: 'mount-offline', mount: m.id } })
  })
}
export async function markOnline(m: Mount, p: Extract<Probe, { ok: true }>) {
  await write(async (tx) => {
    const cur = await tx.mount.findUnique({ where: { id: m.id } })
    if (!cur) return
    await tx.mount.update({
      where: { id: m.id },
      data: {
        available: true,
        error: null,
        seen: now(),
        checked: now(),
        retries: 0,
        device: p.dev,
        inode: p.ino,
      },
    })
    if (!cur.available) {
      await tx.change.create({ data: { actor: 'filesystem', action: 'mount-online', mount: m.id } })
      await tx.job.upsert({
        where: { type_key: { type: 'mount-scan', key: m.id } },
        create: { type: 'mount-scan', key: m.id },
        update: {},
      })
    }
  })
}
/** Returns the verified real base directory or throws 503 after recording the outage. */
export async function connect(m: Mount) {
  check(!m.disabled, 'Item unavailable', 404)
  const p = await probe(m)
  if (!p.ok) {
    await markOffline(m, p.error)
    throw new Fault('This mounted folder is unavailable. Try again later.', 503)
  }
  if (!m.available || p.moved || Date.now() - m.seen.getTime() > 60000) await markOnline(m, p)
  return p.base
}
export async function mountOf(tx: Tx, x: { mount: string | null }) {
  check(x.mount, 'Item unavailable', 404)
  return tx.mount.findUniqueOrThrow({ where: { id: x.mount } })
}

// Locations ----------------------------------------------------------------------------------

export const trashDir = (base: string, entry: string) => {
  check(uuid.test(entry), 'Invalid trash entry', 400)
  return join(base, RESERVED, 'trash', entry)
}
export type Location = { abs: string; rel: string; trashed: boolean }
/**
 * Resolves an item's current physical path from its chain of names. Items below a trashed
 * folder resolve inside that folder's trash entry. Every segment is validated again here.
 */
export async function locate(tx: Tx, base: string, x: { id: string }): Promise<Location> {
  const chain = await path(tx, x.id)
  const below: string[] = []
  for (let i = 0; i < chain.length - 1; i++) {
    const n = chain[i]
    if (n.trashed) {
      const e = await tx.mountTrashEntry.findUnique({ where: { item: n.id } })
      check(e, 'Trash record missing', 409)
      const rest = [n.name, ...below.slice().reverse()].map(segment)
      return {
        abs: join(trashDir(base, e.id), ...rest),
        rel: joinRel(RESERVED, 'trash', e.id, ...rest),
        trashed: true,
      }
    }
    below.push(n.name)
  }
  const rel = below.reverse().join('/')
  return { abs: under(base, rel), rel, trashed: false }
}
/**
 * Validates containment at operation time: the parent directory must resolve inside the
 * mount, and the target itself must not be a link or special file.
 */
export async function safe(base: string, abs: string, allowMissing = false) {
  try {
    // The base itself was verified by probe(); every other path must stay beneath it.
    if (abs !== base) check(inside(base, await fs().realpath(dirname(abs))), 'Unsafe path', 403)
    const st = await fs().lstat(abs)
    check(st.kind === 'file' || st.kind === 'dir', 'Links and special files are not supported', 403)
    return st
  } catch (e) {
    if (allowMissing && (e as { code?: string }).code === 'ENOENT') return null
    fsFault(e)
  }
}
export async function exists(abs: string) {
  try {
    return await fs().lstat(abs)
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') return null
    fsFault(e)
  }
}

// Listing and reconciliation -----------------------------------------------------------------

export type RepoKind = 'work' | 'bare'
/**
 * Reads a directory: supported entries in code-point order, skipping links and reserved names,
 * plus the kind of Git repository the directory holds. Git internals are never listed: `.git`
 * is skipped even when hidden files are shown, and a bare repository lists nothing. `git` says
 * whether the directory holds anything named `.git`, usable as a repository or not.
 */
export async function read(
  m: Mount,
  abs: string,
): Promise<{ names: string[]; repo: RepoKind | null; git: boolean }> {
  let rows
  try {
    rows = await fs().readdir(abs)
  } catch (e) {
    fsFault(e)
  }
  const repo = await repoKind(abs, rows)
  const names =
    repo === 'bare'
      ? []
      : rows
          .filter(
            (e) =>
              (e.kind === 'file' || e.kind === 'dir') &&
              e.name.toLowerCase() !== '.git' &&
              (m.hidden || !hidden(e.name)) &&
              valid(e.name),
          )
          .map((e) => e.name)
          .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return { names, repo, git: rows.some((e) => e.name.toLowerCase() === '.git') }
}
export async function listing(m: Mount, abs: string) {
  return (await read(m, abs)).names
}
/**
 * A work tree has a `.git` directory (not a file or link, which can point outside the mount);
 * a bare repository has HEAD, config, objects and refs at its top level.
 */
async function repoKind(abs: string, rows: Entry[]): Promise<RepoKind | null> {
  const has = (name: string, kind: Entry['kind']) => rows.some((e) => e.name === name && e.kind === kind)
  if (has('.git', 'dir')) return (await gitDir(join(abs, '.git'))) ? 'work' : null
  if (has('HEAD', 'file') && has('config', 'file') && has('objects', 'dir') && has('refs', 'dir'))
    return (await gitDir(abs)) ? 'bare' : null
  return null
}
/** True for a self-contained Git directory: HEAD names a ref or commit, and no objects or refs are borrowed from elsewhere. */
async function gitDir(dir: string) {
  try {
    if (await exists(join(dir, 'objects', 'info', 'alternates'))) return false
    if (await exists(join(dir, 'commondir'))) return false
    const head = await exists(join(dir, 'HEAD'))
    if (head?.kind !== 'file' || head.size > 4096) return false
    const text = (await fs().readFile(join(dir, 'HEAD'))).toString('utf8')
    return /^(ref: refs\/\S+|[0-9a-f]{40}|[0-9a-f]{64})\s*$/.test(text)
  } catch {
    return false
  }
}
/** True when a directory is a bare Git repository, checked without listing it. */
export async function bare(abs: string) {
  const kind = async (n: string) => (await exists(join(abs, n)).catch(() => null))?.kind
  return (
    (await kind('HEAD')) === 'file' &&
    (await kind('config')) === 'file' &&
    (await kind('objects')) === 'dir' &&
    (await kind('refs')) === 'dir' &&
    (await gitDir(abs))
  )
}
/** Repository kind of a directory, checked without listing it (a few lstat calls). */
async function detect(abs: string): Promise<RepoKind | null> {
  const git = await exists(join(abs, '.git')).catch(() => null)
  if (git?.kind === 'dir') return (await gitDir(join(abs, '.git'))) ? 'work' : null
  return (await bare(abs)) ? 'bare' : null
}
/** Repository kinds of the directories in a batch, so a listing can badge repositories in it. */
async function detectAll(abs: string, seen: Seen[]) {
  const out = new Map<string, RepoKind | null>()
  for (const s of seen) if (s.st.kind === 'dir') out.set(s.name, await detect(join(abs, s.name)))
  return out
}
/** Records the repository kind found when a folder was listed. */
async function noteRepo(tx: Tx, item: string, repo: RepoKind | null) {
  const e = await tx.mountedEntry.findUnique({ where: { item } })
  if (e && (e.repo ?? null) !== repo) await tx.mountedEntry.update({ where: { item }, data: { repo } })
}
async function noteRepos(tx: Tx, rows: Item[], repos: Map<string, RepoKind | null>) {
  for (const x of rows)
    if (x.kind === 'folder' && repos.has(x.name)) await noteRepo(tx, x.id, repos.get(x.name)!)
}
function valid(n: string) {
  try {
    return segment(n) === n
  } catch {
    return false
  }
}
export type Seen = { name: string; st: Stat }
/** Reads identity for a set of names, skipping entries that vanish or turn into links. */
export async function inspect(abs: string, names: string[]) {
  const out: Seen[] = []
  for (const name of names)
    try {
      const st = await fs().lstat(join(abs, name))
      if (st.kind === 'file' || st.kind === 'dir') out.push({ name, st })
    } catch {}
  return out
}
const entryData = (st: Stat) => ({
  dir: st.kind === 'dir',
  device: st.dev,
  inode: st.ino,
  mtime: new Date(Math.floor(st.mtimeMs)),
  size: BigInt(st.kind === 'file' ? st.size : 0),
  mode: st.mode,
})
/** Creates the Item and identity row for a newly discovered or created filesystem entry. */
export async function index(tx: Tx, m: Mount, parent: string, name: string, st: Stat) {
  const x = await tx.item.create({
    data: {
      name,
      parent,
      kind: mountedKind(name, st.kind === 'dir'),
      owner: mountOwner(m.id),
      mount: m.id,
      size: st.kind === 'file' ? st.size : 0,
      head: st.kind === 'file' ? 1 : 0,
      updated: new Date(Math.floor(st.mtimeMs)),
    },
  })
  await tx.mountedEntry.create({ data: { item: x.id, mount: m.id, ...entryData(st) } })
  return x
}
/**
 * Queues full-text indexing for mounted files whose current version has no search text yet.
 * Called wherever mounted files appear or change, and by every reconciliation as a backstop,
 * so content changed while a mount was offline is indexed once it reconnects.
 */
export async function queueIndex(
  tx: Tx,
  items: Pick<Item, 'id' | 'kind' | 'name' | 'head' | 'mount'>[],
) {
  const files = items.filter(
    (x) => x.mount && x.head > 0 && ((x.kind === 'file' && indexable(x.name)) || isNativeKind(x.kind)),
  )
  if (!files.length) return
  const done = new Map(
    (await tx.preview.findMany({ where: { item: { in: files.map((x) => x.id) } } })).map((p) => [
      p.item,
      p.head,
    ]),
  )
  for (const x of files) {
    if (done.get(x.id) === x.head) continue
    const key = x.mount + ':' + x.id + ':' + x.head
    await tx.job.upsert({
      where: { type_key: { type: 'mount-index', key } },
      create: { type: 'mount-index', key },
      update: {},
    })
  }
}
/** Refreshes identity metadata after DevDrive itself changed an entry. */
export async function refreshEntry(tx: Tx, item: string, st: Stat) {
  await tx.mountedEntry.update({ where: { item }, data: { ...entryData(st), missing: null } })
}
/**
 * Applies observed directory entries to metadata. Same name and inode keeps the item and
 * records content changes. A different inode under a known name is a replacement and gets a
 * new item. An inode that left its previous location is a confirmed move and keeps its item.
 * With `all`, children absent from the directory are marked missing, never deleted here.
 */
export async function reconcile(
  tx: Tx,
  m: Mount,
  folder: { id: string },
  seen: Seen[],
  all: Set<string> | null,
  base: string,
) {
  const children = await tx.item.findMany({ where: { parent: folder.id, trashed: null } })
  const entries = new Map(
    (await tx.mountedEntry.findMany({ where: { item: { in: children.map((c) => c.id) } } })).map((e) => [
      e.item,
      e,
    ]),
  )
  const byName = new Map<string, Item[]>()
  for (const c of children) byName.set(c.name, [...(byName.get(c.name) || []), c])
  const out: Item[] = [],
    changed: string[] = [],
    touched = new Set<string>()
  let external = false
  for (const { name, st } of seen) {
    const dir = st.kind === 'dir'
    const candidates = byName.get(name) || []
    let x = candidates.find((c) => {
      const e = entries.get(c.id)
      return e && e.device === st.dev && e.inode === st.ino && e.dir === dir
    })
    if (x) {
      const e = entries.get(x.id)!
      const modified =
        !dir && (e.size !== BigInt(st.size) || e.mtime.getTime() !== Math.floor(st.mtimeMs))
      if (modified || e.missing) external = true
      if (modified || e.missing || e.mode !== st.mode) await refreshEntry(tx, x.id, st)
      // Files indexed before native kinds were recognized pick up their kind here.
      const kind = mountedKind(name, dir)
      if (modified || kind !== x.kind) {
        x = await tx.item.update({
          where: { id: x.id },
          data: modified
            ? {
                kind,
                head: x.head + 1,
                size: st.size,
                updated: new Date(Math.floor(st.mtimeMs)),
              }
            : { kind },
        })
        if (modified) changed.push(x.id)
      }
      touched.add(x.id)
      out.push(x)
      continue
    }
    for (const c of candidates) {
      const e = entries.get(c.id)
      if (e && !e.missing) {
        await tx.mountedEntry.update({ where: { item: c.id }, data: { missing: now() } })
        external = true
      }
    }
    const previous = await tx.mountedEntry.findMany({
      where: { mount: m.id, device: st.dev, inode: st.ino, dir },
    })
    let moved: Item | null = null
    for (const p of previous)
      if (!touched.has(p.item) && (await relocated(tx, base, p))) {
        moved = await tx.item.findUnique({ where: { id: p.item } })
        if (moved) break
      }
    if (moved) {
      if (moved.trashed) await tx.mountTrashEntry.deleteMany({ where: { item: moved.id } })
      moved = await tx.item.update({
        where: { id: moved.id },
        data: {
          parent: folder.id,
          name,
          trashed: null,
          // A host rename that changes the extension changes the kind.
          ...(dir
            ? {}
            : {
                kind: mountedKind(name, false),
                size: st.size,
                updated: new Date(Math.floor(st.mtimeMs)),
              }),
        },
      })
      await refreshEntry(tx, moved.id, st)
      out.push(moved)
      touched.add(moved.id)
    } else {
      const created = await index(tx, m, folder.id, name, st)
      out.push(created)
      touched.add(created.id)
    }
    external = true
  }
  if (all)
    for (const c of children) {
      const e = entries.get(c.id)
      if (all.has(c.name) || touched.has(c.id) || !e || e.missing) continue
      if ((await tx.item.findUnique({ where: { id: c.id } }))?.parent !== folder.id) continue
      await tx.mountedEntry.update({ where: { item: c.id }, data: { missing: now() } })
      external = true
    }
  if (changed.length) await tx.preview.deleteMany({ where: { item: { in: changed } } })
  if (external)
    await tx.change.create({
      data: { actor: 'filesystem', action: 'external', item: folder.id, mount: m.id },
    })
  // Each file changed on the host gets its own activity entry.
  for (const id of changed.slice(0, 200))
    await tx.change.create({ data: { actor: 'filesystem', action: 'external', item: id, mount: m.id } })
  await queueIndex(tx, out)
  return out
}
/** True when the recorded location no longer holds this inode. */
async function relocated(tx: Tx, base: string, e: MountedEntry) {
  const x = await tx.item.findUnique({ where: { id: e.item } })
  if (!x) return false
  try {
    const loc = await locate(tx, base, x)
    const st = await fs().lstat(loc.abs)
    return !(st.dev === e.device && st.ino === e.inode)
  } catch (err) {
    const code = (err as { code?: string }).code
    return code === 'ENOENT' || code === 'ENOTDIR'
  }
}
/** Reads one directory page from disk and reconciles it under the write lock. */
export async function page(m: Mount, base: string, folder: Item, after = '', limit = PAGE) {
  const loc = await locate(db, base, folder)
  check(!loc.trashed, 'Item unavailable', 404)
  await safe(base, loc.abs)
  const { names, repo } = await read(m, loc.abs)
  const start = after ? names.findIndex((n) => n > after) : 0
  const slice = start < 0 ? [] : names.slice(start, start + limit)
  const seen = await inspect(loc.abs, slice)
  const repos = await detectAll(loc.abs, seen)
  const all = new Set(names)
  const rows = await write(async (tx) => {
    await noteRepo(tx, folder.id, repo)
    const out = await reconcile(tx, m, folder, seen, all, base)
    await noteRepos(tx, out, repos)
    return out
  })
  const order = new Map(slice.map((n, i) => [n, i]))
  rows.sort((a, b) => order.get(a.name)! - order.get(b.name)!)
  const more = start >= 0 && start + limit < names.length
  return { items: rows, next: more ? slice.at(-1)! : null, total: names.length }
}
/** Reconciles a whole directory in bounded batches. Used by background scans. */
export async function sweep(m: Mount, base: string, folder: Item) {
  const loc = await locate(db, base, folder)
  if (loc.trashed) return { entries: 0, dirs: [] as string[] }
  await safe(base, loc.abs)
  const { names, repo } = await read(m, loc.abs)
  await write((tx) => noteRepo(tx, folder.id, repo))
  for (let i = 0; i < names.length; i += PAGE) {
    const seen = await inspect(loc.abs, names.slice(i, i + PAGE))
    const repos = await detectAll(loc.abs, seen)
    await write(async (tx) => noteRepos(tx, await reconcile(tx, m, folder, seen, null, base), repos))
  }
  await write((tx) => reconcile(tx, m, folder, [], new Set(names), base))
  return { entries: names.length }
}
/**
 * Finds or indexes the folder items along a relative path. With `create`, missing directories
 * are created first (used when restoring into a parent that no longer exists).
 */
export async function folders(m: Mount, base: string, rel: string, create = false) {
  let current = await db.item.findUniqueOrThrow({ where: { id: m.item } })
  let abs = base
  for (const name of rel ? rel.split('/').map(segment) : []) {
    abs = join(abs, name)
    const known = await db.item.findFirst({
      where: { parent: current.id, name, trashed: null, kind: 'folder' },
    })
    const entry = known && (await db.mountedEntry.findUnique({ where: { item: known.id } }))
    let st = await exists(abs)
    if (!st && create) {
      await safe(base, abs, true)
      try {
        await fs().mkdir(abs)
      } catch (e) {
        if ((e as { code?: string }).code !== 'EEXIST') fsFault(e)
      }
      st = await exists(abs)
    }
    if (!st || st.kind !== 'dir') return null
    if (known && entry && !entry.missing && entry.inode === st.ino && entry.device === st.dev) {
      current = known
      continue
    }
    const parent = current
    const s = st
    current = (await write((tx) => reconcile(tx, m, parent, [{ name, st: s }], null, base)))[0]
  }
  return current
}

// Download ---------------------------------------------------------------------------------

/**
 * Streams a mounted file. With `exact`, the file must also still have the size and modification
 * time recorded for its current version, so a public link never serves later content.
 */
export async function download(x: Item, r: Request, exact = false) {
  check(x.kind === 'file' || isNativeKind(x.kind), 'Item unavailable', 404)
  const m = await mountOf(db, x)
  const base = await connect(m)
  const loc = await locate(db, base, x)
  const st = (await safe(base, loc.abs))!
  const entry = await db.mountedEntry.findUnique({ where: { item: x.id } })
  check(
    st.kind === 'file' && entry && entry.device === st.dev && entry.inode === st.ino,
    'This file changed on the host. Refresh to continue.',
    409,
  )
  if (exact)
    check(
      entry.size === BigInt(st.size) && entry.mtime.getTime() === Math.floor(st.mtimeMs),
      'This file changed after the link was created',
      410,
    )
  if (new URL(r.url).searchParams.has('archive')) return Response.json(await archive(loc.abs))
  return respond(x.name, st.size, r, (start, end) => fs().read(loc.abs, start, end))
}

// In-mount changes ------------------------------------------------------------------------------

/** Names currently present in a directory, including hidden and unsupported ones. */
export async function taken(abs: string) {
  try {
    return new Set((await fs().readdir(abs)).map((e) => e.name.normalize('NFC').toLowerCase()))
  } catch (e) {
    fsFault(e)
  }
}
export const freeName = async (dir: string, name: string) => {
  const used = await taken(dir)
  return keepBoth(name, (n) => used.has(n.toLowerCase()))
}
/**
 * Places a staged or copied file without ever replacing an existing entry. Hard links fail
 * with EEXIST when the destination appears concurrently. Filesystems without hard links fall
 * back to a checked rename.
 */
export async function place(from: string, dir: string, name: string) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const to = join(dir, name)
    try {
      await fs().link(from, to)
      await fs().unlink(from)
      return name
    } catch (e) {
      const code = (e as { code?: string }).code
      if (code === 'EEXIST') {
        name = await freeName(dir, name)
        continue
      }
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK'].includes(code || '')) fsFault(e)
      if (await exists(to)) {
        name = await freeName(dir, name)
        continue
      }
      try {
        await fs().rename(from, to)
      } catch (err) {
        fsFault(err)
      }
      return name
    }
  }
  throw new Fault('Couldn’t choose a free name', 409)
}
export async function mkdir(actor: string, m: Mount, base: string, parent: Item, wanted: string) {
  const loc = await locate(db, base, parent)
  check(!loc.trashed, 'Item unavailable', 404)
  await safe(base, loc.abs)
  let name = await freeName(loc.abs, segment(wanted))
  const op = await record({ mount: m.id, kind: 'mkdir', actor, target: joinRel(loc.rel, name) })
  for (;;)
    try {
      await fs().mkdir(join(loc.abs, name))
      break
    } catch (e) {
      if ((e as { code?: string }).code !== 'EEXIST') {
        await settle(op.id, 'failed', String((e as Error).message))
        fsFault(e)
      }
      name = await freeName(loc.abs, name)
    }
  const st = (await exists(join(loc.abs, name)))!
  return write(async (tx) => {
    const x = await index(tx, m, parent.id, name, st)
    await settle(op.id, 'done', undefined, tx)
    await tx.change.create({ data: stamp({ actor, action: 'create', item: x.id, mount: m.id }) })
    return x
  })
}
/**
 * Renames or moves an item inside one mount. Conflicts default to Keep both. Replace is
 * handled by the caller, which moves the existing entry to trash first.
 */
export async function relocate(
  actor: string,
  m: Mount,
  base: string,
  x: Item,
  destination: Item,
  wanted: string,
  mode: 'keep' | 'fail',
) {
  const from = await locate(db, base, x),
    to = await locate(db, base, destination)
  check(!from.trashed && !to.trashed, 'Item unavailable', 404)
  const st = (await safe(base, from.abs))!
  await safe(base, to.abs)
  const entry = await db.mountedEntry.findUnique({ where: { item: x.id } })
  check(entry?.inode === st.ino, 'This item changed on the host. Refresh to continue.', 409)
  // Native files keep their extension, so they can't become plain files by accident.
  let name = segment(nativeName(wanted, x.kind))
  const target = await exists(join(to.abs, name))
  // A case-only rename on a case-insensitive filesystem resolves to the same inode.
  const self = !!target && target.ino === st.ino && target.dev === st.dev
  if (target && !self) {
    check(mode === 'keep', 'An item named “' + name + '” already exists', 409)
    name = await freeName(to.abs, name)
  }
  const op = await record({
    mount: m.id,
    kind: destination.id === x.parent ? 'rename' : 'move',
    item: x.id,
    actor,
    source: from.rel,
    target: joinRel(to.rel, name),
  })
  try {
    // Files keep their inode through a hard link, which refuses to replace a concurrent entry.
    if (st.kind === 'file' && !self) name = await place(from.abs, to.abs, name)
    else {
      const late = await exists(join(to.abs, name))
      if (late && !(late.ino === st.ino && late.dev === st.dev))
        throw Object.assign(new Error('exists'), { code: 'EEXIST' })
      await fs().rename(from.abs, join(to.abs, name))
    }
  } catch (e) {
    await settle(op.id, 'failed', String((e as Error).message))
    fsFault(e)
  }
  return write(async (tx) => {
    const moved = await tx.item.update({ where: { id: x.id }, data: { parent: destination.id, name } })
    await settle(op.id, 'done', undefined, tx)
    await tx.change.create({
      data: stamp({ actor, action: op.kind, item: x.id, mount: m.id }),
    })
    // A rename can make a file indexable (for example notes → notes.md).
    await queueIndex(tx, [moved])
    return moved
  })
}
/** Copies a file within a mount using a kernel copy, so memory use stays bounded. */
export async function copy(actor: string, m: Mount, base: string, x: Item, wanted: string) {
  check(
    x.kind === 'file' || isNativeKind(x.kind),
    'Only files can be duplicated in mounted folders for now',
    400,
  )
  const loc = await locate(db, base, x)
  check(!loc.trashed, 'Item unavailable', 404)
  await safe(base, loc.abs)
  const dir = dirname(loc.abs)
  const staging = join(base, RESERVED, 'uploads', randomUUID() + '.part')
  const op = await record({ mount: m.id, kind: 'copy', actor, source: loc.rel })
  let name: string
  try {
    await fs().mkdir(dirname(staging), true)
    await fs().copyFile(loc.abs, staging)
    name = await place(
      staging,
      dir,
      await freeName(dir, segment(nativeName(wanted || 'Copy of ' + x.name, x.kind))),
    )
  } catch (e) {
    await fs()
      .unlink(staging)
      .catch(() => {})
    await settle(op.id, 'failed', String((e as Error).message))
    fsFault(e)
  }
  const st = (await exists(join(dir, name)))!
  return write(async (tx) => {
    const created = await index(tx, m, x.parent!, name, st)
    await settle(op.id, 'done', undefined, tx)
    await tx.change.create({ data: stamp({ actor, action: 'copy', item: created.id, mount: m.id }) })
    await queueIndex(tx, [created])
    return created
  })
}
/**
 * Creates an empty DevDrive Doc, Sheet or Slides file. Its name always carries the kind's extension,
 * and an empty file opens as a blank document until the first version is saved.
 */
export async function createNative(
  actor: string,
  m: Mount,
  base: string,
  parent: Item,
  wanted: string,
  kind: string,
) {
  check(isNativeKind(kind), 'Choose a document, spreadsheet or presentation', 400)
  const loc = await locate(db, base, parent)
  check(!loc.trashed, 'Item unavailable', 404)
  await safe(base, loc.abs)
  const staging = join(base, RESERVED, 'uploads', randomUUID() + '.part')
  const wantedName = await freeName(loc.abs, segment(nativeName(wanted, kind)))
  const op = await record({ mount: m.id, kind: 'create', actor, target: joinRel(loc.rel, wantedName) })
  let name: string
  try {
    await fs().mkdir(dirname(staging), true)
    await fs().writeAt(staging, Buffer.alloc(0), 0)
    name = await place(staging, loc.abs, wantedName)
    await fs()
      .chmod(join(loc.abs, name), 0o644)
      .catch(() => {})
  } catch (e) {
    await fs()
      .unlink(staging)
      .catch(() => {})
    await settle(op.id, 'failed', String((e as Error).message))
    fsFault(e)
  }
  const st = (await exists(join(loc.abs, name)))!
  return write(async (tx) => {
    const x = await index(tx, m, parent.id, name, st)
    await settle(op.id, 'done', undefined, tx)
    await tx.change.create({ data: stamp({ actor, action: 'create', item: x.id, mount: m.id }) })
    return x
  })
}

// Desktop sync -------------------------------------------------------------------------------

/**
 * SHA-256 of a mounted file's current content, cached on its entry for the head it was computed
 * for. The file must keep its identity, size and modification time while it is read, otherwise
 * the host is still changing it and the caller should try again later.
 */
export async function digest(base: string, x: Item) {
  const e = await db.mountedEntry.findUnique({ where: { item: x.id } })
  check(e && !e.missing, 'File unavailable', 404)
  if (e.digest && e.hashed === x.head) return e.digest
  const loc = await locate(db, base, x)
  check(!loc.trashed, 'Item unavailable', 404)
  await safe(base, loc.abs)
  const same = (st: Stat | null) =>
    !!st &&
    st.kind === 'file' &&
    st.dev === e.device &&
    st.ino === e.inode &&
    BigInt(st.size) === e.size &&
    Math.floor(st.mtimeMs) === e.mtime.getTime()
  const changed = () => new Fault('This file changed on the host. Try again shortly.', 409)
  if (!same(await exists(loc.abs))) throw changed()
  const hash = createHash('sha256')
  try {
    for await (const chunk of fs().read(loc.abs)) hash.update(chunk as Buffer)
  } catch (err) {
    fsFault(err)
  }
  if (!same(await exists(loc.abs))) throw changed()
  const value = hash.digest('hex')
  await write(async (tx) => {
    const cur = await tx.item.findUnique({ where: { id: x.id } })
    if (cur?.head === x.head)
      await tx.mountedEntry.update({ where: { item: x.id }, data: { digest: value, hashed: x.head } })
  })
  return value
}

/** Items counted before a size report stops and says it is incomplete. */
export const SIZE_LIMIT = 200000
/**
 * Size and file count of a mounted folder and of each child folder, summed from DevDrive's index
 * breadth-first. Content the worker hasn't indexed yet is not counted, so the result is complete
 * only once the mount has finished a full scan.
 */
export async function sizes(m: Mount, folder: Item, limit = SIZE_LIMIT) {
  type Total = { size: bigint; files: number }
  const total: Total = { size: 0n, files: 0 }
  const tops = new Map<string, Total>()
  // Each queued folder carries the child of `folder` it belongs to (null for `folder` itself).
  let frontier: { id: string; top: string | null }[] = [{ id: folder.id, top: null }]
  let counted = 0,
    truncated = false
  const children: Item[] = []
  while (frontier.length && !truncated) {
    const batch = frontier.slice(0, 500)
    frontier = frontier.slice(500)
    const owner = new Map(batch.map((f) => [f.id, f.top]))
    const rows = await db.item.findMany({
      where: { parent: { in: batch.map((f) => f.id) }, trashed: null, mount: m.id },
    })
    const gone = new Set(
      (
        await db.mountedEntry.findMany({
          where: { item: { in: rows.map((r) => r.id) }, missing: { not: null } },
        })
      ).map((e) => e.item),
    )
    for (const r of rows) {
      if (gone.has(r.id)) continue
      if (++counted > limit) {
        truncated = true
        break
      }
      const top = owner.get(r.parent!) ?? null
      if (r.kind === 'folder') {
        if (r.parent === folder.id) {
          children.push(r)
          tops.set(r.id, { size: 0n, files: 0 })
        }
        frontier.push({ id: r.id, top: top ?? r.id })
        continue
      }
      total.size += BigInt(r.size)
      total.files++
      const t = top && tops.get(top)
      if (t) {
        t.size += BigInt(r.size)
        t.files++
      }
    }
  }
  const repos = new Map(
    (
      await db.mountedEntry.findMany({
        where: { item: { in: children.map((c) => c.id) }, repo: { not: null } },
      })
    ).map((e) => [e.item, e.repo as RepoKind]),
  )
  return {
    id: folder.id,
    size: Number(total.size),
    files: total.files,
    folders: children
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((c) => ({
        id: c.id,
        name: c.name,
        size: Number(tops.get(c.id)!.size),
        files: tops.get(c.id)!.files,
        repo: repos.get(c.id) ?? null,
      })),
    complete: !truncated && !!m.scanned,
  }
}
