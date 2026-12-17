import { indexRevision } from './indexing'
import { purgeItem } from './purge'
import { TOMBSTONE } from '../../../packages/domain/src/drafts'
import { randomUUID } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { db, write, type Tx } from '../../../packages/database/src/client'
import { file } from '../../../packages/storage/src/local'
import { rpc, complete } from '../../../packages/domain/src/git'
const day = 86400000
async function enqueue(tx: Tx, type: string, key: string) {
  await tx.job.upsert({ where: { type_key: { type, key } }, create: { type, key }, update: {} })
}
// Periodic housekeeping: expired uploads, share links and invitations, items past the trash retention
// period, and old draft tombstones.
export async function cleanup() {
  await write(async (tx) => {
    const instance = await tx.instance.findFirst()
    if (!instance) return
    const expired = await tx.upload.findMany({
      where: { updated: { lt: new Date(Date.now() - day) } },
      take: 100,
    })
    for (const u of expired) {
      await enqueue(tx, 'unlink', u.id + '.part')
      if (!u.result) await enqueue(tx, 'unlink', u.id)
      await tx.upload.delete({ where: { id: u.id } })
    }
    await tx.shareLink.deleteMany({ where: { expires: { lt: new Date() } } })
    await tx.invitation.deleteMany({ where: { expires: { lt: new Date() } } })
    const roots = await tx.item.findMany({
      where: { trashed: { lt: new Date(Date.now() - instance.retention * day) } },
      take: 50,
    })
    for (const x of roots) {
      // Propagate the original deadline; purge leaves before folders.
      if (x.kind === 'repo') continue
      if (x.kind === 'folder' && (await tx.item.count({ where: { parent: x.id } }))) {
        await tx.item.updateMany({
          where: { parent: x.id, trashed: null },
          data: { trashed: x.trashed },
        })
        continue
      }
      if (await tx.upload.count({ where: { item: x.id, result: null } })) continue
      await purgeItem(tx, x.id, (key) => enqueue(tx, 'unlink', key))
    }
    // Saved and discarded drafts leave empty tombstones that block delayed writes; after a week no
    // in-flight request can still arrive, so they are only clutter.
    await tx.draft.deleteMany({
      where: { body: TOMBSTONE, updated: { lt: new Date(Date.now() - 7 * day) } },
    })
  })
}
// Lease and run the next due job. Returns false when no job is due. Failed jobs retry with
// exponential backoff and are marked failed after the sixth attempt.
export async function tick() {
  const job = await write(async (tx) => {
    const candidate = await tx.job.findFirst({
      where: { failed: false, due: { lte: new Date() } },
      orderBy: { due: 'asc' },
    })
    if (!candidate) return
    return tx.job.update({
      where: { id: candidate.id },
      data: { lease: randomUUID(), attempts: { increment: 1 }, due: new Date(Date.now() + 90000) },
    })
  })
  if (!job) return false
  const where = { id: job.id, lease: job.lease }
  try {
    if (job.type === 'index') await indexRevision(job.key)
    else if (job.type === 'unlink') {
      if (!(await db.revision.count({ where: { key: job.key } })))
        await unlink(file(job.key)).catch((e) => {
          if (e.code !== 'ENOENT') throw e
        })
    } else if (job.type === 'merge') {
      const attempt = await db.mergeAttempt.findUniqueOrThrow({ where: { id: job.key } })
      const q = await db.queueEntry.findUniqueOrThrow({ where: { id: attempt.entry } })
      const result = await rpc(q.item, 'recover', { operation: attempt.id })
      await complete(q.id, attempt.id, result.commit || 'failed')
    }
    await db.job.deleteMany({ where })
  } catch {
    await db.job.updateMany({
      where,
      data: {
        failed: job.attempts >= 6,
        lease: null,
        due: new Date(Date.now() + 1000 * 2 ** job.attempts),
      },
    })
  }
  return true
}
// The worker loop: cleanup at most once a minute, jobs until SIGTERM, then disconnect.
export async function run() {
  let stop = false,
    last = 0
  process.on('SIGTERM', () => (stop = true))
  while (!stop) {
    try {
      if (Date.now() - last > 60000) {
        await cleanup()
        last = Date.now()
      }
      if (!(await tick())) await sleep(2000)
    } catch {
      console.error('Worker cycle failed')
      await sleep(5000)
    }
  }
  await db.$disconnect()
}
