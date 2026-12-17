// @vitest-environment jsdom
// The in-cell editor's IME composition and scroll handling inside the Workbook, the argument hint for
// repeating and fixed argument lists, the selection overlay for hidden areas, and the sheet context
// guard.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { FunctionSpec } from './calc/functions'
import { sheetFrom } from './calc/testkit'
import { ArgumentHint } from './CellEditor'
import { useSheet } from './context'
import { SelectionOverlay } from './SelectionOverlay'
import { AxisLayout } from './viewport'
import { setupWorkbook } from './workbook.test-utils'

const h = setupWorkbook()
const { mount, editor, key, raw } = h

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function render(node: React.ReactNode) {
  const el = document.createElement('div')
  const root = createRoot(el)
  act(() => root.render(node))
  return { el, unmount: () => act(() => root.unmount()) }
}

describe('cell editor', () => {
  test('IME composition starts an edit and commits the composed text', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 5 }))
    const ta = editor()
    act(() => {
      ta.focus()
      ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    })
    expect(ta.classList.contains('editing')).toBe(true)
    // Intermediate text while composing is not overwritten by the draft.
    act(() => {
      ta.value = 'にほ'
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(ta.value).toBe('にほ')
    act(() => {
      ta.value = '日本'
      ta.setSelectionRange(2, 2)
      ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    })
    expect(ta.value).toBe('日本')
    // Composition keys (keyCode 229) are ignored; Enter afterwards commits.
    key('Enter', { keyCode: 229 })
    expect(raw('A1')).toBeUndefined()
    key('Enter')
    expect(raw('A1')).toBe('日本')
  })

  test('a composition that starts during an edit continues it', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 5 }))
    h.type('a')
    act(() => void editor().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
    act(() => void editor().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
    expect(editor().value).toBe('a')
  })

  test('the navigation placeholder never scrolls', () => {
    mount(sheetFrom({ Budget: {} }, { rows: 5, cols: 5 }))
    const ta = editor()
    act(() => {
      ta.scrollTop = 30
      ta.dispatchEvent(new Event('scroll'))
    })
    expect(ta.scrollTop).toBe(0)
    h.type('long\ntext')
    act(() => {
      ta.scrollTop = 30
      ta.dispatchEvent(new Event('scroll'))
    })
    expect(ta.scrollTop).toBe(30)
  })
})

describe('argument hint', () => {
  const spec = (args: FunctionSpec['args']) =>
    ({ name: 'F', syntax: '', description: 'Does things', args }) as unknown as FunctionSpec
  const current = (el: HTMLElement) => el.querySelector('.current')?.textContent

  test('highlights the repeating argument past the end, or the last one', () => {
    const repeating = spec([
      { name: 'a', description: 'first' },
      { name: 'b', description: 'more', optional: true, repeat: true },
    ] as FunctionSpec['args'])
    let r = render(<ArgumentHint spec={repeating} argIndex={5} />)
    expect(current(r.el)).toBe('[b], …')
    expect(r.el.querySelector('.sg-arghint-arg')?.textContent).toBe('more')
    r.unmount()
    const fixed = spec([{ name: 'x', description: 'only' }] as FunctionSpec['args'])
    r = render(<ArgumentHint spec={fixed} argIndex={3} />)
    expect(current(r.el)).toBe('x')
    r.unmount()
    r = render(<ArgumentHint spec={spec([] as FunctionSpec['args'])} argIndex={0} />)
    expect(r.el.querySelector('.sg-arghint-arg')).toBeNull()
    expect(r.el.querySelector('.sg-arghint-desc')?.textContent).toBe('Does things')
    r.unmount()
  })
})

describe('selection overlay', () => {
  test('marks over hidden rows or columns are not drawn', () => {
    const rows = new AxisLayout(5, (i) => (i === 2 ? 0 : 20)),
      cols = new AxisLayout(5, () => 50)
    const r = render(
      <SelectionOverlay
        marks={[
          { kind: 'range', rect: { r0: 2, c0: 0, r1: 2, c1: 1 } },
          { kind: 'copy', rect: { r0: 0, c0: 0, r1: 1, c1: 1 }, cut: true },
          { kind: 'comment', rect: { r0: 3, c0: 3, r1: 3, c1: 3 }, active: true },
          { kind: 'ref', rect: { r0: 4, c0: 4, r1: 4, c1: 4 }, color: '#112233' },
        ]}
        rows={rows}
        cols={cols}
        handle={{ r0: 0, c0: 0, r1: 1, c1: 1 }}
      />,
    )
    const marks = [...r.el.querySelectorAll<HTMLElement>('.sg-mark')]
    expect(marks.map((m) => m.className)).toEqual([
      'sg-mark sg-mark-copy cut',
      'sg-mark sg-mark-comment current',
      'sg-mark sg-mark-ref',
    ])
    expect(marks[2].style.borderColor).toBe('rgb(17, 34, 51)')
    const handle = r.el.querySelector<HTMLElement>('[data-fill-handle]')!
    expect([handle.style.left, handle.style.top]).toEqual(['96px', '36px'])
    r.unmount()
  })
})

describe('sheet context', () => {
  test('using it outside the workbook is an error', () => {
    function Probe() {
      useSheet()
      return null
    }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const el = document.createElement('div')
    const root = createRoot(el)
    expect(() => act(() => root.render(<Probe />))).toThrow('Sheet context missing')
    spy.mockRestore()
  })
})
