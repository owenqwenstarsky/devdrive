// @vitest-environment node
// The background worker: housekeeping (expired uploads, links and invitations, trash retention,
// draft tombstones, mounted trash and versions, unused agent clients), the leased job queue with retries and backoff, and
// the loop with mount supervision and its SIGTERM shutdown. The database is an in-memory fake; time is fixed.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const NOW = new Date('2026-06-01T12:00:00Z').getTime()
const DAY = 86400000
type Row = Record<string, any>
const h = vi.hoisted(() => ({
  instance: { retention: 30 } as Row | null,
  uploads: [] as Row[],
  roots: [] as Row[],
  children: new Map<string, number>(),
  pending: new Map<string, number>(),
  due: null as Row | null,
  revisions: 0,
  attempt: { id: 'attempt-1', entry: 'entry-1' },
  entry: { id: 7, item: 'repo-item' },
  calls: [] as [string, unknown][],
  unlinkError: undefined as undefined | Error,
}))
const record = (name: string) => (args: unknown) => {
  h.calls.push([name, args])
  return Promise.resolve(args)
}
vi.mock('../../../packages/database/src/client', () => {
  const tx = {
    instance: { findFirst: async () => h.instance },
    upload: {
      findMany: async (args: unknown) => (h.calls.push(['upload.findMany', args]), h.uploads),
      delete: record('upload.delete'),
      count: async ({ where }: { where: { item: string } }) => h.pending.get(where.item) ?? 0,
    },
    job: {
      upsert: record('job.upsert'),
      findFirst: async (args: unknown) => (h.calls.push(['job.findFirst', args]), h.due),
      update: async (args: { data: Row }) => {
        h.calls.push(['job.update', args])
        return { ...h.due, attempts: h.due!.attempts + 1, lease: args.data.lease }
      },
    },
    shareLink: { deleteMany: record('shareLink.deleteMany') },
    invitation: { deleteMany: record('invitation.deleteMany') },
    item: {
      findMany: async (args: unknown) => (h.calls.push(['item.findMany', args]), h.roots),
      count: async ({ where }: { where: { parent: string } }) => h.children.get(where.parent) ?? 0,
      updateMany: record('item.updateMany'),
    },
    draft: { deleteMany: record('draft.deleteMany') },
  }
  return {
    write: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    db: {
      revision: { count: async () => h.revisions },
      mergeAttempt: { findUniqueOrThrow: async () => h.attempt },
      queueEntry: { findUniqueOrThrow: async () => h.entry },
      job: { deleteMany: record('db.job.deleteMany'), updateMany: record('db.job.updateMany') },
      $disconnect: vi.fn(async () => {}),
    },
  }
})
vi.mock('./indexing', () => ({ indexRevision: vi.fn(async () => {}) }))
vi.mock('./purge', () => ({ purgeItem: vi.fn(async () => {}) }))
vi.mock('../../../packages/storage/src/local', () => ({ file: (key: string) => '/data/files/' + key }))
vi.mock('../../../packages/domain/src/git', () => ({
  rpc: vi.fn(async () => ({ commit: 'abc' })),
  complete: vi.fn(async () => {}),
}))
vi.mock('node:fs/promises', () => ({
  unlink: vi.fn(async () => {
    if (h.unlinkError) throw h.unlinkError
  }),
}))
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn(async () => {}) }))
vi.mock('./mounts', () => ({
  expire: vi.fn(async () => {}),
  isMountJob: (type: string) => type.startsWith('mount-'),
  run: vi.fn(async () => false),
  supervise: vi.fn(async () => {}),
  watchers: { close: vi.fn() },
}))
vi.mock('../../../packages/storage/src/crossing', () => ({ runTransfer: vi.fn(async () => false) }))
vi.mock('../../../packages/auth/src/agents', () => ({ pruneAgentClients: vi.fn(async () => 0) }))
const youtube = vi.hoisted(() => ({ stop: vi.fn(async () => {}) }))
vi.mock('./youtube/deps', () => ({ realDeps: () => ({}) }))
vi.mock('./youtube/loop', () => ({ startYoutube: vi.fn(() => youtube.stop) }))

