// Indexing channels and playlists, resolving single videos, channel refreshes, rechecks and
// retention. yt-dlp is a fake that answers by the URL it is asked about; the database and the
// filesystem are in memory.
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../../packages/database/src/client', async () =>
  (await import('../../../../packages/database/src/memory')).memoryClient(),
)
import { db } from '../../../../packages/database/src/client'
import { memory } from '../../../../packages/database/src/memory'
import { setup } from '../../../../packages/storage/src/fixture'
import type { MemoryFs } from '../../../../packages/storage/src/memory'
import {
  applyRetention,
  indexSource,
  recheck,
  refreshChannel,
  refreshLater,
  resolveVideo,
  saveVideo,
} from './sources'
import { deps, entry, fail, image, info, json, listing, target, type Handler } from './testing'

const V = (c: string) => c.repeat(11)
const UC = 'UC' + 'a'.repeat(22)
const PL = 'PL' + 'x'.repeat(16)
const DAY = 86400000
let fs: MemoryFs
beforeEach(() => {
  fs = setup()
})
const jobs = () => memory.tables.job.map((j) => j.type + ':' + j.key).sort()
const copies = () =>
  Object.fromEntries(
    memory.tables.youtubeCopy.map((c) => [
      c.video,
      c.state + (c.state === 'queued' ? ':' + c.priority : ''),
    ]),
  )

async function source(data: Record<string, unknown> = {}) {
  return db.youtubeSource.create({
    data: {
      owner: 'editor',
      kind: 'channel',
      input: 'https://www.youtube.com/@creator',
      tabs: ['videos'],
      ...data,
    },
  })
}
/** A channel whose tabs list the given entries. */
function channel(tabs: Record<string, Record<string, unknown>[] | string>): Handler {
  return ({ args }) => {
    const url = target(args)
    const tab = url.split('/').pop()!
    const t = tabs[tab]
    if (t === undefined)
      return fail(`ERROR: [youtube:tab] ${UC}: This channel does not have a ${tab} tab`)
    return typeof t === 'string' ? fail(t) : json(listing(UC, t))
  }
}
const avatar = (url: string) =>
  url.startsWith('https://yt3.') ? image('avatar') : new Response(null, { status: 404 })

