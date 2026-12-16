// Background reconciliation of mounted folders. Work is bounded per job: a scan processes a
// small batch of directories and asks to be re-queued until every directory has been visited.
// Metadata for entries that disappeared is only forgotten after the filesystem identity has
// been verified again, so a detached disk is never interpreted as mass deletion.
import { join } from 'node:path'
import { db, write } from '../../../packages/database/src/client'
import { Fault } from '../../../packages/domain/src/policy'
import { fs } from '../../../packages/storage/src/fs'
import { folders, markOffline, markOnline, probe, sweep } from '../../../packages/storage/src/mounted'
import { hidden, RESERVED } from '../../../packages/storage/src/paths'
import { forget } from '../../../packages/storage/src/trash'

export const BATCH = 20
/** Runs one scan batch. Returns true when more directories remain. */
export async function scan(id: string) {
  const m = await db.mount.findUnique({ where: { id } })
  if (!m || m.disabled) return false
  const p = await probe(m)
  if (!p.ok) {
    await markOffline(m, p.error)
    return false
  }
  if (!m.available || p.moved) await markOnline(m, p)
  const s =
    (await db.mountScan.findFirst({ where: { mount: id, finished: null } })) ??
    (await db.mountScan.create({ data: { mount: id } }))
  const dirs = await db.mountedEntry.findMany({
    where: {
      mount: id,
      dir: true,
      missing: null,
      OR: [{ scanned: null }, { scanned: { lt: s.started } }],
    },
    take: BATCH,
  })
  let entries = 0,
    error: string | null = null
  for (const e of dirs) {
    const folder = await db.item.findUnique({ where: { id: e.item } })
    if (folder && !folder.trashed)
      try {
        entries += (await sweep(m, p.base, folder)).entries
      } catch (err) {
        // A directory that vanished mid-scan is marked missing by its parent's sweep.
        if (!(err instanceof Fault && [403, 404, 409].includes(err.status)))
          error = (err as Error).message
      }
    await db.mountedEntry.update({ where: { item: e.item }, data: { scanned: new Date() } })
  }
  if (dirs.length) {
    await db.mountScan.update({
      where: { id: s.id },
      data: {
        directories: { increment: dirs.length },
        entries: { increment: entries },
        ...(error ? { error: error.slice(0, 500) } : {}),
      },
    })
    return true
  }
  const again = await probe(m)
  if (!again.ok) {
    await markOffline(m, again.error)
    return false
  }
  const gone = await db.mountedEntry.findMany({
    where: { mount: id, missing: { lt: s.started } },
    take: 5000,
  })
  await write(async (tx) => {
    const removed = await forget(
      tx,
      gone.map((g) => g.item),
    )
    await tx.mountScan.update({ where: { id: s.id }, data: { finished: new Date() } })
    await tx.mount.update({ where: { id }, data: { scanned: new Date() } })
    if (removed) await tx.change.create({ data: { actor: 'filesystem', action: 'external', mount: id } })
  })
  return false
}
/** Reconciles one directory named by a watcher event, indexing new parent folders as needed. */
export async function directory(id: string, rel: string) {
  const m = await db.mount.findUnique({ where: { id } })
  if (!m || m.disabled || !m.available) return
  const parts = rel.split('/').filter(Boolean)
  if (parts.some((p) => p.toLowerCase() === RESERVED || (!m.hidden && hidden(p)))) return
  const p = await probe(m)
  if (!p.ok) return markOffline(m, p.error)
  let folder
  try {
    folder = await folders(m, p.base, parts.join('/'))
  } catch (e) {
    if (e instanceof Fault) return
    throw e
  }
  if (folder) await sweep(m, p.base, folder)
}
/** Measures trash usage with a bounded walk of .devdrive/trash. */
export async function measure(id: string, limit = 200000) {
  const m = await db.mount.findUnique({ where: { id } })
  if (!m || !m.available) return
  const p = await probe(m)
  if (!p.ok) return
  let bytes = 0,
    seen = 0
  const stack = [join(p.base, RESERVED, 'trash')]
  while (stack.length && seen < limit) {
    const dir = stack.pop()!
    const rows = await fs()
      .readdir(dir)
      .catch(() => [])
    for (const e of rows) {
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
  await db.mount.update({ where: { id }, data: { trashBytes: BigInt(bytes) } })
}
