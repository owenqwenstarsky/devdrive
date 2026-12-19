// The YouTube loop: scheduling, leasing and running yt-* jobs, filling download slots fairly, the
// limits, hourly cleanup and shutdown. What each job does is tested with its module; here those
// modules are stand-ins that record what they were asked to do.
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../../packages/database/src/client', async () =>
  (await import('../../../../packages/database/src/memory')).memoryClient(),
)
const h = vi.hoisted(() => ({ ran: [] as string[], error: null as Error | null, more: false }))
vi.mock('./sources', () => {
  const job = (name: string) =>
    vi.fn(async (_d: unknown, key: string) => {
      h.ran.push(name + ':' + key)
      if (h.error) throw h.error
    })
  return {
    indexSource: job('index'),
    resolveVideo: job('resolve'),
    refreshChannel: job('channel'),
    recheck: job('recheck'),
  }
})
vi.mock('./assets', () => ({
  fetchThumbs: vi.fn(async (_d: unknown, key: string) => {
    h.ran.push('thumbs:' + key)
    return h.more
  }),
}))
vi.mock('./tools', async (original) => ({
  ...(await original<typeof import('./tools')>()),
  updateTools: vi.fn(async (_d: unknown, force: boolean) => void h.ran.push('tools:' + force)),
}))
vi.mock('./download', async (original) => ({
  ...(await original<typeof import('./download')>()),
  backOff: vi.fn(async () => {}),
  downloadCopy: vi.fn(async () => {}),
}))
import type { Job } from '@prisma/client'
import { db } from '../../../../packages/database/src/client'
import { memory } from '../../../../packages/database/src/memory'
import { CONFIG_DEFAULTS } from '../../../../packages/domain/src/youtube'
import { setup } from '../../../../packages/storage/src/fixture'
import type { MemoryFs } from '../../../../packages/storage/src/memory'
import { putAsset } from '../../../../packages/storage/src/youtubeAssets'
import { backOff, downloadCopy } from './download'
import {
  cleanupYoutube,
  fill,
  gate,
  leaseJob,
  nextCopy,
  runJob,
  schedule,
  slots,
  startYoutube,
  underDailyLimit,
  youtubeLoop,
} from './loop'
import { deps, put } from './testing'
import { YtError } from './tools'

const V = (c: string) => c.repeat(11)
const DAY = 86400000
let fs: MemoryFs
beforeEach(() => {
  fs = setup()
  vi.clearAllMocks()
  h.ran = []
  h.error = null
  h.more = false
})
const config = (data: Record<string, unknown>) =>
  memory.tables.youtubeConfig.push({ ...CONFIG_DEFAULTS, ...data })
const jobs = () => memory.tables.job.map((j) => j.type + ':' + j.key).sort()
const signal = () => new AbortController().signal
const { d } = deps()

describe('the gate', () => {
  test('off when the feature is off, held while paused or backing off, otherwise on', async () => {
    expect(await gate()).toBe('on')
    config({ pausedUntil: new Date(Date.now() + 60000) })
    expect(await gate()).toBe('held')
    memory.tables.youtubeConfig[0].pausedUntil = new Date(Date.now() - 1000)
    expect(await gate()).toBe('on')
    memory.tables.youtubeConfig[0].paused = true
    expect(await gate()).toBe('held')
    memory.tables.instance[0].youtube = false
    expect(await gate()).toBe('off')
    memory.tables.instance = []
    expect(await gate()).toBe('off')
  })
})

describe('scheduling', () => {
  async function source(data: Record<string, unknown> = {}) {
    return db.youtubeSource.create({
      data: { owner: 'editor', kind: 'channel', input: 'x', interval: 60, ...data },
    })
  }
  test('due sources are queued for indexing and their next check moves ahead', async () => {
    const due = await source({ due: new Date(Date.now() - 1000) })
    await source({ due: new Date(Date.now() + 60000) })
    await source({ due: new Date(0), paused: true })
    await schedule()
    expect(jobs()).toEqual(['yt-index:' + due.id, 'yt-tools:daily'])
    expect(memory.tables.youtubeSource[0].due.getTime()).toBeGreaterThan(Date.now() + 59 * 60000)
    // Nothing new is queued until the next interval.
    memory.tables.job = []
    config({ toolChecked: new Date() })
    await schedule()
    expect(jobs()).toEqual([])
  })
  test('a source whose job failed for good is tried again at its next interval', async () => {
    const s = await source()
    await db.job.create({ data: { type: 'yt-index', key: s.id, failed: true, attempts: 6 } })
    await schedule()
    expect(memory.tables.job.find((j) => j.type === 'yt-index')).toMatchObject({
      failed: false,
      attempts: 0,
    })
  })
  test('tool updates are checked daily, even while YouTube work is held; nothing runs when off', async () => {
    config({ paused: true, toolChecked: new Date(Date.now() - 2 * DAY) })
    await source()
    await schedule()
    expect(jobs()).toEqual(['yt-tools:daily'])
    memory.tables.job = []
    memory.tables.instance[0].youtube = false
    await schedule()
    expect(jobs()).toEqual([])
  })
})