describe('the first listing', () => {
  test('records every video, gives the owner a copy of each and queues the backfill', async () => {
    const s = await source({ backfill: 'all', tabs: ['videos', 'streams'] })
    const { d, calls } = deps(channel({ videos: [entry(V('a')), entry(V('b'))] }), avatar)
    await indexSource(d, s.id)
    // The handle is listed by its address the first time; later listings use the channel id.
    expect(calls.map((c) => target(c.args))).toEqual([
      'https://www.youtube.com/@creator/videos',
      'https://www.youtube.com/@creator/streams',
    ])
    // The first listing is a full one: no item limit.
    expect(calls[0].args).not.toContain('--playlist-items')
    expect(copies()).toEqual({ [V('a')]: 'queued:0', [V('b')]: 'queued:0' })
    const saved = memory.tables.youtubeSource[0]
    expect(saved).toMatchObject({ remote: UC, title: 'Creator', state: 'ready', error: null, count: 2 })
    expect(saved.checked).toBeInstanceOf(Date)
    expect(saved.fullChecked).toBeInstanceOf(Date)
    expect(saved.due.getTime()).toBeGreaterThan(Date.now() + 179 * 60000)
    expect(memory.tables.youtubeVideo.map((v) => [v.id, v.channel, v.channelName])).toEqual([
      [V('a'), UC, 'Creator'],
      [V('b'), UC, 'Creator'],
    ])
    const ch = memory.tables.youtubeChannel[0]
    expect(ch).toMatchObject({ id: UC, title: 'Creator', handle: '@creator', subscribers: 500n })
    expect(fs.text('/data/files/.youtube/assets/' + ch.avatar)).toBe('avatar')
    expect(jobs()).toEqual(['yt-thumbs:' + s.id])
    // The scratch directory is gone.
    expect(fs.exists('/data/files/.youtube/tmp/' + s.id)).toBe(false)
  })
  test.each([
    ['none', {}, {}],
    ['latest', { latest: 1 }, { b: true }],
    ['since', { since: new Date(1765000000 * 1000) }, { b: true }],
  ])('backfill %s', async (backfill, extra, queued: Record<string, boolean>) => {
    const s = await source({ backfill, ...extra })
    const { d } = deps(
      channel({
        videos: [entry(V('a'), { timestamp: 1764000000 }), entry(V('b'), { timestamp: 1766000000 })],
      }),
      avatar,
    )
    await indexSource(d, s.id)
    expect(copies()).toEqual({ [V('a')]: 'listed', [V('b')]: queued.b ? 'queued:0' : 'listed' })
  })
  test('title and length filters apply to the backfill', async () => {
    const s = await source({ backfill: 'all', exclude: 'trailer', minSeconds: 60 })
    const { d } = deps(
      channel({
        videos: [
          entry(V('a'), { title: 'Official Trailer' }),
          entry(V('b'), { duration: 30 }),
          entry(V('c')),
        ],
      }),
      avatar,
    )
    await indexSource(d, s.id)
    expect(copies()).toEqual({ [V('a')]: 'listed', [V('b')]: 'listed', [V('c')]: 'queued:0' })
  })
  test('videos already archived another way keep their copy, and probed details are kept', async () => {
    const s = await source({ backfill: 'all' })
    await db.youtubeVideo.create({
      data: { id: V('a'), title: 'Exact title', approximate: false, duration: 61 },
    })
    await db.youtubeVideo.create({ data: { id: V('b'), title: 'Old title' } })
    await db.youtubeCopy.create({ data: { owner: 'editor', video: V('a'), state: 'done', item: 'x' } })
    const { d } = deps(
      channel({ videos: [entry(V('a'), { title: 'Listed' }), entry(V('b'), { title: 'New title' })] }),
      avatar,
    )
    await indexSource(d, s.id)
    expect(copies()).toEqual({ [V('a')]: 'done', [V('b')]: 'queued:0' })
    const [a, b] = memory.tables.youtubeVideo
    expect([a.title, a.duration, b.title, b.duration]).toEqual(['Exact title', 61, 'New title', 300])
  })
})

describe('later listings', () => {
  async function checked(data: Record<string, unknown> = {}) {
    const s = await source({
      remote: UC,
      checked: new Date(),
      fullChecked: new Date(),
      state: 'ready',
      ...data,
    })
    await db.youtubeChannel.create({ data: { id: UC, title: 'Creator', avatar: 'kept' } })
    await db.youtubeVideo.create({ data: { id: V('a'), title: 'A', channel: UC } })
    await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('a'), source: s.id, state: 'listed' },
    })
    return s
  }
  test('a light check lists the newest entries and queues new uploads first', async () => {
    const s = await checked()
    const { d, calls, urls } = deps(channel({ videos: [entry(V('n')), entry(V('a'))] }), avatar)
    await indexSource(d, s.id)
    expect(target(calls[0].args)).toBe(`https://www.youtube.com/channel/${UC}/videos`)
    expect(calls[0].args.join(' ')).toContain('--playlist-items 1:30')
    expect(copies()).toEqual({ [V('a')]: 'listed', [V('n')]: 'queued:1' })
    // A light check doesn't refresh the channel's images or the count.
    expect(urls).toEqual([])
    expect(memory.tables.youtubeSource[0].count).toBe(0)
  })
  test('without "keep downloading new uploads", new videos are only listed', async () => {
    const s = await checked({ follow: false })
    const { d } = deps(channel({ videos: [entry(V('n'))] }), avatar)
    await indexSource(d, s.id)
    expect(copies()).toEqual({ [V('a')]: 'listed', [V('n')]: 'listed' })
  })
  test('the weekly full listing sends archived videos that are gone from it to be rechecked', async () => {
    const s = await checked({ fullChecked: new Date(Date.now() - 8 * DAY) })
    await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('z'), source: s.id, state: 'done', item: 'f' },
    })
    const { d, calls, urls } = deps(channel({ videos: [entry(V('a'))] }), avatar)
    await indexSource(d, s.id)
    expect(calls[0].args).not.toContain('--playlist-items')
    expect(jobs()).toEqual(['yt-recheck:' + V('z'), 'yt-thumbs:' + s.id])
    // Full listings refresh the channel's images too.
    expect(urls).toEqual(['https://yt3.googleusercontent.com/avatar'])
  })
  test('paused and removed sources are skipped', async () => {
    const s = await checked({ paused: true })
    const { d, calls } = deps()
    await indexSource(d, s.id)
    await indexSource(d, 'missing')
    expect(calls).toEqual([])
  })
})

