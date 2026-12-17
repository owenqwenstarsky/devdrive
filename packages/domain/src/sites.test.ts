import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
// Rendering is real; a test can hook into it to change the draft while a publish is in flight.
const hooks = vi.hoisted(() => ({ during: undefined as undefined | (() => void) }))
vi.mock('../../sites/src/render', async (actual) => {
  const real = (await actual()) as typeof import('../../sites/src/render')
  return {
    ...real,
    renderSite: (input: Parameters<typeof real.renderSite>[0]) => {
      hooks.during?.()
      return real.renderSite(input)
    },
  }
})
import { memory } from '../../database/src/memory'
import { setup, user, type Who } from '../../storage/src/fixture'
import { digestOf, siteCommand } from './sites'
import { actingVia } from './attribution'
import { sitesUrl } from './sitesConfig'
import { quota } from './access'
import { list } from './items'
import { db } from '../../database/src/client'
import { SITE_LIMIT, SITES_PER_USER, VERSION_KEEP } from '../../sites/src/rules'
import type { SiteDetail, SiteSummary, SiteVersionInfo } from '../../contracts/src/client'

const ORIGIN = 'https://sites.example.ts.net'
beforeEach(() => {
  setup()
  vi.stubEnv('SITES_URL', ORIGIN)
  vi.stubEnv('PUBLIC_URL', 'https://drive.example.ts.net')
  hooks.during = undefined
})
afterEach(() => vi.unstubAllEnvs())

const run = <T = SiteSummary>(who: Who, op: string, b: object = {}) =>
  siteCommand(user(who), { op, ...b }) as Promise<T>
const create = (who: Who = 'editor', b: object = {}) =>
  run<SiteDetail>(who, 'create', { title: 'Notes', slug: 'notes', format: 'markdown', ...b })
const changes = () => memory.tables.change.map((c) => c.action)

describe('setup and routing', () => {
  test('every op is unavailable without a sites address', async () => {
    vi.stubEnv('SITES_URL', '')
    await expect(run('editor', 'list')).rejects.toMatchObject({ status: 404, code: 'unavailable' })
    await expect(run('admin', 'all')).rejects.toMatchObject({ status: 404 })
  })
  test('unknown ops are rejected, and inherited names are not ops', async () => {
    await expect(run('editor', 'nope')).rejects.toMatchObject({ status: 400 })
    await expect(run('editor', 'toString')).rejects.toMatchObject({ status: 400 })
    await expect(siteCommand(user('editor'), {})).rejects.toThrow()
  })
})

describe('creating', () => {
  test('creates a draft site with a trimmed title and an address', async () => {
    const d = await create('editor', { title: '  My notes ', source: '# Hi' })
    expect(d).toMatchObject({
      title: 'My notes',
      slug: 'notes',
      format: 'markdown',
      live: null,
      changed: true,
      address: ORIGIN + '/ed/notes',
      bytes: 4,
      draft: '# Hi',
      versions: 0,
    })
    expect(memory.tables.site[0].digest).toBe(digestOf('markdown', '# Hi'))
    expect(changes()).toEqual(['siteCreate'])
    const empty = await create('editor', { slug: 'empty' })
    expect(empty.changed).toBe(false)
  })
  test('validates title, slug and format', async () => {
    await expect(create('editor', { title: '   ' })).rejects.toMatchObject({ name: 'ZodError' })
    await expect(create('editor', { slug: 'Bad Slug' })).rejects.toMatchObject({ name: 'ZodError' })
    await expect(create('editor', { format: 'pdf' })).rejects.toMatchObject({ name: 'ZodError' })
  })
  test('slugs are unique per owner, not across owners', async () => {
    await create('editor')
    await expect(create('editor')).rejects.toMatchObject({ status: 409, code: 'conflict' })
    await expect(create('viewer')).resolves.toMatchObject({ address: ORIGIN + '/vi/notes' })
  })
  test('one account can have at most the site limit', async () => {
    for (let i = 0; i < SITES_PER_USER; i++)
      memory.tables.site.push({ id: 's' + i, owner: 'editor', slug: 'x' + i })
    await expect(create('editor')).rejects.toMatchObject({ status: 409, code: 'conflict' })
  })
  test('size and quota limits apply', async () => {
    await expect(create('editor', { source: 'x'.repeat(SITE_LIMIT + 1) })).rejects.toMatchObject({
      status: 413,
      code: 'too_large',
    })
    memory.tables.user.find((u) => u.id === 'editor')!.quota = 3n
    await expect(create('editor', { source: 'four' })).rejects.toMatchObject({ code: 'quota' })
  })
})

