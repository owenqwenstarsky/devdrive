// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { deriveOutline, nestHeadings, sectionAt } from './Outline'
import { docStats, countWords, textStats } from './Statistics'
import { doc, makeEditor, p, h } from './testing'

describe('outline', () => {
  it('nests headings by level and updates from transactions', () => {
    const e = makeEditor(
      doc(
        { type: 'title', attrs: { id: 't' }, content: [{ type: 'text', text: 'Brief' }] },
        h(1, 'One', 'a'),
        p('x'),
        h(2, 'One.A', 'b'),
        h(3, 'Deep', 'c'),
        h(2, 'One.B', 'd'),
        h(1, 'Two', 'e'),
      ),
    )
    const tree = deriveOutline(e.state.doc)
    expect(tree.map((x) => x.text)).toEqual(['Brief'])
    const brief = tree[0]
    expect(brief.children.map((x) => x.text)).toEqual(['One', 'Two'])
    expect(brief.children[0].children.map((x) => x.text)).toEqual(['One.A', 'One.B'])
    expect(brief.children[0].children[0].children[0].text).toBe('Deep')
    e.commands.insertContentAt(e.state.doc.content.size, {
      type: 'heading',
      attrs: { level: 1 },
      content: [{ type: 'text', text: 'Three' }],
    })
    expect(deriveOutline(e.state.doc)[0].children.map((x) => x.text)).toEqual(['One', 'Two', 'Three'])
    const pPos = e.state.doc.child(0).nodeSize + e.state.doc.child(1).nodeSize + 1
    expect(sectionAt(e.state.doc, pPos)!.text).toBe('One')
  })

  it('handles headings that skip levels', () => {
    const list = nestHeadings([
      { id: '1', level: 3, text: 'c', pos: 0 },
      { id: '2', level: 1, text: 'a', pos: 5 },
      { id: '3', level: 4, text: 'd', pos: 9 },
    ])
    expect(list.map((x) => x.text)).toEqual(['c', 'a'])
    expect(list[1].children[0].text).toBe('d')
  })
})

describe('statistics', () => {
  it('counts words and characters for document and selection', () => {
    expect(countWords('')).toBe(0)
    expect(countWords('Hello, world! It’s 2026.')).toBe(4)
    expect(textStats('a b')).toEqual({ words: 2, characters: 3, charactersNoSpaces: 2 })
    const e = makeEditor(doc(p('One two three', 'a'), p('four', 'b')))
    expect(docStats(e.state.doc).words).toBe(4)
    expect(docStats(e.state.doc, 1, 8).words).toBe(2)
  })
})
