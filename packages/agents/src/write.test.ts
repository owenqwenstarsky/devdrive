// The write and share tools end to end: MCP requests through the real handler, against the in-memory
// database, an in-memory host filesystem for mounted folders, and in-memory blobs for My Drive files
// (reads through node:fs, uploads through node:fs/promises).
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
const blobs = vi.hoisted(() => {
  const key = Symbol.for('devdrive.test.blobs')
  const g = globalThis as { [key]?: Map<string, Buffer> }
  return (g[key] ??= new Map<string, Buffer>())
})
vi.mock('node:fs', async (load) => {
  const real = await load<typeof import('node:fs')>()
  const { Readable } = await import('node:stream')
  const createReadStream = (path: string, o?: { start: number; end: number }) =>
    Readable.from([blobs.get(path)!.subarray(o?.start ?? 0, (o?.end ?? Infinity) + 1)])
  return { ...real, default: { ...real, createReadStream }, createReadStream }
})
vi.mock('node:fs/promises', async (load) => {
  const real = await load<typeof import('node:fs/promises')>()
  const fake = {
    mkdir: async () => {},
    open: async (path: string, mode: string) => {
      if (mode === 'w' || !blobs.has(path)) blobs.set(path, Buffer.alloc(0))
      return {
        write: async (data: Buffer, from: number, length: number, at: number) => {
          const cur = blobs.get(path)!
          blobs.set(
            path,
            Buffer.concat([
              cur.subarray(0, at),
              data.subarray(from, from + length),
              cur.subarray(at + length),
            ]),
          )
          return { bytesWritten: length }
        },
        sync: async () => {},
        close: async () => {},
        truncate: async (n: number) => blobs.set(path, blobs.get(path)!.subarray(0, n)),
      }
    },
    link: async (from: string, to: string) => void blobs.set(to, blobs.get(from)!),
    unlink: async (path: string) => void blobs.delete(path),
  }
  return { ...real, ...fake, default: { ...real, ...fake } }
})
import { memory } from '../../database/src/memory'
import { blankSheet } from '../../editors/src/model/defaults'
import type { DocFile, SheetFile } from '../../editors/src/model/v2'
import { WRITE_LIMIT, splitPath } from './tools/write'
import { WRITE_RATE } from './tools/define'
import {
  call,
  doc,
  failure,
  fs,
  make,
  mount,
  native,
  put,
  reset,
  rpc,
  share,
  type Result,
} from './testing'

const WRITE = ['drive.read', 'drive.write']
const ALL = ['drive.read', 'drive.write', 'drive.share']
const write = async (tool: string, args: object, who: 'editor' | 'viewer' | 'admin' = 'editor') => {
  const r = await call(who, tool, args, ALL)
  if (r.isError) throw new Error(r.content[0].text)
  return r.structuredContent
}
const fails = (tool: string, args: object, who: 'editor' | 'viewer' | 'admin' | 'stranger' = 'editor') =>
  failure(who, tool, args, ALL)
const read = async (item: string, who: 'editor' | 'viewer' = 'editor') =>
  (await write('read_file', { item }, who as 'editor')).text as string
const head = async (id: string) => (await memory.db.item.findUnique({ where: { id } })).head as number
const body = async (id: string) => {
  const x = await memory.db.item.findUnique({ where: { id } })
  return (await memory.db.revision.findUnique({ where: { item_number: { item: id, number: x.head } } }))
    .body as string
}

beforeEach(() => {
  reset()
  vi.stubEnv('PUBLIC_URL', 'https://drive.test')
})

describe('discovery and scopes', () => {
  test('write and share tools are listed as changing things, closed-world', async () => {
    const { body } = await rpc('editor', 'tools/list', {})
    const tools = new Map(
      (body.result.tools as { name: string; annotations: Record<string, boolean> }[]).map((t) => [
        t.name,
        t.annotations,
      ]),
    )
    for (const name of [
      'create_folder',
      'write_file',
      'edit_file',
      'create_document',
      'update_document',
      'write_sheet',
      'rename_item',
      'move_item',
      'copy_item',
      'trash_item',
      'restore_item',
      'star_item',
      'set_tags',
      'restore_version',
      'label_version',
      'add_comment',
      'reply_comment',
      'resolve_comment',
      'share_item',
      'unshare_item',
      'create_link',
      'remove_link',
    ])
      expect(tools.get(name), name).toMatchObject({ readOnlyHint: false, openWorldHint: false })
    expect(tools.get('trash_item')).toMatchObject({ destructiveHint: true, idempotentHint: true })
    expect(tools.get('write_file')).toMatchObject({ destructiveHint: false, idempotentHint: false })
    expect(tools.get('get_transfer')).toMatchObject({ readOnlyHint: true })
  })
  test('a write needs drive.write and sharing needs drive.share, keeping held scopes', async () => {
    const w = await rpc(
      'editor',
      'tools/call',
      { name: 'star_item', arguments: { item: 'x' } },
      ['drive.read'],
      'star_item',
    )
    expect(w.status).toBe(403)
    expect(w.headers.get('www-authenticate')).toContain('scope="drive.read drive.write"')
    const s = await rpc(
      'editor',
      'tools/call',
      { name: 'create_link', arguments: { item: 'x' } },
      WRITE,
      'create_link',
    )
    expect(s.status).toBe(403)
    expect(s.headers.get('www-authenticate')).toContain('scope="drive.read drive.write drive.share"')
    // Publish sites is an agent scope too, so stepping up keeps it.
    const p = await rpc(
      'editor',
      'tools/call',
      { name: 'star_item', arguments: { item: 'x' } },
      ['drive.read', 'sites.publish'],
      'star_item',
    )
    expect(p.headers.get('www-authenticate')).toContain('scope="drive.read sites.publish drive.write"')
  })
  test(`at most ${WRITE_RATE} writes a minute per person and agent`, async () => {
    const x = await put('editor', 'a.txt', 'a')
    const star = (client: string) =>
      rpc(
        'editor',
        'tools/call',
        { name: 'star_item', arguments: { item: x.id } },
        ALL,
        'star_item',
        client,
      )
    for (let i = 0; i < WRITE_RATE; i++) expect((await star('one')).body.result.isError).toBeUndefined()
    const limited = (await star('one')).body.result as Result
    expect(JSON.parse(limited.content[0].text!)).toMatchObject({ code: 'rate_limited' })
    // Reads and other agents aren't affected.
    expect((await call('editor', 'get_item', { item: x.id })).isError).toBeUndefined()
    expect((await star('two')).body.result.isError).toBeUndefined()
  })
})

