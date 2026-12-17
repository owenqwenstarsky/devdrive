// Pure accept/reject/list helpers for tracked changes (document JSON, no editor).
import { describe, expect, it } from 'vitest'
import type { RichMark, RichNode } from '../model/richtext'
import {
  acceptAllSuggestions,
  hasSuggestions,
  listSuggestions,
  normalizeInline,
  rejectAllSuggestions,
  stripSuggestions,
} from './suggestionsCore'

const m = (type: string, id: string, extra: Record<string, unknown> = {}): RichMark => ({
  type,
  attrs: { id, author: 'u1', ...extra },
})
const t = (text: string, marks?: RichMark[]): RichNode => ({
  type: 'text',
  text,
  ...(marks ? { marks } : {}),
})
const para = (content: RichNode[] = [], attrs?: Record<string, unknown>): RichNode => ({
  type: 'paragraph',
  ...(attrs ? { attrs } : {}),
  ...(content.length ? { content } : {}),
})
const doc = (...content: RichNode[]): RichNode => ({ type: 'doc', content })
const ins = (id: string) => ({ type: 'insertion', id, author: 'u1' })

describe('normalizeInline', () => {
  it('drops empty text, merges equal marks and removes empty mark lists', () => {
    expect(
      normalizeInline([
        t(''),
        { type: 'text', text: 'a', marks: [] },
        t('b'),
        t('c', [{ type: 'bold' }]),
        t('d', [{ type: 'bold' }]),
        { type: 'hardBreak', marks: [] },
        { type: 'mention', marks: [{ type: 'bold' }] },
      ]),
    ).toEqual([
      t('ab'),
      t('cd', [{ type: 'bold' }]),
      { type: 'hardBreak' },
      { type: 'mention', marks: [{ type: 'bold' }] },
    ])
  })
})

describe('inline suggestions', () => {
  const sample = doc(
    para([
      t('keep '),
      t('new', [m('insertion', 'i1')]),
      t('old', [m('deletion', 'd1')]),
      t('fmt', [
        { type: 'italic' },
        m('formatChange', 'f1', { previous: [{ type: 'bold' }, m('insertion', 'x')] }),
      ]),
      t('both', [m('insertion', 'i2'), m('formatChange', 'f2', { previous: 'not a list' })]),
    ]),
  )

  it('accepts everything', () => {
    expect(acceptAllSuggestions(sample)).toEqual(
      doc(para([t('keep new'), t('fmt', [{ type: 'italic' }]), t('both')])),
    )
    expect(stripSuggestions(sample)).toEqual(acceptAllSuggestions(sample))
  })

  it('rejects everything, restoring previous marks without suggestion marks', () => {
    expect(rejectAllSuggestions(sample)).toEqual(
      doc(para([t('keep old'), t('fmt', [{ type: 'bold' }])])),
    )
  })

  it('decides only the given IDs and leaves the rest untouched', () => {
    const out = rejectAllSuggestions(sample, new Set(['d1', 'f2']))
    const inline = out.content![0].content!
    expect(inline).toEqual([
      t('keep '),
      t('new', [m('insertion', 'i1')]),
      t('old'),
      t('fmt', [
        { type: 'italic' },
        m('formatChange', 'f1', { previous: [{ type: 'bold' }, m('insertion', 'x')] }),
      ]),
      // Rejecting the format change keeps the still-pending insertion mark.
      t('both', [m('insertion', 'i2')]),
    ])
    const accepted = acceptAllSuggestions(sample, new Set(['i1', 'd1']))
    expect(accepted.content![0].content![0]).toEqual(t('keep new'))
  })
})

