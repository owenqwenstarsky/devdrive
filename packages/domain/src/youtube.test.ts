// Videos (the YouTube archive): what people ask for, what they see and the administrator's controls.
// Everything runs in memory; downloads themselves are the worker's (apps/worker/src/youtube).
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
import { memory } from '../../database/src/memory'
import { db } from '../../database/src/client'
import { setup, user, type Who } from '../../storage/src/fixture'
import { putAsset } from '../../storage/src/youtubeAssets'
import { countCookies, folderLabel, reachedEnding, videoAsset, videoCommand } from './youtube'
import { command, list } from './items'
import { manage, type Summary } from './mounts'
import type {
  AddResult,
  ChannelPage,
  Downloads,
  Page,
  PlaylistPage,
  SourceInfo,
  VideoAdmin,
  VideoCard,
  VideoDetail,
  VideoHome,
  VideoSettings,
  VideoStatus,
} from '../../contracts/src/videos'

let fs: ReturnType<typeof setup>
beforeEach(() => {
  fs = setup()
})

const run = <T = unknown>(who: Who, op: string, b: object = {}) =>
  videoCommand(user(who), { ...b, op }) as Promise<T>
const V = (c: string) => c.repeat(11)
const CH = 'UC' + 'a'.repeat(22)
const CH2 = 'UC' + 'b'.repeat(22)
const PL = 'PL' + 'x'.repeat(16)
const changes = () => memory.tables.change.map((c) => c.action)
const jobs = () => memory.tables.job.map((j) => j.type + ':' + j.key)

let n = 0
function item(
  owner: string,
  name: string,
  o: { parent?: string | null; kind?: string; trashed?: Date | null; mount?: string | null } = {},
) {
  const id = 'i' + ++n
  memory.tables.item.push({
    id,
    owner,
    parent: o.parent ?? null,
    name,
    kind: o.kind ?? 'file',
    tags: [],
    size: 10n,
    head: 1,
    trashed: o.trashed ?? null,
    updated: new Date(Date.now() + n),
    mount: o.mount ?? null,
  })
  return id
}
const folder = (owner: string, name: string, parent: string | null = null) =>
  item(owner, name, { kind: 'folder', parent })
const share = (target: string, who: string, edit = false) =>
  memory.tables.grant.push({ item: target, user: who, edit, comment: false })
async function video(id: string, data: Record<string, unknown> = {}) {
  return db.youtubeVideo.create({ data: { id, title: 'Video ' + id[0], ...data } })
}
/** An archived copy: a Drive file in `parent` plus its copy row. */
async function archived(
  owner: string,
  id: string,
  data: Record<string, unknown> = {},
  parent: string | null = null,
) {
  const file = item(owner, id + '.mp4', { parent })
  await db.youtubeCopy.create({
    data: { owner, video: id, state: 'done', item: file, finished: new Date(), bytes: 100n, ...data },
  })
  return file
}
const copyOf = (owner: string, id: string) =>
  memory.tables.youtubeCopy.find((c) => c.owner === owner && c.video === id)
const ids = (p: { items: VideoCard[] }) => p.items.map((c) => c.id)

describe('routing', () => {
  test('unknown and inherited ops are refused', async () => {
    await expect(run('editor', 'nope')).rejects.toMatchObject({ status: 400 })
    await expect(run('editor', 'toString')).rejects.toMatchObject({ status: 400 })
    await expect(videoCommand(user('editor'), null)).rejects.toMatchObject({ status: 400 })
  })
  test('administration is for administrators only', async () => {
    await expect(run('editor', 'adminStatus')).rejects.toMatchObject({ status: 403 })
    await expect(run('admin', 'adminStatus')).resolves.toMatchObject({ enabled: true })
  })
  test('people can do nothing while Videos is off, but administrators can turn it back on', async () => {
    await run('admin', 'enable', { enabled: false })
    await expect(run('editor', 'status')).rejects.toMatchObject({
      status: 403,
      message: 'Videos are turned off',
    })
    await expect(run('admin', 'home')).rejects.toMatchObject({ status: 403 })
    await run('admin', 'enable', { enabled: true })
    await expect(run('editor', 'status')).resolves.toMatchObject({ queued: 0 })
    expect(changes()).toEqual(['videosOff', 'videosOn'])
  })
  test('Drive state says whether Videos is on', async () => {
    const state = await list(user('editor'), new URLSearchParams())
    expect(state.videos).toEqual({ enabled: true })
    memory.tables.instance[0].youtube = false
    expect((await list(user('editor'), new URLSearchParams())).videos).toEqual({ enabled: false })
  })
})

