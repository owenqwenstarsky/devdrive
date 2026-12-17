// @vitest-environment jsdom
// Print preview: a read-only paged copy of the tab (suggestions hidden unless asked), page count,
// printing through a hidden frame (cloned paper, @page size, cleanup) and auto-print for the Print
// command. window.print is replaced; nothing is really printed.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { defaultPage } from '../model/defaults'
import type { PageSetup } from '../model/v2'
import { PrintPreview, printCss, printPaper } from './PrintPreview'
import { button, click, docFile } from './editor.test-utils'
import { render, type Rendered } from './page.test-utils'
import { doc, makeEditor, p } from './testing'

let r: Rendered | null = null
let e: Editor | null = null
let frames: HTMLIFrameElement[] = []
let print: ReturnType<typeof vi.fn<() => void>>
const restore: (() => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  frames = []
  print = vi.fn<() => void>()
  // Capture the print frame and replace its print() (jsdom does not implement printing).
  const append = document.body.appendChild.bind(document.body)
  const spy = vi.spyOn(document.body, 'appendChild').mockImplementation(<T extends Node>(node: T) => {
    const out = append(node)
    if (node instanceof HTMLIFrameElement) {
      frames.push(node)
      node.contentWindow!.print = print
      node.contentWindow!.focus = () => {}
    }
    return out
  })
  restore.push(() => spy.mockRestore())
  // Minimal layout: the paper is letter width, blocks are 20 px high at the top.
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    return this.classList.contains('doc-paper')
      ? new DOMRect(0, 0, 816, 1000)
      : new DOMRect(0, 0, 600, 20)
  })
  restore.push(() => rect.mockRestore())
})
afterEach(async () => {
  await r?.unmount()
  r = null
  e?.destroy()
  e = null
  while (restore.length) restore.pop()!()
  for (const f of document.querySelectorAll('iframe')) f.remove()
  vi.useRealTimers()
})

const run = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!

describe('print css', () => {
  it('sizes the sheet to the page and falls back to letter', () => {
    expect(printCss(defaultPage('paged'))).toContain('@page { size: 816px 1056px; margin: 0 }')
    expect(printCss({ ...defaultPage('paged'), orientation: 'landscape' })).toContain(
      'size: 1056px 816px',
    )
    const odd = { ...defaultPage('paged'), size: 'unknown' } as unknown as PageSetup
    expect(printCss(odd)).toContain('size: 816px 1056px')
  })
})

describe('printPaper', () => {
  it('prints a clone of the paper in a hidden frame and removes the frame afterwards', async () => {
    document.documentElement.setAttribute('data-theme', 'dark')
    document.documentElement.className = 'app'
    const style = document.createElement('style')
    style.textContent = '.x{}'
    document.head.appendChild(style)
    restore.push(() => {
      style.remove()
      document.documentElement.removeAttribute('data-theme')
      document.documentElement.className = ''
    })
    const paper = document.createElement('div')
    paper.className = 'doc-paper'
    paper.innerHTML = '<div contenteditable="true"><p>Hello</p></div>'
    const done = printPaper(paper, defaultPage('paged'), 'My doc', { '--doc-font': 'serif' })
    await vi.advanceTimersByTimeAsync(0)
    await done
    expect(print).toHaveBeenCalledTimes(1)
    const frame = frames[0]
    expect(frame.getAttribute('aria-hidden')).toBe('true')
    const fdoc = frame.contentDocument!
    expect(fdoc.title).toBe('My doc')
    expect(fdoc.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(fdoc.documentElement.className).toBe('app')
    const styles = [...fdoc.head.querySelectorAll('style')].map((s) => s.textContent)
    expect(styles[0]).toBe('.x{}')
    expect(styles.at(-1)).toContain('@page')
    const root = fdoc.querySelector<HTMLElement>('.doc-print-frame')!
    expect(root.style.getPropertyValue('--doc-font')).toBe('serif')
    expect(root.querySelector('p')!.textContent).toBe('Hello')
    expect(root.querySelector('[contenteditable]')).toBeNull()
    // The original is untouched.
    expect(paper.querySelector('[contenteditable]')).not.toBeNull()
    // After printing the frame goes away.
    frame.contentWindow!.dispatchEvent(new Event('afterprint'))
    expect(frame.isConnected).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(frame.isConnected).toBe(false)
  })

  it('waits for stylesheets for at most three seconds and always removes the frame', async () => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = 'data:text/css,'
    document.head.appendChild(link)
    restore.push(() => link.remove())
    const paper = document.createElement('div')
    let printed = false
    const done = printPaper(paper, defaultPage('paged'), 'T').then(() => (printed = true))
    await vi.advanceTimersByTimeAsync(2000)
    expect(printed).toBe(false)
    await vi.advanceTimersByTimeAsync(1100)
    await done
    expect(print).toHaveBeenCalled()
    // No afterprint (print failed or was cancelled silently): removed after two minutes.
    expect(frames[0].isConnected).toBe(true)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(frames[0].isConnected).toBe(false)
  })

  it('gives up quietly when the frame has no document', async () => {
    // The frame is never attached, so it has no document or window.
    vi.spyOn(document.body, 'appendChild').mockImplementation((n) => n)
    await printPaper(document.createElement('div'), defaultPage('paged'), 'T')
    expect(print).not.toHaveBeenCalled()
  })
})