const { db, write } = await import('../../../packages/database/src/client')
const { indexRevision } = await import('./indexing')
const { purgeItem } = await import('./purge')
const git = await import('../../../packages/domain/src/git')
const { unlink } = await import('node:fs/promises')
const { setTimeout: sleep } = await import('node:timers/promises')
const mounts = await import('./mounts')
const { runTransfer } = await import('../../../packages/storage/src/crossing')
const { pruneAgentClients } = await import('../../../packages/auth/src/agents')
const { startYoutube } = await import('./youtube/loop')
const { cleanup, tick, run } = await import('./jobs')
const calls = (name: string) => h.calls.filter(([n]) => n === name).map(([, args]) => args)

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  h.instance = { retention: 30 }
  h.uploads = []
  h.roots = []
  h.children = new Map()
  h.pending = new Map()
  h.due = null
  h.revisions = 0
  h.calls = []
  h.unlinkError = undefined
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('cleanup', () => {
  test('does nothing before the instance is set up', async () => {
    h.instance = null
    await cleanup()
    expect(h.calls).toEqual([])
  })

  test('expired uploads are removed with their stored parts', async () => {
    h.uploads = [
      { id: 'u1', owner: 'user-1', result: null },
      { id: 'u2', owner: 'user-1', result: 'item-2' },
      // Mounted uploads stage on the host, so the mount's worker removes them.
      { id: 'u3', owner: 'mount:m1', result: null },
    ]
    await cleanup()
    expect(calls('upload.findMany')).toEqual([
      { where: { updated: { lt: new Date(NOW - DAY) } }, take: 100 },
    ])
    expect(calls('job.upsert').map((a: any) => a.create)).toEqual([
      { type: 'unlink', key: 'u1.part' },
      { type: 'unlink', key: 'u1' },
      { type: 'unlink', key: 'u2.part' },
      { type: 'mount-unlink', key: 'm1:u3' },
    ])
    expect(calls('job.upsert')[0]).toEqual({
      where: { type_key: { type: 'unlink', key: 'u1.part' } },
      create: { type: 'unlink', key: 'u1.part' },
      update: {},
    })
    expect(calls('upload.delete')).toEqual([
      { where: { id: 'u1' } },
      { where: { id: 'u2' } },
      { where: { id: 'u3' } },
    ])
  })

  test('agent clients that were never used are pruned in the same transaction', async () => {
    await cleanup()
    expect(pruneAgentClients).toHaveBeenCalledTimes(1)
    expect(vi.mocked(pruneAgentClients).mock.calls[0][0]).toHaveProperty('draft')
  })

  test('expired share links, invitations and week-old draft tombstones are deleted', async () => {
    await cleanup()
    expect(calls('shareLink.deleteMany')).toEqual([{ where: { expires: { lt: new Date(NOW) } } }])
    expect(calls('invitation.deleteMany')).toEqual([{ where: { expires: { lt: new Date(NOW) } } }])
    const [drafts] = calls('draft.deleteMany') as any[]
    expect(drafts.where.updated).toEqual({ lt: new Date(NOW - 7 * DAY) })
    expect(typeof drafts.where.body).toBe('string')
    // Mounted trash and versions follow each mount's own limits.
    expect(mounts.expire).toHaveBeenCalledTimes(1)
  })

  test('items past the retention period are purged leaves first', async () => {
    const trashed = new Date(NOW - 40 * DAY)
    h.roots = [
      { id: 'repo', kind: 'repo', trashed },
      { id: 'folder', kind: 'folder', trashed },
      { id: 'empty', kind: 'folder', trashed },
      { id: 'uploading', kind: 'file', trashed },
      { id: 'file', kind: 'file', trashed },
    ]
    h.children.set('folder', 2)
    h.pending.set('uploading', 1)
    await cleanup()
    expect(calls('item.findMany')).toEqual([
      { where: { mount: null, trashed: { lt: new Date(NOW - 30 * DAY) } }, take: 50 },
    ])
    // A folder with children passes its deadline down instead of being purged.
    expect(calls('item.updateMany')).toEqual([
      { where: { parent: 'folder', trashed: null }, data: { trashed } },
    ])
    expect(vi.mocked(purgeItem).mock.calls.map((c) => c[1])).toEqual(['empty', 'file'])
    // Purged revisions are unlinked through the job queue.
    h.calls = []
    await vi.mocked(purgeItem).mock.calls[0][2]('blob-key')
    expect(calls('job.upsert')).toEqual([
      {
        where: { type_key: { type: 'unlink', key: 'blob-key' } },
        create: { type: 'unlink', key: 'blob-key' },
        update: {},
      },
    ])
  })
})

