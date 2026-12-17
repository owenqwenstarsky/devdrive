// @vitest-environment jsdom
// The outline panel: live updates, jumping to a heading and back, collapsing branches and the
// "in view" highlight that follows scrolling.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { OutlinePanel, sectionAt } from './Outline'
import { doc, h, makeEditor, p } from './testing'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let el: HTMLDivElement
let scroller: HTMLDivElement
let e: Editor
let frames: FrameRequestCallback[]

beforeEach(() => {
  el = document.createElement('div')
  scroller = document.createElement('div')
  document.body.append(el, scroller)
  root = createRoot(el)
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
})
afterEach(async () => {
  await act(async () => root.unmount())
  el.remove()
  scroller.remove()
  e?.destroy()
  vi.unstubAllGlobals()
})

async function mount(getScroller: () => HTMLElement | null = () => scroller) {
  await act(async () => root.render(<OutlinePanel editor={e as never} scroller={getScroller} />))
}
const link = (text: string) =>
  [...el.querySelectorAll<HTMLButtonElement>('.doc-outline-link')].find((b) => b.textContent === text)!
const texts = () => [...el.querySelectorAll('.doc-outline-link')].map((b) => b.textContent)

describe('sectionAt', () => {
  it('finds the heading whose section contains a position', () => {
    e = makeEditor(
      doc(p('Intro', 'a'), h(1, 'One', 'b'), p('Body', 'c'), h(2, 'Two', 'd'), p('More', 'f')),
    )
    const at = (text: string) => {
      let pos = -1
      e.state.doc.forEach((n, off) => {
        if (n.textContent === text) pos = off + 1
      })
      return pos
    }
    expect(sectionAt(e.state.doc, at('Intro'))).toBeNull()
    expect(sectionAt(e.state.doc, at('Body'))?.text).toBe('One')
    expect(sectionAt(e.state.doc, at('More'))?.text).toBe('Two')
  })
})

describe('OutlinePanel', () => {
  it('shows a hint without headings and follows edits', async () => {
    e = makeEditor(doc(p('Just text', 'a')))
    await mount(() => null)
    expect(el.querySelector('.hint')?.textContent).toContain('Headings you add appear here.')
    await act(async () => {
      e.commands.insertContentAt(0, {
        type: 'heading',
        attrs: { level: 1 },
        content: [{ type: 'text', text: 'New' }],
      })
    })
    expect(texts()).toEqual(['New'])
    expect(el.querySelector('[role="tree"]')?.getAttribute('aria-label')).toBe('Document outline')
  })

  it('jumps to a heading, then goes back to where you were', async () => {
    e = makeEditor(doc(p('Intro text here', 'a'), h(1, 'One', 'b'), p('Body', 'c'), h(2, 'Sub', 'd')))
    await mount()
    scroller.scrollTop = 120
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 2, 6)))
    const scrollIntoView = vi.fn()
    const subPos =
      e.state.doc.child(0).nodeSize + e.state.doc.child(1).nodeSize + e.state.doc.child(2).nodeSize
    ;(e.view.nodeDOM(subPos) as HTMLElement).scrollIntoView = scrollIntoView
    await act(async () => link('Sub').click())
    expect(e.state.selection.from).toBe(subPos + 1)
    expect(e.state.doc.resolve(e.state.selection.from).parent.textContent).toBe('Sub')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' })
    scroller.scrollTop = 900
    const back = el.querySelector<HTMLButtonElement>('.doc-outline-back')!
    expect(back.textContent).toContain('Back to where you were')
    await act(async () => back.click())
    expect([e.state.selection.from, e.state.selection.to]).toEqual([2, 6])
    expect(scroller.scrollTop).toBe(120)
    expect(el.querySelector('.doc-outline-back')).toBeNull()
  })

  it('clamps the return position when the document got shorter', async () => {
    e = makeEditor(doc(p('A long paragraph of text', 'a'), h(1, 'End', 'b')))
    await mount(() => null)
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 20)))
    await act(async () => link('End').click())
    // Delete most of the text: the old caret position is past the end.
    await act(async () => {
      e.view.dispatch(e.state.tr.delete(1, e.state.doc.content.size - 1))
    })
    const size = e.state.doc.content.size
    await act(async () => el.querySelector<HTMLButtonElement>('.doc-outline-back')!.click())
    expect(e.state.selection.from).toBeLessThanOrEqual(size)
    expect(el.querySelector('.doc-outline-back')).toBeNull()
  })

  it('collapses and expands branches and labels untitled headings', async () => {
    e = makeEditor(doc(h(1, 'One', 'a'), h(2, 'Child', 'b'), h(3, 'Grandchild', 'c'), h(1, '', 'd')))
    await mount(() => null)
    expect(texts()).toEqual(['One', 'Child', 'Grandchild', 'Untitled heading'])
    const item = el.querySelector('[role="treeitem"]')!
    expect(item.getAttribute('aria-expanded')).toBe('true')
    expect(item.querySelector('[role="group"]')).not.toBeNull()
    await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="Collapse One"]')!.click())
    expect(texts()).toEqual(['One', 'Untitled heading'])
    expect(item.getAttribute('aria-expanded')).toBe('false')
    await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="Expand One"]')!.click())
    expect(texts()).toEqual(['One', 'Child', 'Grandchild', 'Untitled heading'])
  })

  it('highlights the section in view and updates on scroll', async () => {
    e = makeEditor(doc(h(1, 'One', 'a'), p('x', 'b'), h(1, 'Two', 'c'), h(1, 'Three', 'd')))
    const tops: Record<string, number> = { One: 0, Two: 500, Three: 900 }
    scroller.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)
    Object.defineProperty(scroller, 'clientHeight', { value: 600 })
    for (const name of Object.keys(tops)) {
      let pos = -1
      e.state.doc.forEach((n, off) => {
        if (n.textContent === name) pos = off
      })
      const dom = e.view.nodeDOM(pos) as HTMLElement
      dom.getBoundingClientRect = () => new DOMRect(0, tops[name], 100, 20)
    }
    await mount()
    // The upper third ends at y=200: "One" is the visible section.
    expect(link('One').getAttribute('aria-current')).toBe('location')
    expect(link('One').parentElement!.classList.contains('is-visible')).toBe(true)
    tops.One = -600
    tops.Two = 100
    tops.Three = 400
    await act(async () => void scroller.dispatchEvent(new Event('scroll')))
    // A second scroll in the same frame does not schedule another measurement.
    await act(async () => void scroller.dispatchEvent(new Event('scroll')))
    expect(frames.length).toBe(1)
    await act(async () => frames.shift()!(0))
    expect(link('Two').getAttribute('aria-current')).toBe('location')
    expect(link('One').getAttribute('aria-current')).toBeNull()
    // A pending frame is cancelled on unmount.
    await act(async () => void scroller.dispatchEvent(new Event('scroll')))
    await act(async () => root.unmount())
    expect(cancelAnimationFrame).toHaveBeenCalled()
    root = createRoot(el)
  })
})
