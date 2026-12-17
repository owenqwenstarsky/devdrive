// @vitest-environment jsdom
// The DocEditor shell around the text: undo routing between text and session changes, anchors for
// review threads, external model changes, tab switching and the tab strip, link clicks, paint
// format, image uploads from paste, dialogs opened by commands, and permission modes.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Extension } from '@tiptap/core'
import type { Editor } from '@tiptap/react'
import { NodeSelection } from '@tiptap/pm/state'
import { del, set } from '../model/ops'
import type { RichNode } from '../model/richtext'
import type { DocFile } from '../model/v2'
import type { CommentTarget, LiveSession } from '../session/types'
import { trackedAnchors } from './Anchors'
import { findSuggestions, suggesting } from './Suggestions'
import { caretAt, docFile, occurrences, selectText, setValue } from './editor.test-utils'
import { mount5, type Mounted5 } from './editor5.test-utils'
import { doc, h, p } from './testing'

const media = vi.hoisted(() => ({ uploadImages: vi.fn(), insertImages: vi.fn() }))
vi.mock('./Media', async (orig) => ({ ...(await orig<typeof import('./Media')>()), ...media }))
const { detail } = vi.hoisted(() => ({ detail: vi.fn() }))
vi.mock('../../../contracts/src/client', async (orig) => ({
  ...(await orig<typeof import('../../../contracts/src/client')>()),
  detail,
}))
// The print preview prints through an iframe (not in jsdom); a stand-in records what it is given.
vi.mock('./PrintPreview', () => ({
  PrintPreview: (props: {
    title: string
    autoPrint?: boolean
    editor: Editor
    trailing: (ed: Editor) => unknown
    onClose: () => void
  }) => (
    <div
      role="dialog"
      className="print-stub"
      data-title={props.title}
      data-auto={String(!!props.autoPrint)}
    >
      {props.trailing(props.editor) as never}
      <button type="button" onClick={props.onClose}>
        Close preview
      </button>
    </div>
  ),
}))

let m: Mounted5 | null = null
// Animation frames as zero-delay timers, so waiting for a frame does not depend on machine load.
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
    setTimeout(() => cb(performance.now()), 0),
  )
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
})
afterEach(async () => {
  vi.useRealTimers()
  await m?.unmount()
  m = null
  localStorage.clear()
  vi.restoreAllMocks()
  media.uploadImages.mockReset()
  media.insertImages.mockReset()
  detail.mockReset()
  vi.unstubAllGlobals()
})

const twoTabs = (
  a: RichNode = doc(p('First tab text', 'a1')),
  b: RichNode = doc(p('Second tab', 'b1')),
) =>
  docFile(doc(), {
    tabs: [
      { id: 'tab1', title: 'One', doc: a },
      { id: 'tab2', title: 'Two', doc: b },
    ],
  })
const frame = () => act(async () => new Promise((r) => setTimeout(r, 40)))
const text = () => m!.editor().state.doc.textContent
const tabButton = (title: string) =>
  [...m!.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (b) => b.textContent === title,
  )!
const dialog = () => m!.container.querySelector<HTMLElement>('[role="dialog"]')
const dialogTitle = () => {
  const d = dialog()
  return d ? document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent : undefined
}
const escape = () =>
  act(
    async () =>
      void dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  )
const notices = () => m!.notify.mock.calls.map((c) => c[0])
const lastNotice = () => notices().at(-1)
const blur = () => (document.activeElement as HTMLElement | null)?.blur?.()

describe('undo routing', () => {
  it('undoes the most recent kind of change from outside the text and text while typing', async () => {
    m = await mount5({ file: docFile(doc(p('Hello', 'b1'))) })
    const e = m.editor()
    await act(async () => void e.commands.insertContentAt(6, ' world'))
    expect(m.model().tabs[0].doc.content![0].content![0].text).toBe('Hello world')
    await m.run('view.paged')
    expect(m.model().page.mode).toBe('paged')
    blur()
    // The page change was last: undo from outside the text reverts it, not the typing.
    await m.run('edit.undo')
    expect(m.model().page.mode).toBe('pageless')
    expect(text()).toBe('Hello world')
    // Then the text.
    await m.run('edit.undo')
    expect(text()).toBe('Hello')
    // Redo replays in reverse: text first (most recent undo), then the page change.
    await m.run('edit.redo')
    expect(text()).toBe('Hello world')
    expect(m.model().page.mode).toBe('pageless')
    await m.run('edit.redo')
    expect(m.model().page.mode).toBe('paged')
    expect(m.undoCalls).toEqual(['undo', 'redo'])
  })

  it('only undoes the session when there is no text history', async () => {
    m = await mount5({ file: docFile(doc(p('Hello', 'b1'))) })
    const undo = m.registry.get('edit.undo')!
    expect(m.registry.state(undo)).not.toBe(true)
    await m.run('view.paged')
    expect(m.registry.state(undo)).toBe(true)
    await m.run('edit.undo')
    expect(m.model().page.mode).toBe('pageless')
    expect(text()).toBe('Hello')
  })
})

