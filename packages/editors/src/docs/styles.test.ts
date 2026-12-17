// @vitest-environment jsdom
// Paragraph styles: style keys, CSS variables, applying styles and "update style to match".
import { afterEach, describe, expect, it } from 'vitest'
import type { Editor } from '@tiptap/core'
import { Schema } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import type { RichNode } from '../model/richtext'
import {
  clearMatchingDirectFormatting,
  currentStyle,
  resolvedStyle,
  setTextblockStyle,
  STYLE_LABELS,
  styleFromSelection,
  styleKeyOf,
  styleOps,
  styleTarget,
  styleVars,
} from './styles'
import { img, posOf, select, selectNode } from './commands.test-utils'
import { doc, docSchema, h, makeEditor, p } from './testing'

const editors: Editor[] = []
const make = (content: RichNode) => {
  const e = makeEditor(content)
  editors.push(e)
  return e
}
afterEach(() => {
  while (editors.length) editors.pop()!.destroy()
})
const top = (e: Editor) => (e.getJSON() as RichNode).content!
const block = (type: string, text: string, attrs?: Record<string, unknown>, marks?: RichNode['marks']) =>
  ({
    type,
    ...(attrs ? { attrs } : {}),
    content: [{ type: 'text', text, ...(marks ? { marks } : {}) }],
  }) as RichNode

describe('style keys', () => {
  it('maps textblocks to style keys and back', () => {
    const s = docSchema()
    expect(styleKeyOf(s.nodes.paragraph.create())).toBe('normal')
    expect(styleKeyOf(s.nodes.title.create())).toBe('title')
    expect(styleKeyOf(s.nodes.subtitle.create())).toBe('subtitle')
    expect(styleKeyOf(s.nodes.heading.create({ level: 3 }))).toBe('h3')
    expect(styleKeyOf(s.nodes.heading.create({ level: 9 }))).toBe('h6')
    expect(styleKeyOf(s.nodes.heading.create({ level: 0 }))).toBe('h1')
    expect(styleKeyOf(s.nodes.codeBlock.create())).toBeNull()
    expect(styleTarget('normal')).toEqual({ type: 'paragraph', attrs: {} })
    expect(styleTarget('subtitle')).toEqual({ type: 'subtitle', attrs: {} })
    expect(styleTarget('h4')).toEqual({ type: 'heading', attrs: { level: 4 } })
    expect(STYLE_LABELS.h1).toBe('Heading 1')
  })

  it('resolves a style over the defaults and builds style operations', () => {
    expect(resolvedStyle({ h1: { size: 30 } }, 'h1')).toMatchObject({ size: 30, bold: true })
    expect(resolvedStyle({}, 'normal')).toMatchObject({ size: 11, lineHeight: 1.5 })
    expect(styleOps('h2', { size: 9 })).toEqual([{ t: 'set', p: ['styles', 'h2'], v: { size: 9 } }])
  })
})

describe('styleVars', () => {
  it('exposes each style as CSS custom properties', () => {
    const vars = styleVars({
      normal: { font: 'georgia', color: 'red', align: 'justify', underline: true, italic: true },
      h1: { font: 'Comic Sans', color: 'not-a-color' },
    }) as Record<string, string>
    expect(vars).toMatchObject({
      '--doc-normal-font': '"Georgia"',
      '--doc-normal-size': '11pt',
      '--doc-normal-weight': '400',
      '--doc-normal-style': 'italic',
      '--doc-normal-decoration': 'underline',
      '--doc-normal-color': '#ff0000',
      '--doc-normal-line': '1.5',
      '--doc-normal-before': '0pt',
      '--doc-normal-after': '6pt',
      '--doc-normal-align': 'justify',
      '--doc-h1-weight': '700',
      '--doc-h1-style': 'normal',
      '--doc-h1-decoration': 'none',
      '--doc-h1-before': '20pt',
      '--doc-subtitle-color': '#666666',
    })
    // Unknown fonts and colors are not emitted (no CSS injection); unset values are omitted.
    expect(vars['--doc-h1-font']).toBeUndefined()
    expect(vars['--doc-h1-color']).toBeUndefined()
    expect(vars['--doc-h1-line']).toBeUndefined()
    expect(vars['--doc-h1-align']).toBeUndefined()
  })

  it('omits the size and uses zero spacing when a style leaves them unset', () => {
    const vars = styleVars({ title: { size: 0, spaceAfter: undefined } }) as Record<string, string>
    expect(vars['--doc-title-size']).toBeUndefined()
    expect(vars['--doc-title-before']).toBe('0pt')
  })
})

describe('setTextblockStyle', () => {
  it('changes every selected textblock, keeping IDs and paragraph formatting', () => {
    const e = make(
      doc(
        block('paragraph', 'one', { id: 'a', textAlign: 'center' }),
        { type: 'blockquote', content: [p('two', 'b')] },
        h(2, 'three', 'c'),
      ),
    )
    select(e, 1, e.state.doc.content.size - 1)
    e.view.dispatch(setTextblockStyle(e.state, 'h2')!)
    const json = top(e)
    expect(json[0]).toMatchObject({ type: 'heading', attrs: { level: 2, id: 'a', textAlign: 'center' } })
    expect(json[1].content![0]).toMatchObject({ type: 'heading', attrs: { id: 'b' } })
    expect(json[2]).toMatchObject({ type: 'heading', attrs: { id: 'c' } })
    // Already in that style: nothing to do.
    expect(setTextblockStyle(e.state, 'h2')).toBeNull()
  })

  it('turns code blocks into styled text and keeps their ID', () => {
    const e = make(
      doc({ type: 'codeBlock', attrs: { id: 'cb' }, content: [{ type: 'text', text: 'x = 1' }] }),
    )
    select(e, 2)
    e.view.dispatch(setTextblockStyle(e.state, 'title')!)
    expect(top(e)[0]).toMatchObject({ type: 'title', attrs: { id: 'cb' }, content: [{ text: 'x = 1' }] })
  })

  it('leaves non-paragraph textblocks such as captions alone', () => {
    const e = make(
      doc({
        type: 'figure',
        content: [img(), { type: 'figcaption', content: [{ type: 'text', text: 'cap' }] }],
      }),
    )
    select(e, posOf(e, 'cap') + 1)
    expect(setTextblockStyle(e.state, 'h1')).toBeNull()
  })

  it('returns null when the schema lacks the target node type', () => {
    const schema = new Schema({
      nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} },
    })
    const state = EditorState.create({
      schema,
      doc: schema.node('doc', null, [schema.node('paragraph')]),
    })
    expect(setTextblockStyle(state, 'subtitle')).toBeNull()
  })
})

