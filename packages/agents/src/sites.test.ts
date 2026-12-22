// The site tools end to end: MCP requests through the real handler, against the in-memory database and
// in-memory blobs for My Drive files. Sites are set up (SITES_URL) unless a test says otherwise.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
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
import { memory } from '../../database/src/memory'
import { digestOf } from '../../domain/src/sites'
import { SITE_LIMIT } from '../../sites/src/rules'
import { INSTRUCTIONS, instructions, SITES_INSTRUCTIONS } from './server'
import { localImages } from './tools/sites'
import { call, doc, failure, make, native, put, reset, rpc, share, type Result } from './testing'

const WRITE = ['drive.read', 'drive.write']
const ALL = ['drive.read', 'drive.write', 'sites.publish']
const SITE_TOOLS = [
  'create_site',
  'get_site',
  'list_site_versions',
  'list_sites',
  'list_site_files',
  'publish_site',
  'push_site_build',
  'push_site_files',
  'read_site_file',
  'read_site_version',
  'restore_site_version',
  'rollback_site',
  'set_site',
  'unpublish_site',
  'update_site',
]

type Who = 'editor' | 'viewer' | 'stranger'
const run = async (tool: string, args: object = {}, who: Who = 'editor', scopes = ALL) => {
  const r = await call(who, tool, args, scopes)
  if (r.isError) throw new Error(r.content[0].text)
  return r
}
const ok = async (tool: string, args: object = {}, who: Who = 'editor', scopes = ALL) =>
  (await run(tool, args, who, scopes)).structuredContent
const fails = (tool: string, args: object = {}, who: Who = 'editor', scopes = ALL) =>
  failure(who, tool, args, scopes)
const create = async (source = '# Hello\n\nFirst line\n', title = 'My Page', format = 'markdown') =>
  (await ok('create_site', { title, format, source })).site
const callAs = (tool: string, args: object, scopes: string[]) =>
  rpc('editor', 'tools/call', { name: tool, arguments: args }, scopes, tool)
const stored = (id: string) => memory.tables.site.find((s) => s.id === id)!

beforeEach(() => {
  reset()
  vi.stubEnv('PUBLIC_URL', 'https://drive.test')
  vi.stubEnv('SITES_URL', 'https://sites.test')
})
afterEach(() => vi.unstubAllEnvs())

