// Git domain: branch validation, the Git service RPC, and every gitAction operation against a fake Prisma
// client and a stubbed fetch. Access checks are mocked so each operation's required level is asserted.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Fault } from './policy'
import { branch, complete, gitAction, gitSecret, gitUrl, reviewed, rpc } from './git'

const fake = vi.hoisted(() => {
  const fn = () => vi.fn(async (..._args: any[]): Promise<any> => undefined)
  const db = {
    repository: { findUniqueOrThrow: fn(), update: fn(), findUnique: fn() },
    queueEntry: {
      findMany: fn(),
      count: fn(),
      create: fn(),
      findFirstOrThrow: fn(),
      findFirst: fn(),
      update: fn(),
      findUniqueOrThrow: fn(),
    },
    release: { findMany: fn(), create: fn(), upsert: fn(), deleteMany: fn() },
    user: { findMany: fn() },
    mergeAttempt: { create: fn(), update: fn() },
    job: { create: fn(), deleteMany: fn() },
    credential: { findFirst: fn() },
  }
  return {
    db,
    need: vi.fn(async (..._args: any[]): Promise<any> => ({ kind: 'repo' })),
    event: vi.fn(async (..._args: any[]) => {}),
    writes: 0,
  }
})
vi.mock('../../database/src/client', () => ({
  db: fake.db,
  write: async (run: (tx: unknown) => unknown) => {
    fake.writes++
    return run(fake.db)
  },
}))
vi.mock('./access', () => ({ need: fake.need, event: fake.event }))
vi.mock('../../auth/src/server', () => ({ hash: (s: string) => 'h:' + s }))

const SECRET = 'x'.repeat(24)
const item = randomUUID()
const fetchMock = vi.fn()
const reply = (body: unknown, ok = true) => ({ ok, json: async () => body })
const sent = (i = 0) => {
  const [url, init] = fetchMock.mock.calls[i]
  return { url, init, body: JSON.parse(init.body) }
}