describe('adding', () => {
  test('a video link queues a one-off download and asks the worker to look it up', async () => {
    const r = await run<AddResult>('editor', 'add', { link: 'https://youtu.be/' + V('a') })
    expect(r).toMatchObject({
      kind: 'video',
      video: { id: V('a'), title: V('a'), state: 'queued', mine: true },
    })
    expect(copyOf('editor', V('a'))).toMatchObject({
      state: 'queued',
      priority: 2,
      preset: 'compatible',
      height: 1080,
    })
    expect(memory.tables.youtubeVideo[0]).toMatchObject({ id: V('a'), title: '' })
    expect(jobs()).toEqual(['yt-resolve:' + V('a')])
    expect(changes()).toEqual(['videoArchive'])
  })
  test('adding the same video again keeps one copy and one job', async () => {
    await run('editor', 'add', { link: 'https://www.youtube.com/watch?v=' + V('a') })
    await run('editor', 'add', {
      link: 'https://www.youtube.com/watch?v=' + V('a'),
      options: { preset: 'audio' },
    })
    expect(memory.tables.youtubeCopy).toHaveLength(1)
    expect(copyOf('editor', V('a'))?.preset).toBe('compatible')
    expect(memory.tables.job).toHaveLength(1)
  })
  test('options and library settings shape the queued copy', async () => {
    await run('editor', 'saveSettings', { preset: 'best', height: 2160 })
    await run('editor', 'add', { link: 'https://youtu.be/' + V('a') })
    expect(copyOf('editor', V('a'))).toMatchObject({ preset: 'best', height: 2160 })
    await run('editor', 'add', {
      link: 'https://youtu.be/' + V('b'),
      options: { preset: 'audio', height: 720 },
    })
    expect(copyOf('editor', V('b'))).toMatchObject({ preset: 'audio', height: 720 })
  })
  test('a channel link subscribes once and asks the worker to list it', async () => {
    const r = await run<AddResult>('editor', 'add', {
      link: 'https://www.youtube.com/@SomeChannel',
      options: { backfill: 'latest', latest: 20 },
    })
    expect(r.kind).toBe('source')
    const source = (r as Extract<AddResult, { kind: 'source' }>).source
    expect(source).toMatchObject({
      kind: 'channel',
      remote: null,
      input: 'https://www.youtube.com/@SomeChannel',
      backfill: 'latest',
      latest: 20,
      state: 'resolving',
      tabs: ['videos', 'streams'],
    })
    expect(jobs()).toEqual(['yt-index:' + source.id])
    expect(changes()).toEqual(['videoSubscribe'])
    const again = await run<AddResult>('editor', 'add', {
      link: 'https://youtube.com/@SomeChannel/videos',
    })
    expect((again as Extract<AddResult, { kind: 'source' }>).source.id).toBe(source.id)
    expect(memory.tables.youtubeSource).toHaveLength(1)
  })
  test('a channel id link is recognised by id even when pasted differently', async () => {
    const a = await run<AddResult>('editor', 'add', { link: 'https://www.youtube.com/channel/' + CH })
    expect((a as Extract<AddResult, { kind: 'source' }>).source.remote).toBe(CH)
    memory.tables.youtubeSource[0].input = 'https://www.youtube.com/@resolved'
    await run('editor', 'add', { link: 'https://www.youtube.com/channel/' + CH + '/videos' })
    expect(memory.tables.youtubeSource).toHaveLength(1)
  })
  test('a playlist downloads everything in it, and a video in a playlist picks one or the other', async () => {
    const p = await run<AddResult>('editor', 'add', {
      link: 'https://www.youtube.com/playlist?list=' + PL,
    })
    expect((p as Extract<AddResult, { kind: 'source' }>).source).toMatchObject({
      kind: 'playlist',
      remote: PL,
      backfill: 'all',
      tabs: ['videos'],
    })
    const link = 'https://www.youtube.com/watch?v=' + V('c') + '&list=' + PL
    expect((await run<AddResult>('editor', 'add', { link })).kind).toBe('video')
    expect((await run<AddResult>('editor', 'add', { link, mode: 'playlist' })).kind).toBe('source')
    expect(memory.tables.youtubeSource).toHaveLength(1)
  })
  test('links that are not YouTube, mixes and bad options are refused', async () => {
    await expect(
      run('editor', 'add', { link: 'https://example.com/watch?v=' + V('a') }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'invalid',
    })
    await expect(
      run('editor', 'add', { link: 'https://www.youtube.com/playlist?list=RD' + V('a') }),
    ).rejects.toMatchObject({ status: 400 })
    await expect(
      run('editor', 'add', { link: 'https://youtu.be/' + V('a'), options: { height: 999 } }),
    ).rejects.toMatchObject({ name: 'ZodError' })
    await expect(
      run('editor', 'add', { link: 'https://youtu.be/' + V('a'), options: { include: '(a+)+' } }),
    ).rejects.toMatchObject({ name: 'ZodError' })
    await expect(
      run('editor', 'add', {
        link: 'https://youtu.be/' + V('a'),
        options: { minSeconds: 600, maxSeconds: 60 },
      }),
    ).rejects.toMatchObject({ status: 400 })
    expect(memory.tables.youtubeCopy).toHaveLength(0)
  })
  test('the number of sources is limited', async () => {
    for (let i = 0; i < 500; i++)
      memory.tables.youtubeSource.push({
        id: 's' + i,
        owner: 'editor',
        kind: 'playlist',
        remote: 'PLx' + i,
        input: 'x' + i,
      })
    await expect(
      run('editor', 'add', { link: 'https://www.youtube.com/playlist?list=' + PL }),
    ).rejects.toMatchObject({ status: 409 })
  })
})

describe('destination folders', () => {
  test('must be folders the person can edit and that are not in trash', async () => {
    const mine = folder('editor', 'Clips')
    const theirs = folder('viewer', 'Theirs')
    const viewOnly = folder('viewer', 'Look')
    share(viewOnly, 'editor', false)
    const trashed = item('editor', 'Old', { kind: 'folder', trashed: new Date() })
    const file = item('editor', 'notes.txt')
    const add = (f: string) =>
      run('editor', 'add', { link: 'https://youtu.be/' + V('a'), options: { folder: f } })
    await expect(add(theirs)).rejects.toMatchObject({ status: 404, message: 'Folder unavailable' })
    await expect(add(viewOnly)).rejects.toMatchObject({ status: 404 })
    await expect(add(trashed)).rejects.toMatchObject({ status: 404 })
    await expect(add(file)).rejects.toMatchObject({ status: 400 })
    await add(mine)
    expect(copyOf('editor', V('a'))?.folder).toBe(mine)
  })
  test('mounted folders must be ones the person can write to', async () => {
    fs.dir('/mounts/media/rw')
    fs.dir('/mounts/media/ro')
    const register = (writable: boolean) =>
      manage(user('admin'), {
        op: 'register',
        root: 'media',
        path: writable ? 'rw' : 'ro',
        name: 'Lib' + writable,
        writable,
        members: writable ? [{ user: 'editor', edit: true }] : [],
      }) as Promise<Summary>
    const rw = await register(true)
    await run('editor', 'add', { link: 'https://youtu.be/' + V('a'), options: { folder: rw.item } })
    expect(copyOf('editor', V('a'))?.folder).toBe(rw.item)
    const ro = await register(false)
    await expect(
      run('admin', 'add', { link: 'https://youtu.be/' + V('b'), options: { folder: ro.item } }),
    ).rejects.toMatchObject({ status: 404, message: 'Folder unavailable' })
  })
  test('folder labels show where videos go', async () => {
    const yt = folder('editor', 'YouTube')
    const sub = folder('editor', 'Talks', yt)
    const db2 = await import('../../database/src/client')
    await db2.db.$transaction(async (tx) => {
      expect(await folderLabel(tx, 'editor', sub)).toBe('My Drive / YouTube / Talks')
      expect(await folderLabel(tx, 'viewer', sub)).toBe('Shared with me / YouTube / Talks')
      expect(await folderLabel(tx, 'editor', null)).toBe(null)
      expect(await folderLabel(tx, 'editor', 'missing')).toBe(null)
    })
  })
})