describe('discovery and scopes', () => {
  test('without SITES_URL there are no site tools and no Sites instructions', async () => {
    vi.stubEnv('SITES_URL', '')
    const { body } = await rpc('editor', 'tools/list', {})
    const names = (body.result.tools as { name: string }[]).map((t) => t.name)
    expect(names.filter((n) => SITE_TOOLS.includes(n))).toEqual([])
    const discover = await rpc('editor', 'server/discover', {})
    expect(discover.body.result.instructions).toBe(INSTRUCTIONS)
  })

  test('with SITES_URL every site tool is listed, publishing ones as open-world', async () => {
    const { body } = await rpc('editor', 'tools/list', {})
    const tools = new Map(
      (body.result.tools as { name: string; annotations: Record<string, boolean> }[]).map((t) => [
        t.name,
        t.annotations,
      ]),
    )
    expect(SITE_TOOLS.filter((n) => tools.has(n))).toEqual(SITE_TOOLS)
    const hints = (name: string) => {
      const a = tools.get(name)!
      return [a.readOnlyHint, a.destructiveHint, a.idempotentHint, a.openWorldHint]
    }
    for (const name of ['list_sites', 'get_site', 'list_site_versions', 'read_site_version'])
      expect(hints(name)).toEqual([true, false, true, false])
    expect(hints('create_site')).toEqual([false, false, false, false])
    expect(hints('update_site')).toEqual([false, true, false, false])
    expect(hints('set_site')).toEqual([false, false, true, false])
    expect(hints('restore_site_version')).toEqual([false, true, true, false])
    expect(hints('publish_site')).toEqual([false, false, false, true])
    expect(hints('unpublish_site')).toEqual([false, true, true, true])
    expect(hints('rollback_site')).toEqual([false, true, true, true])
  })

  test('the instructions gain the Sites paragraph, before the warning about content', async () => {
    const text = (await rpc('editor', 'server/discover', {})).body.result.instructions as string
    expect(text).toBe(instructions(true))
    expect(text).toContain(SITES_INSTRUCTIONS)
    expect(text.indexOf(SITES_INSTRUCTIONS)).toBeLessThan(text.indexOf('Content you read'))
    expect(text.endsWith('comments or names.')).toBe(true)
  })

  test('drafting needs drive.write and publishing needs sites.publish, keeping held scopes', async () => {
    const draft = await callAs('create_site', { title: 'A', format: 'html' }, ['drive.read'])
    expect(draft.status).toBe(403)
    expect(draft.headers.get('www-authenticate')).toContain('scope="drive.read drive.write"')
    for (const tool of ['publish_site', 'unpublish_site', 'rollback_site']) {
      const r = await callAs(tool, { site: 'x', number: 1 }, WRITE)
      expect(r.status).toBe(403)
      expect(r.headers.get('www-authenticate')).toContain('scope="drive.read drive.write sites.publish"')
    }
    // Reading needs only drive.read, even for a token that holds nothing else.
    expect((await callAs('list_sites', {}, ['drive.read'])).status).toBe(200)
  })

  test('moving a published site to a new slug needs sites.publish; other changes don’t', async () => {
    const s = await create()
    const slug = (to: string) => callAs('set_site', { site: s.id, slug: to }, WRITE)
    // Unpublished: the address isn't in use yet.
    expect((await slug('draft-only')).body.result.isError).toBeUndefined()
    await ok('publish_site', { site: s.id })
    const r = await slug('moved')
    expect(r.status).toBe(403)
    expect(r.headers.get('www-authenticate')).toContain('scope="drive.read drive.write sites.publish"')
    // The same slug, or a title, changes no address.
    expect((await slug('draft-only')).body.result.isError).toBeUndefined()
    expect(
      (await callAs('set_site', { site: s.id, title: 'Renamed' }, WRITE)).body.result.isError,
    ).toBeUndefined()
    // A token missing drive.write as well is asked for both at once.
    const both = await callAs('set_site', { site: s.id, slug: 'moved' }, ['drive.read'])
    expect(both.headers.get('www-authenticate')).toContain(
      'scope="drive.read drive.write sites.publish"',
    )
    // With the scope, it moves.
    expect((await ok('set_site', { site: s.id, slug: 'moved' })).site.address).toBe(
      'https://sites.test/ed/moved',
    )
    expect(stored(s.id).slug).toBe('moved')
  })

  test('the slug check reveals nothing about other people’s sites, and checks again when run', async () => {
    const theirs = (await ok('create_site', { title: 'T', format: 'html', source: 'x' }, 'stranger'))
      .site
    await ok('publish_site', { site: theirs.id }, 'stranger')
    // No challenge for someone else's site, or for arguments that aren't strings: the call decides.
    const r = await callAs('set_site', { site: theirs.id, slug: 'mine' }, WRITE)
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body.result.content[0].text)).toMatchObject({ code: 'unavailable' })
    expect((await callAs('set_site', { site: 7, slug: 'mine' }, WRITE)).status).toBe(200)
    // A site published between the check and the call is still refused without the scope.
    const s = await create()
    await ok('publish_site', { site: s.id })
    const spy = vi.spyOn(memory.db.site, 'findUnique').mockRejectedValueOnce(new Error('gone'))
    const raced = await callAs('set_site', { site: s.id, slug: 'moved' }, WRITE)
    spy.mockRestore()
    const f = JSON.parse(raced.body.result.content[0].text)
    expect(f).toMatchObject({ code: 'forbidden' })
    expect(f.error).toContain('Publish sites')
    expect(f.hint).toContain('Publish sites')
    expect(stored(s.id).slug).toBe('my-page')
  })
})

