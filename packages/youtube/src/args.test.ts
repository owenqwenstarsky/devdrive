import { describe, expect, test } from 'vitest'
import {
  downloadArgs,
  extensionOf,
  formatArgs,
  languageArgs,
  listArgs,
  parseProgress,
  phaseOf,
  probeArgs,
  PROGRESS,
  type Common,
} from './args'

const V = 'dQw4w9WgXcQ'
const c: Common = { node: '/usr/local/bin/node', cacheDir: '/data/tools/cache' }
const base = [
  '--ignore-config',
  '--no-plugin-dirs',
  '--no-exec',
  '--no-batch-file',
  '--color',
  'no_color',
  '--js-runtimes',
  'node:/usr/local/bin/node',
  '--cache-dir',
  '/data/tools/cache',
  '--retries',
  '10',
  '--fragment-retries',
  '10',
  '--socket-timeout',
  '30',
]

describe('common options', () => {
  test('pacing, rate limit and cookies', () => {
    const args = listArgs(
      { ...c, requestPause: 1.5, rateLimit: '8M', cookies: '/tmp/c.txt' },
      'https://x',
    )
    expect(args.slice(0, base.length)).toEqual(base)
    expect(args).toEqual(
      expect.arrayContaining([
        '--sleep-requests',
        '1.5',
        '--limit-rate',
        '8M',
        '--cookies',
        '/tmp/c.txt',
      ]),
    )
    expect(listArgs({ ...c, requestPause: 999 }, 'https://x')).toContain('60')
    expect(listArgs({ ...c, rateLimit: '8M; rm -rf' }, 'https://x')).not.toContain('--limit-rate')
    expect(listArgs({ ...c, requestPause: 0 }, 'https://x')).not.toContain('--sleep-requests')
  })
  test('the URL always comes last, after --', () => {
    for (const args of [
      listArgs(c, 'https://www.youtube.com/@x/videos', 30),
      probeArgs(c, V, 'compatible', 1080),
      downloadArgs(c, {
        id: V,
        dir: '/w',
        preset: 'best',
        height: 2160,
        languages: [],
        autoSubs: true,
        comments: true,
        maxBytes: 5,
      }),
    ]) {
      expect(args.at(-2)).toBe('--')
      expect(args.at(-1)).toMatch(/^https:\/\/www\.youtube\.com\//)
      expect(args.filter((a) => a === '--')).toHaveLength(1)
    }
    expect(() => probeArgs(c, '--exec=x', 'compatible', 1080)).toThrow()
  })
})

describe('formats', () => {
  test('presets', () => {
    expect(formatArgs('compatible', 2160)).toEqual([
      '-S',
      'res:1080,vcodec:h264,acodec:aac,ext:mp4:m4a',
      '--merge-output-format',
      'mp4',
    ])
    expect(formatArgs('compatible', 720)[1]).toBe('res:720,vcodec:h264,acodec:aac,ext:mp4:m4a')
    expect(formatArgs('best', 1440)).toEqual(['-S', 'res:1440', '--merge-output-format', 'mp4'])
    expect(formatArgs('audio', 1080)).toEqual([
      '-f',
      'ba[acodec^=mp4a]/ba',
      '-x',
      '--audio-format',
      'm4a',
    ])
    expect(extensionOf('audio')).toBe('m4a')
    expect(extensionOf('best')).toBe('mp4')
  })
  test('languages', () => {
    expect(languageArgs(['en', 'pt-BR', 'bad lang', '..*'])).toBe('en(-.*)?,pt-BR(-.*)?,-live_chat')
    expect(languageArgs([])).toBe('en(-.*)?,-live_chat')
  })
})

describe('commands', () => {
  test('listing', () => {
    expect(listArgs(c, 'https://www.youtube.com/@x/videos', 30).slice(base.length)).toEqual([
      '--flat-playlist',
      '--dump-single-json',
      '--extractor-args',
      'youtubetab:approximate_date',
      '--playlist-items',
      '1:30',
      '--',
      'https://www.youtube.com/@x/videos',
    ])
    expect(listArgs(c, 'https://x')).not.toContain('--playlist-items')
  })
  test('download', () => {
    const args = downloadArgs(c, {
      id: V,
      dir: '/data/files/.youtube/work/abc',
      preset: 'compatible',
      height: 1080,
      languages: ['en'],
      autoSubs: true,
      comments: false,
      maxBytes: 1e9,
    })
    expect(args.slice(base.length)).toEqual([
      '--newline',
      '--progress-template',
      'download:' + PROGRESS + '%(progress)j',
      '-P',
      '/data/files/.youtube/work/abc',
      '-o',
      '%(id)s.%(ext)s',
      '-o',
      'thumbnail:%(id)s.%(ext)s',
      '-o',
      'subtitle:%(id)s.%(ext)s',
      '-o',
      'infojson:%(id)s',
      '--no-playlist',
      '--write-info-json',
      '--write-thumbnail',
      '--convert-thumbnails',
      'jpg',
      '--write-subs',
      '--write-auto-subs',
      '--sub-langs',
      'en(-.*)?,-live_chat',
      '--sub-format',
      'vtt/best',
      '--convert-subs',
      'vtt',
      '--embed-metadata',
      '--embed-chapters',
      '--embed-thumbnail',
      '--embed-subs',
      '--max-filesize',
      '1000000000',
      '--match-filters',
      '!is_live & live_status!=is_upcoming',
      '-S',
      'res:1080,vcodec:h264,acodec:aac,ext:mp4:m4a',
      '--merge-output-format',
      'mp4',
      '--',
      'https://www.youtube.com/watch?v=' + V,
    ])
  })
  test('audio skips embedded subtitles; comments and auto captions are options', () => {
    const args = downloadArgs(c, {
      id: V,
      dir: '/w',
      preset: 'audio',
      height: 1080,
      languages: ['de'],
      autoSubs: false,
      comments: true,
      maxBytes: 0,
    })
    expect(args).not.toContain('--embed-subs')
    expect(args).not.toContain('--write-auto-subs')
    expect(args).toEqual(
      expect.arrayContaining([
        '--write-comments',
        'youtube:max_comments=100,100,0,0;comment_sort=top',
        '--max-filesize',
        '1',
      ]),
    )
  })
})

describe('output', () => {
  test('progress lines', () => {
    expect(
      parseProgress(
        PROGRESS + JSON.stringify({ downloaded_bytes: 50, total_bytes: 200, speed: 10, eta: 15 }),
      ),
    ).toEqual({
      downloaded: 50,
      total: 200,
      speed: 10,
      eta: 15,
      fraction: 0.25,
    })
    expect(
      parseProgress(
        '[download] ' +
          PROGRESS +
          JSON.stringify({ downloaded_bytes: 50, total_bytes_estimate: 100, speed: null }),
      ),
    ).toMatchObject({ total: 100, fraction: 0.5, speed: null, eta: null })
    expect(
      parseProgress(PROGRESS + JSON.stringify({ downloaded_bytes: 500, total_bytes: 100 }))?.fraction,
    ).toBe(1)
    expect(parseProgress(PROGRESS + JSON.stringify({ status: 'finished' }))?.fraction).toBe(1)
    expect(parseProgress(PROGRESS + JSON.stringify({ downloaded_bytes: -1, speed: 'x' }))).toMatchObject(
      { downloaded: 0, fraction: null },
    )
    expect(parseProgress(PROGRESS + '{not json')).toBeNull()
    expect(parseProgress('[download] 10%')).toBeNull()
  })
  test('phases', () => {
    const audio = new Set(['140'])
    expect(phaseOf('[download] Destination: /w/' + V + '.f137.mp4', audio)).toBe('video')
    expect(phaseOf('[download] Destination: /w/' + V + '.f140.m4a', audio)).toBe('audio')
    expect(phaseOf('[download] Destination: /w/' + V + '.mp4', audio)).toBe('video')
    expect(phaseOf('[Merger] Merging formats into "x.mp4"', audio)).toBe('merging')
    expect(phaseOf('[ExtractAudio] Destination: x.m4a', audio)).toBe('merging')
    expect(phaseOf('[EmbedThumbnail] ffmpeg: Adding thumbnail', audio)).toBe('finishing')
    expect(phaseOf('[youtube] Extracting URL', audio)).toBeNull()
  })
})
