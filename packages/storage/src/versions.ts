// Version history for mounted folders. The live file on the host is always the current version.
// Whenever DevDrive replaces it (Save version, Restore, Upload new version), the replaced content is
// renamed into .devdrive/versions/<item>/<number> on the same filesystem and recorded as a Revision
// row with `path`. Rows without a path describe versions DevDrive did not keep: the current version,
// or one the host changed before DevDrive could keep it. Limits are per mount: unnamed versions per
// file, their age, and a cap on all versions as a share of the filesystem. When the cap can't be met
// the replaced content goes to mounted trash instead, so nothing is lost silently.
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import type { Item, Mount, MountOperation, Revision } from '@prisma/client'
import { db, write, type Tx } from '../../database/src/client'
import { check } from '../../domain/src/policy'
import { hostChanged, staleHead } from '../../domain/src/errors'
import { stamp } from '../../domain/src/attribution'
import { fs, fsFault, type Stat } from './fs'
import { connect, exists, locate, mountOf, queueIndex, reconcile, refreshEntry, safe } from './mounted'
import { respond } from './local'
import { inside, joinRel, RESERVED } from './paths'
import { record, settle } from './operations'
import { trash } from './trash'

const uuid = /^[a-f0-9-]{36}$/
const day = 86400000

export const versionsRoot = (base: string) => join(base, RESERVED, 'versions')
/** Location of one kept version, relative to the mount directory. */
export function versionRel(item: string, number: number) {
  check(uuid.test(item) && Number.isInteger(number) && number > 0, 'Invalid version', 400)
  return joinRel(RESERVED, 'versions', item, String(number))
}
const resolve = (base: string, rel: string) => {
  const abs = join(base, rel)
  check(
    rel.startsWith(RESERVED + '/versions/') && inside(versionsRoot(base), abs),
    'Invalid version',
    400,
  )
  return abs
}

// Live file state ------------------------------------------------------------------------------

/** True when a host stat still matches the indexed identity, size and modification time. */
export function unchanged(
  st: Stat | null | undefined,
  entry: { device: string; inode: string; size: bigint; mtime: Date; missing: Date | null } | null,
) {
  return (
    !!st &&
    st.kind === 'file' &&
    !!entry &&
    !entry.missing &&
    entry.device === st.dev &&
    entry.inode === st.ino &&
    entry.size === BigInt(st.size) &&
    entry.mtime.getTime() === Math.floor(st.mtimeMs)
  )
}
/** Resolves a mounted file's live location and compares it with its indexed entry. */
export async function live(base: string, x: Item) {
  const loc = await locate(db, base, x)
  check(!loc.trashed, 'Restore this file from trash first', 409)
  const st = await safe(base, loc.abs, true)
  const entry = await db.mountedEntry.findUnique({ where: { item: x.id } })
  return { loc, st, entry, same: unchanged(st, entry) }
}
/**
 * Records a change seen on the host for one file, the way a folder scan would: same inode bumps the
 * head, a different file under the name becomes a new item and this one is marked missing.
 */
export async function noteHostChange(m: Mount, base: string, x: Item, st: Stat | null) {
  if (!x.parent) return
  const parent = await db.item.findUniqueOrThrow({ where: { id: x.parent } })
  await write(async (tx) => {
    if (st) await reconcile(tx, m, parent, [{ name: x.name, st }], null, base)
    else await tx.mountedEntry.updateMany({ where: { item: x.id }, data: { missing: new Date() } })
  })
}
/** Fails with host_changed, after recording the change, unless the live file is as indexed. */
export async function assertUnchanged(m: Mount, base: string, x: Item) {
  const state = await live(base, x)
  if (state.same) return state
  await noteHostChange(m, base, x, state.st)
  const now = await db.item.findUnique({ where: { id: x.id } })
  const entry = await db.mountedEntry.findUnique({ where: { item: x.id } })
  throw hostChanged(now?.head ?? x.head, !entry || !!entry.missing)
}
/** Reads a live mounted file or kept version, refusing anything larger than `limit` bytes. */
export async function readBounded(abs: string, limit: number) {
  const st = await exists(abs)
  check(st?.kind === 'file', 'Version unavailable', 404, 'unavailable')
  if (st.size > limit) return { st, data: null }
  try {
    return { st, data: await fs().readFile(abs) }
  } catch (e) {
    fsFault(e)
  }
}

