// @vitest-environment jsdom
// Node views (image, contents, footnotes, cross-references, bibliography), numbering, keyboard indents
// and tabs, block ID repair, internal link targets and selection helpers, on real editors in jsdom.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { Mapping } from '@tiptap/pm/transform'
import type { NodeViewConstructor } from '@tiptap/pm/view'
import type { RichNode } from '../model/richtext'
import {
  bibliographyEntry,
  blockIdFixes,
  changeIndent,
  citationLabel,
  citedSources,
  docExtensions,
  findTarget,
  headingsOf,
  INDENT_STEP,
  numbering,
  perDoc,
  selectAt,
  type AssetResolver,
} from './extensions'
import { doc, docSchema, h, p } from './testing'

const editors: Editor[] = []
afterEach(() => {
  while (editors.length) editors.pop()!.destroy()
})
function make(content: RichNode, resolveAsset?: AssetResolver, editable = true) {
  const e = new Editor({
    element: document.createElement('div'),
    extensions: docExtensions({ resolveAsset }),
    content,
    editable,
  })
  editors.push(e)
  return e
}
const ITEM = '0123abcd-0000-4000-8000-000000000001'
const nodeView = (e: Editor, name: string) =>
  (e.view.props.nodeViews as Record<string, NodeViewConstructor>)[name]
const text = (s: string): RichNode => ({ type: 'text', text: s })
const para = (...content: RichNode[]): RichNode => ({ type: 'paragraph', content })

