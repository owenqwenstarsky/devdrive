// Mounted folders, Release 2: search, comments, activity, notifications and public links.
// Runs entirely in memory with the database and host filesystem doubles.
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
vi.mock('../../auth/src/server', () => {
  let n = 0
  return { hash: (s: string) => 'h:' + s, secret: () => 'code' + ++n }
})
import { memory } from '../../database/src/memory'
import { browse, manage, publicFile, type Summary } from './mounts'
import { command, list } from './items'
import { setup, user, type Who } from '../../storage/src/fixture'
import type { MemoryFs } from '../../storage/src/memory'
import type { Item } from '@prisma/client'
import type { ActivityEntry, Detail, LinkInfo } from '../../contracts/src/client'

let fs: MemoryFs
const lib = '/mounts/media/library'
const admin = user('admin')
beforeEach(() => {
  fs = setup()
  fs.dir(lib)
  fs.file(lib + '/notes.txt', 'hello')
  fs.dir(lib + '/photos')
  fs.file(lib + '/photos/cat.png', 'png')
})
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
const run = <T = unknown>(who: Who, b: object) => command(user(who), b) as Promise<T>
async function note(m: Summary) {
  const page = await browse(user('admin'), m.item, new URLSearchParams())
  return page.items.find((x) => x.name === 'notes.txt')!
}
const get = (code: string) => new Request('https://test.invalid/api/v1/public/' + code)
const link = async (who: Who, id: string) => {
  const { code } = await run<{ code: string }>(who, { op: 'link', id })
  const row = memory.tables.shareLink.find((l) => l.id === 'h:' + code) as {
    id: string
    version: number
    creator: string | null
  }
  return { code, row }
}
const file = (id: string) => memory.tables.item.find((x) => x.id === id) as unknown as Item

describe('mount settings', () => {
  test('a partial update keeps every other setting, so disabling keeps Editors', async () => {
    const m = await register({ retention: 7, hidden: true })
    await manage(admin, { op: 'update', id: m.id, disabled: true })
    const row = memory.tables.mount.find((x) => x.id === m.id)!
    expect(row).toMatchObject({ disabled: true, writable: true, hidden: true, retention: 7 })
    expect(memory.tables.mountGrant.find((g) => g.user === 'editor')?.edit).toBe(true)
  })
})

describe('comments and notifications', () => {
  test('every member can comment, mention other members and read the discussion', async () => {
    const m = await register()
    const x = await note(m)
    const d = await run<Detail>('viewer', { op: 'detail', id: x.id })
    expect(d.caps).toMatchObject({ view: true, comment: true, edit: false, share: false })
    expect(d.members?.map((p) => p.handle).sort()).toEqual(['admin', 'ed', 'vi'])
    // Emails stay private to administrators.
    expect(d.members?.some((p) => p.email)).toBe(false)
    const c = await run<{ id: string }>('viewer', {
      op: 'comment',
      id: x.id,
      value: 'Is this final? @ed',
      mentions: ['editor', 'stranger'],
    })
    expect((await run<unknown[]>('editor', { op: 'comments', id: x.id })).length).toBe(1)
    // Replies notify only people who asked for everything.
    await run('viewer', { op: 'preference', value: 'all' })
    await run('editor', { op: 'comment', id: x.id, value: 'Yes', thread: c.id })
    const inbox = await run<{ kind: string }[]>('editor', { op: 'notifications' })
    expect(inbox.map((n) => n.kind)).toEqual(['mention'])
    expect(await run<unknown[]>('viewer', { op: 'notifications' })).toMatchObject([{ kind: 'reply' }])
    // Mentions are limited to people who can open the file.
    expect(memory.tables.notification.some((n) => n.user === 'stranger')).toBe(false)
    expect((await run<Detail>('admin', { op: 'detail', id: x.id })).comments).toHaveLength(2)
  })
  test('people outside the mount, and revoked members, can’t see or write comments', async () => {
    const m = await register()
    const x = await note(m)
    await expect(run('stranger', { op: 'comments', id: x.id })).rejects.toThrow('unavailable')
    await manage(admin, { op: 'revoke', id: m.id, user: 'viewer' })
    await expect(run('viewer', { op: 'comment', id: x.id, value: 'hi' })).rejects.toThrow('unavailable')
  })
  test('notify points a member to an item without granting access', async () => {
    const m = await register()
    const x = await note(m)
    await run('viewer', { op: 'notify', id: x.id, value: 'editor', note: 'Have a look' })
    expect(await run('editor', { op: 'notifications' })).toMatchObject([
      { kind: 'share', author: 'vi', itemName: 'notes.txt', text: 'Have a look' },
    ])
    await expect(run('viewer', { op: 'notify', id: x.id, value: 'stranger' })).rejects.toThrow(
      'can open this mounted folder',
    )
    await expect(run('editor', { op: 'share', id: x.id, value: 'st@example.com' })).rejects.toThrow(
      'Administrators manage access',
    )
    expect(memory.tables.grant).toHaveLength(0)
    // A revoked member's notifications disappear with their access.
    await manage(admin, { op: 'revoke', id: m.id, user: 'editor' })
    expect(await run('editor', { op: 'notifications' })).toEqual([])
  })
})

