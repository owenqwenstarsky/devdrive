// @vitest-environment jsdom
// Suggestion mode edge cases: IME composition, deleting across suggested blocks, repeated format
// changes, block attribute changes, forced (commenter) mode filtering, accept/reject of block
// suggestions and the review panel grouping.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/core'
import type { RichNode } from '../model/richtext'
import { listSuggestions } from './suggestionsCore'
import {
  SKIP_TRACKING,
  Suggestions,
  decideSuggestions,
  findSuggestions,
  setSuggesting,
  suggesting,
  suggestionGroups,
  suggestKey,
} from './Suggestions'
import { doc, h, makeEditor, p } from './testing'

const user = { id: 'u1', name: 'Uma' }
const editors: Editor[] = []
afterEach(() => {
  while (editors.length) editors.pop()!.destroy()
  vi.useRealTimers()
})
function setup(content: RichNode, opts: { enabled?: boolean; forced?: boolean } = {}) {
  const e = makeEditor(content, [
    Suggestions.configure({ user, enabled: opts.enabled ?? true, forced: !!opts.forced }),
  ])
  editors.push(e)
  return e
}
const select = (e: Editor, from: number, to = from) =>
  e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, from, to)))
const json = (e: Editor) => e.getJSON() as RichNode
const kinds = (e: Editor) =>
  findSuggestions(e.state.doc).map((f) => [f.kind, f.type, e.state.doc.textBetween(f.from, f.to)])
function decide(e: Editor, decision: 'accept' | 'reject', ids: Set<string> | null = null) {
  const tr = decideSuggestions(e.state, ids, decision)
  if (tr) e.view.dispatch(tr)
  return tr
}
const mark = (type: string, id: string, extra: Record<string, unknown> = {}) => ({
  type,
  attrs: { id, author: 'u2', authorName: 'Bo', time: '2026-01-01T00:00:00Z', ...extra },
})

describe('mode state', () => {
  it('turns suggestion mode on and off and keeps it on while forced', () => {
    const e = setup(doc(p('x')), { enabled: false })
    expect(suggesting(e.state)).toBe(false)
    e.view.dispatch(setSuggesting(e.state, true))
    expect(suggesting(e.state)).toBe(true)
    e.view.dispatch(setSuggesting(e.state, false, true))
    expect(suggesting(e.state)).toBe(true) // forced wins
    expect(suggestKey.getState(e.state)?.forced).toBe(true)
    e.view.dispatch(setSuggesting(e.state, false, false))
    expect(suggesting(e.state)).toBe(false)
    // While off, edits are not tracked.
    e.view.dispatch(e.state.tr.insertText('y', 1))
    expect(findSuggestions(e.state.doc)).toEqual([])
  })
})

