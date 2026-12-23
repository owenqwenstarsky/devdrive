// Files sites: pushing builds as archives or single files, versions, publishing and rolling back,
// sharing contents between versions, limits, downloads, and upload commands. In-memory database; the
// archives are real.
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
import { memory } from '../../database/src/memory'
import { setup, user, type Who } from '../../storage/src/fixture'
import { readArchive } from '../../sites/src/archive'
import { VERSION_KEEP } from '../../sites/src/rules'
import { tarBlob } from '../../sites/src/tar'
import type {
  SiteDetail,
  SiteFileContent,
  SiteFiles,
  SitePush,
  SiteSummary,
  SiteUpload,
  SiteVersionInfo,
} from '../../contracts/src/client'
import { quota } from './access'
import { actingVia } from './attribution'
import { command, list } from './items'
import { downloadFiles, pushArchive, type PushOptions } from './siteFiles'
import { siteCommand } from './sites'
import { PUSHES_AT_ONCE, receive, UPLOAD_MINUTES, uploadSite } from './siteUpload'

beforeEach(() => {
  setup()
  vi.stubEnv('SITES_URL', 'https://sites.test')
  vi.stubEnv('PUBLIC_URL', 'https://drive.test')
  vi.stubEnv('BETTER_AUTH_SECRET', 's'.repeat(32))
  ;(globalThis as { [k: symbol]: Map<string, number[]> | undefined })[
    Symbol.for('devdrive.auth.attempts')
  ]?.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

const run = <T = SiteSummary>(who: Who, op: string, b: object = {}) =>
  siteCommand(user(who), { op, ...b }) as Promise<T>
const create = async (b: object = {}, who: Who = 'editor') =>
  (await run<SiteDetail>(who, 'create', { title: 'App', slug: 'app', format: 'files', ...b })).id
const pack = async (files: Record<string, string>) =>
  gzipSync(
    Buffer.from(
      await tarBlob(
        Object.entries(files).map(([path, s]) => ({ path, file: new Blob([s]) })),
      ).arrayBuffer(),
    ),
  )
async function* chunks(data: Uint8Array) {
  for (let i = 0; i < data.length; i += 700) yield data.subarray(i, i + 700)
}
const push = async (
  id: string,
  files: Record<string, string>,
  o: PushOptions = {},
  who: Who = 'editor',
) => pushArchive(user(who), id, chunks(await pack(files)), o)
const build = (n = 1) => ({
  'index.html': '<script src="/ed/app/a.js"></script>' + n,
  'a.js': 'shared',
  [`b-${n}.js`]: 'only ' + n,
})
const paths = async (id: string, number?: number) =>
  (await run<SiteFiles>('editor', 'files', { id, number })).files.map((f) => f.path)
const actions = () => memory.tables.change.map((c) => c.action)
const blobs = () => memory.tables.siteBlob.length
const setQuota = (n: bigint) => (memory.tables.user.find((u) => u.id === 'editor')!.quota = n)

describe('pushing an archive', () => {
  test('stores a version without publishing it, then publishes on request', async () => {
    const id = await create()
    const before = await run<SiteDetail>('editor', 'get', { id })
    expect(before).toMatchObject({ format: 'files', digest: '', live: null, changed: false, bytes: 0 })
    const r = await push(id, build(), { message: 'First build' })
    expect(r).toMatchObject({ version: 1, created: true, files: 3, notes: [] })
    expect(r.site).toMatchObject({ live: null, changed: true, address: 'https://sites.test/ed/app' })
    const size = Object.values(build()).join('').length
    expect(r.site.bytes).toBe(size)
    expect(memory.tables.item.find((x) => x.id === id)!.size).toBe(BigInt(size))
    expect(await paths(id)).toEqual(['a.js', 'b-1.js', 'index.html'])
    const live = await run('editor', 'publish', { id, base: r.site.digest })
    expect(live).toMatchObject({ live: 1, changed: false })
    expect(actions()).toEqual(['siteCreate', 'sitePush', 'sitePublish'])
    const { versions } = await run<{ versions: SiteVersionInfo[] }>('editor', 'versions', { id })
    expect(versions).toMatchObject([
      { number: 1, format: 'files', files: 3, message: 'First build', author: 'ed', live: true },
    ])
  })
  test('can publish at once; an identical build adds no version', async () => {
    const id = await create()
    expect(await push(id, build(), { publish: true })).toMatchObject({ version: 1, site: { live: 1 } })
    expect(await push(id, build(2))).toMatchObject({ version: 2, site: { live: 1, changed: true } })
    const again = await push(id, build(2), { publish: true })
    expect(again).toMatchObject({ version: 2, created: false, site: { live: 2, changed: false } })
    expect(memory.tables.siteVersion).toHaveLength(2)
    await expect(run('editor', 'rollback', { id, number: 1 })).resolves.toMatchObject({
      live: 1,
      changed: true,
    })
  })
  test('unwraps the build folder, and leaves out secrets and clutter', async () => {
    const id = await create()
    const r = await push(id, {
      'out/index.html': 'hi',
      'out/x/y.css': 'a{}',
      'out/.env.local': 'KEY=1',
      'out/.git/HEAD': 'ref',
      'out/._index.html': 'mac',
      '__MACOSX/._out': 'mac',
    })
    expect(await paths(id)).toEqual(['index.html', 'x/y.css'])
    expect(r.notes).toHaveLength(1)
    expect(r.notes[0]).toContain('Left out 2 files')
    expect(JSON.stringify(memory.tables.siteFile)).not.toContain('.env')
  })
  test('tells about builds for another address, and won’t publish one without index.html', async () => {
    const id = await create()
    const r = await push(id, { 'index.html': '<script src="/_next/static/x.js"></script>' })
    expect(r.notes[0]).toContain("basePath: '/ed/app'")
    const source = { 'package.json': '{}', 'src/a.ts': 'x' }
    await expect(push(id, source, { publish: true })).rejects.toMatchObject({ status: 400 })
    expect(memory.tables.siteVersion).toHaveLength(1)
    expect((await push(id, source)).notes.join()).toContain('project’s source')
    await expect(run('editor', 'publish', { id })).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('index.html'),
    })
  })
  test('bad paths and empty archives are refused, and nothing is left behind', async () => {
    const id = await create()
    await expect(push(id, { 'ok.txt': 'x', '../up.txt': 'y' })).rejects.toMatchObject({ status: 400 })
    await expect(push(id, {})).rejects.toMatchObject({ message: 'There are no files to push' })
    await expect(push(id, { '.env': 'x' })).rejects.toMatchObject({ status: 400 })
    expect(blobs()).toBe(0)
    expect(memory.tables.siteVersion).toHaveLength(0)
  })
  test('needs edit access, a files site and Sites turned on', async () => {
    const id = await create()
    await expect(push(id, build(), {}, 'viewer')).rejects.toMatchObject({ status: 404 })
    memory.tables.grant.push({ item: id, user: 'viewer', edit: false, comment: false })
    await expect(push(id, build(), {}, 'viewer')).rejects.toMatchObject({ status: 403 })
    expect((await run<SiteFiles>('viewer', 'files', { id })).number).toBeNull()
    const page = await create({ slug: 'page', format: 'markdown' })
    await expect(push(page, build())).rejects.toMatchObject({ status: 400 })
    memory.tables.instance[0].sites = false
    await expect(push(id, build())).rejects.toMatchObject({ status: 403 })
  })
})

