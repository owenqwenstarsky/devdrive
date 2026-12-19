import { describe, expect, test } from 'vitest'
import {
  channelIdUrl,
  channelUrl,
  isPlaylistId,
  parseLink,
  playlistUrl,
  tabUrl,
  thumbnailUrl,
  watchUrl,
} from './urls'

const V = 'dQw4w9WgXcQ'
const UC = 'UC' + 'a'.repeat(22)
const PL = 'PLabcdefghij123'

describe('videos', () => {
  test.each([
    'https://www.youtube.com/watch?v=' + V,
    'http://youtube.com/watch?v=' + V + '&t=42s',
    'youtube.com/watch?feature=share&v=' + V,
    'https://m.youtube.com/watch?v=' + V,
    'https://music.youtube.com/watch?v=' + V,
    'https://youtu.be/' + V,
    'https://youtu.be/' + V + '?si=abc',
    'https://www.youtube.com/shorts/' + V,
    'https://www.youtube.com/live/' + V,
    'https://www.youtube.com/embed/' + V,
    'https://www.youtube-nocookie.com/embed/' + V,
    'https://www.youtube.com/v/' + V,
    '  https://www.youtube.com/watch?v=' + V + '  ',
  ])('%s', (link) => {
    expect(parseLink(link)).toEqual({ kind: 'video', id: V, canonical: watchUrl(V) })
  })
  test('a video in a playlist asks which one', () => {
    expect(parseLink('https://www.youtube.com/watch?v=' + V + '&list=' + PL)).toEqual({
      kind: 'videoInPlaylist',
      id: V,
      list: PL,
      canonical: watchUrl(V),
      playlist: playlistUrl(PL),
    })
    expect(parseLink('https://youtu.be/' + V + '?list=' + PL)?.kind).toBe('videoInPlaylist')
    // A mix isn't a playlist that can be archived, so the link is just the video.
    expect(parseLink('https://www.youtube.com/watch?v=' + V + '&list=RD' + V)?.kind).toBe('video')
  })
})

describe('channels and playlists', () => {
  test.each([
    ['https://www.youtube.com/@SomeCreator', { type: 'handle', value: '@SomeCreator' }],
    ['https://www.youtube.com/@SomeCreator/videos', { type: 'handle', value: '@SomeCreator' }],
    ['https://www.youtube.com/@some.creator-1/shorts', { type: 'handle', value: '@some.creator-1' }],
    ['https://www.youtube.com/channel/' + UC, { type: 'id', value: UC }],
    ['https://www.youtube.com/channel/' + UC + '/streams', { type: 'id', value: UC }],
    ['https://music.youtube.com/browse/' + UC, { type: 'id', value: UC }],
    ['https://www.youtube.com/c/OldName', { type: 'custom', value: 'OldName' }],
    ['https://www.youtube.com/user/OldUser/videos', { type: 'user', value: 'OldUser' }],
  ])('%s', (link, ref) => {
    const parsed = parseLink(link)
    expect(parsed).toMatchObject({ kind: 'channel', ref })
    expect(parsed && 'ref' in parsed && parsed.canonical).toBe(channelUrl(ref as never))
  })
  test('unicode handles are encoded in the address', () => {
    const parsed = parseLink('https://www.youtube.com/@%E3%81%82%E3%81%84%E3%81%86')
    expect(parsed).toMatchObject({ kind: 'channel', ref: { type: 'handle', value: '@あいう' } })
    expect(parsed?.canonical).toBe('https://www.youtube.com/@%E3%81%82%E3%81%84%E3%81%86')
  })
  test('playlists', () => {
    expect(parseLink('https://www.youtube.com/playlist?list=' + PL)).toEqual({
      kind: 'playlist',
      id: PL,
      canonical: playlistUrl(PL),
    })
    expect(parseLink('https://www.youtube.com/playlist?list=RDsomething12')).toBeNull()
    expect(isPlaylistId('RDsomething12')).toBe(false)
  })
})

describe('refusals', () => {
  test.each([
    '',
    'hello',
    'https://vimeo.com/123',
    'https://youtube.com.evil.test/watch?v=' + V,
    'https://evil.test/?u=https://youtube.com/watch?v=' + V,
    'javascript:alert(1)//youtube.com/watch?v=' + V,
    'ftp://youtube.com/watch?v=' + V,
    'https://user:pass@youtube.com/watch?v=' + V,
    'https://youtube.com:8443/watch?v=' + V,
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/watch?v=-' + 'a'.repeat(9),
    'https://www.youtube.com/watch?v=' + V + 'x',
    'https://www.youtube.com/watch',
    'https://www.youtube.com/results?search_query=x',
    'https://www.youtube.com/@ab',
    'https://www.youtube.com/@name/videos/extra',
    'https://www.youtube.com/channel/UCshort',
    'https://www.youtube.com/channel/' + UC + '/unknown',
    'https://youtu.be/',
    'https://youtu.be/' + V + '/x',
    'https://www.youtube-nocookie.com/watch?v=' + V,
    'https://www.youtube.com/watch?v=' + V + ' --exec rm',
    'https://www.youtube.com/%E0%A4%A',
    'https://www.youtube.com/' + 'a'.repeat(3000),
    'https://[::1',
  ])('%s', (link) => {
    expect(parseLink(link)).toBeNull()
  })
  test('a video id that would read as an option still parses safely', () => {
    // Ids may start with a hyphen; they're only ever used inside a URL after `--`.
    expect(parseLink('https://youtu.be/-abcdefghij')).toMatchObject({ id: '-abcdefghij' })
  })
})

describe('builders', () => {
  test('refuse invalid ids', () => {
    expect(() => watchUrl('bad')).toThrow()
    expect(() => playlistUrl('x')).toThrow()
    expect(() => channelUrl({ type: 'id', value: 'nope' })).toThrow()
    expect(() => channelUrl({ type: 'handle', value: 'nohandle' })).toThrow()
    expect(() => thumbnailUrl('bad')).toThrow()
    expect(() => tabUrl('https://evil.test/@x', 'videos')).toThrow()
    expect(() => tabUrl(channelIdUrl(UC), 'about' as never)).toThrow()
  })
  test('build addresses', () => {
    expect(channelIdUrl(UC)).toBe('https://www.youtube.com/channel/' + UC)
    expect(tabUrl(channelIdUrl(UC) + '/', 'shorts')).toBe(
      'https://www.youtube.com/channel/' + UC + '/shorts',
    )
    expect(thumbnailUrl(V)).toBe('https://i.ytimg.com/vi/' + V + '/mqdefault.jpg')
    expect(thumbnailUrl(V, 'hqdefault')).toMatch(/hqdefault\.jpg$/)
  })
})
