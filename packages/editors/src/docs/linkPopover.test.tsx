// @vitest-environment jsdom
// Link popover: viewing, opening (in-app, confirmed external, unsafe), copying, editing, creating and
// removing links, plus the pure href helpers.
import { act, useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import type { RichNode } from '../model/richtext'
import { COPY_FAILED } from '../../../ui/src/platform'
import { button, click, type } from './editor.test-utils'
import {
  activateLink,
  appPath,
  LinkPopover,
  linkTargets,
  normalizeHref,
  openExternal,
} from './LinkPopover'
import { attachedEditor, dispose, key, render, submit, type Rendered } from './media.test-utils'
import { doc, h, p } from './testing'

beforeAll(() => {
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
})

const text = (t: string, marks?: RichNode['marks']): RichNode => ({
  type: 'text',
  text: t,
  ...(marks ? { marks } : {}),
})
const link = (href: string) => ({ type: 'link', attrs: { href } })
const para = (...content: RichNode[]): RichNode => ({ type: 'paragraph', content })

let ed: Editor | null = null
let view: Rendered | null = null
afterEach(async () => {
  await view?.unmount()
  view = null
  if (ed) dispose(ed)
  ed = null
  vi.restoreAllMocks()
})

/** An editor whose positions map to distinct viewport coordinates (jsdom has no layout). */
function editorWith(...content: RichNode[]) {
  const e = (ed = attachedEditor(doc(...content)))
  e.view.coordsAtPos = (pos: number) => ({
    top: 10 + pos,
    bottom: 30 + pos,
    left: 5 * pos,
    right: 5 * pos + 1,
  })
  return e
}
const caret = (e: Editor, pos: number, to = pos) =>
  act(async () => {
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, pos, to)))
  })

type Spies = {
  jump: ReturnType<typeof vi.fn<(id: string) => void>>
  go: ReturnType<typeof vi.fn<(path: string) => void>>
  setEditing: ReturnType<typeof vi.fn<(on: boolean) => void>>
}
function Popover({
  editor,
  spies,
  editable = true,
  startEditing = false,
  request,
}: {
  editor: Editor
  spies: Spies
  editable?: boolean
  startEditing?: boolean
  request?: { href: string } | null
}) {
  const [editing, setEditing] = useState(startEditing)
  return (
    <LinkPopover
      editor={editor}
      editing={editing}
      setEditing={(on) => {
        spies.setEditing(on)
        setEditing(on)
      }}
      editable={editable}
      jump={spies.jump}
      go={spies.go}
      request={request}
    />
  )
}
/** Text runs of block `i` as [text, mark summaries] (link marks as link:<href>). */
function runs(e: Editor, i = 0) {
  return ((e.getJSON().content![i].content ?? []) as RichNode[]).map((n) => [
    n.text,
    (n.marks ?? []).map((m) => (m.type === 'link' ? 'link:' + String(m.attrs!.href) : m.type)),
  ])
}
const spiesOf = (): Spies => ({ jump: vi.fn(), go: vi.fn(), setEditing: vi.fn() })
const popover = () => document.querySelector<HTMLElement>('.doc-link-view')
const editorForm = () => document.querySelector<HTMLFormElement>('.doc-link-edit')

