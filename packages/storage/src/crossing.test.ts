// Cross-storage transfers between My Drive and mounted folders, in memory only.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createHash } from 'node:crypto'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
import { memory } from '../../database/src/memory'
import { blankFile } from '../../editors/src/model/defaults'
import { browse, manage, type Summary } from '../../domain/src/mounts'
import { actingVia } from '../../domain/src/attribution'
import { transferCommand } from '../../domain/src/crossing'
import type { TransferInfo } from '../../contracts/src/client'
import { runTransfer } from './crossing'
import { setup, user, type Who } from './fixture'
import type { MemoryFs } from './memory'

let fs: MemoryFs
const lib = '/mounts/media/library'
const body = JSON.stringify(blankFile('doc'))
const admin = user('admin')
beforeEach(() => {
  fs = setup()
  fs.dir(lib)
  fs.file(lib + '/notes.txt', 'hello')
  fs.dir(lib + '/photos')
  fs.file(lib + '/photos/cat.png', 'png')
  fs.file(lib + '/photos/dog.png', 'woof')
})
async function register(extra: object = {}): Promise<Summary> {
  return manage(admin, {
    op: 'register',
    root: 'media',
    path: 'library',
    name: 'Library',
    writable: true,
    members: [
      { user: 'editor', edit: true },
      { user: 'viewer', edit: false },
    ],
    ...extra,
  }) as Promise<Summary>
}
async function child(folder: string, name: string) {
  const page = await browse(user('admin'), folder, new URLSearchParams())
  return page.items.find((x) => x.name === name && x.parent === folder)!
}
let n = 0
/** A My Drive file with a stored revision, like a finished upload. */
function managed(owner: string, name: string, body: string | null, parent: string | null = null) {
  const id = 'm' + ++n
  const key = (n + '').padStart(8, '0') + '-0000-4000-8000-000000000000'
  memory.tables.item.push({
    id,
    owner,
    parent,
    name,
    kind: body === null ? 'folder' : 'file',
    tags: [],
    size: BigInt(body?.length ?? 0),
    head: body === null ? 0 : 1,
    trashed: null,
    updated: new Date(),
    mount: null,
  })
  if (body !== null) {
    fs.file('/data/files/' + key, body)
    memory.tables.revision.push({
      item: id,
      number: 1,
      size: BigInt(body.length),
      key,
      digest: createHash('sha256').update(body).digest('hex'),
      author: owner,
      created: new Date(),
      body: null,
    })
  }
  return id
}
const start = (
  who: Who,
  op: 'copyTo' | 'moveTo',
  ids: string[],
  parent: string | null,
  value = 'keep',
) => transferCommand(user(who), op, { ids, parent, value }) as Promise<TransferInfo>
async function drain(id: string) {
  for (let i = 0; i < 100 && (await runTransfer(id)); i++);
  return memory.tables.transfer.find((t) => t.id === id)!
}
const blob = (item: string) => {
  const rev = memory.tables.revision.find((r) => r.item === item)!
  return fs.text('/data/files/' + rev.key)
}
const named = (name: string, parent: string | null) =>
  memory.tables.item.find((x) => x.name === name && x.parent === parent && !x.trashed)

