// The YouTube worker loop. It runs beside the existing job loop in the worker process and stops with
// it on SIGTERM. Every cycle it:
// - schedules: queues a `yt-index` job for each source that's due, and a daily `yt-tools` check;
// - runs one `yt-*` job at a time (indexing, resolving links, channel refreshes, thumbnails,
//   rechecks and tool updates), so a long listing never holds up downloads;
// - fills free download slots from the queue of YoutubeCopy rows, highest priority first and taking
//   turns between owners;
// - cleans up hourly: stale work directories, copies whose Drive file is gone, and videos, playlists,
//   channels and assets nothing refers to any more.
//
// The feature switch, the administrator's pause and the automatic backoff all hold YouTube work; tool
// updates only talk to GitHub, so they still run while YouTube work is held.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Job, Prisma, YoutubeCopy } from '@prisma/client'
import { db, write, type Tx } from '../../../../packages/database/src/client'
import { fs } from '../../../../packages/storage/src/fs'
import { removeAsset, youtubeRoot } from '../../../../packages/storage/src/youtubeAssets'
import { BACKOFF } from '../../../../packages/youtube/src/errors'
import { fetchThumbs } from './assets'
import type { Deps } from './deps'
import { backOff, downloadCopy, LEASE, RENEW, type Stop } from './download'
import { indexSource, recheck, refreshChannel, resolveVideo } from './sources'
import { config, updateTools, YtError } from './tools'

const day = 86400000
export const SCHEDULE_EVERY = 30000
export const CLEANUP_EVERY = 3600000
const PAGE = 500
const ATTEMPTS = 6
const ACTIVE = ['queued', 'downloading']

/** off: the feature is switched off. held: an administrator pause or a backoff. on: work runs. */
export type Gate = 'off' | 'held' | 'on'
export async function gate(): Promise<Gate> {
  const instance = await db.instance.findFirst()
  if (!instance?.youtube) return 'off'
  const c = await config()
  if (c.paused || (c.pausedUntil && c.pausedUntil > new Date())) return 'held'
  return 'on'
}

/**
 * Asks for a scheduled job. Unlike a request from a person, it leaves a job that's already waiting
 * or running alone, but revives one that failed for good, so a source that failed six times in a
 * row is still tried again at its next interval.
 */
async function request(tx: Tx, type: string, key: string) {
  await tx.job.upsert({
    where: { type_key: { type, key } },
    create: { type, key },
    update: { failed: false, attempts: 0 },
  })
}

/** Queues index jobs for due sources and the daily tool check. */
export async function schedule() {
  const g = await gate()
  if (g === 'off') return
  const c = await config()
  if (!c.toolChecked || c.toolChecked.getTime() < Date.now() - day)
    await write((tx) => request(tx, 'yt-tools', 'daily'))
  if (g === 'held') return
  const now = Date.now()
  const due = await db.youtubeSource.findMany({
    where: { paused: false, due: { lte: new Date(now) } },
    orderBy: { due: 'asc' },
    take: 100,
  })
  if (!due.length) return
  await write(async (tx) => {
    for (const s of due) {
      await request(tx, 'yt-index', s.id)
      // Indexing sets the next check when it finishes; this stops the source being queued again
      // every cycle meanwhile, and retries it after one interval if the job never finishes.
      await tx.youtubeSource.update({
        where: { id: s.id },
        data: { due: new Date(now + s.interval * 60000) },
      })
    }
  })
}

/** Leases the next due `yt-*` job: any of them when work runs, only tool updates while held. */
export async function leaseJob(g: Exclude<Gate, 'off'>) {
  return write(async (tx) => {
    const job = await tx.job.findFirst({
      where: {
        failed: false,
        due: { lte: new Date() },
        type: g === 'on' ? { startsWith: 'yt-' } : 'yt-tools',
      },
      orderBy: { due: 'asc' },
    })
    if (!job) return null
    return tx.job.update({
      where: { id: job.id },
      data: { lease: randomUUID(), attempts: { increment: 1 }, due: new Date(Date.now() + LEASE) },
    })
  })
}

/**
 * Runs a leased job, renewing its lease while it runs. A person asking for the job again while it
 * runs clears the lease (see enqueueJob in the domain), so the finished run leaves the job in place
 * and it runs once more with the newer request.
 */
