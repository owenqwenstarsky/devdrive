// Editing and version history in mounted folders, in memory only (memory database and MemoryFs).
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
import { memory } from '../../database/src/memory'
import { browse, manage, type Summary } from './mounts'
import { command } from './items'
import { setup, user, type Who } from '../../storage/src/fixture'
import type { MemoryFs } from '../../storage/src/memory'
import { begin, transfer } from '../../storage/src/backend'
import { blankFile } from '../../editors/src/model/defaults'
import { fixtures } from '../../editors/src/fixtures'
import { prune, recoverReplace } from '../../storage/src/versions'
import type { Detail, RevisionInfo } from '../../contracts/src/client'
import type { Mount, MountOperation } from '@prisma/client'

let fs: MemoryFs
const lib = '/mounts/media/library'
beforeEach(() => {
  fs = setup()
  fs.dir(lib)
  fs.file(lib + '/notes.txt', 'hello')
})
const admin = user('admin')
const register = (extra: object = {}) =>
  manage(admin, {
    op: 'register',
    root: 'media',
    path: 'library',
    name: 'Library',
    capacityBytes: 1e12,
    writable: true,
    members: [
      { user: 'editor', edit: true },
      { user: 'viewer', edit: false },
    ],
    ...extra,
  }) as Promise<Summary>
const act = <T = Record<string, unknown>>(who: Who, b: object) => command(user(who), b) as Promise<T>
const detail = (who: Who, id: string, base = 0) => act<Detail>(who, { op: 'detail', id, base })
const listed = async (folder: string, name: string) => {
  const x = (await browse(admin, folder, new URLSearchParams())).items.find(
    (i) => i.name === name && i.parent === folder,
  )
  expect(x, name).toBeTruthy()
  return x!
}
/** A valid native document whose first paragraph says `text` (the same body for the same text). */
const docs = new Map<string, string>()
function doc(text: string) {
  if (docs.has(text)) return docs.get(text)!
  const f = blankFile('doc') as unknown as {
    tabs: { doc: { content: { content?: unknown[] }[] } }[]
  }
  f.tabs[0].doc.content[0].content = [{ type: 'text', text }]
  docs.set(text, JSON.stringify(f))
  return docs.get(text)!
}
let n = 0
const save = (who: Who, id: string, base: number, value: string, extra: object = {}) =>
  act<{ head: number; revision: number; kept: string }>(who, {
    op: 'save',
    id,
    base,
    value,
    session: 's1',
    sequence: ++n,
    writer: 2,
    request: 'r' + n,
    ...extra,
  })
async function newDoc(m: Summary, name = 'Plan') {
  return act<{ id: string; name: string; kind: string; head: number }>('editor', {
    op: 'create',
    parent: m.item,
    kind: 'doc',
    name,
  })
}
const versionsOf = (id: string) => fs.names(lib + '/.devdrive/versions/' + id)
const numbers = (list: RevisionInfo[]) =>
  list.map((r) => (r.host ? 'host' : r.available === false ? 'missing' : '') + r.number)

