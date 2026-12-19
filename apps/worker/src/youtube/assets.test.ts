// Images, SponsorBlock, comments and the files a download writes beside the video; where videos are
// saved; and the search text of archived videos. Fetch is a fake; everything else is in memory.
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../../packages/database/src/client', async () =>
  (await import('../../../../packages/database/src/memory')).memoryClient(),
)
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import type { User, YoutubeCopy, YoutubeSource, YoutubeVideo } from '@prisma/client'
import { db } from '../../../../packages/database/src/client'
import { memory } from '../../../../packages/database/src/memory'
import { manage } from '../../../../packages/domain/src/mounts'
import { setup, user } from '../../../../packages/storage/src/fixture'
import type { MemoryFs } from '../../../../packages/storage/src/memory'
import { putAsset } from '../../../../packages/storage/src/youtubeAssets'
import {
  commentsOf,
  fetchImage,
  fetchThumbs,
  saveChannel,
  saveDownloadAssets,
  sponsorSegments,
} from './assets'
import { destination, usable } from './folders'
import { deps, image, put } from './testing'
import { indexVideo, videoText } from './text'

const V = (c: string) => c.repeat(11)
const UC = 'UC' + 'a'.repeat(22)
let fs: MemoryFs
beforeEach(() => {
  fs = setup()
})
const asset = (id: string | null | undefined) => fs.text('/data/files/.youtube/assets/' + id)

