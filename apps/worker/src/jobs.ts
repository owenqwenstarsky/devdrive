import { indexRevision } from './indexing'
import { purgeItem } from './purge'
import { TOMBSTONE } from '../../../packages/domain/src/drafts'
import { randomUUID } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { db, write, type Tx } from '../../../packages/database/src/client'
import { file } from '../../../packages/storage/src/local'
import { rpc, complete } from '../../../packages/domain/src/git'
import { expire, isMountJob, run as runMount, supervise, watchers } from './mounts'
import { runTransfer } from '../../../packages/storage/src/crossing'
import { pruneAgentClients } from '../../../packages/auth/src/agents'
import { realDeps } from './youtube/deps'
import { startYoutube } from './youtube/loop'
const day = 86400000
async function enqueue(tx: Tx, type: string, key: string) {
  await tx.job.upsert({ where: { type_key: { type, key } }, create: { type, key }, update: {} })
}
// Periodic housekeeping: expired uploads, share links and invitations, mounted trash and versions,
// items past the trash retention period, old draft tombstones and unused agent clients.
export async function cleanup() {
  await write(async (tx) => {
    const instance = await tx.instance.findFirst()
    if (!instance) return
    const expired = await tx.upload.findMany({
      where: { updated: { lt: new Date(Date.now() - day) } },
      take: 100,
    })
    for (const u of expired) {
      if (u.owner.startsWith('mount:')) await enqueue(tx, 'mount-unlink', u.owner.slice(6) + ':' + u.id)
      else {
        await enqueue(tx, 'unlink', u.id + '.part')
        if (!u.result) await enqueue(tx, 'unlink', u.id)
      }
      await tx.upload.delete({ where: { id: u.id } })
    }
    await expire(tx)
    await tx.shareLink.deleteMany({ where: { expires: { lt: new Date() } } })
    await tx.invitation.deleteMany({ where: { expires: { lt: new Date() } } })
    // Mounted trash follows per-mount retention and lives on the host, handled by expire().
    const roots = await tx.item.findMany({
      where: { mount: null, trashed: { lt: new Date(Date.now() - instance.retention * day) } },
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
    await pruneAgentClients(tx)
  })
}
// Lease and run the next due job. Returns false when no job is due. Failed jobs retry with
// exponential backoff and are marked failed after the sixth attempt. YouTube jobs (`yt-*`) belong to
// the YouTube loop, which holds them while YouTube work is paused.
export async function tick() {
  const job = await write(async (tx) => {
    const candidate = await tx.job.findFirst({
      where: { failed: false, due: { lte: new Date() }, NOT: { type: { startsWith: 'yt-' } } },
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
    let again = false
    if (isMountJob(job.type)) again = await runMount(job.type, job.key)
    // Transfers run in bounded slices and re-queue themselves until finished.
    else if (job.type === 'transfer') again = await runTransfer(job.key)
    else if (job.type === 'index') await indexRevision(job.key)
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
    if (again) await write((tx) => enqueue(tx, job.type, job.key))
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
// The worker loop: cleanup at most once a minute, mount supervision every 30 seconds, jobs until
// SIGTERM, then stop the YouTube loop (see youtube/loop.ts), close watchers and disconnect.
export async function run() {
  let stop = false,
    last = 0,
    watched = 0
  process.on('SIGTERM', () => (stop = true))
  const stopYoutube = startYoutube(realDeps())
  while (!stop) {
    try {
      if (Date.now() - last > 60000) {
        await cleanup()
        last = Date.now()
      }
      if (Date.now() - watched > 30000) {
        await supervise()
        watched = Date.now()
      }
      if (!(await tick())) await sleep(2000)
    } catch {
      console.error('Worker cycle failed')
      await sleep(5000)
    }
  }
  await stopYoutube()
  watchers.close()
  await db.$disconnect()
}
