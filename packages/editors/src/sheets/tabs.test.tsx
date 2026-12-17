// @vitest-environment jsdom
// Sheet tab strip: switching, the all-sheets list, rename, keyboard navigation, the options menu and
// drag-to-move, driven through the DOM with recording TabActions.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { SheetFile } from '../model/v2'
import { sheetFrom } from './calc/testkit'
import { button, cleanup, click, keyDown, renderNode, typeInto } from './panels.test-utils'
import { Tabs, type TabActions } from './Tabs'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
let frames: FrameRequestCallback[] = []
beforeEach(() => {
  // focusTab defers focus by a frame; queue frames and run them with flushFrames().
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
})
function flushFrames() {
  const run = frames
  frames = []
  act(() => run.forEach((cb) => cb(0)))
}

function file(opts: { hidden?: string[]; color?: Record<string, string> } = {}): SheetFile {
  const f = sheetFrom({ One: {}, Two: {}, Three: {}, Four: {} }, { rows: 2, cols: 2 })
  for (const t of f.tabs) {
    if (opts.hidden?.includes(t.name)) t.hidden = true
    if (opts.color?.[t.name]) t.color = opts.color[t.name]
  }
  return f
}

function actions(renameResult: string | null = null) {
  return {
    select: vi.fn(),
    add: vi.fn(),
    rename: vi.fn((_id: string, _name: string) => renameResult),
    duplicate: vi.fn(),
    remove: vi.fn(),
    move: vi.fn(),
    color: vi.fn(),
    hide: vi.fn(),
  } satisfies TabActions
}

function mount(f: SheetFile, opts: { active?: string; readOnly?: boolean; a?: TabActions } = {}) {
  const a = (opts.a ?? actions()) as ReturnType<typeof actions>
  const { el } = renderNode(
    <Tabs file={f} active={opts.active ?? f.tabs[0].id} readOnly={!!opts.readOnly} actions={a} />,
  )
  return { el, a }
}

const tabEls = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>('[role=tab]')]
const tabEl = (el: HTMLElement, name: string) => tabEls(el).find((t) => t.textContent === name)!
const menu = () => document.querySelector<HTMLElement>('[role=menu]')
const item = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role=menu] button')].find(
    (b) => b.textContent === name || b.textContent?.startsWith(name),
  )!

function pointer(target: Element, type: string, init: { clientX?: number; button?: number } = {}) {
  const Ctor = (window as { PointerEvent?: typeof MouseEvent }).PointerEvent ?? MouseEvent
  act(() => {
    target.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, button: 0, ...init }))
  })
}