describe('jobs', () => {
  async function job(type: string, key = 'k', data: Record<string, unknown> = {}) {
    return db.job.create({ data: { type, key, ...data } })
  }
  test('only YouTube jobs are leased, and only tool updates while held', async () => {
    await job('index', 'item:1')
    await job('yt-index', 's1', { due: new Date(Date.now() - 2000) })
    await job('yt-tools', 'daily', { due: new Date(Date.now() - 1000) })
    const held = (await leaseJob('held'))!
    expect(held).toMatchObject({ type: 'yt-tools', attempts: 1 })
    expect(held.lease).toBeTruthy()
    expect(held.due.getTime()).toBeGreaterThan(Date.now())
    expect((await leaseJob('on'))!.type).toBe('yt-index')
    expect(await leaseJob('on')).toBeNull()
  })
  test.each([
    ['yt-index', 'index:k'],
    ['yt-resolve', 'resolve:k'],
    ['yt-channel', 'channel:k'],
    ['yt-recheck', 'recheck:k'],
    ['yt-thumbs', 'thumbs:k'],
    ['yt-tools', 'tools:false'],
    ['yt-unknown', null],
  ])('%s runs its work and is deleted', async (type, ran) => {
    await job(type)
    await runJob(d, (await leaseJob('on'))!, signal())
    expect(h.ran).toEqual(ran ? [ran] : [])
    expect(memory.tables.job).toEqual([])
  })
  test('an administrator’s update check runs even with automatic updates off', async () => {
    await job('yt-tools', 'now')
    await runJob(d, (await leaseJob('on'))!, signal())
    expect(h.ran).toEqual(['tools:true'])
  })
  test('thumbnails with more to fetch go round again', async () => {
    h.more = true
    await job('yt-thumbs', 's1')
    await runJob(d, (await leaseJob('on'))!, signal())
    expect(memory.tables.job).toMatchObject([{ type: 'yt-thumbs', key: 's1', lease: null, attempts: 0 }])
  })
  test('a request while the job runs leaves it queued to run again', async () => {
    await job('yt-index', 's1')
    const leased = (await leaseJob('on'))!
    // What the domain's enqueueJob does when someone asks for the job again.
    memory.tables.job[0].lease = null
    await runJob(d, leased, signal())
    expect(memory.tables.job).toHaveLength(1)
  })
  test('failures retry slowly and are marked failed after the sixth attempt', async () => {
    h.error = Error('boom')
    await job('yt-index', 's1')
    await runJob(d, (await leaseJob('on'))!, signal())
    const [j] = memory.tables.job
    expect(j).toMatchObject({ failed: false, lease: null, attempts: 1 })
    expect(j.due.getTime()).toBeGreaterThan(Date.now() + 110000)
    j.due = new Date(0)
    j.attempts = 5
    await runJob(d, (await leaseJob('on'))!, signal())
    expect(memory.tables.job[0]).toMatchObject({ failed: true, attempts: 6 })
  })
  test('a bot check backs off and releases the job without counting an attempt', async () => {
    h.error = new YtError('botCheck', 'bot')
    await job('yt-index', 's1')
    await runJob(d, (await leaseJob('on'))!, signal())
    expect(backOff).toHaveBeenCalledWith('botCheck')
    expect(memory.tables.job[0]).toMatchObject({ lease: null, attempts: 0, failed: false })
  })
  test('a job stopped by shutdown is released', async () => {
    h.error = Error('stopped')
    await job('yt-index', 's1')
    const stop = new AbortController()
    stop.abort('shutdown')
    await runJob(d, (await leaseJob('on'))!, stop.signal)
    expect(memory.tables.job[0]).toMatchObject({ lease: null, attempts: 0 })
    expect(backOff).not.toHaveBeenCalled()
  })
  test('the lease is renewed while the job runs', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await job('yt-index', 's1')
      const leased = (await leaseJob('on'))! as Job
      let due = 0
      vi.mocked((await import('./sources')).indexSource).mockImplementationOnce(
        async (): Promise<undefined> => {
          memory.tables.job[0].due = new Date(0)
          await vi.advanceTimersByTimeAsync(30000)
          await new Promise((r) => setTimeout(r, 0))
          due = memory.tables.job[0].due.getTime()
        },
      )
      await runJob(d, leased, signal())
      expect(due).toBeGreaterThan(Date.now())
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the download queue', () => {
  let n = 0
  async function queued(owner: string, data: Record<string, unknown> = {}) {
    return db.youtubeCopy.create({
      data: {
        owner,
        video: V(String.fromCharCode(97 + (n++ % 26))) + n,
        state: 'queued',
        due: new Date(Date.now() - 1000),
        ...data,
      },
    })
  }
  beforeEach(() => {
    n = 0
  })
  test('higher priority first, then the owner with fewer running, then whoever waited longest', async () => {
    const backfill = await queued('editor', { priority: 0, due: new Date(0) })
    const upload = await queued('viewer', { priority: 1 })
    const s = slots()
    const first = (await nextCopy(s))!
    expect(first.id).toBe(upload.id)
    expect(first).toMatchObject({ state: 'downloading' })
    expect(memory.tables.youtubeCopy.find((c) => c.id === upload.id)).toMatchObject({
      state: 'downloading',
      lease: first.lease,
    })
    // Same priority: the owner without a running download goes first.
    const other = await queued('viewer', { priority: 0 })
    s.active.set(first.id, Promise.resolve())
    s.running.set('viewer', 1)
    expect((await nextCopy(s))!.id).toBe(backfill.id)
    s.active.set(backfill.id, Promise.resolve())
    s.running.set('editor', 1)
    // Equal running: the owner who started longest ago.
    const more = await queued('editor', { priority: 0 })
    s.started.set('editor', 2)
    s.started.set('viewer', 1)
    expect((await nextCopy(s))!.id).toBe(other.id)
    s.active.set(other.id, Promise.resolve())
    expect((await nextCopy(s))!.id).toBe(more.id)
    expect(await nextCopy(s)).toBeNull()
  })
  test('paused owners, paused sources and copies not yet due wait; one-off copies are never paused by a source', async () => {
    const paused = await db.youtubeSource.create({
      data: { owner: 'editor', kind: 'channel', input: 'x', paused: true },
    })
    await queued('editor', { source: paused.id })
    await queued('editor', { due: new Date(Date.now() + 60000) })
    await queued('viewer')
    await db.youtubeSettings.create({ data: { user: 'viewer', paused: true } })
    expect(await nextCopy(slots())).toBeNull()
    const single = await queued('editor', { source: null })
    expect((await nextCopy(slots()))!.id).toBe(single.id)
  })
  test('a download left by a worker that stopped comes back once its lease runs out', async () => {
    const stale = await queued('editor', {
      state: 'downloading',
      lease: 'old',
      due: new Date(Date.now() - 1),
    })
    await queued('viewer', { state: 'downloading', lease: 'live', due: new Date(Date.now() + 60000) })
    const c = (await nextCopy(slots()))!
    expect(c.id).toBe(stale.id)
    expect(c.lease).not.toBe('old')
  })
  test('a copy someone changed meanwhile is skipped for the next owner’s', async () => {
    await queued('editor')
    const theirs = await queued('viewer')
    const original = db.youtubeCopy.findFirst.bind(db.youtubeCopy)
    const spy = vi.spyOn(db.youtubeCopy, 'findFirst').mockImplementation((async (args: never) => {
      const found = await original(args)
      // The editor cancels between the lookup and the lease.
      if (found?.owner === 'editor') memory.tables.youtubeCopy[0].state = 'listed'
      return found
    }) as never)
    try {
      expect((await nextCopy(slots()))!.id).toBe(theirs.id)
    } finally {
      spy.mockRestore()
    }
  })
  test('the daily limit counts finished and running downloads', async () => {
    expect(await underDailyLimit(0, 100)).toBe(true)
    await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('a'), state: 'done', finished: new Date() },
    })
    await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('b'), state: 'done', finished: new Date(Date.now() - 2 * DAY) },
    })
    expect(await underDailyLimit(2, 0)).toBe(true)
    expect(await underDailyLimit(2, 1)).toBe(false)
  })
  test('slots fill up to the configured number, then a pause follows each finished download', async () => {
    config({ concurrency: 2, pauseMin: 10, pauseMax: 20 })
    for (let i = 0; i < 4; i++) await queued(i % 2 ? 'viewer' : 'editor')
    let finish!: () => void
    vi.mocked(downloadCopy).mockImplementationOnce(() => new Promise<void>((r) => (finish = r)))
    const s = slots()
    await fill(d, s, signal())
    expect(downloadCopy).toHaveBeenCalledTimes(2)
    expect(new Set(vi.mocked(downloadCopy).mock.calls.map(([, c]) => c.owner))).toEqual(
      new Set(['editor', 'viewer']),
    )
    // The second download finished at once; the next starts only after the pause.
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
    expect(s.active.size).toBe(1)
    expect(s.next).toBeGreaterThanOrEqual(Date.now() + 9000)
    expect(s.next).toBeLessThanOrEqual(Date.now() + 20000)
    await fill(d, s, signal())
    expect(downloadCopy).toHaveBeenCalledTimes(2)
    s.next = 0
    await fill(d, s, signal())
    expect(downloadCopy).toHaveBeenCalledTimes(3)
    finish()
  })
  test('the daily limit and an empty queue stop filling; failures are logged', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    config({ concurrency: 9, dailyLimit: 1 })
    await queued('editor')
    await queued('editor')
    vi.mocked(downloadCopy).mockRejectedValueOnce(Error('database down'))
    const s = slots()
    await fill(d, s, signal())
    expect(downloadCopy).toHaveBeenCalledTimes(1)
    await new Promise((r) => setTimeout(r, 0))
    expect(error).toHaveBeenCalledWith('YouTube download failed')
    error.mockRestore()
  })
})

