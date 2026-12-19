// Downloading one queued copy: probing, limits and space, the download with progress, verifying the
// file, storing assets, importing into Drive, and every way it can stop or fail. yt-dlp and ffprobe
// are fakes that write into the in-memory filesystem; My Drive's node:fs calls are routed there too.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
const h = vi.hoisted(() => ({ fs: null as unknown as MemoryFs }))
vi.mock('../../../../packages/database/src/client', async () =>
  (await import('../../../../packages/database/src/memory')).memoryClient(),
)
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  createReadStream: (p: string) => h.fs.read(p),
}))
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof import('node:fs/promises')>()),
  mkdir: (p: string) => h.fs.mkdir(p, true),
  link: (a: string, b: string) => h.fs.link(a, b),
  unlink: (p: string) => h.fs.unlink(p),
  open: async (p: string) => {
    if (!h.fs.exists(p)) h.fs.file(p, '')
    return { close: async () => {} }
  },
}))
import type { YoutubeCopy } from '@prisma/client'
import { db } from '../../../../packages/database/src/client'
import { memory } from '../../../../packages/database/src/memory'
import { CONFIG_DEFAULTS } from '../../../../packages/domain/src/youtube'
import { manage } from '../../../../packages/domain/src/mounts'
import { setup, user } from '../../../../packages/storage/src/fixture'
import type { MemoryFs } from '../../../../packages/storage/src/memory'
import { BACKOFF_HOURS, backOff, downloadCopy, mayRun, probeFile, RENEW } from './download'
import type { RunResult } from '../../../../packages/youtube/src/run'
import { deps, fail, info, json, put, type Call, type Handler } from './testing'

const V = 'dQw4w9WgXcQ'
const UC = 'UC' + 'a'.repeat(22)
let fs: MemoryFs
beforeEach(() => {
  fs = setup()
  h.fs = fs
})
afterEach(() => {
  vi.useRealTimers()
})

