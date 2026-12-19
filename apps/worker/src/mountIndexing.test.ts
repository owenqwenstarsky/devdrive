// Full-text indexing of mounted files, in memory only. Plain My Drive indexing is in indexing.test.ts.
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../packages/database/src/client', async () =>
  (await import('../../../packages/database/src/memory')).memoryClient(),
)
import { memory } from '../../../packages/database/src/memory'
import { browse, manage, type Summary } from '../../../packages/domain/src/mounts'
import { setup, user } from '../../../packages/storage/src/fixture'
import type { MemoryFs } from '../../../packages/storage/src/memory'
import { run } from './mounts'
import { scan } from './reconciliation'
import { blankFile } from '../../../packages/editors/src/model/defaults'

let fs: MemoryFs
const lib = '/mounts/media/library'
beforeEach(() => {
  fs = setup()
  fs.dir(lib)
  fs.file(lib + '/notes.md', '# Quarterly plan')
  fs.file(lib + '/blob.txt', Buffer.from([1, 0, 2]))
  fs.file(lib + '/photo.png', 'png')
})
const register = () =>
  manage(user('admin'), {
    op: 'register',
    root: 'media',
    path: 'library',
    name: 'Library',
    writable: true,
  }) as Promise<Summary>
/** Runs every queued indexing job, like the worker. */
async function work() {
  const jobs = memory.tables.job.filter((j) => j.type === 'mount-index')
  memory.tables.job = memory.tables.job.filter((j) => j.type !== 'mount-index')
  for (const j of jobs) await run(j.type, j.key)
  return jobs.length
}
const text = (name: string) => {
  const x = memory.tables.item.find((i) => i.name === name)!
  return memory.tables.preview.find((p) => p.item === x.id && p.head === x.head)?.content
}

describe('mounted search indexing', () => {
  test('indexes supported files found by reconciliation, only once per version', async () => {
    const m = await register()
    while (await scan(m.id));
    expect(await work()).toBe(2)
    expect(text('notes.md')).toBe('# Quarterly plan')
    // Binary content is recorded as indexed with no text.
    expect(text('blob.txt')).toBe('')
    expect(text('photo.png')).toBeUndefined()
    await browse(user('admin'), m.item, new URLSearchParams())
    expect(await work()).toBe(0)
  })
  test('an archived YouTube video indexes what is known about it, not its bytes', async () => {
    fs.file(lib + '/clip.mp4', 'binary video')
    const m = await register()
    await browse(user('admin'), m.item, new URLSearchParams())
    const x = memory.tables.item.find((i) => i.name === 'clip.mp4')!
    memory.tables.youtubeVideo.push({
      id: 'a'.repeat(11),
      title: 'A talk',
      channelName: 'Speaker',
      tags: [],
      description: '',
    } as never)
    memory.tables.youtubeCopy.push({
      id: 'c1',
      owner: 'admin',
      video: 'a'.repeat(11),
      state: 'done',
      item: x.id,
    } as never)
    await run('mount-index', m.id + ':' + x.id + ':' + x.head)
    expect(text('clip.mp4')).toBe('A talk\nSpeaker')
  })
  test('a change on the host is indexed again; stale or offline work is skipped', async () => {
    const m = await register()
    await browse(user('admin'), m.item, new URLSearchParams())
    await work()
    fs.edit(lib + '/notes.md', '# Annual plan')
    // A job for a version that's no longer current does nothing.
    const x = memory.tables.item.find((i) => i.name === 'notes.md')!
    await run('mount-index', m.id + ':' + x.id + ':' + x.head)
    expect(text('notes.md')).toBe('# Quarterly plan')
    await browse(user('admin'), m.item, new URLSearchParams())
    expect(text('notes.md')).toBeUndefined()
    fs.unplug('/mounts/media')
    expect(await work()).toBe(1)
    expect(text('notes.md')).toBeUndefined()
    expect(memory.tables.mount[0].available).toBe(false)
  })
  test('Docs, Sheets and Slides on the host index their text; invalid files index empty', async () => {
    const f = blankFile('doc') as unknown as { tabs: { doc: { content: { content?: unknown[] }[] } }[] }
    f.tabs[0].doc.content[0].content = [{ type: 'text', text: 'Roadmap for the harbour' }]
    fs.file(lib + '/Plan.devdoc', JSON.stringify(f))
    fs.file(lib + '/Broken.devsheet', '{oops')
    const m = await register()
    await browse(user('admin'), m.item, new URLSearchParams())
    await work()
    expect(text('Plan.devdoc')).toContain('Roadmap for the harbour')
    expect(text('Broken.devsheet')).toBe('')
  })
})