describe('image node view', () => {
  it('resolves Drive assets and shows a replace placeholder when the image is unavailable', () => {
    const resolve = vi.fn<AssetResolver>((id) => (id === ITEM ? 'https://cdn/x.png' : null))
    const e = make(
      doc(
        {
          type: 'image',
          attrs: { item: ITEM, alt: 'Chart', width: 300, height: 150, wrap: 'left', align: 'right' },
        },
        { type: 'image', attrs: { item: 'other', alt: 'Lost' } },
        { type: 'image', attrs: {} },
      ),
      resolve,
    )
    const [ok, lost, empty] = [...e.view.dom.querySelectorAll<HTMLElement>('.doc-image')]
    const img = ok.querySelector('img')!
    expect(img.getAttribute('src')).toBe('https://cdn/x.png')
    expect(img.alt).toBe('Chart')
    expect(img.style.aspectRatio).toBe('300 / 150')
    expect(ok.style.width).toBe('300px')
    expect(ok.dataset).toMatchObject({ wrap: 'left', align: 'right' })
    expect(ok.classList.contains('is-missing')).toBe(false)
    expect(lost.classList.contains('is-missing')).toBe(true)
    expect(lost.querySelector('.doc-image-missing span')!.textContent).toBe('Lost')
    expect(empty.querySelector('.doc-image-missing span')!.textContent).toBe('Image unavailable')

    // The replace button asks the editor (by event) to replace the image at its position.
    const replaced = vi.fn<(pos: number) => void>()
    e.view.dom.addEventListener('doc-image-replace', (ev) => replaced((ev as CustomEvent).detail.pos))
    const button = lost.querySelector('button')!
    expect(button.disabled).toBe(false)
    button.click()
    expect(replaced).toHaveBeenCalledWith(e.state.doc.child(0).nodeSize)

    // Load and error events toggle the placeholder; load asks the page layout to re-measure.
    const layout = vi.fn()
    e.view.dom.addEventListener('doc-layout', layout)
    img.dispatchEvent(new Event('error'))
    expect(ok.classList.contains('is-missing')).toBe(true)
    img.dispatchEvent(new Event('load'))
    expect(ok.classList.contains('is-missing')).toBe(false)
    expect(layout).toHaveBeenCalledTimes(1)

    // Attribute updates re-render in place.
    e.view.dispatch(
      e.state.tr.setNodeMarkup(0, undefined, { ...e.state.doc.child(0).attrs, width: null, alt: '' }),
    )
    const again = e.view.dom.querySelector<HTMLElement>('.doc-image')!
    expect(again.style.width).toBe('')
    expect(again.querySelector('img')!.alt).toBe('')
    expect(again.querySelector('img')!.style.aspectRatio).toBe('')
  })

  it('disables replacing and resizing in a read-only editor', () => {
    const e = make(doc({ type: 'image', attrs: { src: null, width: 100 } }), undefined, false)
    const dom = e.view.dom.querySelector<HTMLElement>('.doc-image')!
    expect(dom.querySelector('button')!.disabled).toBe(true)
    const handle = dom.querySelector<HTMLElement>('.doc-image-handle')!
    const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 10 })
    handle.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(false)
  })

  it('keeps the natural aspect ratio when resizing and caps the width without a measured column', () => {
    const e = make(doc({ type: 'image', attrs: { src: 'https://x/a.png', width: 200, height: 10 } }))
    const dom = e.view.dom.querySelector<HTMLElement>('.doc-image')!
    const img = dom.querySelector('img')!
    Object.defineProperty(img, 'naturalWidth', { value: 400 })
    Object.defineProperty(img, 'naturalHeight', { value: 100 })
    const handle = dom.querySelector<HTMLElement>('.doc-image-handle')!
    dom.getBoundingClientRect = () => ({ width: 200 }) as DOMRect
    Object.defineProperty(dom, 'offsetWidth', { value: 0 }) // no layout: scale falls back to 1
    dom.parentElement!.getBoundingClientRect = () => ({ width: 0 }) as DOMRect
    handle.setPointerCapture = () => {}
    const fire = (type: string, clientX: number) =>
      handle.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX }))
    fire('pointerdown', 0)
    fire('pointermove', 5000)
    expect(dom.style.width).toBe('2000px')
    fire('pointermove', -500)
    expect(dom.style.width).toBe('24px')
    fire('pointermove', 100)
    fire('pointerup', 100)
    expect(e.state.doc.child(0).attrs).toMatchObject({ width: 300, height: 75 })
  })

  it('creates standalone views that reject other node types and stop their own events', () => {
    const e = make(doc({ type: 'image', attrs: { src: 'https://x/a.png' } }))
    const view = nodeView(e, 'image')(
      e.state.doc.child(0),
      e.view,
      () => undefined,
      [] as never,
      null as never,
    )
    expect(view.update!(docSchema().nodes.paragraph.create(), [], null as never)).toBe(false)
    const handle = view.dom.querySelector('.doc-image-handle')!
    expect(view.stopEvent!({ target: handle } as unknown as Event)).toBe(true)
    expect(view.stopEvent!({ target: view.dom } as unknown as Event)).toBe(false)
    expect(view.ignoreMutation!({} as never)).toBe(true)
    // Without a position, the replace event carries none and a drag release commits nothing.
    ;(view.dom as HTMLElement).getBoundingClientRect = () => ({ width: 100 }) as DOMRect
    const h2 = handle as HTMLElement
    h2.setPointerCapture = () => {}
    const before = e.state.doc
    h2.dispatchEvent(new MouseEvent('pointerdown', { clientX: 0 }))
    h2.dispatchEvent(new MouseEvent('pointerup', { clientX: 10 }))
    expect(e.state.doc).toBe(before)
  })
})

