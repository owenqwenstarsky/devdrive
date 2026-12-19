// Importing finished downloads into Drive, in memory only. My Drive uploads use node:fs directly,
// so those calls are routed to the same in-memory filesystem as everything else.
import { beforeEach, describe, expect, test, vi } from 'vitest'
const h = vi.hoisted(() => ({ fs: null as unknown as MemoryFs }))
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  createReadStream: (p: string) => h.fs.read(p),
}))
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof import('node:fs/promises')>()),
  mkdir: (p: string) => h.fs.mkdir(p, true),
  link: (a: string, b: string) => h.fs.link(a, b),
  unlink: (p: string) => h.fs.unlink(p),
  open: async (p: string) => {
    if (!h.fs.exists(p)) h.fs.file(p, '')
    return { close: async () => {} }
  },
}))
import { memory } from '../../database/src/memory'
import { browse, manage, type Summary } from '../../domain/src/mounts'
import { importFile } from './imports'
import { setup, user } from './fixture'
import type { MemoryFs } from './memory'

let fs: MemoryFs
const lib = '/mounts/media/library'
const work = '/data/files/.youtube/work/w1'
beforeEach(() => {
  fs = setup()
  h.fs = fs
  fs.dir(lib)
  fs.dir(work)
})
async function register(writable = true): Promise<Summary> {
  return manage(user('admin'), {
    op: 'register',
    root: 'media',
    path: 'library',
    name: 'Library',
    writable,
    members: [{ user: 'editor', edit: writable }],
  }) as Promise<Summary>
}
const blob = (item: string) => {
  const rev = memory.tables.revision.find((r) => r.item === item)!
  return fs.text('/data/files/' + rev.key)
}

describe('My Drive', () => {
  test('moves the file into a new item, with its revision, index job and change', async () => {
    fs.file(work + '/video.mp4', 'moving pictures')
    const id = await importFile('editor', { parent: null, name: 'video.mp4', path: work + '/video.mp4' })
    const item = memory.tables.item.find((x) => x.id === id)!
    expect(item).toMatchObject({
      owner: 'editor',
      parent: null,
      name: 'video.mp4',
      kind: 'file',
      mount: null,
    })
    expect(item.size).toBe(15n)
    expect(blob(id)).toBe('moving pictures')
    // Moved, not copied, and nothing left staged.
    expect(fs.exists(work + '/video.mp4')).toBe(false)
    expect(fs.names('/data/files').filter((n) => n.endsWith('.part'))).toEqual([])
    expect(memory.tables.upload).toEqual([expect.objectContaining({ result: id })])
    expect(memory.tables.job.some((j) => j.type === 'index' && j.key === id + ':1')).toBe(true)
  })

  test('a second file with the same name is a separate item', async () => {
    fs.file(work + '/a.mp4', 'one')
    const first = await importFile('editor', { parent: null, name: 'Clip.mp4', path: work + '/a.mp4' })
    fs.file(work + '/b.mp4', 'two')
    const second = await importFile('editor', { parent: null, name: 'Clip.mp4', path: work + '/b.mp4' })
    expect(second).not.toBe(first)
    expect(blob(first)).toBe('one')
    expect(blob(second)).toBe('two')
  })

  test('a refused import leaves the file where it was and no upload behind', async () => {
    fs.file(work + '/big.mp4', 'x'.repeat(50))
    memory.tables.user.find((u) => u.id === 'editor')!.quota = 10n
    await expect(
      importFile('editor', { parent: null, name: 'big.mp4', path: work + '/big.mp4' }),
    ).rejects.toThrow()
    expect(fs.text(work + '/big.mp4')).toBe('x'.repeat(50))
    expect(memory.tables.upload).toHaveLength(0)
    expect(memory.tables.item).toHaveLength(0)
  })

  test('an empty file', async () => {
    fs.file(work + '/empty.vtt', '')
    const id = await importFile('editor', { parent: null, name: 'empty.vtt', path: work + '/empty.vtt' })
    expect(memory.tables.item.find((x) => x.id === id)?.size).toBe(0n)
  })

  test('a failed commit moves the file back and cancels the upload', async () => {
    fs.file(work + '/v.mp4', 'abc')
    // Storing the committed blob fails.
    vi.spyOn(fs, 'link').mockRejectedValueOnce(Object.assign(Error('disk went away'), { code: 'EIO' }))
    await expect(
      importFile('editor', { parent: null, name: 'v.mp4', path: work + '/v.mp4' }),
    ).rejects.toThrow('disk went away')
    expect(fs.text(work + '/v.mp4')).toBe('abc')
    expect(memory.tables.upload).toHaveLength(0)
  })
})

describe('mounted folders', () => {
  test('copies the file into the mount and keeps the original', async () => {
    const m = await register()
    fs.file(work + '/video.mp4', 'on the disk')
    const id = await importFile('editor', {
      parent: m.item,
      name: 'video.mp4',
      path: work + '/video.mp4',
    })
    expect(fs.text(lib + '/video.mp4')).toBe('on the disk')
    expect(fs.text(work + '/video.mp4')).toBe('on the disk')
    const page = await browse(user('editor'), m.item, new URLSearchParams())
    expect(page.items.find((x) => x.name === 'video.mp4')?.id).toBe(id)
    expect(fs.names(lib).filter((n) => n !== '.devdrive')).toEqual(['video.mp4'])
  })

  test('a mounted folder the person can only view refuses the import', async () => {
    const m = await register(false)
    fs.file(work + '/video.mp4', 'x')
    await expect(
      importFile('editor', { parent: m.item, name: 'video.mp4', path: work + '/video.mp4' }),
    ).rejects.toThrow()
    expect(fs.names(lib).filter((n) => n !== '.devdrive')).toEqual([])
    expect(fs.text(work + '/video.mp4')).toBe('x')
  })
})

test('mounted names that are taken are kept side by side', async () => {
  const m = await register()
  fs.file(lib + '/clip.mp4', 'old')
  fs.file(work + '/clip.mp4', 'new')
  await importFile('editor', { parent: m.item, name: 'clip.mp4', path: work + '/clip.mp4' })
  expect(fs.text(lib + '/clip.mp4')).toBe('old')
  expect(fs.names(lib).filter((n) => n !== '.devdrive')).toHaveLength(2)
})