describe('drafts', () => {
  test('saving updates the draft without writing a change event', async () => {
    const d = await create('editor', { source: 'a' })
    const before = changes().length
    const sum = await run('editor', 'save', { id: d.id, source: 'é' })
    expect(sum).toMatchObject({ bytes: 2, changed: true })
    expect(changes()).toHaveLength(before)
    expect((await run<SiteDetail>('editor', 'get', { id: d.id })).draft).toBe('é')
  })
  test('other accounts can’t see or change a site', async () => {
    const d = await create('editor')
    for (const op of ['get', 'save', 'publish', 'unpublish', 'versions', 'delete', 'settings'])
      await expect(run('viewer', op, { id: d.id, source: 'x' })).rejects.toMatchObject({
        status: 404,
      })
    await expect(run('editor', 'get', { id: 'missing' })).rejects.toMatchObject({ status: 404 })
  })
  test('growing a draft needs quota; shrinking always works', async () => {
    const d = await create('editor', { source: 'abcdef' })
    memory.tables.user.find((u) => u.id === 'editor')!.quota = 6n
    await expect(run('editor', 'save', { id: d.id, source: 'abcdefg' })).rejects.toMatchObject({
      code: 'quota',
    })
    memory.tables.user.find((u) => u.id === 'editor')!.quota = 1n
    await expect(run('editor', 'save', { id: d.id, source: 'ab' })).resolves.toMatchObject({
      bytes: 2,
    })
  })
  test('oversized drafts are refused', async () => {
    const d = await create('editor')
    await expect(
      run('editor', 'save', { id: d.id, source: 'é'.repeat(SITE_LIMIT / 2 + 1) }),
    ).rejects.toMatchObject({ status: 413 })
  })
})