describe('settings and status', () => {
  test('defaults, saving and validation', async () => {
    expect(await run<VideoSettings>('editor', 'settings')).toEqual({
      folder: null,
      folderName: null,
      preset: 'compatible',
      height: 1080,
      subLangs: ['en'],
      autoSubs: true,
      autoplay: true,
      sponsor: 'off',
      watchedAt: 92,
      paused: false,
      saved: false,
    })
    const yt = folder('editor', 'YouTube')
    const saved = await run<VideoSettings>('editor', 'saveSettings', {
      folder: yt,
      subLangs: ['en', 'de'],
      sponsor: 'skip',
      watchedAt: 80,
    })
    expect(saved).toMatchObject({
      folder: yt,
      folderName: 'My Drive / YouTube',
      subLangs: ['en', 'de'],
      sponsor: 'skip',
      watchedAt: 80,
      saved: true,
    })
    await expect(run('editor', 'saveSettings', { subLangs: [] })).rejects.toMatchObject({
      name: 'ZodError',
    })
    await expect(run('editor', 'saveSettings', { subLangs: ['en;rm'] })).rejects.toMatchObject({
      name: 'ZodError',
    })
    await expect(run('editor', 'saveSettings', { watchedAt: 20 })).rejects.toMatchObject({
      name: 'ZodError',
    })
  })
  test('status counts the person’s downloads and shows pauses', async () => {
    await run('editor', 'add', { link: 'https://youtu.be/' + V('a') })
    await video(V('b'))
    await db.youtubeCopy.create({ data: { owner: 'editor', video: V('b'), state: 'failed' } })
    await db.youtubeCopy.create({ data: { owner: 'viewer', video: V('b'), state: 'queued' } })
    expect(await run<VideoStatus>('editor', 'status')).toEqual({
      active: 0,
      queued: 1,
      failed: 1,
      paused: false,
      server: { paused: false, until: null, reason: null },
    })
    expect(await run<VideoStatus>('editor', 'pauseMine', { paused: true })).toMatchObject({
      paused: true,
    })
    const until = new Date(Date.now() + 3600_000)
    await db.youtubeConfig.create({ data: { id: 1, pausedUntil: until, pauseReason: 'bot' } })
    expect((await run<VideoStatus>('editor', 'status')).server).toEqual({
      paused: true,
      until: until.toISOString(),
      reason: 'bot',
    })
    await run('admin', 'adminPause', { paused: true })
    expect((await run<VideoStatus>('editor', 'status')).server).toMatchObject({
      paused: true,
      reason: null,
    })
  })
})

describe('the download queue', () => {
  beforeEach(async () => {
    for (const c of 'abcd') await video(V(c))
    await db.youtubeCopy.create({ data: { owner: 'editor', video: V('a'), state: 'listed' } })
    await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('b'), state: 'failed', error: 'x', attempts: 3 },
    })
    await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('c'), state: 'queued', priority: 0 },
    })
    await archived('editor', V('d'))
  })
  test('archive queues listed videos the person already has, and nothing else', async () => {
    expect(await run('editor', 'archive', { ids: [V('a'), V('z')] })).toEqual({ queued: 1 })
    expect(copyOf('editor', V('a'))).toMatchObject({ state: 'queued', priority: 2 })
    expect(copyOf('editor', V('z'))).toBeUndefined()
    expect(await run('viewer', 'archive', { ids: [V('a')] })).toEqual({ queued: 0 })
    // Archived videos stay archived.
    await run('editor', 'archive', { ids: [V('d'), V('a')] })
    expect(copyOf('editor', V('d'))?.state).toBe('done')
  })
  test('retry, cancel, prioritize and ignore', async () => {
    expect(await run('editor', 'retry', { ids: [V('a'), V('b')] })).toEqual({ queued: 1 })
    expect(copyOf('editor', V('b'))).toMatchObject({
      state: 'queued',
      attempts: 0,
      error: null,
      priority: 1,
    })
    expect(await run('editor', 'cancel', { ids: [V('b'), V('d')] })).toEqual({ canceled: 1 })
    expect(copyOf('editor', V('b'))?.state).toBe('listed')
    await run('editor', 'prioritize', { id: V('c') })
    expect(copyOf('editor', V('c'))?.priority).toBe(3)
    await expect(run('editor', 'prioritize', { id: V('a') })).rejects.toMatchObject({ status: 404 })
    await expect(run('viewer', 'prioritize', { id: V('c') })).rejects.toMatchObject({ status: 404 })
    expect(await run('editor', 'ignore', { ids: [V('a'), V('c'), V('d')] })).toEqual({ changed: 2 })
    expect(copyOf('editor', V('c'))?.state).toBe('ignored')
    expect(await run('editor', 'ignore', { ids: [V('a')], value: false })).toEqual({ changed: 1 })
    expect(copyOf('editor', V('a'))?.state).toBe('listed')
  })
  test('remove trashes the Drive file and keeps the video from coming back', async () => {
    const file = copyOf('editor', V('d'))!.item!
    expect(await run('editor', 'remove', { ids: [V('d'), V('a')] })).toEqual({ removed: 1 })
    expect(memory.tables.item.find((x) => x.id === file)?.trashed).toBeInstanceOf(Date)
    expect(copyOf('editor', V('d'))).toMatchObject({ state: 'deleted', item: null })
    // Retrying a removed video downloads it again.
    expect(await run('editor', 'retry', { ids: [V('d')] })).toEqual({ queued: 1 })
  })
  test('downloads lists active, queued, failed and recent videos', async () => {
    await db.youtubeCopy.updateMany({
      where: { video: V('a') },
      data: { state: 'downloading', phase: 'video', progress: 0.5 },
    })
    const d = await run<Downloads>('editor', 'downloads')
    expect(d.active.map((r) => r.video.id)).toEqual([V('a')])
    expect(d.active[0].download).toMatchObject({ phase: 'video', progress: 0.5 })
    expect(d.queued.map((r) => r.video.id)).toEqual([V('c')])
    expect(d.queued[0].download).toMatchObject({ phase: 'waiting' })
    expect(d.failed[0]).toMatchObject({ error: 'x', attempts: 3 })
    expect(d.failed[0].video.error).toBe('x')
    expect(d.done[0]).toMatchObject({ bytes: 100, video: { item: copyOf('editor', V('d'))!.item } })
    expect(d.status.queued).toBe(1)
  })
})

