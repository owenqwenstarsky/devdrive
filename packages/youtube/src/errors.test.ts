import { describe, expect, test } from 'vitest'
import { BACKOFF, classify, messages, PERMANENT, redact, summarize } from './errors'

describe('classify', () => {
  test.each([
    ["ERROR: [youtube] abc: Sign in to confirm you're not a bot. Use --cookies", 'botCheck'],
    ['ERROR: unable to download video data: HTTP Error 429: Too Many Requests', 'rateLimited'],
    ['ERROR: [youtube] abc: Private video. Sign in if you have access', 'private'],
    ['ERROR: [youtube] abc: Video unavailable. This video has been removed by the uploader', 'removed'],
    [
      'ERROR: This video is no longer available because the YouTube account associated with this video has been terminated.',
      'removed',
    ],
    [
      'ERROR: Video unavailable. This video contains content from X, who has blocked it on copyright grounds due to a copyright claim',
      'removed',
    ],
    ['ERROR: [youtube] abc: Video unavailable', 'unavailable'],
    [
      'ERROR: [youtube] abc: Join this channel to get access to members-only content like this video',
      'membersOnly',
    ],
    [
      'ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate for some users.',
      'ageRestricted',
    ],
    [
      'ERROR: [youtube] abc: The uploader has not made this video available in your country',
      'geoBlocked',
    ],
    ['ERROR: [youtube] abc: Premieres in 3 hours', 'upcoming'],
    ['ERROR: [youtube] abc: This live event will begin in a few moments.', 'upcoming'],
    ['[download] File is larger than max-filesize (100 bytes > 10 bytes). Aborting.', 'tooLarge'],
    [
      'ERROR: Unable to download webpage: <urlopen error [Errno -3] Temporary failure in name resolution>',
      'transient',
    ],
    ['ERROR: unable to download video data: HTTP Error 503: Service Unavailable', 'transient'],
    ['ERROR: something new', 'unknown'],
  ])('%s', (stderr, reason) => {
    expect(classify(stderr)).toBe(reason)
    expect(messages[classify(stderr)]).toBeTruthy()
  })
  test('sets', () => {
    expect(PERMANENT.has('private')).toBe(true)
    expect(PERMANENT.has('transient')).toBe(false)
    expect(BACKOFF.has('botCheck')).toBe(true)
  })
})

describe('summaries', () => {
  test('keeps the last error line, redacted', () => {
    const stderr = [
      '[youtube] Extracting URL',
      'WARNING: something',
      'ERROR: first',
      'ERROR: unable to download https://rr1---sn-abc.googlevideo.com/videoplayback?ip=203.0.113.9&sig=xyz from /data/files/.youtube/work/a/x.part',
      '',
    ].join('\n')
    expect(summarize(stderr)).toBe('ERROR: unable to download <media address> from <path>')
    expect(summarize('just text')).toBe('just text')
    expect(summarize('')).toBe('')
    expect(summarize('ERROR: ' + 'x'.repeat(500))).toHaveLength(300)
  })
  test('redacts addresses and cookies but keeps clock times', () => {
    expect(redact('from 192.168.1.20 and 2001:db8:0:0:0:0:2:1 and fe80::1')).toBe(
      'from <address> and <address> and <address>',
    )
    expect(redact('SAPISID=abcdef; LOGIN_INFO: xyz')).toBe('SAPISID=<hidden> LOGIN_INFO=<hidden>')
    expect(redact('Premieres in 10:00:00')).toBe('Premieres in 10:00:00')
    expect(redact('see (/home/node/x)')).toBe('see (<path>)')
  })
})
