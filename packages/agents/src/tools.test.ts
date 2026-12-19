// The read tools end to end: MCP requests through the real handler, against the in-memory database,
// an in-memory host filesystem for mounted folders, and in-memory blobs for My Drive files.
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
const zipNames = vi.hoisted(() => ({ list: [] as string[] }))
vi.mock('node:fs', async (load) => {
  const real = await load<typeof import('node:fs')>()
  const { Readable } = await import('node:stream')
  const createReadStream = (path: string, o?: { start: number; end: number }) =>
    Readable.from([blobs.get(path)!.subarray(o?.start ?? 0, (o?.end ?? Infinity) + 1)])
  return { ...real, default: { ...real, createReadStream }, createReadStream }
})
vi.mock('yauzl', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    open: (_path: string, _o: unknown, done: (e: Error | null, z?: unknown) => void) => {
      let i = 0
      const z = Object.assign(new EventEmitter(), {
        readEntry() {
          const n = i++
          queueMicrotask(() =>
            n < zipNames.list.length ? z.emit('entry', { fileName: zipNames.list[n] }) : z.emit('end'),
          )
        },
        close() {},
      })
      done(null, z)
    },
  }
})
import { memory } from '../../database/src/memory'
import { user, type Who } from '../../storage/src/fixture'
import { blankSheet, blankSlides } from '../../editors/src/model/defaults'
import { agentOf, INSTRUCTIONS, mcpHandler } from './server'
import { IMAGE_LIMIT, TEXT_LIMIT } from './content'
import {
  call,
  data,
  doc,
  drive,
  failure,
  fs,
  make,
  mount,
  native,
  para,
  put,
  reset,
  rpc,
  save,
  share,
  version,
} from './testing'

beforeEach(() => {
  reset()
  zipNames.list = []
})

/* ───────────── Tests ───────────── */

describe('discovery', () => {
  test('every read tool is listed, read-only and closed-world, with the server’s instructions', async () => {
    // With Videos off; videos.test.ts covers its tools and paragraph.
    await memory.db.instance.update({ where: { id: 1 }, data: { youtube: false } })
    const { body } = await rpc('editor', 'tools/list', {})
    const all = body.result.tools as { name: string; annotations: Record<string, boolean> }[]
    // Write and share tools are listed too (write.test.ts); they're not read-only.
    const tools = all.filter((t) => t.annotations.readOnlyHint)
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        'browse_repository',
        'diff_repository',
        'diff_versions',
        'get_activity',
        'get_item',
        'get_transfer',
        'list_comments',
        'list_folder',
        'list_items',
        'list_versions',
        'read_commit',
        'read_file',
        'read_sheet',
        'repository_history',
        'search',
        'whoami',
      ].sort(),
    )
    for (const t of tools)
      expect(t.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      })
    const discover = await rpc('editor', 'server/discover', {})
    expect(discover.body.result.instructions).toBe(INSTRUCTIONS)
    expect((await rpc('editor', 'resources/templates/list', {})).body.result.resourceTemplates).toEqual([
      expect.objectContaining({ uriTemplate: 'devdrive://item/{id}', name: 'item' }),
    ])
  })
  test('a token without drive.read is asked to step up, keeping the scopes it has', async () => {
    const r = await rpc(
      'editor',
      'tools/call',
      { name: 'whoami', arguments: {} },
      ['drive.write'],
      'whoami',
    )
    expect(r.status).toBe(403)
    expect(r.headers.get('www-authenticate')).toContain('scope="drive.write drive.read"')
  })
  test('2025-era clients are served statelessly, as the same person', async () => {
    await put('editor', 'a.txt', 'legacy hello')
    const agent = {
      user: user('editor'),
      clientId: 'agent',
      scopes: ['drive.read'],
      expiresAt: new Date(Date.now() + 3600000),
    }
    const send = (body: object) =>
      mcpHandler().fetch(
        new Request('https://drive.test/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-protocol-version': '2025-06-18',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
        }),
        {
          authInfo: {
            token: 't',
            clientId: 'agent',
            scopes: ['drive.read'],
            expiresAt: Math.floor(Date.now() / 1000) + 3600,
            extra: { agent },
          },
        },
      )
    const init = await send({
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'old', version: '1' },
      },
    })
    expect(init.status).toBe(200)
    expect(await init.text()).toContain('"instructions"')
    const r = await send({
      method: 'tools/call',
      params: { name: 'read_file', arguments: { item: '/My Drive/a.txt' } },
    })
    expect(await r.text()).toContain('legacy hello')
  })
  test('requests without an agent are refused', () => {
    expect(() => agentOf(undefined)).toThrow('Unauthenticated')
    expect(() => agentOf({ token: 't', clientId: 'c', scopes: [] })).toThrow('Unauthenticated')
  })
})