// Staging ------------------------------------------------------------------------------------------

export type Staged = { abs: string; rel: string; size: number; digest: string }
/** Writes new content to .devdrive/uploads, flushed and size-checked before it is used. */
export async function stage(base: string, data: string | Buffer): Promise<Staged> {
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  const id = randomUUID()
  const rel = joinRel(RESERVED, 'uploads', id + '.part')
  const abs = join(base, rel)
  try {
    await fs().mkdir(dirname(abs), true)
    await fs().writeAt(abs, bytes, 0)
    const st = await fs().lstat(abs)
    check(st.size === bytes.length, 'The host filesystem didn’t store the whole file', 500)
  } catch (e) {
    await fs()
      .unlink(abs)
      .catch(() => {})
    fsFault(e)
  }
  return { abs, rel, size: bytes.length, digest: createHash('sha256').update(bytes).digest('hex') }
}
/** Copies an existing host file (a kept version) to staging with a kernel copy. */
export async function stageCopy(base: string, from: string): Promise<Omit<Staged, 'digest'>> {
  const rel = joinRel(RESERVED, 'uploads', randomUUID() + '.part')
  const abs = join(base, rel)
  try {
    await fs().mkdir(dirname(abs), true)
    await fs().copyFile(from, abs)
    return { abs, rel, size: (await fs().lstat(abs)).size }
  } catch (e) {
    await fs()
      .unlink(abs)
      .catch(() => {})
    fsFault(e)
  }
}

// Limits -------------------------------------------------------------------------------------------

/** Byte cap for all versions in a mount, or null when there is none. */
async function cap(m: Mount, base: string) {
  if (!m.versionShare) return null
  const space = await fs()
    .statfs(base)
    .catch(() => null)
  return space ? Math.floor((space.total * m.versionShare) / 100) : null
}
/** Bytes used by kept versions according to the database. */
async function keptBytes(tx: Tx, mount: string) {
  const r = await tx.revision.aggregate({
    where: { mount, path: { not: null } },
    _sum: { size: true },
  })
  return Number(r._sum.size ?? 0n)
}
/** Removes one kept version's file and row. The current version is never removed here. */
async function drop(base: string, row: Revision) {
  if (row.path)
    await fs()
      .unlink(resolve(base, row.path))
      .catch((e) => {
        if ((e as { code?: string }).code !== 'ENOENT') throw e
      })
  await write(async (tx) => {
    await tx.revision.deleteMany({ where: { item: row.item, number: row.number } })
    if (row.path && row.mount)
      await tx.mount.updateMany({
        where: { id: row.mount, versionBytes: { gte: row.size } },
        data: { versionBytes: { decrement: row.size } },
      })
  })
}
/**
 * Makes room for `incoming` bytes under the cap by removing the oldest unnamed versions in the mount.
 * Returns false when even that isn't enough (named versions are never removed to make room).
 */
export async function makeRoom(m: Mount, base: string, incoming: number) {
  const limit = await cap(m, base)
  if (limit === null) return true
  let used = await keptBytes(db, m.id)
  if (used + incoming <= limit) return true
  const candidates = await db.revision.findMany({
    where: { mount: m.id, path: { not: null }, label: null },
    orderBy: { created: 'asc' },
    take: 500,
  })
  // Free only as much as needed, and only if enough can be freed at all.
  const removable = candidates.reduce((n, r) => n + Number(r.size), 0)
  if (used - removable + incoming > limit) return false
  for (const r of candidates) {
    if (used + incoming <= limit) break
    await drop(base, r)
    used -= Number(r.size)
  }
  return used + incoming <= limit
}

// Replacing the live file ------------------------------------------------------------------------

type Replace = {
  kind: 'save' | 'restore-version' | 'upload'
  staged: { abs: string; rel: string; size: number }
  /** Head the caller checked; the replacement is refused if another change got there first. */
  head: number
  /** Fields for the new current version's Revision row. */
  revision?: { format?: number | null; request?: string | null; label?: string | null; digest?: string }
  /** Change action recorded for the new version. */
  action: string
  /** Extra writes in the same transaction as the metadata update. */
  after?: (tx: Tx, updated: Item) => Promise<unknown>
}
export type Replaced = { item: Item; kept: 'version' | 'trash' | 'none' }