describe('contents, footnotes, cross-references and bibliography views', () => {
  function refsDoc(): RichNode {
    return doc(
      { type: 'title', attrs: { id: 'btitle00001' }, content: [text('Report')] },
      { type: 'tableOfContents', attrs: { depth: 2 } },
      h(1, 'Intro', 'bhead00001'),
      h(3, 'Deep', 'bhead00003'),
      para(
        text('See'),
        { type: 'footnoteReference', attrs: { id: 'bfoot00001', note: 'First' } },
        { type: 'footnoteReference', attrs: { note: '' } },
        { type: 'bookmark', attrs: { id: 'bbook00001', name: 'Spot' } },
        { type: 'bookmark', attrs: { id: 'bbook00002', name: '' } },
        { type: 'crossReference', attrs: { target: 'bhead00001' } },
        { type: 'crossReference', attrs: { target: 'bfig000001', show: 'number' } },
        { type: 'crossReference', attrs: { target: 'btab000001', show: 'page' } },
        { type: 'crossReference', attrs: { target: 'bfoot00001', show: 'number' } },
        { type: 'crossReference', attrs: { target: 'bbook00001', show: 'number' } },
        { type: 'crossReference', attrs: { target: 'bbook00002' } },
        { type: 'crossReference', attrs: { target: 'gone' } },
        { type: 'citation', attrs: { key: 'b', author: 'Zed', year: '2001', title: 'Z' } },
        {
          type: 'citation',
          attrs: { key: 'a2', author: 'Abe', year: '2010', publisher: 'P', url: 'u' },
        },
        { type: 'citation', attrs: { key: 'a1', author: 'Abe', year: '2005' } },
        { type: 'citation', attrs: { key: 'b', author: 'Zed (dup)', year: '2001' } },
      ),
      { type: 'image', attrs: { src: 'https://x/0.png' } },
      {
        type: 'figure',
        attrs: { id: 'bfig000001' },
        content: [
          { type: 'image', attrs: { src: 'https://x/a.png' } },
          { type: 'figcaption', content: [text('Cap')] },
        ],
      },
      {
        type: 'table',
        attrs: { id: 'btab000001' },
        content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [p('c')] }] }],
      },
      h(2, '', 'bhead00002'),
      { type: 'bibliography' },
    )
  }

  it('numbers references and renders live labels', () => {
    const e = make(refsDoc())
    const n = numbering(e.state.doc)
    expect([...n.footnotes.values()]).toEqual([1, 2])
    expect(n.byId.get('bfig000001')).toEqual({ kind: 'figure', n: 2, label: 'Figure 2' })
    expect(n.byId.get('btab000001')).toEqual({ kind: 'table', n: 1, label: 'Table 1' })
    expect(n.byId.get('bbook00002')?.label).toBe('Bookmark')
    expect(n.byId.get('bhead00002')?.label).toBe('Untitled heading')
    expect(n.byId.get('btitle00001')?.label).toBe('Report')
    // Memoized per document.
    expect(numbering(e.state.doc)).toBe(n)

    const toc = e.view.dom.querySelector<HTMLElement>('nav.doc-toc')!
    const links = [...toc.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])
    // Depth 2: the title (level 0) and the level-3 heading are left out.
    expect(links).toEqual([
      ['Intro', '#bhead00001'],
      ['Untitled heading', '#bhead00002'],
    ])

    const notes = [...e.view.dom.querySelectorAll<HTMLElement>('sup.footnote-ref')]
    expect(notes.map((s) => [s.textContent, s.title, s.dataset.id])).toEqual([
      ['1', 'First', 'bfoot00001'],
      ['2', 'Empty footnote', ''],
    ])

    const xrefs = [...e.view.dom.querySelectorAll<HTMLElement>('a.doc-xref')]
    expect(xrefs.map((a) => a.textContent)).toEqual([
      'Intro',
      '2',
      'page ?',
      '1',
      'Spot', // bookmarks have no number
      'Bookmark',
      'Missing reference',
    ])
    expect(xrefs[6].classList.contains('is-missing')).toBe(true)
    expect(xrefs[0].getAttribute('href')).toBe('#bhead00001')

    const bib = e.view.dom.querySelector<HTMLElement>('section.doc-bibliography')!
    expect([...bib.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Abe. (2005).',
      'Abe. (2010). P. u',
      'Zed. (2001). Z.',
    ])
  })

  it('uses the page layout storage for page references and refreshes on edits', () => {
    const e = make(refsDoc())
    ;(e.storage as unknown as { docsPages: { pageOf: (id: string) => number | null } }).docsPages = {
      pageOf: (id) => (id === 'btab000001' ? 3 : null),
    }
    // Any transaction refreshes the live views.
    e.view.dispatch(e.state.tr.insertText('!', 1))
    const xrefs = [...e.view.dom.querySelectorAll<HTMLElement>('a.doc-xref')]
    expect(xrefs[2].textContent).toBe('page 3')

    // Remove all headings: the contents shows its hint; remove citations: the bibliography too.
    const strip = e.state.tr
    const dels: { from: number; to: number }[] = []
    e.state.doc.descendants((node, pos) => {
      if (node.type.name === 'heading' || node.type.name === 'citation')
        dels.push({ from: pos, to: pos + node.nodeSize })
      return node.type.name !== 'heading'
    })
    for (const d of dels.reverse()) strip.delete(d.from, d.to)
    e.view.dispatch(strip)
    expect(e.view.dom.querySelector('nav.doc-toc li.hint')!.textContent).toBe(
      'Add headings to build the contents.',
    )
    expect(e.view.dom.querySelector('section.doc-bibliography li.hint')!.textContent).toBe(
      'Insert citations to build the bibliography.',
    )
  })

  it('live views tolerate a vanished position, reject other types and unsubscribe on destroy', () => {
    const e = make(refsDoc())
    const off = vi.spyOn(e, 'off')
    const footnote = e.state.doc.child(4).child(1)
    const throwing = () => {
      throw new Error('removed')
    }
    const view = nodeView(e, 'footnoteReference')(footnote, e.view, throwing, [] as never, null as never)
    expect(view.dom.textContent).toBe('') // render threw before writing a label
    const loose = nodeView(e, 'footnoteReference')(
      footnote,
      e.view,
      () => undefined,
      [] as never,
      null as never,
    )
    expect(loose.dom.textContent).toBe('•')
    expect(loose.update!(docSchema().nodes.paragraph.create(), [], null as never)).toBe(false)
    expect(loose.update!(footnote.type.create({ id: 'x', note: 'New' }), [], null as never)).toBe(true)
    expect((loose.dom as HTMLElement).title).toBe('New')
    expect(loose.ignoreMutation!({} as never)).toBe(true)
    expect(loose.stopEvent!(new Event('x'))).toBe(false)
    loose.destroy!()
    view.destroy!()
    expect(off).toHaveBeenCalledWith('update', expect.any(Function))
    expect(off).toHaveBeenCalledWith('transaction', expect.any(Function))
  })

  it('contents default to three levels', () => {
    const e = make(
      doc(
        { type: 'tableOfContents', attrs: { depth: 0 } },
        h(3, 'Three', 'bhead00003'),
        h(4, 'Four', 'bhead00004'),
      ),
    )
    const items = [...e.view.dom.querySelectorAll('nav.doc-toc li')].map((li) => [
      li.className,
      li.textContent,
    ])
    expect(items).toEqual([['level-3', 'Three']])
  })
})