describe('anchors for review threads', () => {
  const target = (over: Partial<Extract<CommentTarget, { kind: 'doc' }>> = {}) =>
    ({ kind: 'doc', tab: 'tab1', quote: 'tab text', ...over }) as CommentTarget

  it('captures, resolves and reveals targets across tabs', async () => {
    m = await mount5({ file: twoTabs() })
    const a = m.anchors()!
    const e = m.editor()
    selectText(e, 'tab text')
    const t = a.capture() as Extract<CommentTarget, { kind: 'doc' }>
    expect(t).toMatchObject({ kind: 'doc', tab: 'tab1', quote: 'tab text' })
    expect(a.resolve(t)).toEqual({ placed: true, label: '“tab text” · One' })
    expect(a.resolve({ kind: 'sheet' } as never)).toEqual({
      placed: false,
      label: 'Not in this document',
    })
    expect(a.resolve({ ...t, tab: 'gone' })).toEqual({ placed: false, label: 'Tab deleted' })

    // A target in the other tab resolves against that tab's stored text.
    const other = {
      kind: 'doc',
      tab: 'tab2',
      quote: 'Second',
      from: { block: 'b1', offset: 0 },
      to: { block: 'b1', offset: 6 },
    } as CommentTarget
    expect(a.resolve(other).placed).toBe(true)
    expect(
      a.resolve({
        ...other,
        quote: 'Missing words',
        from: { block: 'zz', offset: 0 },
        to: { block: 'zz', offset: 3 },
      } as CommentTarget).placed,
    ).toBe(false)

    // Revealing a target in another tab switches to it and selects the text.
    await act(async () => a.reveal(other))
    await frame()
    expect(tabButton('Two').getAttribute('aria-selected')).toBe('true')
    const ed = m.editor()
    expect(ed.state.doc.textBetween(ed.state.selection.from, ed.state.selection.to)).toBe('Second')

    // Non-doc targets are ignored; deleted tabs are reported.
    await act(async () => a.reveal({ kind: 'sheet' } as never))
    await act(async () => a.reveal({ ...t, tab: 'gone' }))
    expect(lastNotice()).toBe('That tab was deleted.')
  })

  it('resolves a target against a tab whose stored text no longer parses as not placed', async () => {
    m = await mount5({
      file: twoTabs(undefined, { type: 'doc', content: [{ type: 'bogus' }] } as RichNode),
    })
    const t = {
      kind: 'doc',
      tab: 'tab2',
      quote: 'x',
      from: { block: 'b1', offset: 0 },
      to: { block: 'b1', offset: 1 },
    } as CommentTarget
    expect(m.anchors()!.resolve(t)).toEqual({ placed: false, label: '“x” · Two' })
  })

  it('highlights targets in the current tab, flashes on reveal and reports lost text', async () => {
    m = await mount5({ file: docFile(doc(p('Alpha beta gamma', 'b1'))) })
    const e = m.editor()
    selectText(e, 'beta')
    const t = m.anchors()!.capture()!
    await act(async () =>
      m!.anchors()!.highlight!([
        { id: 'th1', target: t, active: true },
        { id: 'th2', target: { kind: 'doc', tab: 'other', quote: 'x' } as CommentTarget, active: false },
      ]),
    )
    expect(trackedAnchors(e.state).map((x) => x.id)).toEqual(['th1'])
    caretAt(e, 1)
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    await act(async () => m!.anchors()!.reveal(t))
    expect(e.state.doc.textBetween(e.state.selection.from, e.state.selection.to)).toBe('beta')
    expect(e.view.dom.querySelector('.doc-flash')?.textContent).toBe('beta')
    await act(async () => void vi.advanceTimersByTime(1600))
    expect(e.view.dom.querySelector('.doc-flash')).toBeNull()
    vi.useRealTimers()

    // Delete the commented text: reveal says so.
    await act(async () => m!.anchors()!.highlight!([]))
    await act(async () => void e.commands.setContent(doc(p('Something else', 'b9')) as never))
    await act(async () => m!.anchors()!.reveal(t))
    expect(lastNotice()).toBe('The commented text is no longer in the document.')
  })
})