describe('attribution', () => {
  test('changes record the agent, and activity names it', async () => {
    await memory.db.oauthClient.create({ data: { clientId: 'agent', name: 'Claude Code' } })
    const { item } = await write('write_file', { path: '/My Drive/hello.txt', text: 'hi' })
    const rows = await memory.db.change.findMany({ where: { item: item.id } })
    expect(rows.map((r: any) => [r.action, r.via])).toEqual([['upload', 'agent']])
    const activity = (await write('get_activity', { item: item.id })).activity
    expect(activity).toEqual([
      expect.objectContaining({ action: 'upload', by: 'ed', via: 'Claude Code' }),
    ])
  })
  test('an agent that was removed since is still shown as an agent; app changes show none', async () => {
    const x = await put('editor', 'a.txt', 'a')
    await write('rename_item', { item: x.id, name: 'b.txt' })
    await memory.db.change.create({ data: { actor: 'editor', action: 'save', item: x.id } })
    const activity = (await write('get_activity', { item: x.id })).activity
    expect(activity.map((a: any) => [a.action, a.via])).toEqual([
      ['save', undefined],
      ['rename', 'an agent'],
    ])
  })
  test('a background transfer an agent starts records the agent on its changes', async () => {
    const lib = await mount()
    const x = await put('editor', 'a.txt', 'a')
    // Transfers read My Drive blobs through the storage filesystem.
    const rev = await memory.db.revision.findUnique({
      where: { item_number: { item: x.id, number: 1 } },
    })
    fs.file('/data/files/' + rev.key, 'a')
    const { transfer } = await write('copy_item', { item: x.id, destination: '/Mounts/Library' })
    const t = await memory.db.transfer.findUnique({ where: { id: transfer.id } })
    expect(t.via).toBe('agent')
    const { runTransfer } = await import('../../storage/src/crossing')
    while (await runTransfer(t.id));
    expect(await memory.db.transfer.findUnique({ where: { id: t.id } })).toMatchObject({
      state: 'done',
      error: null,
    })
    const copied = await memory.db.item.findFirst({ where: { mount: lib.id, name: 'a.txt' } })
    expect(copied).toBeTruthy()
    const changes = await memory.db.change.findMany({ where: { item: copied.id } })
    expect(changes.length).toBeGreaterThan(0)
    for (const c of changes) expect(c.via).toBe('agent')
  })
})

describe('paths', () => {
  test('splitPath puts bare names in My Drive and needs a name', () => {
    expect(splitPath('a.md')).toEqual({ folder: '/My Drive', name: 'a.md' })
    expect(splitPath('/a.md')).toEqual({ folder: '/My Drive', name: 'a.md' })
    expect(splitPath('/My Drive/x/a.md/')).toEqual({ folder: '/My Drive/x', name: 'a.md' })
    expect(() => splitPath('/')).toThrow('name')
  })
})

