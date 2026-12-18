import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../packages/database/src/client', async () =>
  (await import('../../../packages/database/src/memory')).memoryClient(),
)
import { memory } from '../../../packages/database/src/memory'
import { browse, command, manage, type Summary } from '../../../packages/domain/src/mounts'
import { setup, user } from '../../../packages/storage/src/fixture'
import type { MemoryFs } from '../../../packages/storage/src/memory'
import { record } from '../../../packages/storage/src/operations'
import { Watchers } from '../../../packages/storage/src/watch'
import { backoff, expire, recover, run, supervise } from './mounts'
import { BATCH, scan } from './reconciliation'

let fs: MemoryFs
const lib = '/mounts/media/library'
const admin = user('admin')
beforeEach(() => {
  fs = setup()
  fs.dir(lib + '/a/b')
  fs.file(lib + '/a/b/deep.txt', 'deep')
  fs.file(lib + '/top.txt', 'top')
})
afterEach(() => vi.useRealTimers())
const register = (writable = true) =>
  manage(admin, {
    op: 'register',
    root: 'media',
    path: 'library',
    name: 'Library',
    capacityBytes: 1e12,
    writable,
  }) as Promise<Summary>
async function scanAll(id: string) {
  let batches = 0
  while (await scan(id)) batches++
  return batches
}
const names = () => memory.tables.item.map((x) => x.name).sort()
const act = (b: object) =>
  command(admin, {
    op: '',
    id: '',
    parent: null,
    kind: 'folder',
    name: '',
    value: '',
    edit: false,
    base: 0,
    ...b,
  })

describe('reconciliation', () => {
  test('indexes the whole tree in bounded batches', async () => {
    for (let i = 0; i < BATCH + 5; i++) fs.dir(lib + '/dirs/d' + i)
    const m = await register()
    expect(await scanAll(m.id)).toBeGreaterThan(1)
    expect(names()).toEqual(expect.arrayContaining(['deep.txt', 'top.txt', 'd0', 'd' + (BATCH + 4)]))
    expect(memory.tables.mountScan[0].finished).toBeTruthy()
    expect(memory.tables.mount[0].scanned).toBeTruthy()
  })
  test('forgets removed entries only after a later verified scan', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const later = () => vi.setSystemTime(Date.now() + 60000)
    const m = await register()
    await scanAll(m.id)
    fs.remove(lib + '/a')
    later()
    await scanAll(m.id)
    // Marked missing during this scan, kept as a grace period.
    expect(names()).toContain('deep.txt')
    later()
    await scanAll(m.id)
    expect(names()).not.toContain('deep.txt')
    expect(names()).not.toContain('a')
  })
  test('a disconnected disk never causes deletion and reconnecting resumes', async () => {
    const m = await register(false)
    await scanAll(m.id)
    const before = names()
    const disk = fs.dir(lib)
    fs.unplug(lib)
    expect(await scan(m.id)).toBe(false)
    expect(await scan(m.id)).toBe(false)
    expect(names()).toEqual(before)
    expect(memory.tables.mount[0].available).toBe(false)
    expect(memory.tables.mountedEntry.every((e) => !e.missing)).toBe(true)
    // Reconnect the original filesystem.
    const parent = fs.dir('/mounts/media')
    parent.children.set('library', disk)
    await supervise(new Watchers(() => {}), Date.now() + 3600000)
    expect(memory.tables.mount[0].available).toBe(true)
    expect(memory.tables.job.some((j) => j.type === 'mount-scan')).toBe(true)
    await scanAll(m.id)
    expect(names()).toEqual(before)
  })
  test('outage checks back off up to an hour', async () => {
    expect([0, 1, 2, 20].map(backoff)).toEqual([15000, 30000, 60000, 3600000])
    const m = await register()
    fs.unplug(lib)
    const w = new Watchers(() => {})
    await supervise(w)
    await supervise(w, Date.now() + 1000)
    expect(memory.tables.mount[0].retries).toBe(0)
    await supervise(w, Date.now() + 16000)
    expect(memory.tables.mount[0].retries).toBe(1)
    expect(
      memory.tables.change.filter((c) => c.action === 'mount-offline' && c.mount === m.id),
    ).toHaveLength(1)
  })
})

describe('recovery', () => {
  test('finishes a trash move interrupted before its metadata update', async () => {
    const m = await register()
    const top = (await browse(admin, m.item, new URLSearchParams())).items.find(
      (x) => x.name === 'top.txt',
    )!
    const entry = '00000000-0000-4000-8000-000000000001'
    const op = await record({
      mount: m.id,
      kind: 'trash',
      item: top.id,
      actor: 'editor',
      source: 'top.txt',
      target: '.devdrive/trash/' + entry + '/top.txt',
    })
    fs.dir(lib + '/.devdrive/trash/' + entry)
    await fs.rename(lib + '/top.txt', lib + '/.devdrive/trash/' + entry + '/top.txt')
    memory.tables.mountOperation[0].created = new Date(Date.now() - 600000)
    await recover(m.id, lib)
    expect(memory.tables.mountOperation.find((o) => o.id === op.id)?.state).toBe('done')
    expect(memory.tables.item.find((x) => x.id === top.id)?.trashed).toBeTruthy()
    await act({ op: 'restore', id: top.id })
    expect(fs.text(lib + '/top.txt')).toBe('top')
  })
  test('abandons an operation that never reached the filesystem', async () => {
    const m = await register()
    await record({ mount: m.id, kind: 'move', actor: 'x', source: 'top.txt', target: 'a/top.txt' })
    memory.tables.mountOperation[0].created = new Date(Date.now() - 600000)
    await recover(m.id, lib)
    expect(memory.tables.mountOperation[0].state).toBe('abandoned')
    expect(fs.text(lib + '/top.txt')).toBe('top')
  })
  test('blocks a second change while an operation is pending', async () => {
    const m = await register()
    const top = (await browse(admin, m.item, new URLSearchParams())).items.find(
      (x) => x.name === 'top.txt',
    )!
    await record({
      mount: m.id,
      kind: 'rename',
      item: top.id,
      actor: 'x',
      source: 'top.txt',
      target: 'b.txt',
    })
    await expect(act({ op: 'trash', id: top.id })).rejects.toThrow('in progress')
  })
})

