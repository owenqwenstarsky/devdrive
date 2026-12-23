// Mounted folders Release 4 in memory: Git repositories found on the host, desktop sync digests
// and folder sizes, the per-mount sync setting, and read-only clone access.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createHash } from 'node:crypto'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
import { memory } from '../../database/src/memory'
import { browse, command, manage, type Summary } from './mounts'
import { gitAction, mountedRemote, transport } from './git'
import { visible } from './access'
import { transferCommand } from './crossing'
import { hash } from '../../auth/src/server'
import { setup, user, type Who } from '../../storage/src/fixture'
import type { MemoryFs } from '../../storage/src/memory'
import * as mounted from '../../storage/src/mounted'
import { runTransfer } from '../../storage/src/crossing'
import type { TransferInfo } from '../../contracts/src/client'

let fs: MemoryFs
const lib = '/mounts/media/library'
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
/** A Git directory with the files repository detection looks for. */
function gitDir(dir: string, head = 'ref: refs/heads/main\n') {
  fs.dir(dir)
  fs.file(dir + '/HEAD', head)
  fs.file(dir + '/config', '[core]\n')
  fs.dir(dir + '/objects')
  fs.dir(dir + '/refs')
}
beforeEach(() => {
  fs = setup()
  fs.dir(lib)
  fs.file(lib + '/notes.txt', 'hello')
  fs.dir(lib + '/photos')
  fs.file(lib + '/photos/cat.png', 'png')
  // A work tree, a bare repository, a worktree-style .git file and a borrowing repository.
  fs.dir(lib + '/code')
  fs.file(lib + '/code/README.md', '# Code')
  gitDir(lib + '/code/.git')
  gitDir(lib + '/backup.git')
  fs.dir(lib + '/linked')
  fs.file(lib + '/linked/.git', 'gitdir: /elsewhere/.git')
  fs.dir(lib + '/borrowing')
  gitDir(lib + '/borrowing/.git')
  fs.dir(lib + '/borrowing/.git/objects/info')
  fs.file(lib + '/borrowing/.git/objects/info/alternates', '/elsewhere/objects')
})
afterEach(() => vi.unstubAllGlobals())
const admin = user('admin')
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
const ls = (who: Who, id: string, q = '') => browse(user(who), id, new URLSearchParams(q))
const act = (who: Who, b: object): Promise<any> =>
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
async function child(folder: string, name: string, who: Who = 'admin') {
  const x = (await ls(who, folder)).items.find((i) => i.name === name && i.parent === folder)
  expect(x, name).toBeTruthy()
  return x!
}
const entry = (item: string) => memory.tables.mountedEntry.find((e) => e.item === item)!

describe('repositories on the host', () => {
  test('work trees and bare repositories are recognized when their parent is listed', async () => {
    const m = await register()
    const items = (await ls('viewer', m.item)).items.filter((x) => x.parent === m.item)
    const repo = Object.fromEntries(items.map((x) => [x.name, x.repo]))
    expect(repo.code).toBe('work')
    expect(repo['backup.git']).toBe('bare')
    // A .git file or borrowed objects can point outside the mount, so they aren't repositories.
    expect(repo.linked).toBeNull()
    expect(repo.borrowing).toBeNull()
    expect(repo.photos).toBeNull()
  })

  test('Git internals never appear: .git is skipped even with hidden files shown', async () => {
    fs.file(lib + '/code/.env', 'secret=1')
    const m = await register({ hidden: true })
    const code = await child(m.item, 'code')
    const names = (await ls('admin', code.id)).items
      .filter((x) => x.parent === code.id)
      .map((x) => x.name)
    expect(names).toEqual(['.env', 'README.md'])
    // The folder records that it is a work tree when it is opened itself, too.
    expect(entry(code.id).repo).toBe('work')
  })

  test('a bare repository lists nothing, and entries indexed before it became one go missing', async () => {
    fs.dir(lib + '/later')
    fs.file(lib + '/later/HEAD', 'ref: refs/heads/main\n')
    const m = await register()
    const later = await child(m.item, 'later')
    const head = await child(later.id, 'HEAD')
    // The rest of a bare repository appears on the host.
    fs.file(lib + '/later/config', '')
    fs.dir(lib + '/later/objects')
    fs.dir(lib + '/later/refs')
    const page = await ls('admin', later.id)
    expect(page.items.filter((x) => x.parent === later.id)).toEqual([])
    expect(entry(later.id).repo).toBe('bare')
    expect(entry(head.id).missing).not.toBeNull()
  })

  test('mounted repositories reach the inventory for the Repositories view', async () => {
    const m = await register()
    await ls('admin', m.item)
    const rows = await memory.db.$transaction((tx: never) => visible(tx, 'viewer'))
    const repos = rows.filter((x: { repo?: string | null }) => x.repo)
    expect(repos.map((x: { name: string; repo?: string | null }) => [x.name, x.repo]).sort()).toEqual([
      ['backup.git', 'bare'],
      ['code', 'work'],
    ])
    // People without access to the mount see none of them.
    const none = await memory.db.$transaction((tx: never) => visible(tx, 'stranger'))
    expect(none.filter((x: { repo?: string | null }) => x.repo)).toEqual([])
  })

  test('bare repositories are refused by copies; folders holding one skip it', async () => {
    const m = await register()
    const bare = await child(m.item, 'backup.git')
    await expect(
      transferCommand(user('editor'), 'copyTo', { ids: [bare.id], parent: null, value: 'keep' }),
    ).rejects.toThrow('Clone repositories instead of copying them')
    expect(await mounted.bare(lib + '/backup.git')).toBe(true)
    expect(await mounted.bare(lib + '/code')).toBe(false)
  })
})