describe('href helpers', () => {
  it('normalizes typed addresses', () => {
    expect(normalizeHref('   ')).toBeNull()
    expect(normalizeHref('https://example.org/x')).toBe('https://example.org/x')
    expect(normalizeHref('example.org/path?q=1')).toBe('https://example.org/path?q=1')
    expect(normalizeHref('localhost.dev:8080')).toBe('https://localhost.dev:8080')
    expect(normalizeHref('ann@example.org')).toBe('mailto:ann@example.org')
    expect(normalizeHref('not a link')).toBeNull()
    expect(normalizeHref('javascript:alert(1)')).toBeNull()
  })

  it('maps internal links to in-app paths', () => {
    const origin = 'https://drive.example'
    expect(appPath('/files/abc', origin)).toBe('/files/abc')
    expect(appPath('//evil.example/x', origin)).toBeNull()
    expect(appPath('devdrive:item-1', origin)).toBe('/files/item-1')
    expect(appPath('https://drive.example/files/a?x=1#b', origin)).toBe('/files/a?x=1#b')
    expect(appPath('https://other.example/files/a', origin)).toBeNull()
    expect(appPath('#heading', origin)).toBeNull()
    expect(appPath('https://[bad', origin)).toBeNull()
    // Defaults to the page origin.
    expect(appPath(location.origin + '/files/z')).toBe('/files/z')
  })

  it('activates internal links in the app and returns others for confirmation', () => {
    const go = vi.fn<(path: string) => void>()
    expect(activateLink('devdrive:abc', go, 'https://drive.example')).toBeNull()
    expect(go).toHaveBeenLastCalledWith('/files/abc')
    // An in-document anchor is internal but has no app path: handled, nothing navigates.
    expect(activateLink('#h1', go, 'https://drive.example')).toBeNull()
    expect(go).toHaveBeenCalledTimes(1)
    expect(activateLink('https://example.org', go, 'https://drive.example')).toBe('https://example.org')
    expect(activateLink(location.origin + '/files/q', go)).toBeNull()
    expect(go).toHaveBeenLastCalledWith('/files/q')
  })

  it('opens external links without opener access', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    openExternal('https://example.org')
    expect(open).toHaveBeenCalledWith('https://example.org', '_blank', 'noopener,noreferrer')
  })

  it('lists headings with IDs and bookmarks as link targets', () => {
    const e = editorWith(
      h(1, 'Intro', 'h1'),
      h(2, '', 'h2'),
      h(2, 'No id'),
      para(text('x'), { type: 'bookmark', attrs: { id: 'bk1', name: '' } }),
      para({ type: 'bookmark', attrs: { id: null, name: 'skipped' } }),
    )
    expect(linkTargets(e.state.doc)).toEqual([
      { href: '#h1', label: 'Intro', kind: 'heading' },
      { href: '#h2', label: 'Untitled heading', kind: 'heading' },
      { href: '#bk1', label: 'Bookmark', kind: 'bookmark' },
    ])
  })
})