test('whoami describes the account, connection, storage and mounts', async () => {
  await mount()
  await memory.db.oauthClient.create({ data: { clientId: 'agent', name: 'Claude Code' } })
  await put('editor', 'a.txt', 'abc')
  expect(await data('editor', 'whoami')).toEqual({
    user: { handle: 'ed', email: 'ed@example.com', admin: false },
    scopes: ['drive.read'],
    client: 'Claude Code',
    instance: 'DevDrive',
    storage: { used: 3, limit: null },
    roots: ['/My Drive', '/Shared with me', '/Mounts'],
    mounts: [
      {
        name: 'Library',
        path: '/Mounts/Library',
        id: expect.any(String),
        access: 'edit',
        writable: true,
        available: true,
      },
    ],
  })
  memory.tables.oauthClient.length = 0
  await memory.db.instance.update({ where: { id: 1 }, data: { quota: 100n } })
  expect(await data('admin', 'whoami')).toMatchObject({
    client: 'agent',
    storage: { limit: 100 },
    mounts: [{ access: 'full' }],
  })
})

describe('list_folder and paths', () => {
  test('lists My Drive by default, folders first, and the roots at "/"', async () => {
    const { reports } = await drive()
    const root = await data('editor', 'list_folder')
    expect(root.folder).toEqual({ path: '/My Drive' })
    expect(root.items.map((x: any) => x.path)).toEqual([
      '/My Drive/Reports',
      '/My Drive/Budget',
      '/My Drive/data.bin',
      '/My Drive/Deck',
      '/My Drive/photo.png',
    ])
    expect(root.items[0]).toEqual({
      id: reports.id,
      name: 'Reports',
      kind: 'folder',
      path: '/My Drive/Reports',
      size: 0,
      version: 0,
      updated: expect.any(String),
      tags: [],
      starred: false,
      trashed: null,
      live: false,
      access: 'full',
    })
    expect((await data('editor', 'list_folder', { folder: '/' })).items.map((x: any) => x.path)).toEqual(
      ['/My Drive', '/Shared with me', '/Mounts'],
    )
  })
  test('folders by path or id, with paging', async () => {
    const { reports } = await drive()
    const first = await data('editor', 'list_folder', { folder: '/My Drive/Reports', limit: 1 })
    expect(first).toMatchObject({
      folder: { id: reports.id, path: '/My Drive/Reports' },
      total: 2,
      next_cursor: '1',
    })
    expect(first.items.map((x: any) => x.name)).toEqual(['notes.md'])
    const next = await data('editor', 'list_folder', { folder: reports.id, cursor: '1' })
    expect(next.items.map((x: any) => x.path)).toEqual(['/My Drive/Reports/Plan'])
    expect(next.next_cursor).toBeNull()
  })
  test('items shared with someone appear under Shared with me, from the top shared item', async () => {
    const team = await make('admin', 'Team', 'folder')
    const inner = await make('admin', 'Inner', 'folder', team.id)
    await put('admin', 'Roadmap.md', 'plan', inner.id)
    await share(team.id, 'viewer')
    await share(inner.id, 'viewer', true)
    const shared = await data('viewer', 'list_folder', { folder: '/Shared with me' })
    expect(shared.items).toEqual([
      expect.objectContaining({ name: 'Team', path: '/Shared with me/Team', access: 'view' }),
    ])
    const inside = await data('viewer', 'list_folder', { folder: '/Shared with me/Team/Inner' })
    expect(inside.items).toEqual([
      expect.objectContaining({ path: '/Shared with me/Team/Inner/Roadmap.md', access: 'edit' }),
    ])
    expect(
      (await data('viewer', 'read_file', { item: '/shared with me/team/inner/roadmap.md' })).text,
    ).toBe('plan')
  })
  test('mounted folders are listed under Mounts and read from the host', async () => {
    const m = await mount()
    expect((await data('viewer', 'list_folder', { folder: '/Mounts' })).items).toEqual([
      expect.objectContaining({
        id: m.item,
        path: '/Mounts/Library',
        mount: 'Library',
        access: 'comment',
      }),
    ])
    // Never listed before: resolving the path reads the folder from the host.
    const cat = await data('viewer', 'get_item', { item: '/Mounts/Library/photos/cat.png' })
    expect(cat).toMatchObject({
      name: 'cat.png',
      path: '/Mounts/Library/photos/cat.png',
      mount: 'Library',
    })
    const lib = await data('editor', 'list_folder', { folder: '/Mounts/Library', limit: 1 })
    expect(lib).toMatchObject({ total: 2, next_cursor: 'notes.txt' })
    expect(lib.items.map((x: any) => x.path)).toEqual(['/Mounts/Library/notes.txt'])
    expect(
      (await data('editor', 'list_folder', { folder: '/Mounts/Library', cursor: lib.next_cursor }))
        .items,
    ).toEqual([
      expect.objectContaining({ path: '/Mounts/Library/photos', kind: 'folder', access: 'edit' }),
    ])
    expect((await data('editor', 'read_file', { item: '/Mounts/Library/notes.txt' })).text).toBe(
      'hello\nmounted',
    )
    expect((await failure('stranger', 'list_folder', { folder: m.item })).code).toBe('unavailable')
    expect((await failure('editor', 'get_item', { item: '/Mounts/Library/nope.txt' })).error).toBe(
      'Nothing matches /Mounts/Library/nope.txt',
    )
    expect((await failure('editor', 'get_item', { item: '/Mounts/Other' })).error).toBe(
      'No mounted folder matches /Mounts/Other',
    )
  })
  test('paths match exactly, then ignoring case, and say what is wrong', async () => {
    const { notes } = await drive()
    expect((await data('editor', 'get_item', { item: 'reports/NOTES.md' })).id).toBe(notes.id)
    await make('editor', 'Dupe', 'folder')
    await make('editor', 'dupe', 'folder')
    expect((await data('editor', 'get_item', { item: '/My Drive/Dupe' })).name).toBe('Dupe')
    await make('editor', 'Dupe', 'folder')
    const twice = await failure('editor', 'get_item', { item: '/My Drive/Dupe' })
    expect(twice).toMatchObject({
      code: 'conflict',
      error: 'Several items match /My Drive/Dupe. Use one of their ids.',
    })
    expect(twice.details.candidates).toHaveLength(2)
    expect(await failure('editor', 'get_item', { item: '/My Drive/Reports/notes.md/x' })).toMatchObject({
      code: 'invalid',
      error: '/My Drive/Reports/notes.md is not a folder',
    })
    expect((await failure('editor', 'get_item', { item: '/My Drive/Reports/missing' })).error).toBe(
      'Nothing matches /My Drive/Reports/missing',
    )
    expect((await failure('editor', 'get_item', { item: '/Shared with me/x' })).error).toBe(
      'Nothing matches /Shared with me/x',
    )
    expect(await failure('editor', 'get_item', { item: '/Mounts' })).toMatchObject({
      error: 'Name an item, not a top-level folder',
      details: { roots: ['/My Drive', '/Shared with me', '/Mounts'] },
    })
    expect((await failure('editor', 'list_folder', { folder: notes.id })).error).toBe(
      '/My Drive/Reports/notes.md is not a folder',
    )
  })
  test('someone without access gets the same answer as for a missing item', async () => {
    const { notes } = await drive()
    const missing = await failure('stranger', 'read_file', { item: randomUUID() })
    const hidden = await failure('stranger', 'read_file', { item: notes.id })
    expect(hidden).toEqual(missing)
    expect(hidden).toMatchObject({ code: 'unavailable', hint: expect.stringContaining('list_folder') })
  })
})

