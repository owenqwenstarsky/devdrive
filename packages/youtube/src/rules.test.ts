import { describe, expect, test } from 'vitest'
import {
  clock,
  effectiveHeight,
  estimateBytes,
  fileName,
  parseClock,
  passes,
  titleFilter,
} from './rules'

const day = new Date('2026-11-03T15:00:00Z')

describe('file names', () => {
  test('date, title and extension', () => {
    expect(fileName(day, 'How bridges fail', 'mp4')).toBe('2026-11-03 How bridges fail.mp4')
    expect(fileName(null, 'No date', 'm4a')).toBe('No date.m4a')
    expect(fileName(new Date(NaN), 'Bad date', 'mp4')).toBe('Bad date.mp4')
  })
  test('characters that aren’t allowed on some filesystems', () => {
    expect(fileName(day, 'Part 1: Intro / Setup | "Live" <now>?*', 'mp4')).toBe(
      '2026-11-03 Part 1 - Intro - Setup - Live now.mp4',
    )
    expect(fileName(day, 'tab\there\nnew\u0000line', 'mp4')).toBe('2026-11-03 tab here new line.mp4')
    expect(fileName(null, '...hidden', 'mp4')).toBe('hidden.mp4')
    expect(fileName(null, 'trailing dots...', 'mp4')).toBe('trailing dots.mp4')
    expect(fileName(day, '   ', 'mp4')).toBe('2026-11-03 Untitled video.mp4')
    expect(fileName(null, '???', 'mp4')).toBe('Untitled video.mp4')
  })
  test('length stays within 180 characters and 240 bytes without splitting characters', () => {
    const long = fileName(day, 'x'.repeat(500), 'mp4')
    expect(long.length).toBeLessThanOrEqual(180)
    expect(long.endsWith('x.mp4')).toBe(true)
    const emoji = fileName(day, '🎬'.repeat(200), 'mp4')
    expect(new TextEncoder().encode(emoji).length).toBeLessThanOrEqual(240)
    expect(emoji).not.toMatch(/\uFFFD/)
    expect(Array.from(emoji.slice(11, -4)).every((c) => c === '🎬')).toBe(true)
  })
})

describe('estimates and presets', () => {
  test('compatible stops at 1080p', () => {
    expect(effectiveHeight('compatible', 2160)).toBe(1080)
    expect(effectiveHeight('best', 2160)).toBe(2160)
  })
  test('sizes', () => {
    expect(estimateBytes(null, 'compatible', 1080)).toBe(0)
    expect(estimateBytes(-1, 'compatible', 1080)).toBe(0)
    expect(estimateBytes(600, 'compatible', 1080)).toBe(600 * 4.5 * 125000)
    expect(estimateBytes(600, 'compatible', 2160)).toBe(600 * 4.5 * 125000)
    expect(estimateBytes(600, 'best', 2160)).toBe(600 * 18 * 125000)
    expect(estimateBytes(600, 'audio', 1080)).toBe(600 * 0.13 * 125000)
    expect(estimateBytes(600, 'best', 999)).toBe(600 * 3.8 * 125000)
  })
})

describe('title filters', () => {
  test('valid filters are case-insensitive', () => {
    const r = titleFilter('live|stream')
    expect(r).toBeInstanceOf(RegExp)
    expect((r as RegExp).test('LIVE now')).toBe(true)
  })
  test('unsafe or invalid filters return a message', () => {
    expect(titleFilter('x'.repeat(201))).toMatch(/at most/)
    expect(titleFilter('(a)\\1')).toMatch(/backreferences/)
    expect(titleFilter('(?<x>a)\\k<x>')).toMatch(/backreferences/)
    expect(titleFilter('(a+)+')).toMatch(/repeat/)
    expect(titleFilter('(a*b)*')).toMatch(/repeat/)
    expect(titleFilter('(a{2,})+')).toMatch(/repeat/)
    expect(titleFilter('(')).toMatch(/valid/)
  })
  test('passes', () => {
    const v = { title: 'Weekly LIVE stream', duration: 600 }
    expect(passes(v, {})).toBe(true)
    expect(passes(v, { include: 'live' })).toBe(true)
    expect(passes(v, { include: 'tutorial' })).toBe(false)
    expect(passes(v, { exclude: 'stream' })).toBe(false)
    expect(passes(v, { exclude: '(' })).toBe(true)
    expect(passes(v, { minSeconds: 601 })).toBe(false)
    expect(passes(v, { maxSeconds: 599 })).toBe(false)
    expect(passes(v, { minSeconds: 60, maxSeconds: 600 })).toBe(true)
    expect(passes({ title: 'x', duration: null }, { minSeconds: 60 })).toBe(true)
  })
})

describe('clock', () => {
  test('formats', () => {
    expect(clock(0)).toBe('0:00')
    expect(clock(65.9)).toBe('1:05')
    expect(clock(3723)).toBe('1:02:03')
    expect(clock(-5)).toBe('0:00')
  })
  test('parses', () => {
    expect(parseClock('1:02:03')).toBe(3723)
    expect(parseClock('62:03')).toBe(3723)
    expect(parseClock('4:05')).toBe(245)
    expect(parseClock('45')).toBe(45)
    expect(parseClock('1:60')).toBeNull()
    expect(parseClock('1:61:00')).toBeNull()
    expect(parseClock('abc')).toBeNull()
  })
})

test('folder names are cleaned titles with a fallback', async () => {
  const { folderName } = await import('./rules')
  expect(folderName('Bridges: how they fail / why')).toBe('Bridges - how they fail - why')
  expect(folderName('   ')).toBe('YouTube videos')
  expect(folderName('', 'Videos')).toBe('Videos')
  expect(folderName('x'.repeat(300))).toHaveLength(120)
})