/**
 * Replaces a mounted file's content with a staged file, keeping the replaced content as a version
 * (or in trash when versions are off or the cap can't be met). Each step is recorded in a
 * MountOperation so the worker can finish or reverse a replacement interrupted by a crash.
 */
export async function replace(actor: string, m: Mount, base: string, x: Item, r: Replace) {
  try {
    return await replaceUnsafe(actor, m, base, x, r)
  } catch (e) {
    // An upload keeps its staged chunks so the person can retry; expired uploads are cleaned up.
    if (r.kind !== 'upload')
      await fs()
        .unlink(r.staged.abs)
        .catch(() => {})
    throw e
  }
}
async function replaceUnsafe(actor: string, m: Mount, base: string, x: Item, r: Replace) {
  const fresh = await db.item.findUniqueOrThrow({ where: { id: x.id } })
  if (fresh.head !== r.head) throw staleHead(fresh.head, r.head)
  const state = await live(base, x)
  const old = state.st && state.st.kind === 'file' ? state.st : null
  let kept: Replaced['kept'] = 'none'
  let version: string | null = null
  // An empty file (a new document before its first save) has nothing worth keeping.
  const empty = !!old && old.size === 0
  if (old && !empty) {
    if (m.versions && (await makeRoom(m, base, old.size))) {
      kept = 'version'
      version = versionRel(x.id, x.head)
    } else {
      // Versions are off or full: the replaced content becomes its own item in trash.
      await trash(actor, m, base, x, true)
      kept = 'trash'
    }
  }
  const op = await write(async (tx) => {
    const now = await tx.item.findUniqueOrThrow({ where: { id: x.id } })
    if (now.head !== r.head) throw staleHead(now.head, r.head)
    return record(
      {
        mount: m.id,
        kind: r.kind,
        item: x.id,
        actor,
        source: r.staged.rel,
        target: state.loc.rel,
        version: version ?? undefined,
      },
      tx,
    )
  })
  const fail = async (e: unknown): Promise<never> => {
    await settle(op.id, 'failed', String((e as Error).message))
    fsFault(e)
  }
  if (version) {
    // The live file must still be exactly the one checked above.
    const st = await exists(state.loc.abs)
    if (!st || st.ino !== old!.ino || st.dev !== old!.dev) {
      await settle(op.id, 'abandoned')
      throw hostChanged(x.head)
    }
    const to = resolve(base, version)
    try {
      await fs().mkdir(dirname(to), true)
      await fs().rename(state.loc.abs, to)
    } catch (e) {
      await fail(e)
    }
  }
  if (empty) {
    const st = await exists(state.loc.abs)
    if (st && (st.ino !== old!.ino || st.dev !== old!.dev || st.size)) {
      await settle(op.id, 'abandoned')
      throw hostChanged(x.head)
    }
    if (st)
      try {
        await fs().unlink(state.loc.abs)
      } catch (e) {
        await fail(e)
      }
  }
  try {
    // A hard link never replaces an entry that appeared on the host in the meantime.
    await fs().link(r.staged.abs, state.loc.abs)
  } catch (e) {
    if ((e as { code?: string }).code === 'EEXIST') {
      // Something new took the name. Keep what was moved aside as a version and let the person decide.
      if (version) await write((tx) => keep(tx, m, x, x.head, old!, version!))
      await settle(op.id, 'failed', 'A new file appeared under this name on the host')
      await noteHostChange(m, base, x, await exists(state.loc.abs))
      throw hostChanged(x.head)
    }
    if (version)
      await fs()
        .rename(resolve(base, version), state.loc.abs)
        .catch(() => {})
    await fail(e)
  }
  await fs()
    .unlink(r.staged.abs)
    .catch(() => {})
  await fs()
    .chmod(state.loc.abs, old ? old.mode & 0o777 : 0o644)
    .catch(() => {})
  const st = (await exists(state.loc.abs))!
  const item = await write(async (tx) => {
    const updated = await finish(tx, actor, m, x, st, version ? { old: old!, version } : null, r)
    await settle(op.id, 'done', undefined, tx)
    await r.after?.(tx, updated)
    return updated
  })
  return { item, kept } satisfies Replaced
}
/** Records a kept version row. Content from the host has no author. */
async function keep(tx: Tx, m: Mount, x: Item, number: number, st: Stat, path: string) {
  await tx.revision.upsert({
    where: { item_number: { item: x.id, number } },
    create: {
      item: x.id,
      number,
      mount: m.id,
      path,
      size: BigInt(st.size),
      author: '',
      created: new Date(Math.floor(st.mtimeMs)),
    },
    update: { path, mount: m.id, size: BigInt(st.size) },
  })
  await tx.mount.update({
    where: { id: m.id },
    data: { versionBytes: { increment: BigInt(st.size) } },
  })
}
/** Metadata for a completed replacement. Also used by interrupted-operation recovery. */
async function finish(
  tx: Tx,
  actor: string,
  m: Mount,
  x: Item,
  st: Stat,
  kept: { old: Stat; version: string } | null,
  r: Pick<Replace, 'revision' | 'action'>,
) {
  if (kept) await keep(tx, m, x, x.head, kept.old, kept.version)
  await refreshEntry(tx, x.id, st)
  const number = x.head + 1
  const updated = await tx.item.update({
    where: { id: x.id },
    data: { head: number, size: st.size, updated: new Date(Math.floor(st.mtimeMs)) },
  })
  await tx.revision.upsert({
    where: { item_number: { item: x.id, number } },
    create: {
      item: x.id,
      number,
      mount: m.id,
      size: BigInt(st.size),
      author: actor,
      format: r.revision?.format ?? null,
      request: r.revision?.request ?? null,
      label: r.revision?.label?.trim() || null,
      digest: r.revision?.digest ?? null,
    },
    update: {},
  })
  await tx.preview.deleteMany({ where: { item: x.id } })
  await tx.change.create({ data: stamp({ actor, action: r.action, item: x.id, mount: m.id }) })
  await queueIndex(tx, [updated])
  return updated
}