describe('list_items', () => {
  test('recent, starred, shared, trash and repositories', async () => {
    const { notes, reports, photo } = await drive()
    await memory.db.item.update({
      where: { id: notes.id },
      data: { updated: new Date(Date.now() + 5000) },
    })
    await memory.db.favorite.create({ data: { user: 'editor', item: reports.id } })
    await memory.db.item.update({ where: { id: photo.id }, data: { trashed: new Date() } })
    const repo = await make('editor', 'code', 'repo')
    const team = await make('admin', 'Team', 'folder')
    await share(team.id, 'editor')
    const view = async (v: string, extra = {}) =>
      (await data('editor', 'list_items', { view: v, ...extra })).items.map((x: any) => x.path)
    const recent = await view('recent')
    expect(recent[0]).toBe('/My Drive/Reports/notes.md')
    expect(recent).not.toContain('/My Drive/photo.png')
    expect(recent).not.toContain('/My Drive/code')
    expect(await view('starred')).toEqual(['/My Drive/Reports'])
    expect(await view('shared')).toEqual(['/Shared with me/Team'])
    expect(await view('trash')).toEqual(['/My Drive/photo.png'])
    expect(await view('repositories')).toEqual(['/My Drive/code'])
    const page = await data('editor', 'list_items', { view: 'recent', limit: 2 })
    expect(page.next_cursor).toBe('2')
    expect((await data('editor', 'get_item', { item: repo.id })).kind).toBe('repo')
  })
})

describe('search', () => {
  async function indexed() {
    const d = await drive()
    const long = 'intro '.repeat(40) + 'the quarterly forecast looks strong ' + 'outro '.repeat(40)
    await memory.db.preview.create({ data: { item: d.notes.id, head: 1, content: long } })
    await memory.db.preview.create({ data: { item: d.plan.id, head: 1, content: 'forecast plan' } })
    await memory.db.item.update({
      where: { id: d.notes.id },
      data: { updated: new Date(Date.now() - 60000) },
    })
    const other = await put('editor', 'forecast.txt', 'x')
    await memory.db.item.update({
      where: { id: other.id },
      data: { updated: new Date(Date.now() + 60000) },
    })
    return { ...d, other }
  }
  test('finds content with a snippet and names, newest first', async () => {
    const { notes, plan, other } = await indexed()
    const r = await data('editor', 'search', { query: 'forecast' })
    expect(r.results.map((x: any) => [x.item.id, x.match])).toEqual([
      [other.id, 'name'],
      [plan.id, 'content'],
      [notes.id, 'content'],
    ])
    expect(r.results[2].snippet).toMatch(/^….*the quarterly forecast looks strong.*…$/)
    expect(r.results[1].snippet).toBe('forecast plan')
    expect(r.results[0].snippet).toBeNull()
    expect(r.next_cursor).toBeNull()
  })
  test('filters by kind, folder and location, and pages', async () => {
    const { reports, plan, notes } = await indexed()
    const ids = async (args: object) =>
      (await data('editor', 'search', { query: 'forecast', ...args })).results.map((x: any) => x.item.id)
    expect(await ids({ kind: 'doc' })).toEqual([plan.id])
    expect(await ids({ folder: '/My Drive/Reports' })).toEqual([plan.id, notes.id])
    expect(await ids({ folder: reports.id, location: 'my drive' })).toEqual([plan.id, notes.id])
    const first = await data('editor', 'search', { query: 'forecast', limit: 1 })
    expect(first.results).toHaveLength(1)
    const second = await data('editor', 'search', {
      query: 'forecast',
      limit: 2,
      cursor: first.next_cursor,
    })
    expect(second.results.map((x: any) => x.item.id)).toEqual([plan.id, notes.id])
    expect(second.next_cursor).toBeNull()
    expect((await failure('editor', 'search', { query: 'x', location: 'Nowhere' })).error).toBe(
      'No mounted folder is named "Nowhere"',
    )
  })
  test('searches one mounted folder by name, and skips trashed items', async () => {
    const m = await mount()
    await data('editor', 'list_folder', { folder: m.item })
    expect(
      (await data('editor', 'search', { query: 'notes', location: 'library' })).results.map(
        (x: any) => x.item.path,
      ),
    ).toEqual(['/Mounts/Library/notes.txt'])
    const gone = await put('editor', 'old notes.txt', 'x')
    await memory.db.item.update({ where: { id: gone.id }, data: { trashed: new Date() } })
    expect((await data('editor', 'search', { query: 'old notes' })).results).toEqual([])
  })
  test('a result page that fills before the inventory page ends continues after its last result', async () => {
    await indexed()
    const r = await data('editor', 'search', { query: 'forecast', limit: 2 })
    const rest = await data('editor', 'search', { query: 'forecast', cursor: r.next_cursor })
    expect(rest.results).toHaveLength(1)
  })
})