describe('problems', () => {
  test('a source that cannot be listed shows why and is tried again at the next interval', async () => {
    const s = await source()
    const { d } = deps(channel({ videos: 'ERROR: [youtube:tab] This channel does not exist.' }))
    await indexSource(d, s.id)
    expect(memory.tables.youtubeSource[0]).toMatchObject({
      state: 'error',
      error: 'ERROR: [youtube:tab] This channel does not exist.',
    })
    expect(memory.tables.youtubeSource[0].due.getTime()).toBeGreaterThan(Date.now())
  })
  test('a channel without any of the chosen tabs is an error', async () => {
    const s = await source({ tabs: ['shorts'] })
    await indexSource(deps(channel({})).d, s.id)
    expect(memory.tables.youtubeSource[0].state).toBe('error')
  })
  test('network problems and bot checks are left to the job to retry or back off', async () => {
    const s = await source()
    await expect(
      indexSource(deps(channel({ videos: 'ERROR: HTTP Error 503' })).d, s.id),
    ).rejects.toMatchObject({
      reason: 'transient',
    })
    await expect(
      indexSource(deps(channel({ videos: 'ERROR: Sign in to confirm you’re not a bot' })).d, s.id),
    ).rejects.toMatchObject({ reason: 'botCheck' })
    expect(memory.tables.youtubeSource[0].state).toBe('resolving')
  })
  test('a second source for a channel the owner already archives is paused with an explanation', async () => {
    await source({ remote: UC, input: `https://www.youtube.com/channel/${UC}` })
    const s = await source()
    await indexSource(deps(channel({ videos: [entry(V('a'))] })).d, s.id)
    expect(memory.tables.youtubeSource[1]).toMatchObject({
      state: 'error',
      error: 'You already archive this channel.',
      paused: true,
    })
    expect(memory.tables.youtubeCopy).toEqual([])
  })
})

describe('playlists', () => {
  test('keep their order, and entries that leave the playlist are marked', async () => {
    const s = await source({
      kind: 'playlist',
      input: 'https://www.youtube.com/playlist?list=' + PL,
      backfill: 'all',
    })
    let entries = [entry(V('a'), { channel_id: UC, channel: 'Creator' }), entry(V('b'))]
    const { d, calls } = deps(({ args }) => json(listing(PL, entries, { channel_id: UC })))
    await indexSource(d, s.id)
    expect(target(calls[0].args)).toBe('https://www.youtube.com/playlist?list=' + PL)
    expect(memory.tables.youtubePlaylist[0]).toMatchObject({
      id: PL,
      title: 'Playlist ' + PL,
      channel: UC,
    })
    expect(memory.tables.youtubePlaylistEntry.map((e) => [e.video, e.position, e.removed])).toEqual([
      [V('a'), 0, null],
      [V('b'), 1, null],
    ])
    expect(memory.tables.youtubeVideo.map((v) => v.channel)).toEqual([UC, null])
    expect(copies()).toEqual({ [V('a')]: 'queued:0', [V('b')]: 'queued:0' })
    // Later: b moved to the front, a left, c was added.
    entries = [entry(V('b')), entry(V('c'))]
    await indexSource(d, s.id)
    const byVideo = Object.fromEntries(memory.tables.youtubePlaylistEntry.map((e) => [e.video, e]))
    expect(byVideo[V('a')].removed).toBeInstanceOf(Date)
    expect([byVideo[V('b')].position, byVideo[V('c')].position]).toEqual([0, 1])
    expect(copies()[V('c')]).toBe('queued:1')
    // Playlists are listed whole every time.
    expect(calls.every((c) => !c.args.includes('--playlist-items'))).toBe(true)
  })
  test('a link that turns out not to be a playlist is an error', async () => {
    const s = await source({ kind: 'playlist', input: 'https://www.youtube.com/playlist?list=' + PL })
    await indexSource(deps(() => json(listing(UC, []))).d, s.id)
    expect(memory.tables.youtubeSource[0]).toMatchObject({
      state: 'error',
      error: 'This playlist isn’t available.',
    })
  })
})