describe('reference helpers', () => {
  it('formats citation labels and bibliography entries', () => {
    expect(citationLabel({})).toBe('(Anon.)')
    expect(citationLabel({ author: 'Kim and Park', year: '1999' })).toBe('(Kim, 1999)')
    expect(citationLabel({ author: 'Lee, J.', page: '7' })).toBe('(Lee, p. 7)')
    expect(
      bibliographyEntry({ author: 'A', title: 'T', year: '1', publisher: 'P', url: 'https://u' }),
    ).toBe('A. (1). T. P. https://u')
  })

  it('sorts cited sources by author then year (missing values first)', () => {
    const schema = docSchema()
    const c = (attrs: Record<string, string>) => schema.nodes.citation.create(attrs)
    const d = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(null, [
        c({ key: '1', author: 'B', year: '2' }),
        c({ key: '2', author: 'B', year: '1' }),
        c({ key: '3' }),
        c({ key: '4', author: 'A' }),
      ]),
    ])
    expect(citedSources(d).map((s) => s.key)).toEqual(['3', '4', '2', '1'])
  })

  it('lists the title and headings and memoizes per document', () => {
    const d = docSchema().nodeFromJSON(
      doc({ type: 'title', content: [text(' T ')] }, h(2, 'Two'), {
        type: 'blockquote',
        content: [h(1, 'Quoted')],
      }),
    )
    expect(headingsOf(d).map((x) => [x.level, x.text, x.id])).toEqual([
      [0, 'T', null],
      [2, 'Two', null],
      [1, 'Quoted', null],
    ])
    const fn = vi.fn(() => 1)
    expect(perDoc(d, 'k', fn)).toBe(1)
    expect(perDoc(d, 'k', fn)).toBe(1)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('finds blocks and bookmarks by ID', () => {
    const d = docSchema().nodeFromJSON(
      doc(p('A', 'ba00000001'), para(text('x'), { type: 'bookmark', attrs: { id: 'bk', name: 'B' } })),
    )
    expect(findTarget(d, 'ba00000001')).toBe(0)
    expect(findTarget(d, 'bk')).toBe(d.child(0).nodeSize + 2)
    expect(findTarget(d, 'none')).toBeNull()
  })
})

