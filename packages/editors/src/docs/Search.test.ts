// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createFindAdapter, findMatches, SearchHighlight } from './Search'
import { doc, makeEditor, p, h } from './testing'

const opts = { caseSensitive: false, wholeWord: false }
describe('find and replace', () => {
  it('counts matches with case and whole-word options', () => {
    const e = makeEditor(doc(h(1, 'Cat facts', 'a'), p('The cat sat on the category mat. CAT!', 'b')))
    const d = e.state.doc
    expect(findMatches(d, 'cat', opts)).toHaveLength(4)
    expect(findMatches(d, 'cat', { ...opts, caseSensitive: true })).toHaveLength(2)
    expect(findMatches(d, 'cat', { ...opts, wholeWord: true })).toHaveLength(3)
    expect(findMatches(d, 'cat', { caseSensitive: true, wholeWord: true })).toHaveLength(1)
    expect(findMatches(d, 'c.t', opts)).toHaveLength(0)
    expect(findMatches(d, 'c.t', { ...opts, regex: true })).toHaveLength(4)
    expect(findMatches(d, '(', { ...opts, regex: true })).toHaveLength(0)
    expect(findMatches(d, 'facts\nThe', opts)).toHaveLength(0)
    const m = findMatches(d, 'sat', opts)[0]
    expect(d.textBetween(m.from, m.to)).toBe('sat')
  })

  it('replaces one match, and all matches as a single undo step', () => {
    const e = makeEditor(doc(p('one two one', 'a'), p('one', 'b')), [SearchHighlight])
    const find = createFindAdapter(e, () => true)
    expect(find.search('one', opts)).toBe(3)
    expect(find.current()).toBe(0)
    find.replace!('1')
    expect(e.state.doc.textContent).toBe('1 two oneone')
    expect(find.search('one', { ...opts, wholeWord: true })).toBe(2)
    expect(find.replaceAll!('uno')).toBe(2)
    expect(e.state.doc.textContent).toBe('1 two unouno')
    e.commands.undo()
    expect(e.state.doc.textContent).toBe('1 two oneone')
  })

  it('moves between matches and expands regex groups', () => {
    const e = makeEditor(doc(p('a1 b2 c3', 'a')), [SearchHighlight])
    const find = createFindAdapter(e, () => true)
    expect(find.search('([a-c])(\\d)', { ...opts, regex: true })).toBe(3)
    find.next()
    expect(find.current()).toBe(1)
    find.previous()
    find.previous()
    expect(find.current()).toBe(2)
    find.replaceAll!('$2$1')
    expect(e.state.doc.textContent).toBe('1a 2b 3c')
    find.clear()
    expect(find.current()).toBe(-1)
  })
})