/**
 * Settles a save, restore-version or upload interrupted between its filesystem steps and the
 * metadata update. Finished on disk: the metadata is completed. Old content moved aside but the new
 * file never placed: the old content is moved back. Nothing changed: the staging file is removed.
 */
export async function recoverReplace(op: MountOperation, m: Mount, base: string) {
  const at = (rel: string | null) => (rel ? join(base, rel) : null)
  const staged = at(op.source),
    target = at(op.target),
    version = op.version ? resolve(base, op.version) : null
  const x = op.item ? await db.item.findUnique({ where: { id: op.item } }) : null
  if (!x || !target || !staged || !inside(base, target) || !inside(base, staged)) {
    await settle(op.id, 'failed', 'Interrupted. Review the file and its versions.')
    return
  }
  const [s, t, v] = await Promise.all([exists(staged), exists(target), version ? exists(version) : null])
  const entry = await db.mountedEntry.findUnique({ where: { item: x.id } })
  const original = !!t && !!entry && t.ino === entry.inode && t.dev === entry.device
  if (t && !original && (!s || (s.ino === t.ino && s.dev === t.dev))) {
    // The new content is in place.
    if (s)
      await fs()
        .unlink(staged)
        .catch(() => {})
    await write(async (tx) => {
      await finish(tx, op.actor, m, x, t, version && v ? { old: v, version: op.version! } : null, {
        action: op.kind === 'upload' ? 'upload' : op.kind === 'save' ? 'save' : 'restoreVersion',
      })
      await settle(op.id, 'done', undefined, tx)
    })
    return
  }
  if (!t && version && v) {
    // Old content moved aside, new content never placed: put the old content back.
    await fs().rename(version, target)
    if (s)
      await fs()
        .unlink(staged)
        .catch(() => {})
    await settle(op.id, 'abandoned')
    return
  }
  if (!t && !version && s) {
    // The old content already went to trash: place the new content rather than leave a hole.
    await fs().link(staged, target)
    await fs()
      .unlink(staged)
      .catch(() => {})
    const placed = (await exists(target))!
    await write(async (tx) => {
      await finish(tx, op.actor, m, x, placed, null, {
        action: op.kind === 'upload' ? 'upload' : op.kind === 'save' ? 'save' : 'restoreVersion',
      })
      await settle(op.id, 'done', undefined, tx)
    })
    return
  }
  if (s)
    await fs()
      .unlink(staged)
      .catch(() => {})
  await settle(op.id, original ? 'abandoned' : 'failed', original ? undefined : 'Interrupted')
}