describe('cleanup', () => {
  const old = new Date(Date.now() - 2 * DAY)
  test('removes stale work and scratch directories, keeping queued downloads', async () => {
    const active = await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('a'), state: 'queued' },
    })
    const failed = await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('b'), state: 'failed' },
    })
    put(fs, `/data/files/.youtube/work/${active.id}/part`, 'x')
    put(fs, `/data/files/.youtube/work/${failed.id}/part`, 'x')
    put(fs, '/data/files/.youtube/tmp/s1/x', 'x')
    await cleanupYoutube()
    expect(fs.names('/data/files/.youtube/work')).toEqual([active.id])
    expect(fs.names('/data/files/.youtube/tmp')).toEqual([])
    // Recent directories stay, whatever they belong to.
    put(fs, '/data/files/.youtube/tmp/s2/x', 'x')
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime((await fs.lstat('/data/files/.youtube/tmp/s2')).mtimeMs + 1000)
      await cleanupYoutube()
      expect(fs.names('/data/files/.youtube/tmp')).toEqual(['s2'])
    } finally {
      vi.useRealTimers()
    }
  })
  test('copies whose Drive file is gone are no longer archived', async () => {
    memory.tables.item.push({
      id: 'kept',
      owner: 'editor',
      parent: null,
      name: 'a.mp4',
      kind: 'file',
      tags: [],
      size: 1n,
      head: 1,
      trashed: new Date(),
      updated: new Date(),
      mount: null,
    })
    await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('a'), state: 'done', item: 'kept' },
    })
    await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('b'), state: 'done', item: 'purged', mount: 'm' },
    })
    await db.youtubeCopy.create({ data: { owner: 'editor', video: V('c'), state: 'done', item: null } })
    await cleanupYoutube()
    expect(memory.tables.youtubeCopy.map((c) => [c.video, c.state, c.item, c.mount])).toEqual([
      [V('a'), 'done', 'kept', null],
      [V('b'), 'deleted', null, null],
      [V('c'), 'deleted', null, null],
    ])
  })
  test('videos, playlists and channels nothing refers to are removed with their assets', async () => {
    const UC = 'UC' + 'a'.repeat(22)
    const thumb = await putAsset(Buffer.from('t'), 'jpeg')
    const sub = await putAsset(Buffer.from('s'), 'vtt')
    const avatar = await putAsset(Buffer.from('a'), 'jpeg')
    await db.youtubeChannel.create({ data: { id: UC, title: 'Gone', avatar, refreshed: old } })
    await db.youtubeChannel.create({
      data: { id: 'UC' + 'b'.repeat(22), title: 'Followed', refreshed: old },
    })
    await db.youtubeSource.create({
      data: { owner: 'editor', kind: 'channel', input: 'x', remote: 'UC' + 'b'.repeat(22) },
    })
    await db.youtubeVideo.create({
      data: { id: V('a'), title: 'unused', channel: UC, thumb, thumbSmall: '', created: old },
    })
    await db.youtubeSubtitle.create({
      data: { video: V('a'), lang: 'en', auto: false, name: 'en', key: sub, clean: sub },
    })
    await db.youtubeVideo.create({ data: { id: V('b'), title: 'copied', created: old } })
    await db.youtubeCopy.create({ data: { owner: 'editor', video: V('b'), state: 'listed' } })
    await db.youtubeVideo.create({ data: { id: V('c'), title: 'in a playlist', created: old } })
    await db.youtubePlaylist.create({
      data: { id: 'PL' + 'k'.repeat(16), title: 'Kept', refreshed: old },
    })
    await db.youtubeSource.create({
      data: { owner: 'editor', kind: 'playlist', input: 'y', remote: 'PL' + 'k'.repeat(16) },
    })
    await db.youtubePlaylistEntry.create({
      data: { playlist: 'PL' + 'k'.repeat(16), video: V('c'), position: 0 },
    })
    await db.youtubeVideo.create({
      data: { id: V('d'), title: 'only in an old playlist', created: old },
    })
    await db.youtubePlaylist.create({
      data: { id: 'PL' + 'o'.repeat(16), title: 'Orphan', refreshed: old },
    })
    await db.youtubePlaylistEntry.create({
      data: { playlist: 'PL' + 'o'.repeat(16), video: V('d'), position: 0 },
    })
    await db.youtubeVideo.create({ data: { id: V('e'), title: 'just listed' } })
    await cleanupYoutube()
    expect(memory.tables.youtubeVideo.map((v) => v.id)).toEqual([V('b'), V('c'), V('e')])
    expect(memory.tables.youtubeSubtitle).toEqual([])
    expect(memory.tables.youtubePlaylist.map((p) => p.title)).toEqual(['Kept'])
    expect(memory.tables.youtubeChannel.map((c) => c.title)).toEqual(['Followed'])
    expect(memory.tables.youtubeAsset).toEqual([])
    expect(fs.names('/data/files/.youtube/assets')).toEqual([])
  })
  test('the daily sweep removes assets that nothing refers to', async () => {
    const used = await putAsset(Buffer.from('u'), 'jpeg')
    const stray = await putAsset(Buffer.from('s'), 'jpeg')
    const fresh = await putAsset(Buffer.from('f'), 'jpeg')
    await db.youtubeVideo.create({ data: { id: V('a'), title: 'a', thumbSmall: used } })
    await db.youtubeCopy.create({ data: { owner: 'editor', video: V('a') } })
    for (const a of memory.tables.youtubeAsset) if (a.id !== fresh) a.created = old
    await cleanupYoutube()
    expect(memory.tables.youtubeAsset).toHaveLength(3)
    await cleanupYoutube({ sweep: true })
    expect(memory.tables.youtubeAsset.map((a) => a.id).sort()).toEqual([used, fresh].sort())
    expect(fs.exists('/data/files/.youtube/assets/' + stray)).toBe(false)
  })
})

