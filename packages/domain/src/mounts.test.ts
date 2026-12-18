import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createHash } from 'node:crypto'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
import { memory } from '../../database/src/memory'
import { browse, command, manage, mountsFor, type Summary } from './mounts'
import { need, visible } from './access'
import { mountLevel } from './policy'
import { setup, user, type Who } from '../../storage/src/fixture'
import type { MemoryFs } from '../../storage/src/memory'
import { begin, download, transfer } from '../../storage/src/backend'
import type { MountAdmin } from '../../contracts/src/client'

let fs: MemoryFs
const lib = '/mounts/media/library'
beforeEach(() => {
  fs = setup()
  fs.dir(lib)
  fs.file(lib + '/notes.txt', 'hello')
  fs.dir(lib + '/photos')
  fs.file(lib + '/photos/cat.png', 'png')
})
const admin = user('admin')
async function register(extra: object = {}): Promise<Summary> {
  return manage(admin, {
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
}
const ls = (who: Who, id: string, q = '') => browse(user(who), id, new URLSearchParams(q))
const act = (who: Who, b: object) =>
  command(user(who), {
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
const child = async (who: Who, folder: string, name: string) => {
  const x = (await ls(who, folder)).items.find((i) => i.name === name && i.parent === folder)
  expect(x, name).toBeTruthy()
  return x!
}
async function put(who: Who, parent: string, name: string, body: string, conflict = '', id?: string) {
  const u = (await begin(who, { parent, name, size: body.length, id, base: id ? 1 : 0 })) as {
    id: string
  }
  const req = (method: string, data?: string, q = '') =>
    new Request('https://test.invalid/api/v1/uploads/' + u.id + q, { method, body: data })
  if (body.length) await transfer(who, u.id, 'PATCH', 0, req('PATCH', body))
  return (await transfer(
    who,
    u.id,
    'POST',
    0,
    req('POST', undefined, conflict ? '?conflict=' + conflict : ''),
  )) as {
    result: string
  }
}

describe('roles', () => {
  test('administrators, editors and viewers follow the access table', () => {
    const rw = { writable: true, disabled: false, capacityBytes: 1e12 },
      ro = { writable: false, disabled: false, capacityBytes: 1e12 }
    expect(mountLevel(rw, null, true)).toBe(3)
    expect(mountLevel(rw, { edit: true }, false)).toBe(2)
    expect(mountLevel(rw, { edit: false }, false)).toBe(1)
    expect(mountLevel(rw, null, false)).toBe(0)
    expect(mountLevel(ro, null, true)).toBe(1)
    expect(mountLevel(ro, { edit: true }, false)).toBe(1)
    expect(mountLevel({ ...rw, disabled: true }, null, true)).toBe(0)
    // Without a capacity nobody can change files, administrators included.
    expect(mountLevel({ ...rw, capacityBytes: null }, null, true)).toBe(1)
    expect(mountLevel({ ...rw, capacityBytes: null }, { edit: true }, false)).toBe(1)
  })
  test('members and administrators see the mount, others do not', async () => {
    const m = await register()
    for (const who of ['admin', 'editor', 'viewer'] as Who[])
      expect((await mountsFor(memory.db, user(who))).map((x) => x.id)).toEqual([m.id])
    expect(await mountsFor(memory.db, user('stranger'))).toEqual([])
    await expect(ls('stranger', m.item)).rejects.toThrow('Item unavailable')
  })
  test('revocation blocks the next request, including direct downloads', async () => {
    const m = await register()
    const note = await child('viewer', m.item, 'notes.txt')
    const r = new Request('https://test.invalid/')
    expect(await (await download('viewer', note.id, r)).text()).toBe('hello')
    await manage(admin, { op: 'revoke', id: m.id, user: 'viewer' })
    await expect(download('viewer', note.id, r)).rejects.toThrow('Item unavailable')
    await expect(act('viewer', { op: 'star', id: note.id, edit: true })).rejects.toThrow()
  })
  test('a disabled mount is hidden from everyone', async () => {
    const m = await register()
    await manage(admin, { op: 'update', id: m.id, disabled: true })
    await expect(ls('admin', m.item)).rejects.toThrow('Item unavailable')
    expect(await mountsFor(memory.db, user('admin'))).toEqual([])
  })
  test('viewers cannot change files; read-only mounts block everyone', async () => {
    const m = await register()
    const note = await child('viewer', m.item, 'notes.txt')
    await expect(act('viewer', { op: 'rename', id: note.id, name: 'x.txt' })).rejects.toThrow()
    await expect(act('viewer', { op: 'trash', id: note.id })).rejects.toThrow()
    await expect(put('viewer', m.item, 'new.txt', 'x')).rejects.toThrow()
    await manage(admin, { op: 'update', id: m.id, writable: false })
    await expect(act('admin', { op: 'rename', id: note.id, name: 'x.txt' })).rejects.toThrow()
    await expect(act('editor', { op: 'create', parent: m.item, name: 'New' })).rejects.toThrow()
    expect(fs.text(lib + '/notes.txt')).toBe('hello')
    expect(await (await download('editor', note.id, new Request('https://test.invalid/'))).text()).toBe(
      'hello',
    )
  })
  test('only administrators delete permanently', async () => {
    const m = await register()
    const note = await child('editor', m.item, 'notes.txt')
    await act('editor', { op: 'trash', id: note.id })
    await expect(act('editor', { op: 'purge', id: note.id })).rejects.toThrow()
    await act('admin', { op: 'purge', id: note.id })
    expect(fs.names(lib + '/.devdrive/trash')).toEqual([])
    expect(memory.tables.item.find((x) => x.id === note.id)).toBeUndefined()
  })
})

describe('registration', () => {
  test('validates roots, links, internal storage and overlaps', async () => {
    await expect(register({ root: 'nope' })).rejects.toThrow('Unknown storage root')
    await expect(register({ path: '../storage' })).rejects.toThrow()
    fs.symlink('/mounts/media/link', '/mounts/storage')
    await expect(register({ path: 'link' })).rejects.toThrow('Links aren’t supported')
    process.env.BLOB_ROOT = '/mounts/media/library/photos'
    await expect(register()).rejects.toThrow('internal storage')
    process.env.BLOB_ROOT = '/data/files'
    await register()
    await expect(register({ path: 'library/photos', name: 'Photos' })).rejects.toThrow('overlaps')
    await expect(register({ path: '', name: 'Everything' })).rejects.toThrow('overlaps')
  })
  test('rejects writes the host does not allow and Editors on read-only mounts', async () => {
    fs.dir('/mounts/storage/ro', { dev: 'ro', readonly: true })
    await expect(register({ root: 'storage', path: 'ro' })).rejects.toThrow('read-only')
    await expect(
      register({ writable: false, members: [{ user: 'editor', edit: true }] }),
    ).rejects.toThrow('Enable writes before adding Editors')
    const m = await register({ root: 'storage', path: 'ro', writable: false, members: [] })
    expect(m.writable).toBe(false)
    expect(fs.exists('/mounts/storage/ro/.devdrive')).toBe(false)
  })
  test('only administrators manage mounts and absolute paths stay private', async () => {
    await expect(manage(user('editor'), { op: 'list' })).rejects.toThrow('Access denied')
    await register()
    const list = JSON.stringify(await manage(admin, { op: 'list' }), (_, v) =>
      typeof v === 'bigint' ? Number(v) : v,
    )
    expect(list).not.toContain('/mounts/media')
    const dirs = (await manage(admin, { op: 'directories', root: 'media' })) as {
      directories: { name: string; mount: string | null }[]
    }
    expect(dirs.directories).toEqual([expect.objectContaining({ name: 'library', mount: 'Library' })])
    expect(JSON.stringify(dirs)).not.toContain('/mounts')
  })
  test('unregistering removes metadata and never deletes host files', async () => {
    const m = await register()
    const note = await child('admin', m.item, 'notes.txt')
    await act('admin', { op: 'trash', id: note.id })
    await manage(admin, { op: 'unregister', id: m.id })
    expect(memory.tables.item).toEqual([])
    expect(memory.tables.mountedEntry).toEqual([])
    expect(fs.text(lib + '/photos/cat.png')).toBe('png')
    expect(fs.names(lib + '/.devdrive/trash')).toHaveLength(1)
  })
})

describe('capacity', () => {
  const list = async () => (await manage(admin, { op: 'list' })) as unknown as MountAdmin
  test('registering needs a positive capacity', async () => {
    await expect(register({ capacityBytes: undefined })).rejects.toThrow(/capacityBytes/)
    await expect(register({ capacityBytes: 0 })).rejects.toThrow(/capacityBytes/)
    expect(memory.tables.mount).toEqual([])
  })
  test('a mount without one is read-only for everyone until an administrator sets it', async () => {
    const m = await register()
    // Mounts registered before capacities were required have none after the migration.
    memory.tables.mount[0].capacityBytes = null
    expect((await mountsFor(memory.db, admin))[0]).toMatchObject({ writable: false, level: 1 })
    // Refused like any write to a read-only mount: nobody has edit access.
    await expect(put('admin', m.item, 'a.txt', 'abc')).rejects.toThrow('Item unavailable')
    await expect(put('editor', m.item, 'a.txt', 'abc')).rejects.toThrow('Item unavailable')
    expect((await list()).mounts[0]).toMatchObject({ capacity: null, capacityBytes: null })
    expect((await list()).filesystems).toEqual([])
    await manage(admin, { op: 'update', id: m.id, capacityBytes: 1e9 })
    expect((await mountsFor(memory.db, admin))[0]).toMatchObject({ writable: true, level: 3 })
    await put('editor', m.item, 'a.txt', 'abc')
    expect(fs.text(lib + '/a.txt')).toBe('abc')
  })
  test('uploads past the capacity are refused; usage is what DevDrive has recorded', async () => {
    const m = await register({ capacityBytes: 20 })
    await ls('admin', m.item) // Indexes notes.txt (5 bytes).
    await put('editor', m.item, 'a.txt', '1234567890')
    await expect(put('editor', m.item, 'b.txt', '123456')).rejects.toThrow(
      'Not enough space in this mounted folder',
    )
    await put('editor', m.item, 'b.txt', '12345')
    const { mounts, filesystems } = await list()
    expect(mounts[0].capacity).toEqual({ total: 20, used: 20, free: 0 })
    expect(filesystems).toEqual([{ total: 20, used: 20, free: 0, mounts: ['Library'] }])
  })
  test('free space never exceeds what the disk reports', async () => {
    const m = await register({ capacityBytes: 1e15 })
    fs.devices.get('1')!.free = 3
    await expect(put('editor', m.item, 'a.txt', 'abcd')).rejects.toThrow(
      'Not enough space in this mounted folder',
    )
    expect((await list()).mounts[0].capacity).toMatchObject({ total: 1e15, free: 3 })
  })
  test('a smaller capacity applies version limits right away', async () => {
    const m = await register()
    memory.tables.job = memory.tables.job.filter((j) => j.type !== 'mount-versions')
    await manage(admin, { op: 'update', id: m.id, capacityBytes: 2e12 })
    expect(memory.tables.job.filter((j) => j.type === 'mount-versions')).toEqual([])
    await manage(admin, { op: 'update', id: m.id, capacityBytes: 1e9 })
    expect(memory.tables.job.filter((j) => j.type === 'mount-versions')).toHaveLength(1)
  })
  test('choosing a directory no longer shows the disk’s own figures', async () => {
    const roots = (await manage(admin, { op: 'roots' })) as object[]
    expect(roots[0]).not.toHaveProperty('free')
    expect(roots[0]).not.toHaveProperty('total')
    const dir = await manage(admin, { op: 'directories', root: 'media' })
    expect(dir).not.toHaveProperty('free')
    expect(dir).not.toHaveProperty('total')
  })
})

describe('browsing', () => {
  test('lists supported entries only and never follows links', async () => {
    fs.file(lib + '/.hidden', 'x')
    fs.symlink(lib + '/escape', '/data/files')
    fs.special(lib + '/fifo')
    const m = await register()
    const names = (await ls('viewer', m.item)).items
      .filter((x) => x.parent === m.item)
      .map((x) => x.name)
    expect(names).toEqual(['notes.txt', 'photos'])
    await manage(admin, { op: 'update', id: m.id, hidden: true })
    const shown = (await ls('viewer', m.item)).items.map((x) => x.name)
    expect(shown).toContain('.hidden')
    expect(shown).not.toContain('.devdrive')
  })
  test('paginates large directories', async () => {
    fs.dir(lib + '/many')
    for (let i = 0; i < 7; i++) fs.file(lib + '/many/f' + i, String(i))
    const m = await register()
    const many = await child('viewer', m.item, 'many')
    const first = await ls('viewer', many.id, 'limit=3')
    expect(first.items.filter((x) => x.parent === many.id).map((x) => x.name)).toEqual([
      'f0',
      'f1',
      'f2',
    ])
    expect(first.total).toBe(7)
    const second = await ls('viewer', many.id, 'limit=3&after=' + first.next)
    expect(second.items.filter((x) => x.parent === many.id).map((x) => x.name)).toEqual([
      'f3',
      'f4',
      'f5',
    ])
  })
  test('picks up external additions, edits, renames and removals', async () => {
    const m = await register()
    const note = await child('viewer', m.item, 'notes.txt')
    await act('viewer', { op: 'star', id: note.id, edit: true })
    fs.file(lib + '/added.txt', 'new')
    const node = fs.dir(lib)
    node.children.get('notes.txt')!.data = Buffer.from('changed!')
    node.children.get('notes.txt')!.mtimeMs += 5000
    let rows = (await ls('viewer', m.item)).items
    const edited = rows.find((x) => x.id === note.id)!
    expect(edited.head).toBe(2)
    expect(edited.size).toBe(8)
    expect(rows.map((x) => x.name)).toContain('added.txt')
    // An external rename keeps the item and its star.
    await fs.rename(lib + '/notes.txt', lib + '/renamed.txt')
    rows = (await ls('viewer', m.item)).items
    expect(rows.find((x) => x.name === 'renamed.txt')).toMatchObject({ id: note.id, star: true })
    // A removal hides the item but keeps its metadata until a verified scan forgets it.
    fs.remove(lib + '/renamed.txt')
    rows = (await ls('viewer', m.item)).items
    expect(rows.map((x) => x.name)).not.toContain('renamed.txt')
    expect(memory.tables.mountedEntry.find((e) => e.item === note.id)?.missing).toBeTruthy()
    await expect(need(memory.db, 'viewer', note.id)).rejects.toThrow()
  })
  test('a replacement file with a new inode gets a new item', async () => {
    const m = await register()
    const note = await child('viewer', m.item, 'notes.txt')
    await act('viewer', { op: 'star', id: note.id, edit: true })
    fs.remove(lib + '/notes.txt')
    fs.file(lib + '/notes.txt', 'impostor')
    const replaced = await child('viewer', m.item, 'notes.txt')
    expect(replaced.id).not.toBe(note.id)
    expect(replaced.star).toBe(false)
  })
  test('rejects symlink escapes created after indexing', async () => {
    const m = await register()
    const photos = await child('viewer', m.item, 'photos')
    const cat = await child('viewer', photos.id, 'cat.png')
    fs.remove(lib + '/photos')
    fs.file('/data/files/cat.png', 'secret')
    fs.symlink(lib + '/photos', '/data/files')
    await expect(download('viewer', cat.id, new Request('https://test.invalid/'))).rejects.toThrow()
    await expect(ls('viewer', photos.id)).rejects.toThrow()
  })
  test('inventory includes roots, stars and recent mounted files only', async () => {
    const m = await register()
    const photos = await child('viewer', m.item, 'photos')
    await ls('viewer', photos.id)
    await act('viewer', { op: 'star', id: photos.id, edit: true })
    const rows = await visible(memory.db, 'viewer')
    expect(rows.map((x) => x.name).sort()).toEqual(['Library', 'cat.png', 'notes.txt', 'photos'])
    expect(await visible(memory.db, 'stranger')).toEqual([])
    expect((await visible(memory.db, 'viewer', 'cat')).map((x) => x.name)).toContain('cat.png')
  })
})

describe('file operations', () => {
  test('create, rename, move and duplicate stay inside the mount', async () => {
    const m = await register()
    const folder = (await act('editor', { op: 'create', parent: m.item, name: 'Docs' })) as {
      id: string
    }
    expect(fs.exists(lib + '/Docs')).toBe(true)
    const again = (await act('editor', { op: 'create', parent: m.item, name: 'Docs' })) as {
      name: string
    }
    expect(again.name).toBe('Docs (1)')
    const note = await child('editor', m.item, 'notes.txt')
    await expect(act('editor', { op: 'rename', id: note.id, name: '../escape' })).rejects.toThrow()
    await expect(act('editor', { op: 'rename', id: note.id, name: '.devdrive' })).rejects.toThrow(
      'reserved',
    )
    await expect(act('editor', { op: 'rename', id: note.id, name: 'photos' })).rejects.toThrow(
      'already exists',
    )
    await act('editor', { op: 'rename', id: note.id, name: 'readme.txt' })
    await act('editor', { op: 'move', id: note.id, parent: folder.id, edit: true })
    expect(fs.text(lib + '/Docs/readme.txt')).toBe('hello')
    const copy = (await act('editor', { op: 'copy', id: note.id, name: 'readme.txt' })) as {
      name: string
    }
    expect(copy.name).toBe('readme (1).txt')
    expect(fs.text(lib + '/Docs/readme (1).txt')).toBe('hello')
    const photos = await child('editor', m.item, 'photos')
    await expect(
      act('editor', { op: 'move', id: photos.id, parent: photos.id, edit: true }),
    ).rejects.toThrow()
    await expect(act('admin', { op: 'rename', id: m.item, name: 'x' })).rejects.toThrow('Administration')
  })
  test('plain moves never cross storage locations; transfers do that', async () => {
    const m = await register()
    fs.dir('/mounts/storage/other')
    const other = (await manage(admin, {
      op: 'register',
      root: 'storage',
      path: 'other',
      name: 'Other',
      capacityBytes: 1e12,
      writable: true,
    })) as Summary
    const note = await child('admin', m.item, 'notes.txt')
    await expect(
      act('admin', { op: 'move', id: note.id, parent: other.item, edit: true }),
    ).rejects.toThrow('runs as a transfer')
    await expect(act('admin', { op: 'move', id: note.id, parent: null, edit: true })).rejects.toThrow()
    memory.tables.item.push({
      id: 'mine',
      owner: 'admin',
      parent: null,
      name: 'Mine',
      kind: 'folder',
      tags: [],
      size: 0n,
      head: 0,
      trashed: null,
      updated: new Date(),
      mount: null,
    })
    await expect(act('admin', { op: 'move', id: 'mine', parent: m.item, edit: true })).rejects.toThrow(
      'runs as a transfer',
    )
    await expect(act('admin', { op: 'share', id: note.id, value: 'vi@example.com' })).rejects.toThrow(
      'Administrators manage access',
    )
    await expect(
      act('admin', { op: 'create', parent: m.item, kind: 'repo', name: 'code' }),
    ).rejects.toThrow('Repositories can’t be created')
  })
  test('uploads keep both, skip or replace with the original recoverable', async () => {
    const m = await register()
    const added = await put('editor', m.item, 'notes.txt', 'second')
    expect(fs.text(lib + '/notes (1).txt')).toBe('second')
    expect(added.result).toBeTruthy()
    expect((await put('editor', m.item, 'notes.txt', 'third', 'skip')).result).toBe('skipped')
    await child('editor', m.item, 'notes.txt')
    await put('editor', m.item, 'notes.txt', 'fourth', 'replace')
    expect(fs.text(lib + '/notes.txt')).toBe('fourth')
    const [entry] = memory.tables.mountTrashEntry
    expect(fs.text(lib + '/.devdrive/trash/' + entry.id + '/notes.txt')).toBe('hello')
    expect(fs.names(lib + '/.devdrive/uploads')).toEqual([])
    await act('editor', { op: 'restore', id: entry.item })
    expect(fs.text(lib + '/notes (2).txt')).toBe('hello')
  })
  test('upload new version keeps the item and the previous content as a version', async () => {
    const m = await register()
    const note = await child('editor', m.item, 'notes.txt')
    await put('editor', m.item, 'notes.txt', 'v2', '', note.id)
    expect(fs.text(lib + '/notes.txt')).toBe('v2')
    const x = memory.tables.item.find((i) => i.id === note.id)!
    expect([x.head, x.trashed]).toEqual([2, null])
    expect(memory.tables.mountTrashEntry).toHaveLength(0)
    expect(fs.text(lib + '/.devdrive/versions/' + note.id + '/1')).toBe('hello')
    await expect(put('editor', m.item, 'notes.txt', 'stale', '', note.id)).rejects.toThrow(
      'Revision changed',
    )
  })
  test('checksums are verified before anything is placed', async () => {
    const m = await register()
    const u = (await begin('editor', { parent: m.item, name: 'a.txt', size: 1 })) as { id: string }
    await transfer(
      'editor',
      u.id,
      'PATCH',
      0,
      new Request('https://t.invalid/', { method: 'PATCH', body: 'x' }),
    )
    const bad = new Request('https://t.invalid/', { method: 'POST', headers: { 'x-sha256': 'nope' } })
    await expect(transfer('editor', u.id, 'POST', 0, bad)).rejects.toThrow('Checksum')
    const good = new Request('https://t.invalid/', {
      method: 'POST',
      headers: { 'x-sha256': createHash('sha256').update('x').digest('hex') },
    })
    await transfer('editor', u.id, 'POST', 0, good)
    expect(fs.text(lib + '/a.txt')).toBe('x')
  })
})

describe('trash', () => {
  test('a failed move to trash preserves the original', async () => {
    const m = await register()
    const note = await child('editor', m.item, 'notes.txt')
    fs.failNext('rename', 'EACCES', lib + '/notes.txt')
    await expect(act('editor', { op: 'trash', id: note.id })).rejects.toThrow('original is unchanged')
    expect(fs.text(lib + '/notes.txt')).toBe('hello')
    expect(fs.names(lib + '/.devdrive/trash')).toEqual([])
    expect(memory.tables.mountOperation.at(-1)?.state).toBe('failed')
  })
  test('restores to the original folder, recreating missing parents', async () => {
    const m = await register()
    const photos = await child('editor', m.item, 'photos')
    const cat = await child('editor', photos.id, 'cat.png')
    await act('editor', { op: 'trash', id: cat.id })
    expect(fs.exists(lib + '/photos/cat.png')).toBe(false)
    fs.remove(lib + '/photos')
    await ls('editor', m.item)
    await act('editor', { op: 'restore', id: cat.id })
    expect(fs.text(lib + '/photos/cat.png')).toBe('png')
    const restored = memory.tables.item.find((x) => x.id === cat.id)!
    expect(restored.trashed).toBeNull()
    expect(restored.parent).not.toBe(photos.id)
  })
  test('trashed folders keep their contents reachable for restore', async () => {
    const m = await register()
    const photos = await child('editor', m.item, 'photos')
    await ls('editor', photos.id)
    await act('editor', { op: 'trash', id: photos.id })
    const trashed = (await visible(memory.db, 'editor')).filter((x) => x.trashed)
    expect(trashed.map((x) => x.name)).toEqual(['photos'])
    // Trash shows when the entry is purged, from the per-mount retention (30 days).
    expect(+trashed[0].expires! - +trashed[0].trashed!).toBe(30 * 86400000)
    fs.dir(lib + '/photos')
    await act('editor', { op: 'restore', id: photos.id })
    expect(fs.names(lib)).toEqual(['.devdrive', 'notes.txt', 'photos', 'photos (1)'])
    expect(fs.text(lib + '/photos (1)/cat.png')).toBe('png')
  })
})

describe('outages', () => {
  test('an unavailable mount is reported offline, never empty, and blocks changes', async () => {
    const m = await register()
    const note = await child('editor', m.item, 'notes.txt')
    fs.unplug(lib)
    const result = await ls('editor', m.item)
    expect(result.mount.available).toBe(false)
    expect(result.items.map((x) => x.id)).toEqual([m.item])
    expect(memory.tables.mountedEntry.find((e) => e.item === note.id)?.missing).toBeNull()
    await expect(act('editor', { op: 'trash', id: note.id })).rejects.toThrow('unavailable')
    await expect(put('editor', m.item, 'x.txt', 'x')).rejects.toThrow('unavailable')
    expect(memory.tables.change.some((c) => c.action === 'mount-offline')).toBe(true)
  })
  test('a replacement filesystem needs administrator confirmation', async () => {
    const m = await register({ writable: false, members: [] })
    fs.unplug(lib, 'other-disk')
    fs.file(lib + '/notes.txt', 'different')
    expect((await ls('admin', m.item)).mount.available).toBe(false)
    await expect(manage(admin, { op: 'rescan', id: m.id })).rejects.toThrow('Unexpected filesystem')
    await manage(admin, { op: 'trust', id: m.id })
    expect((await ls('admin', m.item)).mount.available).toBe(true)
  })
  test('a writable mount recognizes its marker after the device changes', async () => {
    const m = await register()
    const node = fs.dir(lib)
    fs.unplug(lib, 'remounted')
    const moved = fs.dir(lib)
    moved.children = node.children
    expect((await ls('editor', m.item)).mount.available).toBe(true)
  })
})