describe('write_file', () => {
  test('creates a file from text, readable at once, as version 1', async () => {
    const r = await write('write_file', {
      path: '/My Drive/notes/todo.md',
      text: '- one\n',
      parents: true,
    })
    expect(r).toMatchObject({
      created: true,
      item: { path: '/My Drive/notes/todo.md', version: 1, size: 6 },
    })
    expect(await read(r.item.id)).toBe('- one')
    expect((await write('get_item', { item: '/My Drive/notes' })).kind).toBe('folder')
  })
  test('replaces content as a new version, keeping the old one, guarded by expected_head', async () => {
    const x = await put('editor', 'a.txt', 'first')
    const stale = await fails('write_file', { path: x.id, text: 'x', expected_head: 0 })
    expect(stale).toMatchObject({ code: 'stale_head', details: { head: 1, base: 0 } })
    const r = await write('write_file', { path: '/My Drive/a.txt', text: 'second', expected_head: 1 })
    expect(r).toMatchObject({ created: false, item: { id: x.id, version: 2 } })
    expect(await read(x.id)).toBe('second')
    expect((await write('read_file', { item: x.id, version: 1 })).text).toBe('first')
    const kept = await fails('write_file', { path: '/My Drive/a.txt', text: 'x', if_exists: 'fail' })
    expect(kept).toMatchObject({ code: 'conflict', details: { id: x.id, version: 2 } })
  })
  test('base64 for binary content; content must be given exactly once and fit', async () => {
    const r = await write('write_file', {
      path: 'bin.dat',
      base64: Buffer.from([0, 1, 2, 255]).toString('base64'),
    })
    expect(r.item.size).toBe(4)
    expect((await fails('write_file', { path: 'x', base64: '!!!' })).error).toContain('base64')
    expect((await fails('write_file', { path: 'x', text: 'a', base64: 'YQ==' })).error).toContain(
      'either',
    )
    expect((await fails('write_file', { path: 'x' })).error).toContain('either')
    const big = await fails('write_file', { path: 'big.txt', text: 'x'.repeat(WRITE_LIMIT + 1) })
    expect(big).toMatchObject({ code: 'too_large', hint: expect.stringContaining('desktop') })
  })
  test('refuses folders, Docs, trashed files, missing places and people without edit access', async () => {
    const reports = await make('editor', 'Reports', 'folder')
    await native('editor', 'Plan', doc('x'))
    const old = await put('editor', 'old.txt', 'x')
    await memory.db.item.update({ where: { id: old.id }, data: { trashed: new Date() } })
    expect((await fails('write_file', { path: '/My Drive/Reports', text: 'x' })).error).toContain(
      'folder',
    )
    expect((await fails('write_file', { path: '/My Drive/Plan', text: 'x' })).error).toContain(
      'update_document',
    )
    expect((await fails('write_file', { path: old.id, text: 'x' })).code).toBe('conflict')
    expect((await fails('write_file', { path: '/My Drive/nope/a.txt', text: 'x' })).code).toBe(
      'unavailable',
    )
    expect(
      (await fails('write_file', { path: '/My Drive/new.txt', text: 'x', expected_head: 3 })).code,
    ).toBe('unavailable')
    expect((await fails('write_file', { path: '/Mounts/a.txt', text: 'x' })).error).toContain('My Drive')
    expect((await fails('write_file', { path: '/Shared with me', text: 'x' })).error).toContain(
      'inside a folder',
    )
    await share(reports.id, 'viewer')
    const inside = await put('editor', 'in.txt', 'x', reports.id)
    expect(
      (await fails('write_file', { path: '/Shared with me/Reports/new.txt', text: 'x' }, 'viewer')).code,
    ).toBe('forbidden')
    expect((await fails('write_file', { path: inside.id, text: 'x' }, 'viewer')).code).toBe('forbidden')
    expect((await fails('write_file', { path: randomUUID(), text: 'x', parents: true })).code).toBe(
      'unavailable',
    )
  })
  test('a folder id can start the path', async () => {
    const reports = await make('editor', 'Reports', 'folder')
    const r = await write('write_file', { path: reports.id + '/q3.md', text: '# Q3' })
    expect(r.item.path).toBe('/My Drive/Reports/q3.md')
    const deep = await write('write_file', { path: reports.id + '/a/b.md', text: 'b', parents: true })
    expect(deep.item.path).toBe('/My Drive/Reports/a/b.md')
  })
  test('in a mounted folder: new files land on the host, and replaced content is kept', async () => {
    await mount()
    const r = await write('write_file', { path: '/Mounts/Library/new.txt', text: 'on disk' })
    expect(r.item).toMatchObject({ path: '/Mounts/Library/new.txt', mount: 'Library' })
    expect(fs.text('/mounts/media/library/new.txt')).toBe('on disk')
    const notes = await write('get_item', { item: '/Mounts/Library/notes.txt' })
    await write('write_file', {
      path: '/Mounts/Library/notes.txt',
      text: 'changed',
      expected_head: notes.version,
    })
    expect(fs.text('/mounts/media/library/notes.txt')).toBe('changed')
    expect(await read(notes.id)).toBe('changed')
    const versions = (await write('list_versions', { item: notes.id })).versions
    expect(versions.length).toBe(2)
    expect(
      (await fails('write_file', { path: '/Mounts/Library/x.txt', text: 'x' }, 'viewer')).code,
    ).toBe('forbidden')
  })
})

