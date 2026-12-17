// @vitest-environment jsdom
// The document tab strip: selection, keyboard navigation, the options menu and its closing rules.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocTab } from '../model/v2'
import { DocTabs, MAX_TABS, newTab, type DocTabsProps } from './DocTabs'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const tab = (id: string, title = id): DocTab => ({ id, title, doc: { type: 'doc', content: [] } })

let root: Root
let el: HTMLDivElement
let props: DocTabsProps

function spies(tabs: DocTab[], active = tabs[0].id, canEdit = true): DocTabsProps {
  return {
    tabs,
    active,
    canEdit,
    onSelect: vi.fn(),
    onAdd: vi.fn(),
    onRename: vi.fn(),
    onDuplicate: vi.fn(),
    onRemove: vi.fn(),
    onMove: vi.fn(),
  }
}
async function render(p: DocTabsProps) {
  props = p
  await act(async () => root.render(<DocTabs {...p} />))
}
const tabButton = (id: string) => el.querySelector<HTMLButtonElement>(`[data-tab="${id}"]`)!
const key = (target: Element, init: KeyboardEventInit) =>
  act(async () => void target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init })))
const menuItem = (label: string) =>
  [...el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === label)!

beforeEach(() => {
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
})
afterEach(async () => {
  await act(async () => root.unmount())
  el.remove()
  vi.unstubAllGlobals()
})

describe('newTab', () => {
  it('skips titles already taken', () => {
    expect(newTab([tab('a', 'Tab 2')]).title).toBe('Tab 3')
    expect(newTab([]).title).toBe('Tab 1')
  })
})

