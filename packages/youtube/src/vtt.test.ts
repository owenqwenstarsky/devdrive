import { describe, expect, test } from 'vitest'
import { cleanCues, isRolling, parseVtt, plain, serializeVtt, transcriptText } from './vtt'

const ROLLING = `WEBVTT
Kind: captions
Language: en

00:00:00.000 --> 00:00:02.000 align:start position:0%
 
hello<00:00:00.500><c> world</c>

00:00:02.000 --> 00:00:02.010 align:start position:0%
hello world
 

00:00:02.010 --> 00:00:04.000 align:start position:0%
hello world
this<00:00:02.500><c> is</c><00:00:03.000><c> a test</c>

00:00:04.000 --> 00:00:04.010
this is a test
 

00:00:04.010 --> 00:00:06.000
this is a test
goodbye<00:00:05.000><c> now</c>
`

describe('parsing', () => {
  test('cues, settings and markup', () => {
    const cues = parseVtt(
      '\uFEFFWEBVTT\r\n\r\nNOTE a comment\r\n\r\nSTYLE\r\n::cue {}\r\n\r\n1\r\n00:01.500 --> 00:03.250 line:0\r\n<v Ann>Hi &amp; <b>bye</b>&#33;&#x21;\r\nsecond\r\n\r\n01:00:00,000 --> 01:00:01,000\r\n&nbsp;&unknown;\r\n',
    )
    expect(cues).toEqual([
      { start: 1.5, end: 3.25, text: 'Hi & bye!!\nsecond' },
      { start: 3600, end: 3601, text: '&unknown;' },
    ])
  })
  test('malformed input never throws', () => {
    expect(parseVtt('')).toEqual([])
    expect(
      parseVtt('WEBVTT\n\nnot a time --> also not\nx\n\n00:05.000 --> 00:01.000\nbackwards'),
    ).toEqual([])
    expect(plain('&#0;&#9999999;')).toBe('')
  })
})

describe('cleaning', () => {
  test('rolling auto-captions become one cue per line', () => {
    expect(isRolling(ROLLING, parseVtt(ROLLING))).toBe(true)
    expect(cleanCues(ROLLING)).toEqual([
      { start: 0, end: 2.01, text: 'hello world' },
      { start: 2.01, end: 4.01, text: 'this is a test' },
      { start: 4.01, end: 6, text: 'goodbye now' },
    ])
  })
  test('rolling captions are recognized without inline timings', () => {
    const lines = ['a', 'b', 'c', 'd', 'e', 'f']
    const src =
      'WEBVTT\n\n' +
      lines
        .slice(1)
        .map((l, i) => `00:00:0${i}.000 --> 00:00:0${i + 1}.000\n${lines[i]}\n${l}`)
        .join('\n\n')
    expect(isRolling(src, parseVtt(src))).toBe(true)
    expect(cleanCues(src).map((c) => c.text)).toEqual(lines)
  })
  test('manual subtitles keep their cues', () => {
    const src =
      'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nFirst line\nwrapped\n\n00:00:04.000 --> 00:00:05.000\n<i>Second</i>\n\n00:00:06.000 --> 00:00:07.000\n<b></b>'
    expect(isRolling(src, parseVtt(src))).toBe(false)
    expect(cleanCues(src)).toEqual([
      { start: 1, end: 3, text: 'First line\nwrapped' },
      { start: 4, end: 5, text: 'Second' },
    ])
  })
  test('serializing escapes markup and timing arrows', () => {
    const out = serializeVtt([
      { start: 3661.5, end: 3662, text: 'a < b & c --> d\n\n\ne' },
      { start: 0, end: 0.25, text: 'x' },
    ])
    expect(out).toBe(
      'WEBVTT\n\n01:01:01.500 --> 01:01:02.000\na &lt; b &amp; c → d\ne\n\n00:00:00.000 --> 00:00:00.250\nx\n',
    )
    expect(parseVtt(out)[1].text).toBe('a < b & c → d\ne')
  })
  test('transcript text', () => {
    expect(transcriptText(cleanCues(ROLLING))).toBe('hello world this is a test goodbye now')
    expect(transcriptText([{ start: 0, end: 1, text: '  ' }])).toBe('')
  })
})