describe('native files on the host', () => {
  test('New creates an empty .devdoc that opens as a blank document', async () => {
    const m = await register()
    const x = await newDoc(m)
    expect(x).toMatchObject({ name: 'Plan.devdoc', kind: 'doc', head: 1 })
    expect(fs.text(lib + '/Plan.devdoc')).toBe('')
    const d = await detail('editor', x.id)
    expect(d.body).toBeUndefined()
    expect(d.format).toMatchObject({ collab: false })
    expect(d.live).toBe(false)
    expect(numbers(d.revisions)).toEqual(['1'])
    // Repositories still can't live on the host.
    await expect(
      act('editor', { op: 'create', parent: m.item, kind: 'repo', name: 'code' }),
    ).rejects.toThrow('Repositories')
  })
  test('the kind follows the extension, and rename keeps it', async () => {
    fs.file(lib + '/Budget.devsheet', '')
    const m = await register()
    const sheet = await listed(m.item, 'Budget.devsheet')
    expect(sheet.kind).toBe('sheet')
    const renamed = await act<{ name: string }>('editor', {
      op: 'rename',
      id: sheet.id,
      name: 'Budget 2027',
    })
    expect(renamed.name).toBe('Budget 2027.devsheet')
    expect(fs.exists(lib + '/Budget 2027.devsheet')).toBe(true)
    // A rename on the host that drops the extension makes it a plain file at the next listing.
    await fs.rename(lib + '/Budget 2027.devsheet', lib + '/Budget.json')
    expect((await listed(m.item, 'Budget.json')).kind).toBe('file')
  })
  test('invalid, oversized and future files open read-only through the editor checks', async () => {
    fs.file(lib + '/Broken.devdoc', '{not json')
    fs.file(lib + '/Huge.devdoc', 'x'.repeat(4_000_001))
    const m = await register()
    const broken = await listed(m.item, 'Broken.devdoc')
    expect((await detail('editor', broken.id)).body).toBe('{not json')
    const huge = await detail('editor', (await listed(m.item, 'Huge.devdoc')).id)
    expect(huge.body).toBeUndefined()
    expect(huge.unreadable).toMatch(/larger than DevDrive can edit/)
  })
})

describe('saving', () => {
  test('drafts stay private and saving writes the host file as a new version', async () => {
    const m = await register()
    const x = await newDoc(m)
    const ack = await act<{ sequence: number }>('editor', {
      op: 'draft',
      id: x.id,
      base: 1,
      value: doc('draft'),
      session: 's1',
      sequence: 1,
      writer: 2,
    })
    expect(ack.sequence).toBe(1)
    expect(fs.text(lib + '/Plan.devdoc')).toBe('')
    expect((await detail('editor', x.id)).drafts).toHaveLength(1)
    // Another person never sees someone else's draft.
    expect((await detail('admin', x.id)).drafts).toHaveLength(0)
    const saved = await save('editor', x.id, 1, doc('first'))
    expect(saved).toMatchObject({ head: 2, revision: 2, kept: 'none' })
    expect(fs.text(lib + '/Plan.devdoc')).toBe(doc('first'))
    // The empty file of a new document isn't kept as a version.
    expect(fs.exists(lib + '/.devdrive/versions/' + x.id)).toBe(false)
    expect((await detail('editor', x.id)).drafts).toHaveLength(0)
    const second = await save('editor', x.id, 2, doc('second'))
    expect(second).toMatchObject({ head: 3, kept: 'version' })
    expect(versionsOf(x.id)).toEqual(['2'])
    expect(fs.text(lib + '/.devdrive/versions/' + x.id + '/2')).toBe(doc('first'))
    const d = await detail('editor', x.id)
    expect(JSON.parse(d.body!).tabs[0].doc.content[0].content[0].text).toBe('second')
    expect(numbers(d.revisions)).toEqual(['3', '2'])
    expect(d.revisions[0].author).toBe('ed')
    // An older version opens by number.
    const old = await detail('editor', x.id, 2)
    expect(old.body).toBe(doc('first'))
    expect(fs.names(lib + '/.devdrive/uploads')).toEqual([])
  })
  test('a retried save returns the same version', async () => {
    const m = await register()
    const x = await newDoc(m)
    const body = doc('once')
    const a = await save('editor', x.id, 1, body, { request: 'same' })
    const b = await save('editor', x.id, 1, body, { request: 'same' })
    expect([a.revision, b.revision]).toEqual([2, 2])
    await expect(save('editor', x.id, 1, doc('other'), { request: 'same' })).rejects.toThrow(
      'already used',
    )
  })
  test('a stale base, viewers, read-only and offline mounts are refused', async () => {
    const m = await register()
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('one'))
    await expect(save('editor', x.id, 1, doc('late'))).rejects.toMatchObject({ code: 'stale_head' })
    await expect(save('viewer', x.id, 2, doc('nope'))).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      act('viewer', { op: 'draft', id: x.id, base: 2, value: doc('nope'), writer: 2 }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    // Viewers can still comment.
    expect((await detail('viewer', x.id)).caps).toMatchObject({
      comment: true,
      suggest: false,
      edit: false,
    })
    fs.unplug(lib)
    await expect(save('editor', x.id, 2, doc('offline'))).rejects.toThrow('unavailable')
    fs.dir(lib)
    await manage(admin, { op: 'update', id: m.id, writable: false })
    await expect(save('admin', x.id, 2, doc('ro'))).rejects.toMatchObject({ status: 403 })
  })
  test('a mount without a capacity refuses saves and says why', async () => {
    const m = await register()
    const x = await newDoc(m)
    memory.tables.mount[0].capacityBytes = null
    await expect(save('admin', x.id, 1, doc('one'))).rejects.toMatchObject({
      status: 403,
      message: expect.stringMatching(/set a capacity/),
    })
    expect(fs.text(lib + '/Plan.devdoc')).toBe('')
  })
  test('invalid content is refused before the host is touched', async () => {
    const m = await register()
    const x = await newDoc(m)
    await expect(save('editor', x.id, 1, '{"version":2,"kind":"sheet"}')).rejects.toThrow()
    expect(fs.text(lib + '/Plan.devdoc')).toBe('')
  })
})