describe('publishing', () => {
  test('publish stores a rendered version and makes it live', async () => {
    const d = await create('editor', { title: 'Notes', source: '# Hello' })
    const sum = await run('editor', 'publish', { id: d.id })
    expect(sum).toMatchObject({ live: 1, changed: false })
    const v = memory.tables.siteVersion[0]
    expect(v).toMatchObject({ site: d.id, number: 1, format: 'markdown', source: '# Hello' })
    expect(v.html).toContain('<h1>Hello</h1>')
    expect(v.html).toContain('<title>Notes</title>')
    expect(v.bytes).toBe(7 + Buffer.byteLength(v.html))
    expect(v.author).toBe('editor')
    expect(changes()).toContain('sitePublish')
    const edited = await run('editor', 'save', { id: d.id, source: '# Hello again' })
    expect(edited).toMatchObject({ live: 1, changed: true })
    expect(await run('editor', 'publish', { id: d.id })).toMatchObject({ live: 2, changed: false })
    const listed = await run<{ sites: SiteSummary[] }>('editor', 'list')
    expect(listed.sites).toMatchObject([{ id: d.id, live: 2, changed: false }])
  })
  test('HTML is stored as written', async () => {
    const d = await create('editor', { format: 'html', source: '<p>raw</p>' })
    await run('editor', 'publish', { id: d.id })
    expect(memory.tables.siteVersion[0].html).toBe('<p>raw</p>')
  })
  test('a draft that changes while publishing is not published', async () => {
    const d = await create('editor', { source: 'one' })
    hooks.during = () => {
      const row = memory.tables.site[0]
      row.draft = 'two'
      row.digest = digestOf('markdown', 'two')
    }
    await expect(run('editor', 'publish', { id: d.id })).rejects.toMatchObject({ status: 409 })
    expect(memory.tables.siteVersion).toHaveLength(0)
    hooks.during = undefined
    await expect(run('viewer', 'publish', { id: d.id })).rejects.toMatchObject({ status: 404 })
  })
  test('publishing keeps the newest versions and the live one', async () => {
    const d = await create('editor', { source: 'v' })
    for (let i = 1; i <= VERSION_KEEP; i++) {
      await run('editor', 'save', { id: d.id, source: 'v' + i })
      await run('editor', 'publish', { id: d.id })
    }
    expect(memory.tables.siteVersion).toHaveLength(VERSION_KEEP)
    await run('editor', 'rollback', { id: d.id, number: 1 })
    await run('editor', 'save', { id: d.id, source: 'next' })
    await run('editor', 'publish', { id: d.id })
    const numbers = memory.tables.siteVersion.map((v) => v.number).sort((a, b) => a - b)
    expect(numbers).toHaveLength(VERSION_KEEP)
    expect(numbers[0]).toBe(2)
    expect(numbers.at(-1)).toBe(VERSION_KEEP + 1)
  })
  test('publishing needs quota for the new version', async () => {
    const d = await create('editor', { source: '# Hi' })
    memory.tables.user.find((u) => u.id === 'editor')!.quota = 10n
    await expect(run('editor', 'publish', { id: d.id })).rejects.toMatchObject({ code: 'quota' })
  })
  test('unpublish, versions, version, rollback and restore', async () => {
    const d = await create('editor', { format: 'html', source: '<p>1</p>' })
    await run('editor', 'publish', { id: d.id })
    await run('editor', 'settings', { id: d.id, format: 'markdown' })
    await run('editor', 'save', { id: d.id, source: '# 2' })
    await run('editor', 'publish', { id: d.id })

    const { versions } = await run<{ versions: SiteVersionInfo[] }>('editor', 'versions', {
      id: d.id,
    })
    expect(versions).toMatchObject([
      { number: 2, format: 'markdown', author: 'ed', live: true },
      { number: 1, format: 'html', author: 'ed', live: false },
    ])
    expect(typeof versions[0].created).toBe('string')
    await expect(run('editor', 'version', { id: d.id, number: 1 })).resolves.toEqual({
      number: 1,
      format: 'html',
      source: '<p>1</p>',
    })
    await expect(run('editor', 'version', { id: d.id, number: 9 })).rejects.toMatchObject({
      status: 404,
    })

    // Rollback changes what's live, not the draft.
    expect(await run('editor', 'rollback', { id: d.id, number: 1 })).toMatchObject({
      live: 1,
      changed: true,
    })
    expect((await run<SiteDetail>('editor', 'get', { id: d.id })).draft).toBe('# 2')
    await expect(run('editor', 'rollback', { id: d.id, number: 9 })).rejects.toMatchObject({
      status: 404,
    })

    // Restore copies a version, with its format, into the draft.
    const restored = await run<SiteDetail>('editor', 'restore', { id: d.id, number: 1 })
    expect(restored).toMatchObject({ draft: '<p>1</p>', format: 'html', changed: false, versions: 2 })
    await expect(run('editor', 'restore', { id: d.id, number: 9 })).rejects.toMatchObject({
      status: 404,
    })

    expect(await run('editor', 'unpublish', { id: d.id })).toMatchObject({ live: null })
    expect(changes()).toEqual(expect.arrayContaining(['siteUnpublish', 'siteRollback', 'siteSettings']))
  })
  test('version authors that no longer exist show no handle', async () => {
    const d = await create('editor')
    await run('editor', 'publish', { id: d.id })
    memory.tables.siteVersion[0].author = 'gone'
    const { versions } = await run<{ versions: SiteVersionInfo[] }>('editor', 'versions', {
      id: d.id,
    })
    expect(versions[0].author).toBe('')
  })
  test('restore needs quota when the draft grows', async () => {
    const d = await create('editor', { source: 'a long first version' })
    await run('editor', 'publish', { id: d.id })
    await run('editor', 'save', { id: d.id, source: 'x' })
    memory.tables.user.find((u) => u.id === 'editor')!.quota = 1n
    await expect(run('editor', 'restore', { id: d.id, number: 1 })).rejects.toMatchObject({
      code: 'quota',
    })
  })
})