describe('get_item', () => {
  test('files show versions, comments, people and, for owners, sharing', async () => {
    const { notes, reports } = await drive()
    await version(notes.id, 'v2')
    await share(reports.id, 'viewer')
    await share(notes.id, 'admin', true)
    await memory.db.comment.create({ data: { item: notes.id, author: 'ed', text: 'open', anchor: '' } })
    await memory.db.comment.create({
      data: { item: notes.id, author: 'ed', text: 'done', anchor: '', resolved: new Date() },
    })
    const owner = await data('editor', 'get_item', { item: notes.id })
    expect(owner).toMatchObject({
      path: '/My Drive/Reports/notes.md',
      version: 2,
      capabilities: { edit: true, share: true },
      versions: { count: 2, latest: { number: 2, author: 'ed' } },
      comments: { open: 1, resolved: 1 },
      // Shares of this item itself; access inherited from folders shows under people.
      shared_with: [{ email: 'admin@example.com', access: 'edit' }],
    })
    expect(owner.people).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ handle: 'ed', access: 'full' }),
        expect.objectContaining({ handle: 'vi', access: 'view' }),
      ]),
    )
    const viewer = await data('viewer', 'get_item', { item: notes.id })
    expect(viewer.shared_with).toBeUndefined()
    expect(viewer.access).toBe('view')
    expect(viewer.path).toBe('/Shared with me/Reports/notes.md')
  })
  test('folders count children; repositories give their remote', async () => {
    const { reports } = await drive()
    expect((await data('editor', 'get_item', { item: reports.id })).children).toBe(2)
    const repo = await make('editor', 'code', 'repo')
    await memory.db.repository.create({ data: { item: repo.id, remote: 'ed/code.git' } })
    expect((await data('editor', 'get_item', { item: repo.id })).remote).toBe('ed/code.git')
    const bare = await make('editor', 'bare', 'repo')
    expect((await data('editor', 'get_item', { item: bare.id })).remote).toBeNull()
  })
})