describe('IME composition', () => {
  it('marks composed text once the composition ends, keeping its range through other changes', () => {
    vi.useFakeTimers()
    const e = setup(doc(p('Hello', 'b1')))
    select(e, 6)
    e.view.dispatch(e.state.tr.insertText('ab').setMeta('composition', 1))
    e.view.dispatch(e.state.tr.insertText('c').setMeta('composition', 1))
    // Nothing marked yet; the range is pending.
    expect(findSuggestions(e.state.doc)).toEqual([])
    expect(suggestKey.getState(e.state)!.pending.length).toBeGreaterThan(0)
    // An untracked change before it (a remote edit) moves the pending range.
    e.view.dispatch(e.state.tr.insertText('>', 1).setMeta(SKIP_TRACKING, true))
    expect(e.state.doc.textContent).toBe('>Helloabc')
    // compositionend: marked on the next tick.
    e.view.dom.dispatchEvent(new Event('compositionend'))
    vi.runAllTimers()
    expect(kinds(e)).toEqual([['mark', 'insertion', 'abc']])
    expect(suggestKey.getState(e.state)!.pending).toEqual([])
    // A second compositionend with nothing pending does nothing.
    const before = e.state
    e.view.dom.dispatchEvent(new Event('compositionend'))
    vi.runAllTimers()
    expect(e.state).toBe(before)
  })

  it('flushes pending composition text on the next ordinary edit, and skips a destroyed view', () => {
    vi.useFakeTimers()
    const e = setup(doc(p('Hi', 'b1')))
    select(e, 3)
    e.view.dispatch(e.state.tr.insertText('xy').setMeta('composition', 1))
    e.view.dispatch(e.state.tr.insertText('!', 1))
    expect(
      kinds(e)
        .map((k) => k[2])
        .sort(),
    ).toEqual(['!', 'xy'])
    e.view.dom.dispatchEvent(new Event('compositionend'))
    e.destroy()
    expect(() => vi.runAllTimers()).not.toThrow()
  })

  it('drops a pending range that was deleted before the composition ended', () => {
    vi.useFakeTimers()
    const e = setup(doc(p('Hi', 'b1')))
    select(e, 3)
    e.view.dispatch(e.state.tr.insertText('xy').setMeta('composition', 1))
    // Remove the composed text without tracking: the pending range collapses.
    e.view.dispatch(e.state.tr.delete(3, 5).setMeta(SKIP_TRACKING, true))
    e.view.dispatch(e.state.tr.setMeta(suggestKey, { flush: true }))
    expect(findSuggestions(e.state.doc)).toEqual([])
    expect(e.state.doc.textContent).toBe('Hi')
  })
})

describe('deletions', () => {
  it('keeps text that is already suggested for deletion as it is', () => {
    const e = setup(doc(p('abcd', 'b1')))
    e.view.dispatch(e.state.tr.delete(2, 3)) // "b"
    const first = findSuggestions(e.state.doc)[0]
    // Delete "bc" (b already deleted): b keeps its mark, c is added with the same author.
    e.view.dispatch(e.state.tr.delete(2, 4))
    const found = findSuggestions(e.state.doc)
    expect(e.state.doc.textContent).toBe('abcd')
    expect(found.every((f) => f.type === 'deletion')).toBe(true)
    expect(found[0].id).toBe(first.id)
    expect(e.state.doc.textBetween(found[0].from, found.at(-1)!.to)).toBe('bc')
  })

  it('removes the author’s own inserted blocks and keeps older text inside them as deleted', () => {
    const e = setup(doc(p('Hello world', 'b1')))
    // Split after "Hello " (the new block holds "world", which predates the suggestion).
    e.view.dispatch(e.state.tr.split(7))
    expect(e.state.doc.childCount).toBe(2)
    expect(e.state.doc.child(1).attrs.suggestion).toMatchObject({ type: 'insertion', author: 'u1' })
    // Delete from inside the first block across the boundary into the inserted block.
    const end = e.state.doc.content.size - 1
    e.view.dispatch(e.state.tr.delete(4, end))
    expect(e.state.doc.textContent).toBe('Hello world')
    const deleted = findSuggestions(e.state.doc).filter((f) => f.type === 'deletion')
    expect(deleted.map((f) => e.state.doc.textBetween(f.from, f.to)).join('')).toBe('lo world')
  })

  it('drops an own inserted block that only held own inserted text', () => {
    const e = setup(doc(p('Hello', 'b1')))
    select(e, 6)
    e.view.dispatch(e.state.tr.split(6))
    e.view.dispatch(e.state.tr.insertText('new'))
    expect(e.state.doc.childCount).toBe(2)
    // Delete from inside "Hello" through the inserted block.
    e.view.dispatch(e.state.tr.delete(4, e.state.doc.content.size - 1))
    expect(e.state.doc.textContent).toBe('Hello')
    expect(json(e).content!.length).toBe(1)
    expect(kinds(e)).toEqual([['mark', 'deletion', 'lo']])
  })
})

