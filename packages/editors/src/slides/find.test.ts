// Find and replace across slide text (matches may span runs), table cells and speaker notes.
import { describe, expect, test } from 'vitest'
import { blankSlides } from '../model/defaults'
import { applyOps } from '../model/ops'
import type { Paragraph, SlideObject, SlidesFile } from '../model/v2'
import { findMatches, queryRegex, replaceInParagraph, replaceMatches } from './find'

const opts = { caseSensitive: false, wholeWord: false, regex: false }
const text = (id: string, paragraphs: Paragraph[]): SlideObject => ({
  id,
  type: 'text',
  x: 0,
  y: 0,
  w: 10,
  h: 10,
  rotation: 0,
  text: { paragraphs, autoHeight: false, valign: 'top' },
})
const table = (id: string, rows: string[][]): SlideObject => ({
  id,
  type: 'table',
  x: 0,
  y: 0,
  w: 10,
  h: 10,
  rotation: 0,
  table: { rows, header: true },
})
function deck(): SlidesFile {
  return {
    ...blankSlides(),
    slides: [
      {
        id: 's1',
        objects: [
          text('t', [
            { runs: [{ text: 'Cat', bold: true }, { text: 'alog cat' }] },
            { runs: [{ text: 'no match' }] },
          ]),
          table('tb', [
            ['cat', 'dog'],
            ['', 'Concat'],
          ]),
          text('quiet', [{ runs: [{ text: 'nothing here' }] }]),
        ],
        notes: 'cat notes',
        animations: [],
      },
      {
        id: 's2',
        objects: [{ id: 'sh', type: 'shape', x: 0, y: 0, w: 1, h: 1, rotation: 0 }],
        notes: '',
        animations: [],
      },
    ],
  }
}
const allText = (f: SlidesFile) =>
  f.slides[0].objects[0].text!.paragraphs.map((p) => p.runs.map((r) => r.text).join(''))

describe('queryRegex', () => {
  test('escapes literal queries, honours case, whole words and regex mode', () => {
    expect(queryRegex('', opts)).toBeNull()
    expect(queryRegex('a.b', opts)!.test('axb')).toBe(false)
    expect(queryRegex('a.b', { ...opts, regex: true })!.test('axb')).toBe(true)
    expect(queryRegex('(', { ...opts, regex: true })).toBeNull()
    expect(queryRegex('Ab', opts)!.flags).toBe('giu')
    expect(queryRegex('Ab', { ...opts, caseSensitive: true })!.flags).toBe('gu')
    const whole = queryRegex('cat', { ...opts, wholeWord: true })!
    expect('cat concat café_cat cat1 cat.'.match(whole)).toEqual(['cat', 'cat'])
  })
})

describe('findMatches', () => {
  test('finds matches across runs, in table cells and in notes, in deck order', () => {
    const m = findMatches(deck(), 'cat', opts)
    expect(
      m.map((x) => [x.where, x.object ?? '-', x.paragraph ?? x.cell?.join(',') ?? '-', x.start, x.text]),
    ).toEqual([
      ['text', 't', 0, 0, 'Cat'],
      ['text', 't', 0, 8, 'cat'],
      ['table', 'tb', '0,0', 0, 'cat'],
      ['table', 'tb', '1,1', 3, 'cat'],
      ['notes', '-', '-', 0, 'cat'],
    ])
    expect(findMatches(deck(), '', opts)).toEqual([])
    expect(findMatches(deck(), 'Cat', { ...opts, caseSensitive: true })).toHaveLength(1)
  })

  test('empty-width regex matches are skipped without looping', () => {
    expect(findMatches(deck(), 'x*', { ...opts, regex: true })).toEqual([])
    expect(findMatches(deck(), 'cat|^', { ...opts, regex: true }).length).toBe(5)
  })
})

describe('replaceInParagraph', () => {
  const p: Paragraph = {
    runs: [{ text: 'Hello', bold: true }, { text: ' big ' }, { text: 'world', italic: true }],
    align: 'center',
  }
  test('a match inside one run keeps its formatting', () => {
    expect(replaceInParagraph(p, 1, 3, 'EE')).toEqual({
      runs: [{ text: 'HEElo', bold: true }, { text: ' big ' }, { text: 'world', italic: true }],
      align: 'center',
    })
  })

  test('a match across runs takes the formatting of the first and removes emptied runs', () => {
    expect(replaceInParagraph(p, 3, 10, '_')).toEqual({
      runs: [
        { text: 'Hel_', bold: true },
        { text: 'world', italic: true },
      ],
      align: 'center',
    })
    expect(replaceInParagraph(p, 0, 15, '').runs).toEqual([])
  })

  test('empty-width matches insert at run boundaries or append at the end', () => {
    expect(replaceInParagraph(p, 5, 5, '!').runs[1]).toEqual({ text: '! big ' })
    expect(replaceInParagraph(p, 15, 15, '?').runs.at(-1)).toEqual({ text: '?', italic: true })
    expect(replaceInParagraph({ runs: [] }, 0, 0, 'new')).toEqual({ runs: [{ text: 'new' }] })
    expect(replaceInParagraph({ runs: [] }, 0, 0, '')).toEqual({ runs: [] })
  })
})

describe('replaceMatches', () => {
  test('replaces in text, tables and notes with one op per field, keeping offsets valid', () => {
    const f = deck()
    const ops = replaceMatches(f, findMatches(f, 'cat', opts), 'dog')
    expect(ops.map((o) => (o as { p: string[] }).p.slice(2).join('/'))).toEqual([
      'notes',
      'objects/t/text/paragraphs',
      'objects/tb/table/rows',
    ])
    const next = applyOps(f, ops).root
    expect(allText(next)).toEqual(['dogalog dog', 'no match'])
    expect(next.slides[0].objects[0].text!.paragraphs[0].runs[0]).toEqual({ text: 'dog', bold: true })
    expect(next.slides[0].objects[1].table!.rows).toEqual([
      ['dog', 'dog'],
      ['', 'Condog'],
    ])
    expect(next.slides[0].notes).toBe('dog notes')
  })

  test('stale matches (missing paragraphs or cells, wrong kinds) are ignored', () => {
    const f = deck()
    const ops = replaceMatches(
      f,
      [
        { slide: 's1', object: 't', where: 'text', paragraph: 9, start: 0, end: 1, text: 'x' },
        { slide: 's1', object: 't', where: 'text', start: 0, end: 1, text: 'x' },
        { slide: 's1', object: 'tb', where: 'table', cell: [9, 9], start: 0, end: 1, text: 'x' },
        { slide: 's1', object: 'tb', where: 'table', start: 0, end: 1, text: 'x' },
        { slide: 's1', object: 'tb', where: 'text', paragraph: 0, start: 0, end: 1, text: 'x' },
        { slide: 's1', object: 't', where: 'table', cell: [0, 0], start: 0, end: 1, text: 'x' },
        { slide: 's2', object: 'sh', where: 'text', paragraph: 0, start: 0, end: 1, text: 'x' },
      ],
      'Z',
    )
    const next = applyOps(f, ops).root
    expect(next.slides[0].objects).toEqual(f.slides[0].objects)
    expect(replaceMatches(f, [], 'Z')).toEqual([])
    // A text object whose only hits are table hits gets no text op.
    expect(
      replaceMatches(
        f,
        [{ slide: 's1', object: 't', where: 'table', cell: [0, 0], start: 0, end: 1, text: 'x' }],
        'Z',
      ),
    ).toEqual([])
  })
})