describe('watching', () => {
  beforeEach(async () => {
    await video(V('a'), { duration: 100 })
    await archived('editor', V('a'))
  })
  test('progress is saved, throttled and marks videos watched', async () => {
    expect(await run('editor', 'progress', { id: V('a'), position: 10, duration: 100 })).toEqual({
      ok: true,
      saved: true,
      watched: false,
    })
    expect(await run('editor', 'progress', { id: V('a'), position: 20, duration: 100 })).toEqual({
      ok: true,
      saved: false,
    })
    vi.useFakeTimers({ now: Date.now() + 5000, toFake: ['Date'] })
    try {
      expect(await run('editor', 'progress', { id: V('a'), position: 95, duration: 100 })).toMatchObject(
        { watched: true },
      )
    } finally {
      vi.useRealTimers()
    }
    expect(memory.tables.youtubeProgress[0]).toMatchObject({ position: 95, watched: true })
    // Progress never reaches the change feed.
    expect(changes()).toEqual([])
    await expect(
      run('viewer', 'progress', { id: V('z'), position: 1, duration: 2 }),
    ).rejects.toMatchObject({ status: 404 })
  })
  test('reaching the last chapter counts as watched when that chapter is the ending', async () => {
    await video(V('b'), {
      duration: 100,
      chapters: [
        { start: 0, end: 88, title: 'Talk' },
        { start: 88, end: 100, title: 'Credits' },
      ],
    })
    await archived('editor', V('b'))
    expect(await run('editor', 'progress', { id: V('b'), position: 89, duration: 100 })).toMatchObject({
      watched: true,
    })
  })
  test('reachedEnding needs two chapters, the last in the final 15%, and playback inside it', () => {
    const ch = [{ start: 0 }, { start: 90 }]
    expect(reachedEnding(ch, 90, 100)).toBe(true)
    expect(reachedEnding(ch, 89, 100)).toBe(false)
    expect(reachedEnding([{ start: 0 }, { start: 50 }], 60, 100)).toBe(false)
    expect(reachedEnding([{ start: 90 }], 95, 100)).toBe(false)
    expect(reachedEnding(null, 95, 100)).toBe(false)
    expect(reachedEnding(ch, 95, 0)).toBe(false)
    expect(reachedEnding([{ start: 0 }, {}], 95, 100)).toBe(false)
  })
  test('watched marks and unmarks, skipping unknown videos', async () => {
    await run('editor', 'watched', { ids: [V('a'), V('z')], value: true })
    expect(memory.tables.youtubeProgress).toEqual([
      expect.objectContaining({ video: V('a'), watched: true }),
    ])
    await run('editor', 'watched', { ids: [V('a')], value: false })
    expect(memory.tables.youtubeProgress[0]).toMatchObject({ watched: false, position: 0 })
  })
})

describe('who sees what', () => {
  test('archived videos are visible to whoever can open their Drive file', async () => {
    const shared = folder('editor', 'Shared clips')
    await video(V('a'))
    await video(V('b'))
    await archived('editor', V('a'), {}, shared)
    await archived('editor', V('b'))
    expect(ids(await run<Page<VideoCard>>('viewer', 'library'))).toEqual([])
    share(shared, 'viewer')
    const page = await run<Page<VideoCard>>('viewer', 'library')
    expect(ids(page)).toEqual([V('a')])
    expect(page.items[0]).toMatchObject({ mine: false, item: copyOf('editor', V('a'))!.item })
    await expect(run('stranger', 'video', { id: V('a') })).rejects.toMatchObject({ status: 404 })
    expect(await run<VideoDetail>('viewer', 'video', { id: V('a') })).toMatchObject({
      id: V('a'),
      mine: false,
    })
    // Trashing the file hides it again.
    memory.tables.item.find((x) => x.id === copyOf('editor', V('a'))!.item)!.trashed = new Date()
    expect(ids(await run<Page<VideoCard>>('viewer', 'library'))).toEqual([])
  })
  test('copies that aren’t archived are their owner’s alone', async () => {
    const shared = folder('editor', 'Shared clips')
    share(shared, 'viewer')
    await video(V('a'))
    await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('a'), state: 'queued', folder: shared },
    })
    expect(ids(await run<Page<VideoCard>>('editor', 'search', { q: 'video' }))).toEqual([V('a')])
    expect(ids(await run<Page<VideoCard>>('viewer', 'search', { q: 'video' }))).toEqual([])
    await expect(run('viewer', 'video', { id: V('a') })).rejects.toMatchObject({ status: 404 })
  })
  test('the viewer’s own archived copy wins, and a shared one stands in for their own unfinished one', async () => {
    const shared = folder('editor', 'Shared clips')
    share(shared, 'viewer')
    await video(V('a'))
    const theirs = await archived('editor', V('a'), {}, shared)
    await db.youtubeCopy.create({
      data: { owner: 'viewer', video: V('a'), state: 'failed', error: 'nope' },
    })
    const d = await run<VideoDetail>('viewer', 'video', { id: V('a') })
    expect(d).toMatchObject({ mine: false, item: theirs, state: 'failed' })
    expect(d.file?.item).toBe(theirs)
    const own = await archived('viewer', V('b'))
    await video(V('b'))
    await db.youtubeCopy.deleteMany({ where: { owner: 'viewer', video: V('a') } })
    const mineFile = item('viewer', 'mine.mp4')
    await db.youtubeCopy.create({
      data: { owner: 'viewer', video: V('a'), state: 'done', item: mineFile },
    })
    expect(await run<VideoDetail>('viewer', 'video', { id: V('a') })).toMatchObject({
      mine: true,
      item: mineFile,
    })
    expect(own).toBeTruthy()
  })
  test('mounted videos follow mount access', async () => {
    fs.dir('/mounts/media/lib')
    const m = (await manage(user('admin'), {
      op: 'register',
      root: 'media',
      path: 'lib',
      name: 'Lib',
      writable: true,
      members: [{ user: 'editor', edit: true }],
    })) as Summary
    fs.file('/mounts/media/lib/a.mp4', 'x')
    const { browse } = await import('./mounts')
    const page = await browse(user('editor'), m.item, new URLSearchParams())
    const file = page.items.find((x) => x.name === 'a.mp4')!
    await video(V('a'))
    await db.youtubeCopy.create({
      data: { owner: 'admin', video: V('a'), state: 'done', item: file.id, mount: m.id },
    })
    expect(ids(await run<Page<VideoCard>>('editor', 'library'))).toEqual([V('a')])
    expect(ids(await run<Page<VideoCard>>('viewer', 'library'))).toEqual([])
    // The owner trashing the mounted file shows it In trash, and Restore brings it back.
    await command(user('admin'), { op: 'trash', id: file.id })
    expect((await run<VideoDetail>('admin', 'video', { id: V('a') })).trashed).toBe(true)
    expect(await run('admin', 'restore', { ids: [V('a')] })).toEqual({ restored: 1 })
    expect((await run<VideoDetail>('admin', 'video', { id: V('a') })).trashed).toBe(false)
    memory.tables.mount.find((x) => x.id === m.id)!.disabled = true
    expect(ids(await run<Page<VideoCard>>('editor', 'library'))).toEqual([])
  })
  test('Drive items carry their video id', async () => {
    await video(V('a'))
    const file = await archived('editor', V('a'))
    const state = await list(user('editor'), new URLSearchParams())
    const marker = (items: { id: string }[]) =>
      (items.find((x) => x.id === file) as { video?: unknown } | undefined)?.video
    expect(marker(state.items)).toEqual({ id: V('a') })
    memory.tables.instance[0].youtube = false
    const off = await list(user('editor'), new URLSearchParams())
    expect(marker(off.items)).toBeUndefined()
  })
})