describe('LinkPopover viewing', () => {
  it('shows nothing outside a link', async () => {
    const e = editorWith(p('Plain text'))
    await caret(e, 3)
    view = await render(<Popover editor={e} spies={spiesOf()} />)
    expect(view.el.innerHTML).toBe('')
  })

  it('shows nothing when the selection cannot be measured', async () => {
    const e = editorWith(para(text('site', [link('https://example.org')])))
    e.view.coordsAtPos = () => {
      throw new Error('no layout')
    }
    await caret(e, 2)
    view = await render(<Popover editor={e} spies={spiesOf()} startEditing />)
    expect(view.el.innerHTML).toBe('')
  })

  it('confirms external links, cancels with Escape or Cancel, opens with Open', async () => {
    const e = editorWith(para(text('Go '), text('site', [link('https://example.org/page')])))
    const spies = spiesOf()
    view = await render(<Popover editor={e} spies={spies} />)
    await caret(e, 5)
    const anchor = popover()!.querySelector<HTMLAnchorElement>('.doc-link-href')!
    expect(anchor.textContent).toBe('https://example.org/page')
    expect(popover()!.style.top).toBe(`${30 + 5 + 8}px`)
    await click(anchor)
    const prompt = () => popover()!.querySelector<HTMLElement>('.doc-link-confirm')
    expect(prompt()!.textContent).toContain('Open example.org? This link leaves DevDrive.')
    expect(document.activeElement?.textContent).toBe('Open')
    await key(prompt()!, 'a') // other keys do nothing
    expect(prompt()).not.toBeNull()
    await key(prompt()!, 'Escape')
    expect(prompt()).toBeNull()
    await click(button(popover()!, 'Open link'))
    await click(button(prompt()!, 'Cancel'))
    expect(prompt()).toBeNull()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await click(button(popover()!, 'Open link'))
    await click(button(prompt()!, 'Open'))
    expect(open).toHaveBeenCalledWith('https://example.org/page', '_blank', 'noopener,noreferrer')
    expect(prompt()).toBeNull()
    expect(spies.go).not.toHaveBeenCalled()
  })

  it('navigates in-app links through the host without confirming', async () => {
    const e = editorWith(para(text('Spec', [link('/files/abc')])))
    const spies = spiesOf()
    view = await render(<Popover editor={e} spies={spies} />)
    await caret(e, 2)
    await click(popover()!.querySelector('.doc-link-href'))
    expect(spies.go).toHaveBeenCalledWith('/files/abc')
    expect(popover()!.querySelector('.doc-link-confirm')).toBeNull()
  })

  it('jumps to headings for #anchors and names missing targets', async () => {
    const e = editorWith(
      h(1, 'Intro', 'h1'),
      para(text('see', [link('#h1')]), text(' and '), text('gone', [link('#nope')])),
    )
    const spies = spiesOf()
    view = await render(<Popover editor={e} spies={spies} />)
    const at = e.state.doc.child(0).nodeSize + 2
    await caret(e, at)
    const anchor = popover()!.querySelector<HTMLAnchorElement>('.doc-link-href')!
    expect(anchor.textContent).toBe('Intro')
    // No "Open link" button for in-document anchors.
    expect(button(popover()!, 'Open link')).toBeNull()
    await click(anchor)
    expect(spies.jump).toHaveBeenCalledWith('h1')
    await caret(e, at + 'see and '.length + 1)
    expect(popover()!.querySelector('.doc-link-href')!.textContent).toBe('Missing heading')
  })

  it('shows unsafe requested links as not openable', async () => {
    const e = editorWith(para(text('x', [link('https://example.org')])))
    await caret(e, 1, 2)
    view = await render(
      <Popover editor={e} spies={spiesOf()} request={{ href: 'ftp://files.example' }} />,
    )
    const prompt = popover()!.querySelector<HTMLElement>('.doc-link-confirm')!
    expect(prompt.textContent).toContain('This link can’t be opened.')
    expect(button(prompt, 'Open')).toBeNull()
    expect(document.activeElement?.textContent).toBe('Cancel')
  })

  it('copies the address, and selects it when the clipboard refuses', async () => {
    const e = editorWith(para(text('site', [link('https://example.org')])))
    const writeText = vi.fn<(t: string) => Promise<void>>().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    view = await render(<Popover editor={e} spies={spiesOf()} />)
    await caret(e, 2)
    await click(button(popover()!, 'Copy link'))
    expect(writeText).toHaveBeenCalledWith('https://example.org')
    expect(button(popover()!, 'Link copied')).not.toBeNull()
    writeText.mockRejectedValue(new Error('denied'))
    await click(button(popover()!, 'Link copied'))
    expect(button(popover()!, COPY_FAILED)).not.toBeNull()
    expect(document.getSelection()?.toString()).toBe('https://example.org')
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  })

  it('hides edit and remove for viewers', async () => {
    const e = editorWith(para(text('site', [link('https://example.org')])))
    view = await render(<Popover editor={e} spies={spiesOf()} editable={false} />)
    await caret(e, 2)
    expect(popover()).not.toBeNull()
    expect(button(popover()!, 'Edit link')).toBeNull()
    expect(button(popover()!, 'Remove link')).toBeNull()
  })

  it('removes the whole link, including adjacent parts with other marks', async () => {
    const e = editorWith(
      para(
        text('Go '),
        text('bold', [{ type: 'bold' }, link('https://example.org')]),
        text('plain', [link('https://example.org')]),
        text(' after'),
      ),
    )
    view = await render(<Popover editor={e} spies={spiesOf()} />)
    await caret(e, 5)
    await click(button(popover()!, 'Remove link'))
    expect(e.isActive('link')).toBe(false)
    const json = JSON.stringify(e.getJSON())
    expect(json).not.toContain('"link"')
    expect(e.state.doc.textContent).toBe('Go boldplain after')
  })

  it('finds a link starting right after a selection start', async () => {
    const e = editorWith(para(text('Go '), text('site', [link('https://example.org')])))
    view = await render(<Popover editor={e} spies={spiesOf()} />)
    // Selection from the link's start: $from has no link mark, the next character does.
    await caret(e, 4, 8)
    expect(popover()!.querySelector('.doc-link-href')!.textContent).toBe('https://example.org')
  })

  it('hides while the link is scrolled out of view but keeps the editor, clamped', async () => {
    const e = editorWith(para(text('site', [link('https://example.org')])))
    const scroller = document.createElement('div')
    scroller.className = 'doc-scroll'
    const host = e.view.dom.parentElement!
    host.replaceWith(scroller)
    scroller.append(host)
    scroller.getBoundingClientRect = () => new DOMRect(0, 100, 800, 400)
    const spies = spiesOf()
    view = await render(<Popover editor={e} spies={spies} />)
    await caret(e, 2)
    expect(popover()).toBeNull()
    await view.rerender(<Popover editor={e} spies={spies} startEditing />)
    await view.unmount()
    view = await render(<Popover editor={e} spies={spies} startEditing />)
    await caret(e, 3)
    expect(editorForm()!.style.top).toBe('104px')
    scroller.replaceWith(host)
  })
})