describe('desktop sync', () => {
  test('digests are computed once per version and refused while the host is changing the file', async () => {
    const m = await register()
    const notes = await child(m.item, 'notes.txt', 'viewer')
    expect(await act('viewer', { op: 'digest', id: notes.id })).toEqual({
      id: notes.id,
      head: 1,
      digest: sha('hello'),
    })
    expect(entry(notes.id)).toMatchObject({ digest: sha('hello'), hashed: 1 })
    // Cached: a second request does not read the file again.
    const reads = vi.spyOn(fs, 'read')
    expect((await act('viewer', { op: 'digest', id: notes.id })).digest).toBe(sha('hello'))
    expect(reads).not.toHaveBeenCalled()
    // Changed on the host but not reconciled yet: the cached digest no longer matches.
    fs.edit(lib + '/notes.txt', 'changed!')
    memory.tables.mountedEntry.find((e) => e.item === notes.id)!.hashed = null
    await expect(act('viewer', { op: 'digest', id: notes.id })).rejects.toMatchObject({ status: 409 })
    const fresh = await child(m.item, 'notes.txt', 'viewer')
    expect(fresh.head).toBe(2)
    expect(await act('viewer', { op: 'digest', id: fresh.id })).toEqual({
      id: notes.id,
      head: 2,
      digest: sha('changed!'),
    })
  })

  test('administrators can turn sync off; digests are refused and summaries say so', async () => {
    const m = await register()
    const notes = await child(m.item, 'notes.txt')
    await manage(admin, { op: 'update', id: m.id, sync: false })
    await expect(act('editor', { op: 'digest', id: notes.id })).rejects.toMatchObject({
      status: 403,
      message: 'Desktop sync is turned off for this mounted folder',
    })
    expect((await ls('editor', m.item)).mount.sync).toBe(false)
    // Browsing and folders are unaffected.
    await expect(act('editor', { op: 'digest', id: m.item })).rejects.toMatchObject({ status: 403 })
    await manage(admin, { op: 'update', id: m.id, sync: true })
    await expect(act('editor', { op: 'digest', id: m.item })).rejects.toMatchObject({ status: 400 })
  })

  test('sizes sum the indexed tree per child folder and say when they are incomplete', async () => {
    const m = await register()
    const photos = await child(m.item, 'photos')
    await ls('admin', photos.id)
    const code = await child(m.item, 'code')
    await ls('admin', code.id)
    const r = (await act('viewer', { op: 'sizes', id: m.item })) as Awaited<
      ReturnType<typeof mounted.sizes>
    >
    // notes.txt (5) + photos/cat.png (3) + code/README.md (6).
    expect(r).toMatchObject({ id: m.item, size: 14, files: 3, complete: false })
    expect(r.folders.map((f) => [f.name, f.size, f.files, f.repo])).toEqual([
      ['backup.git', 0, 0, 'bare'],
      ['borrowing', 0, 0, null],
      ['code', 6, 1, 'work'],
      ['linked', 0, 0, null],
      ['photos', 3, 1, null],
    ])
    // A finished full scan makes the count complete; hitting the limit makes it incomplete again.
    memory.tables.mount[0].scanned = new Date()
    const mount = memory.tables.mount[0] as never
    const root = memory.tables.item.find((x) => x.id === m.item) as never
    expect((await mounted.sizes(mount, root)).complete).toBe(true)
    expect((await mounted.sizes(mount, root, 2)).complete).toBe(false)
    // Trashed and missing items are not counted.
    await act('editor', { op: 'trash', id: photos.id })
    expect(((await act('viewer', { op: 'sizes', id: m.item })) as { size: number }).size).toBe(11)
    await expect(
      act('viewer', { op: 'sizes', id: (await child(m.item, 'notes.txt')).id }),
    ).rejects.toThrow('Choose a folder')
  })
})