describe('single videos', () => {
  test('resolving a link fills in the video, its channel and a small thumbnail', async () => {
    await db.youtubeVideo.create({ data: { id: V('a'), title: V('a') } })
    const { d, calls, urls } = deps(
      () => json(info(V('a'))),
      () => image('thumb'),
    )
    await resolveVideo(d, V('a'))
    expect(target(calls[0].args)).toBe('https://www.youtube.com/watch?v=' + V('a'))
    const v = memory.tables.youtubeVideo[0]
    expect(v).toMatchObject({
      title: 'Video ' + V('a'),
      channel: UC,
      channelName: 'Creator',
      duration: 120,
      approximate: false,
    })
    expect(fs.text('/data/files/.youtube/assets/' + v.thumbSmall)).toBe('thumb')
    expect(urls).toEqual([`https://i.ytimg.com/vi/${V('a')}/mqdefault.jpg`])
    expect(memory.tables.youtubeChannel[0]).toMatchObject({
      id: UC,
      title: 'Creator',
      handle: '@creator',
    })
    // The new channel has no images yet, so it's queued for a refresh.
    expect(jobs()).toEqual(['yt-channel:' + UC])
  })
  test('a video that is gone is marked, and network problems are retried', async () => {
    await db.youtubeVideo.create({ data: { id: V('a'), title: 'A' } })
    await resolveVideo(deps(() => fail('ERROR: [youtube] x: Private video')).d, V('a'))
    expect(memory.tables.youtubeVideo[0]).toMatchObject({ availability: 'private' })
    expect(memory.tables.youtubeVideo[0].goneSince).toBeInstanceOf(Date)
    await expect(resolveVideo(deps(() => fail('ERROR: timed out')).d, V('a'))).rejects.toMatchObject({
      reason: 'transient',
    })
    await expect(resolveVideo(deps(() => json({ id: 'nope' })).d, V('b'))).resolves.toBeUndefined()
  })
  test('a Short stays a Short when its watch page is probed', async () => {
    await db.youtubeVideo.create({ data: { id: V('s'), title: 'S', kind: 'short' } })
    await saveVideo({
      ...(await import('../../../../packages/youtube/src/info')).parseVideo(info(V('s')))!,
    })
    expect(memory.tables.youtubeVideo[0].kind).toBe('short')
  })
})

describe('channels', () => {
  test('refreshing replaces the images, and a fresh channel is left alone', async () => {
    await db.youtubeChannel.create({ data: { id: UC, title: 'Old', avatar: null } })
    const { d } = deps(() => json(listing(UC, [entry(V('a'))])), avatar)
    await refreshChannel(d, UC)
    const ch = memory.tables.youtubeChannel[0]
    expect(ch.title).toBe('Creator')
    expect(ch.avatar).toBeTruthy()
    const first = ch.avatar
    await refreshChannel(d, UC)
    // The old avatar asset is removed with the refresh.
    expect(memory.tables.youtubeChannel[0].avatar).not.toBe(first)
    expect(memory.tables.youtubeAsset.map((a) => a.id)).toEqual([memory.tables.youtubeChannel[0].avatar])
    memory.tables.job = []
    await refreshLater(UC)
    expect(jobs()).toEqual([])
  })
  test('a terminated channel is left as it was; other failures retry', async () => {
    await refreshChannel(
      deps(() => fail('ERROR: This account has been terminated. no longer available')).d,
      UC,
    )
    await expect(refreshChannel(deps(() => fail('ERROR: timed out')).d, UC)).rejects.toBeTruthy()
    // A listing for another channel is ignored.
    await refreshChannel(deps(() => json(listing('UC' + 'z'.repeat(22), []))).d, UC)
    expect(memory.tables.youtubeChannel).toEqual([])
  })
})