describe('drafts changed elsewhere', () => {
  const stale = { status: 409, code: 'stale_draft' }
  test('every summary carries the draft’s digest', async () => {
    const d = await create('editor', { source: '# Hi' })
    expect(d.digest).toBe(digestOf('markdown', '# Hi'))
    const saved = await run('editor', 'save', { id: d.id, source: '# Bye' })
    expect(saved.digest).toBe(digestOf('markdown', '# Bye'))
    const { sites } = await run<{ sites: SiteSummary[] }>('editor', 'list')
    expect(sites[0].digest).toBe(saved.digest)
    // A format change is a change to the draft too.
    const html = await run('editor', 'settings', { id: d.id, format: 'html' })
    expect(html.digest).toBe(digestOf('html', '# Bye'))
  })
  test('a save based on an older draft is refused and changes nothing', async () => {
    const d = await create('editor', { source: 'mine' })
    const theirs = await run('editor', 'save', { id: d.id, source: 'theirs', base: d.digest })
    await expect(
      run('editor', 'save', { id: d.id, source: 'mine again', base: d.digest }),
    ).rejects.toMatchObject({ ...stale, details: { digest: theirs.digest } })
    expect((await run<SiteDetail>('editor', 'get', { id: d.id })).draft).toBe('theirs')
    // Saving with the current digest works; leaving it out saves as before.
    await run('editor', 'save', { id: d.id, source: 'merged', base: theirs.digest })
    await run('editor', 'save', { id: d.id, source: 'blind' })
    expect((await run<SiteDetail>('editor', 'get', { id: d.id })).draft).toBe('blind')
    await expect(
      run('editor', 'save', { id: d.id, source: 'x', base: 'not-a-digest' }),
    ).rejects.toMatchObject({ name: 'ZodError' })
  })
  test('publishing and restoring check the draft the caller saw', async () => {
    const d = await create('editor', { source: 'one' })
    await run('editor', 'publish', { id: d.id, base: d.digest })
    const two = await run('editor', 'save', { id: d.id, source: 'two' })
    await expect(run('editor', 'publish', { id: d.id, base: d.digest })).rejects.toMatchObject(stale)
    expect(memory.tables.siteVersion).toHaveLength(1)
    await expect(
      run('editor', 'restore', { id: d.id, number: 1, base: d.digest }),
    ).rejects.toMatchObject(stale)
    expect((await run<SiteDetail>('editor', 'get', { id: d.id })).draft).toBe('two')
    expect(await run('editor', 'publish', { id: d.id, base: two.digest })).toMatchObject({ live: 2 })
    const restored = await run<SiteDetail>('editor', 'restore', {
      id: d.id,
      number: 1,
      base: two.digest,
    })
    expect(restored.draft).toBe('one')
  })
  test('settings check the draft the caller saw', async () => {
    const d = await create('editor', { source: 'one' })
    const two = await run('editor', 'save', { id: d.id, source: 'two' })
    await expect(
      run('editor', 'settings', { id: d.id, format: 'html', base: d.digest }),
    ).rejects.toMatchObject({ ...stale, details: { digest: two.digest } })
    expect(memory.tables.site[0].format).toBe('markdown')
    const html = await run('editor', 'settings', { id: d.id, format: 'html', base: two.digest })
    expect(html.digest).toBe(digestOf('html', 'two'))
  })
})