describe('videos in trash', () => {
  const trash = (...list: string[]) => {
    for (const id of list) memory.tables.item.find((x) => x.id === id)!.trashed = new Date()
  }
  const trashedOf = (...list: string[]) =>
    list.map((id) => memory.tables.item.find((x) => x.id === id)!.trashed)
  beforeEach(async () => {
    await video(V('a'))
  })
  test('a file moved to trash shows as In trash, and Restore brings it back', async () => {
    const file = await archived('editor', V('a'))
    trash(file)
    expect(await run<VideoDetail>('editor', 'video', { id: V('a') })).toMatchObject({
      state: 'done',
      item: null,
      trashed: true,
      file: null,
    })
    expect(ids(await run<Page<VideoCard>>('editor', 'library'))).toEqual([])
    expect(await run('editor', 'restore', { ids: [V('a'), V('z')] })).toEqual({ restored: 1 })
    expect(trashedOf(file)).toEqual([null])
    expect(await run<VideoDetail>('editor', 'video', { id: V('a') })).toMatchObject({
      item: file,
      trashed: false,
    })
  })
  test('a folder above the file in trash counts too, and Restore brings back each trashed level', async () => {
    const outer = folder('editor', 'YouTube')
    const inner = folder('editor', 'Chef', outer)
    const file = await archived('editor', V('a'), {}, inner)
    trash(outer, file)
    expect((await run<VideoDetail>('editor', 'video', { id: V('a') })).trashed).toBe(true)
    expect(await run('editor', 'restore', { ids: [V('a')] })).toEqual({ restored: 1 })
    expect(trashedOf(outer, inner, file)).toEqual([null, null, null])
  })
  test('unfinished copies, other people’s files and missing files are never In trash', async () => {
    const file = await archived('editor', V('a'))
    trash(file)
    await db.youtubeCopy.create({ data: { owner: 'viewer', video: V('a'), state: 'queued' } })
    expect(await run<VideoDetail>('viewer', 'video', { id: V('a') })).toMatchObject({
      state: 'queued',
      trashed: false,
    })
    expect(await run('viewer', 'restore', { ids: [V('a')] })).toEqual({ restored: 0 })
    memory.tables.item.splice(
      memory.tables.item.findIndex((x) => x.id === file),
      1,
    )
    expect((await run<VideoDetail>('editor', 'video', { id: V('a') })).trashed).toBe(false)
    expect(await run('editor', 'restore', { ids: [V('a')] })).toEqual({ restored: 0 })
  })
  test('Downloads shows a recent file in trash as In trash', async () => {
    const file = await archived('editor', V('a'))
    trash(file)
    const d = await run<Downloads>('editor', 'downloads')
    expect(d.done[0].video).toMatchObject({ item: null, trashed: true })
  })
})