describe('host changes during editing', () => {
  test('saving over a host change answers host_changed; Replace latest keeps the host version', async () => {
    const m = await register()
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('mine'))
    fs.edit(lib + '/Plan.devdoc', doc('from the host'))
    const e = await save('editor', x.id, 2, doc('my edit')).catch((f) => f)
    expect(e).toMatchObject({ code: 'host_changed', details: { head: 3, missing: false } })
    // Nothing was overwritten, and the host change is now the current version.
    expect(fs.text(lib + '/Plan.devdoc')).toBe(doc('from the host'))
    // Replace latest: save again on top of the version the person was told about.
    const replaced = await save('editor', x.id, 3, doc('my edit'))
    expect(replaced).toMatchObject({ head: 4, kept: 'version' })
    expect(fs.text(lib + '/.devdrive/versions/' + x.id + '/3')).toBe(doc('from the host'))
    // Version 2 (saved by DevDrive) was replaced on the host before it could be kept.
    const d = await detail('editor', x.id)
    expect(numbers(d.revisions)).toEqual(['4', '3', 'host2'])
    expect(d.revisions[1].author).toBeUndefined()
  })
  test('Save as a copy creates a new document beside the original', async () => {
    const m = await register()
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('mine'))
    fs.edit(lib + '/Plan.devdoc', doc('theirs'))
    await expect(save('editor', x.id, 2, doc('my edit'))).rejects.toMatchObject({
      code: 'host_changed',
    })
    const copy = await newDoc(m, 'Plan (my changes)')
    await save('editor', copy.id, copy.head, doc('my edit'))
    expect(fs.text(lib + '/Plan (my changes).devdoc')).toBe(doc('my edit'))
    expect(fs.text(lib + '/Plan.devdoc')).toBe(doc('theirs'))
  })
  test('a file replaced on the host can only be saved as a copy', async () => {
    const m = await register()
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('mine'))
    fs.remove(lib + '/Plan.devdoc')
    fs.file(lib + '/Plan.devdoc', doc('a different file'))
    await expect(save('editor', x.id, 2, doc('edit'))).rejects.toMatchObject({
      code: 'host_changed',
      details: { missing: true },
    })
    expect(fs.text(lib + '/Plan.devdoc')).toBe(doc('a different file'))
  })
  test('opening a file changed on the host shows the latest content and head', async () => {
    const m = await register()
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('one'))
    fs.edit(lib + '/Plan.devdoc', doc('host'))
    const d = await detail('editor', x.id)
    expect(d.head).toBe(3)
    expect(d.body).toBe(doc('host'))
  })
})