describe('copy', () => {
  test('a mounted folder copies into My Drive with verified content; the source is untouched', async () => {
    const m = await register()
    const photos = await child(m.item, 'photos')
    const t = await start('editor', 'copyTo', [photos.id], null)
    expect(t).toMatchObject({ kind: 'copy', state: 'planning', folders: 1 })
    const done = await drain(t.id)
    expect(done).toMatchObject({ state: 'done', files: 2, doneFiles: 2, folders: 1, error: null })
    const copy = named('photos', null)!
    expect(copy).toMatchObject({ owner: 'editor', mount: null, kind: 'folder' })
    expect(blob(named('cat.png', copy.id)!.id)).toBe('png')
    expect(blob(named('dog.png', copy.id)!.id)).toBe('woof')
    // Search indexing is queued for new My Drive files.
    expect(memory.tables.job.filter((j) => j.type === 'index')).toHaveLength(2)
    expect(fs.names(lib + '/photos')).toEqual(['cat.png', 'dog.png'])
  })
  test('My Drive files and documents copy into a writable mount, skipping repositories', async () => {
    const m = await register()
    const folder = managed('editor', 'Reports', null)
    managed('editor', 'q1.csv', 'a,b', folder)
    const base = memory.tables.item.find((x) => x.id === folder)
    memory.tables.item.push({ ...base, id: 'doc1', name: 'Plan', kind: 'doc', parent: folder, head: 1 })
    memory.tables.revision.push({
      item: 'doc1',
      number: 1,
      size: 10n,
      body: body,
      format: 2,
      author: 'editor',
      created: new Date(),
    })
    memory.tables.item.push({ ...base, id: 'repo1', name: 'code', kind: 'repo', parent: folder })
    const done = await drain((await start('editor', 'copyTo', [folder], m.item)).id)
    expect(done).toMatchObject({ state: 'done', skipped: 1 })
    expect(fs.text(lib + '/Reports/q1.csv')).toBe('a,b')
    // Documents are stored on the host as native files.
    expect(fs.names(lib + '/Reports')).toEqual(['Plan.devdoc', 'q1.csv'])
    expect(fs.text(lib + '/Reports/Plan.devdoc')).toBe(body)
    const copied = memory.tables.item.find((x) => x.name === 'q1.csv' && x.mount)!
    expect(memory.tables.mountedEntry.some((e) => e.item === copied.id)).toBe(true)
    expect(memory.tables.item.find((x) => x.name === 'Plan.devdoc')!.kind).toBe('doc')
    // The staging area is left empty.
    expect(fs.names(lib + '/.devdrive/uploads')).toEqual([])
  })
  test('native files in a mount copy into My Drive as documents after validation', async () => {
    fs.file(lib + '/Plan.devdoc', body)
    fs.file(lib + '/Broken.devdoc', '{nope')
    const m = await register()
    const plan = await child(m.item, 'Plan.devdoc')
    const done = await drain((await start('editor', 'copyTo', [plan.id], null)).id)
    expect(done).toMatchObject({ state: 'done', error: null })
    const x = memory.tables.item.find((i) => i.name === 'Plan' && !i.mount)!
    expect(x).toMatchObject({ kind: 'doc', head: 1, owner: 'editor' })
    expect(memory.tables.revision.find((r) => r.item === x.id)).toMatchObject({ body, format: 2 })
    const broken = await child(m.item, 'Broken.devdoc')
    const failed = await drain((await start('editor', 'copyTo', [broken.id], null)).id)
    expect(failed.state).toBe('failed')
    expect(failed.error).toMatch(/isn’t a valid document/)
    expect(memory.tables.item.some((i) => i.name === 'Broken' && !i.mount)).toBe(false)
  })
  test('top-level conflicts keep both, skip, or replace with the original in trash', async () => {
    const m = await register()
    const a = managed('editor', 'notes.txt', 'mine')
    await drain((await start('editor', 'copyTo', [a], m.item, 'keep')).id)
    expect(fs.text(lib + '/notes (1).txt')).toBe('mine')
    const skipped = await drain((await start('editor', 'copyTo', [a], m.item, 'skip')).id)
    expect(skipped).toMatchObject({ state: 'done', skipped: 1, doneFiles: 0 })
    await drain((await start('editor', 'copyTo', [a], m.item, 'replace')).id)
    expect(fs.text(lib + '/notes.txt')).toBe('mine')
    // The replaced original is recoverable from the mount's trash.
    const entry = memory.tables.mountTrashEntry.find((e) => e.name === 'notes.txt')!
    expect(fs.text(lib + '/.devdrive/trash/' + entry.id + '/notes.txt')).toBe('hello')
  })
  test('copies within a mount can target another folder of the same mount', async () => {
    const m = await register()
    const x = await child(m.item, 'notes.txt')
    const photos = await child(m.item, 'photos')
    // Viewers can't add to the destination.
    await expect(start('viewer', 'copyTo', [x.id], photos.id)).rejects.toThrow('can’t add items')
    await drain((await start('editor', 'copyTo', [x.id], photos.id)).id)
    expect(fs.text(lib + '/photos/notes.txt')).toBe('hello')
  })
})