describe('reading', () => {
  test('list_sites shows the person’s own sites, newest edit first', async () => {
    expect(await ok('list_sites', {}, 'editor', ['drive.read'])).toEqual({ sites: [], enabled: true })
    const a = await create('a', 'First')
    const b = await create('b', 'Second')
    await ok('create_site', { title: 'Theirs', format: 'html', source: 'x' }, 'stranger')
    const { sites } = await ok('list_sites', {}, 'editor', ['drive.read'])
    expect(sites.map((s: { id: string }) => s.id).sort()).toEqual([a.id, b.id].sort())
    expect(sites.find((s: { id: string }) => s.id === a.id)).toEqual({
      id: a.id,
      title: 'First',
      slug: 'first',
      format: 'markdown',
      address: 'https://sites.test/ed/first',
      published: false,
      live_version: null,
      unpublished_changes: true,
      bytes: 1,
      created: expect.any(String),
      edited: expect.any(String),
      draft_digest: digestOf('markdown', 'a'),
      can_edit: true,
    })
  })

  test('get_site returns details and the draft by line, with its digest in the text', async () => {
    const s = await create('one\ntwo\nthree\n')
    const r = await run('get_site', { site: s.id, offset: 1, limit: 1 }, 'editor', ['drive.read'])
    expect(r.structuredContent).toMatchObject({
      id: s.id,
      versions: 0,
      text: 'two',
      offset: 1,
      lines: 1,
      total_lines: 3,
      next_offset: 2,
      draft_digest: digestOf('markdown', 'one\ntwo\nthree\n'),
    })
    expect(r.content[0].text).toBe(
      `Site "My Page" (markdown, id ${s.id}): not published; it will be at https://sites.test/ed/my-page. draft_digest ${s.draft_digest}. 0 published versions kept. Draft: lines 2–2 of 3. Continue with offset 2.`,
    )
    expect(r.content[1].text).toBe('two')
    await ok('publish_site', { site: s.id })
    await ok('update_site', { site: s.id, expected_draft: s.draft_digest, source: 'new' })
    const after = await run('get_site', { site: s.id, offset: 5 })
    expect(after.content[0].text).toContain(
      'published (version 1) at https://sites.test/ed/my-page, with unpublished changes.',
    )
    expect(after.content[0].text).toContain('1 published version kept. Draft: no lines of 1.')
  })

  test('other people’s sites look like sites that don’t exist', async () => {
    const theirs = (await ok('create_site', { title: 'T', format: 'html', source: 'x' }, 'stranger'))
      .site
    for (const [tool, args] of [
      ['get_site', {}],
      ['list_site_versions', {}],
      ['read_site_version', { number: 1 }],
      ['publish_site', {}],
      ['unpublish_site', {}],
      ['rollback_site', { number: 1 }],
      ['set_site', { title: 'Mine' }],
      ['update_site', { expected_draft: theirs.draft_digest, source: 'mine' }],
      ['restore_site_version', { number: 1, expected_draft: theirs.draft_digest }],
    ] as const) {
      const f = await fails(tool, { site: theirs.id, ...args })
      expect(f).toMatchObject({ error: 'Site unavailable', code: 'unavailable' })
      expect(f.hint).toContain('list_sites')
    }
    expect(stored(theirs.id)).toMatchObject({ draft: 'x', live: null })
    expect(memory.tables.item.find((x) => x.id === theirs.id)).toMatchObject({ name: 'T' })
  })
})