describe('storage', () => {
  test('versions share contents, and quota counts each once', async () => {
    const id = await create()
    await push(id, build(1))
    await push(id, build(2))
    // index.html and b-*.js differ, a.js is shared.
    expect(blobs()).toBe(5)
    const stored = memory.tables.siteBlob.reduce((n, b) => n + Number(b.size), 0)
    expect((await quota(memory.db, 'editor', 0n)).used).toBe(BigInt(stored))
  })
  test('over quota the push fails and its contents go', async () => {
    const id = await create()
    setQuota(10n)
    await expect(push(id, build())).rejects.toMatchObject({ code: 'quota' })
  })
  test('old versions go with the contents only they used, but never the live one', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 7200000 })
    const id = await create()
    await push(id, build(1), { publish: true })
    for (let n = 2; n <= VERSION_KEEP + 3; n++) await push(id, build(n))
    vi.useRealTimers()
    const numbers = () => memory.tables.siteVersion.map((v) => v.number).sort((a, b) => a - b)
    expect(numbers()).toEqual([1, ...Array.from({ length: VERSION_KEEP }, (_, i) => i + 4)])
    await push(id, build(99), { publish: true })
    expect(numbers()).toHaveLength(VERSION_KEEP)
    expect(numbers()).not.toContain(1)
    const used = new Set(memory.tables.siteFile.map((f) => f.digest))
    expect(new Set(memory.tables.siteBlob.map((b) => b.digest))).toEqual(used)
  })
  test('contents removed while a push runs fail it instead of publishing a broken version', async () => {
    const id = await create()
    const real = memory.db.siteBlob.count
    const spy = vi
      .spyOn(memory.db.siteBlob, 'count')
      .mockImplementation(async (a: any) => (await real(a)) - 1)
    await expect(push(id, build())).rejects.toMatchObject({ status: 409, code: 'conflict' })
    spy.mockRestore()
    expect(blobs()).toBe(0)
  })
  test('deleting the site deletes everything', async () => {
    const id = await create()
    await push(id, build())
    await run('admin', 'adminDelete', { id })
    for (const t of ['site', 'siteVersion', 'siteFile', 'siteBlob'])
      expect(memory.tables[t], t).toEqual([])
  })
})

