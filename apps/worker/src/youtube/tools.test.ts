// yt-dlp for the worker: choosing the binary, running it with cookies, reading its JSON, and the
// signed self-update. The runner and fetch are fakes and the filesystem is in memory.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { vi } from 'vitest'
vi.mock('../../../../packages/database/src/client', async () =>
  (await import('../../../../packages/database/src/memory')).memoryClient(),
)
import { memory } from '../../../../packages/database/src/memory'
import { setup } from '../../../../packages/storage/src/fixture'
import type { MemoryFs } from '../../../../packages/storage/src/memory'
import { fakeFetch, fakeRunner, fail, json, put } from './testing'
import { spawnRunner } from '../../../../packages/youtube/src/run'
import { realDeps } from './deps'
import {
  assetFor,
  config,
  dearmor,
  failure,
  newer,
  runJson,
  runYtdlp,
  updatesAllowed,
  updateTools,
  environment,
  ffmpegVersionOf,
  ytdlp,
  YtError,
} from './tools'

const KEY = readFileSync(new URL('../../../../docker/yt-dlp-signing-key.asc', import.meta.url), 'utf8')
let fs: MemoryFs
beforeEach(() => {
  fs = setup()
  process.env.YT_DLP_VERSION = '2026.12.12'
  process.env.YT_DLP_PATH = '/opt/yt-dlp/yt-dlp'
  process.env.YT_DLP_KEY = '/opt/yt-dlp/signing-key.asc'
  delete process.env.TOOLS_ROOT
  delete process.env.YOUTUBE_TOOL_UPDATES
  put(fs, '/opt/yt-dlp/signing-key.asc', KEY)
})
afterEach(() => {
  delete process.env.YT_DLP_VERSION
  delete process.env.YT_DLP_PATH
  delete process.env.YT_DLP_KEY
})
const cfg = () => memory.tables.youtubeConfig[0]

describe('versions and binaries', () => {
  test('dated versions compare by date, then build', () => {
    expect(newer('2026.12.13', '2026.12.12')).toBe(true)
    expect(newer('2026.12.12', '2026.12.12')).toBe(false)
    expect(newer('2026.12.12.1', '2026.12.12')).toBe(true)
    expect(newer('2026.11.30', '2026.12.01')).toBe(false)
    expect(newer(null, '2026.12.12')).toBe(false)
    expect(newer('2026.12.12', null)).toBe(true)
  })
  test('the newer of the image binary and an installed update runs', async () => {
    expect(await ytdlp()).toEqual({ path: '/opt/yt-dlp/yt-dlp', version: '2026.12.12' })
    put(fs, '/data/tools/yt-dlp/current.json', JSON.stringify({ version: '2027.01.05', previous: null }))
    // The update's binary is missing, so the image's runs.
    expect((await ytdlp()).version).toBe('2026.12.12')
    put(fs, '/data/tools/yt-dlp/2027.01.05/yt-dlp', 'bin')
    expect(await ytdlp()).toEqual({
      path: '/data/tools/yt-dlp/2027.01.05/yt-dlp',
      version: '2027.01.05',
    })
    // A newer image wins over an older update.
    process.env.YT_DLP_VERSION = '2027.02.01'
    expect((await ytdlp()).path).toBe('/opt/yt-dlp/yt-dlp')
    // A damaged state file is ignored.
    put(fs, '/data/tools/yt-dlp/current.json', '{"version":"../../etc"}')
    process.env.YT_DLP_VERSION = '2026.12.12'
    expect((await ytdlp()).path).toBe('/opt/yt-dlp/yt-dlp')
    put(fs, '/data/tools/yt-dlp/current.json', 'not json')
    expect((await ytdlp()).path).toBe('/opt/yt-dlp/yt-dlp')
  })
  test('builds exist for x64 and arm64 Linux only', () => {
    expect(assetFor('x64')).toBe('yt-dlp_linux')
    expect(assetFor('arm64')).toBe('yt-dlp_linux_aarch64')
    expect(assetFor('ia32')).toBeNull()
  })
  test('the worker runs real tools and fetches, and waits with real timers', async () => {
    const d = realDeps()
    expect(d.run).toBe(spawnRunner)
    expect(d.fetch).toBe(globalThis.fetch)
    await expect(d.sleep(1)).resolves.toBeUndefined()
  })
  test('settings come from the database, with defaults before any are saved', async () => {
    expect((await config()).concurrency).toBe(2)
    memory.tables.youtubeConfig.push({ ...(await config()), concurrency: 3 })
    expect((await config()).concurrency).toBe(3)
  })
})