describe('versions', () => {
  test('name, restore and delete versions', async () => {
    const m = await register()
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('a'))
    await save('editor', x.id, 2, doc('b'))
    await act('editor', { op: 'label', id: x.id, base: 2, value: 'Draft A' })
    await act('editor', { op: 'label', id: x.id, base: 3, value: 'Current' })
    let d = await detail('editor', x.id)
    expect(d.revisions.map((r) => r.label)).toEqual(['Current', 'Draft A'])
    // Restore needs the expected head.
    await expect(
      act('editor', { op: 'restoreVersion', id: x.id, base: 2, head: 2 }),
    ).rejects.toMatchObject({ code: 'stale_head' })
    const restored = await act<{ head: number }>('editor', {
      op: 'restoreVersion',
      id: x.id,
      base: 2,
      head: 3,
    })
    expect(restored.head).toBe(4)
    expect(fs.text(lib + '/Plan.devdoc')).toBe(doc('a'))
    expect(versionsOf(x.id)).toEqual(['2', '3'])
    d = await detail('editor', x.id)
    expect(numbers(d.revisions)).toEqual(['4', '3', '2'])
    expect(d.deleteVersions).toBe(false)
    // Only administrators delete individual versions, never the current one.
    await expect(act('editor', { op: 'deleteVersion', id: x.id, base: 2 })).rejects.toThrow(
      'Only administrators',
    )
    await expect(act('admin', { op: 'deleteVersion', id: x.id, base: 4 })).rejects.toThrow(
      'current version',
    )
    await act('admin', { op: 'deleteVersion', id: x.id, base: 2 })
    expect(versionsOf(x.id)).toEqual(['3'])
    expect((await detail('admin', x.id)).deleteVersions).toBe(true)
  })
  test('restoring an older-format version upgrades it', async () => {
    const m = await register()
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('new'))
    await save('editor', x.id, 2, doc('newer'))
    // Version 2 is replaced on disk by a v1 document, as an old export would be.
    fs.edit(lib + '/.devdrive/versions/' + x.id + '/2', JSON.stringify(fixtures.doc.existing))
    await act('editor', { op: 'restoreVersion', id: x.id, base: 2, head: 3 })
    expect(JSON.parse(fs.text(lib + '/Plan.devdoc')).version).toBe(2)
  })
  test('a kept version whose file is missing shows as unavailable', async () => {
    const m = await register()
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('a'))
    await save('editor', x.id, 2, doc('b'))
    fs.remove(lib + '/.devdrive/versions/' + x.id + '/2')
    expect(numbers((await detail('editor', x.id)).revisions)).toEqual(['3', 'missing2'])
    await expect(act('editor', { op: 'restoreVersion', id: x.id, base: 2, head: 3 })).rejects.toThrow(
      'wasn’t kept',
    )
  })
  test('upload new version keeps the replaced content as a version of a plain file', async () => {
    const m = await register()
    const note = await listed(m.item, 'notes.txt')
    const u = (await begin('editor', { id: note.id, base: 1, name: 'notes.txt', size: 2 })) as {
      id: string
    }
    const req = (method: string, body?: string) =>
      new Request('https://t.invalid/api/v1/uploads/' + u.id, { method, body })
    await transfer('editor', u.id, 'PATCH', 0, req('PATCH', 'v2'))
    await transfer('editor', u.id, 'POST', 0, req('POST'))
    expect(fs.text(lib + '/notes.txt')).toBe('v2')
    expect(fs.text(lib + '/.devdrive/versions/' + note.id + '/1')).toBe('hello')
    expect(memory.tables.mountTrashEntry).toHaveLength(0)
    const d = await detail('viewer', note.id)
    expect(numbers(d.revisions)).toEqual(['2', '1'])
    // Plain files restore the same way.
    await act('editor', { op: 'restoreVersion', id: note.id, base: 1, head: 2 })
    expect(fs.text(lib + '/notes.txt')).toBe('hello')
  })
  test('versions follow the item through rename, move and trash, and go with a purge', async () => {
    const m = await register()
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('a'))
    await save('editor', x.id, 2, doc('b'))
    await act('editor', { op: 'rename', id: x.id, name: 'Renamed' })
    await act('editor', { op: 'trash', id: x.id })
    await act('editor', { op: 'restore', id: x.id })
    expect(numbers((await detail('editor', x.id)).revisions)).toEqual(['3', '2'])
    await act('editor', { op: 'trash', id: x.id })
    await act('admin', { op: 'purge', id: x.id })
    expect(fs.exists(lib + '/.devdrive/versions/' + x.id)).toBe(false)
    expect(memory.tables.revision.filter((r) => r.item === x.id)).toEqual([])
  })
  test('unregistering removes the rows and leaves the version files on the host', async () => {
    const m = await register()
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('a'))
    await save('editor', x.id, 2, doc('b'))
    await manage(admin, { op: 'unregister', id: m.id })
    expect(memory.tables.revision).toEqual([])
    expect(versionsOf(x.id)).toEqual(['2'])
  })
  test('versions off sends the replaced content to trash', async () => {
    const m = await register({ versions: false })
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('a'))
    const r = await save('editor', x.id, 2, doc('b'))
    expect(r.kept).toBe('trash')
    const [entry] = memory.tables.mountTrashEntry
    expect(fs.text(lib + '/.devdrive/trash/' + entry.id + '/Plan.devdoc')).toBe(doc('a'))
    expect(fs.exists(lib + '/.devdrive/versions')).toBe(false)
  })
})