describe('read_file', () => {
  test('text by line with paging and older versions', async () => {
    const { notes } = await drive()
    const r = await call('editor', 'read_file', { item: notes.id, offset: 1, limit: 2 })
    expect(r.content.map((c) => c.text)).toEqual([
      '/My Drive/Reports/notes.md (version 1, text): lines 2–3 of 4. Continue with offset 3.',
      'line 2\nline 3',
    ])
    expect(r.structuredContent).toMatchObject({
      format: 'text',
      offset: 1,
      lines: 2,
      total_lines: 4,
      next_offset: 3,
    })
    const end = await call('editor', 'read_file', { item: notes.id, offset: 3 })
    expect(end.content[0].text).toContain('End of content.')
    await version(notes.id, 'second')
    expect((await data('editor', 'read_file', { item: notes.id })).text).toBe('second')
    expect((await data('editor', 'read_file', { item: notes.id, version: 1 })).text).toContain('line 1')
    const empty = await put('editor', 'empty.txt', '')
    expect(await data('editor', 'read_file', { item: empty.id })).toMatchObject({
      text: '',
      total_lines: 1,
    })
  })
  test('only the first 8 MB of a large text file can be read by line', async () => {
    const big = await put('editor', 'big.log', 'x\n'.repeat(TEXT_LIMIT / 2 + 10))
    const r = await call('editor', 'read_file', { item: big.id, offset: TEXT_LIMIT / 2 - 1 })
    expect(r.content[0].text).toContain('of more than')
    expect(r.content[0].text).toContain('Only the first 8 MB of this file can be read by line.')
    expect(r.structuredContent.total_lines).toBeNull()
  })
  test('images come back as images; other binaries as a resource link', async () => {
    const { photo, bin } = await drive()
    const img = await call('editor', 'read_file', { item: photo.id })
    expect(img.content[1]).toEqual({
      type: 'image',
      data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'),
      mimeType: 'image/png',
    })
    expect(img.structuredContent).toMatchObject({ format: 'image', mime_type: 'image/png' })
    const b = await call('editor', 'read_file', { item: bin.id })
    expect(b.content[0].text).toBe(
      '/My Drive/data.bin is a binary file (application/octet-stream, 3 bytes). Its content can’t be shown as text.',
    )
    expect(b.content[1]).toMatchObject({
      type: 'resource_link',
      uri: 'devdrive://item/' + bin.id,
      name: 'data.bin',
      size: 3,
    })
    const huge = await make('editor', 'huge.png')
    await memory.db.item.update({
      where: { id: huge.id },
      data: { size: BigInt(IMAGE_LIMIT + 1), head: 1 },
    })
    const key = randomUUID()
    blobs.set('/data/files/' + key, Buffer.from([0, 1, 2]))
    await memory.db.revision.create({
      data: { item: huge.id, number: 1, size: 3n, key, author: 'editor' },
    })
    expect((await data('editor', 'read_file', { item: huge.id })).format).toBe('binary')
  })
  test('an image the size check let through but that grew is read as binary', async () => {
    const pic = await put('editor', 'grown.png', Buffer.alloc(IMAGE_LIMIT + 1, 0))
    await memory.db.item.update({ where: { id: pic.id }, data: { size: 10n } })
    expect((await data('editor', 'read_file', { item: pic.id })).format).toBe('binary')
  })
  test('ZIP files list their entries', async () => {
    zipNames.list = ['a.txt', 'dir/b.txt']
    const zip = await put('editor', 'files.zip', 'PK')
    expect(await data('editor', 'read_file', { item: zip.id })).toMatchObject({
      format: 'zip-entries',
      text: 'a.txt\ndir/b.txt',
    })
  })
  test('Docs as Markdown (one tab or all), Sheets as a summary, Slides as an outline', async () => {
    const { plan, budget, deck } = await drive()
    expect(await data('editor', 'read_file', { item: plan.id })).toMatchObject({
      format: 'markdown',
      text: 'Hello plan',
    })
    const two = doc('First')
    two.tabs.push({ id: 'tab2', title: 'Second', doc: { type: 'doc', content: [para('Other')] } })
    await save(plan.id, two)
    expect((await data('editor', 'read_file', { item: plan.id, tab: 'Second' })).text).toBe(
      '<!-- tab "Second" id=tab2 -->\n\nOther',
    )
    expect((await data('editor', 'read_file', { item: plan.id })).text).toContain('First')
    expect(
      (await failure('editor', 'read_file', { item: plan.id, tab: 'Nope' })).details.tabs,
    ).toHaveLength(2)
    const sheet = await data('editor', 'read_file', { item: budget.id })
    expect(sheet.format).toBe('sheet-summary')
    expect(sheet.text).toContain('Total,5')
    expect(await data('editor', 'read_file', { item: deck.id })).toMatchObject({
      format: 'slides-outline',
      text: '## Slide 1',
    })
  })
  test('a live file reads its shared state; versions read saved content', async () => {
    const { plan } = await drive()
    await memory.db.item.update({ where: { id: plan.id }, data: { live: true } })
    await memory.db.editorRoom.create({
      data: {
        item: plan.id,
        generation: 1,
        seq: 0,
        base: 1,
        snapshot: JSON.stringify(doc('Live text')),
        snapshotSeq: 0,
        checkpoint: 0,
      },
    })
    const r = await call('editor', 'read_file', { item: plan.id })
    expect(r.content[0].text).toContain('(version 1, live, markdown)')
    expect(r.structuredContent.text).toBe('Live text')
    expect((await data('editor', 'read_file', { item: plan.id, version: 1 })).text).toBe('Hello plan')
    // A live file whose room is gone reads its saved version.
    memory.tables.editorRoom.length = 0
    expect((await data('editor', 'read_file', { item: plan.id })).text).toBe('Hello plan')
  })
  test('blank, unreadable and newer-format native files', async () => {
    const blank = await make('editor', 'New', 'doc')
    expect(await data('editor', 'read_file', { item: blank.id })).toMatchObject({ version: 0, text: '' })
    const bad = await make('editor', 'Bad', 'doc')
    await memory.db.revision.create({
      data: { item: bad.id, number: 1, size: 2n, body: '{}', author: 'editor' },
    })
    await memory.db.item.update({ where: { id: bad.id }, data: { head: 1 } })
    expect((await failure('editor', 'read_file', { item: bad.id })).error).toBe(
      'This file can’t be read',
    )
    const future = await make('editor', 'Future', 'doc')
    await memory.db.revision.create({
      data: {
        item: future.id,
        number: 1,
        size: 2n,
        body: JSON.stringify({ version: 99, kind: 'doc' }),
        author: 'editor',
      },
    })
    await memory.db.item.update({ where: { id: future.id }, data: { head: 1 } })
    expect((await failure('editor', 'read_file', { item: future.id })).code).toBe('writer_outdated')
    expect((await failure('editor', 'read_file', { item: future.id, version: 7 })).error).toBe(
      'Version unavailable',
    )
  })
  test('folders and repositories point at the right tool', async () => {
    const { reports } = await drive()
    const repo = await make('editor', 'code', 'repo')
    expect((await failure('editor', 'read_file', { item: reports.id })).error).toContain(
      'Use list_folder',
    )
    expect((await failure('editor', 'read_file', { item: repo.id })).error).toContain(
      'Use browse_repository',
    )
  })
  test('mounted Docs read from the host; unreadable ones say so', async () => {
    const m = await mount()
    fs.file('/mounts/media/library/Plan.devdoc', JSON.stringify(doc('On disk')))
    fs.file('/mounts/media/library/Broken.devdoc', 'not json')
    await data('editor', 'list_folder', { folder: m.item })
    expect((await data('editor', 'read_file', { item: '/Mounts/Library/Plan.devdoc' })).text).toBe(
      'On disk',
    )
    expect((await failure('editor', 'read_file', { item: '/Mounts/Library/Broken.devdoc' })).code).toBe(
      'invalid',
    )
  })
})

