// @vitest-environment jsdom
// Selection helpers behind the Docs commands, run against a real headless editor.
import { afterEach, describe, expect, it } from 'vitest'
import type { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import {
  applyPaint,
  applyTextStyle,
  blockAttr,
  capturePaint,
  clearFormatting,
  inlineValue,
  inTable,
  markActive,
  MIXED,
  selectedImage,
  selectionText,
  setBlockAttrs,
  setCellAttr,
  tableNode,
  toggleCaption,
} from './commands'
import {
  cellPositions,
  img,
  marksOn,
  posOf,
  select,
  selectCells,
  selectNode,
  selectText,
  table,
} from './commands.test-utils'
import { doc, h, makeEditor, p } from './testing'

const editors: Editor[] = []
const make = (...args: Parameters<typeof makeEditor>) => {
  const e = makeEditor(...args)
  editors.push(e)
  return e
}
afterEach(() => {
  while (editors.length) editors.pop()!.destroy()
})

const bold = [{ type: 'bold' }]

describe('markActive', () => {
  it('reports true, mixed and false over a range', () => {
    const e = make(doc(p('plain', 'a'), p('strong', 'b', bold)))
    selectText(e, 'strong')
    expect(markActive(e.state, 'bold')).toBe(true)
    select(e, posOf(e, 'plain'), posOf(e, 'strong') + 3)
    expect(markActive(e.state, 'bold')).toBe('mixed')
    selectText(e, 'plain')
    expect(markActive(e.state, 'bold')).toBe(false)
  })

  it('uses the marks at the caret (and stored marks) when the selection is empty', () => {
    const e = make(doc(p('strong', 'b', bold)))
    select(e, 3)
    expect(markActive(e.state, 'bold')).toBe(true)
    e.view.dispatch(e.state.tr.setStoredMarks([]))
    expect(markActive(e.state, 'bold')).toBe(false)
  })

  it('is false for a mark the schema does not have', () => {
    const e = make(doc(p('x')))
    expect(markActive(e.state, 'nope')).toBe(false)
  })
})

describe('blockAttr', () => {
  it('returns the shared value, MIXED, the fallback, or null without textblocks', () => {
    const e = make(
      doc(
        { type: 'paragraph', attrs: { textAlign: 'center' }, content: [{ type: 'text', text: 'one' }] },
        { type: 'paragraph', attrs: { textAlign: 'center' }, content: [{ type: 'text', text: 'two' }] },
        p('three'),
      ),
    )
    select(e, posOf(e, 'one'), posOf(e, 'two') + 1)
    expect(blockAttr(e.state, 'textAlign')).toBe('center')
    select(e, posOf(e, 'two'), posOf(e, 'three') + 1)
    expect(blockAttr(e.state, 'textAlign')).toBe(MIXED)
    selectText(e, 'three')
    expect(blockAttr(e.state, 'textAlign', () => 'left')).toBe('left')
    expect(blockAttr(e.state, 'textAlign')).toBe(null)
  })

  it('is null when the selection holds no textblock', () => {
    const e = make(doc(img(), p('after')))
    selectNode(e, 0)
    expect(blockAttr(e.state, 'textAlign')).toBe(null)
  })
})

describe('inlineValue and applyTextStyle', () => {
  it('reads a mark attribute, the block fallback, or "" when mixed', () => {
    const e = make(
      doc(
        p('red', 'a', [{ type: 'textStyle', attrs: { color: '#ff0000' } }]),
        p('plain', 'b'),
        p('empty-attr', 'c', [{ type: 'textStyle', attrs: { color: '' } }]),
      ),
    )
    selectText(e, 'red')
    expect(inlineValue(e.state, 'textStyle', 'color', () => 'none')).toBe('#ff0000')
    selectText(e, 'plain')
    expect(inlineValue(e.state, 'textStyle', 'color', (b) => 'fb:' + b.textContent)).toBe('fb:plain')
    selectText(e, 'empty-attr')
    expect(inlineValue(e.state, 'textStyle', 'color', () => 'none')).toBe('none')
    select(e, posOf(e, 'red'), posOf(e, 'plain') + 2)
    expect(inlineValue(e.state, 'textStyle', 'color', () => 'none')).toBe('')
    // Caret: the marks at the caret.
    select(e, posOf(e, 'red') + 1)
    expect(inlineValue(e.state, 'textStyle', 'color', () => 'none')).toBe('#ff0000')
    // Unknown mark: always the fallback.
    expect(inlineValue(e.state, 'nope', 'x', () => 'fb')).toBe('fb')
  })

  it('merges attributes into existing textStyle marks and removes the mark when empty', () => {
    const e = make(doc(p('Hello world', 'a', [{ type: 'textStyle', attrs: { color: '#ff0000' } }])))
    selectText(e, 'Hello')
    e.view.dispatch(applyTextStyle(e.state, { fontSize: '14pt' }))
    expect(marksOn(e, 'Hello')).toEqual([
      { type: 'textStyle', attrs: { color: '#ff0000', fontFamily: null, fontSize: '14pt' } },
    ])
    expect(marksOn(e, 'world')[0].attrs).toMatchObject({ color: '#ff0000', fontSize: null })
    e.view.dispatch(applyTextStyle(e.state, { fontSize: null, color: null }))
    expect(marksOn(e, 'Hello')).toEqual([])
    expect(marksOn(e, 'world')[0].type).toBe('textStyle')
  })

  it('sets stored marks at an empty selection (adding and clearing)', () => {
    const e = make(doc(p('Hi', 'a', bold)))
    select(e, 2)
    e.view.dispatch(applyTextStyle(e.state, { color: '#00ff00' }))
    const stored = e.state.storedMarks!.map((m) => m.type.name).sort()
    expect(stored).toEqual(['bold', 'textStyle'])
    e.view.dispatch(applyTextStyle(e.state, { color: null }))
    expect(e.state.storedMarks!.map((m) => m.type.name)).toEqual(['bold'])
  })
})

describe('setBlockAttrs', () => {
  it('sets attributes on selected paragraph-level blocks only and reports no change as null', () => {
    const e = make(
      doc(p('one', 'a'), { type: 'codeBlock', content: [{ type: 'text', text: 'code' }] }, p('two')),
    )
    select(e, posOf(e, 'one'), posOf(e, 'two') + 1)
    const tr = setBlockAttrs(e.state, { textAlign: 'center' })!
    e.view.dispatch(tr)
    const json = e.getJSON().content!
    expect(json[0].attrs?.textAlign).toBe('center')
    expect(json[1].attrs?.textAlign).toBeUndefined()
    expect(json[2].attrs?.textAlign).toBe('center')
    expect(setBlockAttrs(e.state, { textAlign: 'center' })).toBeNull()
  })
})

describe('clearFormatting', () => {
  it('removes marks except links and suggestions and resets paragraph formatting', () => {
    const e = make(
      doc({
        type: 'paragraph',
        attrs: { textAlign: 'right', indent: 36, lineHeight: 2 },
        content: [
          {
            type: 'text',
            text: 'styled',
            marks: [
              { type: 'bold' },
              { type: 'link', attrs: { href: 'https://example.com' } },
              { type: 'insertion', attrs: { id: 's1', user: 'u', name: 'U', at: 1 } },
            ],
          },
        ],
      }),
    )
    selectText(e, 'styled')
    e.view.dispatch(clearFormatting(e.state))
    expect(
      marksOn(e, 'styled')
        .map((m) => m.type)
        .sort(),
    ).toEqual(['insertion', 'link'])
    expect(e.getJSON().content![0].attrs).toMatchObject({
      textAlign: null,
      indent: null,
      lineHeight: null,
    })
  })

  it('keeps only link marks as stored marks at an empty selection', () => {
    const e = make(
      doc(p('x', 'a', [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://example.com' } }])),
    )
    select(e, 2)
    e.view.dispatch(clearFormatting(e.state))
    expect(e.state.storedMarks!.map((m) => m.type.name)).toEqual(['link'])
  })
})

describe('paint format', () => {
  it('captures marks and paragraph attrs from a range and applies them elsewhere', () => {
    const e = make(
      doc(
        {
          type: 'paragraph',
          attrs: { textAlign: 'center' },
          content: [
            {
              type: 'text',
              text: 'source',
              marks: [{ type: 'italic' }, { type: 'link', attrs: { href: 'https://x.example' } }],
            },
          ],
        },
        p('target', 'b', bold),
      ),
    )
    selectText(e, 'source')
    const paint = capturePaint(e.state)
    expect(paint.marks.map((m) => m.type.name)).toEqual(['italic'])
    expect(paint.block.textAlign).toBe('center')
    selectText(e, 'target')
    e.view.dispatch(applyPaint(e.state, paint))
    expect(marksOn(e, 'target').map((m) => m.type)).toEqual(['italic'])
    expect(e.getJSON().content![1].attrs?.textAlign).toBe('center')
  })

  it('captures the caret marks when the selection is empty and skips leading non-text', () => {
    const e = make(doc(p('ab', 'a', bold)))
    select(e, 2)
    expect(capturePaint(e.state).marks.map((m) => m.type.name)).toEqual(['bold'])
    // A range starting at the paragraph boundary still finds the first text's marks.
    select(e, 0, 3)
    expect(capturePaint(e.state).marks.map((m) => m.type.name)).toEqual(['bold'])
  })
})

describe('images and tables', () => {
  it('finds a selected image, an image inside a figure, or the caret in a caption', () => {
    const e = make(
      doc(img({ alt: 'one' }), {
        type: 'figure',
        content: [img({ alt: 'two' }), { type: 'figcaption', content: [{ type: 'text', text: 'cap' }] }],
      }),
    )
    selectNode(e, 0)
    expect(selectedImage(e.state)).toMatchObject({ pos: 0 })
    expect(selectedImage(e.state)!.node.attrs.alt).toBe('one')
    const figPos = e.state.doc.child(0).nodeSize
    selectNode(e, figPos)
    expect(selectedImage(e.state)).toMatchObject({ pos: figPos + 1 })
    expect(selectedImage(e.state)!.node.attrs.alt).toBe('two')
    select(e, posOf(e, 'cap') + 1)
    expect(selectedImage(e.state)!.node.attrs.alt).toBe('two')
  })

  it('returns null for text selections and non-image node selections', () => {
    const e = make(doc(p('text'), { type: 'horizontalRule' }))
    select(e, 2)
    expect(selectedImage(e.state)).toBeNull()
    selectNode(e, e.state.doc.child(0).nodeSize)
    expect(selectedImage(e.state)).toBeNull()
    expect(toggleCaption(e.state)).toBeNull()
  })

  it('wraps an image in a figure with a caption and unwraps it again', () => {
    const e = make(doc(img({ alt: 'pic' }), p('after')))
    selectNode(e, 0)
    e.view.dispatch(toggleCaption(e.state)!)
    const fig = e.getJSON().content![0]
    expect(fig.type).toBe('figure')
    expect(fig.content!.map((n) => n.type)).toEqual(['image', 'figcaption'])
    // The caret moves into the caption.
    expect(e.state.selection.$from.parent.type.name).toBe('figcaption')
    e.view.dispatch(toggleCaption(e.state)!)
    const first = e.getJSON().content![0]
    expect(first.type).toBe('image')
    expect(first.attrs?.alt).toBe('pic')
  })

  it('detects tables and sets cell attributes on the caret cell or a cell selection', () => {
    const e = make(
      doc(
        p('before'),
        table([
          ['a', 'b'],
          ['c', 'd'],
        ]),
      ),
    )
    select(e, 2)
    expect(inTable(e.state)).toBe(false)
    expect(tableNode(e.state)).toBeNull()
    expect(setCellAttr(e.state, 'background', '#ff0000')).toBeNull()
    select(e, posOf(e, 'a'))
    expect(inTable(e.state)).toBe(true)
    expect(tableNode(e.state)!.node.type.name).toBe('table')
    e.view.dispatch(setCellAttr(e.state, 'background', '#ff0000')!)
    const cells = () => {
      const out: unknown[] = []
      e.state.doc.descendants((n) => {
        if (n.type.name === 'tableCell') out.push(n.attrs.background)
      })
      return out
    }
    expect(cells()).toEqual(['#ff0000', null, null, null])
    const pos = cellPositions(e)
    selectCells(e, pos[2], pos[3])
    expect(inTable(e.state)).toBe(true)
    e.view.dispatch(setCellAttr(e.state, 'background', '#00ff00')!)
    expect(cells()).toEqual(['#ff0000', null, '#00ff00', '#00ff00'])
  })
})

describe('selectionText', () => {
  it('joins block text with spaces', () => {
    const e = make(doc(h(1, 'Title'), p('Body')))
    e.view.dispatch(
      e.state.tr.setSelection(TextSelection.create(e.state.doc, 1, e.state.doc.content.size - 1)),
    )
    expect(selectionText(e.state)).toBe('Title Body')
  })
})