describe('edit_file', () => {
  test('exact replacements, applied in order, with a diff', async () => {
    const x = await put('editor', 'a.md', 'alpha\nbeta\ngamma\n')
    const r = await write('edit_file', {
      item: x.id,
      expected_head: 1,
      edits: [
        { old: 'beta', new: 'BETA' },
        { old: 'BETA\ngamma', new: 'BETA\nGAMMA' },
      ],
    })
    expect(r).toMatchObject({ changed: true, replacements: 2, item: { version: 2 } })
    expect(r.diff).toContain('-beta')
    expect(r.diff).toContain('+GAMMA')
    expect(await read(x.id)).toBe('alpha\nBETA\nGAMMA')
  })
  test('all or nothing: a missing or repeated match changes nothing', async () => {
    const x = await put('editor', 'a.md', 'a a b')
    const missing = await fails('edit_file', {
      item: x.id,
      edits: [
        { old: 'b', new: 'c' },
        { old: 'zzz', new: 'y' },
      ],
    })
    expect(missing).toMatchObject({ code: 'invalid', details: { edit: 2 } })
    const twice = await fails('edit_file', { item: x.id, edits: [{ old: 'a', new: 'c' }] })
    expect(twice).toMatchObject({ details: { edit: 1, count: 2 } })
    expect(await head(x.id)).toBe(1)
    const all = await write('edit_file', {
      item: x.id,
      edits: [{ old: 'a', new: 'c', replace_all: true }],
    })
    expect(all.replacements).toBe(2)
    expect(await read(x.id)).toBe('c c b')
    const same = await write('edit_file', { item: x.id, edits: [{ old: 'b', new: 'b' }] })
    expect(same).toMatchObject({ changed: false, item: { version: 2 } })
  })
  test('keeps a byte-order mark; refuses binary, native, trashed, stale and read-only files', async () => {
    const bom = await put(
      'editor',
      'bom.txt',
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hi')]),
    )
    await write('edit_file', { item: bom.id, edits: [{ old: 'hi', new: 'yo' }] })
    const stored = await memory.db.revision.findUnique({
      where: { item_number: { item: bom.id, number: 2 } },
    })
    expect([...blobs.get('/data/files/' + stored.key)!]).toEqual([0xef, 0xbb, 0xbf, 0x79, 0x6f])
    const bin = await put('editor', 'b.bin', Buffer.from([0, 1]))
    expect(
      (await fails('edit_file', { item: bin.id, edits: [{ old: 'a', new: 'b' }] })).error,
    ).toContain('text')
    const plan = await native('editor', 'Plan', doc('x'))
    expect(
      (await fails('edit_file', { item: plan.id, edits: [{ old: 'a', new: 'b' }] })).error,
    ).toContain('update_document')
    const folder = await make('editor', 'F', 'folder')
    expect((await fails('edit_file', { item: folder.id, edits: [{ old: 'a', new: 'b' }] })).error).toBe(
      'Not a file',
    )
    const x = await put('editor', 'a.txt', 'a')
    expect(
      (await fails('edit_file', { item: x.id, expected_head: 5, edits: [{ old: 'a', new: 'b' }] })).code,
    ).toBe('stale_head')
    await share(x.id, 'viewer')
    expect(
      (await fails('edit_file', { item: x.id, edits: [{ old: 'a', new: 'b' }] }, 'viewer')).code,
    ).toBe('forbidden')
    await memory.db.item.update({ where: { id: x.id }, data: { trashed: new Date() } })
    expect((await fails('edit_file', { item: x.id, edits: [{ old: 'a', new: 'b' }] })).code).toBe(
      'conflict',
    )
  })
  test('files larger than a write are refused', async () => {
    const x = await put('editor', 'big.txt', Buffer.alloc(WRITE_LIMIT + 1, 97))
    expect((await fails('edit_file', { item: x.id, edits: [{ old: 'a', new: 'b' }] })).code).toBe(
      'too_large',
    )
    const edge = await put('editor', 'edge.txt', Buffer.alloc(WRITE_LIMIT, 97))
    const grown = await fails('edit_file', {
      item: edge.id,
      edits: [{ old: 'a', new: 'aa', replace_all: true }],
    })
    expect(grown.code).toBe('too_large')
  })
})

describe('create_folder', () => {
  test('creates folders, with parents, and returns an existing one unchanged', async () => {
    const r = await write('create_folder', { path: '/My Drive/a/b/c', parents: true })
    expect(r).toMatchObject({ created: true, item: { path: '/My Drive/a/b/c', kind: 'folder' } })
    expect(await write('create_folder', { path: '/My Drive/a/b' })).toMatchObject({ created: false })
    expect(await write('create_folder', { path: r.item.id })).toMatchObject({ created: false })
    expect((await fails('create_folder', { path: '/My Drive/x/y' })).code).toBe('unavailable')
    await put('editor', 'file.txt', 'x')
    expect((await fails('create_folder', { path: '/My Drive/file.txt' })).code).toBe('conflict')
    expect((await fails('create_folder', { path: '/My Drive/file.txt/sub' })).error).toContain(
      'not a folder',
    )
    expect((await fails('create_folder', { path: '/Mounts/new' })).error).toContain('My Drive')
  })
  test('in a mounted folder, and not in a trashed folder', async () => {
    await mount()
    const r = await write('create_folder', { path: '/Mounts/Library/new/inner', parents: true })
    expect(r.item.path).toBe('/Mounts/Library/new/inner')
    expect(fs.exists('/mounts/media/library/new/inner')).toBe(true)
    const t = await make('editor', 'T', 'folder')
    await memory.db.item.update({ where: { id: t.id }, data: { trashed: new Date() } })
    expect((await fails('create_folder', { path: t.id + '/x' })).error).toContain('trash')
  })
})