describe('limits', () => {
  async function history(count: number, extra: object = {}) {
    const m = await register(extra)
    const x = await newDoc(m)
    for (let i = 1; i <= count; i++) await save('editor', x.id, i, doc('v' + i))
    const mount = memory.tables.mount.find((r) => r.id === m.id)! as Mount
    return { m, x, mount }
  }
  test('count and age limits remove unnamed versions; named ones stay', async () => {
    const { x, mount } = await history(6, { versionCount: 2, versionDays: 30 })
    await act('editor', { op: 'label', id: x.id, base: 2, value: 'Keep me' })
    // Kept: 2 (named) to 6; 7 is current. The count limit leaves the two newest unnamed ones.
    await prune(mount, lib)
    expect(versionsOf(x.id)).toEqual(['2', '5', '6'])
    // Everything unnamed older than the age limit goes too.
    await prune(mount, lib, Date.now() + 31 * 86400000)
    expect(versionsOf(x.id)).toEqual(['2'])
  })
  test('the cap prunes the oldest unnamed versions, keeping named ones', async () => {
    const { x, mount } = await history(4, { versionShare: 1 })
    await act('editor', { op: 'label', id: x.id, base: 3, value: 'Named' })
    expect(versionsOf(x.id)).toEqual(['2', '3', '4'])
    // A 1% cap of the mount's capacity, with room for about two and a half versions of these
    // documents. The disk's own size plays no part.
    mount.capacityBytes = BigInt(Math.floor(doc('v1').length * 2.5 * 100))
    const r = await save('editor', x.id, 5, doc('v5'))
    expect(r.kept).toBe('version')
    expect(versionsOf(x.id)).toEqual(['3', '5'])
  })
  test('when the cap can’t be met the replaced content goes to trash', async () => {
    const { x, mount } = await history(2, { versionShare: 1 })
    mount.capacityBytes = BigInt(Math.floor(doc('v1').length * 0.5 * 100))
    const r = await save('editor', x.id, 3, doc('v3'))
    expect(r.kept).toBe('trash')
    const [entry] = memory.tables.mountTrashEntry
    expect(fs.text(lib + '/.devdrive/trash/' + entry.id + '/Plan.devdoc')).toBe(doc('v2'))
    expect(fs.text(lib + '/Plan.devdoc')).toBe(doc('v3'))
  })
})