describe('read_sheet', () => {
  test('cells by range with the tab list', async () => {
    const { budget, notes } = await drive()
    const r = await call('editor', 'read_sheet', { item: budget.id, range: 'A1:B1' })
    expect(r.content.map((c) => c.text)).toEqual(["/My Drive/Budget 'Sheet 1'!A1:B1, values", 'Total,5'])
    expect(r.structuredContent).toMatchObject({
      tab: 'Sheet 1',
      range: "'Sheet 1'!A1:B1",
      rows: [['Total', 5]],
      next_range: null,
      tabs: [{ name: 'Sheet 1', used: 'A1:B1' }],
    })
    const f = await data('editor', 'read_sheet', { item: budget.id, mode: 'formulas' })
    expect(f.rows).toEqual([['Total', '=2+3']])
    expect((await failure('editor', 'read_sheet', { item: notes.id })).error).toBe(
      '/My Drive/Reports/notes.md is not a Sheet. Use read_file.',
    )
  })
})

describe('versions, comments and activity', () => {
  test('list_versions and diff_versions for text, Docs, Sheets and Slides', async () => {
    const { notes, plan, budget, deck, bin, reports } = await drive()
    await version(notes.id, 'line 1\nline two\nline 3\nline 4\n', 'Edited')
    const list = await data('editor', 'list_versions', { item: notes.id })
    expect(list).toMatchObject({ head: 2, live: false })
    expect(list.versions.map((v: any) => [v.number, v.label])).toEqual([
      [2, 'Edited'],
      [1, null],
    ])
    const d = await call('editor', 'diff_versions', { item: notes.id, from: 1 })
    expect(d.content[0].text).toBe(
      '--- /My Drive/Reports/notes.md@1\n+++ /My Drive/Reports/notes.md@current\n@@ -1,4 +1,4 @@\n line 1\n-line 2\n+line two\n line 3\n line 4',
    )
    expect(d.structuredContent).toEqual(expect.objectContaining({ from: 1, to: null, changed: true }))
    expect(
      (await call('editor', 'diff_versions', { item: notes.id, from: 2, to: 2 })).content[0].text,
    ).toBe('The versions have the same content.')
    await save(plan.id, doc('Hello plan', 'More'))
    expect(
      (await call('editor', 'diff_versions', { item: plan.id, from: 1, to: 2 })).content[0].text,
    ).toContain('+More')
    const sheet = blankSheet()
    sheet.tabs[0].cells[sheet.tabs[0].rows[0] + ':' + sheet.tabs[0].cols[0]] = { v: 'Changed' }
    await save(budget.id, sheet)
    expect(
      (await call('editor', 'diff_versions', { item: budget.id, from: 1 })).content[0].text,
    ).toContain('-Total,=2+3\n+Changed')
    await save(deck.id, blankSlides())
    expect((await call('editor', 'diff_versions', { item: deck.id, from: 1 })).content[0].text).toBe(
      'The versions have the same content.',
    )
    expect((await failure('editor', 'diff_versions', { item: bin.id, from: 1 })).error).toBe(
      'This file isn’t text',
    )
    expect((await failure('editor', 'diff_versions', { item: reports.id, from: 1 })).error).toBe(
      'Can’t compare this item',
    )
    expect((await failure('editor', 'list_versions', { item: reports.id })).error).toBe(
      'Folders and repositories have no versions here',
    )
  })
  test('diffs refuse files over 8 MB and versions too different to compare', async () => {
    const big = await put('editor', 'big.txt', 'a'.repeat(TEXT_LIMIT + 1))
    expect((await failure('editor', 'diff_versions', { item: big.id, from: 1 })).code).toBe('too_large')
    const many = await put(
      'editor',
      'many.txt',
      Array.from({ length: 2001 }, (_, i) => 'a' + i).join('\n'),
    )
    await version(many.id, Array.from({ length: 2001 }, (_, i) => 'b' + i).join('\n'))
    expect((await failure('editor', 'diff_versions', { item: many.id, from: 1 })).error).toContain(
      'too many lines',
    )
  })
  test('list_comments groups replies under threads and hides resolved ones unless asked', async () => {
    const { notes } = await drive()
    const open = await memory.db.comment.create({
      data: {
        item: notes.id,
        author: 'ed',
        authorId: 'editor',
        text: 'Check this',
        anchor: 'Document',
        assignee: 'viewer',
      },
    })
    await memory.db.comment.create({
      data: { item: notes.id, author: 'vi', text: 'Done', anchor: '', thread: open.id },
    })
    await memory.db.comment.create({
      data: {
        item: notes.id,
        author: 'vi',
        text: 'gone',
        anchor: '',
        thread: open.id,
        deleted: new Date(),
        updated: new Date(),
      },
    })
    await memory.db.comment.create({
      data: {
        item: notes.id,
        author: 'ed',
        text: 'Old',
        anchor: '',
        resolved: new Date(),
        resolvedBy: 'ghost',
      },
    })
    const r = await data('editor', 'list_comments', { item: notes.id })
    expect(r.threads).toEqual([
      expect.objectContaining({
        id: open.id,
        author: 'ed',
        text: 'Check this',
        on: 'Document',
        resolved: null,
        assignee: 'vi',
        replies: [
          expect.objectContaining({ author: 'vi', text: 'Done' }),
          expect.objectContaining({ text: '(deleted)', edited: expect.any(String) }),
        ],
      }),
    ])
    const all = await data('editor', 'list_comments', { item: notes.id, resolved: true })
    expect(all.threads[1]).toMatchObject({ text: 'Old', resolved_by: 'Former member', assignee: null })
  })
  test('get_activity lists who did what', async () => {
    const { notes } = await drive()
    await memory.db.change.create({ data: { actor: 'editor', action: 'rename', item: notes.id } })
    await memory.db.change.create({ data: { actor: 'filesystem', action: 'external', item: notes.id } })
    await memory.db.change.create({ data: { actor: 'editor', action: 'star', item: notes.id } })
    expect((await data('editor', 'get_activity', { item: notes.id })).activity).toEqual([
      { action: 'external', by: 'host', at: expect.any(String) },
      { action: 'rename', by: 'ed', at: expect.any(String) },
    ])
  })
})