describe('create_document', () => {
  test('a Doc from Markdown reads back as the same Markdown, with block ids', async () => {
    const md = '# Title\n\nSome **bold** text.\n\n- one\n- two'
    const r = await write('create_document', {
      path: '/My Drive/Plan',
      kind: 'doc',
      markdown: md,
      tab: 'Notes',
    })
    expect(r).toMatchObject({ item: { kind: 'doc', version: 1, path: '/My Drive/Plan' }, losses: [] })
    expect(await read(r.item.id)).toBe(md)
    const file = JSON.parse(await body(r.item.id)) as DocFile
    expect(file.tabs[0].title).toBe('Notes')
    const ids: string[] = []
    const walk = (n: any) => {
      if (n.attrs?.id) ids.push(n.attrs.id)
      n.content?.forEach(walk)
    }
    walk(file.tabs[0].doc)
    expect(ids.length).toBeGreaterThan(4)
    expect(new Set(ids).size).toBe(ids.length)
  })
  test('reports what Markdown loses', async () => {
    const r = await write('create_document', {
      path: 'Pics',
      kind: 'doc',
      markdown: 'Look ![cat](cat.png)\n\n<div>x</div>',
    })
    expect(r.losses).toEqual([
      expect.stringContaining('Raw HTML'),
      'Images can’t be added from Markdown; their descriptions are kept as text',
    ])
    expect(await read(r.item.id)).toContain('Look cat')
  })
  test('a Sheet from CSV, and blank Slides', async () => {
    const r = await write('create_document', {
      path: 'Budget',
      kind: 'sheet',
      csv: 'a,b\n1,=2+3\n007,x',
      tab: 'Data',
    })
    expect(r.losses).toEqual([expect.stringContaining('formula')])
    const cells = await write('read_sheet', { item: r.item.id })
    expect(cells).toMatchObject({
      tab: 'Data',
      rows: [
        ['a', 'b'],
        [1, '=2+3'],
        ['007', 'x'],
      ],
    })
    const s = await write('create_document', { path: 'Deck', kind: 'slides' })
    expect(s.item).toMatchObject({ kind: 'slides', version: 1 })
    expect(await read(s.item.id)).toContain('Slide 1')
    const empty = await write('create_document', { path: 'Empty', kind: 'sheet' })
    expect((await write('read_sheet', { item: empty.item.id })).rows).toEqual([])
  })
  test('refuses content for the wrong kind, an existing name and bad input', async () => {
    expect(
      (await fails('create_document', { path: 'x', kind: 'sheet', markdown: '#' })).error,
    ).toContain('Docs')
    expect((await fails('create_document', { path: 'x', kind: 'doc', csv: 'a' })).error).toContain(
      'Sheets',
    )
    expect(
      (await fails('create_document', { path: 'x', kind: 'sheet', csv: 'a', tab: 'a/b' })).code,
    ).toBe('invalid')
    await native('editor', 'Plan', doc('x'))
    expect(await fails('create_document', { path: 'Plan', kind: 'doc' })).toMatchObject({
      code: 'conflict',
      details: { kind: 'doc' },
    })
  })
  test('a failed first save leaves nothing behind', async () => {
    const huge = '|a|\n|-|\n' + '|x|\n'.repeat(1)
    // Force the save to fail after the item exists: the owner has no room left.
    await memory.db.instance.update({ where: { id: 1 }, data: { quota: 1 } })
    const f = await fails('create_document', { path: 'Q', kind: 'doc', markdown: huge })
    expect(f.code).toBe('quota')
    const left = await memory.db.item.findFirst({ where: { name: 'Q' } })
    expect(left.trashed).toBeTruthy()
  })
  test('in a mounted folder, as a .devdoc file on the host', async () => {
    await mount()
    const r = await write('create_document', {
      path: '/Mounts/Library/Notes',
      kind: 'doc',
      markdown: 'On *disk*',
    })
    expect(r.item.name).toBe('Notes.devdoc')
    const onDisk = JSON.parse(fs.text('/mounts/media/library/Notes.devdoc')) as DocFile
    expect(JSON.stringify(onDisk.tabs[0].doc)).toContain('disk')
    expect(await read(r.item.id)).toBe('On *disk*')
    expect((await fails('create_document', { path: '/Mounts/Library/Notes', kind: 'doc' })).code).toBe(
      'conflict',
    )
  })
})

