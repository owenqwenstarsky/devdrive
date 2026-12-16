// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { TextSelection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'
import { richTextIssues, type RichNode } from '../model/richtext'
import { acceptAllSuggestions, listSuggestions, rejectAllSuggestions } from './suggestionsCore'
import { Suggestions, decideSuggestions, setSuggesting } from './Suggestions'
import { doc, makeEditor, p, h } from './testing'

const user = { id: 'u1', name: 'Uma' }
function setup(content: RichNode, forced = false) {
  const e = makeEditor(content, [Suggestions.configure({ user, enabled: true, forced })])
  return { e, original: e.getJSON() as RichNode }
}
function select(e: Editor, from: number, to = from) {
  e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, from, to)))
}
function type(e: Editor, text: string) {
  e.view.dispatch(e.state.tr.insertText(text))
}
function backspace(e: Editor) {
  const { from } = e.state.selection
  e.view.dispatch(e.state.tr.delete(from - 1, from))
}
function json(e: Editor) {
  return e.getJSON() as RichNode
}
function pmDecide(e: Editor, decision: 'accept' | 'reject', ids: Set<string> | null = null) {
  const tr = decideSuggestions(e.state, ids, decision)
  if (tr) e.view.dispatch(tr)
  return json(e)
}

describe('suggestion mode', () => {
  it('marks typed text as an insertion and round-trips through reject', () => {
    const { e, original } = setup(doc(p('Hello world', 'b1')))
    select(e, 6)
    type(e, ' big')
    const out = json(e)
    expect(richTextIssues(out)).toEqual([])
    expect(e.state.doc.textContent).toBe('Hello big world')
    const list = listSuggestions(out)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ type: 'insertion', author: 'u1', text: ' big', authorName: 'Uma' })
    expect(rejectAllSuggestions(out)).toEqual(original)
    expect(acceptAllSuggestions(out).content![0].content).toEqual([
      { type: 'text', text: 'Hello big world' },
    ])
  })

  it('groups consecutive typing into one suggestion', () => {
    const { e } = setup(doc(p('Hello', 'b1')))
    select(e, 6)
    type(e, ' a')
    type(e, 'b')
    type(e, 'c')
    expect(listSuggestions(json(e))).toHaveLength(1)
  })

  it('keeps deleted text with a deletion mark and moves the caret left on backspace', () => {
    const { e, original } = setup(doc(p('Hello world', 'b1')))
    select(e, 12)
    backspace(e)
    backspace(e)
    expect(e.state.doc.textContent).toBe('Hello world')
    expect(e.state.selection.from).toBe(10)
    const out = json(e)
    expect(listSuggestions(out)).toMatchObject([{ type: 'deletion', text: 'ld' }])
    expect(rejectAllSuggestions(out)).toEqual(original)
    expect(e.state.doc.textContent).toBe('Hello world')
    expect(acceptAllSuggestions(out).content![0].content).toEqual([{ type: 'text', text: 'Hello wor' }])
  })

  it('really removes the author’s own suggested text', () => {
    const { e, original } = setup(doc(p('Hi', 'b1')))
    select(e, 3)
    type(e, 'xyz')
    backspace(e)
    expect(e.state.doc.textContent).toBe('Hixy')
    expect(listSuggestions(json(e))).toMatchObject([{ type: 'insertion', text: 'xy' }])
    expect(rejectAllSuggestions(json(e))).toEqual(original)
  })

  it('tracks replacing a selection as insertion plus deletion with one ID', () => {
    const { e, original } = setup(doc(p('The cat sat', 'b1')))
    select(e, 5, 8)
    type(e, 'dog')
    expect(e.state.doc.textContent).toBe('The dogcat sat')
    const list = listSuggestions(json(e))
    expect(list.map((s) => s.type).sort()).toEqual(['deletion', 'insertion'])
    expect(new Set(list.map((s) => s.id)).size).toBe(1)
    expect(rejectAllSuggestions(json(e))).toEqual(original)
    const accepted = acceptAllSuggestions(json(e))
    expect(accepted.content![0].content).toEqual([{ type: 'text', text: 'The dog sat' }])
  })

  it('tracks formatting as a format change that reverts on reject', () => {
    const { e, original } = setup(doc(p('Make this bold', 'b1')))
    select(e, 6, 10)
    e.commands.toggleBold()
    const out = json(e)
    expect(listSuggestions(out)).toMatchObject([{ type: 'formatChange', text: 'this' }])
    expect(rejectAllSuggestions(out)).toEqual(original)
    const accepted = acceptAllSuggestions(out)
    expect(accepted.content![0].content![1]).toEqual({
      type: 'text',
      text: 'this',
      marks: [{ type: 'bold' }],
    })
    // Undoing the formatting by hand removes the suggestion.
    select(e, 6, 10)
    e.commands.toggleBold()
    expect(listSuggestions(json(e))).toEqual([])
  })

  it('tracks a paragraph split as a block insertion that merges back on reject', () => {
    const { e, original } = setup(doc(p('First second', 'b1')))
    select(e, 7)
    e.commands.splitBlock()
    type(e, 'new ')
    const out = json(e)
    expect(out.content).toHaveLength(2)
    expect(richTextIssues(out)).toEqual([])
    expect(rejectAllSuggestions(out)).toEqual(original)
    const accepted = acceptAllSuggestions(out)
    expect(accepted.content).toHaveLength(2)
    expect(accepted.content![1].attrs!.suggestion).toBeNull()
  })

  it('tracks a heading change and restores the paragraph on reject', () => {
    const { e, original } = setup(doc(p('Title text', 'b1'), p('Body', 'b2')))
    const node = e.state.doc.firstChild!
    e.view.dispatch(e.state.tr.setNodeMarkup(0, e.schema.nodes.heading, { ...node.attrs, level: 2 }))
    const out = json(e)
    expect(out.content![0].type).toBe('heading')
    expect(listSuggestions(out)).toMatchObject([{ type: 'formatChange', block: true }])
    expect(rejectAllSuggestions(out)).toEqual(original)
  })

  it('accept and reject in the editor match the pure functions', () => {
    const cases: ((e: Editor) => void)[] = [
      (e) => {
        select(e, 3)
        type(e, 'XY')
      },
      (e) => {
        select(e, 3, 6)
        type(e, 'q')
        select(e, 10)
        e.commands.splitBlock()
        type(e, 'tail')
      },
      (e) => {
        select(e, 2, 8)
        e.commands.toggleItalic()
        select(e, 14)
        backspace(e)
      },
    ]
    for (const edit of cases)
      for (const decision of ['accept', 'reject'] as const) {
        const { e } = setup(doc(p('abcdefghijkl', 'b1'), h(2, 'Heading', 'b2'), p('tail text', 'b3')))
        edit(e)
        const before = json(e)
        const expected =
          decision === 'accept' ? acceptAllSuggestions(before) : rejectAllSuggestions(before)
        e.view.dispatch(setSuggesting(e.state, false))
        expect(pmDecide(e, decision)).toEqual(expected)
        e.destroy()
      }
  })

  it('accepts a single suggestion by ID', () => {
    const { e } = setup(doc(p('one two', 'b1')))
    select(e, 4)
    type(e, '!')
    select(e, 9)
    type(e, '?')
    const ids = listSuggestions(json(e)).map((s) => s.id)
    expect(ids).toHaveLength(2)
    const out = pmDecide(e, 'reject', new Set([ids[0]]))
    expect(e.state.doc.textContent).toBe('one two?')
    expect(listSuggestions(out)).toHaveLength(1)
  })

  it('blocks untrackable structural edits in forced (commenter) mode', () => {
    const { e } = setup(doc(p('Item', 'b1')), true)
    e.commands.toggleBulletList()
    expect(json(e).content![0].type).toBe('paragraph')
    select(e, 5)
    type(e, 's')
    expect(listSuggestions(json(e))).toHaveLength(1)
  })

  it('undo removes a suggestion in one step', () => {
    const { e, original } = setup(doc(p('Hello', 'b1')))
    select(e, 6)
    type(e, '!')
    e.commands.undo()
    expect(json(e)).toEqual(original)
  })
})