type Opts = {
  probe?: Record<string, unknown> | string
  download?: (call: Call, dir: string) => Partial<RunResult> | void | Promise<Partial<RunResult> | void>
  ffprobe?: Record<string, unknown> | number
  files?: boolean
}
const streams = (duration = 120) => ({
  format: { duration: String(duration) },
  streams: [
    { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080 },
    { codec_type: 'audio', codec_name: 'aac' },
  ],
})
/** yt-dlp and ffprobe for one video: the probe, a download that writes its files, and the check. */
function tools(o: Opts = {}): Handler {
  return async (call) => {
    const { command, args, options } = call
    if (command === 'ffprobe') {
      if (typeof o.ffprobe === 'number') return { code: o.ffprobe }
      return json(o.ffprobe ?? streams())
    }
    if (!args.includes('--newline')) {
      if (typeof o.probe === 'string') return fail(o.probe)
      return json(info(V, o.probe))
    }
    const dir = args[args.indexOf('-P') + 1]
    const custom = await o.download?.(call, dir)
    if (custom) return custom
    options.onLine?.(`[download] Destination: ${dir}/${V}.f137.mp4`)
    options.onLine?.('[devdrive] {"downloaded_bytes": 450, "total_bytes": 900, "speed": 100, "eta": 4}')
    if (o.files !== false) {
      put(fs, `${dir}/${V}.mp4`, 'the video')
      put(fs, `${dir}/${V}.jpg`, 'thumb')
      put(fs, `${dir}/${V}.info.json`, '{}')
      put(fs, `${dir}/${V}.en.vtt`, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n')
    }
    return {}
  }
}
async function queued(data: Partial<YoutubeCopy> = {}) {
  await db.youtubeVideo.upsert({
    where: { id: V },
    create: { id: V, title: 'Never gonna', channel: UC, channelName: 'Creator' },
    update: {},
  })
  return (await db.youtubeCopy.create({
    data: { owner: 'editor', video: V, state: 'downloading', lease: 'L', priority: 2, ...data },
  })) as YoutubeCopy & { lease: string }
}
const copy = () => memory.tables.youtubeCopy[0]
const config = (data: Record<string, unknown>) =>
  memory.tables.youtubeConfig.push({ ...CONFIG_DEFAULTS, ...data })
const signal = () => new AbortController().signal

describe('a download that works', () => {
  test('is probed, downloaded, checked, stored and imported into My Drive', async () => {
    const c = await queued()
    let during: Record<string, unknown> | null = null
    const { d, calls } = deps(
      tools({
        download: async (call, dir) => {
          // Progress is written while yt-dlp runs, at most every 2 seconds.
          call.options.onLine?.(
            '[devdrive] {"downloaded_bytes": 450, "total_bytes": 900, "speed": 100, "eta": 4.4}',
          )
          call.options.onLine?.(
            '[devdrive] {"downloaded_bytes": 600, "total_bytes": 900, "speed": 100, "eta": 3}',
          )
          call.options.onLine?.(`[download] Destination: ${dir}/${V}.f140.m4a`)
          await new Promise((r) => setTimeout(r, 0))
          const { phase, progress, speed, eta } = copy()
          during = { phase, progress, speed, eta }
        },
      }),
    )
    // The custom download wrote no files; write them before the check.
    const run = d.run
    d.run = async (command, args, options) => {
      const r = await run(command, args, options)
      if (args.includes('--newline')) {
        const dir = args[args.indexOf('-P') + 1]
        put(fs, `${dir}/${V}.mp4`, 'the video')
        put(fs, `${dir}/${V}.jpg`, 'thumb')
        put(fs, `${dir}/${V}.info.json`, '{}')
        put(fs, `${dir}/${V}.en.vtt`, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n')
      }
      return r
    }
    await downloadCopy(d, c, signal())
    // The audio part started, which is always written; the second progress line was too soon.
    expect(during).toEqual({ phase: 'audio', progress: null, speed: null, eta: null })
    expect(calls.map((x) => x.command.split('/').pop())).toEqual(['yt-dlp', 'yt-dlp', 'ffprobe'])
    const done = copy()
    expect(done).toMatchObject({
      state: 'done',
      lease: null,
      bytes: 9n,
      width: 1920,
      heightPx: 1080,
      vcodec: 'h264',
      acodec: 'aac',
      error: null,
      phase: null,
      progress: null,
      mount: null,
    })
    const file = memory.tables.item.find((x) => x.id === done.item)!
    expect(file.name).toBe('2025-12-06 Video dQw4w9WgXcQ.mp4')
    const folder = memory.tables.item.find((x) => x.id === file.parent)!
    expect(folder.name).toBe('Creator')
    expect(done.folder).toBe(folder.id)
    // The video row has the probe's details and the assets.
    const v = memory.tables.youtubeVideo[0]
    expect(v).toMatchObject({ title: 'Video ' + V, approximate: false, duration: 120 })
    expect(v.thumb).toBeTruthy()
    expect(memory.tables.youtubeSubtitle).toHaveLength(1)
    // SponsorBlock is off for this person, so it wasn't asked.
    expect(v.sponsor).toBeNull()
    // Search finds it by its details; the work directory is gone.
    expect(memory.tables.preview.find((p) => p.item === file.id)?.content).toContain('Video ' + V)
    expect(fs.exists('/data/files/.youtube/work/' + c.id)).toBe(false)
  })
  test('into a mounted folder, with SponsorBlock for the source, and the backoff ladder reset', async () => {
    fs.dir('/mounts/media/library')
    const m = (await manage(user('admin'), {
      op: 'register',
      root: 'media',
      path: 'library',
      name: 'Library',
      writable: true,
      members: [{ user: 'editor', edit: true }],
    })) as { id: string }
    const root = memory.tables.item.find((x) => x.mount === m.id && x.parent === null)!
    const s = await db.youtubeSource.create({
      data: {
        owner: 'editor',
        kind: 'channel',
        input: 'x',
        title: 'Mine',
        folder: root.id,
        sponsor: true,
      },
    })
    config({ backoffLevel: 2 })
    const c = await queued({ source: s.id })
    const { d, urls } = deps(tools(), () =>
      Response.json([{ videoID: V, segments: [{ segment: [1, 2], category: 'sponsor' }] }]),
    )
    await downloadCopy(d, c, signal())
    expect(copy()).toMatchObject({ state: 'done', mount: m.id, folder: root.id })
    expect(fs.text('/mounts/media/library/2025-12-06 Video dQw4w9WgXcQ.mp4')).toBe('the video')
    expect(urls[0]).toContain('sponsor.ajay.app')
    expect(memory.tables.youtubeVideo[0].sponsor).toEqual([{ start: 1, end: 2, category: 'sponsor' }])
    expect(memory.tables.youtubeConfig[0].backoffLevel).toBe(0)
  })
  test('audio-only downloads have no video stream to check', async () => {
    const c = await queued({ preset: 'audio' })
    const { d } = deps(
      tools({
        download: (_, dir) => {
          put(fs, `${dir}/${V}.m4a`, 'sound')
          return {}
        },
        ffprobe: { format: { duration: '120' }, streams: [{ codec_type: 'audio', codec_name: 'aac' }] },
      }),
    )
    await downloadCopy(d, c, signal())
    expect(copy()).toMatchObject({ state: 'done', vcodec: null, acodec: 'aac', width: null })
  })
})

describe('stopping early', () => {
  /** A download that waits for the next lease renewal, then reports how it ended. */
  function waits(change: () => unknown | Promise<unknown>): Handler {
    return tools({
      download: async (call) => {
        await change()
        await vi.advanceTimersByTimeAsync(RENEW)
        // The renewal makes a few database calls before it decides.
        for (let i = 0; i < 20 && !call.options.signal?.aborted; i++)
          await new Promise((r) => setTimeout(r, 0))
        return call.options.signal?.aborted ? { code: null, killed: 'aborted' } : {}
      },
      files: false,
    })
  }
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  })
  test('a cancelled copy stops yt-dlp at the next renewal and is left as cancelled', async () => {
    const c = await queued()
    await downloadCopy(
      deps(waits(() => Object.assign(copy(), { state: 'listed', lease: null }))).d,
      c,
      signal(),
    )
    expect(copy()).toMatchObject({ state: 'listed', lease: null })
  })
  test('pausing goes back to the queue and keeps the partial files', async () => {
    const c = await queued()
    const { d } = deps(
      waits(async () => {
        put(fs, `/data/files/.youtube/work/${c.id}/${V}.f137.mp4.part`, 'half')
        // Settings exist by now: the download saved the library folder in them.
        await db.youtubeSettings.update({ where: { user: 'editor' }, data: { paused: true } })
      }),
    )
    await downloadCopy(d, c, signal())
    expect(copy()).toMatchObject({ state: 'queued', lease: null, attempts: 0 })
    expect(fs.exists(`/data/files/.youtube/work/${c.id}/${V}.f137.mp4.part`)).toBe(true)
  })
  test('the lease is renewed while the download runs', async () => {
    const c = await queued({ due: new Date(0) })
    await downloadCopy(deps(waits(() => {})).d, c, signal()).catch(() => {})
    // The renewal moved the lease ahead before the (empty) download failed.
    expect(memory.tables.youtubeCopy[0].attempts).toBe(1)
  })
  test('shutting down goes back to the queue', async () => {
    const c = await queued()
    const stop = new AbortController()
    const { d } = deps(
      tools({
        download: (call) => {
          stop.abort('shutdown')
          return { code: null, killed: call.options.signal?.aborted ? 'aborted' : null }
        },
      }),
    )
    await downloadCopy(d, c, stop.signal)
    expect(copy()).toMatchObject({ state: 'queued', lease: null })
  })
})