describe('tick', () => {
  const due = (type: string, key: string, attempts = 0) => (h.due = { id: 'job-1', type, key, attempts })

  test('returns false when no job is due', async () => {
    expect(await tick()).toBe(false)
    expect(calls('job.findFirst')).toEqual([
      {
        where: { failed: false, due: { lte: new Date(NOW) }, NOT: { type: { startsWith: 'yt-' } } },
        orderBy: { due: 'asc' },
      },
    ])
  })

  test('leases the job, runs it and deletes it under the lease', async () => {
    due('index', 'item:3')
    expect(await tick()).toBe(true)
    const [lease] = calls('job.update') as any[]
    expect(lease.where).toEqual({ id: 'job-1' })
    expect(lease.data).toEqual({
      lease: expect.stringMatching(/^[0-9a-f-]{36}$/),
      attempts: { increment: 1 },
      due: new Date(NOW + 90000),
    })
    expect(indexRevision).toHaveBeenCalledWith('item:3')
    expect(calls('db.job.deleteMany')).toEqual([{ where: { id: 'job-1', lease: lease.data.lease } }])
  })

  test('unlink jobs delete unreferenced files; missing files are fine', async () => {
    due('unlink', 'blob')
    await tick()
    expect(unlink).toHaveBeenCalledWith('/data/files/blob')
    h.unlinkError = Object.assign(Error('missing'), { code: 'ENOENT' })
    await tick()
    expect(calls('db.job.deleteMany')).toHaveLength(2)
    expect(calls('db.job.updateMany')).toEqual([])
  })

  test('unlink jobs keep files that a revision still references', async () => {
    due('unlink', 'blob')
    h.revisions = 1
    await tick()
    expect(unlink).not.toHaveBeenCalled()
    expect(calls('db.job.deleteMany')).toHaveLength(1)
  })

  test('merge jobs recover the merge result from the Git service', async () => {
    due('merge', 'attempt-1')
    await tick()
    expect(git.rpc).toHaveBeenCalledWith('repo-item', 'recover', { operation: 'attempt-1' })
    expect(git.complete).toHaveBeenCalledWith(7, 'attempt-1', 'abc')
    vi.mocked(git.rpc).mockResolvedValueOnce({ commit: null })
    await tick()
    expect(git.complete).toHaveBeenLastCalledWith(7, 'attempt-1', 'failed')
  })

  test('mount jobs and transfers run in slices and re-queue until finished', async () => {
    due('mount-scan', 'm1')
    vi.mocked(mounts.run).mockResolvedValueOnce(true)
    await tick()
    expect(mounts.run).toHaveBeenCalledWith('mount-scan', 'm1')
    expect(calls('job.upsert')).toEqual([
      {
        where: { type_key: { type: 'mount-scan', key: 'm1' } },
        create: { type: 'mount-scan', key: 'm1' },
        update: {},
      },
    ])
    due('transfer', 't1')
    await tick()
    expect(runTransfer).toHaveBeenCalledWith('t1')
    // A finished transfer is not queued again.
    expect(calls('job.upsert')).toHaveLength(1)
    expect(calls('db.job.deleteMany')).toHaveLength(2)
  })

  test('unknown job types are dropped', async () => {
    due('legacy', 'x')
    expect(await tick()).toBe(true)
    expect(calls('db.job.deleteMany')).toHaveLength(1)
  })

  test('failures retry with exponential backoff and give up after six attempts', async () => {
    due('unlink', 'blob', 2)
    h.unlinkError = Object.assign(Error('denied'), { code: 'EACCES' })
    expect(await tick()).toBe(true)
    const [retry] = calls('db.job.updateMany') as any[]
    expect(retry).toEqual({
      where: { id: 'job-1', lease: expect.any(String) },
      data: { failed: false, lease: null, due: new Date(NOW + 1000 * 2 ** 3) },
    })
    expect(calls('db.job.deleteMany')).toEqual([])
    due('index', 'item:1', 5)
    vi.mocked(indexRevision).mockRejectedValueOnce(Error('bad'))
    await tick()
    expect((calls('db.job.updateMany')[1] as any).data).toMatchObject({ failed: true })
  })
})

describe('run', () => {
  let stop: () => void
  beforeEach(() => {
    vi.spyOn(process, 'on').mockImplementation(((event: string, fn: () => void) => {
      if (event === 'SIGTERM') stop = fn
      return process
    }) as typeof process.on)
  })

  test('cleans up, sleeps when idle and disconnects after SIGTERM', async () => {
    vi.mocked(sleep).mockImplementationOnce(async () => stop())
    await run()
    expect(calls('upload.findMany')).toHaveLength(1)
    expect(sleep).toHaveBeenCalledWith(2000)
    expect(mounts.supervise).toHaveBeenCalledTimes(1)
    expect(mounts.watchers.close).toHaveBeenCalled()
    expect(db.$disconnect).toHaveBeenCalled()
    // The YouTube loop runs beside the job loop and is stopped before disconnecting.
    expect(startYoutube).toHaveBeenCalledTimes(1)
    expect(youtube.stop).toHaveBeenCalledTimes(1)
    expect(youtube.stop.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(db.$disconnect).mock.invocationCallOrder[0],
    )
  })

  test('runs jobs back to back and cleans up at most once a minute', async () => {
    let jobs = 3
    h.due = { id: 'job', type: 'index', key: 'k', attempts: 0 }
    vi.mocked(indexRevision).mockImplementation(async () => {
      if (--jobs === 0) h.due = null
      vi.setSystemTime(Date.now() + 30000)
    })
    vi.mocked(sleep).mockImplementationOnce(async () => stop())
    await run()
    expect(indexRevision).toHaveBeenCalledTimes(3)
    expect(sleep).toHaveBeenCalledTimes(1)
    // t=0 cleanup; t=30s no; t=60s no (not more than a minute); t=90s cleanup.
    expect(calls('upload.findMany')).toHaveLength(2)
    // Mounts are checked when more than 30 seconds have passed: t=0 and t=60s.
    expect(mounts.supervise).toHaveBeenCalledTimes(2)
  })

  test('a failed cycle is logged and retried after a pause', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(write).mockRejectedValueOnce(Error('database unavailable'))
    vi.mocked(sleep)
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => stop())
    await run()
    expect(error).toHaveBeenCalledWith('Worker cycle failed')
    expect(vi.mocked(sleep).mock.calls).toEqual([[5000], [2000]])
    // The failed cleanup is retried on the next cycle.
    expect(calls('upload.findMany')).toHaveLength(1)
    expect(db.$disconnect).toHaveBeenCalledTimes(1)
  })
})