describe('running yt-dlp', () => {
  test('a run gets its own directory, a minimal environment and the configured pacing', async () => {
    memory.tables.youtubeConfig.push({ ...(await config()), requestPause: 2, rateLimit: '4M' })
    const r = fakeRunner()
    await runYtdlp(r.run, '/data/files/.youtube/tmp/x', (c) => [
      '--sleep',
      String(c.requestPause),
      c.rateLimit!,
      c.cacheDir,
    ])
    const [call] = r.calls
    expect(call.command).toBe('/opt/yt-dlp/yt-dlp')
    expect(call.args).toEqual(['--sleep', '2', '4M', '/data/tools/cache'])
    expect(call.options.cwd).toBe('/data/files/.youtube/tmp/x')
    expect(Object.keys(call.options.env!).sort()).toEqual(['HOME', 'LANG', 'PATH'])
    expect(call.options.env!.HOME).toBe('/data/files/.youtube/tmp/x')
    expect(call.options.stallMs).toBe(600000)
    expect(fs.exists('/data/files/.youtube/tmp/x')).toBe(true)
  })
  test('cookies are a private copy that only exists while yt-dlp runs', async () => {
    memory.tables.youtubeConfig.push({
      ...(await config()),
      cookies: '# Netscape HTTP Cookie File\nsecret',
    })
    const dir = '/data/files/.youtube/tmp/c'
    let seen: { path: string | null | undefined; text: string; mode: number } | null = null
    const r = fakeRunner(async () => {
      if (!fs.exists(dir + '/cookies.txt')) return {}
      const st = await fs.lstat(dir + '/cookies.txt')
      seen = { path: null, text: fs.text(dir + '/cookies.txt'), mode: st.mode & 0o777 }
      return {}
    })
    await runYtdlp(r.run, dir, (c) => {
      expect(c.cookies).toBe(dir + '/cookies.txt')
      return []
    })
    expect(seen).toMatchObject({ text: '# Netscape HTTP Cookie File\nsecret', mode: 0o600 })
    expect(fs.exists(dir + '/cookies.txt')).toBe(false)
    // Without cookies nothing is written.
    memory.tables.youtubeConfig[0].cookies = null
    await runYtdlp(r.run, dir, (c) => {
      expect(c.cookies).toBeNull()
      return []
    })
  })
  test('JSON output is parsed, and failures become classified errors', async () => {
    const dir = '/data/files/.youtube/tmp/j'
    expect(await runJson(fakeRunner(() => json({ id: 'x' })).run, dir, () => [])).toEqual({ id: 'x' })
    const err = (await runJson(
      fakeRunner(() => fail('ERROR: [youtube] x: Private video. Sign in')).run,
      dir,
      () => [],
    ).catch((e) => e)) as YtError
    expect(err).toBeInstanceOf(YtError)
    expect(err.reason).toBe('private')
    expect(err.message).toBe('ERROR: [youtube] x: Private video. Sign in')
    await expect(runJson(fakeRunner(() => ({ stdout: '{' })).run, dir, () => [])).rejects.toMatchObject({
      reason: 'unknown',
    })
    await expect(
      runJson(fakeRunner(() => ({ stdout: '{}', truncated: true })).run, dir, () => []),
    ).rejects.toMatchObject({
      reason: 'unknown',
      message: 'The listing was too large.',
    })
    await expect(
      runJson(fakeRunner(() => ({ killed: 'stalled' })).run, dir, () => []),
    ).rejects.toMatchObject({ reason: 'transient' })
  })
  test('failures without output use the generic message', () => {
    expect(failure({ code: 1, stdout: '', stderr: '', killed: null, truncated: false })).toMatchObject({
      reason: 'unknown',
      message: 'The download failed.',
    })
    expect(
      failure({ code: null, stdout: '', stderr: '', killed: 'timeout', truncated: false }).reason,
    ).toBe('transient')
  })
})