describe('failures', () => {
  test('a bot check backs off all YouTube work and requeues without counting an attempt', async () => {
    const c = await queued()
    await downloadCopy(
      deps(tools({ probe: 'ERROR: [youtube] Sign in to confirm you’re not a bot' })).d,
      c,
      signal(),
    )
    expect(copy()).toMatchObject({ state: 'queued', attempts: 0, lease: null })
    const cfg = memory.tables.youtubeConfig[0]
    expect(cfg).toMatchObject({ pauseReason: 'botCheck', backoffLevel: 1 })
    expect(cfg.pausedUntil.getTime()).toBeGreaterThan(Date.now() + 59 * 60000)
    expect(await mayRun('editor')).toBe(false)
  })
  test('the backoff grows each time, up to a day', async () => {
    for (let i = 0; i < 6; i++) await backOff('rateLimited')
    const cfg = memory.tables.youtubeConfig[0]
    expect(cfg.backoffLevel).toBe(BACKOFF_HOURS.length)
    expect(cfg.pausedUntil.getTime()).toBeGreaterThan(Date.now() + 23.9 * 3600000)
  })
  test.each([
    ['a private video', { probe: 'ERROR: [youtube] x: Private video' }, 'private'],
    ['a video over the length limit', { probe: { duration: 50000 } }, 'tooLong'],
    [
      'a video over the size limit',
      { probe: { requested_formats: [{ format_id: '1', filesize: 30e9 }] } },
      'tooLarge',
    ],
    ['an unreadable probe', { probe: { id: 'nope' } }, 'unavailable'],
  ])('%s fails for good with its reason', async (_, o, reason) => {
    const c = await queued()
    await downloadCopy(deps(tools(o as Opts)).d, c, signal())
    expect(copy()).toMatchObject({ state: 'failed', reason, attempts: 1, lease: null })
    expect(copy().finished).toBeInstanceOf(Date)
    expect(copy().error).toBeTruthy()
  })
  test('network problems retry later, and give up after six attempts', async () => {
    const c = await queued()
    await downloadCopy(deps(tools({ probe: 'ERROR: HTTP Error 503' })).d, c, signal())
    expect(copy()).toMatchObject({ state: 'queued', attempts: 1, reason: 'transient' })
    expect(copy().due.getTime()).toBeGreaterThan(Date.now() + 60000)
    Object.assign(copy(), { state: 'downloading', lease: 'L' })
    await downloadCopy(
      deps(tools({ probe: 'ERROR: HTTP Error 503' })).d,
      { ...c, attempts: 5 },
      signal(),
    )
    expect(copy()).toMatchObject({ state: 'failed', attempts: 6 })
  })
  test('premieres and live streams wait an hour', async () => {
    const c = await queued()
    await downloadCopy(deps(tools({ probe: { live_status: 'is_upcoming' } })).d, c, signal())
    expect(copy()).toMatchObject({ state: 'queued', attempts: 0 })
    expect(copy().due.getTime()).toBeGreaterThan(Date.now() + 59 * 60000)
  })
  test('not enough free space or quota fails with a reason people can act on', async () => {
    const c = await queued()
    fs.devices.get('1')!.free = 1e9
    await downloadCopy(deps(tools()).d, c, signal())
    expect(copy()).toMatchObject({ state: 'failed', reason: 'noSpace' })
    fs.devices.get('1')!.free = 5e11
    memory.tables.user.find((u) => u.id === 'editor')!.quota = 10n
    Object.assign(copy(), { state: 'downloading', lease: 'L' })
    await downloadCopy(deps(tools()).d, { ...c, attempts: 0 }, signal())
    expect(copy()).toMatchObject({
      state: 'failed',
      reason: 'noSpace',
      error: 'This video would go over the storage quota.',
    })
  })
  test('a full mounted disk fails too', async () => {
    fs.dir('/mounts/media/library', { dev: 'disk2' })
    fs.devices.get('disk2')!.free = 100
    const m = (await manage(user('admin'), {
      op: 'register',
      root: 'media',
      path: 'library',
      name: 'Library',
      writable: true,
      members: [{ user: 'editor', edit: true }],
    })) as { id: string }
    const root = memory.tables.item.find((x) => x.mount === m.id && x.parent === null)!
    const c = await queued({ folder: root.id })
    await downloadCopy(deps(tools()).d, c, signal())
    expect(copy()).toMatchObject({ state: 'failed', reason: 'noSpace' })
  })
  test('a destination that is gone fails for good', async () => {
    const c = await queued({ folder: 'missing' })
    await downloadCopy(deps(tools()).d, c, signal())
    expect(copy()).toMatchObject({ state: 'failed', reason: 'folder' })
  })
  test.each([
    ['no file', { files: false }, 'yt-dlp finished without a file.'],
    [
      'no sound',
      {
        ffprobe: {
          format: { duration: '120' },
          streams: [{ codec_type: 'video', codec_name: 'h264', width: 1 }],
        },
      },
      'The downloaded file is missing its video or sound.',
    ],
    ['a short file', { ffprobe: streams(60) }, 'The download was cut short.'],
    ['an unreadable file', { ffprobe: 1 }, 'The downloaded file couldn’t be read.'],
    [
      'a failed download',
      { download: () => fail('ERROR: unexpected crash') },
      'ERROR: unexpected crash',
    ],
  ])('%s is retried with the reason shown', async (_, o, error) => {
    const c = await queued()
    await downloadCopy(deps(tools(o as Opts)).d, c, signal())
    expect(copy()).toMatchObject({ state: 'queued', attempts: 1, error })
  })
  test('errors that are not yt-dlp’s are stored without private details', async () => {
    const c = await queued()
    const { d } = deps(tools())
    d.run = async () => {
      throw Error('spawn failed for https://rr1.googlevideo.com/videoplayback?ip=1.2.3.4')
    }
    await downloadCopy(d, c, signal())
    expect(copy().error).toBe('spawn failed for <media address>')
  })
})