describe('move', () => {
  test('mounted items move into My Drive only after verification, originals to trash', async () => {
    const m = await register()
    const photos = await child(m.item, 'photos')
    const done = await drain((await start('editor', 'moveTo', [photos.id], null)).id)
    expect(done).toMatchObject({ state: 'done', error: null })
    expect(blob(named('dog.png', named('photos', null)!.id)!.id)).toBe('woof')
    expect(fs.exists(lib + '/photos')).toBe(false)
    const entry = memory.tables.mountTrashEntry.find((e) => e.name === 'photos')!
    expect(fs.names(lib + '/.devdrive/trash/' + entry.id + '/photos')).toEqual(['cat.png', 'dog.png'])
  })
  test('My Drive items move into a mount; the originals go to My Drive trash', async () => {
    const m = await register()
    const a = managed('editor', 'draft.md', '# Draft')
    const done = await drain((await start('editor', 'moveTo', [a], m.item)).id)
    expect(done.state).toBe('done')
    expect(fs.text(lib + '/draft.md')).toBe('# Draft')
    expect(memory.tables.item.find((x) => x.id === a)!.trashed).toBeInstanceOf(Date)
  })
  test('sites stay in My Drive: copies leave them out and moves with one inside fail', async () => {
    const m = await register()
    const folder = managed('editor', 'Pages', null)
    managed('editor', 'a.txt', 'a', folder)
    memory.tables.item.push({
      ...memory.tables.item.find((x) => x.id === folder),
      id: 'site1',
      name: 'Launch',
      kind: 'site',
      parent: folder,
    })
    const copied = await drain((await start('editor', 'copyTo', [folder], m.item)).id)
    expect(copied).toMatchObject({ state: 'done', skipped: 1 })
    expect(fs.names(lib + '/Pages')).toEqual(['a.txt'])
    const moved = await drain((await start('editor', 'moveTo', [folder], m.item, 'keep')).id)
    expect(moved.state).toBe('failed')
    expect(moved.error).toBe('Repositories and sites can’t be moved to mounted folders')
    expect(memory.tables.item.find((x) => x.id === folder)!.trashed).toBeNull()
  })
  test('a move with a repository inside fails before anything is copied', async () => {
    const m = await register()
    const folder = managed('editor', 'Mixed', null)
    managed('editor', 'a.txt', 'a', folder)
    memory.tables.item.push({
      ...memory.tables.item.find((x) => x.id === folder),
      id: 'repo2',
      name: 'code',
      kind: 'repo',
      parent: folder,
    })
    const done = await drain((await start('editor', 'moveTo', [folder], m.item)).id)
    expect(done.state).toBe('failed')
    expect(done.error).toMatch(/can’t be moved to mounted folders/)
    expect(fs.exists(lib + '/Mixed')).toBe(false)
    expect(memory.tables.item.find((x) => x.id === folder)!.trashed).toBeNull()
  })
})

describe('failures', () => {
  test('a failed write rolls back every copy and leaves the originals in place', async () => {
    const m = await register()
    const photos = await child(m.item, 'photos')
    const t = await start('editor', 'moveTo', [photos.id], null)
    // The second file's staging write fails.
    let writes = 0
    const writeAt = fs.writeAt.bind(fs)
    fs.writeAt = async (p, d, o) => {
      if (p.endsWith('.part') && !o && ++writes === 4)
        throw Object.assign(Error('full'), { code: 'ENOSPC' })
      return writeAt(p, d, o)
    }
    const done = await drain(t.id)
    expect(done).toMatchObject({ state: 'failed' })
    expect(done.error).toMatch(/free space/)
    expect(named('photos', null)).toBeUndefined()
    expect(memory.tables.item.filter((x) => !x.mount)).toHaveLength(0)
    expect(memory.tables.job.filter((j) => j.type === 'unlink')).toHaveLength(1)
    expect(fs.names(lib + '/photos')).toEqual(['cat.png', 'dog.png'])
  })
  test('a source changed while copying stops the transfer', async () => {
    const m = await register()
    const x = await child(m.item, 'notes.txt')
    const t = await start('editor', 'moveTo', [x.id], null)
    await runTransfer(t.id)
    fs.file(lib + '/notes.txt', 'replaced')
    const done = await drain(t.id)
    expect(done.state).toBe('failed')
    expect(done.error).toMatch(/changed while copying/)
    expect(fs.text(lib + '/notes.txt')).toBe('replaced')
  })
  test('cancel removes partial copies', async () => {
    const m = await register()
    const photos = await child(m.item, 'photos')
    const t = await start('editor', 'copyTo', [photos.id], null)
    await runTransfer(t.id)
    await runTransfer(t.id)
    await transferCommand(user('editor'), 'transferCancel', { id: t.id })
    expect((await drain(t.id)).state).toBe('canceled')
    expect(memory.tables.item.filter((x) => !x.mount)).toHaveLength(0)
    await expect(transferCommand(user('editor'), 'transferCancel', { id: t.id })).rejects.toThrow(
      'can no longer be canceled',
    )
  })
  test('losing access stops a running transfer', async () => {
    const m = await register()
    const photos = await child(m.item, 'photos')
    const t = await start('editor', 'copyTo', [photos.id], null)
    await runTransfer(t.id)
    await manage(admin, { op: 'revoke', id: m.id, user: 'editor' })
    const done = await drain(t.id)
    expect(done).toMatchObject({
      state: 'failed',
      error: expect.stringMatching(/no longer have access/),
    })
    expect(memory.tables.item.filter((x) => !x.mount)).toHaveLength(0)
  })
  test('My Drive quota is checked before copying', async () => {
    const m = await register()
    memory.tables.user.find((u) => u.id === 'editor')!.quota = 3n
    const photos = await child(m.item, 'photos')
    const done = await drain((await start('editor', 'copyTo', [photos.id], null)).id)
    expect(done).toMatchObject({ state: 'failed', error: expect.stringMatching(/quota/) })
  })
})