describe('activity', () => {
  test('lists DevDrive and host changes for people who can open the item', async () => {
    const m = await register()
    const x = await note(m)
    await run('editor', { op: 'rename', id: x.id, name: 'readme.txt' })
    fs.edit(lib + '/readme.txt', 'changed outside')
    await browse(user('admin'), m.item, new URLSearchParams())
    await run('viewer', { op: 'comment', id: x.id, value: 'Looks good' })
    const history = await run<ActivityEntry[]>('viewer', { op: 'activity', id: x.id })
    expect(history.map((h) => [h.action, h.actor])).toEqual([
      ['comment', 'vi'],
      ['external', null],
      ['rename', 'ed'],
    ])
    expect(history[1].host).toBe(true)
    await expect(run('stranger', { op: 'activity', id: x.id })).rejects.toThrow('unavailable')
  })
  test('names the agent a change was made through', async () => {
    const m = await register()
    const x = await note(m)
    await memory.db.oauthClient.create({ data: { clientId: 'cc', name: '  Claude Code  ' } })
    await memory.db.oauthClient.create({ data: { clientId: 'nameless', name: null } })
    const { actingVia } = await import('./attribution')
    await actingVia('cc', () => run('editor', { op: 'tag', id: x.id, value: 'a' }))
    await actingVia('nameless', () => run('editor', { op: 'rename', id: x.id, name: 'a.txt' }))
    await actingVia('gone', () => run('editor', { op: 'rename', id: x.id, name: 'b.txt' }))
    const history = await run<ActivityEntry[]>('viewer', { op: 'activity', id: x.id })
    expect(history.map((h) => [h.action, h.via])).toEqual([
      ['rename', 'an agent'],
      ['rename', 'an agent'],
    ])
    const rows = await memory.db.change.findMany({ where: { item: x.id, action: 'tag' } })
    expect(rows.map((r: { via: string }) => r.via)).toEqual(['cc'])
    await actingVia('cc', () => run('editor', { op: 'rename', id: x.id, name: 'c.txt' }))
    const again = await run<ActivityEntry[]>('viewer', { op: 'activity', id: x.id })
    expect(again[0].via).toBe('Claude Code')
  })
})