describe('selectAt', () => {
  it('clamps the position and finds a text position near block boundaries', () => {
    const e = make(doc(p('One'), p('Two')))
    selectAt(e, 999)
    expect(e.state.selection.from).toBe(e.state.doc.content.size - 1)
    selectAt(e, -5)
    expect(e.state.selection.from).toBe(1)
    // Between blocks (the doc node has no inline content): the nearest text position.
    selectAt(e, e.state.doc.child(0).nodeSize)
    expect(e.state.selection).toBeInstanceOf(TextSelection)
    expect(e.state.selection.from).toBe(e.state.doc.child(0).nodeSize + 1)
  })
})

describe('indents and tabs', () => {
  const key = (e: Editor, k: string) => e.commands.keyboardShortcut(k)
  const indentOf = (e: Editor, i = 0) => e.state.doc.child(i).attrs.indent

  it('Tab at the start of a paragraph indents; elsewhere it inserts a tab character', () => {
    const e = make(doc(p('Hello')))
    e.commands.setTextSelection(1)
    key(e, 'Tab')
    expect(indentOf(e)).toBe(INDENT_STEP)
    e.commands.setTextSelection(3)
    key(e, 'Tab')
    expect(e.state.doc.textContent).toBe('He\tllo')
    expect(indentOf(e)).toBe(INDENT_STEP)
  })

  it('Tab over several paragraphs indents them all; Shift-Tab and Mod-[ outdent; Mod-] indents', () => {
    const e = make(doc(p('One'), p('Two')))
    e.view.dispatch(
      e.state.tr.setSelection(TextSelection.create(e.state.doc, 2, e.state.doc.content.size - 1)),
    )
    key(e, 'Tab')
    expect([indentOf(e, 0), indentOf(e, 1)]).toEqual([36, 36])
    key(e, 'Mod-]')
    expect(indentOf(e, 1)).toBe(72)
    key(e, 'Shift-Tab')
    key(e, 'Mod-[')
    expect([indentOf(e, 0), indentOf(e, 1)]).toEqual([null, null])
    // Nothing left to outdent.
    expect(changeIndent(e.state, e.view.dispatch, -1)).toBe(false)
  })

  it('stops at the maximum indent and reports without dispatching when asked', () => {
    const e = make(doc({ type: 'paragraph', attrs: { indent: INDENT_STEP * 12 }, content: [text('x')] }))
    e.commands.setTextSelection(1)
    const dispatch = vi.fn()
    expect(changeIndent(e.state, dispatch, 1)).toBe(true)
    expect(dispatch).not.toHaveBeenCalled()
    expect(changeIndent(e.state, undefined, -1)).toBe(true)
    expect(indentOf(e)).toBe(INDENT_STEP * 12)
  })

  it('does not indent inside lists or tables', () => {
    const e = make(doc({ type: 'bulletList', content: [{ type: 'listItem', content: [p('item')] }] }))
    e.commands.setTextSelection(3)
    expect(changeIndent(e.state, e.view.dispatch, 1)).toBe(false)
  })

  it('Tab in a code block indents the code; on a selected image it does nothing', () => {
    const e = make(
      doc(
        { type: 'codeBlock', content: [text('code')] },
        { type: 'image', attrs: { src: 'https://x/a.png' } },
      ),
    )
    e.commands.setTextSelection(1)
    key(e, 'Tab')
    // (The code block's own tab indentation, two spaces, runs first.)
    expect(e.state.doc.child(0).textContent).toBe('  code')
    e.view.dispatch(
      e.state.tr.setSelection(NodeSelection.create(e.state.doc, e.state.doc.child(0).nodeSize)),
    )
    const before = e.state.doc
    key(e, 'Tab')
    expect(e.state.doc).toBe(before)
  })

  it('Backspace at the start of an indented first paragraph outdents', () => {
    // (With a block above, the core keymap joins first; reported as a bug, not asserted.)
    const e = make(doc({ type: 'paragraph', attrs: { indent: 72 }, content: [text('xy')] }))
    e.commands.setTextSelection(1)
    key(e, 'Backspace')
    expect(indentOf(e)).toBe(36)
    expect(e.state.doc.textContent).toBe('xy')
    // Not at the start: left to the browser's ordinary backspace, the indent stays.
    e.commands.setTextSelection(3)
    key(e, 'Backspace')
    expect(indentOf(e)).toBe(36)
  })
})