describe('external changes to the tab', () => {
  it('replaces the text when the stored document changes elsewhere, keeping the caret in range', async () => {
    m = await mount5({ file: docFile(doc(p('Hello world', 'b1'))) })
    const e = m.editor()
    caretAt(e, 10)
    const applied = m.applied.length
    await m.push([set(['tabs', 'tab1', 'doc'], doc(p('Hi', 'b1'), p('There', 'b2')))])
    expect(text()).toBe('HiThere')
    expect(e.state.selection.from).toBeLessThanOrEqual(e.state.doc.content.size)
    // A sync from the model is not echoed back to the session.
    expect(m.applied.length).toBe(applied)
    // The same content again (a new object) changes nothing.
    await m.push([set(['tabs', 'tab1', 'doc'], doc(p('Hi', 'b1'), p('There', 'b2')))])
    expect(text()).toBe('HiThere')
    // Content that does not parse is ignored.
    await m.push([set(['tabs', 'tab1', 'doc'], { type: 'doc', content: [{ type: 'bogus' }] })])
    expect(text()).toBe('HiThere')
  })

  it('persists missing block IDs of a tab when it is shown to an editor, but not to a reader', async () => {
    const noIds: RichNode = doc({ type: 'paragraph', content: [{ type: 'text', text: 'No id' }] })
    m = await mount5({ file: twoTabs(undefined, noIds) })
    await act(async () => tabButton('Two').click())
    await frame()
    const tx = m.applied.at(-1)!
    expect(tx).toMatchObject({ label: 'Edit text', history: false })
    expect(tx.ops[0]).toMatchObject({ p: ['tabs', 'tab2', 'doc'] })
    expect(m.model().tabs[1].doc.content![0].attrs?.id).toMatch(/^b/)
    await m.unmount()
    m = await mount5({
      file: twoTabs(undefined, noIds),
      readOnly: true,
      caps: { edit: false, suggest: false },
    })
    await act(async () => tabButton('Two').click())
    await frame()
    expect(text()).toBe('No id')
    expect(m.applied).toEqual([])
  })
})

describe('tabs', () => {
  it('keeps each tab’s state when switching and reloads a tab changed while away', async () => {
    m = await mount5({ file: twoTabs() })
    const e = m.editor()
    await act(async () => void e.commands.insertContentAt(1, 'Edited '))
    await act(async () => tabButton('Two').click())
    await frame()
    expect(text()).toBe('Second tab')
    await act(async () => tabButton('One').click())
    await frame()
    expect(text()).toBe('Edited First tab text')
    // Selecting the current tab again does nothing.
    await act(async () => tabButton('One').click())
    // Change tab 2 while it is not shown: switching to it shows the stored text, not the cache.
    await act(async () => tabButton('Two').click())
    await frame()
    await act(async () => tabButton('One').click())
    await frame()
    await m.push([set(['tabs', 'tab2', 'doc'], doc(p('Changed remotely', 'b1')))])
    await act(async () => tabButton('Two').click())
    await frame()
    expect(text()).toBe('Changed remotely')
  })

  it('reports a tab whose document cannot be opened', async () => {
    m = await mount5({
      file: twoTabs(undefined, { type: 'doc', content: [{ type: 'bogus' }] } as RichNode),
    })
    await act(async () => tabButton('Two').click())
    expect(notices()).toContain('This tab could not be opened.')
    expect(text()).toBe('First tab text')
  })

  it('keeps suggesting on across tab switches', async () => {
    m = await mount5({ file: twoTabs() })
    await m.run('tools.suggest')
    expect(lastNotice()).toBe('Suggesting: your edits are tracked for review')
    await act(async () => tabButton('Two').click())
    await frame()
    await act(async () => void m!.editor().commands.insertContentAt(1, 'New '))
    expect(findSuggestions(m.editor().state.doc).length).toBe(1)
    expect(suggesting(m.editor().state)).toBe(true)
    await m.run('tools.suggest')
    expect(lastNotice()).toBe('Editing: changes apply directly')
  })

  it('adds, renames, duplicates, moves and deletes tabs through the strip', async () => {
    m = await mount5({ file: docFile(doc(p('Body', 'b1'))) })
    await act(async () =>
      m!.container.querySelector<HTMLButtonElement>('[aria-label="Add tab"]')!.click(),
    )
    await frame()
    expect(m.model().tabs.map((t) => t.title)).toEqual(['Notes', 'Tab 2'])
    expect(tabButton('Tab 2').getAttribute('aria-selected')).toBe('true')
    const menu = async (label: string) => {
      const active = m!.container.querySelector<HTMLButtonElement>('.doc-tab-menu')!
      await act(async () => active.click())
      const item = [...m!.container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (b) => b.textContent === label,
      )!
      await act(async () => item.click())
      await frame()
    }
    // Rename through the dialog.
    await menu('Rename')
    expect(dialogTitle()).toBe('Rename tab')
    const input = dialog()!.querySelector('input')!
    await act(async () => setValue(input, 'Appendix'))
    await act(async () => dialog()!.querySelector('form')!.requestSubmit())
    expect(dialog()).toBeNull()
    expect(m.model().tabs[1].title).toBe('Appendix')
    // Saving an unchanged title changes nothing.
    const before = m.applied.length
    await menu('Rename')
    await act(async () => dialog()!.querySelector('form')!.requestSubmit())
    expect(m.applied.length).toBe(before)
    // Duplicate: a copy after it, shown.
    await menu('Duplicate')
    expect(m.model().tabs.map((t) => t.title)).toEqual(['Notes', 'Appendix', 'Copy of Appendix'])
    expect(tabButton('Copy of Appendix').getAttribute('aria-selected')).toBe('true')
    // Move left.
    await menu('Move left')
    expect(m.model().tabs.map((t) => t.title)).toEqual(['Notes', 'Copy of Appendix', 'Appendix'])
    // Delete, then undo from the notice.
    await menu('Delete')
    expect(m.model().tabs.map((t) => t.title)).toEqual(['Notes', 'Appendix'])
    const [message, action] = m.notify.mock.calls.at(-1)!
    expect(message).toBe('Deleted “Copy of Appendix”')
    await act(async () => action!.run())
    await frame()
    expect(m.model().tabs.map((t) => t.title)).toEqual(['Notes', 'Copy of Appendix', 'Appendix'])
  })

  it('refuses more than 100 tabs', async () => {
    const tabs = Array.from({ length: 100 }, (_, i) => ({
      id: 't' + i,
      title: 'T' + i,
      doc: doc(p('x', 'p' + i)),
    }))
    m = await mount5({ file: docFile(doc(), { tabs }) })
    // The command is disabled at the limit; running it anyway is refused with a notice.
    await act(async () => void (await m!.registry.get('insert.tab')!.run()))
    expect(notices()).toContain('A document can have up to 100 tabs.')
    expect(m.model().tabs.length).toBe(100)
  })
})