describe('currentStyle', () => {
  it('is the shared key, "" when mixed and null without textblocks', () => {
    const e = make(doc(h(1, 'one'), h(1, 'two'), p('three'), img()))
    select(e, 2, posOf(e, 'two') + 1)
    expect(currentStyle(e.state)).toBe('h1')
    select(e, 2, posOf(e, 'three') + 1)
    expect(currentStyle(e.state)).toBe('')
    selectNode(e, e.state.doc.content.size - 1)
    expect(currentStyle(e.state)).toBeNull()
  })

  it('looks inside containers such as lists', () => {
    const e = make(doc({ type: 'bulletList', content: [{ type: 'listItem', content: [p('item')] }] }))
    select(e, posOf(e, 'item'), posOf(e, 'item') + 2)
    expect(currentStyle(e.state)).toBe('normal')
  })
})

describe('styleFromSelection', () => {
  it('reads paragraph attributes and the first text marks over the base style', () => {
    const e = make(
      doc({
        type: 'paragraph',
        attrs: { textAlign: 'right', lineHeight: 2, spaceBefore: 0, spaceAfter: 8 },
        content: [
          { type: 'text', text: '  ' },
          {
            type: 'text',
            text: 'Styled',
            marks: [
              { type: 'bold' },
              { type: 'italic' },
              { type: 'underline' },
              {
                type: 'textStyle',
                attrs: { fontFamily: 'Arial, sans-serif', fontSize: '16px', color: 'blue' },
              },
            ],
          },
        ],
      }),
    )
    select(e, posOf(e, 'Styled') + 1)
    expect(styleFromSelection(e.state, { size: 11, lineHeight: 1.5 })).toEqual({
      key: 'normal',
      style: {
        size: 12,
        lineHeight: 2,
        align: 'right',
        spaceBefore: 0,
        spaceAfter: 8,
        bold: true,
        italic: true,
        underline: true,
        font: 'Arial',
        color: '#0000ff',
      },
    })
  })

  it('drops emphasis the text lacks but keeps a bold base, and ignores unknown values', () => {
    const e = make(
      doc(
        block('heading', 'Plain', { level: 2 }, [
          {
            type: 'textStyle',
            attrs: { fontFamily: 'Wingdings', fontSize: 'huge', color: 'chartreuse' },
          },
        ]),
      ),
    )
    select(e, 2)
    expect(styleFromSelection(e.state, { size: 16, bold: true, italic: true })).toEqual({
      key: 'h2',
      style: { size: 16, bold: true },
    })
  })

  it('works on empty paragraphs and returns null outside styled textblocks', () => {
    const e = make(doc(p(''), { type: 'codeBlock', content: [{ type: 'text', text: 'c' }] }, img()))
    select(e, 1)
    expect(styleFromSelection(e.state, { size: 11 })).toEqual({ key: 'normal', style: { size: 11 } })
    select(e, posOf(e, 'c'))
    expect(styleFromSelection(e.state, { size: 11 })).toBeNull()
    selectNode(e, e.state.doc.content.size - 1)
    expect(styleFromSelection(e.state, { size: 11 })).toBeNull()
  })
})

describe('clearMatchingDirectFormatting', () => {
  it('clears direct formatting that equals the style on blocks of that style only', () => {
    const e = make(
      doc(
        block('paragraph', 'match', {
          textAlign: 'center',
          lineHeight: 2,
          spaceBefore: 4,
          spaceAfter: 8,
        }),
        block('paragraph', 'differs', {
          textAlign: 'right',
          lineHeight: 3,
          spaceBefore: 5,
          spaceAfter: 9,
        }),
        block('heading', 'other style', { level: 1, textAlign: 'center' }),
        { type: 'blockquote', content: [block('paragraph', 'nested', { textAlign: 'center' })] },
      ),
    )
    const tr = clearMatchingDirectFormatting(e.state, 'normal', {
      align: 'center',
      lineHeight: 2,
      spaceBefore: 4,
      spaceAfter: 8,
    })!
    e.view.dispatch(tr)
    const json = top(e)
    expect(json[0].attrs).toMatchObject({
      textAlign: null,
      lineHeight: null,
      spaceBefore: null,
      spaceAfter: null,
    })
    expect(json[1].attrs).toMatchObject({
      textAlign: 'right',
      lineHeight: 3,
      spaceBefore: 5,
      spaceAfter: 9,
    })
    expect(json[2].attrs?.textAlign).toBe('center')
    expect(json[3].content![0].attrs?.textAlign).toBeNull()
  })

  it('returns null when nothing matches', () => {
    const e = make(doc(p('plain')))
    expect(clearMatchingDirectFormatting(e.state, 'normal', { align: 'center' })).toBeNull()
  })
})
