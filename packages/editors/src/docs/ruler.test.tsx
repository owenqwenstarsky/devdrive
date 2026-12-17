// @vitest-environment jsdom
// The ruler: margin, indent and tab-stop handles dragged with the pointer or moved with the keyboard,
// each drag committing one change; and the TabStops extension sizing tab characters to custom stops.
import { act, useEffect, useReducer } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import { defaultPage } from '../model/defaults'
import type { Op } from '../model/ops'
import type { PageSetup } from '../model/v2'
import { Ruler, TabStops, tabsKey } from './Ruler'
import { key, pointer, render, type Rendered } from './page.test-utils'
import { doc, makeEditor, p } from './testing'
import type { RichNode } from '../model/richtext'

let r: Rendered | null = null
let e: Editor | null = null
let rectSpy: ReturnType<typeof vi.spyOn> | null = null
afterEach(async () => {
  await r?.unmount()
  r = null
  e?.destroy()
  e = null
  rectSpy?.mockRestore()
  rectSpy = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})
beforeEach(() => {
  // The ruler is 612 px wide at x=0 (1 px = 1 pt on letter paper), 20 px high.
  rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    return this.classList.contains('doc-ruler') ? new DOMRect(0, 0, 612, 20) : new DOMRect()
  })
})

/** Re-renders on every transaction, like the editor's host component. */
function Host(props: {
  editor: Editor
  page: PageSetup
  editable?: boolean
  canEditPage?: boolean
  apply: (ops: Op[], label: string) => void
}) {
  const [, tick] = useReducer((x: number) => x + 1, 0)
  useEffect(() => {
    props.editor.on('transaction', tick)
    return () => void props.editor.off('transaction', tick)
  }, [props.editor])
  return (
    <Ruler
      editor={props.editor}
      page={props.page}
      editable={props.editable ?? true}
      canEditPage={props.canEditPage ?? true}
      apply={props.apply}
    />
  )
}

async function mount(
  content: RichNode,
  opts: { page?: PageSetup; editable?: boolean; canEditPage?: boolean } = {},
) {
  e = makeEditor(content)
  e.commands.setTextSelection(2)
  const apply = vi.fn<(ops: Op[], label: string) => void>()
  r = await render(
    <Host
      editor={e}
      page={opts.page ?? defaultPage('paged')}
      editable={opts.editable}
      canEditPage={opts.canEditPage}
      apply={apply}
    />,
  )
  return apply
}

const ruler = () => document.querySelector<HTMLElement>('.doc-ruler')!
const slider = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
const readout = () => document.querySelector('.doc-ruler-readout')?.textContent ?? null
const attrs = () => e!.state.doc.child(0).attrs
async function drag(handle: Element, x: number, y = 10, init: MouseEventInit = {}) {
  await act(async () => void pointer(handle, 'pointerdown', { clientX: x, clientY: y }))
  await act(async () => void pointer(window, 'pointermove', { clientX: x, clientY: y, ...init }))
}
const up = () => act(async () => void pointer(window, 'pointerup'))