describe('navigation', () => {
  it('restores locations announced by the shell', async () => {
    m = await mount5({ file: twoTabs(doc(p('Alpha', 'a1'), p('Beta', 'a2'))) })
    const announce = (detail: unknown) =>
      act(async () => void m!.container.dispatchEvent(new CustomEvent('editor:location', { detail })))
    const scroller = m.container.querySelector<HTMLElement>('.doc-scroll')!
    await announce({ selection: { from: 2, to: 4 }, scroll: { x: 0, y: 40 } })
    expect([m.editor().state.selection.from, m.editor().state.selection.to]).toEqual([2, 4])
    expect(scroller.scrollTop).toBe(40)
    await announce({ selection: { block: 'a2' } })
    expect(m.editor().state.selection.$from.parent.textContent).toBe('Beta')
    await announce({ selection: { from: 3 } })
    expect(m.editor().state.selection.empty).toBe(true)
    await announce(undefined)
    // Another tab: switch, then select the block once it shows.
    await announce({ tab: 'tab2', selection: { block: 'b1' } })
    await frame()
    expect(tabButton('Two').getAttribute('aria-selected')).toBe('true')
    expect(m.editor().state.selection.$from.parent.textContent).toBe('Second tab')
    // A range in another tab.
    await announce({ tab: 'tab1', selection: { from: 8, to: 12 } })
    await frame()
    const sel = m.editor().state.selection
    expect(m.editor().state.doc.textBetween(sel.from, sel.to)).toBe('Beta')
    // An unknown tab is ignored.
    await announce({ tab: 'nope' })
    expect(tabButton('One').getAttribute('aria-selected')).toBe('true')
  })

  it('follows in-document links: plain click while reading, Mod+click while editing', async () => {
    const link = (href: string) => [{ type: 'link', attrs: { href } }]
    const content = doc(
      h(1, 'Target', 'hd1'),
      p('Go', 'l1', link('#hd1')),
      p('Lost', 'l2', link('#missing')),
      p('Empty', 'l3', link('#')),
    )
    m = await mount5({ file: docFile(content) })
    const click = (href: string, init: MouseEventInit = {}) =>
      act(async () => {
        const a = m!.editor().view.dom.querySelector<HTMLAnchorElement>(`a[href="${href}"]`)!
        a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }))
      })
    caretAt(m.editor(), m.editor().state.doc.content.size - 1)
    // Editing: a plain click does not follow.
    await click('#hd1')
    expect(m.editor().state.selection.$from.parent.textContent).toBe('Empty')
    await click('#hd1', { ctrlKey: true })
    expect(m.editor().state.selection.$from.parent.textContent).toBe('Target')
    await click('#missing', { metaKey: true })
    expect(lastNotice()).toBe('That heading or bookmark is no longer in this tab.')
    // An empty fragment does nothing.
    await click('#', { metaKey: true })
    expect(m.notify).toHaveBeenCalledTimes(1)
    await m.unmount()

    // Reading: plain clicks follow, and cross-references always do.
    const withXref = doc(h(1, 'Target', 'hd1'), p('Go', 'l1', link('#hd1')), {
      type: 'paragraph',
      attrs: { id: 'x1' },
      content: [{ type: 'crossReference', attrs: { target: 'hd1' } }],
    })
    m = await mount5({ file: docFile(withXref), readOnly: true, caps: { edit: false, suggest: false } })
    caretAt(m.editor(), m.editor().state.doc.content.size - 1)
    await click('#hd1')
    expect(m.editor().state.selection.$from.parent.textContent).toBe('Target')
    caretAt(m.editor(), m.editor().state.doc.content.size - 1)
    const xref = m.editor().view.dom.querySelector<HTMLAnchorElement>('a.doc-xref')!
    expect(xref.dataset.target).toBe('hd1')
    await act(
      async () => void xref.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
    )
    expect(m.editor().state.selection.from).toBeLessThan(10)
    // Clicking outside a link is ignored.
    await act(
      async () =>
        void m!
          .editor()
          .view.dom.querySelector('h1')!
          .dispatchEvent(new MouseEvent('click', { bubbles: true })),
    )
  })

  it('opens the footnote dialog when a footnote marker is clicked while editing', async () => {
    const content = doc({
      type: 'paragraph',
      attrs: { id: 'f1' },
      content: [
        { type: 'text', text: 'Claim' },
        { type: 'footnoteReference', attrs: { id: 'fn1', note: 'Source' } },
      ],
    })
    m = await mount5({ file: docFile(content) })
    const e = m.editor()
    const pos = 6
    const node = e.state.doc.nodeAt(pos)!
    expect(node.type.name).toBe('footnoteReference')
    const handled = await act(async () =>
      e.view.someProp('handleClickOn', (f) => f(e.view, pos, node, 1, new MouseEvent('click'), true)),
    )
    expect(handled).toBe(true)
    expect(dialog()).not.toBeNull()
    // Other nodes are left to ProseMirror.
    const para = e.state.doc.child(0)
    expect(
      e.view.someProp('handleClickOn', (f) => f(e.view, 0, para, 0, new MouseEvent('click'), false)),
    ).toBeFalsy()
  })
})