describe('the signing key', () => {
  test('the armored key in the repository becomes the binary keyring gpgv reads', () => {
    const key = dearmor(KEY)
    // An OpenPGP public key packet (old or new format tag 6).
    expect([0x99, 0xc6]).toContain(key[0])
    expect(key.length).toBeGreaterThan(1000)
  })
  test('anything else is refused', () => {
    expect(() => dearmor('nothing here')).toThrow('The signing key is missing')
    expect(() =>
      dearmor('-----BEGIN PGP PUBLIC KEY BLOCK-----\n\n=abcd\n-----END PGP PUBLIC KEY BLOCK-----'),
    ).toThrow('The signing key is missing')
  })
})

describe('updates', () => {
  const TAG = '2027.01.05'
  const asset = assetFor()!
  const binary = Buffer.from('new yt-dlp')
  const sha = createHash('sha256').update(binary).digest('hex')
  type Opts = {
    tag?: string
    sums?: string
    gpgv?: number
    version?: string
    status?: number
    big?: boolean
  }
  function world(o: Opts = {}) {
    const fetcher = fakeFetch((url, init) => {
      expect((init?.headers as Record<string, string>)['user-agent']).toBe('DevDrive')
      if (o.status) return new Response('nope', { status: o.status })
      if (url === 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest')
        return new Response(JSON.stringify({ tag_name: o.tag ?? TAG }))
      const base = 'https://github.com/yt-dlp/yt-dlp/releases/download/' + (o.tag ?? TAG) + '/'
      if (url === base + 'SHA2-256SUMS')
        return new Response(
          o.big
            ? 'x'.repeat(70000)
            : (o.sums ?? sha + '  ' + asset + '\n' + 'f'.repeat(64) + '  yt-dlp.exe\n'),
        )
      if (url === base + 'SHA2-256SUMS.sig') return new Response('signature')
      if (url === base + asset) return new Response(binary)
      return new Response(null, { status: 404 })
    })
    const runner = fakeRunner(({ command, args }) => {
      if (command === 'gpgv') return { code: o.gpgv ?? 0 }
      if (command === 'ffmpeg')
        return { stdout: 'ffmpeg version 5.1.6-0+deb12u1 Copyright (c) 2000-2024\n' }
      if (args[0] === '--version') return { stdout: (o.version ?? TAG) + '\n' }
      return { code: 1 }
    })
    return { d: { fetch: fetcher.fetch, run: runner.run }, urls: fetcher.urls, calls: runner.calls }
  }

  test('a new signed release is verified, installed and becomes current', async () => {
    put(fs, '/data/tools/yt-dlp/2026.01.01/yt-dlp', 'oldest')
    put(fs, '/data/tools/yt-dlp/2026.12.20/yt-dlp', 'previous')
    put(
      fs,
      '/data/tools/yt-dlp/current.json',
      JSON.stringify({ version: '2026.12.20', previous: '2026.01.01' }),
    )
    const w = world()
    await updateTools(w.d)
    // gpgv checks the checksum file against the pinned key, written as a binary keyring.
    const gpgv = w.calls.find((c) => c.command === 'gpgv')!
    expect(gpgv.args).toEqual([
      '--keyring',
      '/data/tools/yt-dlp/.download/key.gpg',
      '/data/tools/yt-dlp/.download/SHA2-256SUMS.sig',
      '/data/tools/yt-dlp/.download/SHA2-256SUMS',
    ])
    expect(Object.keys(gpgv.options.env!).sort()).toEqual(['HOME', 'LANG', 'PATH'])
    expect(fs.text(`/data/tools/yt-dlp/${TAG}/yt-dlp`)).toBe('new yt-dlp')
    expect((await fs.lstat(`/data/tools/yt-dlp/${TAG}/yt-dlp`)).mode & 0o777).toBe(0o755)
    expect(JSON.parse(fs.text('/data/tools/yt-dlp/current.json'))).toEqual({
      version: TAG,
      previous: '2026.12.20',
    })
    // The previous version stays for rolling back; older ones and the download directory go.
    expect(fs.names('/data/tools/yt-dlp').sort()).toEqual(['2026.12.20', TAG, 'current.json'].sort())
    expect(cfg()).toMatchObject({ toolVersion: TAG, toolError: null })
    expect(cfg().toolChecked).toBeInstanceOf(Date)
    expect(await ytdlp()).toEqual({ path: `/data/tools/yt-dlp/${TAG}/yt-dlp`, version: TAG })
  })
  test('nothing is fetched when updates are off, unless an administrator asks', async () => {
    memory.tables.youtubeConfig.push({ ...(await config()), autoUpdate: false })
    const w = world()
    await updateTools(w.d)
    expect(w.urls).toEqual([])
    expect(cfg()).toMatchObject({ toolVersion: '2026.12.12', toolError: null })
    await updateTools(w.d, true)
    expect(w.urls.length).toBeGreaterThan(0)
    // The environment switch turns updates off entirely, even when asked.
    process.env.YOUTUBE_TOOL_UPDATES = '0'
    const quiet = world()
    await updateTools(quiet.d, true)
    expect(quiet.urls).toEqual([])
  })
  test('the environment switch accepts the usual ways of saying off', () => {
    for (const v of ['0', 'off', 'OFF', ' false ', 'no']) expect(updatesAllowed(v)).toBe(false)
    for (const v of [undefined, '', '1', 'on', 'yes']) expect(updatesAllowed(v)).toBe(true)
  })
  test('every check records the ffmpeg version and the JavaScript runtime', async () => {
    const w = world({ tag: '2026.12.12' })
    await updateTools(w.d)
    expect(cfg()).toMatchObject({ ffmpegVersion: '5.1.6-0+deb12u1', runtime: 'node ' + process.version })
    expect(w.calls.find((c) => c.command === 'ffmpeg')?.args).toEqual(['-version'])
  })
  test('ffmpeg that is missing, fails or prints something else records no version', async () => {
    expect(ffmpegVersionOf('ffmpeg version n7.1 Copyright')).toBe('n7.1')
    expect(ffmpegVersionOf('something else')).toBeNull()
    const failing = fakeRunner(() => ({ code: 127 }))
    expect((await environment(failing)).ffmpegVersion).toBeNull()
    const throwing = { run: async () => Promise.reject(new Error('ENOENT')) }
    expect(await environment(throwing as never)).toEqual({
      ffmpegVersion: null,
      runtime: 'node ' + process.version,
    })
  })
  test('an up-to-date server only records the check', async () => {
    const w = world({ tag: '2026.12.12' })
    await updateTools(w.d)
    expect(w.urls).toHaveLength(1)
    expect(cfg()).toMatchObject({ toolVersion: '2026.12.12', toolError: null })
  })
  test.each([
    ['a bad signature', { gpgv: 2 }, 'The release signature didn’t check out'],
    [
      'a checksum mismatch',
      { sums: 'a'.repeat(64) + '  ' + assetFor() },
      'The download didn’t match its checksum',
    ],
    [
      'no checksum for this build',
      { sums: 'a'.repeat(64) + '  other' },
      'The release has no checksum for ' + assetFor(),
    ],
    ['a binary that does not start', { version: 'broken' }, 'The new yt-dlp didn’t start'],
    ['an unexpected release name', { tag: 'v1; rm -rf /' }, 'The latest release has an unexpected name'],
    ['GitHub refusing', { status: 503 }, 'GitHub answered 503'],
    ['an oversized checksum file', { big: true }, 'The download is larger than expected'],
  ])('%s keeps the current version and records why', async (_, o, message) => {
    const w = world(o as Opts)
    await updateTools(w.d)
    expect(cfg()).toMatchObject({ toolVersion: '2026.12.12', toolError: message })
    expect(fs.exists('/data/tools/yt-dlp/current.json')).toBe(false)
    expect(fs.exists('/data/tools/yt-dlp/.download')).toBe(false)
    expect((await ytdlp()).path).toBe('/opt/yt-dlp/yt-dlp')
  })
})