// Versions as files ----------------------------------------------------------------------------

/** Absolute path of a kept version after checking it is still a regular file. */
export async function versionFile(base: string, row: Pick<Revision, 'path'>) {
  if (!row.path) return null
  const abs = resolve(base, row.path)
  const st = await exists(abs).catch(() => null)
  return st?.kind === 'file' ? abs : null
}
/** Streams a kept version of a mounted file. Callers authorize viewing the item first. */
export async function download(x: Item, number: number, r: Request) {
  const m = await mountOf(db, x)
  const base = await connect(m)
  const row = await db.revision.findUnique({ where: { item_number: { item: x.id, number } } })
  const abs = row && (await versionFile(base, row))
  check(abs, 'This version wasn’t kept', 404, 'unavailable')
  const st = (await exists(abs))!
  return respond(x.name, st.size, r, (start, end) => fs().read(abs, start, end))
}
/** Deletes one kept version (administrators). The current version can't be deleted. */
export async function removeVersion(actor: string, m: Mount, x: Item, base: string, number: number) {
  check(number !== x.head, 'The current version can’t be deleted', 400)
  const row = await db.revision.findUnique({ where: { item_number: { item: x.id, number } } })
  check(row, 'Version unavailable', 404, 'unavailable')
  await drop(base, row)
  await write((tx) =>
    tx.change.create({ data: stamp({ actor, action: 'deleteVersion', item: x.id, mount: m.id }) }),
  )
  return { ok: true }
}
/** Removes the version folders of permanently deleted items. */
export async function removeFiles(base: string, items: string[]) {
  for (const id of items) {
    if (!uuid.test(id)) continue
    await fs()
      .rm(join(versionsRoot(base), id))
      .catch(() => {})
  }
}

/**
 * Applies the mount's limits: per file, unnamed versions beyond the count or older than the age
 * limit are removed; then the oldest unnamed versions go until the cap is met. Folders left by
 * items that no longer exist (for example deleted on the host) are removed after the age limit.
 */
export async function prune(m: Mount, base: string, now = Date.now()) {
  let removed = 0
  const rows = await db.revision.findMany({
    where: { mount: m.id },
    orderBy: [{ item: 'asc' }, { number: 'desc' }],
  })
  const heads = new Map(
    (
      await db.item.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.item))] } },
        select: { id: true, head: true },
      })
    ).map((x) => [x.id, x.head]),
  )
  const counts = new Map<string, number>()
  for (const r of rows) {
    // The current version and named versions are exempt from the count and age limits.
    if (heads.get(r.item) === r.number || r.label) continue
    const n = (counts.get(r.item) ?? 0) + 1
    counts.set(r.item, n)
    if (n > m.versionCount || now - r.created.getTime() > m.versionDays * day) {
      await drop(base, r)
      removed++
    }
  }
  await makeRoom(m, base, 0)
  const dirs = await fs()
    .readdir(versionsRoot(base))
    .catch(() => [])
  for (const d of dirs) {
    if (d.kind !== 'dir' || !uuid.test(d.name) || heads.has(d.name)) continue
    if (await db.item.findUnique({ where: { id: d.name }, select: { id: true } })) continue
    const st = await exists(join(versionsRoot(base), d.name)).catch(() => null)
    if (st && now - st.mtimeMs > m.versionDays * day) {
      await fs()
        .rm(join(versionsRoot(base), d.name))
        .catch(() => {})
      removed++
    }
  }
  return removed
}
/** Measures bytes on disk under .devdrive/versions, bounded like the trash measurement. */
export async function measure(base: string, limit = 200000) {
  let bytes = 0,
    seen = 0
  const stack = [versionsRoot(base)]
  while (stack.length && seen < limit) {
    const dir = stack.pop()!
    for (const e of await fs()
      .readdir(dir)
      .catch(() => [])) {
      seen++
      const abs = join(dir, e.name)
      if (e.kind === 'dir') stack.push(abs)
      else if (e.kind === 'file')
        bytes += await fs()
          .lstat(abs)
          .then((s) => s.size)
          .catch(() => 0)
    }
  }
  return bytes
}