describe('block ID repair', () => {
  it('keeps the first of duplicate IDs without history and assigns the rest fresh IDs', () => {
    const d = docSchema().nodeFromJSON(doc(p('A', 'bdup000001'), p('B', 'bdup000001'), p('C')))
    const fixes = blockIdFixes(d)
    expect(fixes.map((f) => f.pos)).toEqual([
      d.child(0).nodeSize,
      d.child(0).nodeSize + d.child(1).nodeSize,
    ])
    expect(new Set(fixes.map((f) => f.id)).size).toBe(2)
    expect(fixes.every((f) => f.id !== 'bdup000001')).toBe(true)
    expect(blockIdFixes(docSchema().nodeFromJSON(doc(p('A', 'bok0000001'))))).toEqual([])
  })

  it('keeps the copy at the mapped original position when the original moved', () => {
    const schema = docSchema()
    const before = schema.nodeFromJSON(doc(p('A', 'bsrc000001')))
    const after = schema.nodeFromJSON(doc(p('A', 'bsrc000001'), p('A', 'bsrc000001')))
    // Mapping that says the original was not moved: the first one keeps its ID.
    const fixes = blockIdFixes(after, { doc: before, mapping: new Mapping() })
    expect(fixes.map((f) => f.pos)).toEqual([before.child(0).nodeSize])
    // An original that no longer maps into the list: the first occurrence wins.
    const other = schema.nodeFromJSON(doc(p('Z', 'bzzz000001')))
    expect(blockIdFixes(after, { doc: other, mapping: new Mapping() }).map((f) => f.pos)).toEqual([
      before.child(0).nodeSize,
    ])
  })

  it('reuses the previous ID for a block whose type changed in place', () => {
    const e = make(doc(h(2, 'Head', 'bhead00009')))
    e.commands.setTextSelection(2)
    e.commands.setParagraph()
    expect(e.state.doc.child(0).type.name).toBe('paragraph')
    expect(e.state.doc.child(0).attrs.id).toBe('bhead00009')
  })

  it('does not record the ID repair in history when the change itself is not recorded', () => {
    const e = make(doc(p('A', 'bkeep00001')))
    e.view.dispatch(
      e.state.tr
        .insert(e.state.doc.content.size, e.schema.nodes.paragraph.create())
        .setMeta('addToHistory', false),
    )
    expect(e.state.doc.child(1).attrs.id).toMatch(/^b[0-9a-z]{10}$/)
    expect(e.can().undo()).toBe(false)
  })
})

describe('placeholder and asset resolver defaults', () => {
  it('uses the default placeholder and an image resolver that resolves nothing', () => {
    const e = make(doc(p()))
    expect(e.view.dom.querySelector('p')!.getAttribute('data-placeholder')).toBe(
      'Start writing, or type # for a heading',
    )
    e.commands.insertContent({ type: 'image', attrs: { item: ITEM } })
    expect(e.view.dom.querySelector('.doc-image')!.classList.contains('is-missing')).toBe(true)
  })
})