describe('repositories', () => {
  const git = vi.fn()
  beforeEach(() => {
    vi.stubEnv('GIT_SECRET', 'g'.repeat(32))
    git.mockReset()
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      return Response.json(git(body))
    })
    return () => {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })
  async function repo() {
    const x = await make('editor', 'code', 'repo')
    await memory.db.repository.create({ data: { item: x.id, remote: 'ed/code.git' } })
    return x
  }
  test('browse_repository returns branches, files, README, commits and merge requests', async () => {
    const x = await repo()
    await memory.db.queueEntry.create({
      data: {
        id: 1,
        item: x.id,
        number: 1,
        author: 'editor',
        source: 'feat',
        target: 'main',
        title: 'Feature',
        description: '',
        priority: 1,
      },
    })
    git.mockReturnValue({
      current: 'main',
      branches: ['main', 'feat'],
      tags: ['v1'],
      files: [{ name: 'src', folder: true }],
      content: null,
      readme: '# Code',
      commits: ['abc1234 ed • Start', ''],
    })
    expect(
      await data('editor', 'browse_repository', { item: '/My Drive/code', path: '/src/' }),
    ).toMatchObject({
      branch: 'main',
      branches: ['main', 'feat'],
      tags: ['v1'],
      files: [{ name: 'src', folder: true }],
      readme: '# Code',
      commits: ['abc1234 ed • Start'],
      remote: 'ed/code.git',
      read_only: false,
      merge_requests: [{ number: 1, title: 'Feature', source: 'feat', target: 'main', merged: null }],
    })
    expect(git).toHaveBeenCalledWith(
      expect.objectContaining({ id: x.id, op: 'browse', path: 'src', target: '' }),
    )
    git.mockReturnValue({
      branches: [],
      tags: [],
      files: [],
      content: 'x'.repeat(300_000),
      readme: '',
      commits: [],
    })
    const file = await data('editor', 'browse_repository', {
      item: x.id,
      branch: 'feat',
      path: 'big.txt',
    })
    expect(file).toMatchObject({ branch: null, content_truncated: true })
    expect(git).toHaveBeenLastCalledWith(expect.objectContaining({ target: 'feat' }))

    git.mockReturnValue({
      current: 'main',
      head: 'main',
      branches: ['main'],
      tags: [],
      files: [],
      content: null,
      binary: true,
      readme: '',
      commits: [],
    })
    expect(await data('editor', 'browse_repository', { item: x.id, path: 'logo.png' })).toMatchObject({
      default_branch: 'main',
      binary: true,
    })
  })
  test('repository_history pages commits, optionally for one path', async () => {
    const x = await repo()
    git.mockReturnValue({
      log: [
        { sha: 'a'.repeat(40), hash: 'aaa', author: 'Ada', email: 'a@x', date: 'd', subject: 'Fix' },
      ],
      more: true,
    })
    expect(
      await data('editor', 'repository_history', { item: x.id, path: '/src/a.ts', skip: 50 }),
    ).toMatchObject({
      commits: [{ sha: 'a'.repeat(40), author: 'Ada', date: 'd', subject: 'Fix' }],
      more: true,
    })
    expect(git).toHaveBeenCalledWith(
      expect.objectContaining({ op: 'log', path: 'src/a.ts', skip: 50, target: '' }),
    )
  })
  test('read_commit shows a commit’s message and diff', async () => {
    const x = await repo()
    git.mockReturnValue({
      sha: 'b'.repeat(40),
      hash: 'bbb',
      author: 'Ada',
      email: 'a@x',
      date: 'd',
      subject: 'Add',
      body: 'Why',
      parents: ['p'],
      diff: '+new',
    })
    const r = await call('editor', 'read_commit', { item: x.id, commit: 'bbb1' })
    expect(r.content.map((c) => c.text)).toEqual(['bbb Add\n\nWhy', '+new'])
    expect(git).toHaveBeenCalledWith(expect.objectContaining({ op: 'commit', commit: 'bbb1' }))
    const bad = await call('editor', 'read_commit', { item: x.id, commit: 'HEAD' })
    expect(bad.isError).toBe(true)
    expect(bad.content[0].text).toContain('Give a commit hash')
  })
  test('diff_repository compares branches of DevDrive repositories', async () => {
    const x = await repo()
    git.mockReturnValue({ a: 'a', b: 'b', conflict: false, subject: 'Add', diff: '+new' })
    const r = await call('editor', 'diff_repository', { item: x.id, base: 'main', head: 'feat' })
    expect(r.content.map((c) => c.text)).toEqual(['/My Drive/code: feat into main', '+new'])
    expect(git).toHaveBeenCalledWith(
      expect.objectContaining({ op: 'review', source: 'feat', target: 'main' }),
    )
    git.mockReturnValue({ conflict: true, subject: '', diff: '' })
    expect(
      (await call('editor', 'diff_repository', { item: x.id, base: 'main', head: 'feat' })).content.map(
        (c) => c.text,
      ),
    ).toEqual(['/My Drive/code: feat into main (conflicts)', 'No changes.'])
    expect(
      (await failure('editor', 'diff_repository', { item: x.id, base: '../x', head: 'feat' })).error,
    ).toBe('Invalid branch')
  })
  test('only repositories can be browsed; mounted ones can’t be compared', async () => {
    const { notes } = await drive()
    expect((await failure('editor', 'browse_repository', { item: notes.id })).error).toBe(
      '/My Drive/Reports/notes.md is not a Git repository',
    )
    const m = await mount()
    fs.dir('/mounts/media/library/proj/.git')
    fs.file('/mounts/media/library/proj/.git/HEAD', 'ref: refs/heads/main\n')
    fs.dir('/mounts/media/library/proj/.git/objects')
    fs.dir('/mounts/media/library/proj/.git/refs')
    await data('editor', 'list_folder', { folder: m.item })
    const proj = await data('editor', 'get_item', { item: '/Mounts/Library/proj' })
    expect(proj.repository).toBe('work')
    expect(
      (await failure('editor', 'diff_repository', { item: proj.id, base: 'main', head: 'x' })).error,
    ).toContain('mounted folders')
  })
})