describe('library, search and home', () => {
  beforeEach(async () => {
    const day = 86400_000
    await video(V('a'), {
      title: 'Cooking pasta',
      published: new Date(3 * day),
      duration: 60,
      views: 10n,
      kind: 'video',
      channel: CH,
    })
    await video(V('b'), {
      title: 'Short thing',
      published: new Date(2 * day),
      duration: 30,
      views: 500n,
      kind: 'short',
      channel: CH,
    })
    await video(V('c'), {
      title: 'Live show',
      published: new Date(1 * day),
      duration: 3600,
      views: 50n,
      kind: 'live',
      channel: CH2,
      goneSince: new Date(),
    })
    await video(V('d'), { title: 'Song', published: new Date(4 * day), duration: 200, channel: CH })
    await db.youtubeChannel.create({ data: { id: CH, title: 'Chef' } })
    await db.youtubeChannel.create({ data: { id: CH2, title: 'Shows' } })
    await archived('editor', V('a'), { finished: new Date(10) })
    await archived('editor', V('b'), { finished: new Date(20) })
    await archived('editor', V('c'), { finished: new Date(30) })
    await archived('editor', V('d'), { finished: new Date(40), preset: 'audio' })
  })
  test('filters and sorts', async () => {
    const lib = (b: object) => run<Page<VideoCard>>('editor', 'library', b).then(ids)
    expect(await lib({})).toEqual([V('d'), V('c'), V('b'), V('a')])
    expect(await lib({ sort: 'newest' })).toEqual([V('d'), V('a'), V('b'), V('c')])
    expect(await lib({ sort: 'oldest' })).toEqual([V('c'), V('b'), V('a'), V('d')])
    expect(await lib({ sort: 'longest' })).toEqual([V('c'), V('d'), V('a'), V('b')])
    expect((await lib({ sort: 'popular' })).slice(0, 3)).toEqual([V('b'), V('c'), V('a')])
    expect(await lib({ filter: 'shorts' })).toEqual([V('b')])
    expect(await lib({ filter: 'live' })).toEqual([V('c')])
    expect(await lib({ filter: 'gone' })).toEqual([V('c')])
    expect(await lib({ filter: 'audio' })).toEqual([V('d')])
    await run('editor', 'watched', { ids: [V('a')], value: true })
    expect(await lib({ filter: 'unwatched' })).toEqual([V('d'), V('c'), V('b')])
    await expect(lib({ after: 'x' })).rejects.toMatchObject({ name: 'ZodError' })
  })
  test('pages', async () => {
    for (let i = 0; i < 50; i++) {
      const id = 'p' + String(i).padStart(10, '0')
      await video(id)
      await archived('editor', id)
    }
    const first = await run<Page<VideoCard>>('editor', 'library')
    expect(first.items).toHaveLength(48)
    expect(first.next).toBe('48')
    const second = await run<Page<VideoCard>>('editor', 'library', { after: first.next })
    expect(second.items).toHaveLength(6)
    expect(second.next).toBe(null)
  })
  test('search matches titles, channels and descriptions', async () => {
    const q = (s: string) => run<Page<VideoCard>>('editor', 'search', { q: s }).then(ids)
    expect(await q('pasta')).toEqual([V('a')])
    expect(await q('SHORT thing')).toEqual([V('b')])
    expect(await q('nothing here')).toEqual([])
    await expect(q('  ')).rejects.toMatchObject({ name: 'ZodError' })
  })
  test('home has videos to continue, new videos and channels', async () => {
    await db.youtubeProgress.create({
      data: { user: 'editor', video: V('a'), position: 30, duration: 60 },
    })
    await run('editor', 'watched', { ids: [V('c')], value: true })
    const h = await run<VideoHome>('editor', 'home')
    expect(h.continue.map((c) => c.id)).toEqual([V('a')])
    expect(h.continue[0].progress).toMatchObject({ position: 30 })
    expect(h.fresh.map((c) => c.id)).toEqual([V('d'), V('a'), V('b')])
    expect(h.channels).toEqual([
      expect.objectContaining({ id: CH, title: 'Chef', unwatched: 3 }),
      expect.objectContaining({ id: CH2, title: 'Shows', unwatched: 0 }),
    ])
    expect(h).toMatchObject({ archived: 4, sources: 0, status: { queued: 0 } })
  })
})

describe('channels, playlists and video pages', () => {
  beforeEach(async () => {
    await db.youtubeChannel.create({
      data: { id: CH, title: 'Chef', handle: '@chef', subscribers: 1000n },
    })
    for (const [i, c] of [...'abcde'].entries())
      await video(V(c), {
        channel: CH,
        published: new Date((i + 1) * 1000),
        kind: c === 'e' ? 'short' : 'video',
      })
    await archived('editor', V('a'))
    await archived('editor', V('b'))
    await db.youtubeCopy.create({ data: { owner: 'editor', video: V('c'), state: 'listed' } })
    await db.youtubeCopy.create({ data: { owner: 'editor', video: V('d'), state: 'ignored' } })
    await archived('editor', V('e'))
  })
  test('a channel page lists archived and not-yet-archived videos by tab and filter', async () => {
    const page = (b: object = {}) => run<ChannelPage>('editor', 'channel', { id: CH, ...b })
    const p = await page()
    expect(p.channel).toMatchObject({
      id: CH,
      title: 'Chef',
      subscribers: 1000,
      url: 'https://www.youtube.com/channel/' + CH,
    })
    expect(ids(p.page)).toEqual([V('c'), V('b'), V('a')])
    expect(p.counts).toEqual({ archived: 3, listed: 4, bytes: 300 })
    expect(ids((await page({ tab: 'shorts' })).page)).toEqual([V('e')])
    expect(ids((await page({ filter: 'archived' })).page)).toEqual([V('b'), V('a')])
    expect(ids((await page({ filter: 'notArchived' })).page)).toEqual([V('c')])
    expect(ids((await page({ filter: 'ignored' })).page)).toEqual([V('d')])
    expect(ids((await page({ sort: 'oldest' })).page)).toEqual([V('a'), V('b'), V('c')])
    await expect(run('viewer', 'channel', { id: CH })).rejects.toMatchObject({ status: 404 })
    await expect(run('editor', 'channel', { id: CH2 })).rejects.toMatchObject({ status: 404 })
  })
  test('a playlist page keeps playlist order', async () => {
    await db.youtubePlaylist.create({ data: { id: PL, title: 'Best of', channel: CH } })
    for (const [position, c] of [...'cab'].entries())
      await db.youtubePlaylistEntry.create({ data: { playlist: PL, video: V(c), position } })
    await db.youtubePlaylistEntry.create({
      data: { playlist: PL, video: V('d'), position: 9, removed: new Date() },
    })
    const p = await run<PlaylistPage>('editor', 'playlist', { id: PL })
    expect(p.playlist).toMatchObject({ title: 'Best of', channel: { id: CH } })
    expect(p.page.items.map((x) => [x.id, x.position])).toEqual([
      [V('c'), 0],
      [V('a'), 1],
      [V('b'), 2],
    ])
    await expect(run('viewer', 'playlist', { id: PL })).rejects.toMatchObject({ status: 404 })
    await expect(run('editor', 'playlist', { id: 'PL' + 'q'.repeat(16) })).rejects.toMatchObject({
      status: 404,
    })
  })
  test('a video page has details and what to watch next', async () => {
    const thumb = await putAsset(Buffer.from('t'), 'vtt')
    await db.youtubeSubtitle.create({
      data: { video: V('b'), lang: 'en', auto: true, name: 'English (auto)', key: thumb, clean: thumb },
    })
    await db.youtubeSubtitle.create({
      data: { video: V('b'), lang: 'de', auto: false, name: 'German', key: thumb, clean: thumb },
    })
    await db.youtubeVideo.update({
      where: { id: V('b') },
      data: { chapters: [{ start: 0, end: 5, title: 'Intro' }], description: 'About', likes: 7n },
    })
    const d = await run<VideoDetail>('editor', 'video', { id: V('b') })
    expect(d).toMatchObject({
      description: 'About',
      likes: 7,
      chapters: [{ start: 0, end: 5, title: 'Intro' }],
      sponsor: [],
      url: 'https://www.youtube.com/watch?v=' + V('b'),
      channelInfo: { id: CH, title: 'Chef' },
      file: { item: copyOf('editor', V('b'))!.item, name: V('b') + '.mp4' },
    })
    expect(d.subtitles.map((s) => s.lang)).toEqual(['de', 'en'])
    // Up next: older videos of the channel first.
    expect(d.upNext.map((c) => c.id)).toEqual([V('a'), V('e')])
    await db.youtubePlaylist.create({ data: { id: PL, title: 'Best of' } })
    for (const [position, c] of [...'bea'].entries())
      await db.youtubePlaylistEntry.create({ data: { playlist: PL, video: V(c), position } })
    const inList = await run<VideoDetail>('editor', 'video', { id: V('b'), playlist: PL })
    expect(inList.playlist).toEqual({ id: PL, title: 'Best of', position: 1, count: 3 })
    expect(inList.upNext.map((c) => c.id)).toEqual([V('e'), V('a')])
    // A listed video has no file yet.
    expect((await run<VideoDetail>('editor', 'video', { id: V('c') })).file).toBe(null)
    await expect(run('editor', 'video', { id: V('z') })).rejects.toMatchObject({ status: 404 })
  })
})

