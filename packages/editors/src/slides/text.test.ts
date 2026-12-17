// Deterministic text measurement: character classes, wrapping (spaces, hard breaks, words wider than
// the line), alignment, indents, mixed run sizes, paragraph spacing and shrink-to-fit.
import { describe, expect, test } from 'vitest'
import {
  charFactor,
  layoutText,
  measureHeight,
  shrinkToFit,
  textWidth,
  type MeasureParagraph,
} from './text'

const para = (
  text: string | { text: string; size?: number; bold?: boolean }[],
  extra: Partial<MeasureParagraph> = {},
): MeasureParagraph => ({
  runs: typeof text === 'string' ? [{ text, size: 10 }] : text.map((r) => ({ size: 10, ...r })),
  size: 10,
  lineHeight: 1,
  spaceAfter: 0,
  indent: 0,
  align: 'left',
  ...extra,
})

describe('character widths', () => {
  test('each class of character has its own factor', () => {
    expect(charFactor(' ')).toBe(0.28)
    expect(charFactor('\u00a0')).toBe(0.28)
    expect(charFactor('\t')).toBe(1.12)
    expect(charFactor('漢')).toBe(1)
    expect(charFactor('ᄀ')).toBe(1)
    expect(charFactor('i')).toBe(0.3)
    expect(charFactor('M')).toBe(0.86)
    expect(charFactor('A')).toBe(0.66)
    expect(charFactor('5')).toBe(0.56)
    expect(charFactor('a')).toBe(0.52)
    expect(charFactor('')).toBe(0.52)
    // Between the Hangul Jamo block and the CJK range: ordinary width.
    expect(charFactor('é')).toBe(0.52)
    expect(charFactor('\u2000')).toBe(0.52)
  })

  test('textWidth sums factors, scales by size and widens bold', () => {
    expect(textWidth('ab', 10)).toBeCloseTo(10.4)
    expect(textWidth('ab', 10, true)).toBeCloseTo(10.4 * 1.06)
    expect(textWidth('', 10)).toBe(0)
  })
})

describe('layout', () => {
  test('wraps at spaces, drops leading and trailing spaces, and merges tokens of one run', () => {
    // "aaaa" is 20.8 wide at size 10; a space 2.8.
    const r = layoutText([para('aaaa aaaa aaaa')], 45)
    expect(r.lines).toHaveLength(2)
    expect(r.lines[0].segments).toHaveLength(1)
    expect(r.lines[0].segments[0]).toMatchObject({ text: 'aaaa aaaa', run: 0, x: 0 })
    expect(r.lines[0].segments[0].width).toBeCloseTo(20.8 * 2 + 2.8)
    expect(r.lines[1].segments[0].text).toBe('aaaa')
    expect(r.lines[1]).toMatchObject({ y: 10, height: 10, baseline: 18 })
    expect(r.height).toBe(20)
    const lead = layoutText([para('   aaaa   ')], 100)
    expect(lead.lines[0].segments[0].text).toBe('aaaa')
    expect(lead.lines[0].width).toBeCloseTo(20.8)
  })

  test('hard breaks start new lines, including empty ones', () => {
    const r = layoutText([para('a\n\nb')], 100)
    expect(r.lines.map((l) => l.segments.map((s) => s.text).join(''))).toEqual(['a', '', 'b'])
    expect(r.height).toBe(30)
  })

  test('words wider than the line are split into pieces that fit', () => {
    const r = layoutText([para('aaaaaaaaaa')], 21)
    expect(r.lines.map((l) => l.segments[0].text)).toEqual(['aaaa', 'aaaa', 'aa'])
    const bold = layoutText([para([{ text: 'aaaaaaaa', bold: true }])], 21)
    expect(bold.lines.map((l) => l.segments[0].text)).toEqual(['aaa', 'aaa', 'aa'])
    // A space after a split word on a full line is dropped.
    const sp = layoutText([para('aaaaaaaa b')], 21)
    expect(sp.lines.map((l) => l.segments[0].text)).toEqual(['aaaa', 'aaaa', 'b'])
  })

  test('alignment offsets lines within the available width', () => {
    const w = textWidth('ab', 10)
    expect(layoutText([para('ab', { align: 'center' })], 100).lines[0].x).toBeCloseTo((100 - w) / 2)
    expect(layoutText([para('ab', { align: 'right' })], 100).lines[0].x).toBeCloseTo(100 - w)
    expect(layoutText([para('ab', { align: 'justify' })], 100).lines[0].x).toBe(0)
    // Never negative when the line is wider than the box.
    expect(layoutText([para('ab', { align: 'right' })], 1).lines[0].x).toBe(0)
  })

  test('indents shift lines and shrink the wrap width; runs keep separate segments', () => {
    const r = layoutText(
      [para([{ text: 'aa ' }, { text: 'bb', size: 20 }], { indent: 10, lineHeight: 1.5 })],
      100,
    )
    expect(r.lines[0].x).toBe(10)
    expect(r.lines[0].segments.map((s) => [s.text, s.run])).toEqual([
      ['aa ', 0],
      ['bb', 1],
    ])
    expect(r.lines[0].segments[1].x).toBeCloseTo(10 + textWidth('aa ', 10))
    // The tallest run sets the line height.
    expect(r.lines[0].height).toBe(30)
  })

  test('spacing after paragraphs separates them but not after the last; scale shrinks everything', () => {
    const ps = [para('a', { spaceAfter: 5 }), para('b', { spaceAfter: 7 })]
    expect(layoutText(ps, 100).height).toBe(25)
    expect(layoutText(ps, 100, 0.5).height).toBeCloseTo(12.5)
    expect(layoutText([], 100)).toEqual({ lines: [], height: 0, width: 100 })
    expect(measureHeight([para('')], 100)).toBe(10)
    // A run with no size entry (out of range) falls back to the paragraph size.
    const odd: MeasureParagraph = { ...para(''), runs: [] }
    expect(layoutText([odd], 100).lines[0].height).toBe(10)
  })
})

describe('shrinkToFit', () => {
  const long = [para('word '.repeat(60))]
  test('fits at full size, shrinks by bisection, or reports the minimum when hopeless', () => {
    expect(shrinkToFit([para('hi')], 100, 100)).toEqual({ scale: 1, fits: true })
    const r = shrinkToFit(long, 100, 60)
    expect(r.fits).toBe(true)
    expect(r.scale).toBeLessThan(1)
    expect(measureHeight(long, 100, r.scale)).toBeLessThanOrEqual(60)
    expect(shrinkToFit(long, 100, 1)).toEqual({ scale: 0.3, fits: false })
    expect(shrinkToFit(long, 100, 1, 0.1)).toEqual({ scale: 0.1, fits: false })
  })
})