describe('drafting', () => {
  test('create_site makes an unpublished site with a slug from its title', async () => {
    const r = await ok('create_site', { title: 'Team Notes 2027!', format: 'markdown', source: '# Hi' })
    expect(r.site).toMatchObject({
      title: 'Team Notes 2027!',
      slug: 'team-notes-2027',
      address: 'https://sites.test/ed/team-notes-2027',
      published: false,
      draft_digest: digestOf('markdown', '# Hi'),
    })
    expect(r.notes).toBeUndefined()
    // An empty draft is allowed, as in the app; a slug can be given.
    expect(
      (await ok('create_site', { title: 'Empty', slug: 'blank', format: 'html' })).site,
    ).toMatchObject({ slug: 'blank', bytes: 0 })
  })

  test('create_site needs a format, one source, and a free address', async () => {
    expect(await fails('create_site', { title: 'A', source: 'x' })).toMatchObject({
      error: 'Give format: markdown, html or files',
      code: 'invalid',
    })
    const f = await put('editor', 'a.md', 'x')
    expect(
      (await fails('create_site', { title: 'A', format: 'markdown', source: 'x', from_item: f.id }))
        .error,
    ).toBe('Give source or from_item, not both')
    await create('x', 'Same')
    const taken = await fails('create_site', { title: 'Same', format: 'markdown', source: 'y' })
    expect(taken).toMatchObject({ code: 'conflict', details: { slug: 'same' } })
    expect(taken.hint).toContain('choose another slug')
    // Arguments outside the schema are refused before the tool runs.
    const bad = await call('editor', 'create_site', { title: 'A', slug: 'Not OK', format: 'html' }, ALL)
    expect(bad.isError).toBe(true)
    expect(bad.content[0].text).toContain('Use lowercase letters, digits and hyphens')
  })

  test('create_site takes Markdown and HTML files, other text files with a format, and Docs', async () => {
    const md = await put('editor', 'readme.md', '\uFEFF# Readme\n')
    const html = await put('editor', 'page.HTM', '<h1>Page</h1>')
    const txt = await put('editor', 'notes.txt', 'plain')
    const plan = await native('editor', 'Plan', doc('Hello plan'))
    const from = async (title: string, item: string, extra: object = {}) =>
      (await ok('create_site', { title, from_item: item, ...extra })).site
    expect(await from('R', '/My Drive/readme.md')).toMatchObject({
      format: 'markdown',
      draft_digest: digestOf('markdown', '# Readme\n'),
    })
    expect(await from('H', html.id)).toMatchObject({ format: 'html' })
    expect(await from('M', html.id, { format: 'markdown' })).toMatchObject({ format: 'markdown' })
    expect((await fails('create_site', { title: 'T', from_item: txt.id })).error).toBe(
      'Give format: markdown, html or files',
    )
    expect(await from('T', txt.id, { format: 'html' })).toMatchObject({
      draft_digest: digestOf('html', 'plain'),
    })
    expect(await from('P', plan.id)).toMatchObject({
      format: 'markdown',
      draft_digest: digestOf('markdown', 'Hello plan'),
    })
    expect((await fails('create_site', { title: 'X', from_item: plan.id, format: 'html' })).error).toBe(
      'A Doc becomes Markdown; leave format out, or use markdown',
    )
    expect((await fails('create_site', { title: 'X', from_item: plan.id, tab: 'Nope' })).code).toBe(
      'unavailable',
    )
    expect((await fails('create_site', { title: 'X', from_item: md.id, tab: 'Tab 1' })).error).toBe(
      'tab is for Docs only',
    )
  })

  test('create_site refuses folders, other kinds, binary and oversized files, and items it can’t open', async () => {
    const folder = await make('editor', 'Reports', 'folder')
    const sheet = await make('editor', 'Budget', 'sheet')
    const bin = await put('editor', 'data.md', Buffer.from([1, 0, 2]))
    const big = await put('editor', 'big.html', 'x'.repeat(SITE_LIMIT + 10))
    const hidden = await put('stranger', 'secret.md', 'secret')
    for (const x of [folder, sheet])
      expect((await fails('create_site', { title: 'X', from_item: x.id })).error).toContain(
        'can’t be made into a site',
      )
    expect((await fails('create_site', { title: 'X', from_item: bin.id })).error).toBe(
      '/My Drive/data.md isn’t a text file',
    )
    expect(await fails('create_site', { title: 'X', from_item: big.id })).toMatchObject({
      code: 'too_large',
      details: { bytes: SITE_LIMIT + 10, limit: SITE_LIMIT },
    })
    const f = await fails('create_site', { title: 'X', from_item: hidden.id })
    expect(f.code).toBe('unavailable')
    expect(f.hint).toContain('from_item')
    expect(memory.tables.site).toEqual([])
  })

  test('drafts over the size limit or the owner’s quota are refused', async () => {
    // 1,000,001 two-byte characters: under the character cap, over the byte limit.
    const wide = 'é'.repeat(SITE_LIMIT / 2 + 1)
    const f = await fails('create_site', { title: 'Wide', format: 'markdown', source: wide })
    expect(f).toMatchObject({ code: 'too_large', details: { bytes: SITE_LIMIT + 2 } })
    expect(f.hint).toContain('2,000,000 bytes')
    memory.tables.user.find((u) => u.id === 'editor')!.quota = 3n
    expect((await fails('create_site', { title: 'Q', format: 'html', source: 'four' })).code).toBe(
      'quota',
    )
  })

  test('images the site can’t load are pointed out', async () => {
    const r = await ok('create_site', {
      title: 'Pics',
      format: 'markdown',
      source: '![a](photo.png) ![b](https://x.test/b.png) <img alt="c" src="/c.png">',
    })
    expect(r.notes).toEqual([
      '2 images point to an address the site can’t load, such as a file in the drive. Use a data URL or an external address instead.',
    ])
    expect(localImages('![a](data:image/png;base64,AA) <img src=//cdn.test/x.png>')).toBe(0)
    expect(localImages('<IMG class=x src=pic.gif>')).toBe(1)
    const one = await ok('create_site', { title: 'One', format: 'html', source: '<img src="a.png">' })
    expect(one.notes[0]).toMatch(/^1 image points/)
  })

  test('update_site applies edits to the draft it read and returns a diff and the new digest', async () => {
    const s = await create('# Hello\n\nFirst line\n')
    const r = await ok('update_site', {
      site: s.id,
      expected_draft: s.draft_digest,
      edits: [{ old: 'First', new: 'Second' }],
    })
    expect(r).toMatchObject({
      changed: true,
      replacements: 1,
      diff: '--- a/draft\n+++ b/draft\n@@ -1,3 +1,3 @@\n # Hello\n \n-First line\n+Second line',
      site: { draft_digest: digestOf('markdown', '# Hello\n\nSecond line\n') },
    })
    expect(stored(s.id).draft).toBe('# Hello\n\nSecond line\n')
    // The old digest no longer matches.
    const stale = await fails('update_site', {
      site: s.id,
      expected_draft: s.draft_digest,
      edits: [{ old: 'Second', new: 'Third' }],
    })
    expect(stale).toMatchObject({
      code: 'stale_draft',
      details: { digest: r.site.draft_digest },
    })
    expect(stale.hint).toContain('get_site')
    expect(stored(s.id).draft).toBe('# Hello\n\nSecond line\n')
  })

  test('update_site edits follow edit_file’s rules, and unchanged drafts aren’t saved', async () => {
    const s = await create('a a b')
    const edit = (edits: object[]) =>
      fails('update_site', { site: s.id, expected_draft: s.draft_digest, edits })
    expect(await edit([{ old: 'z', new: 'y' }])).toMatchObject({
      error: 'Edit 1: the old text wasn’t found',
      details: { edit: 1 },
    })
    expect((await edit([{ old: 'a', new: 'c' }])).details).toEqual({ edit: 1, count: 2 })
    const same = await ok('update_site', {
      site: s.id,
      expected_draft: s.draft_digest,
      edits: [{ old: 'b', new: 'b' }],
    })
    expect(same).toMatchObject({ changed: false, replacements: 1, site: { id: s.id } })
    expect(
      await ok('update_site', { site: s.id, expected_draft: s.draft_digest, source: 'a a b' }),
    ).toEqual({ site: expect.objectContaining({ id: s.id }), changed: false })
    const all = await ok('update_site', {
      site: s.id,
      expected_draft: s.draft_digest,
      edits: [{ old: 'a', new: 'c', replace_all: true }],
    })
    expect(all).toMatchObject({ changed: true, replacements: 2 })
    expect(stored(s.id).draft).toBe('c c b')
  })

  test('update_site takes exactly one of source, from_item or edits', async () => {
    const s = await create('x')
    const base = { site: s.id, expected_draft: s.draft_digest }
    for (const args of [base, { ...base, source: 'y', edits: [{ old: 'x', new: 'y' }] }])
      expect((await fails('update_site', args)).error).toBe('Give one of source, from_item or edits')
    const missing = await call('editor', 'update_site', { site: s.id, source: 'y' }, ALL)
    expect(missing.isError).toBe(true)
    expect(missing.content[0].text).toContain('expected_draft')
    const r = await ok('update_site', { ...base, source: 'y\n![p](p.png)' })
    expect(r).toMatchObject({
      changed: true,
      diff: expect.stringContaining('+y'),
      notes: [expect.any(String)],
    })
  })

  test('update_site replaces the draft from a file or Doc of the site’s format', async () => {
    const s = await create('old')
    const md = await put('editor', 'next.md', 'from file')
    const html = await put('editor', 'next.html', '<p>x</p>')
    const txt = await put('editor', 'next.txt', 'plain text')
    const plan = await native('editor', 'Plan', doc('From doc'))
    let digest = s.draft_digest
    const replace = async (item: string) => {
      const r = await ok('update_site', { site: s.id, expected_draft: digest, from_item: item })
      digest = r.site.draft_digest
      return stored(s.id).draft
    }
    expect(await replace(md.id)).toBe('from file')
    expect(await replace(txt.id)).toBe('plain text')
    expect(await replace(plan.id)).toBe('From doc')
    expect(
      (await fails('update_site', { site: s.id, expected_draft: digest, from_item: html.id })).error,
    ).toBe(
      '/My Drive/next.html is HTML, but this site is Markdown. Change the format with set_site first.',
    )
    const h = await create('<p>old</p>', 'Html', 'html')
    expect(
      (await fails('update_site', { site: h.id, expected_draft: h.draft_digest, from_item: plan.id }))
        .error,
    ).toBe('/My Drive/Plan is Markdown, but this site is HTML. Change the format with set_site first.')
  })

  test('update_site leaves out diffs too large to return', async () => {
    const s = await create('start\n')
    const big = Array.from({ length: 3000 }, (_, i) => 'line ' + i).join('\n')
    const r = await ok('update_site', { site: s.id, expected_draft: s.draft_digest, source: big })
    expect(r).toMatchObject({ changed: true, diff: null })
  })

  test('set_site changes the title and format; a format change changes the digest', async () => {
    const s = await create('# Hi')
    expect((await fails('set_site', { site: s.id })).error).toBe('Give title, slug or format')
    const r = await ok('set_site', { site: s.id, title: 'New title', format: 'html' })
    expect(r.site).toMatchObject({
      title: 'New title',
      format: 'html',
      slug: 'my-page',
      draft_digest: digestOf('html', '# Hi'),
    })
    const taken = await create('x', 'Other')
    expect((await fails('set_site', { site: taken.id, slug: 'my-page' })).code).toBe('conflict')
  })
})