describe('versions', () => {
  test('the hourly job applies version limits and measures their size', async () => {
    const m = await register()
    const top = (await browse(admin, m.item, new URLSearchParams())).items.find(
      (x) => x.name === 'top.txt',
    )!
    // Three kept versions of top.txt, made the way Upload new version keeps them.
    fs.dir(lib + '/.devdrive/versions/' + top.id)
    for (const n of [1, 2, 3]) {
      fs.file(lib + '/.devdrive/versions/' + top.id + '/' + n, 'v' + n)
      memory.tables.revision.push({
        item: top.id,
        number: n,
        mount: m.id,
        path: '.devdrive/versions/' + top.id + '/' + n,
        size: 2n,
        author: '',
        created: new Date(),
        label: null,
      })
    }
    memory.tables.item.find((x) => x.id === top.id)!.head = 4
    memory.tables.mount[0].versionCount = 1
    const now = Date.now()
    await memory.write((tx) => expire(tx, now))
    expect(memory.tables.job.filter((j) => j.type === 'mount-versions')).toHaveLength(1)
    // Queued at most once an hour per mount.
    memory.tables.job = []
    await memory.write((tx) => expire(tx, now + 1000))
    expect(memory.tables.job.filter((j) => j.type === 'mount-versions')).toHaveLength(0)
    // Pruning pauses while the mount is read-only.
    memory.tables.mount[0].writable = false
    await run('mount-versions', m.id)
    expect(fs.names(lib + '/.devdrive/versions/' + top.id)).toEqual(['1', '2', '3'])
    memory.tables.mount[0].writable = true
    await run('mount-versions', m.id)
    expect(fs.names(lib + '/.devdrive/versions/' + top.id)).toEqual(['3'])
    expect(memory.tables.mount[0].versionBytes).toBe(2n)
  })
})

describe('retention', () => {
  test('purges expired trash, but not while the mount is unavailable', async () => {
    const m = await register()
    const top = (await browse(admin, m.item, new URLSearchParams())).items.find(
      (x) => x.name === 'top.txt',
    )!
    await act({ op: 'trash', id: top.id })
    const entry = memory.tables.mountTrashEntry[0]
    entry.expires = new Date(Date.now() - 1000)
    await memory.write((tx) => expire(tx))
    expect(memory.tables.job.some((j) => j.type === 'mount-purge' && j.key === entry.id)).toBe(true)
    memory.tables.mount[0].available = false
    await run('mount-purge', entry.id)
    expect(fs.names(lib + '/.devdrive/trash')).toEqual([entry.id])
    memory.tables.mount[0].available = true
    await run('mount-purge', entry.id)
    expect(fs.names(lib + '/.devdrive/trash')).toEqual([])
    expect(memory.tables.item.find((x) => x.id === top.id)).toBeUndefined()
  })
  test('measures trash usage for storage reporting', async () => {
    const m = await register()
    const top = (await browse(admin, m.item, new URLSearchParams())).items.find(
      (x) => x.name === 'top.txt',
    )!
    await act({ op: 'trash', id: top.id })
    await run('mount-usage', m.id)
    expect(memory.tables.mount[0].trashBytes).toBe(3n)
  })
})

describe('watchers', () => {
  test('coalesce events, ignore reserved paths and overflow into a full scan', async () => {
    vi.useFakeTimers()
    const flushed: (string[] | null)[] = []
    const w = new Watchers((_, dirs) => flushed.push(dirs), 100, 3)
    w.sync([{ id: 'm', base: lib }])
    fs.emit(lib + '/a/b/deep.txt')
    fs.emit(lib + '/a/b/other.txt')
    fs.emit(lib + '/.devdrive/trash/x')
    vi.advanceTimersByTime(150)
    expect(flushed[0]?.sort()).toEqual(['a/b', 'a/b/deep.txt', 'a/b/other.txt'])
    for (let i = 0; i < 5; i++) fs.emit(lib + '/f' + i)
    vi.advanceTimersByTime(150)
    expect(flushed[1]).toBeNull()
    fs.breakWatchers()
    expect(w.failed.has('m')).toBe(true)
    expect(w.watching('m')).toBe(false)
    w.close()
  })
  test('watcher events reconcile the changed directory', async () => {
    const m = await register()
    await scanAll(m.id)
    fs.file(lib + '/a/b/new.txt', 'n')
    await run('mount-dir', m.id + ':a/b')
    expect(names()).toContain('new.txt')
    await run('mount-dir', m.id + ':.devdrive/trash')
    await run('mount-dir', m.id + ':../escape')
  })
})
