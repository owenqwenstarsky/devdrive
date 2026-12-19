// @vitest-environment node
// The worker runs under plain Node (tsx): no DOM, so indexing must not rely on DOMParser or window.
import { beforeEach, expect, test, vi } from 'vitest'
import { fixtures, FIXTURE_FILE, malformed } from '../../../packages/editors/src/fixtures'
import { blankV1 } from '../../../packages/editors/src/model/v1'
import { openBody } from '../../../packages/editors/src/schema'
import { indexRevision } from './indexing'

const state = vi.hoisted(() => ({
  rev: null as null | {
    body: string | null
    key: string | null
    target: { head: number; name: string }
  },
  head: 1,
  upserts: [] as { content: string; head: number }[],
}))
vi.mock('../../../packages/database/src/client', () => {
  const tx = {
    item: {
      findFirst: async (q: { where: { head: number } }) => (q.where.head === state.head ? {} : null),
    },
    preview: {
      upsert: async (q: { create: { content: string; head: number } }) =>
        void state.upserts.push(q.create),
    },
  }
  return {
    db: { revision: { findUnique: async () => state.rev } },
    write: (fn: (t: typeof tx) => unknown) => fn(tx),
  }
})
const disk = vi.hoisted(() => ({ files: new Map<string, Buffer>(), opened: [] as string[], closed: 0 }))
vi.mock('node:fs/promises', () => ({
  open: async (path: string, mode: string) => {
    expect(mode).toBe('r')
    disk.opened.push(path)
    const data = disk.files.get(path)
    if (!data) throw Error('ENOENT')
    return {
      read: async (buffer: Buffer) => ({ bytesRead: data.copy(buffer, 0, 0, buffer.length) }),
      close: async () => void disk.closed++,
    }
  },
}))
const video = vi.hoisted(() => ({ text: null as string | null }))
vi.mock('./youtube/text', () => ({ videoText: async () => video.text }))
vi.mock('../../../packages/storage/src/local', () => ({
  entries: async () => ['a.txt', 'b/c.md'],
  file: (key: string) => '/nonexistent/' + key,
}))

beforeEach(() => {
  state.upserts = []
  state.head = 1
  video.text = null
})
const index = async (body: string | null, key: string | null = null, name = 'x') => {
  state.rev = { body, key, target: { head: 1, name } }
  await indexRevision('item:1')
  return state.upserts[0]?.content
}

test('v1 documents, sheets and slides index their text', async () => {
  expect(await index(JSON.stringify(fixtures.doc.existing))).toContain('Quarterly brief')
  const slides = await index(JSON.stringify(fixtures.slides.existing))
  expect(slides.length).toBeGreaterThan(0)
})

test('v1 cells beyond column Z and row 100 are indexed; formulas are not', async () => {
  const sheet = {
    ...blankV1('sheet'),
    sheets: [
      {
        name: 'Wide',
        cells: { A1: 'Alpha', AA1: 'Beyond Z', B150: 'Deep row', C1: '=SUM(A1:A2)' },
        bold: [],
        chart: false,
      },
    ],
  }
  const text = await index(JSON.stringify(sheet))
  expect(text).toContain('Alpha')
  expect(text).toContain('Deep row')
  expect(text).toContain('Beyond Z')
  expect(text).not.toContain('SUM')
})

test('v2 bodies use format-aware extraction', async () => {
  const o = openBody(JSON.stringify(fixtures.doc.existing), 'doc', { file: FIXTURE_FILE, revision: 1 })
  if (o.status !== 'ready') throw new Error('fixture')
  expect(await index(JSON.stringify(o.file))).toContain('Ship the editor')
})

test('indexing runs without browser globals, as in the worker container', async () => {
  // Node itself defines navigator (and localStorage in newer versions), but never a DOM.
  for (const name of ['window', 'document', 'DOMParser', 'HTMLElement'])
    expect(typeof (globalThis as Record<string, unknown>)[name], name).toBe('undefined')
  for (const kind of ['doc', 'sheet', 'slides'] as const) {
    const o = openBody(JSON.stringify(fixtures[kind].existing), kind, {
      file: FIXTURE_FILE,
      revision: 1,
    })
    if (o.status !== 'ready') throw new Error('fixture')
    expect((await index(JSON.stringify(o.file))).length).toBeGreaterThan(0)
  }
})

test('malformed bodies index as empty instead of failing the job', async () =>
  expect(await index(malformed.notJson)).toBe(''))

test('archives still index their entry names', async () =>
  expect(await index(null, 'k', 'bundle.zip')).toBe('a.txt\nb/c.md'))

test('superseded revisions are skipped', async () => {
  state.rev = { body: '{}', key: null, target: { head: 2, name: 'x' } }
  await indexRevision('item:1')
  expect(state.upserts).toEqual([])
})

test('text and code files index their first 64 KiB with NUL bytes blanked', async () => {
  disk.files.set(
    '/nonexistent/k',
    Buffer.concat([Buffer.from('const a\u0000= 1\n'), Buffer.alloc(70000, 'x')]),
  )
  disk.closed = 0
  const text = await index(null, 'k', 'Main.TS')
  expect(text.startsWith('const a = 1\n')).toBe(true)
  expect(text).toHaveLength(65536)
  expect(disk.closed).toBe(1)
})

test('a file that cannot be read fails the job', async () => {
  state.rev = { body: null, key: 'missing', target: { head: 1, name: 'notes.md' } }
  await expect(indexRevision('item:1')).rejects.toThrow('ENOENT')
  expect(state.upserts).toEqual([])
})

test('other binary files index as empty without being read', async () => {
  disk.opened = []
  expect(await index(null, 'k', 'photo.png')).toBe('')
  expect(disk.opened).toEqual([])
})

test('an archived YouTube video indexes what is known about it instead of its bytes', async () => {
  disk.opened = []
  video.text = 'Title\nChannel\nwhat was said'
  expect(await index(null, 'k', 'clip.mp4')).toBe('Title\nChannel\nwhat was said')
  expect(disk.opened).toEqual([])
})

test('an item that moved past the revision during indexing keeps its preview', async () => {
  state.head = 2
  state.rev = { body: '{}', key: null, target: { head: 1, name: 'x' } }
  await indexRevision('item:1')
  expect(state.upserts).toEqual([])
})