describe('print preview', () => {
  it('lays out a read-only copy, hides suggestions unless asked and prints', async () => {
    e = makeEditor(
      doc({
        type: 'paragraph',
        attrs: { id: 'a' },
        content: [
          { type: 'text', text: 'Base ' },
          {
            type: 'text',
            text: 'added',
            marks: [{ type: 'insertion', attrs: { id: 's1', author: 'u1', name: 'Ann', at: 1 } }],
          },
        ],
      }),
    )
    const onClose = vi.fn()
    r = await render(
      <PrintPreview
        editor={e}
        model={docFile(e.getJSON())}
        title="Notes"
        onClose={onClose}
        trailing={() => <div className="trail">Footnotes</div>}
      />,
    )
    expect(dialog().textContent).toContain('Laying out pages…')
    expect(button(dialog(), /Print/)!.disabled).toBe(true)
    await run(200)
    expect(dialog().textContent).toContain('1 page')
    expect(dialog().textContent).toContain(
      'Pageless documents print with the page setup size and margins.',
    )
    const preview = () => dialog().querySelector('.doc-print-scroll .ProseMirror')!
    expect(preview().getAttribute('contenteditable')).toBe('false')
    // Suggestions are rejected in the preview by default.
    expect(preview().textContent).toBe('Base ')
    expect(dialog().querySelector('.trail')!.textContent).toBe('Footnotes')
    const show = dialog().querySelector<HTMLInputElement>('.doc-check input')!
    await click(show)
    await run(200)
    expect(preview().textContent).toBe('Base added')
    // The source editor is unchanged.
    expect(e.state.doc.textContent).toBe('Base added')

    await click(button(dialog(), /Print/))
    await run(10)
    expect(print).toHaveBeenCalledTimes(1)
    expect(frames[0].contentDocument!.title).toBe('Notes')
    // Printing from the button keeps the preview open.
    expect(onClose).not.toHaveBeenCalled()
    await click(button(dialog(), 'Close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('prints automatically once laid out and closes, but stays open when printing fails', async () => {
    e = makeEditor(doc(p('One', 'a')))
    const onClose = vi.fn()
    const paged = docFile(e.getJSON(), { paged: true })
    r = await render(<PrintPreview editor={e} model={paged} title="T" autoPrint onClose={onClose} />)
    expect(dialog().textContent).not.toContain('Pageless documents')
    // No suggestions: no toggle.
    expect(dialog().querySelector('.doc-check')).toBeNull()
    await run(200)
    await run(200)
    expect(print).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
    // Later layouts do not print again.
    await act(async () => void e!.view.dom.dispatchEvent(new Event('doc-layout')))
    await run(400)
    expect(print).toHaveBeenCalledTimes(1)
    await r.unmount()
    r = null

    print.mockImplementation(() => {
      throw new Error('blocked')
    })
    const onClose2 = vi.fn()
    r = await render(<PrintPreview editor={e} model={paged} title="T" autoPrint onClose={onClose2} />)
    await run(200)
    await run(200)
    expect(print).toHaveBeenCalledTimes(2)
    expect(onClose2).not.toHaveBeenCalled()
    // Print stays available for a retry.
    expect(button(dialog(), /Print/)!.disabled).toBe(false)
  })
})
