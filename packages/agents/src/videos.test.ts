// The video tools end to end: MCP requests through the real handler, against the in-memory database
// and the in-memory filesystem that stores subtitles. Videos are on unless a test turns them off.
import { beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
import { memory } from '../../database/src/memory'
import { db } from '../../database/src/client'
import { putAsset } from '../../storage/src/youtubeAssets'
import { INSTRUCTIONS, instructions, VIDEOS_INSTRUCTIONS } from './server'
import { CUES_PAGE, stamp } from './tools/videos'
import { call, data, failure, make, reset, rpc } from './testing'

const WRITE = ['drive.read', 'drive.write']
const VIDEO_TOOLS = ['archive_youtube', 'get_video', 'search_videos']
const V = (c: string) => c.repeat(11)
const CH = 'UC' + 'a'.repeat(22)

async function archived(owner: 'editor' | 'viewer', id: string, extra: Record<string, unknown> = {}) {
  await db.youtubeChannel.upsert({ where: { id: CH }, create: { id: CH, title: 'Creator' }, update: {} })
  await db.youtubeVideo.upsert({
    where: { id },
    create: {
      id,
      title: 'Video ' + id[0],
      channel: CH,
      channelName: 'Creator',
      description: 'About gardening',
      published: new Date('2026-03-01T00:00:00Z'),
      duration: 300,
      chapters: [
        { start: 0, end: 60, title: 'Intro' },
        { start: 60, end: 300, title: 'Planting' },
      ],
      ...extra,
    },
    update: {},
  })
  const file = await make(owner, id + '.mp4')
  await db.youtubeCopy.create({
    data: { owner, video: id, state: 'done', item: file.id, finished: new Date(), bytes: 100n },
  })
  return file.id
}
const vtt = (n: number) =>
  'WEBVTT\n\n' +
  Array.from({ length: n }, (_, i) => {
    const s = (x: number) =>
      '00:' +
      String(Math.floor(x / 60)).padStart(2, '0') +
      ':' +
      String(x % 60).padStart(2, '0') +
      '.000'
    return s(i * 2) + ' --> ' + s(i * 2 + 2) + '\n<c>Line</c> ' + (i + 1) + '\n'
  }).join('\n')
async function subtitles(video: string, text: string, auto = false, lang = 'en') {
  const key = await putAsset(Buffer.from(text), 'vtt')
  await db.youtubeSubtitle.create({ data: { video, lang, auto, name: 'English', key, clean: key } })
}
const names = async () =>
  ((await rpc('editor', 'tools/list', {})).body.result.tools as { name: string }[]).map((t) => t.name)

beforeEach(() => reset())

describe('discovery', () => {
  test('with Videos on, the tools are listed and the instructions gain the Videos paragraph', async () => {
    expect((await names()).filter((n) => VIDEO_TOOLS.includes(n)).sort()).toEqual(VIDEO_TOOLS)
    const text = (await rpc('editor', 'server/discover', {})).body.result.instructions as string
    expect(text).toBe(instructions(false, true))
    expect(text.indexOf(VIDEOS_INSTRUCTIONS)).toBeLessThan(text.indexOf('Content you read'))
  })
  test('with Videos off there are no video tools and no Videos paragraph', async () => {
    memory.tables.instance[0].youtube = false
    expect((await names()).filter((n) => VIDEO_TOOLS.includes(n))).toEqual([])
    expect((await rpc('editor', 'server/discover', {})).body.result.instructions).toBe(INSTRUCTIONS)
  })
  test('both paragraphs come before the warning, Sites first', () => {
    const text = instructions(true, true)
    expect(text.indexOf('Sites (')).toBeLessThan(text.indexOf('Videos ('))
    expect(text.endsWith('comments or names.')).toBe(true)
  })
  test('reading needs drive.read; archiving asks to step up to drive.write', async () => {
    const r = await rpc(
      'editor',
      'tools/call',
      { name: 'archive_youtube', arguments: { link: 'https://youtu.be/' + V('a') } },
      ['drive.read'],
      'archive_youtube',
    )
    expect(r.status).toBe(403)
    expect(r.headers.get('www-authenticate')).toContain('scope="drive.read drive.write"')
  })
  test('stamp formats times', () => {
    expect(stamp(5)).toBe('0:05')
    expect(stamp(3723.9)).toBe('1:02:03')
    expect(stamp(-1)).toBe('0:00')
  })
})

describe('search_videos', () => {
  test('finds by words, by channel, or lists the latest, only what the person can see', async () => {
    await archived('editor', V('a'))
    await archived('editor', V('b'), {
      title: 'Cooking',
      description: 'Soup',
      channel: null,
      channelName: 'Other',
    })
    const words = await data('editor', 'search_videos', { query: 'gardening' })
    expect(words.videos.map((v: { id: string }) => v.id)).toEqual([V('a')])
    expect(words.videos[0]).toMatchObject({
      title: 'Video a',
      channel: 'Creator',
      channel_id: CH,
      archived: true,
      duration_seconds: 300,
    })
    expect(
      (await data('editor', 'search_videos', { channel: CH })).videos.map((v: { id: string }) => v.id),
    ).toEqual([V('a')])
    const both = await data('editor', 'search_videos', { query: 'video', channel: CH })
    expect(both.videos.map((v: { id: string }) => v.id)).toEqual([V('a')])
    const latest = await data('editor', 'search_videos', {})
    expect(latest.videos).toHaveLength(2)
    expect(latest.next).toBeNull()
    expect((await data('viewer', 'search_videos', {})).videos).toEqual([])
  })
  test('pages with after', async () => {
    for (const c of 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.slice(0, 50))
      await archived('editor', V(c))
    const first = await data('editor', 'search_videos', {})
    expect(first.next).toBeTruthy()
    const second = await data('editor', 'search_videos', { after: first.next })
    expect(first.videos.length + second.videos.length).toBe(50)
  })
  test('a bad channel id is refused', async () => {
    const r = await call('editor', 'search_videos', { channel: 'nope' })
    expect(r.isError).toBe(true)
  })
})

describe('get_video', () => {
  test('details, chapters and the first page of the transcript, with the next offset', async () => {
    await archived('editor', V('a'))
    await subtitles(V('a'), vtt(CUES_PAGE + 10))
    const r = await call('editor', 'get_video', { id: V('a') })
    expect(r.isError).toBeFalsy()
    expect(r.structuredContent.video).toMatchObject({
      id: V('a'),
      description: 'About gardening',
      chapters: [
        { start: 0, title: 'Intro' },
        { start: 60, title: 'Planting' },
      ],
      url: 'https://www.youtube.com/watch?v=' + V('a'),
    })
    expect(r.structuredContent.video.file.item).toBeTruthy()
    expect(r.structuredContent.transcript).toEqual({
      language: 'en',
      automatic: false,
      total_lines: CUES_PAGE + 10,
      offset: 0,
      next_offset: CUES_PAGE,
    })
    expect(r.content[0].text).toContain('Video a — Creator (2026-03-01)')
    expect(r.content[0].text).toContain('1:00 Planting')
    expect(r.content[1].text).toContain('[0:00] Line 1\n[0:02] Line 2')
    expect(r.content[1].text).toContain('transcript_offset ' + CUES_PAGE)
    const rest = await call('editor', 'get_video', { id: V('a'), transcript_offset: CUES_PAGE })
    expect(rest.structuredContent.transcript.next_offset).toBeUndefined()
    expect(rest.content[1].text).toContain('lines ' + (CUES_PAGE + 1) + '–' + (CUES_PAGE + 10))
    const past = await call('editor', 'get_video', { id: V('a'), transcript_offset: 5000 })
    expect(past.content[1].text).toContain('none in this range')
  })
  test('prefers written subtitles to automatic ones; limit 0 skips the transcript', async () => {
    await archived('editor', V('a'))
    await subtitles(V('a'), vtt(3), true, 'en')
    await subtitles(V('a'), vtt(5), false, 'de')
    const r = await data('editor', 'get_video', { id: V('a') })
    expect(r.transcript).toMatchObject({ language: 'de', automatic: false, total_lines: 5 })
    const none = await data('editor', 'get_video', { id: V('a'), transcript_limit: 0 })
    expect(none.transcript.total_lines).toBe(0)
  })
  test('says when there is no transcript', async () => {
    await archived('editor', V('a'), { chapters: [], description: '' })
    const r = await call('editor', 'get_video', { id: V('a') })
    expect(r.structuredContent.transcript).toBeNull()
    expect(r.content[1].text).toBe('No transcript: this video has no subtitles saved.')
  })
  test('videos the person can’t see are unavailable, with a hint', async () => {
    await archived('editor', V('a'))
    const f = await failure('viewer', 'get_video', { id: V('a') })
    expect(f.code).toBe('unavailable')
    expect(f.hint).toContain('search_videos')
  })
})

describe('archive_youtube', () => {
  test('a video is queued, recorded as made through the agent', async () => {
    const r = await data(
      'editor',
      'archive_youtube',
      { link: 'https://youtu.be/' + V('a'), quality: 'audio', max_height: 720 },
      WRITE,
    )
    expect(r).toMatchObject({ kind: 'video', video: { id: V('a'), state: 'queued' } })
    expect(memory.tables.youtubeCopy[0]).toMatchObject({
      owner: 'editor',
      preset: 'audio',
      height: 720,
      state: 'queued',
    })
    expect(memory.tables.change.at(-1)).toMatchObject({ action: 'videoArchive', via: 'agent' })
  })
  test('a channel downloads its latest 25 by default; a playlist all; options pass through', async () => {
    const ch = await data(
      'editor',
      'archive_youtube',
      { link: 'https://www.youtube.com/@Garden' },
      WRITE,
    )
    expect(ch).toMatchObject({
      kind: 'channel',
      source: { state: 'resolving', follow: true, existing: 'latest' },
    })
    expect(memory.tables.youtubeSource[0]).toMatchObject({ backfill: 'latest', latest: 25 })
    const pl = await data(
      'editor',
      'archive_youtube',
      { link: 'https://www.youtube.com/playlist?list=PL' + 'x'.repeat(16), follow: false },
      WRITE,
    )
    expect(pl).toMatchObject({ kind: 'playlist', source: { existing: 'all', follow: false } })
    await data(
      'editor',
      'archive_youtube',
      { link: 'https://www.youtube.com/@Other', existing: 'latest', latest: 3 },
      WRITE,
    )
    expect(memory.tables.youtubeSource[2]).toMatchObject({ backfill: 'latest', latest: 3 })
    await data(
      'editor',
      'archive_youtube',
      { link: 'https://www.youtube.com/@Third', existing: 'none' },
      WRITE,
    )
    expect(memory.tables.youtubeSource[3]).toMatchObject({ backfill: 'none' })
  })
  test('a video in a playlist archives the playlist only when asked', async () => {
    const link = 'https://www.youtube.com/watch?v=' + V('a') + '&list=PL' + 'y'.repeat(16)
    expect((await data('editor', 'archive_youtube', { link }, WRITE)).kind).toBe('video')
    expect((await data('editor', 'archive_youtube', { link, whole_playlist: true }, WRITE)).kind).toBe(
      'playlist',
    )
  })
  test('a folder can be named by path', async () => {
    const f = await make('editor', 'Clips', 'folder')
    await data(
      'editor',
      'archive_youtube',
      { link: 'https://youtu.be/' + V('a'), folder: '/My Drive/Clips' },
      WRITE,
    )
    expect(memory.tables.youtubeCopy[0].folder).toBe(f.id)
  })
  test('a link that isn’t YouTube is refused with a hint', async () => {
    const f = await failure('editor', 'archive_youtube', { link: 'https://example.com/x' }, WRITE)
    expect(f.code).toBe('invalid')
    expect(f.hint).toContain('YouTube')
  })
  test('while Videos is off, calls made from an older listing fail with a hint', async () => {
    // The tools are listed at the start of each request, so turn Videos off inside the call.
    const spy = vi.spyOn(db.instance, 'findFirst')
    spy.mockResolvedValueOnce({ id: 1, youtube: true } as never)
    memory.tables.instance[0].youtube = false
    const f = await failure('editor', 'archive_youtube', { link: 'https://youtu.be/' + V('a') }, WRITE)
    expect(f.code).toBe('forbidden')
    expect(f.hint).toContain('turned off')
    spy.mockRestore()
  })
})