describe('ruler', () => {
  it('draws inch ticks and labels around the left margin', async () => {
    await mount(doc(p('Text', 'a')))
    const labels = [...document.querySelectorAll('.doc-ruler-tick.is-major')].map((t) => t.textContent)
    // 0 at the margin (unlabelled), 1..7 inches of content side, 1 inch into the left margin.
    expect(labels).toEqual(['', '1', '2', '3', '4', '5', '6', '7', '1'])
    expect(ruler().title).toBe('Click to add a tab stop')
    expect(slider('Left margin')!.getAttribute('aria-valuetext')).toBe('1 in')
  })

  it('drags the margins and commits one operation per drag', async () => {
    const apply = await mount(doc(p('Text', 'a')))
    await drag(slider('Left margin')!, 100)
    // Snapped to 1/16 in (4.5 pt): 99 pt.
    expect(readout()).toBe('1.38 in')
    expect(slider('Left margin')!.getAttribute('aria-valuenow')).toBe('99')
    await up()
    expect(readout()).toBeNull()
    expect(apply).toHaveBeenLastCalledWith(
      [{ t: 'set', p: ['page', 'margins', 'left'], v: 99 }],
      'Change margin',
    )

    // Right margin measured from the right edge; Alt skips snapping.
    await drag(slider('Right margin')!, 501, 10, { altKey: true })
    await up()
    expect(apply).toHaveBeenLastCalledWith(
      [{ t: 'set', p: ['page', 'margins', 'right'], v: 111 }],
      'Change margin',
    )

    // Dropping it where it was changes nothing; values are clamped to 0..300.
    apply.mockClear()
    await drag(slider('Left margin')!, 72)
    await up()
    expect(apply).not.toHaveBeenCalled()
    await drag(slider('Left margin')!, 600)
    expect(slider('Left margin')!.getAttribute('aria-valuenow')).toBe('300')
    await up()
    expect(apply).toHaveBeenLastCalledWith(
      [{ t: 'set', p: ['page', 'margins', 'left'], v: 300 }],
      'Change margin',
    )
  })

  it('drags the left, first-line and right indents of the paragraph', async () => {
    await mount(doc(p('Text', 'a')))
    await drag(slider('Left indent')!, 72 + 40)
    expect(readout()).toBe('0.56 in')
    await up()
    expect(attrs().indent).toBe(40.5)
    // First-line indent is relative to the left indent and may hang back to the margin.
    await drag(slider('First line indent')!, 72 + 40.5 + 18)
    await up()
    expect(attrs().firstLineIndent).toBe(18)
    await drag(slider('First line indent')!, 0)
    await up()
    expect(attrs().firstLineIndent).toBe(-40.5)
    // Right indent from the right margin.
    await drag(slider('Right indent')!, 72 + 468 - 36)
    expect(readout()).toBe('0.5 in')
    await up()
    expect(attrs().indentRight).toBe(36)
    // Back to zero clears the attributes.
    await drag(slider('Left indent')!, 0)
    await up()
    await drag(slider('Right indent')!, 612)
    await up()
    expect(attrs()).toMatchObject({ indent: null, indentRight: null })
  })

  it('adds, moves and removes tab stops by dragging', async () => {
    await mount(doc(p('Text', 'a')))
    // Click on the ruler adds a stop where released.
    await act(async () => void pointer(ruler(), 'pointerdown', { clientX: 72 + 90, clientY: 10 }))
    expect(document.querySelector('.doc-ruler-tab.is-new')).not.toBeNull()
    await up()
    expect(attrs().tabStops).toEqual([90])
    await act(async () => void pointer(ruler(), 'pointerdown', { clientX: 72 + 36, clientY: 10 }))
    await up()
    expect(attrs().tabStops).toEqual([36, 90])
    // Move the second stop.
    await drag(slider('Tab stop 2')!, 72 + 180)
    await up()
    expect(attrs().tabStops).toEqual([36, 180])
    // Dragging a stop off the ruler removes it.
    await drag(slider('Tab stop 1')!, 72 + 36, 60)
    expect(readout()).toBe('Remove')
    expect(document.querySelector('.doc-ruler-tab.is-removing')).not.toBeNull()
    await up()
    expect(attrs().tabStops).toEqual([180])
    await drag(slider('Tab stop 1')!, 72, 60)
    await up()
    expect(attrs().tabStops).toBeNull()
  })

  it('ignores clicks in the margins, on handles and with other buttons', async () => {
    await mount(doc(p('Text', 'a')))
    await act(async () => void pointer(ruler(), 'pointerdown', { clientX: 30 }))
    await act(async () => void pointer(ruler(), 'pointerdown', { clientX: 600 }))
    await act(async () => void pointer(ruler(), 'pointerdown', { clientX: 200, button: 2 }))
    await up()
    expect(attrs().tabStops).toBeNull()
    expect(readout()).toBeNull()
  })

  it('moves handles with the arrow keys', async () => {
    const apply = await mount(doc(p('Text', 'a')))
    await act(async () => void key(slider('Left indent')!, 'ArrowRight'))
    expect(attrs().indent).toBe(9)
    await act(async () => void key(slider('Left indent')!, 'ArrowRight', { shiftKey: true }))
    expect(attrs().indent).toBe(10)
    await act(async () => void key(slider('First line indent')!, 'ArrowLeft'))
    // Hangs back at most to the left indent.
    expect(attrs().firstLineIndent).toBe(-9)
    await act(async () => void key(slider('First line indent')!, 'ArrowLeft', { shiftKey: true }))
    await act(async () => void key(slider('First line indent')!, 'ArrowLeft'))
    expect(attrs().firstLineIndent).toBe(-10)
    // Right indent grows towards the centre with ArrowLeft.
    await act(async () => void key(slider('Right indent')!, 'ArrowLeft'))
    expect(attrs().indentRight).toBe(9)
    await act(async () => void key(slider('Right indent')!, 'ArrowRight'))
    expect(attrs().indentRight).toBeNull()
    // Other keys do nothing; Delete only removes tab stops.
    await act(async () => void key(slider('Left indent')!, 'Delete'))
    await act(async () => void key(slider('Left indent')!, 'Enter'))
    expect(attrs().indent).toBe(10)

    await act(async () => void key(slider('Left margin')!, 'ArrowRight'))
    expect(apply).toHaveBeenLastCalledWith(
      [{ t: 'set', p: ['page', 'margins', 'left'], v: 81 }],
      'Change margin',
    )
    await act(async () => void key(slider('Right margin')!, 'ArrowRight'))
    expect(apply).toHaveBeenLastCalledWith(
      [{ t: 'set', p: ['page', 'margins', 'right'], v: 63 }],
      'Change margin',
    )
  })

  it('moves and deletes tab stops with the keyboard', async () => {
    await mount(doc({ ...p('Text', 'a'), attrs: { id: 'a', tabStops: [36, 72] } }))
    await act(async () => void key(slider('Tab stop 1')!, 'ArrowRight'))
    expect(attrs().tabStops).toEqual([45, 72])
    // Moving past the end of the text column is clamped.
    await act(async () => void key(slider('Tab stop 2')!, 'ArrowRight'))
    expect(attrs().tabStops).toEqual([45, 81])
    await act(async () => void key(slider('Tab stop 1')!, 'Backspace'))
    expect(attrs().tabStops).toEqual([81])
    expect(slider('Tab stop 1')!.getAttribute('aria-valuetext')).toBe('1.13 in. Delete to remove.')
    await act(async () => void key(slider('Tab stop 1')!, 'Delete'))
    expect(attrs().tabStops).toBeNull()
  })

  it('hides paragraph handles for mixed selections and without edit rights', async () => {
    await mount(
      doc(
        { ...p('One', 'a'), attrs: { id: 'a', indent: 36, tabStops: [36] } },
        { ...p('Two', 'b'), attrs: { id: 'b', tabStops: [72] } },
      ),
    )
    await act(async () => {
      e!.view.dispatch(e!.state.tr.setSelection(TextSelection.create(e!.state.doc, 2, 7)))
    })
    expect(slider('Left indent')).toBeNull()
    expect(slider('Tab stop 1')).toBeNull()
    // The right indent is the same (none) in both.
    expect(slider('Right indent')).not.toBeNull()
    expect(ruler().title).toBe('')
    await act(async () => void pointer(ruler(), 'pointerdown', { clientX: 200 }))
    expect(readout()).toBeNull()
    await r!.unmount()
    r = null
    e!.destroy()
    e = null

    await mount(doc(p('Text', 'a')), { editable: false, canEditPage: false })
    expect(document.querySelectorAll('[role="slider"]')).toHaveLength(0)
    expect(ruler().title).toBe('')
    await act(async () => void pointer(ruler(), 'pointerdown', { clientX: 200 }))
    expect(readout()).toBeNull()
  })

  it('uses centimetres in metric regions and fits landscape pages', async () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-GB')
    rectSpy!.mockImplementation(function (this: Element) {
      return this.classList.contains('doc-ruler') ? new DOMRect(0, 0, 792, 20) : new DOMRect()
    })
    await mount(doc(p('Text', 'a')), { page: { ...defaultPage('paged'), orientation: 'landscape' } })
    expect(slider('Left margin')!.getAttribute('aria-valuetext')).toBe('2.54 cm')
    const labels = [...document.querySelectorAll('.doc-ruler-tick.is-major')]
      .map((t) => t.textContent)
      .filter(Boolean)
    // 25.4 cm of paper: 25 cm right of the margin edge minus 2.54 of margin → up to 25, 1-2 left.
    expect(labels.slice(0, 3)).toEqual(['1', '2', '3'])
    expect(labels).toContain('25')
    // Snaps to 1 mm.
    await drag(slider('Left indent')!, 72 + 30)
    await up()
    expect(attrs().indent).toBe(31.2) // 11 mm
  })

  it('falls back to inches when the locale cannot be read', async () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('not a locale!!')
    await mount(doc(p('Text', 'a')))
    expect(slider('Left margin')!.getAttribute('aria-valuetext')).toBe('1 in')
  })
})