describe('deleting own suggestions across blocks', () => {
  it('really removes own inserted text spanning into an own inserted block', () => {
    const e = setup(doc(p('Hello', 'b1')))
    select(e, 6)
    e.view.dispatch(e.state.tr.insertText(' a'))
    e.view.dispatch(e.state.tr.split(e.state.selection.from))
    e.view.dispatch(e.state.tr.insertText('b'))
    expect(e.state.doc.childCount).toBe(2)
    // From inside " a" to the end of "b": everything removed belongs to this author.
    e.view.dispatch(e.state.tr.delete(7, e.state.doc.content.size - 1))
    expect(e.state.doc.textContent).toBe('Hello ')
    expect(findSuggestions(e.state.doc).every((f) => f.type === 'insertion')).toBe(true)
  })

  it('keeps an original block boundary while removing own text on both sides of it', () => {
    const e = setup(doc(p('One', 'b1'), p('Two', 'b2')))
    select(e, 4)
    e.view.dispatch(e.state.tr.insertText('x'))
    select(e, 7)
    e.view.dispatch(e.state.tr.insertText('y'))
    // Own text on both sides, but the boundary between the original blocks is not own.
    e.view.dispatch(e.state.tr.delete(4, 8))
    expect(e.state.doc.childCount).toBe(2)
    expect([e.state.doc.child(0).textContent, e.state.doc.child(1).textContent]).toEqual(['One', 'Two'])
    expect(findSuggestions(e.state.doc)).toEqual([])
  })

  it('does not mark deletions inside text that is still being composed', () => {
    const e = setup(doc(p('Hi', 'b1')))
    select(e, 3)
    e.view.dispatch(e.state.tr.insertText('abc').setMeta('composition', 1))
    e.view.dispatch(e.state.tr.delete(4, 5).setMeta('composition', 1))
    expect(e.state.doc.textContent).toBe('Hiac')
    expect(findSuggestions(e.state.doc)).toEqual([])
  })
})

describe('format changes', () => {
  it('reuses the same suggestion when formatting changes again and removes it when reverted', () => {
    const e = setup(doc(p('Hello', 'b1')))
    select(e, 1, 6)
    e.commands.toggleBold()
    const first = findSuggestions(e.state.doc)[0]
    expect(first.type).toBe('formatChange')
    e.commands.toggleItalic()
    const again = findSuggestions(e.state.doc)
    expect(again).toHaveLength(1)
    expect(again[0].id).toBe(first.id)
    expect(again[0].mark!.attrs.previous).toEqual([])
    // Back to the original formatting: no suggestion left.
    e.commands.toggleItalic()
    e.commands.toggleBold()
    expect(findSuggestions(e.state.doc)).toEqual([])
  })

  it('does not track formatting on the author’s own inserted text, or suggestion marks themselves', () => {
    const e = setup(doc(p('Hi', 'b1')))
    select(e, 3)
    e.view.dispatch(e.state.tr.insertText('new'))
    select(e, 3, 6)
    e.commands.toggleBold()
    expect(kinds(e)).toEqual([['mark', 'insertion', 'new']])
    // Adding a suggestion mark directly is not itself a format change.
    e.view.dispatch(e.state.tr.addMark(1, 3, e.schema.marks.deletion.create({ id: 'x', author: 'u2' })))
    expect(kinds(e).map((k) => k[1])).toEqual(['deletion', 'insertion'])
  })

  it('tracks block attribute changes and clears the suggestion when reverted', () => {
    const e = setup(doc(p('Hello', 'b1')))
    e.view.dispatch(e.state.tr.setNodeAttribute(0, 'textAlign', 'center'))
    expect(e.state.doc.child(0).attrs.suggestion).toMatchObject({
      type: 'formatChange',
      previous: { type: 'paragraph', attrs: { textAlign: null } },
    })
    e.view.dispatch(e.state.tr.setNodeAttribute(0, 'textAlign', null))
    expect(e.state.doc.child(0).attrs.suggestion).toBeNull()
  })

  it('leaves inserted blocks alone when their attributes change', () => {
    const e = setup(doc(p('Hello', 'b1')))
    e.view.dispatch(e.state.tr.split(6))
    e.view.dispatch(e.state.tr.setNodeAttribute(7, 'textAlign', 'right'))
    expect(e.state.doc.child(1).attrs.suggestion.type).toBe('insertion')
  })
})