export async function runJob(d: Deps, job: Job, signal: AbortSignal) {
  const where = { id: job.id, lease: job.lease }
  const renew = setInterval(() => {
    void db.job.updateMany({ where, data: { due: new Date(Date.now() + LEASE) } }).catch(() => {})
  }, RENEW)
  // Back to the queue without counting an attempt.
  const release = () =>
    db.job.updateMany({
      where,
      data: { lease: null, due: new Date(), attempts: Math.max(0, job.attempts - 1) },
    })
  try {
    let again = false
    if (job.type === 'yt-index') await indexSource(d, job.key, signal)
    else if (job.type === 'yt-resolve') await resolveVideo(d, job.key, signal)
    else if (job.type === 'yt-channel') await refreshChannel(d, job.key, signal)
    else if (job.type === 'yt-recheck') await recheck(d, job.key, signal)
    else if (job.type === 'yt-thumbs') again = await fetchThumbs(d, job.key)
    else if (job.type === 'yt-tools') await updateTools(d, job.key === 'now')
    const done = await db.job.deleteMany({ where })
    // More thumbnails to fetch: run again after the other due jobs.
    if (again && done.count)
      await write((tx) =>
        tx.job.upsert({
          where: { type_key: { type: job.type, key: job.key } },
          create: { type: job.type, key: job.key },
          update: {},
        }),
      )
  } catch (e) {
    if (signal.aborted) return void (await release())
    if (e instanceof YtError && BACKOFF.has(e.reason)) {
      await backOff(e.reason)
      return void (await release())
    }
    // YouTube work retries slowly: 2, 4, 8, 16 and 32 minutes, then the job is marked failed.
    await db.job.updateMany({
      where,
      data: {
        failed: job.attempts >= ATTEMPTS,
        lease: null,
        due: new Date(Date.now() + 60000 * 2 ** job.attempts),
      },
    })
  } finally {
    clearInterval(renew)
  }
}

/** What the loop knows about the downloads it runs. */
export type Slots = {
  active: Map<string, Promise<void>>
  /** Downloads running per owner, and when each owner's last one started, for taking turns. */
  running: Map<string, number>
  started: Map<string, number>
  /** No new download starts before this time: the pause after the last one finished. */
  next: number
}
export const slots = (): Slots => ({
  active: new Map(),
  running: new Map(),
  started: new Map(),
  next: 0,
})

/**
 * Leases the next copy to download. Each owner's next copy is their highest-priority due copy that
 * isn't in a paused source; among those the highest priority wins, then the owner with the fewest
 * downloads running, then the owner who waited longest. Copies left "downloading" by a worker that
 * died come back once their lease runs out.
 */
export async function nextCopy(s: Slots): Promise<(YoutubeCopy & { lease: string }) | null> {
  const [users, pausedOwners, pausedSources] = await Promise.all([
    db.user.findMany(),
    db.youtubeSettings.findMany({ where: { paused: true } }),
    db.youtubeSource.findMany({ where: { paused: true } }),
  ])
  const skip = new Set(pausedOwners.map((p) => p.user))
  const paused = pausedSources.map((x) => x.id)
  const heads: YoutubeCopy[] = []
  for (const u of users) {
    if (skip.has(u.id)) continue
    const where: Prisma.YoutubeCopyWhereInput = {
      owner: u.id,
      state: { in: ACTIVE },
      due: { lte: new Date() },
    }
    if (s.active.size) where.id = { notIn: [...s.active.keys()] }
    if (paused.length) where.OR = [{ source: null }, { source: { notIn: paused } }]
    const head = await db.youtubeCopy.findFirst({
      where,
      orderBy: [{ priority: 'desc' }, { due: 'asc' }, { created: 'asc' }],
    })
    if (head) heads.push(head)
  }
  const count = (m: Map<string, number>, k: string) => m.get(k) ?? 0
  heads.sort(
    (a, b) =>
      b.priority - a.priority ||
      count(s.running, a.owner) - count(s.running, b.owner) ||
      count(s.started, a.owner) - count(s.started, b.owner),
  )
  for (const c of heads) {
    const lease = randomUUID()
    const r = await write((tx) =>
      tx.youtubeCopy.updateMany({
        where: { id: c.id, state: c.state, lease: c.lease },
        data: {
          state: 'downloading',
          lease,
          due: new Date(Date.now() + LEASE),
          phase: null,
          progress: null,
          speed: null,
          eta: null,
        },
      }),
    )
    if (r.count) return { ...c, state: 'downloading', lease }
  }
  return null
}

/** True when the server-wide daily download limit leaves room for one more. */
export async function underDailyLimit(limit: number, running: number) {
  if (!limit) return true
  const done = await db.youtubeCopy.count({
    where: { state: 'done', finished: { gte: new Date(Date.now() - day) } },
  })
  return done + running < limit
}