beforeEach(() => {
  for (const table of Object.values(fake.db)) for (const f of Object.values(table)) f.mockReset()
  fake.need.mockReset().mockResolvedValue({ kind: 'repo' })
  fake.event.mockReset()
  fake.writes = 0
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubEnv('GIT_SECRET', SECRET)
  vi.stubEnv('GIT_URL', 'http://git.test:1')
  fake.db.repository.findUniqueOrThrow.mockResolvedValue({ item, protected: false })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('branch names', () => {
  test('valid names map to heads', () => {
    expect(branch('main')).toBe('refs/heads/main')
    expect(branch('feature/x-1.2_y')).toBe('refs/heads/feature/x-1.2_y')
  })
  test.each(['', '-x', '.x', 'a..b', 'a//b', 'x.lock', 'a b', 'a'.repeat(182)])('rejects %j', (s) => {
    expect(() => branch(s)).toThrow(expect.objectContaining({ message: 'Invalid branch', status: 400 }))
  })
  test('reviewed requires the same commits that were reviewed', () => {
    expect(() => reviewed('a', 'b', 'a', 'b')).not.toThrow()
    expect(() => reviewed('a', 'b', 'a', 'c')).toThrow(expect.objectContaining({ status: 409 }))
    expect(() => reviewed('a', 'b', 'x', 'b')).toThrow('Branch changed. Refresh review.')
  })
})

describe('service configuration', () => {
  test('gitUrl defaults to the local service', () => {
    expect(gitUrl()).toBe('http://git.test:1')
    vi.stubEnv('GIT_URL', '')
    expect(gitUrl()).toBe('http://127.0.0.1:4100')
  })
  test('gitSecret needs at least 24 characters', () => {
    expect(gitSecret()).toBe(SECRET)
    vi.stubEnv('GIT_SECRET', 'short')
    expect(() => gitSecret()).toThrow(
      expect.objectContaining({ message: 'Configure Git secret', status: 503 }),
    )
    vi.stubEnv('GIT_SECRET', '')
    expect(() => gitSecret()).toThrow('Configure Git secret')
  })
  test('rpc posts the operation with the shared secret and returns the JSON reply', async () => {
    fetchMock.mockResolvedValue(reply({ tags: [] }))
    expect(await rpc('id1', 'browse', { target: 'main', id: 'ignored', op: 'ignored' })).toEqual({
      tags: [],
    })
    const { url, init, body } = sent()
    expect(url).toBe('http://git.test:1/rpc')
    expect(init).toMatchObject({ method: 'POST', headers: { authorization: SECRET }, cache: 'no-store' })
    expect(body).toEqual({ target: 'main', id: 'id1', op: 'browse' })
    fetchMock.mockResolvedValue(reply({}))
    await rpc('id2', 'x')
    expect(sent(1).body).toEqual({ id: 'id2', op: 'x' })
  })
  test('rpc turns a failed reply into a conflict fault', async () => {
    fetchMock.mockResolvedValue(reply({}, false))
    const e = await rpc('id', 'merge').catch((e) => e)
    expect(e).toBeInstanceOf(Fault)
    expect(e).toMatchObject({
      status: 409,
      message: 'Git operation failed. Check branches and conflicts.',
    })
  })
  test('rpc passes on the message the Git service gives for its own refusals', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ error: 'Missing file' }),
    })
    await expect(rpc('id', 'raw')).rejects.toMatchObject({ status: 404, message: 'Missing file' })
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: 'Odd' }) })
    await expect(rpc('id', 'raw')).rejects.toMatchObject({ status: 409, message: 'Odd' })
    fetchMock.mockResolvedValue({ ok: false, status: 409, json: async () => Promise.reject(Error()) })
    await expect(rpc('id', 'raw')).rejects.toMatchObject({
      message: 'Git operation failed. Check branches and conflicts.',
    })
  })
  test('rpc refuses to call the service without a secret', async () => {
    vi.stubEnv('GIT_SECRET', '')
    await expect(rpc('id', 'browse')).rejects.toMatchObject({ status: 503 })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('complete', () => {
  test('records the merged commit and clears the recovery job', async () => {
    await complete(4, 'op1', 'abc')
    expect(fake.db.mergeAttempt.update).toHaveBeenCalledWith({
      where: { id: 'op1' },
      data: { result: 'abc' },
    })
    expect(fake.db.queueEntry.update).toHaveBeenCalledWith({ where: { id: 4 }, data: { merged: 'abc' } })
    expect(fake.db.job.deleteMany).toHaveBeenCalledWith({ where: { type: 'merge', key: 'op1' } })
  })
  test('a failed attempt leaves the queue entry unmerged', async () => {
    await complete(4, 'op1', 'failed')
    expect(fake.db.mergeAttempt.update).toHaveBeenCalledWith({
      where: { id: 'op1' },
      data: { result: 'failed' },
    })
    expect(fake.db.queueEntry.update).not.toHaveBeenCalled()
    expect(fake.db.job.deleteMany).toHaveBeenCalled()
  })
})

describe('gitAction', () => {
  const act = (input: Record<string, unknown>) => gitAction('u1', { id: item, ...input })

  test('validates the request shape', async () => {
    await expect(gitAction('u1', { id: 'not-a-uuid', op: 'browse' })).rejects.toThrow()
    await expect(act({ op: 'browse', strategy: 'rebase' })).rejects.toThrow()
    expect(fake.need).not.toHaveBeenCalled()
  })
  test('needs a repository item', async () => {
    fake.need.mockResolvedValue({ kind: 'folder' })
    await expect(act({ op: 'browse' })).rejects.toMatchObject({ status: 403 })
    expect(fake.db.repository.findUniqueOrThrow).not.toHaveBeenCalled()
  })
  test.each([
    ['browse', 1],
    ['review', 1],
    ['log', 1],
    ['commit', 1],
    ['files', 1],
    ['raw', 1],
    ['refs', 1],
    ['protect', 3],
    ['default', 3],
    ['queue', 2],
    ['merge', 2],
    ['raise', 2],
    ['release', 2],
    ['unrelease', 2],
    ['close', 2],
    ['reopen', 2],
    ['delete-branch', 2],
  ])('%s requires access level %i', async (op, level) => {
    fake.need.mockRejectedValue(new Fault('Item unavailable', 404))
    await expect(act({ op })).rejects.toMatchObject({ status: 404 })
    expect(fake.need).toHaveBeenCalledWith(fake.db, 'u1', item, level)
  })

  test('browse combines the service listing with queue and releases', async () => {
    fetchMock.mockResolvedValue(reply({ files: ['a'], tags: ['v1'] }))
    const created = new Date('2026-12-01T10:00:00Z')
    fake.db.queueEntry.findMany.mockResolvedValue([
      { id: 1, author: 'u1', merged: null, closed: created, created },
      { id: 2, author: 'gone', merged: null },
    ])
    fake.db.user.findMany.mockResolvedValue([{ id: 'u1', handle: 'ada' }])
    fake.db.release.findMany.mockResolvedValue([{ tag: 'v1', notes: 'n', created }])
    expect(await act({ op: 'browse', path: 'src' })).toEqual({
      files: ['a'],
      tags: ['v1'],
      repo: { item, protected: false },
      queue: [
        {
          id: 1,
          author: 'u1',
          authorName: 'ada',
          merged: null,
          closed: created.toISOString(),
          created: created.toISOString(),
        },
        { id: 2, author: 'gone', authorName: '', merged: null, closed: null, created: null },
      ],
      releases: [{ tag: 'v1', notes: 'n', created: created.toISOString() }],
    })
    expect(sent().body).toEqual({
      target: '',
      path: 'src',
      commit: '',
      skip: 0,
      id: item,
      op: 'browse',
    })
    expect(fake.db.queueEntry.findMany).toHaveBeenCalledWith({
      where: { item },
      orderBy: { priority: 'asc' },
    })
    expect(fake.db.user.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['u1', 'gone'] } },
      select: { id: true, handle: true },
    })
  })
  test('an empty queue looks up no authors', async () => {
    fetchMock.mockResolvedValue(reply({ files: [] }))
    fake.db.queueEntry.findMany.mockResolvedValue([])
    fake.db.release.findMany.mockResolvedValue([])
    expect(await act({ op: 'browse' })).toMatchObject({ queue: [], releases: [] })
    expect(fake.db.user.findMany).not.toHaveBeenCalled()
  })
  test.each(['log', 'commit', 'files', 'raw', 'refs'])('%s is passed to the Git service', async (op) => {
    fetchMock.mockResolvedValue(reply({ ok: op }))
    expect(await act({ op, target: 'dev', path: 'a.ts', commit: 'abc1', skip: 50 })).toEqual({ ok: op })
    expect(sent().body).toEqual({
      target: 'dev',
      path: 'a.ts',
      commit: 'abc1',
      skip: 50,
      id: item,
      op,
    })
  })
  test('the default branch is set by the Git service after checking the name', async () => {
    fetchMock.mockResolvedValue(reply({ head: 'trunk' }))
    expect(await act({ op: 'default', target: 'trunk' })).toEqual({ head: 'trunk' })
    expect(sent().body).toEqual({ target: 'trunk', id: item, op: 'default' })
    await expect(act({ op: 'default', target: '../x' })).rejects.toThrow('Invalid branch')
  })
  test('deleting a branch refuses one that is queued, and records the deletion', async () => {
    fake.db.queueEntry.findFirst.mockResolvedValueOnce({ number: 4 })
    await expect(act({ op: 'delete-branch', source: 'feat' })).rejects.toMatchObject({
      status: 409,
      message: 'This branch is queued to merge (#4). Close that first.',
    })
    expect(fake.db.queueEntry.findFirst).toHaveBeenCalledWith({
      where: { item, merged: null, closed: null, source: 'feat' },
    })
    fetchMock.mockResolvedValue(reply({ deleted: 'feat' }))
    expect(await act({ op: 'delete-branch', source: 'feat', a: 'abc' })).toEqual({ deleted: 'feat' })
    expect(sent().body).toEqual({ source: 'feat', a: 'abc', id: item, op: 'delete-branch' })
    expect(fake.event).toHaveBeenCalledWith(fake.db, 'u1', 'delete-branch', item)
  })
  test('on a protected repository, deleting a branch needs the manage level', async () => {
    fake.db.repository.findUniqueOrThrow.mockResolvedValue({ item, protected: true })
    fetchMock.mockResolvedValue(reply({ deleted: 'feat' }))
    await act({ op: 'delete-branch', source: 'feat' })
    expect(fake.need).toHaveBeenLastCalledWith(fake.db, 'u1', item, 3)
  })
  test('protect toggles branch protection', async () => {
    fake.db.repository.update.mockResolvedValue({ protected: true })
    expect(await act({ op: 'protect' })).toEqual({ protected: true })
    expect(fake.db.repository.update).toHaveBeenCalledWith({
      where: { item },
      data: { protected: true },
    })
  })
  test('release requires an existing tag', async () => {
    fetchMock.mockResolvedValue(reply({ tags: ['v1'] }))
    await expect(act({ op: 'release', title: 'v2' })).rejects.toMatchObject({
      message: 'Select an existing tag',
      status: 400,
    })
    expect(fake.db.release.upsert).not.toHaveBeenCalled()
    fake.db.release.upsert.mockResolvedValue({ tag: 'v1' })
    expect(await act({ op: 'release', title: 'v1', description: 'notes' })).toEqual({ tag: 'v1' })
    // Publishing an existing release again updates its notes.
    expect(fake.db.release.upsert).toHaveBeenCalledWith({
      where: { item_tag: { item, tag: 'v1' } },
      create: { item, tag: 'v1', notes: 'notes' },
      update: { notes: 'notes' },
    })
    expect(sent(1).body).toEqual({ target: '', path: '', id: item, op: 'browse' })
  })
  test('unrelease removes the release, keeping the tag', async () => {
    expect(await act({ op: 'unrelease', title: 'v1' })).toEqual({ ok: true })
    expect(fake.db.release.deleteMany).toHaveBeenCalledWith({ where: { item, tag: 'v1' } })
    expect(fetchMock).not.toHaveBeenCalled()
  })
  test('queue refuses merging a branch into itself, or invalid names', async () => {
    await expect(act({ op: 'queue', source: 'main', target: 'main' })).rejects.toMatchObject({
      status: 400,
      message: 'Choose two different branches',
    })
    await expect(act({ op: 'queue', source: 'a b', target: 'main' })).rejects.toThrow('Invalid branch')
    expect(fetchMock).not.toHaveBeenCalled()
  })
  test('queue refuses a branch already queued into the same target', async () => {
    fake.db.queueEntry.findFirst.mockResolvedValue({ number: 2 })
    await expect(act({ op: 'queue', source: 'feat', target: 'main' })).rejects.toMatchObject({
      status: 409,
      message: 'feat is already queued into main (#2)',
    })
    expect(fake.db.queueEntry.findFirst).toHaveBeenCalledWith({
      where: { item, merged: null, closed: null, source: 'feat', target: 'main' },
    })
  })
  test('queue appends an entry, titled from the input, the commit subject or the branch', async () => {
    fake.db.queueEntry.count.mockResolvedValue(2)
    fake.db.queueEntry.create.mockImplementation(async ({ data }) => data)
    fetchMock.mockResolvedValue(reply({ subject: 'Fix it' }))
    expect(
      await act({ op: 'queue', source: 'feat', target: 'main', title: 'Mine', description: 'd' }),
    ).toEqual({
      author: 'u1',
      item,
      number: 3,
      priority: 3,
      source: 'feat',
      target: 'main',
      title: 'Mine',
      description: 'd',
    })
    expect(sent().body).toEqual({ source: 'feat', target: 'main', id: item, op: 'review' })
    expect(fake.need).toHaveBeenLastCalledWith(fake.db, 'u1', item, 2)
    expect(await act({ op: 'queue', source: 'feat', target: 'main' })).toMatchObject({
      title: 'Fix it',
    })
    fetchMock.mockResolvedValue(reply({}))
    expect(await act({ op: 'queue', source: 'feat', target: 'main' })).toMatchObject({ title: 'feat' })
  })
  test('review compares branches, or shows the merged commit once merged', async () => {
    fake.db.queueEntry.findFirstOrThrow.mockResolvedValue({ source: 's', target: 't', merged: null })
    fetchMock.mockResolvedValue(reply({ diff: 1 }))
    expect(await act({ op: 'review', entry: 7 })).toEqual({ diff: 1 })
    expect(fake.db.queueEntry.findFirstOrThrow).toHaveBeenCalledWith({ where: { item, id: 7 } })
    expect(sent().body).toEqual({ source: 's', target: 't', id: item, op: 'review' })
    fake.db.queueEntry.findFirstOrThrow.mockResolvedValue({ source: 's', target: 't', merged: 'c1' })
    await act({ op: 'review', entry: 7 })
    expect(sent(1).body).toEqual({ commit: 'c1', id: item, op: 'review' })
  })
  test('merged entries cannot be raised or merged again', async () => {
    fake.db.queueEntry.findFirstOrThrow.mockResolvedValue({ merged: 'c1' })
    await expect(act({ op: 'raise', entry: 1 })).rejects.toMatchObject({
      message: 'Already merged',
      status: 409,
    })
    await expect(act({ op: 'merge', entry: 1 })).rejects.toMatchObject({ status: 409 })
  })
  test('raise swaps priority with the entry ahead of it', async () => {
    fake.db.queueEntry.findFirstOrThrow.mockResolvedValue({ id: 5, priority: 3, merged: null })
    fake.db.queueEntry.findFirst.mockResolvedValue({ id: 2, priority: 1 })
    expect(await act({ op: 'raise', entry: 5 })).toEqual({ ok: true })
    expect(fake.db.queueEntry.findFirst).toHaveBeenCalledWith({
      where: { item, merged: null, closed: null, priority: { lt: 3 } },
      orderBy: { priority: 'desc' },
    })
    expect(fake.db.queueEntry.update.mock.calls).toEqual([
      [{ where: { id: 2 }, data: { priority: 3 } }],
      [{ where: { id: 5 }, data: { priority: 1 } }],
    ])
  })
  test('raise at the front of the queue changes nothing', async () => {
    fake.db.queueEntry.findFirstOrThrow.mockResolvedValue({ id: 5, priority: 1, merged: null })
    fake.db.queueEntry.findFirst.mockResolvedValue(null)
    expect(await act({ op: 'raise', entry: 5 })).toEqual({ ok: true })
    expect(fake.db.queueEntry.update).not.toHaveBeenCalled()
  })
  test('unknown operations are refused', async () => {
    await expect(act({ op: 'delete', entry: 1 })).rejects.toThrow()
    expect(fake.need).not.toHaveBeenCalled()
  })
  test('people close and reopen their own entries; others need the manage level', async () => {
    fake.db.queueEntry.findFirstOrThrow.mockResolvedValue({
      id: 5,
      author: 'u1',
      source: 'feat',
      target: 'main',
      merged: null,
    })
    fake.db.queueEntry.update.mockImplementation(async ({ data }) => data)
    vi.useFakeTimers({ now: 5000 })
    try {
      expect(await act({ op: 'close', entry: 5 })).toEqual({ closed: new Date(5000) })
    } finally {
      vi.useRealTimers()
    }
    expect(fake.need).toHaveBeenCalledTimes(1)
    expect(await act({ op: 'reopen', entry: 5 })).toEqual({ closed: null })
    fake.db.queueEntry.findFirstOrThrow.mockResolvedValue({ id: 5, author: 'other', merged: null })
    await act({ op: 'close', entry: 5 })
    expect(fake.need).toHaveBeenLastCalledWith(fake.db, 'u1', item, 3)
  })
  test('reopening refuses when the same branches were queued again meanwhile', async () => {
    fake.db.queueEntry.findFirstOrThrow.mockResolvedValue({
      id: 5,
      author: 'u1',
      source: 'feat',
      target: 'main',
      merged: null,
    })
    fake.db.queueEntry.findFirst.mockResolvedValue({ number: 8 })
    await expect(act({ op: 'reopen', entry: 5 })).rejects.toMatchObject({
      message: 'feat is already queued into main (#8)',
    })
  })
  test('closed entries cannot be raised or merged', async () => {
    fake.db.queueEntry.findFirstOrThrow.mockResolvedValue({ merged: null, closed: new Date() })
    for (const op of ['raise', 'merge'])
      await expect(act({ op, entry: 1 })).rejects.toMatchObject({
        message: 'This entry is closed. Reopen it first.',
      })
  })
  test('merge records an attempt and recovery job, calls the service, then completes', async () => {
    const q = { id: 5, source: 'feat', target: 'main', title: 'T', merged: null }
    fake.db.queueEntry.findFirstOrThrow.mockResolvedValue(q)
    fake.db.queueEntry.findUniqueOrThrow.mockResolvedValue(q)
    fake.db.mergeAttempt.create.mockResolvedValue({ id: 'att' })
    fetchMock.mockResolvedValue(reply({ commit: 'merged1' }))
    vi.useFakeTimers({ now: 1000 })
    try {
      expect(await act({ op: 'merge', entry: 5, a: 'A', b: 'B', strategy: 'squash' })).toEqual({
        commit: 'merged1',
      })
    } finally {
      vi.useRealTimers()
    }
    expect(fake.db.mergeAttempt.create).toHaveBeenCalledWith({
      data: { entry: 5, source: 'A', target: 'B', strategy: 'squash' },
    })
    expect(fake.db.job.create).toHaveBeenCalledWith({
      data: { type: 'merge', key: 'att', due: new Date(121000) },
    })
    expect(fake.event).toHaveBeenCalledWith(fake.db, 'u1', 'merge', item)
    expect(sent().body).toEqual({
      source: 'feat',
      target: 'main',
      a: 'A',
      b: 'B',
      title: 'T',
      strategy: 'squash',
      operation: 'att',
      id: item,
      op: 'merge',
    })
    expect(fake.db.mergeAttempt.update).toHaveBeenCalledWith({
      where: { id: 'att' },
      data: { result: 'merged1' },
    })
    expect(fake.db.queueEntry.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: { merged: 'merged1' },
    })
  })
  test('merge refuses an entry merged concurrently', async () => {
    fake.db.queueEntry.findFirstOrThrow.mockResolvedValue({ id: 5, merged: null })
    fake.db.queueEntry.findUniqueOrThrow.mockResolvedValue({ id: 5, merged: 'other' })
    await expect(act({ op: 'merge', entry: 5 })).rejects.toMatchObject({ status: 403 })
    expect(fake.db.mergeAttempt.create).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })
  test('a failed merge keeps the attempt for the recovery job', async () => {
    fake.db.queueEntry.findFirstOrThrow.mockResolvedValue({ id: 5, merged: null })
    fake.db.queueEntry.findUniqueOrThrow.mockResolvedValue({ id: 5, merged: null })
    fake.db.mergeAttempt.create.mockResolvedValue({ id: 'att' })
    fetchMock.mockResolvedValue(reply({}, false))
    await expect(act({ op: 'merge', entry: 5 })).rejects.toMatchObject({ status: 409 })
    expect(fake.db.job.create).toHaveBeenCalled()
    expect(fake.db.mergeAttempt.update).not.toHaveBeenCalled()
    expect(fake.db.job.deleteMany).not.toHaveBeenCalled()
  })
})