describe('agents', () => {
  const CLIENT = 'https://claude.example/client.json'
  test('a version published through an agent records it, and the list names it', async () => {
    memory.tables.oauthClient.push({ id: 'c1', clientId: CLIENT, name: ' Claude Code ' })
    const d = await create('editor', { source: 'one' })
    await actingVia(CLIENT, () => run('editor', 'publish', { id: d.id }))
    await run('editor', 'save', { id: d.id, source: 'two' })
    await run('editor', 'publish', { id: d.id })
    await actingVia('removed-client', async () => {
      await run('editor', 'save', { id: d.id, source: 'three' })
      await run('editor', 'publish', { id: d.id })
    })
    expect(memory.tables.siteVersion.map((v) => v.via)).toEqual([CLIENT, null, 'removed-client'])
    const { versions } = await run<{ versions: SiteVersionInfo[] }>('editor', 'versions', {
      id: d.id,
    })
    expect(versions.map((v) => [v.number, v.author, v.via])).toEqual([
      [3, 'ed', 'an agent'],
      [2, 'ed', null],
      [1, 'ed', 'Claude Code'],
    ])
    // Site events record the agent too, through the change log.
    expect(
      memory.tables.change.filter((c) => c.action === 'sitePublish').map((c) => c.via ?? null),
    ).toEqual([CLIENT, null, 'removed-client'])
  })
})

describe('settings and delete', () => {
  test('title, slug and format change; taken slugs are refused', async () => {
    const d = await create('editor')
    await create('editor', { slug: 'other' })
    await expect(run('editor', 'settings', { id: d.id, slug: 'other' })).rejects.toMatchObject({
      status: 409,
    })
    const sum = await run('editor', 'settings', { id: d.id, title: 'New', slug: 'new' })
    expect(sum).toMatchObject({ title: 'New', slug: 'new', address: ORIGIN + '/ed/new' })
    expect(await run('editor', 'settings', { id: d.id, slug: 'new' })).toMatchObject({ slug: 'new' })
    await run('editor', 'publish', { id: d.id })
    expect(await run('editor', 'settings', { id: d.id, format: 'html' })).toMatchObject({
      format: 'html',
      changed: true,
    })
  })
  test('delete removes the site and its versions', async () => {
    const d = await create('editor')
    await run('editor', 'publish', { id: d.id })
    await expect(run('editor', 'delete', { id: d.id })).resolves.toEqual({ ok: true })
    expect(memory.tables.site).toHaveLength(0)
    expect(memory.tables.siteVersion).toHaveLength(0)
    expect(changes()).toContain('siteDelete')
  })
})