describe('paint format', () => {
  it('applies the captured format to the next pointer selection, and Escape cancels', async () => {
    const content = doc(p('Bold', 'a', [{ type: 'bold' }]), p('Plain words', 'b'))
    m = await mount5({ file: docFile(content) })
    const e = m.editor()
    const root = m.container.querySelector('.doc-editor')!
    caretAt(e, 2)
    await m.run('format.paint')
    expect(root.classList.contains('is-painting')).toBe(true)
    selectText(e, 'Plain')
    await act(async () => {
      e.view.dom.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 0))
    })
    const plain = e.state.doc.child(1).firstChild!
    expect(plain.text).toBe('Plain')
    expect(plain.marks.map((x) => x.type.name)).toEqual(['bold'])
    expect(root.classList.contains('is-painting')).toBe(false)

    await m.run('format.paint')
    expect(root.classList.contains('is-painting')).toBe(true)
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })))
    expect(root.classList.contains('is-painting')).toBe(true)
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(root.classList.contains('is-painting')).toBe(false)
  })
})

describe('images from paste', () => {
  const paste = (files: File[]) =>
    act(async () => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        value: { files, types: ['Files'], getData: () => '' },
      })
      m!.editor().view.dom.dispatchEvent(event)
      await new Promise((r) => setTimeout(r, 0))
    })
  const png = (name: string) => new File(['x'], name, { type: 'image/png' })

  it('uploads pasted images and inserts them', async () => {
    m = await mount5({ file: docFile(doc(p('Text', 'b1'))) })
    const refresh = vi.spyOn(m.host, 'refresh').mockRejectedValue(new Error('later'))
    media.uploadImages.mockResolvedValue([{ item: 'img1', name: 'a.png' }])
    await paste([png('a.png')])
    expect(notices()).toContain('Uploading image…')
    expect(media.uploadImages).toHaveBeenCalledWith([expect.any(File)], null, [])
    expect(media.insertImages).toHaveBeenCalledWith(m.editor(), [{ item: 'img1', name: 'a.png' }], {
      pos: undefined,
      resolve: expect.any(Function),
    })
    expect(refresh).toHaveBeenCalled()
    await paste([png('a.png'), png('b.png')])
    expect(notices()).toContain('Uploading 2 images…')
  })

  it('reports uploads that fail or cannot be found afterwards', async () => {
    m = await mount5({ file: docFile(doc(p('Text', 'b1'))) })
    media.uploadImages.mockResolvedValueOnce([])
    await paste([png('a.png')])
    expect(lastNotice()).toBe(
      'Image upload failed: The image could not be found after upload. Insert it from Drive.',
    )
    media.uploadImages.mockRejectedValueOnce(new Error(''))
    await paste([png('a.png')])
    expect(lastNotice()).toBe('Image upload failed: unknown error')
    expect(media.insertImages).not.toHaveBeenCalled()
  })

  it('opens the replace dialog when an image placeholder asks for it', async () => {
    m = await mount5({ file: docFile(doc(p('Text', 'b1'))) })
    const root = m.container.querySelector('.doc-editor')!
    await act(async () => void root.dispatchEvent(new CustomEvent('doc-image-replace', { detail: {} })))
    expect(dialog()).toBeNull()
    await act(
      async () => void root.dispatchEvent(new CustomEvent('doc-image-replace', { detail: { pos: 0 } })),
    )
    expect(dialog()).not.toBeNull()
    await escape()
    expect(dialog()).toBeNull()
  })
})