describe('recovery', () => {
  test('a save interrupted after the old content moved aside is reversed', async () => {
    const m = await register()
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('a'))
    fs.failNext('link', 'EIO')
    // The link fails after the rename; the old content is put back at once.
    await expect(save('editor', x.id, 2, doc('b'))).rejects.toThrow()
    expect(fs.text(lib + '/Plan.devdoc')).toBe(doc('a'))
    expect(fs.names(lib + '/.devdrive/uploads')).toEqual([])
  })
  test('a crash between the filesystem steps and the metadata is finished by the worker', async () => {
    const m = await register()
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('a'))
    const mount = memory.tables.mount.find((r) => r.id === m.id)! as Mount
    // Simulate the state after rename and link, before the database update.
    fs.file(lib + '/.devdrive/uploads/u.part', doc('b'))
    fs.dir(lib + '/.devdrive/versions/' + x.id)
    await fs.rename(lib + '/Plan.devdoc', lib + '/.devdrive/versions/' + x.id + '/2')
    await fs.link(lib + '/.devdrive/uploads/u.part', lib + '/Plan.devdoc')
    await fs.unlink(lib + '/.devdrive/uploads/u.part')
    const op = {
      id: 'op1',
      mount: m.id,
      kind: 'save',
      item: x.id,
      source: '.devdrive/uploads/u.part',
      target: 'Plan.devdoc',
      version: '.devdrive/versions/' + x.id + '/2',
      actor: 'editor',
      state: 'pending',
      error: null,
      created: new Date(0),
      updated: new Date(0),
    }
    memory.tables.mountOperation.push(op)
    await recoverReplace(op as MountOperation, mount, lib)
    expect(memory.tables.mountOperation.find((o) => o.id === 'op1')!.state).toBe('done')
    const d = await detail('editor', x.id)
    expect(numbers(d.revisions)).toEqual(['3', '2'])
    expect(d.body).toBe(doc('b'))
  })
  test('a crash after moving the old content aside puts it back', async () => {
    const m = await register()
    const x = await newDoc(m)
    await save('editor', x.id, 1, doc('a'))
    const mount = memory.tables.mount.find((r) => r.id === m.id)! as Mount
    fs.file(lib + '/.devdrive/uploads/u.part', doc('b'))
    fs.dir(lib + '/.devdrive/versions/' + x.id)
    await fs.rename(lib + '/Plan.devdoc', lib + '/.devdrive/versions/' + x.id + '/2')
    const op = {
      id: 'op2',
      mount: m.id,
      kind: 'save',
      item: x.id,
      source: '.devdrive/uploads/u.part',
      target: 'Plan.devdoc',
      version: '.devdrive/versions/' + x.id + '/2',
      actor: 'editor',
      state: 'pending',
      error: null,
      created: new Date(0),
      updated: new Date(0),
    }
    memory.tables.mountOperation.push(op)
    await recoverReplace(op as MountOperation, mount, lib)
    expect(fs.text(lib + '/Plan.devdoc')).toBe(doc('a'))
    expect(fs.exists(lib + '/.devdrive/uploads/u.part')).toBe(false)
    expect(memory.tables.mountOperation.find((o) => o.id === 'op2')!.state).toBe('abandoned')
    expect((await detail('editor', x.id)).head).toBe(2)
  })
})

describe('live editing', () => {
  test('is refused for mounted files', async () => {
    const m = await register()
    const x = await newDoc(m)
    await expect(act('editor', { op: 'live', id: x.id, edit: true })).rejects.toThrow('mounted folders')
  })
})
