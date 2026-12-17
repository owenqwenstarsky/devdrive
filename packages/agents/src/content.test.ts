import { describe, expect, test } from 'vitest'
import { blankSlides } from '../../editors/src/model/defaults'
import type { SlideObject } from '../../editors/src/model/v2'
import {
  decodeText,
  extension,
  MAX_EDITS,
  mimeType,
  PAGE_BYTES,
  pageLines,
  slidesOutline,
  splitLines,
  unifiedDiff,
} from './content'

describe('decodeText', () => {
  test('reads UTF-8 and keeps a byte order mark for the caller', () => {
    expect(decodeText(Buffer.from('héllo\nwörld'))).toBe('héllo\nwörld')
    expect(decodeText(Buffer.from('\uFEFFhi'))).toBe('hi')
  })
  test('treats NUL bytes and invalid UTF-8 as binary', () => {
    expect(decodeText(Buffer.from([0x68, 0x00, 0x69]))).toBeNull()
    expect(decodeText(Buffer.from([0xff, 0xfe, 0x41]))).toBeNull()
  })
  test('drops a character split by a cut, but not when the bytes are complete', () => {
    const bytes = Buffer.from('ab€') // € is 3 bytes
    expect(decodeText(bytes.subarray(0, 4), true)).toBe('ab')
    expect(decodeText(bytes.subarray(0, 4), false)).toBeNull()
    expect(decodeText(bytes, true)).toBe('ab€')
    expect(decodeText(Buffer.from('ab😀').subarray(0, 5), true)).toBe('ab')
    expect(decodeText(Buffer.from('abc'), true)).toBe('abc')
  })
})

describe('lines', () => {
  test('a final newline adds no empty line', () => {
    expect(splitLines('a\nb\n')).toEqual(['a', 'b'])
    expect(splitLines('a\n\n')).toEqual(['a', ''])
    expect(splitLines('')).toEqual([''])
  })
  test('pages by line count with the offset to continue from', () => {
    const all = Array.from({ length: 5 }, (_, i) => 'line ' + i)
    expect(pageLines(all, 0, 2, true)).toEqual({
      text: 'line 0\nline 1',
      offset: 0,
      lines: 2,
      total_lines: 5,
      next_offset: 2,
    })
    expect(pageLines(all, 4, 2, false)).toMatchObject({
      text: 'line 4',
      next_offset: null,
      total_lines: null,
    })
    expect(pageLines(all, 9, 2, true)).toMatchObject({ text: '', lines: 0, next_offset: null })
  })
  test('pages stop at the byte limit, and a longer line is cut so reading always moves on', () => {
    const big = 'x'.repeat(PAGE_BYTES - 3)
    expect(pageLines([big, 'next'], 0, 10, true)).toMatchObject({ lines: 1, next_offset: 1 })
    const huge = 'é'.repeat(PAGE_BYTES)
    const page = pageLines([huge, 'next'], 0, 10, true)
    expect(page).toMatchObject({ lines: 1, next_offset: 1, cut_lines: 1 })
    expect(page.text.endsWith(' […]')).toBe(true)
    expect(page.text).not.toContain('\uFFFD')
  })
})

test('types follow the extension', () => {
  expect(extension('a.tar.GZ')).toBe('gz')
  expect(extension('Makefile')).toBe('')
  expect(mimeType('x.PNG')).toBe('image/png')
  expect(mimeType('x.bin')).toBe('application/octet-stream')
})

describe('slides outline', () => {
  const text = (s: string, extra: Partial<SlideObject> = {}): SlideObject => ({
    id: 'o' + s.length,
    type: 'text',
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    rotation: 0,
    text: { paragraphs: [{ runs: [{ text: s }] }], autoHeight: true, valign: 'top' },
    ...extra,
  })
  test('lists each slide’s title, text, tables, charts, images and notes', () => {
    const file = blankSlides()
    const base = file.slides[0]
    file.slides = [
      {
        ...base,
        section: 'Intro',
        notes: ' Say hello ',
        objects: [
          text('Welcome', { placeholder: 'title' }),
          {
            ...text('Point'),
            text: {
              paragraphs: [
                { runs: [{ text: 'One' }], bullet: 'disc' },
                { runs: [{ text: 'Two' }], bullet: 'number', level: 1 },
                { runs: [{ text: '' }] },
              ],
              autoHeight: true,
              valign: 'top',
            },
          },
          {
            ...text(''),
            id: 't',
            type: 'table',
            text: undefined,
            table: { rows: [['a', 'b|c'], ['1']], header: true },
          },
          {
            ...text(''),
            id: 'c',
            type: 'chart',
            text: undefined,
            chart: { type: 'bar', title: '', labels: [], series: [] },
          },
          { ...text(''), id: 'i', type: 'image', text: undefined, alt: 'A cat' },
          { ...text(''), id: 'j', type: 'image', text: undefined },
        ],
      },
      { ...base, id: 's2', skip: true, notes: '', objects: [] },
    ]
    expect(slidesOutline(file)).toBe(
      [
        '## Slide 1: Welcome',
        'Section: Intro',
        '- One',
        '  1. Two',
        '| a | b\\|c |',
        '| --- | --- |',
        '| 1 |  |',
        '[Chart: bar]',
        '[Image: A cat]',
        '[Image]',
        'Notes: Say hello',
        '',
        '## Slide 2 (hidden)',
      ].join('\n'),
    )
  })
})

describe('unified diff', () => {
  test('equal texts have an empty diff', () => expect(unifiedDiff('a\nb\n', 'a\nb')).toBe(''))
  test('changes come in hunks with three lines of context', () => {
    const a = Array.from({ length: 20 }, (_, i) => 'l' + i).join('\n')
    const b = a.replace('l2', 'L2').replace('l17', 'L17') + '\nend'
    expect(unifiedDiff(a, b, 'old', 'new')).toBe(
      [
        '--- old',
        '+++ new',
        '@@ -1,6 +1,6 @@',
        ' l0',
        ' l1',
        '-l2',
        '+L2',
        ' l3',
        ' l4',
        ' l5',
        '@@ -15,6 +15,7 @@',
        ' l14',
        ' l15',
        ' l16',
        '-l17',
        '+L17',
        ' l18',
        ' l19',
        '+end',
      ].join('\n'),
    )
  })
  test('nearby changes share a hunk; additions to empty text start at line 0', () => {
    expect(unifiedDiff('a\nb\nc', 'A\nb\nC')).toBe('--- a\n+++ b\n@@ -1,3 +1,3 @@\n-a\n+A\n b\n-c\n+C')
    expect(unifiedDiff('', 'x')).toBe('--- a\n+++ b\n@@ -1,1 +1,1 @@\n-\n+x')
    expect(unifiedDiff('x\ny', 'y')).toBe('--- a\n+++ b\n@@ -1,2 +1,1 @@\n-x\n y')
  })
  test('gives up when too many lines differ', () => {
    const a = Array.from({ length: MAX_EDITS }, (_, i) => 'a' + i).join('\n')
    const b = Array.from({ length: MAX_EDITS }, (_, i) => 'b' + i).join('\n')
    expect(unifiedDiff(a, b)).toBeNull()
  })
})