describe('images', () => {
  test('only YouTube image hosts are fetched, without redirects', async () => {
    const { d, urls } = deps(undefined, (_, init) => {
      expect(init?.redirect).toBe('error')
      return image('bytes', 'image/webp; charset=binary')
    })
    expect(await fetchImage(d, 'https://evil.example/x.jpg')).toBeNull()
    expect(await fetchImage(d, 'https://i.ytimg.com/vi/../../x')).toBeNull()
    expect(await fetchImage(d, 'http://yt3.ggpht.com/x')).toBeNull()
    expect(urls).toEqual([])
    const r = await fetchImage(d, `https://i.ytimg.com/vi/${V('a')}/mqdefault.jpg`)
    expect(r).toEqual({ data: Buffer.from('bytes'), type: 'webp' })
    expect(await fetchImage(d, 'https://yt3.googleusercontent.com/a')).not.toBeNull()
  })
  test('anything that is not a small image is refused', async () => {
    const url = 'https://yt3.ggpht.com/a'
    const html = deps(
      undefined,
      () => new Response('<html>', { headers: { 'content-type': 'text/html' } }),
    )
    expect(await fetchImage(html.d, url)).toBeNull()
    const missing = deps(
      undefined,
      () => new Response(null, { status: 404, headers: { 'content-type': 'image/jpeg' } }),
    )
    expect(await fetchImage(missing.d, url)).toBeNull()
    const huge = deps(undefined, () => image('x'.repeat(5 * 1024 * 1024 + 1)))
    expect(await fetchImage(huge.d, url)).toBeNull()
    const empty = deps(undefined, () => image(''))
    expect(await fetchImage(empty.d, url)).toBeNull()
    const broken = deps(undefined, () => Promise.reject(Error('offline')))
    expect(await fetchImage(broken.d, url)).toBeNull()
  })
  test('small thumbnails are fetched a batch at a time, and failures are remembered', async () => {
    const s = await db.youtubeSource.create({ data: { owner: 'editor', kind: 'channel', input: 'x' } })
    for (const c of 'abc') {
      await db.youtubeVideo.create({ data: { id: V(c), title: c } })
      await db.youtubeCopy.create({ data: { owner: 'editor', video: V(c), source: s.id } })
    }
    await db.youtubeVideo.create({ data: { id: V('d'), title: 'd', thumb: 'has-a-big-one' } })
    await db.youtubeCopy.create({ data: { owner: 'editor', video: V('d'), source: s.id } })
    const sleep = vi.fn(async () => {})
    const { d, urls } = deps(undefined, (url) =>
      url.includes(V('b')) ? new Response(null, { status: 404 }) : image(url),
    )
    d.sleep = sleep
    expect(await fetchThumbs(d, s.id, 2)).toBe(true)
    expect(urls).toEqual([V('a'), V('b')].map((id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`))
    expect(sleep).toHaveBeenCalledWith(250)
    const [a, b] = memory.tables.youtubeVideo
    expect(asset(a.thumbSmall)).toBe(urls[0])
    expect(b.thumbSmall).toBe('')
    expect(await fetchThumbs(d, 'all', 2)).toBe(false)
    expect(memory.tables.youtubeVideo[2].thumbSmall).toBeTruthy()
    expect(memory.tables.youtubeVideo[3].thumbSmall).toBeNull()
  })
  test('a thumbnail saved meanwhile wins, and the extra asset is removed', async () => {
    await db.youtubeVideo.create({ data: { id: V('a'), title: 'a' } })
    await db.youtubeCopy.create({ data: { owner: 'editor', video: V('a') } })
    const { d } = deps(undefined, () => {
      memory.tables.youtubeVideo[0].thumbSmall = 'other'
      return image()
    })
    await fetchThumbs(d, 'all')
    expect(memory.tables.youtubeVideo[0].thumbSmall).toBe('other')
    expect(memory.tables.youtubeAsset).toEqual([])
  })
  test('channels keep their images until a refresh', async () => {
    let n = 0
    const { d, urls } = deps(undefined, () => image('img' + ++n))
    const meta = {
      id: UC,
      title: 'Creator',
      handle: '@creator',
      description: 'About',
      subscribers: 9n,
      avatar: 'https://yt3.ggpht.com/avatar',
      banner: 'https://yt3.ggpht.com/banner',
    }
    const first = await saveChannel(d, meta, false)
    expect([asset(first.avatar), asset(first.banner)]).toEqual(['img1', 'img2'])
    await saveChannel(d, { ...meta, title: '', description: '', handle: null, subscribers: null }, false)
    expect(urls).toHaveLength(2)
    expect(memory.tables.youtubeChannel[0]).toMatchObject({
      title: 'Creator',
      description: 'About',
      handle: '@creator',
      subscribers: 9n,
    })
    const refreshed = await saveChannel(d, { ...meta, banner: null }, true)
    expect(asset(refreshed.avatar)).toBe('img3')
    expect(refreshed.banner).toBe(first.banner)
    // The replaced avatar's asset is gone.
    expect(memory.tables.youtubeAsset.map((a) => a.id).sort()).toEqual(
      [refreshed.avatar, refreshed.banner].sort(),
    )
  })
})

describe('SponsorBlock', () => {
  const id = V('a')
  const prefix = createHash('sha256').update(id).digest('hex').slice(0, 4)
  test('segments are looked up by a hash prefix, and only known categories are kept', async () => {
    const { d, urls } = deps(undefined, () =>
      Response.json([
        { videoID: V('z'), segments: [{ segment: [0, 1], category: 'sponsor' }] },
        {
          videoID: id,
          segments: [
            { segment: [30, 40], category: 'selfpromo' },
            { segment: [5, 10], category: 'sponsor' },
            { segment: [1, 2], category: 'poi_highlight' },
            { segment: [9, 3], category: 'sponsor' },
            { segment: 'x', category: 'sponsor' },
          ],
        },
      ]),
    )
    expect(await sponsorSegments(d, id)).toEqual([
      { start: 5, end: 10, category: 'sponsor' },
      { start: 30, end: 40, category: 'selfpromo' },
    ])
    expect(
      urls[0].startsWith('https://sponsor.ajay.app/api/skipSegments/' + prefix + '?categories='),
    ).toBe(true)
    expect(urls[0]).not.toContain(id)
  })
  test('no segments is an empty list; an unreachable service is unknown', async () => {
    expect(
      await sponsorSegments(deps(undefined, () => new Response(null, { status: 404 })).d, id),
    ).toEqual([])
    expect(await sponsorSegments(deps(undefined, () => Response.json({ odd: true })).d, id)).toEqual([])
    expect(
      await sponsorSegments(deps(undefined, () => new Response(null, { status: 502 })).d, id),
    ).toBeNull()
    expect(
      await sponsorSegments(deps(undefined, () => Promise.reject(Error('offline'))).d, id),
    ).toBeNull()
  })
})

describe('what a download leaves beside the video', () => {
  const dir = '/data/files/.youtube/work/w'
  test('top comments only, without replies', () => {
    const out = commentsOf({
      comments: [
        { parent: 'root', author: 'Ann', text: 'Great', like_count: 3, timestamp: 1765000000 },
        { parent: 'abc', author: 'Bob', text: 'Reply' },
        { author: 'Cy', text: '' },
        { author: 7, text: 'No author', like_count: -1 },
        null,
      ],
    })
    expect(out).toEqual([
      {
        author: 'Ann',
        text: 'Great',
        likes: 3,
        time: new Date(1765000000000).toISOString(),
        replies: null,
      },
      { author: '', text: 'No author', likes: null, time: null, replies: null },
    ])
    expect(commentsOf({})).toEqual([])
    expect(commentsOf({ comments: Array.from({ length: 150 }, () => ({ text: 'x' })) })).toHaveLength(
      100,
    )
  })
  test('the thumbnail, info.json, comments and every subtitle track are stored once', async () => {
    const id = V('a')
    await db.youtubeVideo.create({ data: { id, title: 'A' } })
    put(fs, `${dir}/${id}.jpg`, 'thumb')
    put(fs, `${dir}/${id}.info.json`, '{"id":"' + id + '"}')
    put(fs, `${dir}/${id}.en.vtt`, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n')
    put(fs, `${dir}/${id}.de.vtt`, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHallo\n')
    put(fs, `${dir}/${id}.live_chat.vtt`, 'WEBVTT\n')
    put(fs, `${dir}/${id}.bad lang.vtt`, 'WEBVTT\n')
    put(fs, `${dir}/other.en.vtt`, 'WEBVTT\n')
    fs.dir(`${dir}/${id}.x.vtt`)
    const info = {
      subtitles: { en: [{ name: 'English' }] },
      automatic_captions: { de: [{ name: 'German (auto)' }], en: [{ name: 'English (auto)' }] },
      comments: [{ text: 'Nice', author: 'Ann' }],
    }
    await saveDownloadAssets(dir, id, info, { comments: true })
    const v = memory.tables.youtubeVideo[0]
    expect(asset(v.thumb)).toBe('thumb')
    const gz = await fs.readFile('/data/files/.youtube/assets/' + v.info)
    expect(JSON.parse(gunzipSync(gz).toString())).toEqual({ id })
    expect(memory.tables.youtubeAsset.find((a) => a.id === v.info)!.type).toBe('gzip')
    expect(JSON.parse(asset(v.comments))).toEqual([
      { author: 'Ann', text: 'Nice', likes: null, time: null, replies: null },
    ])
    const subs = memory.tables.youtubeSubtitle.map((t) => [t.lang, t.auto, t.name])
    expect(subs.sort()).toEqual([
      ['de', true, 'German (auto)'],
      ['en', false, 'English'],
    ])
    const en = memory.tables.youtubeSubtitle.find((t) => t.lang === 'en')!
    expect(asset(en.key)).toContain('Hello')
    expect(asset(en.clean)).toContain('Hello')
    const count = memory.tables.youtubeAsset.length
    // A second download of the same video stores nothing new.
    await saveDownloadAssets(dir, id, info, { comments: true })
    expect(memory.tables.youtubeAsset).toHaveLength(count)
  })
  test('comments are only kept when asked for', async () => {
    const id = V('b')
    await db.youtubeVideo.create({ data: { id, title: 'B' } })
    fs.dir(dir)
    await saveDownloadAssets(dir, id, { comments: [{ text: 'Nice' }] }, { comments: false })
    expect(memory.tables.youtubeVideo[0]).toMatchObject({ comments: null, thumb: null, info: null })
  })
})

describe('where videos go', () => {
  const owner = () => user('editor') as User
  async function setupVideo() {
    const video = (await db.youtubeVideo.create({
      data: { id: V('a'), title: 'A', channelName: 'Creator: Clips' },
    })) as YoutubeVideo
    const copy = (await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('a') },
    })) as YoutubeCopy
    return { video, copy }
  }
  const named = (id: string) => memory.tables.item.find((x) => x.id === id)!
  test('one-off videos go to My Drive/YouTube/<channel>, created once and remembered', async () => {
    const { video, copy } = await setupVideo()
    const x = await destination(owner(), copy, null, video)
    const parent = named(x.parent!)
    expect([parent.name, parent.parent, x.name]).toEqual(['YouTube', null, 'Creator - Clips'])
    expect(memory.tables.youtubeSettings[0].folder).toBe(parent.id)
    expect(memory.tables.youtubeCopy[0].folder).toBe(x.id)
    // The next video from the channel reuses the folder.
    const again = await destination(owner(), { ...copy, folder: null }, null, video)
    expect(again.id).toBe(x.id)
    expect(memory.tables.item.filter((i) => i.kind === 'folder')).toHaveLength(2)
  })
  test('a source saves its folder, named after the source', async () => {
    const { video, copy } = await setupVideo()
    const s = (await db.youtubeSource.create({
      data: { owner: 'editor', kind: 'playlist', input: 'x', title: 'Favourites' },
    })) as YoutubeSource
    const x = await destination(owner(), copy, s, video)
    expect(x.name).toBe('Favourites')
    expect(memory.tables.youtubeSource[0].folder).toBe(x.id)
    expect(memory.tables.youtubeCopy[0].folder).toBeNull()
  })
  test('a chosen folder that is gone, in trash or not editable stops the download', async () => {
    const { video, copy } = await setupVideo()
    const mine = (await destination(owner(), copy, null, video)).id
    memory.tables.item.find((x) => x.id === mine)!.trashed = new Date()
    await expect(destination(owner(), { ...copy, folder: mine }, null, video)).rejects.toMatchObject({
      reason: 'folder',
    })
    await expect(
      destination(owner(), { ...copy, folder: 'missing' }, null, video),
    ).rejects.toMatchObject({ reason: 'folder' })
    // The library folder itself in trash.
    const lib = memory.tables.youtubeSettings[0].folder!
    memory.tables.item.find((x) => x.id === lib)!.trashed = new Date()
    await expect(destination(owner(), { ...copy, folder: null }, null, video)).rejects.toMatchObject({
      reason: 'folder',
    })
    // Someone else's folder.
    expect(await usable(user('viewer') as User, mine)).toBeNull()
  })
  test('mounted folders are usable while writable and enabled', async () => {
    fs.dir('/mounts/media/library')
    const m = (await manage(user('admin'), {
      op: 'register',
      root: 'media',
      path: 'library',
      name: 'Library',
      writable: true,
      members: [{ user: 'editor', edit: true }],
    })) as { id: string; item: string }
    const rootItem = memory.tables.item.find((x) => x.mount === m.id && x.parent === null)!
    await db.youtubeSettings.create({ data: { user: 'editor', folder: rootItem.id } })
    const { video, copy } = await setupVideo()
    const x = await destination(owner(), copy, null, video)
    expect(x).toMatchObject({ name: 'Creator - Clips', mount: m.id })
    expect(fs.exists('/mounts/media/library/Creator - Clips')).toBe(true)
    memory.tables.mount[0].disabled = true
    expect(await usable(owner(), x.id)).toBeNull()
  })
  test('files are not folders', async () => {
    const { video, copy } = await setupVideo()
    memory.tables.item.push({
      id: 'file1',
      owner: 'editor',
      parent: null,
      name: 'a.txt',
      kind: 'file',
      tags: [],
      size: 1n,
      head: 1,
      trashed: null,
      updated: new Date(),
      mount: null,
    })
    await expect(destination(owner(), { ...copy, folder: 'file1' }, null, video)).rejects.toMatchObject({
      reason: 'folder',
    })
  })
})

describe('search text', () => {
  test('an archived video is found by its details and what is said in it', async () => {
    const id = V('a')
    await db.youtubeVideo.create({
      data: {
        id,
        title: 'Building a shed',
        channelName: 'Woodwork',
        tags: ['diy', 'shed'],
        description: 'Step by step',
        chapters: [{ start: 0, end: 10, title: 'Foundations' }, { nope: true }],
      },
    })
    const auto = await putAsset(
      Buffer.from('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nautomatic words\n'),
      'vtt',
    )
    const written = await putAsset(
      Buffer.from('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nfirst we dig\n'),
      'vtt',
    )
    await db.youtubeSubtitle.create({
      data: { video: id, lang: 'en', auto: true, name: 'en', key: auto, clean: auto },
    })
    await db.youtubeSubtitle.create({
      data: { video: id, lang: 'en', auto: false, name: 'en', key: written, clean: written },
    })
    memory.tables.item.push({
      id: 'file1',
      owner: 'editor',
      parent: null,
      name: 'shed.mp4',
      kind: 'file',
      tags: [],
      size: 1n,
      head: 3,
      trashed: null,
      updated: new Date(),
      mount: null,
    })
    expect(await videoText('file1')).toBeNull()
    expect(await indexVideo('file1')).toBe(false)
    await db.youtubeCopy.create({ data: { owner: 'editor', video: id, state: 'done', item: 'file1' } })
    const text = (await videoText('file1'))!
    expect(text.split('\n')).toEqual([
      'Building a shed',
      'Woodwork',
      'diy shed',
      'Step by step',
      'Foundations',
      '',
      'first we dig',
    ])
    expect(await indexVideo('file1')).toBe(true)
    expect(memory.tables.preview[0]).toMatchObject({ item: 'file1', head: 3, content: text })
  })
  test('a video row that is gone, or without subtitles, still indexes what is known', async () => {
    await db.youtubeCopy.create({
      data: { owner: 'editor', video: V('z'), state: 'done', item: 'file2' },
    })
    expect(await videoText('file2')).toBeNull()
    await db.youtubeVideo.create({ data: { id: V('z'), title: 'Only a title' } })
    expect(await videoText('file2')).toBe('Only a title')
    // No Drive item: nothing to write.
    expect(await indexVideo('file2')).toBe(true)
    expect(memory.tables.preview).toEqual([])
  })
})