describe('tab strip', () => {
  test('renders visible tabs, marks the active one and selects on click', () => {
    const f = file({ hidden: ['Three'], color: { Two: '#e5484d' } })
    const { el, a } = mount(f, { active: f.tabs[1].id })
    expect(tabEls(el).map((t) => t.textContent)).toEqual(['One', 'Two', 'Four'])
    const two = tabEl(el, 'Two')
    expect(two.getAttribute('aria-selected')).toBe('true')
    expect(two.tabIndex).toBe(0)
    expect(two.className).toContain('active')
    expect(two.style.getPropertyValue('--tab-color')).toBe('#e5484d')
    expect(tabEl(el, 'One').tabIndex).toBe(-1)
    expect(tabEl(el, 'One').title).toContain('double-click to rename')
    // Only the active tab has an options button.
    expect(el.querySelectorAll('.sg-tab-more')).toHaveLength(1)
    click(tabEl(el, 'Four'))
    expect(a.select).toHaveBeenCalledWith(f.tabs[3].id)
    click(button(el, 'Add sheet'))
    expect(a.add).toHaveBeenCalledTimes(1)
  })

  test('viewers get no add button, plain titles, and cannot rename or drag', () => {
    const f = file()
    const { el, a } = mount(f, { readOnly: true })
    expect(el.querySelector('[aria-label="Add sheet"]')).toBeNull()
    const one = tabEl(el, 'One')
    expect(one.title).toBe('One')
    act(() => one.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(el.querySelector('input[aria-label="Sheet name"]')).toBeNull()
    keyDown(one, 'F2')
    expect(el.querySelector('input[aria-label="Sheet name"]')).toBeNull()
    pointer(one, 'pointerdown', { clientX: 10 })
    pointer(el.querySelector('[role=tablist]')!, 'pointermove', { clientX: 300 })
    pointer(el.querySelector('[role=tablist]')!, 'pointerup', { clientX: 300 })
    expect(a.move).not.toHaveBeenCalled()
  })

  test('arrow keys move between visible tabs (wrapping) and focus the target', () => {
    const f = file({ hidden: ['Two'] })
    const { el, a } = mount(f)
    keyDown(tabEl(el, 'One'), 'ArrowLeft')
    expect(a.select).toHaveBeenLastCalledWith(f.tabs[3].id)
    keyDown(tabEl(el, 'One'), 'ArrowRight')
    expect(a.select).toHaveBeenLastCalledWith(f.tabs[2].id)
    flushFrames()
    expect(document.activeElement).toBe(tabEl(el, 'Three'))
    // Other keys are ignored.
    keyDown(tabEl(el, 'One'), 'x')
    expect(a.select).toHaveBeenCalledTimes(2)
  })
})

describe('rename', () => {
  test('double-click opens the field; Enter commits a trimmed new name and refocuses the tab', () => {
    const f = file()
    const { el, a } = mount(f)
    act(() => tabEl(el, 'Two').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    const input = el.querySelector<HTMLInputElement>('input[aria-label="Sheet name"]')!
    expect(input.value).toBe('Two')
    expect(document.activeElement).toBe(input)
    typeInto(input, '  Costs  ')
    keyDown(input, 'Enter')
    expect(a.rename).toHaveBeenCalledWith(f.tabs[1].id, 'Costs')
    expect(el.querySelector('input[aria-label="Sheet name"]')).toBeNull()
    flushFrames()
    expect(document.activeElement).toBe(tabEl(el, 'Two'))
  })

  test('an error keeps the field open with an alert', () => {
    const f = file()
    const { el, a } = mount(f, { a: actions('That name is taken') })
    keyDown(tabEl(el, 'One'), 'F2')
    const input = el.querySelector<HTMLInputElement>('input[aria-label="Sheet name"]')!
    typeInto(input, 'Two')
    keyDown(input, 'Enter')
    expect(a.rename).toHaveBeenCalledWith(f.tabs[0].id, 'Two')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(el.querySelector('[role=alert]')!.textContent).toBe('That name is taken')
    // The active tab's options button hides while it is being renamed.
    expect(el.querySelector('.sg-tab-more')).toBeNull()
  })

  test('Escape, an unchanged name or a blank name cancels without renaming', () => {
    const f = file()
    const { el, a } = mount(f)
    keyDown(tabEl(el, 'One'), 'F2')
    let input = el.querySelector<HTMLInputElement>('input[aria-label="Sheet name"]')!
    typeInto(input, 'Other')
    keyDown(input, 'Escape')
    expect(el.querySelector('input[aria-label="Sheet name"]')).toBeNull()

    keyDown(tabEl(el, 'One'), 'F2')
    input = el.querySelector<HTMLInputElement>('input[aria-label="Sheet name"]')!
    act(() => input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    expect(el.querySelector('input[aria-label="Sheet name"]')).toBeNull()

    keyDown(tabEl(el, 'One'), 'F2')
    input = el.querySelector<HTMLInputElement>('input[aria-label="Sheet name"]')!
    typeInto(input, '   ')
    keyDown(input, 'a')
    keyDown(input, 'Enter')
    expect(el.querySelector('input[aria-label="Sheet name"]')).toBeNull()
    expect(a.rename).not.toHaveBeenCalled()
  })
})

describe('all sheets list', () => {
  test('lists every tab; picking a hidden one unhides it first', () => {
    const f = file({ hidden: ['Three'], color: { One: '#30a46c' } })
    const { el, a } = mount(f)
    const toggleBtn = button(el, 'All sheets')
    expect(toggleBtn.title).toBe('All sheets (1 hidden)')
    click(toggleBtn)
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true')
    const items = [...menu()!.querySelectorAll('button')]
    expect(items.map((b) => b.textContent)).toEqual([
      'One',
      'Two',
      'ThreeHidden · click to show',
      'Four',
    ])
    expect(items[0].getAttribute('aria-checked')).toBe('true')
    expect(menu()!.querySelector('.sg-tab-swatch')).toBeTruthy()
    expect(document.activeElement).toBe(items[0])
    click(items[2])
    expect(a.hide).toHaveBeenCalledWith(f.tabs[2].id, false)
    expect(a.select).toHaveBeenCalledWith(f.tabs[2].id)
    expect(menu()).toBeNull()
  })

  test('viewers see hidden tabs labelled but selecting does not unhide', () => {
    const f = file({ hidden: ['Two'] })
    const { el, a } = mount(f, { readOnly: true })
    click(button(el, 'All sheets'))
    const two = [...menu()!.querySelectorAll('button')][1]
    expect(two.textContent).toBe('TwoHidden')
    click(two)
    expect(a.hide).not.toHaveBeenCalled()
    expect(a.select).toHaveBeenCalledWith(f.tabs[1].id)
  })

  test('arrow keys cycle items; Escape, Tab and outside pointerdown close; toggle closes too', () => {
    const f = file()
    const { el } = mount(f)
    expect(button(el, 'All sheets').title).toBe('All sheets')
    click(button(el, 'All sheets'))
    const items = [...menu()!.querySelectorAll<HTMLButtonElement>('button')]
    keyDown(menu()!, 'ArrowDown')
    expect(document.activeElement).toBe(items[1])
    keyDown(menu()!, 'ArrowRight')
    expect(document.activeElement).toBe(items[2])
    keyDown(menu()!, 'ArrowUp')
    expect(document.activeElement).toBe(items[1])
    keyDown(menu()!, 'ArrowLeft')
    keyDown(menu()!, 'ArrowLeft')
    expect(document.activeElement).toBe(items[3])
    keyDown(menu()!, 'Home')
    expect(menu()).toBeTruthy()
    keyDown(menu()!, 'Escape')
    expect(menu()).toBeNull()

    click(button(el, 'All sheets'))
    keyDown(menu()!, 'Tab')
    expect(menu()).toBeNull()

    click(button(el, 'All sheets'))
    // A pointerdown inside the menu keeps it open; outside closes it.
    pointer(menu()!.querySelector('button')!, 'pointerdown')
    expect(menu()).toBeTruthy()
    pointer(document.body, 'pointerdown')
    expect(menu()).toBeNull()

    click(button(el, 'All sheets'))
    click(button(el, 'All sheets'))
    expect(menu()).toBeNull()
  })
})

describe('tab options menu', () => {
  test('context menu selects the tab and every item runs its action then closes', () => {
    const f = file({ color: { Two: '#e5484d' } })
    const { el, a } = mount(f, { active: f.tabs[1].id })
    const open = () =>
      act(() =>
        tabEl(el, 'Two').dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 500 }),
        ),
      )
    open()
    expect(a.select).toHaveBeenCalledWith(f.tabs[1].id)
    expect(menu()!.getAttribute('aria-label')).toBe('Options for Two')
    expect(menu()!.style.left).toBe('40px')
    expect(menu()!.querySelector('[aria-label="Color #e5484d"]')!.getAttribute('aria-checked')).toBe(
      'true',
    )
    const id = f.tabs[1].id
    const runs: [string, () => void][] = [
      ['Duplicate', () => expect(a.duplicate).toHaveBeenCalledWith(id)],
      ['Move left', () => expect(a.move).toHaveBeenLastCalledWith(id, 0)],
      ['Move right', () => expect(a.move).toHaveBeenLastCalledWith(id, 2)],
      ['No color', () => expect(a.color).toHaveBeenLastCalledWith(id, null)],
      ['Hide sheet', () => expect(a.hide).toHaveBeenCalledWith(id, true)],
      ['Delete', () => expect(a.remove).toHaveBeenCalledWith(id)],
    ]
    for (const [name, check] of runs) {
      open()
      click(item(name))
      check()
      expect(menu()).toBeNull()
      // Closing returns focus to the tab.
      flushFrames()
      expect(document.activeElement).toBe(tabEl(el, 'Two'))
    }
    open()
    click(menu()!.querySelector('[aria-label="Color #30a46c"]'))
    expect(a.color).toHaveBeenLastCalledWith(id, '#30a46c')
  })

  test('Rename from the menu opens the rename field', () => {
    const f = file()
    const { el } = mount(f)
    click(button(el, 'Options for One'))
    expect(menu()).toBeTruthy()
    click(item('Rename'))
    expect(el.querySelector<HTMLInputElement>('input[aria-label="Sheet name"]')!.value).toBe('One')
  })

  test('first/last tabs cannot move further; the only visible tab cannot be hidden or deleted', () => {
    const f = file({ hidden: ['Two', 'Three', 'Four'] })
    const { el } = mount(f)
    keyDown(tabEl(el, 'One'), 'F10', { shiftKey: true })
    expect(item('Move left').disabled).toBe(true)
    expect(item('Move right').disabled).toBe(false)
    expect(item('No color').disabled).toBe(true)
    expect(item('Hide sheet').disabled).toBe(true)
    expect(item('Delete').title).toBe('The last visible sheet can’t be hidden or deleted')
    keyDown(menu()!, 'Escape')

    const g = file()
    const last = mount(g, { active: g.tabs[3].id })
    keyDown(tabEl(last.el, 'Four'), 'ContextMenu')
    expect(item('Move right').disabled).toBe(true)
    expect(item('Hide sheet').disabled).toBe(false)
  })

  test('viewers can open the menu but every action is disabled', () => {
    const f = file()
    mount(f, { readOnly: true })
    keyDown(document.querySelector('[role=tab]')!, 'ContextMenu')
    const buttons = [...menu()!.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons.length).toBeGreaterThan(5)
    expect(buttons.every((b) => b.disabled)).toBe(true)
  })

  test('a menu for a tab that disappears renders nothing', () => {
    const f = file()
    const a = actions()
    const { el, root } = renderNode(<Tabs file={f} active={f.tabs[0].id} readOnly={false} actions={a} />)
    click(button(el, 'Options for One'))
    expect(menu()).toBeTruthy()
    const without = { ...f, tabs: f.tabs.slice(1) }
    act(() => root.render(<Tabs file={without} active={f.tabs[1].id} readOnly={false} actions={a} />))
    expect(menu()).toBeNull()
  })
})