describe('staging', () => {
  const uuid = (k: string) => k.repeat(8) + '-0000-4000-8000-000000000000'
  async function copying(id: string) {
    for (let i = 0; i < 10; i++) {
      const t = memory.tables.transfer.find((r) => r.id === id)!
      if (t.state === 'copying') return
      await runTransfer(id)
    }
  }
  test('a retry after a crash removes the staging file the interrupted copy left', async () => {
    const m = await register()
    const folder = managed('editor', 'Box', null)
    managed('editor', 'a.txt', 'abc', folder)
    const t = await start('editor', 'copyTo', [folder], m.item)
    await copying(t.id)
    // The worker died while writing a.txt into the mount.
    const entry = memory.tables.transferEntry.find((e) => e.transfer === t.id && e.name === 'a.txt')!
    const left = lib + '/.devdrive/uploads/' + uuid('a') + '.part'
    if (!fs.exists(lib + '/.devdrive/uploads')) fs.dir(lib + '/.devdrive/uploads')
    fs.file(left, 'ab')
    entry.staging = m.id + ':' + uuid('a')
    expect(await drain(t.id)).toMatchObject({ state: 'done' })
    expect(fs.exists(left)).toBe(false)
    expect(fs.names(lib + '/.devdrive/uploads')).toEqual([])
    expect(fs.text(lib + '/Box/a.txt')).toBe('abc')
    expect(entry.staging).toBeNull()
  })
  test('rollback removes an unrecorded My Drive blob and its staging file', async () => {
    const m = await register()
    const photos = await child(m.item, 'photos')
    const t = await start('editor', 'copyTo', [photos.id], null)
    await copying(t.id)
    const entry = memory.tables.transferEntry.find((e) => e.transfer === t.id && e.name === 'cat.png')!
    fs.file('/data/files/' + uuid('b') + '.part', 'pn')
    fs.file('/data/files/' + uuid('b'), 'png')
    entry.staging = ':' + uuid('b')
    await transferCommand(user('editor'), 'transferCancel', { id: t.id })
    expect((await drain(t.id)).state).toBe('canceled')
    expect(fs.exists('/data/files/' + uuid('b'))).toBe(false)
    expect(fs.exists('/data/files/' + uuid('b') + '.part')).toBe(false)
  })
  test('a copy refused at promotion leaves no blob behind', async () => {
    const m = await register()
    const photos = await child(m.item, 'photos')
    memory.tables.user.find((u) => u.id === 'editor')!.quota = 100n
    const t = await start('editor', 'copyTo', [photos.id], null)
    await copying(t.id)
    // Someone else used the space after the transfer's own check.
    memory.tables.user.find((u) => u.id === 'editor')!.quota = 1n
    expect(await drain(t.id)).toMatchObject({ state: 'failed', error: expect.stringMatching(/quota/) })
    expect(fs.names('/data/files')).toEqual([])
  })
})