describe('LinkPopover editing', () => {
  it('edits the address of an existing link keeping its text', async () => {
    const e = editorWith(para(text('Go '), text('site', [link('https://old.example')])))
    const spies = spiesOf()
    view = await render(<Popover editor={e} spies={spies} />)
    await caret(e, 5)
    await click(button(popover()!, 'Edit link'))
    expect(spies.setEditing).toHaveBeenCalledWith(true)
    const [textInput, hrefInput] = [...editorForm()!.querySelectorAll('input')]
    expect(textInput.value).toBe('site')
    expect(hrefInput.value).toBe('https://old.example')
    expect(document.activeElement).toBe(hrefInput)
    await type(hrefInput, 'new.example')
    await submit(editorForm())
    expect(runs(e)).toEqual([
      ['Go ', []],
      ['site', ['link:https://new.example']],
    ])
    expect(spies.setEditing).toHaveBeenLastCalledWith(false)
    expect(e.state.selection.from).toBe(8)
  })

  it('replaces the text when it changes and keeps the surrounding formatting', async () => {
    // Formatting is taken from just before the link (see the report: formatting only on the link
    // itself is not kept).
    const e = editorWith(
      para(text('Go ', [{ type: 'bold' }]), text('site', [{ type: 'bold' }, link('https://a.example')])),
    )
    await caret(e, 5)
    view = await render(<Popover editor={e} spies={spiesOf()} startEditing />)
    const [textInput] = [...editorForm()!.querySelectorAll('input')]
    await type(textInput, 'Website')
    await submit(editorForm())
    expect(runs(e)).toEqual([
      ['Go ', ['bold']],
      ['Website', ['link:https://a.example', 'bold']],
    ])
  })

  it('creates a link on the selection and rejects invalid addresses', async () => {
    const e = editorWith(p('Read the docs'))
    const spies = spiesOf()
    await caret(e, 10, 14)
    view = await render(<Popover editor={e} spies={spies} startEditing />)
    const [textInput, hrefInput] = [...editorForm()!.querySelectorAll('input')]
    expect(textInput.value).toBe('docs')
    const apply = button(editorForm()!, 'Apply')!
    expect(apply.disabled).toBe(true)
    await type(hrefInput, 'not a link')
    await submit(editorForm())
    const alert = editorForm()!.querySelector('[role="alert"]')!
    expect(alert.textContent).toBe('Enter a web address, email address or choose a heading')
    expect(hrefInput.getAttribute('aria-invalid')).toBe('true')
    await type(hrefInput, 'ann@example.org')
    expect(editorForm()!.querySelector('[role="alert"]')).toBeNull()
    await click(apply)
    expect(runs(e)).toEqual([
      ['Read the ', []],
      ['docs', ['link:mailto:ann@example.org']],
    ])
  })

  it('suggests headings and bookmarks and links to the chosen one', async () => {
    const e = editorWith(
      h(1, 'Introduction', 'h1'),
      para(text('x'), { type: 'bookmark', attrs: { id: 'bk1', name: 'Intro notes' } }),
      p('', 'end'),
    )
    await caret(e, e.state.doc.content.size - 1)
    view = await render(<Popover editor={e} spies={spiesOf()} startEditing />)
    const [, hrefInput] = [...editorForm()!.querySelectorAll('input')]
    await type(hrefInput, '#intro')
    const options = [...editorForm()!.querySelectorAll('[role="option"] button')]
    expect(options.map((o) => o.textContent)).toEqual(['Heading Introduction', 'Bookmark Intro notes'])
    // Addresses with a dot or slash are not searched.
    await type(hrefInput, 'intro.example')
    expect(editorForm()!.querySelector('[role="listbox"]')).toBeNull()
    await type(hrefInput, 'notes')
    await click(editorForm()!.querySelector('[role="option"] button'))
    expect(runs(e, 2)).toEqual([['Intro notes', ['link:#bk1']]])
  })

  it('links an empty selection with the typed address as its text, and closes with Escape or Cancel', async () => {
    const e = editorWith(p('', 'only'))
    const spies = spiesOf()
    await caret(e, 1)
    view = await render(<Popover editor={e} spies={spies} startEditing />)
    await key(editorForm()!, 'x')
    expect(editorForm()).not.toBeNull()
    await key(editorForm()!, 'Escape')
    expect(editorForm()).toBeNull()
    expect(spies.setEditing).toHaveBeenLastCalledWith(false)
    await view.unmount()
    await caret(e, 1)
    view = await render(<Popover editor={e} spies={spies} startEditing />)
    await click(button(editorForm()!, 'Cancel'))
    expect(editorForm()).toBeNull()
    await view.unmount()
    await caret(e, 1)
    view = await render(<Popover editor={e} spies={spies} startEditing />)
    await type(editorForm()!.querySelectorAll('input')[1], '#h-missing')
    await submit(editorForm())
    expect(runs(e)).toEqual([['#h-missing', ['link:#h-missing']]])
  })
})