describe('forced (commenter) mode', () => {
  it('allows textblock retyping and attribute changes but blocks other structural edits', () => {
    const e = setup(doc(p('Hello', 'b1'), { type: 'image', attrs: { src: 'https://x/a.png' } }), {
      forced: true,
    })
    // Paragraph → heading (ReplaceAroundStep in place) is allowed and tracked.
    select(e, 2)
    e.commands.setNode('heading', { level: 1 })
    expect(e.state.doc.child(0).type.name).toBe('heading')
    // Alignment (AttrStep on a textblock) is allowed.
    e.view.dispatch(e.state.tr.setNodeAttribute(0, 'textAlign', 'center'))
    expect(e.state.doc.child(0).attrs.textAlign).toBe('center')
    // Image attributes cannot be tracked: refused.
    const imgPos = e.state.doc.child(0).nodeSize
    e.view.dispatch(e.state.tr.setNodeAttribute(imgPos, 'width', 50))
    expect(e.state.doc.child(1).attrs.width).toBeNull()
    // Wrapping in a blockquote (ReplaceAroundStep that is not a retype) is refused.
    select(e, 2)
    e.commands.setBlockquote()
    expect(e.state.doc.child(0).type.name).toBe('heading')
    // Untracked transactions pass the filter.
    e.view.dispatch(e.state.tr.setNodeAttribute(imgPos, 'width', 60).setMeta(SKIP_TRACKING, true))
    expect(e.state.doc.child(1).attrs.width).toBe(60)
    e.view.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, imgPos)))
  })
})

