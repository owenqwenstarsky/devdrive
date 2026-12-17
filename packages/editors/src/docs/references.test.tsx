// @vitest-environment jsdom
// References UI: the footnotes list and dialog, bookmarks, cross-references and citations, driven
// against a real headless editor.
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { undoDepth } from '@tiptap/pm/history'
import type { RichNode } from '../model/richtext'
import { button, click, type } from './editor.test-utils'
import {
  attachedEditor,
  dispose,
  key,
  nodePositions,
  render,
  submit,
  type Rendered,
} from './media.test-utils'
import {
  BookmarkDialog,
  bookmarksOf,
  CitationDialog,
  CrossReferenceDialog,
  FootnoteDialog,
  footnotesOf,
  FootnotesList,
  referenceTargets,
} from './References'
import { doc, h, p } from './testing'

const fn = (id: string | null, note = ''): RichNode => ({
  type: 'footnoteReference',
  attrs: { id, note },
})
const para = (...content: RichNode[]): RichNode => ({ type: 'paragraph', content })
const text = (t: string): RichNode => ({ type: 'text', text: t })
const bookmark = (id: string, name: string): RichNode => ({ type: 'bookmark', attrs: { id, name } })
const cite = (attrs: Record<string, string>): RichNode => ({ type: 'citation', attrs })

beforeAll(() => {
  // jsdom has no layout: give ranges empty rectangles.
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
})

let ed: Editor | null = null
let view: Rendered | null = null
afterEach(async () => {
  await view?.unmount()
  view = null
  if (ed) dispose(ed)
  ed = null
})
const editorWith = (...content: RichNode[]) => (ed = attachedEditor(doc(...content)))
const show = async (node: React.ReactElement) => (view = await render(node))
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')

describe('footnotesOf and FootnotesList', () => {
  it('numbers footnotes in order and lists them with their text', async () => {
    const e = editorWith(para(text('A'), fn('f1', 'First')), para(text('B'), fn(null)))
    const notes = footnotesOf(e.state.doc)
    expect(notes.map((n) => [n.id, n.n, n.note])).toEqual([
      ['f1', 1, 'First'],
      [null, 2, ''],
    ])
    const onEdit = vi.fn<(pos: number) => void>()
    await show(<FootnotesList editor={e} editable onEdit={onEdit} />)
    const items = [...view!.el.querySelectorAll('li')]
    expect(items.map((li) => li.getAttribute('value'))).toEqual(['1', '2'])
    expect(items[0].id).toBe('fn-f1')
    expect(items[1].id).toBe('')
    expect(items[1].textContent).toContain('Empty footnote')
    // Edit opens the dialog for that reference.
    await click(items[1].querySelector('.doc-footnote-text'))
    expect(onEdit).toHaveBeenCalledWith(notes[1].pos)
    // Back link moves the caret to the reference.
    await click(button(view!.el, 'Go to reference 2'))
    expect(e.state.selection.from).toBe(notes[1].pos)
  })

  it('renders read-only notes as text and nothing without footnotes', async () => {
    const e = editorWith(para(text('A'), fn('f1', 'First')))
    await show(<FootnotesList editor={e} editable={false} onEdit={() => {}} />)
    expect(view!.el.querySelector('button.doc-footnote-text')).toBeNull()
    expect(view!.el.querySelector('span.doc-footnote-text')?.textContent).toBe('First')
    // Without footnotes the list renders nothing.
    await act(async () => {
      e.view.dispatch(e.state.tr.delete(2, 3))
    })
    await view!.rerender(<FootnotesList editor={e} editable={false} onEdit={() => {}} />)
    expect(view!.el.querySelector('section')).toBeNull()
  })
})