describe('publishing and versions', () => {
  test('publish, versions, rollback, restore and unpublish, attributed to the agent', async () => {
    await memory.db.oauthClient.create({ data: { clientId: 'agent', name: 'Claude Code' } })
    const s = await create('v1')
    const p1 = await ok('publish_site', { site: s.id, expected_draft: s.draft_digest })
    expect(p1).toMatchObject({
      version: 1,
      address: 'https://sites.test/ed/my-page',
      site: { published: true, live_version: 1, unpublished_changes: false },
    })
    const u = await ok('update_site', { site: s.id, expected_draft: s.draft_digest, source: 'v2' })
    // Publishing a draft that changed since it was read is refused.
    expect((await fails('publish_site', { site: s.id, expected_draft: s.draft_digest })).code).toBe(
      'stale_draft',
    )
    expect((await ok('publish_site', { site: s.id })).version).toBe(2)

    const { versions } = await ok('list_site_versions', { site: s.id }, 'editor', ['drive.read'])
    expect(versions).toEqual([
      expect.objectContaining({ number: 2, author: 'ed', via: 'Claude Code', live: true }),
      expect.objectContaining({ number: 1, author: 'ed', via: 'Claude Code', live: false }),
    ])
    const v1 = await run('read_site_version', { site: s.id, number: 1 }, 'editor', ['drive.read'])
    expect(v1.structuredContent).toMatchObject({ number: 1, format: 'markdown', text: 'v1' })
    expect(v1.content[0].text).toBe('Version 1 (markdown): lines 1–1 of 1.')
    const paged = await run('read_site_version', { site: s.id, number: 2, offset: 0, limit: 1 })
    expect(paged.content[0].text).toBe('Version 2 (markdown): lines 1–1 of 1.')
    expect((await run('read_site_version', { site: s.id, number: 2, offset: 3 })).content[0].text).toBe(
      'Version 2 (markdown): no lines of 1.',
    )
    expect((await fails('read_site_version', { site: s.id, number: 9 })).error).toBe(
      'Version unavailable',
    )

    const back = await ok('rollback_site', { site: s.id, number: 1 })
    expect(back).toMatchObject({ version: 1, site: { live_version: 1, unpublished_changes: true } })
    expect(stored(s.id).draft).toBe('v2')

    const restored = await ok('restore_site_version', {
      site: s.id,
      number: 1,
      expected_draft: u.site.draft_digest,
    })
    expect(restored.site).toMatchObject({ draft_digest: digestOf('markdown', 'v1') })
    expect(stored(s.id).draft).toBe('v1')
    expect(
      (
        await fails('restore_site_version', {
          site: s.id,
          number: 2,
          expected_draft: u.site.draft_digest,
        })
      ).code,
    ).toBe('stale_draft')

    expect((await ok('unpublish_site', { site: s.id })).site).toMatchObject({
      published: false,
      live_version: null,
    })
    const changes = await memory.db.change.findMany({})
    expect(changes.map((c: { action: string; via: string | null }) => [c.action, c.via])).toEqual([
      ['siteCreate', 'agent'],
      ['sitePublish', 'agent'],
      ['sitePublish', 'agent'],
      ['siteRollback', 'agent'],
      ['siteUnpublish', 'agent'],
    ])
  })

  test('a version published in DevDrive shows no agent', async () => {
    const s = await create('v1')
    await ok('publish_site', { site: s.id })
    await memory.db.siteVersion.update({
      where: { site_number: { site: s.id, number: 1 } },
      data: { via: null },
    })
    const { versions } = await ok('list_site_versions', { site: s.id })
    expect(versions[0].via).toBeNull()
  })
})