/** Starts downloads until every slot is busy, the queue is empty or a limit stops it. */
export async function fill(d: Deps, s: Slots, signal: AbortSignal) {
  const c = await config()
  const limit = Math.min(4, Math.max(1, c.concurrency))
  while (s.active.size < limit && Date.now() >= s.next && !signal.aborted) {
    if (!(await underDailyLimit(c.dailyLimit, s.active.size))) return
    const copy = await nextCopy(s)
    if (!copy) return
    const min = Math.max(0, c.pauseMin),
      max = Math.max(min, c.pauseMax)
    s.running.set(copy.owner, (s.running.get(copy.owner) ?? 0) + 1)
    s.started.set(copy.owner, Date.now())
    const run = downloadCopy(d, copy, signal)
      .catch(() => console.error('YouTube download failed'))
      .finally(() => {
        s.active.delete(copy.id)
        s.running.set(copy.owner, (s.running.get(copy.owner) ?? 1) - 1)
        // A pause between downloads, so the server doesn't look like a bulk downloader.
        s.next = Math.max(s.next, Date.now() + (min + Math.random() * (max - min)) * 1000)
      })
    s.active.set(copy.id, run)
  }
}

/** Removes the assets a video or channel row refers to. Empty strings mark failed fetches. */
async function dropAssets(ids: (string | null | undefined)[]) {
  for (const id of ids) if (id) await removeAsset(id).catch(() => {})
}

/**
 * Hourly housekeeping. `sweep` also looks for assets nothing refers to, which only happens when the
 * worker stopped between storing an asset and recording it; it scans more, so it runs daily.
 */