describe('block suggestions', () => {
  it('rejects block format changes to the previous type, keeping the ID', () => {
    const d = doc(
      {
        type: 'heading',
        attrs: {
          level: 1,
          id: 'b1',
          suggestion: {
            ...ins('f1'),
            type: 'formatChange',
            previous: { type: 'paragraph', attrs: { id: 'old' } },
          },
        },
        content: [t('A')],
      },
      {
        type: 'heading',
        attrs: {
          level: 2,
          suggestion: {
            type: 'formatChange',
            id: 'f2',
            previous: { type: 'paragraph', attrs: { id: 'prev' } },
          },
        },
        content: [t('B')],
      },
      {
        type: 'heading',
        attrs: {
          level: 3,
          suggestion: { type: 'formatChange', id: 'f3', previous: { type: 'paragraph' } },
        },
        content: [t('C')],
      },
      // No previous recorded: stays as it is, without the suggestion.
      {
        type: 'heading',
        attrs: { level: 4, id: 'b4', suggestion: { type: 'formatChange', id: 'f4' } },
        content: [t('D')],
      },
    )
    const out = rejectAllSuggestions(d).content!
    expect(out[0]).toEqual({
      type: 'paragraph',
      attrs: { id: 'b1', suggestion: null },
      content: [t('A')],
    })
    expect(out[1].attrs).toEqual({ id: 'prev', suggestion: null })
    expect(out[2].attrs).toEqual({ id: null, suggestion: null })
    expect(out[3]).toEqual({
      type: 'heading',
      attrs: { level: 4, id: 'b4', suggestion: null },
      content: [t('D')],
    })
    expect(acceptAllSuggestions(d).content![0]).toMatchObject({
      type: 'heading',
      attrs: { suggestion: null },
    })
  })

  it('merges rejected inserted textblocks back into the previous textblock', () => {
    const d = doc(
      para([t('Hello ')]),
      para([t('world', [m('insertion', 's1')]), t('!')], { suggestion: ins('s1') }),
    )
    expect(rejectAllSuggestions(d)).toEqual(doc(para([t('Hello !')])))
    expect(acceptAllSuggestions(d).content![1]).toEqual(para([t('world!')], { suggestion: null }))
  })

  it('keeps old text of an inserted block at the start and drops added blocks without text', () => {
    const d = doc(
      para([t('first')], { suggestion: ins('s1') }),
      { type: 'table', attrs: { suggestion: ins('s2') }, content: [] },
      { type: 'horizontalRule', attrs: { suggestion: ins('s3') } },
      para([], { suggestion: ins('s4') }),
    )
    const out = rejectAllSuggestions(d)
    // The first block has no previous block: its text survives; the rule and empty table go.
    expect(out.content!.map((n) => n.type)).toEqual(['paragraph'])
    expect(out.content![0]).toEqual(para([t('first')], { suggestion: null }))
  })

  it('merges an inserted list item into the previous item, joining their paragraphs', () => {
    const item = (texts: string[], attrs?: Record<string, unknown>): RichNode => ({
      type: 'listItem',
      ...(attrs ? { attrs } : {}),
      content: texts.map((x) => para([t(x)])),
    })
    const d = doc({
      type: 'bulletList',
      content: [item(['one']), item(['two', 'tail'], { suggestion: ins('s1') }), item(['three'])],
    })
    const items = rejectAllSuggestions(d).content![0].content!
    expect(items).toHaveLength(2)
    expect(items[0].content).toEqual([para([t('onetwo')]), para([t('tail')])])
    expect(items[1]).toEqual(item(['three']))
  })

  it('appends the first child when it cannot merge with the previous last child', () => {
    const quote = (content: RichNode[], attrs?: Record<string, unknown>): RichNode => ({
      type: 'blockquote',
      ...(attrs ? { attrs } : {}),
      content,
    })
    const img: RichNode = { type: 'image', attrs: { src: 'x' } }
    const d = doc(quote([img]), quote([para([t('more')]), para([t('rest')])], { suggestion: ins('s1') }))
    expect(rejectAllSuggestions(d).content).toEqual([quote([img, para([t('more')]), para([t('rest')])])])
    // An empty previous container takes the first child as is; an empty inserted one adds nothing.
    const empty = doc({ type: 'blockquote' }, quote([para([t('x')])], { suggestion: ins('s2') }))
    expect(rejectAllSuggestions(empty).content).toEqual([quote([para([t('x')])])])
    const none = doc(quote([para([t('x')])]), { type: 'blockquote', attrs: { suggestion: ins('s3') } })
    expect(rejectAllSuggestions(none).content).toEqual([quote([para([t('x')])])])
  })

  it('does not merge different block kinds', () => {
    const d = doc({ type: 'image', attrs: { src: 'x' } }, para([t('kept')], { suggestion: ins('s1') }))
    expect(rejectAllSuggestions(d).content!.map((n) => n.type)).toEqual(['image', 'paragraph'])
    // Inline atoms count as text worth keeping; a lone hard break does not.
    const atoms = doc(
      { type: 'image', attrs: { src: 'x' } },
      para([{ type: 'mention', attrs: { label: 'a' } }], { suggestion: ins('s2') }),
      { type: 'blockquote', attrs: { suggestion: ins('s3') }, content: [para([{ type: 'hardBreak' }])] },
    )
    expect(rejectAllSuggestions(atoms).content!.map((n) => n.type)).toEqual(['image', 'paragraph'])
  })

  it('ignores malformed block suggestion attributes', () => {
    const d = doc(
      para([t('a')], { suggestion: { type: 'insertion' } }),
      para([t('b')], { suggestion: 'x' }),
    )
    expect(rejectAllSuggestions(d)).toEqual(d)
    expect(listSuggestions(d)).toEqual([])
  })
})

describe('listSuggestions', () => {
  it('lists one entry per ID and type with text, author details and block flags', () => {
    const long = 'x'.repeat(150)
    const d = doc(
      para(
        [
          t(long, [m('insertion', 'i1', { authorName: 'Uma', time: '2026-01-01' })]),
          { type: 'hardBreak', marks: [m('insertion', 'i1')] },
          t(long, [m('insertion', 'i1')]),
          t('more', [m('insertion', 'i1')]),
          { type: 'mention', attrs: { label: 'a' }, marks: [m('deletion', 'd1')] },
          t('no id', [{ type: 'insertion', attrs: {} }]),
          t('plain'),
        ],
        { suggestion: { type: 'formatChange', id: 'f1', author: 'u2' } },
      ),
      para([t('a'), { type: 'hardBreak' }, t('b')], { suggestion: ins('b1') }),
    )
    const list = listSuggestions(d)
    expect(list.map((s) => [s.type, s.id, s.block ?? false])).toEqual([
      ['formatChange', 'f1', true],
      ['insertion', 'i1', false],
      ['deletion', 'd1', false],
      ['insertion', 'b1', true],
    ])
    expect(list[1]).toMatchObject({ author: 'u1', authorName: 'Uma', time: '2026-01-01' })
    expect(list[1].text.length).toBe(200)
    expect(list[1].text.slice(150, 151)).toBe('\n')
    expect(list[2].text).toBe('◦')
    expect(list[3].text).toBe('a\nb')
    expect(list[0].text.length).toBe(200)
    expect(hasSuggestions(d)).toBe(true)
    expect(hasSuggestions(doc(para([t('none')])))).toBe(false)
    expect(hasSuggestions({ type: 'doc' })).toBe(false)
  })
})