describe('sites as drive items', () => {
  test('create_site puts the site in a folder, by path or id', async () => {
    const f = await make('editor', 'Pages', 'folder')
    const r = await ok('create_site', { title: 'In folder', format: 'html', folder: '/My Drive/Pages' })
    expect(memory.tables.item.find((x) => x.id === r.site.id)).toMatchObject({
      kind: 'site',
      parent: f.id,
      name: 'In folder',
    })
    const byId = await ok('create_site', { title: 'By id', format: 'html', folder: f.id })
    expect(memory.tables.item.find((x) => x.id === byId.site.id)!.parent).toBe(f.id)
    const file = await make('editor', 'note.txt')
    expect(await fails('create_site', { title: 'X', format: 'html', folder: file.id })).toMatchObject({
      code: 'invalid',
    })
  })
  test('sites shared through a folder are listed with what the person can do', async () => {
    const f = await make('stranger', 'Shared', 'folder')
    const theirs = (await ok('create_site', { title: 'T', format: 'html', folder: f.id }, 'stranger'))
      .site
    await share(f.id, 'editor')
    const { sites } = await ok('list_sites', {}, 'editor', ['drive.read'])
    expect(sites).toMatchObject([{ id: theirs.id, can_edit: false, address: 'https://sites.test/st/t' }])
    expect(
      await fails('update_site', { site: theirs.id, expected_draft: theirs.draft_digest, source: 'y' }),
    ).toMatchObject({ code: 'forbidden' })
  })
  test('item tools see sites, and point to the site tools for their content', async () => {
    const s = await create('# Hi')
    const item = await ok('get_item', { item: s.id }, 'editor', ['drive.read'])
    expect(item).toMatchObject({
      kind: 'site',
      site: { address: s.address, published: false, live_version: null },
    })
    const read = await fails('read_file', { item: s.id }, 'editor', ['drive.read'])
    expect(read.error).toContain('get_site')
    const found = await ok('search', { query: 'My Page', kind: 'site' }, 'editor', ['drive.read'])
    expect(found.results.map((x: { item: { id: string } }) => x.item.id)).toEqual([s.id])
  })
  test('copy_item duplicates a site as an unpublished copy', async () => {
    const s = await create('# Hi')
    await ok('publish_site', { site: s.id })
    const { item } = await ok('copy_item', { item: s.id })
    expect(item).toMatchObject({ kind: 'site', name: 'Copy of My Page' })
    expect(stored(item.id)).toMatchObject({ slug: 'my-page-copy', live: null, draft: '# Hi' })
  })
  test('agents can’t trash or restore a published site, or a folder holding one', async () => {
    const f = await make('editor', 'Pages', 'folder')
    const draft = (await ok('create_site', { title: 'Draft', format: 'html', folder: f.id })).site
    await ok('trash_item', { item: draft.id })
    await ok('restore_item', { item: draft.id })
    const live = (await ok('create_site', { title: 'Live', format: 'html', folder: f.id })).site
    await ok('publish_site', { site: live.id })
    for (const id of [live.id, f.id]) {
      const refused = await fails('trash_item', { item: id })
      expect(refused).toMatchObject({ code: 'forbidden' })
      expect(refused.error).toContain('offline')
    }
    expect(memory.tables.item.find((x) => x.id === live.id)!.trashed).toBeNull()
    // The person trashes it in DevDrive; agents can't bring it back online either.
    memory.tables.item.find((x) => x.id === f.id)!.trashed = new Date()
    expect(await fails('restore_item', { item: f.id })).toMatchObject({ code: 'forbidden' })
  })
})