describe('sources', () => {
  let source: SourceInfo
  beforeEach(async () => {
    const r = await run<AddResult>('editor', 'add', { link: 'https://www.youtube.com/channel/' + CH })
    source = (r as Extract<AddResult, { kind: 'source' }>).source
    memory.tables.job.length = 0
    for (const c of 'abc') await video(V(c), { channel: CH })
    await archived('editor', V('a'), { source: source.id })
    await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('b'), state: 'listed', source: source.id },
    })
    await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('c'), state: 'queued', source: source.id },
    })
  })
  test('lists sources with their counts, and hides other people’s', async () => {
    const { sources } = await run<{ sources: SourceInfo[] }>('editor', 'sources')
    expect(sources).toHaveLength(1)
    expect(sources[0].counts).toEqual({ listed: 1, queued: 1, done: 1, failed: 0, bytes: 100 })
    expect((await run<{ sources: SourceInfo[] }>('viewer', 'sources')).sources).toEqual([])
    await expect(run('viewer', 'source', { id: source.id })).rejects.toMatchObject({ status: 404 })
  })
  test('other tabs ask for a new listing; a new backfill choice queues from what is listed', async () => {
    await run('editor', 'updateSource', { id: source.id, preset: 'audio' })
    expect(memory.tables.job).toHaveLength(0)
    // Not listed yet: the first listing applies the choice.
    let s = await run<SourceInfo>('editor', 'updateSource', {
      id: source.id,
      backfill: 'since',
      since: '2024-01-01',
    })
    expect(s).toMatchObject({
      backfill: 'since',
      since: '2024-01-01',
      preset: 'audio',
      listedSeconds: 0,
    })
    expect(memory.tables.job).toHaveLength(0)
    expect(copyOf('editor', V('b'))?.state).toBe('listed')
    // Listed: b (2025) passes "since 2024", the archived and queued ones are left alone.
    memory.tables.youtubeSource[0].checked = new Date()
    memory.tables.youtubeVideo.find((v) => v.id === V('b'))!.published = new Date('2025-01-01')
    memory.tables.youtubeVideo.find((v) => v.id === V('b'))!.duration = 90
    expect((await run<SourceInfo>('editor', 'source', { id: source.id })).listedSeconds).toBe(90)
    await run('editor', 'updateSource', { id: source.id, backfill: 'all' })
    expect(copyOf('editor', V('b'))).toMatchObject({ state: 'queued', priority: 0 })
    expect(memory.tables.job).toHaveLength(0)
    s = await run<SourceInfo>('editor', 'updateSource', { id: source.id, tabs: ['videos', 'shorts'] })
    expect(s.tabs).toEqual(['videos', 'shorts'])
    expect(jobs()).toEqual(['yt-index:' + source.id])
    expect(memory.tables.youtubeSource[0].checked).toBeNull()
    await expect(
      run('editor', 'updateSource', { id: source.id, since: 'yesterday' }),
    ).rejects.toMatchObject({ name: 'ZodError' })
    await expect(run('viewer', 'updateSource', { id: source.id, preset: 'best' })).rejects.toMatchObject(
      { status: 404 },
    )
  })
  test('check now and pause', async () => {
    await run('editor', 'checkNow', { id: source.id, full: true })
    expect(jobs()).toEqual(['yt-index:' + source.id])
    expect(
      await run<SourceInfo>('editor', 'pauseSource', { id: source.id, paused: true }),
    ).toMatchObject({ paused: true })
  })
  test('removing keeps archived files unless asked to trash them', async () => {
    await run('editor', 'removeSource', { id: source.id })
    expect(memory.tables.youtubeSource).toHaveLength(0)
    expect(memory.tables.youtubeCopy.map((c) => [c.video, c.state, c.source])).toEqual([
      [V('a'), 'done', null],
    ])
    expect(changes()).toContain('videoUnsubscribe')
  })
  test('removing can trash the archived files', async () => {
    const file = copyOf('editor', V('a'))!.item
    await run('editor', 'removeSource', { id: source.id, trashFiles: true })
    expect(memory.tables.item.find((x) => x.id === file)?.trashed).toBeInstanceOf(Date)
    expect(copyOf('editor', V('a'))?.state).toBe('deleted')
  })
})