describe('public links', () => {
  test('are off until an administrator allows them for the mount', async () => {
    const m = await register()
    const x = await note(m)
    await expect(run('editor', { op: 'link', id: x.id })).rejects.toThrow('turned off')
    expect((await run<Detail>('editor', { op: 'detail', id: x.id })).links).toBe(false)
    await manage(admin, { op: 'update', id: m.id, links: true })
    expect((await run<Detail>('editor', { op: 'detail', id: x.id })).links).toBe(true)
    await expect(run('viewer', { op: 'link', id: x.id })).rejects.toThrow('Editors')
    const { row } = await link('editor', x.id)
    const r = await publicFile(file(x.id), row, get('code'))
    expect(await r.text()).toBe('hello')
    expect(r.headers.get('content-disposition')).toMatch(/^attachment/)
  })
  test('serve only the shared version and stop when the file changes on the host', async () => {
    const m = await register({ links: true })
    const x = await note(m)
    const { row } = await link('editor', x.id)
    fs.edit(lib + '/notes.txt', 'newer content')
    // Before reconciliation notices, the size and time no longer match the shared version.
    await expect(publicFile(file(x.id), row, get('code'))).rejects.toThrow('changed after the link')
    await browse(user('admin'), m.item, new URLSearchParams())
    await expect(publicFile(file(x.id), row, get('code'))).rejects.toThrow('changed after the link')
  })
  test('follow current policy: role, mount setting, trash and revocation', async () => {
    const m = await register({ links: true })
    const x = await note(m)
    const a = await link('editor', x.id)
    const b = await link('admin', x.id)
    const listed = await run<LinkInfo[]>('editor', { op: 'links', id: x.id })
    expect(listed.map((l) => l.creator).sort()).toEqual(['admin', 'ed'])
    // Demoting the creator ends their links; the administrator's link keeps working.
    await manage(admin, { op: 'grant', id: m.id, user: 'editor', edit: false })
    await expect(publicFile(file(x.id), a.row, get('a'))).rejects.toThrow('Link unavailable')
    expect(await (await publicFile(file(x.id), b.row, get('b'))).text()).toBe('hello')
    await run('admin', { op: 'unlink', id: x.id, value: b.row.id })
    expect(memory.tables.shareLink.map((l) => l.id)).toEqual([a.row.id])
    const c = await link('admin', x.id)
    await manage(admin, { op: 'update', id: m.id, links: false })
    expect(memory.tables.shareLink).toHaveLength(0)
    await manage(admin, { op: 'update', id: m.id, links: true })
    await link('admin', x.id)
    await run('admin', { op: 'trash', id: x.id })
    expect(memory.tables.shareLink).toHaveLength(0)
    await expect(publicFile(file(x.id), c.row, get('c'))).rejects.toThrow()
  })
  test('unregistering removes links, comments and search text along with metadata', async () => {
    const m = await register({ links: true })
    const x = await note(m)
    await link('admin', x.id)
    await run('viewer', { op: 'comment', id: x.id, value: 'Hi @ed', mentions: ['editor'] })
    memory.tables.preview.push({ item: x.id, head: x.head, content: 'hello' })
    await manage(admin, { op: 'unregister', id: m.id })
    for (const t of ['shareLink', 'comment', 'notification', 'preview', 'item'])
      expect(memory.tables[t], t).toHaveLength(0)
    expect(fs.text(lib + '/notes.txt')).toBe('hello')
  })
})

describe('search', () => {
  test('finds mounted files by content, applies access and filters by location', async () => {
    const m = await register()
    const x = await note(m)
    memory.tables.item.push({
      id: 'mine',
      owner: 'viewer',
      parent: null,
      name: 'hello world.txt',
      kind: 'file',
      tags: [],
      size: 1n,
      head: 1,
      trashed: null,
      updated: new Date(),
      mount: null,
    })
    // A file deep in the mount that isn't in the recent list, matched only by its content.
    memory.tables.preview.push({ item: x.id, head: x.head, content: 'quarterly figures' })
    const q = (who: Who, extra = '') =>
      list(user(who), new URLSearchParams('q=quarterly' + extra)).then((r) => r.items.map((i) => i.name))
    expect(await q('viewer')).toEqual(['notes.txt'])
    expect(await q('stranger')).toEqual([])
    expect(await q('viewer', '&location=drive')).toEqual([])
    expect(await q('viewer', '&location=' + m.id)).toEqual(['notes.txt'])
    // Search text from an older version never matches.
    fs.edit(lib + '/notes.txt', 'something else')
    await browse(user('admin'), m.item, new URLSearchParams())
    expect(await q('viewer')).toEqual([])
    const all = await list(user('viewer'), new URLSearchParams('q=hello&location=drive'))
    expect(all.items.map((i) => i.name)).toEqual(['hello world.txt'])
  })
})