describe('when Sites are turned off', () => {
  test('sites can be listed but nothing else', async () => {
    const s = await create('x')
    await memory.db.instance.update({ where: { id: 1 }, data: { sites: false } })
    const list = await ok('list_sites')
    expect(list).toMatchObject({ enabled: false, sites: [expect.objectContaining({ id: s.id })] })
    expect(list.note).toContain('turned Sites off')
    for (const [tool, args] of [
      ['get_site', { site: s.id }],
      ['publish_site', { site: s.id }],
      ['create_site', { title: 'New', format: 'html' }],
    ] as const) {
      const f = await fails(tool, args)
      expect(f).toMatchObject({ error: 'Sites are turned off on this server', code: 'forbidden' })
      expect(f.hint).toContain('turning Sites back on')
    }
  })
})

test('every result carries text for clients that ignore structured content', async () => {
  const s = await create('x')
  const r: Result = await run('publish_site', { site: s.id })
  expect(JSON.parse(r.content[0].text!)).toEqual(r.structuredContent)
})

describe('files sites', () => {
  const files = async (title = 'My App') => (await ok('create_site', { title, format: 'files' })).site
  const page = { path: 'index.html', text: '<h1>Hi</h1>\n<p>There</p>\n' }
  beforeEach(() => vi.stubEnv('BETTER_AUTH_SECRET', 's'.repeat(32)))

  test('are created empty, with the base path a build needs', async () => {
    const s = await files()
    expect(s).toMatchObject({
      format: 'files',
      address: 'https://sites.test/ed/my-app',
      base_path: '/ed/my-app',
      draft_digest: null,
      published: false,
    })
    expect((await create()).base_path).toBeUndefined()
    const f = await fails('create_site', { title: 'B', format: 'files', source: 'x' })
    expect(f.error).toContain('starts empty')
    expect(await ok('list_site_files', { site: s.id })).toMatchObject({ version: null, files: [] })
  })

  test('push_site_build gives a command for this site, attributed to the agent', async () => {
    const s = await files()
    const r = await ok('push_site_build', { site: s.id, folder: 'dist', message: 'v1' })
    expect(r.base_path).toBe('/ed/my-app')
    expect(r.command).toContain("tar -czf - -C 'dist' .")
    const body = /ddsite_([\w-]+)\./.exec(r.command)![1]
    expect(JSON.parse(Buffer.from(body, 'base64url').toString())).toMatchObject({
      site: s.id,
      user: 'editor',
      client: 'agent',
      publish: false,
      message: 'v1',
    })
    const other = await create()
    expect((await fails('push_site_build', { site: other.id })).error).toContain('single page')
    expect((await fails('push_site_build', { site: s.id }, 'stranger')).code).toBe('unavailable')
  })

  test('push_site_files stores versions that can be listed, read, published and rolled back', async () => {
    const s = await files()
    const first = await ok('push_site_files', {
      site: s.id,
      files: [page, { path: 'logo.png', base64: 'iVAAAQ==' }],
      message: 'Start',
    })
    expect(first).toMatchObject({ version: 1, changed: true, files: 2, site: { published: false } })
    const second = await ok('push_site_files', {
      site: s.id,
      files: [{ path: 'js/a.js', text: 'one\ntwo\nthree' }],
      remove: ['logo.png'],
      expected_draft: first.site.draft_digest,
      publish: true,
    })
    expect(second).toMatchObject({ version: 2, site: { live_version: 2 } })
    expect(
      await ok('push_site_files', {
        site: s.id,
        files: [page],
        expected_draft: second.site.draft_digest,
      }),
    ).toMatchObject({ version: 2, changed: false })
    expect(await ok('list_site_files', { site: s.id, limit: 1 })).toMatchObject({
      version: 2,
      files: [{ path: 'index.html' }],
      total: 2,
      next_offset: 1,
    })
    expect(
      await ok('read_site_file', { site: s.id, path: 'js/a.js', offset: 1, limit: 1 }),
    ).toMatchObject({ version: 2, text: 'two', total_lines: 3, next_offset: 2 })
    const logo = await ok('read_site_file', { site: s.id, path: 'logo.png', version: 1 })
    expect(logo).toMatchObject({ type: 'image/png', size: 4 })
    expect(logo.text).toBeUndefined()
    await ok('rollback_site', { site: s.id, number: 1 })
    expect(await ok('get_site', { site: s.id })).toMatchObject({
      live_version: 1,
      unpublished_changes: true,
      versions: 2,
      base_path: '/ed/my-app',
    })
    expect((await ok('publish_site', { site: s.id })).version).toBe(2)
    expect((await ok('list_site_versions', { site: s.id })).versions[1]).toMatchObject({
      files: 2,
      message: 'Start',
    })
  })

  test('stale changes and page tools are refused with a way forward', async () => {
    const s = await files()
    const { site } = await ok('push_site_files', { site: s.id, files: [page] })
    await ok('push_site_files', { site: s.id, files: [{ path: 'b.txt', text: 'b' }] })
    const stale = { site: s.id, files: [page], expected_draft: site.draft_digest }
    expect((await fails('push_site_files', stale)).code).toBe('stale_draft')
    const edit = { site: s.id, source: 'x', expected_draft: site.draft_digest }
    expect((await fails('update_site', edit)).error).toContain('push_site_build')
  })

  test('publishing with a push needs Publish sites, asked for up front', async () => {
    const s = await files()
    for (const [tool, args] of [
      ['push_site_files', { files: [page] }],
      ['push_site_build', {}],
    ] as const) {
      expect((await callAs(tool, { site: s.id, ...args }, WRITE)).status).toBe(200)
      const r = await callAs(tool, { site: s.id, ...args, publish: true }, WRITE)
      expect(r.status).toBe(403)
      expect(r.headers.get('www-authenticate')).toContain('scope="drive.read drive.write sites.publish"')
    }
  })
})
