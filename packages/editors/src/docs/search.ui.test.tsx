// @vitest-environment jsdom
// Find adapter edge cases and its registration with the shell (replace only when editable).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import type { FindAdapter } from '../shell/slots'
import {
  createFindAdapter,
  findMatches,
  replacementFor,
  SearchHighlight,
  searchState,
  useDocFind,
} from './Search'
import { render, type Rendered } from './page.test-utils'
import { doc, makeEditor, p } from './testing'

const opts = { caseSensitive: false, wholeWord: false }
let r: Rendered | null = null
let e: Editor | null = null
afterEach(async () => {
  await r?.unmount()
  r = null
  e?.destroy()
  e = null
})

describe('matching', () => {
  it('skips empty regex matches and stops at the limit', () => {
    e = makeEditor(doc(p('aa b aa', 'a')))
    // `a*` also matches the empty string between letters; only non-empty matches count.
    const m = findMatches(e.state.doc, 'a*', { ...opts, regex: true })
    expect(m.map((x) => e!.state.doc.textBetween(x.from, x.to))).toEqual(['aa', 'aa'])
    expect(findMatches(e.state.doc, 'a', opts, 3)).toHaveLength(3)
  })

  it('returns the replacement unchanged for an invalid expression', () => {
    expect(replacementFor('abc', '$1', '(', { ...opts, regex: true })).toBe('$1')
    expect(replacementFor('abc', 'x$&', 'b', { ...opts, regex: true })).toBe('axbc')
  })
})

describe('find adapter', () => {
  it('deletes on an empty replacement, wraps to the first match and keeps match state on edits', () => {
    e = makeEditor(doc(p('x one x', 'a'), p('x two', 'b')), [SearchHighlight])
    const find = createFindAdapter(e, () => true)
    // Caret at the end: the search starts from the first match after it, wrapping to the first.
    e.commands.setTextSelection(e.state.doc.content.size - 1)
    expect(find.search('x', opts)).toBe(3)
    expect(find.current()).toBe(0)
    expect(searchState(e.state)!.query).toBe('x')
    // Move to the last match and delete it: no match after it, so the first one is revealed.
    find.previous()
    expect(find.current()).toBe(2)
    find.replace!('')
    expect(e.state.doc.textContent).toBe('x one x two')
    expect(find.current()).toBe(0)
    expect(e.state.selection.from).toBe(1)
    // Typing elsewhere re-runs the search and keeps a valid current match.
    e.commands.insertContentAt(e.state.doc.content.size - 1, ' x')
    expect(searchState(e.state)!.matches).toHaveLength(3)
    // Replace all with nothing removes every match.
    expect(find.replaceAll!('')).toBe(3)
    expect(e.state.doc.textContent).toBe(' one  two ')
    // No matches now: next, previous, replace and replace all do nothing.
    find.next()
    find.previous()
    find.replace!('y')
    expect(find.replaceAll!('y')).toBe(0)
    expect(find.current()).toBe(-1)
    expect(e.state.doc.textContent).toBe(' one  two ')
  })

  it('resets the current match when edits remove it', () => {
    e = makeEditor(doc(p('ab ab', 'a')), [SearchHighlight])
    const find = createFindAdapter(e, () => true)
    find.search('ab', opts)
    find.next()
    expect(find.current()).toBe(1)
    // Delete the second match by hand: the current index falls back to the first match.
    e.view.dispatch(e.state.tr.delete(4, 6))
    expect(find.current()).toBe(0)
    e.view.dispatch(e.state.tr.delete(1, 3))
    expect(find.current()).toBe(-1)
  })

  it('does not replace when replacing is not allowed', () => {
    e = makeEditor(doc(p('cat', 'a')), [SearchHighlight])
    const find = createFindAdapter(e, () => false)
    expect(find.search('cat', opts)).toBe(1)
    find.replace!('dog')
    expect(find.replaceAll!('dog')).toBe(0)
    expect(e.state.doc.textContent).toBe('cat')
  })
})

function FindProbe({ editor, editable }: { editor: Editor | null; editable: boolean }) {
  useDocFind(editor, editable)
  return null
}

describe('useDocFind', () => {
  it('registers a find adapter, without replace when read-only, and clears it on unmount', async () => {
    e = makeEditor(doc(p('cat cat', 'a')), [SearchHighlight])
    const setFind = vi.fn<(a: FindAdapter | null) => void>()
    r = await render(<FindProbe editor={e} editable />, { slots: { setFind } })
    const editable = setFind.mock.calls.at(-1)![0]!
    expect(typeof editable.replace).toBe('function')
    expect(editable.search('cat', opts)).toBe(2)
    // The adapter only replaces while the editor itself is editable.
    e.setEditable(false)
    editable.replace!('dog')
    expect(e.state.doc.textContent).toBe('cat cat')
    e.setEditable(true)
    editable.replace!('dog')
    expect(e.state.doc.textContent).toBe('dog cat')

    await r.rerender(<FindProbe editor={e} editable={false} />)
    const readOnly = setFind.mock.calls.at(-1)![0]!
    expect(readOnly.replace).toBeUndefined()
    expect(readOnly.replaceAll).toBeUndefined()
    expect(readOnly.search('cat', opts)).toBe(1)

    await r.rerender(<FindProbe editor={null} editable />)
    expect(setFind).toHaveBeenLastCalledWith(null)
    await r.unmount()
    r = null
    expect(setFind).toHaveBeenLastCalledWith(null)
  })
})
