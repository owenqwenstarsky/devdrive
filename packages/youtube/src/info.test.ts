import { describe, expect, test } from 'vitest'
import { chaptersOf, formatsOf, parseListing, parseVideo, publishedOf, subtitleNames } from './info'

const V = 'dQw4w9WgXcQ'
const UC = 'UC' + 'b'.repeat(22)

describe('videos', () => {
  test('a full info dictionary', () => {
    const v = parseVideo({
      id: V,
      title: 'Title',
      description: 'About',
      channel_id: UC,
      channel: 'Creator',
      uploader_id: '@creator',
      timestamp: 1762182000,
      duration: 212.4,
      live_status: 'not_live',
      view_count: 1234,
      like_count: 56,
      tags: ['a', 7, 'b'],
      chapters: [
        { start_time: 0, end_time: 60, title: 'Intro' },
        { start_time: 60, end_time: 30, title: 'Bad' },
        { start_time: 'x', end_time: 90, title: 'Bad' },
      ],
      availability: 'unlisted',
    })
    expect(v).toEqual({
      id: V,
      title: 'Title',
      description: 'About',
      channel: UC,
      channelName: 'Creator',
      handle: '@creator',
      published: new Date(1762182000 * 1000),
      approximate: false,
      duration: 212,
      kind: 'video',
      liveStatus: 'not_live',
      views: 1234n,
      likes: 56n,
      tags: ['a', 'b'],
      chapters: [{ start: 0, end: 60, title: 'Intro' }],
      availability: 'unlisted',
    })
  })
  test('shorts, live, fallbacks and refusals', () => {
    expect(parseVideo({ id: 'bad' })).toBeNull()
    expect(parseVideo(null)).toBeNull()
    const short = parseVideo({
      id: V,
      webpage_url: 'https://www.youtube.com/shorts/' + V,
      channel_id: 'nope',
      uploader_url: 'https://www.youtube.com/@some_one',
      availability: 'needs_auth',
    })
    expect(short).toMatchObject({
      kind: 'short',
      title: V,
      channel: null,
      handle: '@some_one',
      availability: 'public',
      approximate: true,
      published: null,
    })
    expect(parseVideo({ id: V, live_status: 'was_live', fulltitle: 'Stream' })).toMatchObject({
      kind: 'live',
      title: 'Stream',
    })
    expect(parseVideo({ id: V }, 'shorts')?.kind).toBe('short')
  })
  test('upload dates', () => {
    expect(publishedOf({ upload_date: '20261103' })).toEqual(new Date('2026-11-03T00:00:00Z'))
    expect(publishedOf({ release_timestamp: 10 })).toEqual(new Date(10000))
    expect(publishedOf({ upload_date: 'soon' })).toBeNull()
    expect(chaptersOf({ chapters: 'nope' })).toEqual([])
  })
})

describe('listings', () => {
  test('a channel tab', () => {
    const r = parseListing(
      {
        id: UC,
        channel_id: UC,
        channel: 'Creator',
        title: 'Creator - Videos',
        uploader_id: '@creator',
        description: 'Channel',
        channel_follower_count: 9000,
        playlist_count: 2,
        thumbnails: [
          { id: 'avatar_uncropped', url: 'https://yt3.googleusercontent.com/avatar' },
          { id: 'banner_uncropped', url: 'https://evil.test/banner' },
          { url: 'https://yt3.ggpht.com/wide', width: 2560, height: 424 },
        ],
        entries: [
          { id: V, title: 'One', duration: 100, timestamp: 1000, view_count: 5 },
          { id: V, title: 'Duplicate' },
          { id: 'PLnested1234', title: 'A playlist' },
          { id: 'abcdefghijk', channel: 'Guest', channel_id: 'UC' + 'c'.repeat(22) },
        ],
      },
      'videos',
    )
    expect(r?.meta).toEqual({
      id: UC,
      kind: 'channel',
      title: 'Creator',
      description: 'Channel',
      channel: UC,
      handle: '@creator',
      subscribers: 9000n,
      avatar: 'https://yt3.googleusercontent.com/avatar',
      banner: 'https://yt3.ggpht.com/wide',
      count: 2,
    })
    expect(r?.entries).toEqual([
      {
        id: V,
        title: 'One',
        duration: 100,
        published: new Date(1000000),
        views: 5n,
        channel: UC,
        channelName: '',
        kind: 'video',
        liveStatus: null,
      },
      {
        id: 'abcdefghijk',
        title: 'abcdefghijk',
        duration: null,
        published: null,
        views: null,
        channel: 'UC' + 'c'.repeat(22),
        channelName: 'Guest',
        kind: 'video',
        liveStatus: null,
      },
    ])
  })
  test('a playlist, a tab name in the title, square avatars and refusals', () => {
    const r = parseListing({
      id: 'PLabcdefghij',
      title: 'Favourites',
      channel_id: UC,
      entries: 'nope',
      thumbnails: [{ url: 'https://yt3.ggpht.com/sq', width: 88, height: 88 }],
    })
    expect(r?.meta).toMatchObject({
      id: 'PLabcdefghij',
      kind: 'playlist',
      title: 'Favourites',
      channel: UC,
      avatar: 'https://yt3.ggpht.com/sq',
      banner: null,
    })
    expect(r?.entries).toEqual([])
    // A playlist holds anyone's videos, so an entry without its own channel has no channel.
    expect(
      parseListing({ id: 'PLabcdefghij', channel_id: UC, entries: [{ id: V }] })?.entries[0].channel,
    ).toBeNull()
    expect(parseListing({ id: 'x' })).toBeNull()
    expect(
      parseListing({ id: 'Creator', channel_id: UC, title: 'Creator - Shorts' }, 'shorts')?.meta,
    ).toMatchObject({ id: UC, kind: 'channel', title: 'Creator' })
    expect(parseListing({ id: UC, entries: [{ id: V }] }, 'streams')?.entries[0].kind).toBe('live')
  })
})

describe('formats and subtitles', () => {
  test('requested formats', () => {
    const f = formatsOf({
      requested_formats: [
        { format_id: '137', vcodec: 'avc1', filesize: 900 },
        { format_id: '140', vcodec: 'none', filesize_approx: 100 },
      ],
    })
    expect(f).toEqual({ audio: new Set(['140']), bytes: 1000, videoShare: 0.9 })
    expect(formatsOf({ requested_formats: [{ format_id: '137' }], filesize_approx: 50 })).toMatchObject({
      bytes: 50,
      videoShare: 0.9,
    })
    expect(formatsOf({ format_id: '18', vcodec: 'avc1', filesize: 10 })).toMatchObject({
      bytes: 10,
      videoShare: 1,
    })
    expect(formatsOf({ format_id: '140', vcodec: 'none', filesize: 10 })).toMatchObject({
      bytes: 10,
      videoShare: 0.9,
    })
    expect(formatsOf(null).bytes).toBeNull()
  })
  test('subtitle names', () => {
    expect(
      subtitleNames({
        subtitles: { en: [{ name: 'English' }], de: [] },
        automatic_captions: { en: [{ name: 'English (auto)' }] },
      }),
    ).toEqual(
      new Map([
        ['en', 'English'],
        ['de', 'de'],
        ['en:auto', 'English (auto)'],
      ]),
    )
  })
})