describe('clone and browse access', () => {
  const key = (who: Who, write = false) => {
    const secret = 'token-' + who
    memory.tables.apiKey.push({
      id: 'key-' + who,
      digest: hash(secret),
      creator: who,
      instance: false,
      revoked: null,
      expires: null,
      scopes: write ? ['git.read', 'git.write'] : ['git.read'],
    })
    return secret
  }
  test('members clone mounted repositories read-only; pushes and strangers are refused', async () => {
    const m = await register()
    const code = await child(m.item, 'code')
    const e = entry(code.id)
    const target = await transport(mountedRemote(code.id), key('viewer'), 'key', false)
    expect(target).toEqual({
      id: code.id,
      mount: { root: 'media', path: 'library/code', bare: false, device: e.device, inode: e.inode },
    })
    await expect(
      transport(mountedRemote(code.id), key('editor', true), 'key', true),
    ).rejects.toMatchObject({ status: 403, message: 'Repositories in mounted folders are read-only' })
    await expect(transport(mountedRemote(code.id), key('stranger'), 'key', false)).rejects.toThrow()
    // A folder that isn't a repository, or a disabled mount, can't be cloned.
    const photos = await child(m.item, 'photos')
    await expect(transport(mountedRemote(photos.id), 'token-viewer', 'key', false)).rejects.toThrow(
      'Missing repository',
    )
    await manage(admin, { op: 'update', id: m.id, disabled: true })
    await expect(transport(mountedRemote(code.id), 'token-viewer', 'key', false)).rejects.toThrow()
  })

  test('an instance key clones as the person named as the username', async () => {
    const m = await register()
    const code = await child(m.item, 'code')
    memory.tables.apiKey.push({
      id: 'shared',
      digest: hash('shared'),
      creator: 'admin',
      instance: true,
      scopes: ['git.read', 'users.impersonate'],
      anyone: true,
      users: [],
      revoked: null,
      expires: null,
    })
    const clone = (username?: string) =>
      transport(mountedRemote(code.id), 'shared', 'key', false, username)
    expect((await clone('vi')).id).toBe(code.id)
    expect((await clone('vi@example.com')).id).toBe(code.id)
    await expect(clone('st')).rejects.toThrow()
    await expect(clone('git')).rejects.toMatchObject({ status: 403 })
    await expect(clone()).rejects.toMatchObject({ status: 400 })
    expect(memory.tables.apiKeyUse.map((u) => u.user)).toEqual(['viewer', 'stranger'])
    // A personal key ignores the username, since Git always asks for one.
    const own = await transport(mountedRemote(code.id), key('viewer'), 'key', false, 'admin')
    expect(own.id).toBe(code.id)
  })

  test('the repository page browses through the Git service and nothing else is allowed', async () => {
    process.env.GIT_SECRET = 's'.repeat(24)
    const m = await register()
    const bare = await child(m.item, 'backup.git')
    const calls: { url: string; body: Record<string, unknown> }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, body: JSON.parse(String(init.body)) })
        return Response.json({ branches: ['main'], tags: [], files: [], commits: [], readme: '' })
      }),
    )
    const info = await gitAction('viewer', { id: bare.id, op: 'browse', target: 'main' })
    expect(info).toMatchObject({
      repo: { item: bare.id, remote: '_mount/' + bare.id + '.git', protected: false, readOnly: true },
      queue: [],
      releases: [],
      branches: ['main'],
    })
    expect(calls[0].body).toMatchObject({
      id: bare.id,
      op: 'browse',
      mount: { root: 'media', path: 'library/backup.git', bare: true },
    })
    // History, commits, the file finder, downloads and refs only read, so they are allowed too.
    for (const op of ['log', 'commit', 'files', 'raw', 'refs']) {
      expect(await gitAction('viewer', { id: bare.id, op, commit: 'abcd' })).toMatchObject({
        branches: ['main'],
      })
      expect(calls.at(-1)!.body).toMatchObject({ op, commit: 'abcd', mount: { bare: true } })
    }
    for (const op of ['queue', 'merge', 'release', 'protect', 'review', 'default', 'delete-branch'])
      await expect(gitAction('admin', { id: bare.id, op })).rejects.toThrow(
        'Repositories in mounted folders are read-only',
      )
    expect(calls).toHaveLength(6)
  })
})