describe('update_document', () => {
  test('replaces or appends to a tab as a new version', async () => {
    const plan = await native('editor', 'Plan', doc('Old text'))
    const r = await write('update_document', { item: plan.id, markdown: '## New', expected_head: 1 })
    expect(r).toMatchObject({ item: { version: 2 }, losses: [] })
    expect(await read(plan.id)).toBe('## New')
    await write('update_document', { item: plan.id, markdown: 'More', mode: 'append' })
    expect(await read(plan.id)).toBe('## New\n\nMore')
    expect((await write('read_file', { item: plan.id, version: 1 })).text).toBe('Old text')
  })
  test('appending to an empty tab replaces its blank line; tabs by id or title', async () => {
    const file = doc('First')
    file.tabs.push({
      id: 'tab2',
      title: 'Second',
      doc: { type: 'doc', content: [{ type: 'paragraph' }] },
    })
    const plan = await native('editor', 'Plan', file)
    await write('update_document', { item: plan.id, markdown: 'Hello', mode: 'append', tab: 'Second' })
    const saved = JSON.parse(await body(plan.id)) as DocFile
    expect(saved.tabs[1].doc.content).toHaveLength(1)
    await write('update_document', { item: plan.id, markdown: 'Again', tab: 'tab2' })
    expect(await write('read_file', { item: plan.id, tab: 'tab2' })).toMatchObject({
      text: expect.stringContaining('Again'),
    })
    expect(await fails('update_document', { item: plan.id, markdown: 'x', tab: 'Nope' })).toMatchObject({
      code: 'unavailable',
      details: {
        tabs: [
          { id: file.tabs[0].id, title: 'Tab 1' },
          { id: 'tab2', title: 'Second' },
        ],
      },
    })
  })
  test('lists comments that lose their place and discarded suggestions', async () => {
    const file = doc('Text')
    const plan = await native('editor', 'Plan', file)
    const target = {
      v: 1,
      kind: 'doc',
      tab: file.tabs[0].id,
      from: {},
      to: {},
      quote: 'Text',
      prefix: '',
      suffix: '',
    }
    await memory.db.comment.create({
      data: { item: plan.id, anchor: 'Text', author: 'ed', text: 'a', target },
    })
    await memory.db.comment.create({
      data: { item: plan.id, anchor: 'Text', author: 'ed', text: 'b', target, resolved: new Date() },
    })
    const r = await write('update_document', { item: plan.id, markdown: 'New' })
    expect(r.losses).toEqual(['1 comment loses its place in the text'])
  })
  test('refuses live files, other kinds, stale heads, viewers and unreadable Markdown', async () => {
    const plan = await native('editor', 'Plan', doc('x'))
    expect(
      (await fails('update_document', { item: plan.id, markdown: 'x', expected_head: 0 })).code,
    ).toBe('stale_head')
    await share(plan.id, 'viewer')
    expect((await fails('update_document', { item: plan.id, markdown: 'x' }, 'viewer')).code).toBe(
      'forbidden',
    )
    await memory.db.item.update({ where: { id: plan.id }, data: { live: true } })
    expect((await fails('update_document', { item: plan.id, markdown: 'x' })).error).toContain('live')
    const sheet = await native('editor', 'S', blankSheet())
    expect((await fails('update_document', { item: sheet.id, markdown: 'x' })).error).toContain(
      'not a Doc',
    )
    const t = await native('editor', 'T', doc('x'))
    await memory.db.item.update({ where: { id: t.id }, data: { trashed: new Date() } })
    expect((await fails('update_document', { item: t.id, markdown: 'x' })).code).toBe('conflict')
  })
  test('a mounted Doc is saved to the host', async () => {
    await mount()
    fs.file('/mounts/media/library/Plan.devdoc', JSON.stringify(doc('On disk')))
    const r = await write('update_document', {
      item: '/Mounts/Library/Plan.devdoc',
      markdown: 'Rewritten',
    })
    expect(r.item.version).toBeGreaterThan(1)
    expect(fs.text('/mounts/media/library/Plan.devdoc')).toContain('Rewritten')
  })
})

describe('write_sheet', () => {
  test('writes values and formulas and returns computed values', async () => {
    const s = await native('editor', 'Budget', blankSheet())
    const r = await write('write_sheet', {
      item: s.id,
      start: 'B2',
      values: [
        ['Total', '=C3*2'],
        [true, 21],
        [null, 'x'],
      ],
      expected_head: 1,
    })
    expect(r).toMatchObject({ range: "'Sheet 1'!B2:C4", changed: 5, item: { version: 2 } })
    expect(r.values).toEqual([
      ['Total', 42],
      [true, 21],
      [null, 'x'],
    ])
    const f = await write('read_sheet', { item: s.id, range: 'C2', mode: 'formulas' })
    expect(f.rows).toEqual([['=C3*2']])
  })
  test('literal text, new tabs, growing past the grid, and no version for no change', async () => {
    const s = await native('editor', 'Budget', blankSheet())
    await write('write_sheet', { item: s.id, values: [['=1+1']], literal: true })
    expect((await write('read_sheet', { item: s.id, range: 'A1' })).rows).toEqual([['=1+1']])
    const t = await write('write_sheet', {
      item: s.id,
      add_tab: 'Extra',
      start: 'AA1001',
      values: [[1, 2]],
    })
    expect(t.range).toBe('Extra!AA1001:AB1001')
    const file = JSON.parse(await body(s.id)) as SheetFile
    expect(file.tabs.map((x) => x.name)).toEqual(['Sheet 1', 'Extra'])
    expect(file.tabs[1].rows.length).toBe(1001)
    const v = await head(s.id)
    const same = await write('write_sheet', {
      item: s.id,
      tab: 'extra',
      start: 'AA1001',
      values: [[1, 2]],
    })
    expect(same.changed).toBe(0)
    expect(await head(s.id)).toBe(v)
    await write('write_sheet', { item: s.id, start: 'Extra!A1', values: [['via start']] })
    expect((await write('read_sheet', { item: s.id, range: 'Extra!A1' })).rows).toEqual([['via start']])
  })
  test('refuses bad starts, tabs and sizes', async () => {
    const s = await native('editor', 'Budget', blankSheet())
    const bad = (args: object) => fails('write_sheet', { item: s.id, values: [[1]], ...args })
    expect((await bad({ start: 'A1:B2' })).error).toContain('one cell')
    expect((await bad({ start: 'nope' })).error).toContain('one cell')
    expect((await bad({ tab: 'Missing' })).details).toEqual({ tabs: ['Sheet 1'] })
    expect((await bad({ add_tab: 'Sheet 1' })).code).toBe('conflict')
    expect((await bad({ add_tab: 'a:b' })).code).toBe('invalid')
    expect((await bad({ add_tab: 'New', tab: 'Sheet 1' })).error).toContain('new tab')
    expect((await bad({ start: 'ZZZ1', values: [[1, 2]] })).error).toContain('largest')
    expect((await bad({ start: 'A200000', values: [[1], [2]] })).error).toContain('largest')
    expect((await fails('write_sheet', { item: s.id, values: [[]] })).error).toContain('at least one')
    const rows = Array.from({ length: 101 }, () => Array(100).fill(1))
    expect((await fails('write_sheet', { item: s.id, values: rows })).error).toContain('at most')
  })
})