describe('commands that open dialogs and panels', () => {
  it('opens and closes each dialog', async () => {
    const content = doc(
      h(1, 'Heading', 'hd'),
      p('Some text here', 'b1'),
      { type: 'image', attrs: { id: 'im', src: 'https://example.com/a.png' } },
      p('', 'b2'),
    )
    m = await mount5({ file: docFile(content) })
    const e = m.editor()
    detail.mockReturnValue(new Promise(() => {}))
    const cases: [string, string][] = [
      ['file.pageSetup', 'Page setup'],
      ['tools.wordCount', 'Word count'],
      ['insert.bookmark', 'Bookmark'],
      ['insert.crossReference', 'Cross-reference'],
      ['insert.citation', 'Citation'],
      ['file.importMarkdown', 'Import Markdown'],
      ['file.exportMarkdown', 'Download as Markdown'],
      ['tools.compare', 'Compare versions'],
      ['insert.image', ''],
      ['insert.imageDrive', ''],
      ['insert.imageUrl', ''],
    ]
    for (const [id, title] of cases) {
      caretAt(e, 3)
      await m.run(id)
      expect(dialog(), id).not.toBeNull()
      if (title) expect(dialogTitle(), id).toBe(title)
      await escape()
      expect(dialog(), id).toBeNull()
    }
    // Alt text for the selected image.
    await act(async () => {
      let pos = -1
      e.state.doc.forEach((n, off) => {
        if (n.type.name === 'image') pos = off
      })
      e.view.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, pos)))
    })
    await m.run('image.alt')
    expect(dialogTitle()).toBe('Alt text')
    await escape()
  })

  it('inserts a table from the dialog', async () => {
    m = await mount5({ file: docFile(doc(p('Text', 'b1'))) })
    caretAt(m.editor(), 3)
    await m.run('insert.table')
    expect(dialogTitle()).toBe('Insert table')
    await act(async () => dialog()!.querySelector<HTMLButtonElement>('[aria-label="2 by 4"]')!.click())
    expect(dialog()).toBeNull()
    expect(m.editor().state.doc.content.content.some((n) => n.type.name === 'table')).toBe(true)
  })

  it('opens the link editor, panels, the ruler and the print preview', async () => {
    m = await mount5({ file: twoTabs(doc(p('Some text', 'a1'))) })
    selectText(m.editor(), 'Some')
    await m.run('insert.link')
    expect(m.container.querySelector('.doc-link-popover input, .doc-popover input')).not.toBeNull()
    await m.run('view.outline')
    await m.run('view.suggestions')
    expect(m.openPanel.mock.calls.map((c) => c[0])).toEqual(['outline', 'suggestions'])
    // The ruler setting is remembered.
    await m.run('view.ruler')
    expect(localStorage.getItem('devdrive.docs.ruler')).toBe('1')
    expect(m.container.querySelector('.doc-ruler')).not.toBeNull()
    await m.run('view.ruler')
    expect(localStorage.getItem('devdrive.docs.ruler')).toBe('0')
    expect(m.container.querySelector('.doc-ruler')).toBeNull()
    // Print: the preview opens with printing requested and the tab in the title.
    await m.run('file.print')
    const stub = m.container.querySelector<HTMLElement>('.print-stub')!
    expect(stub.dataset.auto).toBe('true')
    expect(stub.dataset.title).toBe('Notes – One')
    await act(async () => stub.querySelector('button')!.click())
    expect(m.container.querySelector('.print-stub')).toBeNull()
    await m.run('file.printPreview')
    expect(m.container.querySelector<HTMLElement>('.print-stub')!.dataset.auto).toBe('false')
  })

  it('works without storage for the ruler setting', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    m = await mount5({ file: docFile(doc(p('Text', 'b1'))) })
    expect(m.container.querySelector('.doc-ruler')).toBeNull()
    await m.run('view.ruler')
    expect(m.container.querySelector('.doc-ruler')).not.toBeNull()
  })

  it('asks for a comment from the threads panel', async () => {
    m = await mount5({ file: docFile(doc(p('Some text', 'b1'))) })
    selectText(m.editor(), 'Some')
    await m.run('insert.comment')
    expect(m.openPanel).toHaveBeenCalledWith('threads')
  })

  it('accepts and rejects all suggestions', async () => {
    m = await mount5({ file: docFile(doc(p('Hello', 'b1'))) })
    await m.run('tools.suggest')
    await act(async () => void m!.editor().commands.insertContentAt(6, ' there'))
    await m.run('tools.rejectAll')
    expect(text()).toBe('Hello')
    await act(async () => void m!.editor().commands.insertContentAt(6, ' again'))
    await m.run('tools.acceptAll')
    expect(text()).toBe('Hello again')
    expect(findSuggestions(m.editor().state.doc)).toEqual([])
  })

  it('renders the outline and suggestions panels for the editor', async () => {
    m = await mount5({ file: docFile(doc(h(1, 'Intro', 'h1'), p('Text', 'b1'))) })
    const outline = await m.renderPanel('outline')
    expect(outline.querySelector('.doc-outline-link')?.textContent).toBe('Intro')
    const suggestions = await m.renderPanel('suggestions')
    expect(suggestions.textContent).toContain('No suggestions.')
    // Switching the view mode marks the editor for the preview styles.
    await act(async () => setValue(suggestions.querySelector('select')!, 'original'))
    expect(m.container.querySelector('.doc-editor')!.getAttribute('data-suggest-view')).toBe('original')
  })
})