describe('FootnoteDialog', () => {
  it('saves a new note and closes with Mod+Enter', async () => {
    const e = editorWith(para(text('A'), fn('f1')))
    const pos = nodePositions(e, 'footnoteReference')[0]
    const onClose = vi.fn<() => void>()
    await show(<FootnoteDialog editor={e} pos={pos} onClose={onClose} />)
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Footnote 1')
    // A fresh footnote has no Remove button and Save is disabled while empty.
    expect(button(dialog()!, 'Remove footnote')).toBeNull()
    expect(button(dialog()!, 'Save')!.disabled).toBe(true)
    const area = dialog()!.querySelector('textarea')!
    await type(area, '  A note  ')
    await key(area, 'Enter') // plain Enter does nothing
    expect(onClose).not.toHaveBeenCalled()
    await key(area, 'Enter', { ctrlKey: true })
    expect(e.state.doc.nodeAt(pos)?.attrs.note).toBe('A note')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('removes a fresh footnote left empty without adding an undo step', async () => {
    const e = editorWith(para(text('A'), fn('f1')))
    const pos = nodePositions(e, 'footnoteReference')[0]
    const depth = undoDepth(e.state)
    const onClose = vi.fn<() => void>()
    await show(<FootnoteDialog editor={e} pos={pos} onClose={onClose} />)
    await click(button(dialog()!, 'Cancel'))
    expect(nodePositions(e, 'footnoteReference')).toEqual([])
    expect(undoDepth(e.state)).toBe(depth)
    expect(onClose).toHaveBeenCalled()
  })

  it('edits, keeps unchanged notes, and removes an existing footnote', async () => {
    const e = editorWith(para(text('A'), fn('f1', 'Old')))
    const pos = nodePositions(e, 'footnoteReference')[0]
    const onClose = vi.fn<() => void>()
    await show(<FootnoteDialog editor={e} pos={pos} onClose={onClose} />)
    // Saving the same text dispatches nothing.
    const before = e.state.doc
    await submit(dialog()!.querySelector('form'))
    expect(e.state.doc).toBe(before)
    await view!.unmount()
    // Cancel on an existing note keeps it.
    view = await render(<FootnoteDialog editor={e} pos={pos} onClose={onClose} />)
    await type(dialog()!.querySelector('textarea'), '')
    await click(button(dialog()!, 'Close'))
    expect(e.state.doc.nodeAt(pos)?.attrs.note).toBe('Old')
    await view.unmount()
    // Edit then save.
    view = await render(<FootnoteDialog editor={e} pos={pos} onClose={onClose} />)
    await type(dialog()!.querySelector('textarea'), 'New')
    await click(button(dialog()!, 'Save'))
    expect(e.state.doc.nodeAt(pos)?.attrs.note).toBe('New')
    await view.unmount()
    // Remove.
    view = await render(<FootnoteDialog editor={e} pos={pos} onClose={onClose} />)
    await click(button(dialog()!, 'Remove footnote'))
    expect(nodePositions(e, 'footnoteReference')).toEqual([])
    expect(onClose).toHaveBeenCalledTimes(4)
  })

  it('does nothing when the reference is gone', async () => {
    const e = editorWith(para(text('A'), fn('f1', 'Old')))
    const pos = nodePositions(e, 'footnoteReference')[0]
    const onClose = vi.fn<() => void>()
    // Not a footnote position: renders nothing.
    await show(<FootnoteDialog editor={e} pos={0} onClose={onClose} />)
    expect(dialog()).toBeNull()
    await view!.unmount()
    view = await render(<FootnoteDialog editor={e} pos={pos} onClose={onClose} />)
    await type(dialog()!.querySelector('textarea'), 'Changed')
    // The reference disappears just before Save (for example a remote edit).
    const save = button(dialog()!, 'Save')!
    await act(async () => {
      e.view.dispatch(e.state.tr.delete(pos, pos + 1))
      save.click()
    })
    expect(e.state.doc.textContent).toBe('A')
    expect(onClose).toHaveBeenCalledTimes(1)
    await view.unmount()
    // Remove on a vanished reference only closes.
    const e2 = editorWith(para(text('B'), fn('f2', 'Note')))
    const pos2 = nodePositions(e2, 'footnoteReference')[0]
    view = await render(<FootnoteDialog editor={e2} pos={pos2} onClose={onClose} />)
    const remove = button(dialog()!, 'Remove footnote')!
    await act(async () => {
      e2.view.dispatch(e2.state.tr.delete(pos2, pos2 + 1))
      remove.click()
    })
    expect(e2.state.doc.textContent).toBe('B')
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

describe('BookmarkDialog', () => {
  it('names a bookmark from the selection and inserts it', async () => {
    const e = editorWith(p('Section one', 'b1'))
    e.commands.setTextSelection({ from: 1, to: 8 })
    const onClose = vi.fn<() => void>()
    await show(<BookmarkDialog editor={e} onClose={onClose} />)
    const input = dialog()!.querySelector<HTMLInputElement>('input')!
    expect(input.value).toBe('Section')
    expect(dialog()!.querySelector('[aria-label="Bookmarks in this tab"]')).toBeNull()
    await click(button(dialog()!, 'Add bookmark'))
    const marks = bookmarksOf(e.state.doc)
    expect(marks).toHaveLength(1)
    expect(marks[0]).toMatchObject({ name: 'Section', pos: 1 })
    expect(marks[0].id).toMatch(/^b/)
    expect(onClose).toHaveBeenCalled()
  })

  it('refuses duplicate or empty names, goes to and removes existing bookmarks', async () => {
    const e = editorWith(
      para(text('Intro'), bookmark('bk1', 'Intro')),
      para(text('End'), bookmark('bk2', '')),
    )
    const onClose = vi.fn<() => void>()
    await show(<BookmarkDialog editor={e} onClose={onClose} />)
    const input = dialog()!.querySelector<HTMLInputElement>('input')!
    const add = button(dialog()!, 'Add bookmark')!
    expect(add.disabled).toBe(true) // empty
    await type(input, ' intro ')
    expect(dialog()!.querySelector('.doc-error')?.textContent).toMatch(/already exists/)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(add.disabled).toBe(true)
    // Submitting anyway (Enter) does nothing.
    await submit(dialog()!.querySelector('form'))
    expect(bookmarksOf(e.state.doc)).toHaveLength(2)
    // The unnamed bookmark is listed as "Bookmark".
    const rows = [...dialog()!.querySelectorAll('li')]
    expect(rows.map((r) => r.querySelector('span')?.textContent)).toEqual(['Intro', 'Bookmark'])
    await click(button(rows[1], 'Go to'))
    expect(e.state.selection.from).toBe(bookmarksOf(e.state.doc)[1].pos)
    expect(onClose).toHaveBeenCalledTimes(1)
    await view!.unmount()
    view = await render(<BookmarkDialog editor={e} onClose={onClose} />)
    await click(button(dialog()!.querySelectorAll('li')[0], 'Remove'))
    expect(bookmarksOf(e.state.doc).map((b) => b.id)).toEqual(['bk2'])
    await click(button(dialog()!, 'Cancel'))
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('remove does nothing when the bookmark already moved away', async () => {
    const e = editorWith(para(text('Intro'), bookmark('bk1', 'Intro')))
    const onClose = vi.fn<() => void>()
    await show(<BookmarkDialog editor={e} onClose={onClose} />)
    const remove = button(dialog()!, 'Remove')!
    let before = e.state.doc
    await act(async () => {
      e.view.dispatch(e.state.tr.delete(6, 7))
      before = e.state.doc
      remove.click()
    })
    expect(e.state.doc).toBe(before)
    expect(onClose).toHaveBeenCalled()
  })
})

describe('CrossReferenceDialog', () => {
  const table: RichNode = {
    type: 'table',
    attrs: { id: 'tb1' },
    content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [p('x')] }] }],
  }
  const image: RichNode = { type: 'image', attrs: { id: 'im1', src: 'https://example.com/a.png' } }

  it('lists targets by kind and inserts a text reference by default', async () => {
    const e = editorWith(
      h(1, 'Intro', 'h1'),
      para(text('See '), bookmark('bk1', 'Mark'), fn('f1', 'n')),
      image,
      table,
      p('', 'end'),
    )
    expect(referenceTargets(e.state.doc)).toEqual([
      { id: 'h1', kind: 'heading', label: 'Intro' },
      { id: 'bk1', kind: 'bookmark', label: 'Mark' },
      { id: 'f1', kind: 'footnote', label: 'Footnote 1' },
      { id: 'im1', kind: 'figure', label: 'Figure 1' },
      { id: 'tb1', kind: 'table', label: 'Table 1' },
    ])
    e.commands.setTextSelection(e.state.doc.content.size - 1)
    const onClose = vi.fn<() => void>()
    await show(<CrossReferenceDialog editor={e} paged={false} onClose={onClose} />)
    const groups = [...dialog()!.querySelectorAll('optgroup')].map((g) => g.label)
    expect(groups).toEqual(['Headings', 'Bookmarks', 'Footnotes', 'Figures', 'Tables'])
    const radios = [...dialog()!.querySelectorAll<HTMLInputElement>('input[type=radio]')]
    // Heading: no number; pageless: no page.
    expect(radios.map((r) => r.disabled)).toEqual([false, true, true])
    await click(button(dialog()!, 'Insert'))
    const refs = nodePositions(e, 'crossReference').map((pos) => e.state.doc.nodeAt(pos)!.attrs)
    expect(refs).toEqual([{ target: 'h1', show: 'text' }])
    expect(onClose).toHaveBeenCalled()
  })

  it('inserts number and page references for numbered targets in paged layout', async () => {
    const e = editorWith(table, p('', 'end'))
    e.commands.setTextSelection(e.state.doc.content.size - 1)
    await show(<CrossReferenceDialog editor={e} paged onClose={() => {}} />)
    const radios = [...dialog()!.querySelectorAll<HTMLInputElement>('input[type=radio]')]
    expect(radios.map((r) => r.disabled)).toEqual([false, false, false])
    // Number, back to Text, then Number again.
    await act(async () => radios[1].click())
    await act(async () => radios[0].click())
    expect(radios[0].checked).toBe(true)
    await act(async () => radios[1].click())
    await click(button(dialog()!, 'Insert'))
    await view!.unmount()
    view = await render(<CrossReferenceDialog editor={e} paged onClose={() => {}} />)
    await act(async () => dialog()!.querySelectorAll<HTMLInputElement>('input[type=radio]')[2].click())
    await click(button(dialog()!, 'Insert'))
    const refs = nodePositions(e, 'crossReference').map((pos) => e.state.doc.nodeAt(pos)!.attrs.show)
    expect(refs.sort()).toEqual(['number', 'page'])
  })

  it('switching to a heading after choosing Number inserts a text reference', async () => {
    const e = editorWith(table, h(2, 'Later', 'h2'), p('', 'end'))
    e.commands.setTextSelection(e.state.doc.content.size - 1)
    await show(<CrossReferenceDialog editor={e} paged={false} onClose={() => {}} />)
    const radios = () => [...dialog()!.querySelectorAll<HTMLInputElement>('input[type=radio]')]
    // First target is the heading (document order); choose the table, then Number, then the heading.
    const select = dialog()!.querySelector('select')!
    expect(select.value).toBe('tb1')
    await act(async () => radios()[1].click())
    await type(select, 'h2')
    expect(radios()[1].disabled).toBe(true)
    await click(button(dialog()!, 'Insert'))
    const pos = nodePositions(e, 'crossReference')[0]
    expect(e.state.doc.nodeAt(pos)!.attrs).toEqual({ target: 'h2', show: 'text' })
  })

  it('explains what to add when nothing can be referenced', async () => {
    const e = editorWith(p('Plain'))
    const onClose = vi.fn<() => void>()
    await show(<CrossReferenceDialog editor={e} paged={false} onClose={onClose} />)
    expect(dialog()!.textContent).toContain('Add headings, bookmarks, images or tables first.')
    expect(button(dialog()!, 'Insert')!.disabled).toBe(true)
    await submit(dialog()!.querySelector('form'))
    expect(nodePositions(e, 'crossReference')).toEqual([])
    await click(button(dialog()!, 'Cancel'))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('CitationDialog', () => {
  it('creates a new source, trims fields and drops unsafe URLs', async () => {
    const e = editorWith(p('Text'))
    e.commands.setTextSelection(5)
    const onClose = vi.fn<() => void>()
    await show(<CitationDialog editor={e} onClose={onClose} />)
    // No sources yet: no picker; the form starts invalid.
    expect(dialog()!.querySelector('select')).toBeNull()
    const insert = button(dialog()!, 'Insert citation')!
    expect(insert.disabled).toBe(true)
    await submit(dialog()!.querySelector('form'))
    expect(nodePositions(e, 'citation')).toEqual([])
    const inputs = [...dialog()!.querySelectorAll<HTMLInputElement>('input')]
    const [author, title, year, publisher, url, page] = inputs
    await type(author, ' Doe, J. ')
    await type(title, ' A Book ')
    await type(year, '2020')
    await type(publisher, 'Pub')
    await type(url, 'javascript:alert(1)')
    await type(page, ' 12 ')
    expect(dialog()!.textContent).toContain('Preview: (Doe, 2020, p.  12 )')
    await click(insert)
    const pos = nodePositions(e, 'citation')[0]
    const attrs = e.state.doc.nodeAt(pos)!.attrs
    expect(attrs).toMatchObject({
      author: 'Doe, J.',
      title: 'A Book',
      year: '2020',
      publisher: 'Pub',
      url: '',
      page: '12',
    })
    expect(attrs.key).toMatch(/^c/)
    expect(onClose).toHaveBeenCalled()
  })

  it('keeps http(s) URLs and reuses an existing source', async () => {
    const e = editorWith(
      para(
        text('See '),
        cite({ key: 'k2', author: 'Zed', year: '1999', title: 'Z' }),
        cite({ key: 'k1', author: 'Amy', year: '2001', title: 'A', url: 'https://a.example' }),
      ),
    )
    e.commands.setTextSelection(e.state.doc.content.size - 1)
    await show(<CitationDialog editor={e} onClose={() => {}} />)
    const select = dialog()!.querySelector('select')!
    // Sorted by author: Amy first, then Zed, then "New source…".
    expect([...select.options].map((o) => o.value)).toEqual(['k1', 'k2', ''])
    expect(select.value).toBe('k1')
    // Existing source: only the page field.
    expect(dialog()!.querySelectorAll('input')).toHaveLength(1)
    await type(dialog()!.querySelector('input'), '7')
    await click(button(dialog()!, 'Insert citation'))
    const last = nodePositions(e, 'citation').map((pos) => e.state.doc.nodeAt(pos)!.attrs)
    expect(last.filter((a) => a.key === 'k1').map((a) => [a.page, a.url])).toEqual([
      ['', 'https://a.example'],
      ['7', 'https://a.example'],
    ])
    await view!.unmount()
    // Switching to "New source…" shows the source fields; an http URL is kept.
    view = await render(<CitationDialog editor={e} onClose={() => {}} />)
    await type(dialog()!.querySelector('select'), '')
    const inputs = [...dialog()!.querySelectorAll<HTMLInputElement>('input')]
    expect(inputs).toHaveLength(6)
    await type(inputs[1], 'Only a title')
    await type(inputs[4], 'http://b.example')
    await click(button(dialog()!, 'Insert citation'))
    const fresh = nodePositions(e, 'citation')
      .map((pos) => e.state.doc.nodeAt(pos)!.attrs)
      .find((a) => a.title === 'Only a title')
    expect(fresh).toMatchObject({ author: '', url: 'http://b.example' })
  })

  it('cancel closes without inserting', async () => {
    const e = editorWith(p('Text'))
    const onClose = vi.fn<() => void>()
    await show(<CitationDialog editor={e} onClose={onClose} />)
    await click(button(dialog()!, 'Cancel'))
    expect(onClose).toHaveBeenCalled()
    expect(nodePositions(e, 'citation')).toEqual([])
  })
})