describe('DocTabs', () => {
  it('renders nothing for a single tab that the reader cannot change', async () => {
    await render(spies([tab('a')], 'a', false))
    expect(el.innerHTML).toBe('')
    // Two tabs: readers can switch but get no menu or add button.
    await render(spies([tab('a'), tab('b')], 'a', false))
    expect(el.querySelectorAll('[role="tab"]').length).toBe(2)
    expect(el.querySelector('[aria-label="Add tab"]')).toBeNull()
    expect(el.querySelector('.doc-tab-menu')).toBeNull()
    await act(async () => tabButton('b').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(props.onRename).not.toHaveBeenCalled()
    await act(async () =>
      tabButton('b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
    )
    expect(el.querySelector('[role="menu"]')).toBeNull()
    await key(tabButton('a'), { key: 'F2' })
    expect(props.onRename).not.toHaveBeenCalled()
  })

  it('selects, adds and renames by double click', async () => {
    await render(spies([tab('a', 'One'), tab('b', 'Two')]))
    expect(tabButton('a').getAttribute('aria-selected')).toBe('true')
    expect(tabButton('a').tabIndex).toBe(0)
    expect(tabButton('b').tabIndex).toBe(-1)
    await act(async () => tabButton('b').click())
    expect(props.onSelect).toHaveBeenCalledWith('b')
    await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="Add tab"]')!.click())
    expect(props.onAdd).toHaveBeenCalled()
    await act(async () => tabButton('b').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(props.onRename).toHaveBeenCalledWith('b')
  })

  it('moves between tabs with the arrow, Home and End keys and wraps around', async () => {
    const raf = vi.fn((cb: FrameRequestCallback) => (cb(0), 1))
    vi.stubGlobal('requestAnimationFrame', raf)
    await render(spies([tab('a'), tab('b'), tab('c')], 'b'))
    const b = tabButton('b')
    await key(b, { key: 'ArrowRight' })
    await key(b, { key: 'ArrowLeft' })
    await key(b, { key: 'Home' })
    await key(b, { key: 'End' })
    expect(vi.mocked(props.onSelect).mock.calls.map((c) => c[0])).toEqual(['c', 'a', 'a', 'c'])
    // Focus follows to the selected tab.
    expect(document.activeElement).toBe(tabButton('c'))
    // Wrap: right from the last tab goes to the first.
    await key(tabButton('c'), { key: 'ArrowRight' })
    expect(props.onSelect).toHaveBeenLastCalledWith('a')
    // An unrelated key does nothing.
    await key(b, { key: 'x' })
    expect(props.onSelect).toHaveBeenCalledTimes(5)
  })

  it('renames with F2', async () => {
    await render(spies([tab('a'), tab('b'), tab('c')], 'b'))
    await key(tabButton('b'), { key: 'F2' })
    expect(props.onRename).toHaveBeenCalledWith('b')
    // Alt+Shift+arrow reordering is not asserted here: see the report (the plain arrow branch
    // runs first, so the move branch is unreachable).
  })

  it('opens the options menu under the tab and runs its items', async () => {
    await render(spies([tab('a', 'One'), tab('b', 'Two'), tab('c', 'Three')], 'b'))
    const options = el.querySelector<HTMLButtonElement>('[aria-label="Options for Two"]')!
    // Only the active tab has an options button.
    expect(el.querySelector('[aria-label="Options for One"]')).toBeNull()
    ;(options.parentElement as HTMLElement).getBoundingClientRect = () =>
      new DOMRect(-50, 10, 100, 30) as DOMRect
    await act(async () => options.click())
    expect(options.getAttribute('aria-expanded')).toBe('true')
    const menu = el.querySelector<HTMLElement>('[role="menu"]')!
    // Kept inside the window: left clamped to 8px, top under the tab.
    expect(menu.style.left).toBe('8px')
    expect(menu.style.top).toBe('44px')
    expect(menuItem('Move left').disabled).toBe(false)
    expect(menuItem('Move right').disabled).toBe(false)
    expect(menuItem('Delete').disabled).toBe(false)

    for (const [label, spy, args] of [
      ['Rename', 'onRename', ['b']],
      ['Duplicate', 'onDuplicate', ['b']],
      ['Move left', 'onMove', ['b', -1]],
      ['Move right', 'onMove', ['b', 1]],
      ['Delete', 'onRemove', ['b']],
    ] as const) {
      if (!el.querySelector('[role="menu"]')) await act(async () => options.click())
      await act(async () => menuItem(label).click())
      expect(props[spy]).toHaveBeenLastCalledWith(...args)
      // Each item closes the menu.
      expect(el.querySelector('[role="menu"]')).toBeNull()
    }
  })

  it('disables items that cannot apply and explains why the last tab cannot be deleted', async () => {
    await render(spies([tab('a', 'Only')], 'a'))
    await act(async () =>
      el.querySelector<HTMLButtonElement>('[aria-label="Options for Only"]')!.click(),
    )
    expect(menuItem('Move left').disabled).toBe(true)
    expect(menuItem('Move right').disabled).toBe(true)
    expect(menuItem('Delete').disabled).toBe(true)
    expect(menuItem('Delete').title).toBe('A document needs at least one tab')
    expect(menuItem('Duplicate').disabled).toBe(false)
    // Toggle closes the menu.
    await act(async () =>
      el.querySelector<HTMLButtonElement>('[aria-label="Options for Only"]')!.click(),
    )
    expect(el.querySelector('[role="menu"]')).toBeNull()
  })

  it('disables adding and duplicating at the tab limit', async () => {
    const many = Array.from({ length: MAX_TABS }, (_, i) => tab('t' + i))
    await render(spies(many, 't0'))
    expect(el.querySelector<HTMLButtonElement>('[aria-label="Add tab"]')!.disabled).toBe(true)
    await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="Options for t0"]')!.click())
    expect(menuItem('Duplicate').disabled).toBe(true)
  })

  it('opens the menu from a right click and closes it on Escape, outside clicks and scrolling', async () => {
    await render(spies([tab('a'), tab('b')], 'a'))
    const open = () =>
      act(async () =>
        tabButton('b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
      )
    await open()
    // The context menu opens on the tab that was right-clicked (even when not active).
    expect(el.querySelectorAll('[role="menu"]').length).toBe(1)
    expect(menuItem('Move right').disabled).toBe(true)
    // Escape closes.
    await key(el.querySelector('[role="menu"]')!, { key: 'Escape' })
    expect(el.querySelector('[role="menu"]')).toBeNull()
    // Mousedown inside the strip keeps it, outside closes.
    await open()
    await act(
      async () => void tabButton('a').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })),
    )
    expect(el.querySelector('[role="menu"]')).not.toBeNull()
    await act(
      async () => void document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })),
    )
    expect(el.querySelector('[role="menu"]')).toBeNull()
    // Scrolling the strip closes it.
    await open()
    await act(async () => void el.querySelector('.doc-tabs')!.dispatchEvent(new Event('scroll')))
    expect(el.querySelector('[role="menu"]')).toBeNull()
    // Scrolling with no menu open does nothing.
    await act(async () => void el.querySelector('.doc-tabs')!.dispatchEvent(new Event('scroll')))
    expect(el.querySelector('[role="menu"]')).toBeNull()
  })
})