describe('organizing', () => {
  test('rename, move within My Drive and to its top, trash and restore, star and tags', async () => {
    const a = await make('editor', 'A', 'folder')
    const x = await put('editor', 'x.txt', 'x')
    expect((await write('rename_item', { item: x.id, name: 'y.txt' })).item.name).toBe('y.txt')
    expect((await write('move_item', { item: x.id, destination: '/My Drive/A' })).item.path).toBe(
      '/My Drive/A/y.txt',
    )
    expect((await write('move_item', { item: x.id, destination: '/My Drive' })).item.path).toBe(
      '/My Drive/y.txt',
    )
    expect((await fails('move_item', { item: x.id, destination: '/Mounts' })).error).toContain(
      'My Drive',
    )
    expect((await fails('move_item', { item: a.id, destination: x.id })).error).toContain('not a folder')
    expect((await write('trash_item', { item: x.id })).item.trashed).toBeTruthy()
    expect((await write('restore_item', { item: x.id })).item.trashed).toBeNull()
    expect((await write('star_item', { item: x.id })).item.starred).toBe(true)
    expect((await write('star_item', { item: x.id, starred: false })).item.starred).toBe(false)
    expect((await write('set_tags', { item: x.id, tags: ['q3', 'draft'] })).item.tags).toEqual([
      'q3',
      'draft',
    ])
    const comma = await call('editor', 'set_tags', { item: x.id, tags: ['a,b'] }, ALL)
    expect(comma).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining('commas') }],
    })
  })
  test('copy next to the original or into another My Drive folder; folders can’t be copied here', async () => {
    const a = await make('editor', 'A', 'folder')
    const x = await put('editor', 'x.txt', 'x')
    expect((await write('copy_item', { item: x.id })).item.path).toBe('/My Drive/Copy of x.txt')
    const there = await write('copy_item', { item: x.id, destination: a.id, name: 'z.txt' })
    expect(there.item.path).toBe('/My Drive/A/z.txt')
    expect(await read(there.item.id)).toBe('x')
    expect((await fails('copy_item', { item: a.id })).error).toContain('Folders')
  })
  test('a copy that can’t be moved into the destination is trashed again', async () => {
    const theirs = await make('admin', 'Theirs', 'folder')
    await share(theirs.id, 'editor', true)
    const x = await put('editor', 'x.txt', 'x')
    // Moving needs full access to the destination; edit access isn't enough.
    expect((await fails('copy_item', { item: x.id, destination: theirs.id })).code).toBe('unavailable')
    const copy = await memory.db.item.findFirst({ where: { name: 'Copy of x.txt' } })
    expect(copy.trashed).toBeTruthy()
  })
  test('mounted folders: move and copy within, background transfers across', async () => {
    const lib = await mount()
    const notes = await write('get_item', { item: '/Mounts/Library/notes.txt' })
    const moved = await write('move_item', { item: notes.id, destination: '/Mounts/Library/photos' })
    expect(moved.item.path).toBe('/Mounts/Library/photos/notes.txt')
    expect(fs.exists('/mounts/media/library/photos/notes.txt')).toBe(true)
    const copy = await write('copy_item', { item: moved.item.id, name: 'again.txt' })
    expect(copy.item.path).toBe('/Mounts/Library/photos/again.txt')
    const across = await write('copy_item', { item: copy.item.id, destination: '/Mounts/Library' })
    expect(across.transfer).toMatchObject({ kind: 'copy', state: 'planning', files: 1 })
    const out = await write('move_item', { item: copy.item.id, destination: '/My Drive' })
    expect(out.transfer).toMatchObject({ kind: 'move', destination: null })
    expect((await write('get_transfer', { id: out.transfer.id })).transfer.id).toBe(out.transfer.id)
    expect((await fails('get_transfer', { id: randomUUID() })).code).toBe('unavailable')
    expect(
      (await fails('copy_item', { item: copy.item.id, destination: '/My Drive', name: 'n' })).error,
    ).toContain('same folder')
    expect(lib.id).toBeTruthy()
  })
})