describe('transfers of Git repositories', () => {
  const GIT_MOVE = /Git repositories can’t be moved to other storage/
  const start = (op: 'copyTo' | 'moveTo', ids: string[]) =>
    transferCommand(user('editor'), op, { ids, parent: null, value: 'keep' }) as Promise<TransferInfo>
  async function drain(id: string) {
    for (let i = 0; i < 100 && (await runTransfer(id)); i++);
    return memory.tables.transfer.find((t) => t.id === id)!
  }
  const drive = (name: string, parent: string | null = null) =>
    memory.tables.item.find((x) => x.name === name && x.parent === parent && !x.mount && !x.trashed)

  test('copying a work tree takes its files and leaves Git history on the host', async () => {
    const m = await register()
    const done = await drain((await start('copyTo', [(await child(m.item, 'code')).id])).id)
    expect(done).toMatchObject({ state: 'done', error: null, files: 1 })
    const copy = drive('code')!
    expect(memory.tables.item.filter((x) => x.parent === copy.id).map((x) => x.name)).toEqual([
      'README.md',
    ])
    expect(fs.exists(lib + '/code/.git/HEAD')).toBe(true)
  })

  test('moving a work tree to other storage is refused before anything is copied or trashed', async () => {
    const m = await register()
    for (const name of ['code', 'linked', 'borrowing']) {
      const done = await drain((await start('moveTo', [(await child(m.item, name)).id])).id)
      expect(done.state, name).toBe('failed')
      expect(done.error, name).toMatch(GIT_MOVE)
      expect(fs.exists(lib + '/' + name + '/.git'), name).toBe(true)
    }
    expect(drive('code')).toBeUndefined()
    expect(memory.tables.mountTrashEntry).toEqual([])
  })

  test('a folder holding a repository copies without it but cannot move', async () => {
    fs.dir(lib + '/projects/app')
    fs.file(lib + '/projects/app/main.c', 'int main;')
    gitDir(lib + '/projects/app/.git')
    gitDir(lib + '/projects/backup.git')
    fs.file(lib + '/projects/plan.txt', 'plan')
    const m = await register()
    const projects = await child(m.item, 'projects')
    const copied = await drain((await start('copyTo', [projects.id])).id)
    expect(copied).toMatchObject({ state: 'done', skipped: 1 })
    const copy = drive('projects')!
    expect(
      memory.tables.item
        .filter((x) => x.parent === copy.id)
        .map((x) => x.name)
        .sort(),
    ).toEqual(['app', 'plan.txt'])
    const moved = await drain((await start('moveTo', [projects.id])).id)
    expect(moved.state).toBe('failed')
    expect(moved.error).toMatch(GIT_MOVE)
    expect(fs.exists(lib + '/projects/app/.git')).toBe(true)
    expect(fs.exists(lib + '/projects/backup.git/HEAD')).toBe(true)
  })

  test('a bare repository is refused even before DevDrive has recorded it', async () => {
    const m = await register()
    const bare = await child(m.item, 'backup.git')
    memory.tables.mountedEntry.find((e) => e.item === bare.id)!.repo = null
    const done = await drain((await start('copyTo', [bare.id])).id)
    expect(done.state).toBe('failed')
    expect(done.error).toBe('Clone repositories instead of copying them')
  })
})
