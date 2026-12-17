// Mounted folder supervision: availability checks with increasing retry delays, watchers,
// periodic reconciliation, trash retention and recovery of interrupted operations.
import { join } from 'node:path'
import { db, write, type Tx } from '../../../packages/database/src/client'
import { Fault } from '../../../packages/domain/src/policy'
import { exists, markOffline, markOnline, probe } from '../../../packages/storage/src/mounted'
import { settle, stale } from '../../../packages/storage/src/operations'
import { inside, parentRel, RESERVED } from '../../../packages/storage/src/paths'
import { discard } from '../../../packages/storage/src/transfers'
import { finishTrash, forget, purge } from '../../../packages/storage/src/trash'
import { fs } from '../../../packages/storage/src/fs'
import { Watchers } from '../../../packages/storage/src/watch'
import * as versions from '../../../packages/storage/src/versions'
import { directory, measure, scan } from './reconciliation'
import { indexMounted } from './indexing'

const minute = 60000
/** Delay before re-checking an unavailable mount: 15 s doubling up to one hour. */
export const backoff = (retries: number) => Math.min(15000 * 2 ** retries, 60 * minute)
export async function enqueue(tx: Tx, type: string, key: string) {
  await tx.job.upsert({ where: { type_key: { type, key } }, create: { type, key }, update: {} })
}
export const watchers = new Watchers((mount, dirs) => {
  void write(async (tx) => {
    if (!dirs) return enqueue(tx, 'mount-scan', mount)
    for (const d of dirs) await enqueue(tx, 'mount-dir', mount + ':' + d)
  }).catch(() => console.error('Could not queue mounted folder changes'))
})
/** One supervision pass over every enabled mount. */
export async function supervise(w = watchers, now = Date.now()) {
  const live: { id: string; base: string }[] = []
  for (const m of await db.mount.findMany({ where: { disabled: false } })) {
    if (!m.available && now - m.checked.getTime() < backoff(m.retries)) continue
    const p = await probe(m)
    if (!p.ok) {
      await markOffline(m, p.error)
      if (!m.available)
        await db.mount.update({ where: { id: m.id }, data: { retries: { increment: 1 } } })
      continue
    }
    if (!m.available || p.moved || now - m.seen.getTime() > minute) await markOnline(m, p)
    if (m.watch) live.push({ id: m.id, base: p.base })
    // Polling fallback when watching is off or failed, otherwise a slower safety net.
    const interval = m.watch && !w.failed.has(m.id) ? 360 * minute : 15 * minute
    if (!m.scanned || now - m.scanned.getTime() > interval)
      await write((tx) => enqueue(tx, 'mount-scan', m.id))
    await recover(m.id, p.base)
  }
  w.sync(live)
}
/** Settles operations interrupted between their filesystem change and metadata update. */
export async function recover(mount: string, base: string) {
  const at = (rel: string | null) => {
    if (!rel) return null
    const abs = join(base, rel)
    return inside(base, abs) ? abs : null
  }
  for (const op of await stale(mount)) {
    const source = at(op.source),
      target = at(op.target)
    const had = source ? !!(await exists(source).catch(() => null)) : false
    const has = target ? !!(await exists(target).catch(() => null)) : false
    const m = await db.mount.findUniqueOrThrow({ where: { id: mount } })
    // Replacing a file's content keeps the old content as a version; recovery finishes or reverses it.
    if (op.kind === 'save' || op.kind === 'restore-version' || (op.kind === 'upload' && op.item)) {
      await versions.recoverReplace(op, m, base)
      continue
    }
    if (op.kind === 'purge') {
      if (had) await settle(op.id, 'abandoned')
      else
        await write(async (tx) => {
          if (op.item) await forget(tx, [op.item])
          await tx.mountTrashEntry.deleteMany({ where: { item: op.item ?? '' } })
          await settle(op.id, 'done', undefined, tx)
        })
      continue
    }
    if (target && has && !had) {
      const item = op.item ? await db.item.findUnique({ where: { id: op.item } }) : null
      if (op.kind === 'trash' && item && !item.trashed) {
        const entry = op.target!.split('/')[2]
        await write((tx) => finishTrash(tx, op.actor, m, item, entry, op.source!, op.id))
        continue
      }
      // Completed on disk: reconcile both directories so identity matching reattaches the item.
      await write(async (tx) => {
        for (const rel of [op.source, op.target])
          if (rel && !rel.startsWith(RESERVED))
            await enqueue(tx, 'mount-dir', mount + ':' + parentRel(rel))
        await settle(op.id, 'done', undefined, tx)
      })
    } else if (had && !has) {
      if (op.kind === 'trash' && target)
        await fs()
          .rmdir(join(target, '..'))
          .catch(() => {})
      await settle(op.id, 'abandoned')
    } else await settle(op.id, 'failed', 'Interrupted. Review the source and destination.')
  }
}
/** Executes one mounted-folder job. Returns true when the job should run again. */
export async function run(type: string, key: string) {
  const split = key.indexOf(':')
  const mount = split < 0 ? key : key.slice(0, split),
    rest = split < 0 ? '' : key.slice(split + 1)
  if (type === 'mount-scan') return scan(mount)
  if (type === 'mount-dir') await directory(mount, rest)
  else if (type === 'mount-usage') await measure(mount)
  else if (type === 'mount-unlink') await discard(mount, rest)
  else if (type === 'mount-index') await indexMounted(mount, rest)
  else if (type === 'mount-versions') await pruneVersions(mount)
  else if (type === 'mount-purge') {
    const entry = await db.mountTrashEntry.findUnique({ where: { id: key } })
    if (!entry || entry.expires > new Date()) return false
    const m = await db.mount.findUnique({ where: { id: entry.mount } })
    // Destructive work is suspended while a mount is unavailable or read-only.
    if (!m || m.disabled || !m.writable || !m.available) return false
    const p = await probe(m)
    if (!p.ok) {
      await markOffline(m, p.error)
      return false
    }
    try {
      await purge('worker', m, p.base, entry)
    } catch (e) {
      if (!(e instanceof Fault && e.status === 409)) throw e
    }
  }
  return false
}
/**
 * Applies a mount's version limits and measures version storage. Pruning deletes files, so it
 * pauses while the mount is offline, read-only or disabled.
 */
export async function pruneVersions(id: string, now = Date.now()) {
  const m = await db.mount.findUnique({ where: { id } })
  if (!m || m.disabled || !m.writable || !m.available) return
  const p = await probe(m)
  if (!p.ok) return markOffline(m, p.error)
  await versions.prune(m, p.base, now)
  await db.mount.update({
    where: { id },
    data: { versionBytes: BigInt(await versions.measure(p.base)) },
  })
}
/** When each mount's versions were last pruned by this worker. */
const pruned = new Map<string, number>()
/** Queues retention purges and version pruning. Called from the worker cleanup cycle. */
export async function expire(tx: Tx, now = Date.now()) {
  for (const e of await tx.mountTrashEntry.findMany({
    where: { expires: { lt: new Date() } },
    take: 50,
  }))
    await enqueue(tx, 'mount-purge', e.id)
  // Version limits are applied hourly; saving also makes room under the cap at once.
  for (const m of await tx.mount.findMany({ where: { disabled: false, writable: true } })) {
    if (now - (pruned.get(m.id) ?? 0) < 60 * minute) continue
    pruned.set(m.id, now)
    await enqueue(tx, 'mount-versions', m.id)
  }
}
export const isMountJob = (type: string) => type.startsWith('mount-')