export async function cleanupYoutube(o: { sweep?: boolean } = {}) {
  const old = new Date(Date.now() - day)
  // Work directories of downloads that finished, failed or were cancelled, and scratch directories
  // of listings that never cleaned up. Queued downloads keep theirs, to resume.
  for (const sub of ['work', 'tmp']) {
    const base = join(youtubeRoot(), sub)
    const entries = await fs()
      .readdir(base)
      .catch(() => [])
    for (const e of entries) {
      const path = join(base, e.name)
      const st = await fs()
        .lstat(path)
        .catch(() => null)
      if (!st || st.mtimeMs > old.getTime()) continue
      if (
        sub === 'work' &&
        (await db.youtubeCopy.count({ where: { id: e.name, state: { in: ACTIVE } } }))
      )
        continue
      await fs()
        .rm(path)
        .catch(() => {})
    }
  }
  // Archived copies whose Drive file no longer exists (purged from trash, or deleted on a mounted
  // disk) are no longer archived, and aren't downloaded again.
  for (let after = ''; ;) {
    const page = await db.youtubeCopy.findMany({
      where: { state: 'done', id: { gt: after } },
      orderBy: { id: 'asc' },
      take: PAGE,
    })
    if (!page.length) break
    after = page[page.length - 1].id
    const items = page.flatMap((c) => (c.item ? [c.item] : []))
    const have = new Set((await db.item.findMany({ where: { id: { in: items } } })).map((i) => i.id))
    const gone = page.filter((c) => !c.item || !have.has(c.item)).map((c) => c.id)
    if (gone.length)
      await write((tx) =>
        tx.youtubeCopy.updateMany({
          where: { id: { in: gone }, state: 'done' },
          data: { state: 'deleted', item: null, mount: null },
        }),
      )
    if (page.length < PAGE) break
  }
  // Playlists no source follows any more.
  for (const p of await db.youtubePlaylist.findMany({ where: { refreshed: { lt: old } } })) {
    if (await db.youtubeSource.count({ where: { kind: 'playlist', remote: p.id } })) continue
    await write(async (tx) => {
      await tx.youtubePlaylistEntry.deleteMany({ where: { playlist: p.id } })
      await tx.youtubePlaylist.deleteMany({ where: { id: p.id } })
    })
  }
  // Videos nobody has a copy of and no playlist lists, with their subtitles and assets.
  for (let after = ''; ;) {
    const page = await db.youtubeVideo.findMany({
      where: { created: { lt: old }, id: { gt: after } },
      orderBy: { id: 'asc' },
      take: PAGE,
    })
    if (!page.length) break
    after = page[page.length - 1].id
    const ids = page.map((v) => v.id)
    const [copies, entries] = await Promise.all([
      db.youtubeCopy.findMany({ where: { video: { in: ids } } }),
      db.youtubePlaylistEntry.findMany({ where: { video: { in: ids } } }),
    ])
    const used = new Set([...copies.map((c) => c.video), ...entries.map((e) => e.video)])
    const unused = page.filter((v) => !used.has(v.id))
    if (unused.length) {
      const gone = unused.map((v) => v.id)
      const subtitles = await db.youtubeSubtitle.findMany({ where: { video: { in: gone } } })
      await write(async (tx) => {
        await tx.youtubeSubtitle.deleteMany({ where: { video: { in: gone } } })
        await tx.youtubeVideo.deleteMany({ where: { id: { in: gone } } })
      })
      await dropAssets([
        ...unused.flatMap((v) => [v.thumbSmall, v.thumb, v.info, v.comments]),
        ...subtitles.flatMap((t) => [t.key, t.clean]),
      ])
    }
    if (page.length < PAGE) break
  }
  // Channels with no videos left and no source following them.
  for (const c of await db.youtubeChannel.findMany({ where: { refreshed: { lt: old } } })) {
    const [videos, sources] = await Promise.all([
      db.youtubeVideo.count({ where: { channel: c.id } }),
      db.youtubeSource.count({ where: { kind: 'channel', remote: c.id } }),
    ])
    if (videos || sources) continue
    await write((tx) => tx.youtubeChannel.deleteMany({ where: { id: c.id } }))
    await dropAssets([c.avatar, c.banner])
  }
  if (o.sweep) await sweepAssets(old)
}
/** Removes assets older than a day that no video, subtitle or channel refers to. */
async function sweepAssets(old: Date) {
  for (let after = ''; ;) {
    const page = await db.youtubeAsset.findMany({
      where: { created: { lt: old }, id: { gt: after } },
      orderBy: { id: 'asc' },
      take: PAGE,
    })
    if (!page.length) break
    after = page[page.length - 1].id
    const ids = page.map((a) => a.id)
    const [videos, subtitles, channels] = await Promise.all([
      db.youtubeVideo.findMany({
        where: {
          OR: [
            { thumbSmall: { in: ids } },
            { thumb: { in: ids } },
            { info: { in: ids } },
            { comments: { in: ids } },
          ],
        },
      }),
      db.youtubeSubtitle.findMany({ where: { OR: [{ key: { in: ids } }, { clean: { in: ids } }] } }),
      db.youtubeChannel.findMany({ where: { OR: [{ avatar: { in: ids } }, { banner: { in: ids } }] } }),
    ])
    const used = new Set<string | null>([
      ...videos.flatMap((v) => [v.thumbSmall, v.thumb, v.info, v.comments]),
      ...subtitles.flatMap((t) => [t.key, t.clean]),
      ...channels.flatMap((c) => [c.avatar, c.banner]),
    ])
    await dropAssets(ids.filter((id) => !used.has(id)))
    if (page.length < PAGE) break
  }
}

/**
 * Runs until `signal` aborts, then waits for the running job and downloads to stop: yt-dlp gets
 * SIGTERM, downloads go back to the queue with their partial files kept, and jobs are released.
 * Abort with the reason 'shutdown'.
 */
export async function youtubeLoop(d: Deps, signal: AbortSignal, every = 2000) {
  const s = slots()
  let job: Promise<void> | null = null
  let scheduled = 0,
    cleaned = 0,
    swept = Date.now()
  while (!signal.aborted) {
    try {
      if (Date.now() - scheduled >= SCHEDULE_EVERY) {
        await schedule()
        scheduled = Date.now()
      }
      if (Date.now() - cleaned >= CLEANUP_EVERY) {
        const sweep = Date.now() - swept >= day
        await cleanupYoutube({ sweep })
        cleaned = Date.now()
        if (sweep) swept = cleaned
      }
      const g = await gate()
      if (!job && g !== 'off') {
        const next = await leaseJob(g)
        if (next)
          job = runJob(d, next, signal)
            .catch(() => console.error('YouTube job failed'))
            .finally(() => {
              job = null
            })
      }
      if (g === 'on') await fill(d, s, signal)
    } catch {
      console.error('YouTube worker cycle failed')
    }
    await sleep(every, undefined, { signal }).catch(() => {})
  }
  await Promise.allSettled([job, ...s.active.values()])
}

/** Starts the loop; the returned function stops it and resolves once everything has stopped. */
export function startYoutube(d: Deps) {
  const stop = new AbortController()
  const done = youtubeLoop(d, stop.signal)
  return async () => {
    stop.abort('shutdown' satisfies Stop)
    await done
  }
}