describe('accept and reject', () => {
  it('returns null when nothing matches', () => {
    const e = setup(doc(p('x')))
    expect(decideSuggestions(e.state, null, 'accept')).toBeNull()
    e.view.dispatch(e.state.tr.insertText('y', 2))
    expect(decideSuggestions(e.state, new Set(['nope']), 'reject')).toBeNull()
  })

  it('restores the previous marks on reject, skipping unknown mark types', () => {
    const e = setup(
      doc({
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'bold',
            marks: [
              { type: 'italic' },
              mark('formatChange', 's1', { previous: [{ type: 'bold' }, { type: 'nope' }] }),
            ],
          },
        ],
      }),
      { enabled: false },
    )
    decide(e, 'reject')
    expect(json(e).content![0].content).toEqual([
      { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
    ])
  })

  it('merges adjacent ranges of the same mark and accepts deletions', () => {
    const e = setup(
      doc({
        type: 'paragraph',
        content: [
          { type: 'text', text: 'ab', marks: [mark('deletion', 's1')] },
          { type: 'text', text: 'cd', marks: [{ type: 'bold' }, mark('deletion', 's1')] },
          { type: 'text', text: 'ef' },
        ],
      }),
      { enabled: false },
    )
    expect(findSuggestions(e.state.doc)).toHaveLength(1)
    decide(e, 'accept')
    expect(e.state.doc.textContent).toBe('ef')
  })

  it('rejects block format changes, falling back to the current type when the previous is unknown', () => {
    const e = setup(
      doc(
        {
          type: 'heading',
          attrs: {
            level: 2,
            id: 'bh00000001',
            suggestion: {
              type: 'formatChange',
              id: 's1',
              author: 'u2',
              previous: { type: 'paragraph', attrs: { textAlign: 'center' } },
            },
          },
          content: [{ type: 'text', text: 'A' }],
        },
        {
          type: 'paragraph',
          attrs: {
            id: 'bp00000001',
            textAlign: 'right',
            suggestion: {
              type: 'formatChange',
              id: 's2',
              author: 'u2',
              previous: { type: 'gone', attrs: {} },
            },
          },
          content: [{ type: 'text', text: 'B' }],
        },
        {
          type: 'paragraph',
          attrs: { id: 'bp00000002', suggestion: { type: 'deletion', id: 's3', author: 'u2' } },
          content: [{ type: 'text', text: 'C' }],
        },
      ),
      { enabled: false },
    )
    decide(e, 'reject')
    const [a, b, c] = json(e).content!
    expect(a).toMatchObject({
      type: 'paragraph',
      attrs: { id: 'bh00000001', textAlign: 'center', suggestion: null },
    })
    expect(b).toMatchObject({
      type: 'paragraph',
      attrs: { id: 'bp00000001', textAlign: null, suggestion: null },
    })
    expect(c.attrs?.suggestion).toBeNull()
  })

  it('rejecting inserted blocks joins them back or removes empty ones', () => {
    const ins = (id: string) => ({ type: 'insertion', id, author: 'u2' })
    const e = setup(
      doc(
        { type: 'paragraph', attrs: { id: 'bp00000000', suggestion: ins('s0') } },
        p('Keep', 'bp00000001'),
        {
          type: 'bulletList',
          attrs: { id: 'bl00000001' },
          content: [
            { type: 'listItem', content: [p('one', 'bp00000002')] },
            { type: 'listItem', attrs: { suggestion: ins('s1') }, content: [p('two', 'bp00000003')] },
          ],
        },
      ),
      { enabled: false },
    )
    decide(e, 'reject')
    const out = json(e)
    // The empty inserted paragraph at the start is gone; the inserted list item merged into the first.
    expect(out.content!.map((n) => n.type)).toEqual(['paragraph', 'bulletList'])
    expect(out.content![1].content).toHaveLength(1)
    expect(e.state.doc.child(1).textContent).toBe('onetwo')
  })

  it('accepting inserted blocks keeps them and clears the suggestion', () => {
    const e = setup(doc(p('A', 'b1')))
    e.view.dispatch(e.state.tr.split(2))
    decide(e, 'accept')
    expect(e.state.doc.childCount).toBe(2)
    expect(findSuggestions(e.state.doc)).toEqual([])
  })
})

describe('suggestionGroups', () => {
  it('groups insertions, deletions, format and block changes by ID with their text', () => {
    const e = setup(
      doc(
        {
          type: 'paragraph',
          attrs: { id: 'bp00000001', suggestion: { type: 'insertion', id: 'sb', author: 'u3' } },
          content: [
            { type: 'text', text: 'new', marks: [mark('insertion', 's1')] },
            { type: 'text', text: 'old', marks: [mark('deletion', 's1')] },
            {
              type: 'text',
              text: 'fmt',
              marks: [{ type: 'bold' }, mark('formatChange', 's2', { previous: [] })],
            },
          ],
        },
        h(2, 'Head', 'bh00000001'),
      ),
      { enabled: false },
    )
    e.view.dispatch(
      e.state.tr
        .setNodeAttribute(e.state.doc.child(0).nodeSize, 'suggestion', {
          type: 'formatChange',
          id: 'sf',
          previous: { type: 'paragraph', attrs: {} },
        })
        .setMeta(SKIP_TRACKING, true),
    )
    const groups = suggestionGroups(e.state.doc)
    expect(groups.map((g) => [g.id, g.authorName, g.inserted, g.deleted, g.format, g.block])).toEqual([
      ['sb', 'u3', '¶', '', false, true],
      ['s1', 'Bo', 'new', 'old', false, false],
      ['s2', 'Bo', '', '', true, false],
      ['sf', 'Someone', '', '', true, true],
    ])
    expect(listSuggestions(json(e)).length).toBeGreaterThan(0)
  })
})