describe('copies that should not run', () => {
  test('a copy whose owner or video is gone goes back to listed', async () => {
    const c = await queued({ owner: 'gone' })
    const { d, calls } = deps(tools())
    await downloadCopy(d, c, signal())
    expect(copy()).toMatchObject({ state: 'listed', lease: null })
    expect(calls).toEqual([])
  })
  test('a copy from a paused source waits an hour', async () => {
    const s = await db.youtubeSource.create({
      data: { owner: 'editor', kind: 'channel', input: 'x', paused: true },
    })
    const c = await queued({ source: s.id })
    await downloadCopy(deps(tools()).d, c, signal())
    expect(copy()).toMatchObject({ state: 'queued', lease: null })
    expect(copy().due.getTime()).toBeGreaterThan(Date.now() + 59 * 60000)
  })
  test('the feature switch, an administrator pause and the owner’s pause all stop downloads', async () => {
    expect(await mayRun('editor')).toBe(true)
    memory.tables.instance[0].youtube = false
    expect(await mayRun('editor')).toBe(false)
    memory.tables.instance[0].youtube = true
    config({ paused: true })
    expect(await mayRun('editor')).toBe(false)
    memory.tables.youtubeConfig[0].paused = false
    await db.youtubeSettings.create({ data: { user: 'editor', paused: true } })
    expect(await mayRun('editor')).toBe(false)
  })
})

describe('checking files', () => {
  test('ffprobe reports streams and length; missing fields are null', async () => {
    const { d, calls } = deps(() => json({ format: {}, streams: [{ codec_type: 'audio' }] }))
    expect(await probeFile(d, '/w/a.mp4', '/w')).toEqual({
      duration: null,
      width: null,
      height: null,
      vcodec: null,
      acodec: null,
    })
    expect(calls[0].args).toEqual([
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      '/w/a.mp4',
    ])
    expect(await probeFile(deps(() => ({ stdout: '' })).d, '/w/a.mp4', '/w')).toMatchObject({
      duration: null,
    })
  })
})