describe('pushing single files', () => {
  test('changes, adds and removes files on top of the newest version', async () => {
    const id = await create()
    await push(id, { ...build(), 'docs/a.html': 'a', 'docs/b.html': 'b' })
    const png = Buffer.from([0x89, 0x50, 0, 1])
    const r = await run<SitePush>('editor', 'push', {
      id,
      files: [
        { path: './a.js', text: 'changed' },
        { path: 'img/x.png', base64: png.toString('base64') },
      ],
      remove: ['docs', 'b-1.js'],
      message: ' tweak ',
    })
    expect(r).toMatchObject({ version: 2, created: true, files: 3 })
    expect(await paths(id)).toEqual(['a.js', 'img/x.png', 'index.html'])
    const file = (path: string, number?: number) =>
      run<SiteFileContent>('editor', 'file', { id, path, number })
    expect(await file('a.js')).toMatchObject({ number: 2, text: 'changed', size: 7 })
    expect(await file('a.js', 1)).toMatchObject({ number: 1, text: 'shared' })
    expect(await file('img/x.png')).toMatchObject({ text: null, type: 'image/png', size: 4 })
    await expect(file('docs/a.html')).rejects.toMatchObject({ status: 404 })
    await expect(file('a.js', 9)).rejects.toMatchObject({ status: 404 })
    expect(memory.tables.siteVersion[1].message).toBe('tweak')
  })
  test('replace starts from nothing', async () => {
    const id = await create()
    await push(id, build())
    await run('editor', 'push', { id, replace: true, files: [{ path: 'index.html', text: 'x' }] })
    expect(await paths(id)).toEqual(['index.html'])
  })
  test('refuses changes based on files that changed since', async () => {
    const id = await create()
    const { site } = await push(id, build(1))
    await push(id, build(2))
    const files = [{ path: 'a.js', text: 'mine' }]
    await expect(run('editor', 'push', { id, files, base: site.digest })).rejects.toMatchObject({
      code: 'stale_draft',
    })
    // A push landing between reading the files and recording the version.
    const real = memory.db.siteBlob.updateMany
    const spy = vi.spyOn(memory.db.siteBlob, 'updateMany').mockImplementationOnce(async (a: any) => {
      memory.tables.site[0].digest = 'f'.repeat(64)
      return real(a)
    })
    await expect(run('editor', 'push', { id, files })).rejects.toMatchObject({ code: 'conflict' })
    spy.mockRestore()
  })
  test('checks each file', async () => {
    const id = await create()
    const bad = (b: object) => expect(run('editor', 'push', { id, ...b })).rejects
    await bad({ files: [{ path: '/abs', text: '' }] }).toMatchObject({ name: 'ZodError' })
    await bad({ files: [{ path: 'a', base64: '%%' }] }).toMatchObject({ name: 'ZodError' })
    await bad({ files: [{ path: 'a' }] }).toMatchObject({ status: 400 })
    await bad({ files: [{ path: 'a', text: '', base64: '' }] }).toMatchObject({ status: 400 })
    await bad({ files: [{ path: '.env', text: 'x' }] }).toMatchObject({ status: 400 })
    await bad({ remove: ['nothing'] }).toMatchObject({ status: 400 })
    await bad({}).toMatchObject({ message: 'There are no files to push' })
  })
})