describe('rechecks', () => {
  test('a video still on YouTube is cleared, one that left is marked', async () => {
    await db.youtubeVideo.create({
      data: { id: V('a'), title: 'A', availability: 'private', goneSince: new Date(0) },
    })
    await recheck(deps(() => json(info(V('a'), { availability: 'unlisted' }))).d, V('a'))
    expect(memory.tables.youtubeVideo[0]).toMatchObject({ availability: 'unlisted', goneSince: null })
    await recheck(
      deps(() => fail('ERROR: Video unavailable. This video has been removed by the uploader')).d,
      V('a'),
    )
    expect(memory.tables.youtubeVideo[0].availability).toBe('removed')
    const since = memory.tables.youtubeVideo[0].goneSince
    await recheck(
      deps(() =>
        fail(
          'ERROR: Video unavailable. This video is no longer available because the YouTube account associated with this video has been terminated.',
        ),
      ).d,
      V('a'),
    )
    expect(memory.tables.youtubeVideo[0].availability).toBe('terminated')
    await recheck(deps(() => fail('ERROR: Video unavailable')).d, V('a'))
    // The first date it was noticed is kept.
    expect(memory.tables.youtubeVideo[0]).toMatchObject({
      availability: 'unavailable',
      goneSince: since,
    })
    await expect(recheck(deps(() => fail('ERROR: timed out')).d, V('a'))).rejects.toBeTruthy()
  })
})

describe('retention', () => {
  let n = 0
  async function kept(video: string, published: Date, s: string) {
    const id = 'f' + ++n
    memory.tables.item.push({
      id,
      owner: 'editor',
      parent: null,
      name: video + '.mp4',
      kind: 'file',
      tags: [],
      size: 1n,
      head: 1,
      trashed: null,
      updated: new Date(),
      mount: null,
    })
    await db.youtubeVideo.create({ data: { id: video, title: video, published } })
    await db.youtubeCopy.create({ data: { owner: 'editor', video, source: s, state: 'done', item: id } })
    return id
  }
  test('keeps the latest N, the last N days, and removes videos N days after they were watched', async () => {
    const s = await source({ keepLatest: 2 })
    const a = await kept(V('a'), new Date(Date.now() - 3 * DAY), s.id)
    await kept(V('b'), new Date(Date.now() - 2 * DAY), s.id)
    await kept(V('c'), new Date(Date.now() - DAY), s.id)
    expect(await applyRetention(s.id)).toBe(1)
    expect(memory.tables.item.find((x) => x.id === a)!.trashed).toBeInstanceOf(Date)
    expect(copies()).toEqual({ [V('a')]: 'deleted', [V('b')]: 'done', [V('c')]: 'done' })
    await db.youtubeSource.update({ where: { id: s.id }, data: { keepLatest: null, keepDays: 1.5 } })
    expect(await applyRetention(s.id)).toBe(1)
    expect(copies()[V('b')]).toBe('deleted')
    await db.youtubeSource.update({ where: { id: s.id }, data: { keepDays: null, watchedDays: 1 } })
    await db.youtubeProgress.create({
      data: { user: 'editor', video: V('c'), position: 1, duration: 1, watched: true },
    })
    expect(await applyRetention(s.id)).toBe(0)
    memory.tables.youtubeProgress[0].updated = new Date(Date.now() - 2 * DAY)
    expect(await applyRetention(s.id)).toBe(1)
    expect(copies()[V('c')]).toBe('deleted')
  })
  test('sources without retention, or without archived videos, keep everything', async () => {
    const s = await source()
    expect(await applyRetention(s.id)).toBe(0)
    const t = await source({ keepLatest: 0, input: 'https://www.youtube.com/@other' })
    expect(await applyRetention(t.id)).toBe(0)
  })
})