describe('permissions', () => {
  it('shows a read-only document without editing controls', async () => {
    m = await mount5({
      file: docFile(doc(p('Read me', 'b1'))),
      readOnly: true,
      caps: { edit: false, suggest: false, comment: false },
    })
    const root = m.container.querySelector('.doc-editor')!
    expect(root.getAttribute('data-readonly')).toBe('true')
    expect(m.editor().isEditable).toBe(false)
    expect(m.container.querySelector('[aria-label="Add tab"]')).toBeNull()
    expect(m.container.querySelector('.doc-mode-note')).toBeNull()
  })

  it('tracks every change as a suggestion for commenters who may suggest', async () => {
    m = await mount5({
      file: docFile(doc(p('Hello', 'b1'))),
      readOnly: true,
      caps: { edit: false, suggest: true },
    })
    expect(m.container.querySelector('.doc-mode-note')?.textContent).toContain(
      'You can suggest changes.',
    )
    expect(m.editor().isEditable).toBe(true)
    await act(async () => void m!.editor().commands.insertContentAt(6, ' there'))
    expect(findSuggestions(m.editor().state.doc).length).toBe(1)
    // Suggesting cannot be turned off.
    const cmd = m.registry.get('tools.suggest')!
    await act(async () => void (await cmd.run()))
    expect(notices()).not.toContain('Editing: changes apply directly')
    // Without comment rights, comments are refused.
    await m.rerender({ caps: { edit: false, suggest: true, comment: false } })
    selectText(m.editor(), 'Hello')
    await act(async () => void (await m!.registry.get('insert.comment')!.run()))
    expect(lastNotice()).toBe('You can’t comment on this file.')
  })

  it('follows permission changes while open', async () => {
    m = await mount5({ file: docFile(doc(p('Hello', 'b1'))) })
    expect(m.editor().isEditable).toBe(true)
    await m.rerender({ readOnly: true, caps: { edit: false, suggest: false } })
    expect(m.editor().isEditable).toBe(false)
    await m.rerender({ readOnly: false, caps: { edit: true, suggest: true } })
    expect(m.editor().isEditable).toBe(true)
  })
})