describe('together with single pages', () => {
  test('page operations refuse files sites and versions', async () => {
    const id = await create()
    await push(id, build(), { publish: true })
    for (const [op, b] of [
      ['save', { source: 'x' }],
      ['version', { number: 1 }],
      ['restore', { number: 1 }],
    ] as const)
      await expect(run('editor', op, { id, ...b }), op).rejects.toMatchObject({ status: 400 })
    await expect(create({ slug: 'b', source: 'x' })).rejects.toMatchObject({ status: 400 })
    await expect(command(user('editor'), { op: 'copy', id, name: 'Copy' })).rejects.toMatchObject({
      status: 400,
    })
  })
  test('changing the format keeps the draft and the pushed versions', async () => {
    const id = await create({ format: 'markdown', source: '# Hi' })
    await run('editor', 'publish', { id })
    const files = await run('editor', 'settings', { id, format: 'files' })
    expect(files).toMatchObject({ format: 'files', digest: '', live: 1, changed: true, bytes: 0 })
    await expect(run('editor', 'publish', { id })).rejects.toMatchObject({ status: 400 })
    await push(id, build(), { publish: true })
    // Older apps don't know the format, and send Markdown with every settings change.
    await expect(
      run('editor', 'settings', { id, title: 'New', format: 'markdown' }),
    ).rejects.toMatchObject({ message: expect.stringContaining('Update the DevDrive app') })
    const page = await run('editor', 'settings', { id, format: 'markdown', leaveFiles: true })
    expect(page).toMatchObject({ format: 'markdown', live: 2, changed: true, bytes: 4 })
    // The page goes live again, and rolling back brings the files back.
    expect(await run('editor', 'publish', { id })).toMatchObject({ live: 3, changed: false })
    expect(await run('editor', 'rollback', { id, number: 2 })).toMatchObject({ live: 2 })
    const back = await run('editor', 'settings', { id, format: 'files' })
    expect(back).toMatchObject({
      live: 2,
      changed: false,
      bytes: Object.values(build()).join('').length,
    })
  })
  test('the inventory offers files sites and carries their state', async () => {
    const id = await create()
    await push(id, build())
    const s = await list(user('editor'), new URLSearchParams())
    expect(s.sites).toMatchObject({ files: true })
    expect((s.items.find((x) => x.id === id) as { site?: unknown }).site).toMatchObject({
      format: 'files',
      changed: true,
    })
  })
})

describe('downloading', () => {
  const get = (id: string, q: Record<string, string>, who: Who = 'editor') =>
    downloadFiles(user(who), id, new URLSearchParams(q))
  test('a version comes back as a tar that can be pushed again', async () => {
    const id = await create()
    await push(id, { ...build(), 'empty.txt': '' })
    await push(id, build(2))
    const r = await get(id, { v: '1' })
    expect(r.headers.get('content-disposition')).toContain('app-v1.tar')
    const data = new Uint8Array(await r.arrayBuffer())
    expect(data.length).toBe(Number(r.headers.get('content-length')))
    const out: Record<string, string> = {}
    for await (const f of readArchive(chunks(data))) out[f.path] = f.data!.toString()
    expect(out).toEqual({ ...build(), 'empty.txt': '' })
  })
  test('one file is always an attachment, whatever it is', async () => {
    const id = await create()
    await push(id, build())
    const r = await get(id, { path: 'index.html' })
    expect(await r.text()).toBe(build()['index.html'])
    expect(r.headers.get('content-type')).toBe('application/octet-stream')
    expect(r.headers.get('content-disposition')).toMatch(/^attachment/)
    expect(r.headers.get('content-security-policy')).toContain('sandbox')
  })
  test('needs access and something to download', async () => {
    const id = await create()
    await expect(get(id, {})).rejects.toMatchObject({ status: 404 })
    await push(id, build())
    await expect(get(id, {}, 'viewer')).rejects.toMatchObject({ status: 404 })
    await expect(get(id, { path: 'none' })).rejects.toMatchObject({ status: 404 })
    await expect(get(id, { v: 'x' })).rejects.toMatchObject({ name: 'ZodError' })
  })
})