describe('drag to move', () => {
  /** Lay tabs out 100px apart so dropIndex has real geometry. */
  function layout(el: HTMLElement) {
    // jsdom has no pointer capture.
    el.querySelector<HTMLElement>('[role=tablist]')!.setPointerCapture = vi.fn()
    tabEls(el).forEach((t, i) => {
      t.getBoundingClientRect = () =>
        ({ left: i * 100, width: 100, top: 0, height: 20, right: i * 100 + 100, bottom: 20 }) as DOMRect
    })
  }
  function drag(el: HTMLElement, name: string, fromX: number, toX: number) {
    const strip = el.querySelector('[role=tablist]')!
    pointer(tabEl(el, name), 'pointerdown', { clientX: fromX })
    pointer(strip, 'pointermove', { clientX: toX })
  }

  test('dropping after a later tab maps the slot to a full-list index', () => {
    const f = file({ hidden: ['Three'] })
    const { el, a } = mount(f)
    layout(el)
    drag(el, 'One', 10, 250) // past the middle of the last visible tab (Four at 200..300)
    expect(el.querySelectorAll('.sg-tab-drop')).toHaveLength(1)
    pointer(el.querySelector('[role=tablist]')!, 'pointerup')
    // Visible: One, Two, Four → slot 3 (end); full list without One: Two, Three, Four → index 3.
    expect(a.move).toHaveBeenCalledWith(f.tabs[0].id, 3)
    expect(el.querySelector('.sg-tab-drop')).toBeNull()
  })

  test('dropping before an earlier tab moves to that tab’s index', () => {
    const f = file({ hidden: ['One'] })
    const { el, a } = mount(f, { active: f.tabs[1].id })
    layout(el)
    drag(el, 'Four', 250, 20) // before Two
    expect(el.querySelector('.sg-tab-wrap .sg-tab-drop')).toBeTruthy()
    pointer(el.querySelector('[role=tablist]')!, 'pointerup')
    // Full list without Four: One(hidden), Two, Three → Two sits at index 1.
    expect(a.move).toHaveBeenCalledWith(f.tabs[3].id, 1)
  })

  test('small moves, drops in place, non-primary buttons and cancel do nothing', () => {
    const f = file()
    const { el, a } = mount(f)
    layout(el)
    const strip = el.querySelector('[role=tablist]')!
    // Movement under the 5px threshold is a click, not a drag.
    drag(el, 'Two', 150, 153)
    pointer(strip, 'pointerup')
    // Dropping on its own slot.
    drag(el, 'Two', 150, 160)
    pointer(strip, 'pointermove', { clientX: 140 })
    pointer(strip, 'pointerup')
    // Right button does not start a drag.
    pointer(tabEl(el, 'Two'), 'pointerdown', { clientX: 150, button: 2 })
    pointer(strip, 'pointermove', { clientX: 400 })
    pointer(strip, 'pointerup')
    // Cancel drops the drag.
    drag(el, 'Two', 150, 400)
    pointer(strip, 'pointercancel')
    pointer(strip, 'pointerup')
    // Moving with no drag in progress is ignored.
    pointer(strip, 'pointermove', { clientX: 10 })
    expect(a.move).not.toHaveBeenCalled()
  })
})