describe('instance switch and administration', () => {
  test('turned off, owners can list but nothing else; administrators still manage', async () => {
    const d = await create('editor')
    await expect(run('editor', 'enable', { value: false })).rejects.toMatchObject({ status: 403 })
    await expect(run('admin', 'enable', { value: false })).resolves.toEqual({ enabled: false })
    await expect(run('editor', 'list')).resolves.toMatchObject({ sites: [{ id: d.id }] })
    await expect(run('editor', 'get', { id: d.id })).rejects.toMatchObject({
      status: 403,
      message: 'Sites are turned off on this server',
    })
    await expect(run('admin', 'all')).resolves.toMatchObject({ enabled: false })
    await run('admin', 'enable', { value: true })
    expect(changes()).toEqual(expect.arrayContaining(['sitesOff', 'sitesOn']))
  })
  test('administrators see every site with its owner and can unpublish or delete it', async () => {
    const a = await create('editor')
    await run('editor', 'publish', { id: a.id })
    const b = await create('viewer', { slug: 'b' })
    memory.tables.site.push({
      id: 'orphan',
      owner: 'gone',
      slug: 'o',
      title: 'Orphan',
      format: 'html',
      draft: '',
      draftBytes: 0,
      digest: '',
      live: null,
      created: new Date(),
      edited: new Date(),
    })
    await expect(run('viewer', 'all')).rejects.toMatchObject({ status: 403 })
    const all = await run<{ enabled: boolean; url: string; sites: any[] }>('admin', 'all')
    expect(all.enabled).toBe(true)
    expect(all.url).toBe(ORIGIN)
    expect(all.sites.map((x) => [x.id, x.owner.handle, x.live])).toEqual(
      expect.arrayContaining([
        [a.id, 'ed', 1],
        [b.id, 'vi', null],
        ['orphan', '', null],
      ]),
    )
    await expect(run('admin', 'adminUnpublish', { id: a.id })).resolves.toEqual({ ok: true })
    expect(memory.tables.site.find((s) => s.id === a.id)!.live).toBeNull()
    await expect(run('admin', 'adminDelete', { id: b.id })).resolves.toEqual({ ok: true })
    await expect(run('admin', 'adminDelete', { id: b.id })).rejects.toMatchObject({ status: 404 })
    await expect(run('admin', 'adminUnpublish', { id: b.id })).rejects.toMatchObject({
      status: 404,
    })
    expect(changes()).toEqual(expect.arrayContaining(['siteAdminUnpublish', 'siteAdminDelete']))
  })
})

describe('state and quota', () => {
  test('the inventory offers Sites only with a valid sites address', async () => {
    const state = () => list(user('editor'), new URLSearchParams())
    expect(await state()).toMatchObject({ sites: { url: ORIGIN, enabled: true } })
    memory.tables.instance[0].sites = false
    expect(await state()).toMatchObject({ sites: { url: ORIGIN, enabled: false } })
    vi.stubEnv('SITES_URL', 'https://drive.example.ts.net')
    expect(await state()).not.toHaveProperty('sites')
  })
  test('site drafts and versions count toward the owner’s quota', async () => {
    const d = await create('editor', { source: 'abc' })
    expect((await quota(db as never, 'editor', 0n)).used).toBe(3n)
    await run('editor', 'publish', { id: d.id })
    const v = memory.tables.siteVersion[0]
    expect((await quota(db as never, 'editor', 0n)).used).toBe(3n + BigInt(v.bytes))
    expect((await quota(db as never, 'viewer', 0n)).used).toBe(0n)
  })
})

describe('sitesUrl', () => {
  test('accepts only a bare http(s) origin different from PUBLIC_URL', () => {
    const p = 'https://drive.example.ts.net'
    expect(sitesUrl({ SITES_URL: 'https://sites.example.ts.net/', PUBLIC_URL: p })).toBe(ORIGIN)
    expect(sitesUrl({ SITES_URL: ' http://localhost:3100 ' })).toBe('http://localhost:3100')
    expect(sitesUrl({ SITES_URL: 'https://drive.example.ts.net:443', PUBLIC_URL: p })).toBeNull()
    expect(sitesUrl({ SITES_URL: 'https://drive.example.ts.net:8443', PUBLIC_URL: p })).toBe(
      'https://drive.example.ts.net:8443',
    )
    expect(sitesUrl({ SITES_URL: ORIGIN, PUBLIC_URL: 'not a url' })).toBe(ORIGIN)
    for (const bad of [
      '',
      undefined,
      'nope',
      'ftp://sites.example',
      'https://sites.example/path',
      'https://sites.example/?q',
      'https://sites.example/#x',
      'https://user:pw@sites.example',
    ])
      expect(sitesUrl({ SITES_URL: bad })).toBeNull()
    vi.stubEnv('SITES_URL', ORIGIN)
    expect(sitesUrl()).toBe(ORIGIN)
  })
})