describe('the loop', () => {
  test('schedules, cleans up, runs a job and fills slots until stopped', async () => {
    config({ toolChecked: new Date() })
    const s = await db.youtubeSource.create({ data: { owner: 'editor', kind: 'channel', input: 'x' } })
    await db.youtubeCopy.create({ data: { owner: 'editor', video: V('a'), state: 'queued' } })
    let release!: () => void
    vi.mocked(downloadCopy).mockImplementationOnce(() => new Promise<void>((r) => (release = r)))
    const stop = startYoutube(d)
    await vi.waitFor(() => {
      expect(h.ran).toContain('index:' + s.id)
      expect(downloadCopy).toHaveBeenCalledTimes(1)
    })
    // Stopping aborts the running download with "shutdown" and waits for it.
    const [, , aborted] = vi.mocked(downloadCopy).mock.calls[0]
    let stopped = false
    const done = stop().then(() => (stopped = true))
    expect(aborted.aborted).toBe(true)
    expect(aborted.reason).toBe('shutdown')
    await new Promise((r) => setTimeout(r, 0))
    expect(stopped).toBe(false)
    release()
    await done
  })
  test('a failed cycle is logged and the loop carries on; nothing runs while off', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const spy = vi.spyOn(db.instance, 'findFirst').mockRejectedValueOnce(Error('database down'))
    memory.tables.instance[0].youtube = false
    await db.job.create({ data: { type: 'yt-index', key: 's1' } })
    const stop = new AbortController()
    const loop = youtubeLoop(d, stop.signal, 1)
    await vi.waitFor(() => expect(spy.mock.calls.length).toBeGreaterThan(3))
    stop.abort('shutdown')
    await loop
    expect(error).toHaveBeenCalledWith('YouTube worker cycle failed')
    expect(h.ran).toEqual([])
    spy.mockRestore()
    error.mockRestore()
  })
})