describe('upload commands', () => {
  const upload = (id: string, b: object = {}) => run<SiteUpload>('editor', 'upload', { id, ...b })
  const send = async (token: string, data?: Uint8Array) =>
    uploadSite(
      new Request('https://drive.test/api/v1/site-upload', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token },
        body: (data ?? (await pack(build()))) as BodyInit,
      }),
    )
  const connect = () =>
    memory.tables.oauthRefreshToken.push({
      id: 'r',
      userId: 'editor',
      clientId: 'agent',
      revoked: null,
      expiresAt: new Date(Date.now() + 3600000),
    })
  test('the command packs the folder and pushes it as the person who asked', async () => {
    const id = await create()
    const u = await upload(id, { folder: "my app's/out", publish: true, message: 'From CI' })
    expect(u.command).toContain(`tar -czf - -C 'my app'\\''s/out' . | curl`)
    expect(u.command).toContain('Bearer ' + u.token + "'")
    expect(u.command).toContain("'https://drive.test/api/v1/site-upload'")
    expect(u.token).toMatch(/^[\w.-]+$/)
    expect(await send(u.token)).toMatchObject({ version: 1, site: { live: 1 } })
    expect(memory.tables.siteVersion[0]).toMatchObject({ author: 'editor', message: 'From CI' })
  })
  test('keys that are altered, expired or missing are refused', async () => {
    const id = await create()
    const { token } = await upload(id)
    const [head, signature] = token.slice('ddsite_'.length).split('.')
    const claims = JSON.parse(Buffer.from(head, 'base64url').toString())
    const forged = Buffer.from(JSON.stringify({ ...claims, publish: true })).toString('base64url')
    for (const bad of ['', 'x', 'ddsite_', token + 'x', 'ddsite_' + forged + '.' + signature])
      await expect(send(bad), bad).rejects.toMatchObject({ status: 401 })
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + UPLOAD_MINUTES * 60000 + 1 })
    await expect(send(token)).rejects.toMatchObject({ status: 401 })
  })
  test('the person’s access is checked again when it’s used', async () => {
    const id = await create()
    memory.tables.grant.push({ item: id, user: 'viewer', edit: true, comment: true })
    const { token } = await run<SiteUpload>('viewer', 'upload', { id })
    memory.tables.grant.length = 0
    await expect(send(token)).rejects.toMatchObject({ status: 404 })
  })
  test('an agent’s command is attributed to it and ends when it’s disconnected', async () => {
    const id = await create()
    memory.tables.instance[0].agents = true
    connect()
    const { token } = await actingVia('agent', () => upload(id))
    await send(token)
    expect(memory.tables.siteVersion[0]).toMatchObject({ author: 'editor', via: 'agent' })
    expect(memory.tables.change.at(-1)).toMatchObject({ action: 'sitePush', via: 'agent' })
    memory.tables.oauthRefreshToken[0].revoked = new Date()
    await expect(send(token)).rejects.toMatchObject({ status: 401 })
    memory.tables.oauthRefreshToken[0].revoked = null
    memory.tables.instance[0].agents = false
    await expect(send(token)).rejects.toMatchObject({ status: 401 })
  })
  test('an API key’s command is attributed to it and ends with the key', async () => {
    const id = await create()
    const key = { id: 'k', creator: 'editor', instance: false, scopes: [], users: [], revoked: null }
    memory.tables.apiKey.push(key)
    const { token } = await actingVia('key:k', () => upload(id))
    await send(token)
    expect(memory.tables.siteVersion[0]).toMatchObject({ author: 'editor', via: 'key:k' })
    Object.assign(key, { revoked: new Date() })
    await expect(send(token)).rejects.toMatchObject({ status: 401 })
    // An instance key that may no longer act as the person.
    Object.assign(key, {
      creator: 'admin',
      instance: true,
      scopes: ['users.impersonate'],
      revoked: null,
    })
    await expect(send(token)).rejects.toMatchObject({ status: 401 })
    Object.assign(key, { users: ['editor'] })
    // The same build again, so the version it already has.
    expect(await send(token)).toMatchObject({ version: 1 })
  })
  test('a refused body is read to its end; too many at once are turned away', async () => {
    const id = await create()
    let sent = 0
    const slow = (last?: Promise<void>) =>
      new Request('https://drive.test/x', {
        method: 'POST',
        duplex: 'half',
        body: new ReadableStream({
          async pull(c) {
            if (sent++ < 5) return c.enqueue(new Uint8Array(1000).fill(65))
            await last
            c.close()
          },
        }),
      } as RequestInit)
    await expect(receive(user('editor'), id, slow(), {})).rejects.toMatchObject({ status: 400 })
    expect(sent).toBeGreaterThan(5)
    let release!: () => void
    const wait = new Promise<void>((r) => (release = r))
    sent = 5
    const waiting = Array.from({ length: PUSHES_AT_ONCE }, () =>
      receive(user('editor'), id, slow(wait), {}).catch((e) => e),
    )
    await expect(receive(user('editor'), id, slow(), {})).rejects.toMatchObject({ status: 429 })
    release()
    for (const e of await Promise.all(waiting)) expect(e).toMatchObject({ status: 400 })
    await expect(
      receive(user('editor'), id, new Request('https://drive.test/x', { method: 'POST' }), {}),
    ).rejects.toMatchObject({ status: 400 })
    const huge = new Request('https://drive.test/x', {
      method: 'POST',
      body: 'x',
      headers: { 'content-length': '999999999' },
    })
    await expect(receive(user('editor'), id, huge, {})).rejects.toMatchObject({ status: 413 })
  })
})