describe('tab stops extension', () => {
  function tabEditor(content: RichNode) {
    vi.useFakeTimers()
    const ed = makeEditor(content, [TabStops])
    const dom = ed.view.nodeDOM(0) as HTMLElement
    Object.defineProperty(dom, 'offsetWidth', { value: 600, configurable: true })
    rectSpy!.mockImplementation(function (this: Element) {
      return this === dom ? new DOMRect(0, 0, 600, 20) : new DOMRect()
    })
    return ed
  }
  const widths = (ed: Editor) => [...tabsKey.getState(ed.state)!.widths.entries()]

  it('sizes tabs to reach the next custom stop and keeps sizes through edits', async () => {
    e = tabEditor(doc({ ...p('a\tb\tc', 'a'), attrs: { id: 'a', tabStops: [100] } }))
    // Caret positions: the first tab at 15 pt, the second past the last stop (default interval).
    e.view.coordsAtPos = (pos: number) => {
      const left = pos === 2 ? 20 : 160
      return { left, right: left, top: 0, bottom: 10 }
    }
    vi.advanceTimersByTime(50)
    const w = widths(e)
    expect(w.map(([pos]) => pos)).toEqual([2, 4])
    // 100 - 15 pt = 85 pt = 113.3 px; 120 pt is past 100, so the next default stop (144) applies.
    expect(w[0][1]).toBeCloseTo((85 * 4) / 3, 3)
    expect(w[1][1]).toBeCloseTo((24 * 4) / 3, 3)
    const tabs = e.view.dom.querySelectorAll<HTMLElement>('.doc-tab')
    expect(tabs).toHaveLength(2)
    expect(tabs[0].style.width).toBe('113.3px')
    // A second pass with the same measurements settles.
    vi.advanceTimersByTime(50)
    expect(tabsKey.getState(e.state)!.passes).toBe(1)

    // Edits map the widths; deleting a tab drops its width.
    e.view.dispatch(e.state.tr.insertText('zz', 1))
    expect(widths(e).map(([pos]) => pos)).toEqual([4, 6])
    e.view.dispatch(e.state.tr.delete(4, 5))
    expect(widths(e).map(([pos]) => pos)).toEqual([5])
    // Non-document transactions keep the state.
    const before = tabsKey.getState(e.state)
    e.view.dispatch(e.state.tr.setMeta('x', 1))
    expect(tabsKey.getState(e.state)).toBe(before)
  })

  it('ignores paragraphs without stops or tabs and positions it cannot measure', () => {
    e = tabEditor(
      doc({ ...p('a\tb', 'a'), attrs: { id: 'a', tabStops: [100], indent: 36 } }, p('plain\ttab', 'b'), {
        ...p('no tabs', 'c'),
        attrs: { id: 'c', tabStops: [50] },
      }),
    )
    e.view.coordsAtPos = () => {
      throw new Error('no layout')
    }
    vi.advanceTimersByTime(50)
    expect(widths(e)).toEqual([])
    expect(e.view.dom.querySelectorAll('.doc-tab')).toHaveLength(0)
    // Removing the paragraph's stops leaves nothing to measure.
    e.view.dispatch(e.state.tr.setNodeAttribute(0, 'tabStops', null))
    vi.advanceTimersByTime(50)
    expect(widths(e)).toEqual([])
  })
})