describe('versions and comments', () => {
  test('restore and name versions', async () => {
    const x = await put('editor', 'a.txt', 'one')
    await write('write_file', { path: x.id, text: 'two' })
    expect((await fails('restore_version', { item: x.id, version: 2 })).error).toContain('already')
    expect((await fails('restore_version', { item: x.id, version: 1, expected_head: 1 })).code).toBe(
      'stale_head',
    )
    const r = await write('restore_version', { item: x.id, version: 1, expected_head: 2 })
    expect(r.item.version).toBe(3)
    expect(await read(x.id)).toBe('one')
    expect(await write('label_version', { item: x.id, version: 1, label: 'First' })).toEqual({
      version: 1,
      label: 'First',
    })
    const live = await native('editor', 'L', doc('x'))
    await memory.db.item.update({ where: { id: live.id }, data: { live: true } })
    expect((await fails('restore_version', { item: live.id, version: 1 })).error).toContain('live')
  })
  test('add, reply to and resolve comments', async () => {
    const x = await put('editor', 'a.txt', 'one')
    const c = (await write('add_comment', { item: x.id, text: 'Looks good' })).comment
    expect(c).toMatchObject({ author: 'ed', text: 'Looks good', thread: null, resolved: null })
    const reply = (await write('reply_comment', { item: x.id, comment: c.id, text: 'Thanks' })).comment
    expect(reply.thread).toBe(c.id)
    const done = (await write('resolve_comment', { item: x.id, comment: reply.id })).comment
    expect(done).toMatchObject({ id: c.id, resolved: expect.any(String) })
    expect(
      (await write('resolve_comment', { item: x.id, comment: c.id, resolved: false })).comment.resolved,
    ).toBeNull()
    const threads = await write('list_comments', { item: x.id })
    expect(JSON.stringify(threads)).toContain('Thanks')
  })
})

describe('sharing', () => {
  test('share by email with a role, change it, and stop sharing', async () => {
    const x = await put('editor', 'a.txt', 'one')
    const r = await write('share_item', { item: x.id, email: 'Vi@Example.com', role: 'comment' })
    expect(r).toMatchObject({ email: 'vi@example.com', role: 'comment' })
    const grant = () =>
      memory.db.grant.findUnique({ where: { item_user: { item: x.id, user: 'viewer' } } })
    expect(await grant()).toMatchObject({ edit: false, comment: true })
    await write('share_item', { item: x.id, email: 'vi@example.com', role: 'edit' })
    expect(await grant()).toMatchObject({ edit: true, comment: true })
    await write('share_item', { item: x.id, email: 'vi@example.com', role: 'view' })
    expect(await grant()).toMatchObject({ edit: false, comment: false })
    await write('unshare_item', { item: x.id, email: 'vi@example.com' })
    expect(await grant()).toBeNull()
    expect(
      (await fails('share_item', { item: x.id, email: 'nobody@example.com', role: 'view' })).error,
    ).toContain('No account')
    await share(x.id, 'viewer', true)
    expect(
      (await fails('share_item', { item: x.id, email: 'admin@example.com', role: 'view' }, 'viewer'))
        .code,
    ).toBe('forbidden')
  })
  test('public links: created for a day on the server’s address, and removed', async () => {
    const x = await put('editor', 'a.txt', 'one')
    const r = await write('create_link', { item: x.id })
    expect(r.url).toMatch(/^https:\/\/drive\.test\/api\/v1\/public\/[\w-]+$/)
    expect(r.version).toBe(1)
    expect(new Date(r.expires).getTime()).toBeGreaterThan(Date.now() + 23 * 3600000)
    expect(await memory.db.shareLink.findMany({ where: { item: x.id } })).toHaveLength(1)
    await write('remove_link', { item: x.id })
    expect(await memory.db.shareLink.findMany({ where: { item: x.id } })).toHaveLength(0)
    const plan = await native('editor', 'Plan', doc('x'))
    expect((await fails('create_link', { item: plan.id })).code).toBeDefined()
  })
  test('mounted items aren’t shared per item', async () => {
    await mount()
    const f = await fails(
      'share_item',
      { item: '/Mounts/Library/notes.txt', email: 'vi@example.com', role: 'view' },
      'admin',
    )
    expect(f.error).toBeTruthy()
  })
})

test('every result is closed over the person: strangers can’t change what they can’t open', async () => {
  const x = await put('editor', 'a.txt', 'one')
  const missing = await fails('rename_item', { item: randomUUID(), name: 'n' }, 'stranger')
  const hidden = await fails('rename_item', { item: x.id, name: 'n' }, 'stranger')
  expect(hidden).toEqual(missing)
  expect(hidden.code).toBe('unavailable')
})