describe('resources', () => {
  const read = async (who: Who, uri: string) =>
    (await rpc(who, 'resources/read', { uri }, undefined, uri)).body
  test('text, binary and native items read by id', async () => {
    const { notes, bin, plan, reports } = await drive()
    expect((await read('editor', 'devdrive://item/' + notes.id)).result.contents).toEqual([
      {
        uri: 'devdrive://item/' + notes.id,
        mimeType: 'text/markdown',
        text: 'line 1\nline 2\nline 3\nline 4\n',
      },
    ])
    expect((await read('editor', 'devdrive://item/' + bin.id)).result.contents[0]).toMatchObject({
      mimeType: 'application/octet-stream',
      blob: Buffer.from([1, 0, 2]).toString('base64'),
    })
    const txt = await put('editor', 'raw', 'plain')
    expect((await read('editor', 'devdrive://item/' + txt.id)).result.contents[0].mimeType).toBe(
      'text/plain',
    )
    expect((await read('editor', 'devdrive://item/' + plan.id)).result.contents[0]).toMatchObject({
      mimeType: 'text/markdown',
      text: 'Hello plan',
    })
    const deck = await make('editor', 'D', 'slides')
    expect((await read('editor', 'devdrive://item/' + deck.id)).result.contents[0].mimeType).toBe(
      'text/plain',
    )
    expect((await read('editor', 'devdrive://item/' + reports.id)).error.message).toBe(
      'Only files can be read as resources',
    )
    expect((await read('stranger', 'devdrive://item/' + notes.id)).error.message).toBe(
      'Item unavailable',
    )
    const big = await put('editor', 'big.bin', Buffer.alloc(IMAGE_LIMIT + 1))
    expect((await read('editor', 'devdrive://item/' + big.id)).error.message).toBe(
      'Files over 5 MB can’t be read as resources',
    )
  })
})

test('unexpected failures are reported without their message', async () => {
  const { notes } = await drive()
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const find = vi
    .spyOn(memory.db.favorite, 'findUnique')
    .mockRejectedValueOnce(new Error('secret detail'))
  try {
    expect(await failure('editor', 'get_item', { item: notes.id })).toEqual({
      error: 'Operation unavailable',
    })
    expect(spy).toHaveBeenCalledWith('DevDrive agent tool failed', expect.any(Error))
  } finally {
    find.mockRestore()
    spy.mockRestore()
  }
})

test('invalid arguments are tool errors', async () => {
  const r = await call('editor', 'read_file', { item: '' })
  expect(r.isError).toBe(true)
})