describe('more editor paths', () => {
  it('falls back to the first tab when the open tab is deleted elsewhere', async () => {
    m = await mount5({ file: twoTabs() })
    await act(async () => tabButton('Two').click())
    await frame()
    expect(text()).toBe('Second tab')
    await m.push([del(['tabs'], 'tab2')])
    await frame()
    expect(tabButton('One').getAttribute('aria-selected')).toBe('true')
    expect(text()).toBe('First tab text')
  })

  it('jumps to bookmarks inside a paragraph', async () => {
    const content = doc(p('Go', 'l1', [{ type: 'link', attrs: { href: '#bm1' } }]), {
      type: 'paragraph',
      attrs: { id: 'p2' },
      content: [
        { type: 'text', text: 'Here ' },
        { type: 'bookmark', attrs: { id: 'bm1', name: 'Spot' } },
      ],
    })
    m = await mount5({ file: docFile(content), readOnly: true, caps: { edit: false, suggest: false } })
    await act(
      async () =>
        void m!
          .editor()
          .view.dom.querySelector('a[href="#bm1"]')!
          .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
    )
    const sel = m.editor().state.selection
    expect(m.editor().state.doc.nodeAt(sel.from)?.type.name).toBe('bookmark')
  })

  it('toggles paint format off when started twice, and undo with no history does nothing', async () => {
    m = await mount5({ file: docFile(doc(p('Text', 'b1'))) })
    caretAt(m.editor(), 2)
    const root = m.container.querySelector('.doc-editor')!
    await m.run('format.paint')
    await m.run('format.paint')
    expect(root.classList.contains('is-painting')).toBe(false)
    await act(async () => void (await m!.registry.get('edit.undo')!.run()))
    await act(async () => void (await m!.registry.get('edit.redo')!.run()))
    expect(m.undoCalls).toEqual([])
    expect(text()).toBe('Text')
  })

  it('edits a footnote from the footnotes list', async () => {
    const content = doc({
      type: 'paragraph',
      attrs: { id: 'f1' },
      content: [
        { type: 'text', text: 'Claim' },
        { type: 'footnoteReference', attrs: { id: 'fn1', note: 'Source' } },
      ],
    })
    m = await mount5({ file: docFile(content) })
    const edit = m.container.querySelector<HTMLButtonElement>('[title="Edit footnote"]')!
    await act(async () => edit.click())
    expect(dialog()).not.toBeNull()
  })

  it('opens the word count from the status bar and shows the suggesting mode there', async () => {
    m = await mount5({ file: docFile(doc(p('Three little words', 'b1'))) })
    await m.run('tools.suggest')
    const status = await m.renderStatus('doc-stats')
    expect(status.querySelector('.doc-status-mode')?.textContent).toBe('Suggesting')
    const count = status.querySelector<HTMLButtonElement>('.doc-status-count')!
    expect(count.textContent).toBe('3 words')
    await act(async () => count.click())
    expect(dialogTitle()).toBe('Word count')
  })

  it('applies page setup through the session', async () => {
    m = await mount5({ file: docFile(doc(p('Text', 'b1'))) })
    await m.run('file.pageSetup')
    const paged = [...dialog()!.querySelectorAll<HTMLInputElement>('input[name="mode"]')][0]
    await act(async () => paged.click())
    await act(async () => dialog()!.querySelector('form')!.requestSubmit())
    expect(dialog()).toBeNull()
    expect(m.model().page.mode).toBe('paged')
    expect(m.applied.at(-1)?.label).toBe('Page setup')
  })

  it('titles the print preview with the file name alone for a single tab', async () => {
    m = await mount5({ file: docFile(doc(p('Text', 'b1'))) })
    await m.run('file.printPreview')
    expect(m.container.querySelector<HTMLElement>('.print-stub')!.dataset.title).toBe('Notes')
  })
})

describe('live editing', () => {
  const bound = new Map<string, Extension>()
  const live = (): LiveSession => ({
    status: 'live',
    peers: [],
    pending: 0,
    seq: 0,
    setPresence: () => {},
    // The room hands out one extension per tab (a new one each call would recreate the editor).
    textExtension: (tab) => {
      if (!bound.has(tab)) bound.set(tab, Extension.create({ name: 'liveText-' + tab }))
      return bound.get(tab)
    },
    conflicts: [],
    resolveConflict: () => {},
  })

  it('binds the room extension per tab and leaves text sync to the room', async () => {
    m = await mount5({ file: twoTabs(), live: live() })
    const e = m.editor()
    expect(e.extensionManager.extensions.some((x) => x.name === 'liveText-tab1')).toBe(true)
    // Model changes to the text come from the room's steps: the editor is not replaced.
    await m.push([set(['tabs', 'tab1', 'doc'], doc(p('From the model', 'a1')))])
    expect(text()).toBe('First tab text')
    // A tab switch recreates the editor bound to the new tab.
    await act(async () => tabButton('Two').click())
    await frame()
    expect(m.editor().extensionManager.extensions.some((x) => x.name === 'liveText-tab2')).toBe(true)
    expect(text()).toBe('Second tab')
  })
})

// Positions helper kept for clarity in assertions above.
void occurrences
void ({} as DocFile)