describe('requests', () => {
  test('are validated against current access and storage rules', async () => {
    const m = await register()
    fs.dir('/mounts/storage/ro')
    const ro = (await manage(admin, {
      op: 'register',
      root: 'storage',
      path: 'ro',
      name: 'Read only',
      members: [{ user: 'editor', edit: false }],
    })) as Summary
    const x = await child(m.item, 'notes.txt')
    const photos = await child(m.item, 'photos')
    const mine = managed('editor', 'a.txt', 'a')
    const doc = managed('editor', 'code', null)
    memory.tables.item.find((i) => i.id === doc)!.kind = 'repo'
    await expect(start('admin', 'copyTo', [x.id], ro.item)).rejects.toThrow('read-only')
    await expect(start('editor', 'copyTo', [doc], m.item)).rejects.toThrow('can’t be stored')
    await expect(start('viewer', 'moveTo', [x.id], null)).rejects.toThrow('unavailable')
    await expect(start('editor', 'moveTo', [m.item], null)).rejects.toThrow('Administration')
    await expect(start('editor', 'copyTo', [mine], null)).rejects.toThrow('within My Drive')
    await expect(start('editor', 'moveTo', [x.id], photos.id)).rejects.toThrow('Use Move')
    await expect(start('editor', 'copyTo', [photos.id], photos.id)).rejects.toThrow('into itself')
    await expect(start('stranger', 'copyTo', [x.id], null)).rejects.toThrow('unavailable')
    // Each person only sees their own transfers.
    await start('editor', 'copyTo', [x.id], null)
    expect(await transferCommand(user('editor'), 'transfers', {})).toHaveLength(1)
    expect(await transferCommand(user('viewer'), 'transfers', {})).toHaveLength(0)
  })
})

describe('transfers agents and API keys start', () => {
  const key = (id: string, scopes: string[]) => {
    const row = {
      id,
      creator: 'editor',
      instance: false,
      scopes,
      users: [],
      revoked: null as Date | null,
    }
    memory.tables.apiKey.push(row)
    return row
  }
  /** Copies a folder into My Drive over one of the same name that holds a published site. */
  async function overSite(via: string | null, live: number | null = 1) {
    const m = await register()
    const old = managed('editor', 'photos', null)
    const site = managed('editor', 'Page', null, old)
    memory.tables.item.find((x) => x.id === site)!.kind = 'site'
    memory.tables.site.push({ id: site, owner: 'editor', slug: 'page', live })
    const copy = async () =>
      start('editor', 'copyTo', [(await child(m.item, 'photos')).id], null, 'replace')
    const t = await drain((await (via ? actingVia(via, copy) : copy())).id)
    return { t, replaced: !!memory.tables.item.find((x) => x.id === old)!.trashed }
  }
  test('an agent can’t take a published site offline by replacing it', async () => {
    const { t, replaced } = await overSite('agent')
    expect(t).toMatchObject({ state: 'failed', error: expect.stringContaining('published site') })
    expect(replaced).toBe(false)
  })
  test('a key needs sites.publish to', async () => {
    key('k1', ['drive.write'])
    expect(await overSite('key:k1')).toMatchObject({ t: { state: 'failed' }, replaced: false })
  })
  test('a key with sites.publish can', async () => {
    key('k1', ['drive.write', 'sites.publish'])
    expect(await overSite('key:k1')).toMatchObject({ t: { state: 'done' }, replaced: true })
  })
  test('the person can in the app', async () => {
    expect(await overSite(null)).toMatchObject({ t: { state: 'done' }, replaced: true })
  })
  test('an unpublished site is replaced like any item', async () => {
    expect(await overSite('agent', null)).toMatchObject({ t: { state: 'done' }, replaced: true })
  })
  test('a site published in the original folder during a move keeps the folder', async () => {
    const m = await register()
    const folder = managed('editor', 'work', null)
    managed('editor', 'a.txt', 'a', folder)
    const { id } = await actingVia('agent', () => start('editor', 'moveTo', [folder], m.item))
    const t = () => memory.tables.transfer.find((t) => t.id === id)!
    for (let i = 0; i < 20 && t().state !== 'finishing'; i++) await runTransfer(id)
    const site = managed('editor', 'Page', null, folder)
    memory.tables.item.find((x) => x.id === site)!.kind = 'site'
    memory.tables.site.push({ id: site, owner: 'editor', slug: 'page', live: 1 })
    expect(await drain(id)).toMatchObject({ state: 'done', error: expect.stringContaining('work') })
    expect(memory.tables.item.find((x) => x.id === folder)!.trashed).toBeNull()
  })
  test('revoking the key stops its transfer and removes what it copied', async () => {
    const m = await register()
    const row = key('k1', ['drive.write'])
    const photos = await child(m.item, 'photos')
    const { id } = await actingVia('key:k1', () => start('editor', 'copyTo', [photos.id], null))
    await runTransfer(id)
    row.revoked = new Date()
    expect(await drain(id)).toMatchObject({
      state: 'failed',
      error: 'The API key that started this transfer no longer works',
    })
    expect(named('photos', null)).toBeUndefined()
  })
})