describe('administration', () => {
  test('settings are validated and recorded', async () => {
    const a = await run<VideoAdmin>('admin', 'adminConfig', {
      concurrency: 3,
      rateLimit: '8M',
      maxBytes: 5e9,
    })
    expect(a.config).toMatchObject({ concurrency: 3, rateLimit: '8M', maxBytes: 5e9 })
    await expect(run('admin', 'adminConfig', { rateLimit: '8M; rm' })).rejects.toMatchObject({
      name: 'ZodError',
    })
    await expect(run('admin', 'adminConfig', { pauseMin: 30, pauseMax: 10 })).rejects.toMatchObject({
      status: 400,
    })
    await expect(run('admin', 'adminConfig', { concurrency: 9 })).rejects.toMatchObject({
      name: 'ZodError',
    })
    expect(changes()).toEqual(['videoConfig'])
  })
  test('cookies are stored but never returned', async () => {
    const text =
      '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1999999999\tSID\tsecret\n#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tHSID\tx\n'
    const a = await run<VideoAdmin>('admin', 'adminCookies', { text })
    expect(a.cookies).toMatchObject({ loaded: true, count: 2 })
    expect(JSON.stringify(a)).not.toContain('secret')
    expect(memory.tables.youtubeConfig[0].cookies).toBe(text)
    expect((await run<VideoAdmin>('admin', 'adminClearCookies')).cookies).toEqual({
      loaded: false,
      at: null,
      count: 0,
    })
    await expect(run('admin', 'adminCookies', { text: 'not cookies' })).rejects.toMatchObject({
      status: 400,
    })
  })
  test('countCookies reads Netscape cookie files only', () => {
    expect(countCookies('a.com\tTRUE\t/\tFALSE\t0\tn\tv')).toBe(1)
    expect(() => countCookies('# only a comment\n')).toThrow('no cookies')
    expect(() => countCookies('bad\tline')).toThrow('Netscape')
    expect(() => countCookies('a b.com\tTRUE\t/\tFALSE\t0\tn\tv')).toThrow('Netscape')
  })
  test('shows the versions of yt-dlp, ffmpeg and the JavaScript runtime', async () => {
    expect((await run<VideoAdmin>('admin', 'adminStatus')).tools).toMatchObject({
      version: null,
      ffmpeg: null,
      runtime: null,
    })
    await db.youtubeConfig.create({
      data: { id: 1, toolVersion: '2026.11.23', ffmpegVersion: '7.1.1', runtime: 'node v22.12.0' },
    })
    expect((await run<VideoAdmin>('admin', 'adminStatus')).tools).toMatchObject({
      version: '2026.11.23',
      ffmpeg: '7.1.1',
      runtime: 'node v22.12.0',
    })
  })
  test('updates, pausing and clearing backoff', async () => {
    expect(await run('admin', 'adminUpdate')).toEqual({ ok: true })
    expect(jobs()).toEqual(['yt-tools:now'])
    await db.youtubeConfig.create({
      data: { id: 1, pausedUntil: new Date(Date.now() + 60000), pauseReason: 'bot', backoffLevel: 2 },
    })
    const a = await run<VideoAdmin>('admin', 'adminPause', { paused: false, clearBackoff: true })
    expect(a.server).toEqual({ paused: false, admin: false, until: null, reason: null })
    expect(memory.tables.youtubeConfig[0].backoffLevel).toBe(0)
    expect((await run<VideoAdmin>('admin', 'adminPause', { paused: true })).server.paused).toBe(true)
  })
  test('sees everyone’s sources and failures, and can pause or remove a source', async () => {
    await run('editor', 'add', { link: 'https://www.youtube.com/playlist?list=' + PL })
    const id = memory.tables.youtubeSource[0].id
    await video(V('a'))
    await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('a'), state: 'failed', reason: 'private', source: id },
    })
    await putAsset(Buffer.from('12345'), 'jpeg')
    let a = await run<VideoAdmin>('admin', 'adminStatus')
    expect(a.sources).toEqual([
      expect.objectContaining({
        id,
        owner: 'ed',
        kind: 'playlist',
        counts: expect.objectContaining({ failed: 1 }),
      }),
    ])
    expect(a.failures).toEqual([
      expect.objectContaining({ video: V('a'), owner: 'ed', reason: 'private' }),
    ])
    expect(a.assetBytes).toBe(5)
    a = await run<VideoAdmin>('admin', 'adminPauseSource', { id, paused: true })
    expect(a.sources[0].paused).toBe(true)
    a = await run<VideoAdmin>('admin', 'adminRemoveSource', { id })
    expect(a.sources).toEqual([])
    expect(memory.tables.youtubeCopy).toHaveLength(0)
    await expect(run('admin', 'adminRemoveSource', { id })).rejects.toMatchObject({ status: 404 })
    await expect(run('admin', 'adminPauseSource', { id, paused: false })).rejects.toMatchObject({
      status: 404,
    })
  })
})

describe('assets', () => {
  test('are served to people who can see a video or channel that uses them', async () => {
    const thumb = await putAsset(Buffer.from('jpeg'), 'jpeg')
    const avatar = await putAsset(Buffer.from('png'), 'png')
    const sub = await putAsset(Buffer.from('WEBVTT'), 'vtt')
    const loose = await putAsset(Buffer.from('?'), 'json')
    await db.youtubeChannel.create({ data: { id: CH, title: 'Chef', avatar } })
    await video(V('a'), { thumb, channel: CH })
    await db.youtubeSubtitle.create({
      data: { video: V('a'), lang: 'en', auto: false, name: 'English', key: sub, clean: sub },
    })
    await db.youtubeCopy.create({ data: { owner: 'editor', video: V('a'), state: 'listed' } })
    expect(await (await videoAsset(user('editor'), thumb)).text()).toBe('jpeg')
    expect(await (await videoAsset(user('editor'), sub)).text()).toBe('WEBVTT')
    expect(await (await videoAsset(user('editor'), avatar)).text()).toBe('png')
    await expect(videoAsset(user('viewer'), thumb)).rejects.toMatchObject({ status: 404 })
    await expect(videoAsset(user('viewer'), avatar)).rejects.toMatchObject({ status: 404 })
    await expect(videoAsset(user('editor'), loose)).rejects.toMatchObject({ status: 404 })
    await expect(videoAsset(user('editor'), '../x')).rejects.toMatchObject({ status: 404 })
    // A channel someone subscribes to shows its images before any video is listed.
    memory.tables.youtubeSource.push({
      id: 's1',
      owner: 'viewer',
      kind: 'channel',
      remote: CH,
      input: 'x',
    })
    expect(await (await videoAsset(user('viewer'), avatar)).text()).toBe('png')
  })
})
