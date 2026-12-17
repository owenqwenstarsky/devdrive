// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  focusFirst,
  focusInfo,
  focusables,
  isEditable,
  moveFocus,
  rememberFocus,
  scopeProps,
  trapTab,
} from './focus'

afterEach(() => {
  document.body.innerHTML = ''
  document.getSelection()?.removeAllRanges()
})

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

describe('isEditable and focusInfo', () => {
  test('recognises text entry targets and rejects everything else', () => {
    document.body.innerHTML = `
      <textarea id="ta"></textarea>
      <select id="sel"></select>
      <input id="plain">
      <input id="num" type="number">
      <input id="box" type="checkbox">
      <div id="ce" contenteditable="true"></div>
      <div id="div"></div>`
    expect(isEditable(null)).toBe(false)
    expect(isEditable(undefined)).toBe(false)
    expect(isEditable(byId('ta'))).toBe(true)
    expect(isEditable(byId('sel'))).toBe(true)
    expect(isEditable(byId('plain'))).toBe(true)
    expect(isEditable(byId('num'))).toBe(true)
    expect(isEditable(byId('box'))).toBe(false)
    expect(isEditable(byId('ce'))).toBe(true)
    expect(isEditable(byId('div'))).toBe(false)
  })

  test('non-elements and unknown scopes report no region', () => {
    expect(focusInfo(null)).toEqual({ scope: null, editable: false, inEditor: false, inDialog: false })
    expect(focusInfo(window)).toEqual({ scope: null, editable: false, inEditor: false, inDialog: false })
    document.body.innerHTML = '<div data-scope="bogus"><button id="b"></button></div>'
    expect(focusInfo(byId('b')).scope).toBeNull()
    expect(scopeProps('canvas')).toEqual({ 'data-scope': 'canvas' })
  })
})

describe('rememberFocus', () => {
  test('restores a contenteditable caret range and scroll positions', () => {
    document.body.innerHTML =
      '<div id="scroller"><div id="ed" contenteditable="true" tabindex="0">hello world</div></div><button id="menu">m</button>'
    const scroller = byId('scroller')
    scroller.scrollTop = 40
    scroller.scrollLeft = 7
    const ed = byId('ed')
    ed.focus()
    const range = document.createRange()
    range.setStart(ed.firstChild!, 2)
    range.setEnd(ed.firstChild!, 5)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
    const restore = rememberFocus()
    byId('menu').focus()
    document.getSelection()!.removeAllRanges()
    scroller.scrollTop = 0
    scroller.scrollLeft = 0
    restore()
    expect(document.activeElement).toBe(ed)
    expect(scroller.scrollTop).toBe(40)
    expect(scroller.scrollLeft).toBe(7)
    const sel = document.getSelection()!
    expect(sel.rangeCount).toBe(1)
    expect(sel.toString()).toBe('llo')
  })

  test('a range whose node was removed is restored at its live boundary', () => {
    document.body.innerHTML =
      '<div id="ed" tabindex="0"><span id="s">text</span></div><button id="b">b</button>'
    const ed = byId('ed')
    ed.focus()
    const range = document.createRange()
    range.selectNodeContents(byId('s'))
    document.getSelection()!.addRange(range)
    const restore = rememberFocus()
    byId('b').focus()
    byId('s').remove()
    restore()
    expect(document.activeElement).toBe(ed)
    const sel = document.getSelection()!
    expect(sel.rangeCount).toBe(1)
    expect(sel.getRangeAt(0).startContainer).toBe(ed)
    expect(sel.toString()).toBe('')
  })

  test('does nothing when focus was on the body or the element is gone', () => {
    document.body.innerHTML = '<input id="a">'
    ;(document.activeElement as HTMLElement | null)?.blur()
    const onBody = rememberFocus()
    byId('a').focus()
    onBody()
    expect(document.activeElement).toBe(byId('a'))

    const restoreGone = rememberFocus()
    byId('a').remove()
    expect(() => restoreGone()).not.toThrow()
  })

  test('restores focus to a control without a selection', () => {
    document.body.innerHTML = '<button id="a">a</button><button id="b">b</button>'
    byId('a').focus()
    const restore = rememberFocus()
    byId('b').focus()
    restore()
    expect(document.activeElement).toBe(byId('a'))
  })

  test('tolerates inputs whose selection APIs throw', () => {
    document.body.innerHTML = '<input id="a" value="abc"><button id="b">b</button>'
    const input = byId<HTMLInputElement>('a')
    input.focus()
    Object.defineProperty(input, 'selectionStart', {
      configurable: true,
      get: () => {
        throw new Error('no selection')
      },
    })
    const restore = rememberFocus()
    byId('b').focus()
    restore()
    expect(document.activeElement).toBe(input)
  })

  test('restores a collapsed caret and survives setSelectionRange failures', () => {
    document.body.innerHTML = '<textarea id="t">abcdef</textarea><button id="b">b</button>'
    const t = byId<HTMLTextAreaElement>('t')
    t.focus()
    t.setSelectionRange(3, 3)
    Object.defineProperty(t, 'selectionEnd', { configurable: true, get: () => null })
    const restore = rememberFocus()
    byId('b').focus()
    const spy = vi.spyOn(t, 'setSelectionRange')
    restore()
    expect(spy).toHaveBeenCalledWith(3, 3)
    spy.mockImplementation(() => {
      throw new Error('unsupported')
    })
    byId('b').focus()
    expect(() => restore()).not.toThrow()
    expect(document.activeElement).toBe(t)
  })
})

describe('focusables, focusFirst and trapTab', () => {
  test('lists focusable descendants except hidden, inert and disabled ones', () => {
    document.body.innerHTML = `
      <div id="c">
        <a href="#x" id="link">l</a>
        <button id="btn">b</button>
        <button disabled>d</button>
        <input type="hidden">
        <div hidden><button>h</button></div>
        <div inert><button>i</button></div>
        <div aria-hidden="true"><button>a</button></div>
        <span tabindex="-1">no</span>
        <span tabindex="0" id="span">yes</span>
        <div contenteditable="true" id="ce"></div>
      </div>`
    expect(focusables(byId('c')).map((e) => e.id)).toEqual(['link', 'btn', 'span', 'ce'])
  })

  test('focusFirst focuses the first control, or the container when it has none', () => {
    document.body.innerHTML =
      '<div id="c"><button id="b">b</button></div><div id="empty" tabindex="0"></div>'
    focusFirst(null)
    focusFirst(byId('c'))
    expect(document.activeElement).toBe(byId('b'))
    focusFirst(byId('empty'))
    expect(document.activeElement).toBe(byId('empty'))
  })

  test('trapTab wraps Tab and Shift+Tab inside the container', () => {
    document.body.innerHTML =
      '<div id="c"><button id="a">a</button><button id="m">m</button><button id="z">z</button></div><div id="none"></div>'
    const c = byId('c')
    const ev = (key: string, shiftKey = false) => ({ key, shiftKey, preventDefault: vi.fn() })

    const other = ev('Enter')
    trapTab(other, c)
    expect(other.preventDefault).not.toHaveBeenCalled()

    const nothing = ev('Tab')
    trapTab(nothing, byId('none'))
    expect(nothing.preventDefault).not.toHaveBeenCalled()

    byId('z').focus()
    const forward = ev('Tab')
    trapTab(forward, c)
    expect(forward.preventDefault).toHaveBeenCalled()
    expect(document.activeElement).toBe(byId('a'))

    const back = ev('Tab', true)
    trapTab(back, c)
    expect(back.preventDefault).toHaveBeenCalled()
    expect(document.activeElement).toBe(byId('z'))

    byId('m').focus()
    const middle = ev('Tab')
    trapTab(middle, c)
    const middleBack = ev('Tab', true)
    trapTab(middleBack, c)
    expect(middle.preventDefault).not.toHaveBeenCalled()
    expect(middleBack.preventDefault).not.toHaveBeenCalled()
  })
})

describe('moveFocus', () => {
  test('handles both orientations, Home, End, unknown keys and empty lists', () => {
    document.body.innerHTML = '<button>a</button><button>b</button><button>c</button>'
    const items = Array.from(document.querySelectorAll('button'))
    expect(moveFocus([], null, 'ArrowDown')).toBeNull()
    expect(moveFocus(items, null, 'ArrowDown')).toBe(items[0])
    expect(moveFocus(items, null, 'ArrowUp')).toBe(items[1])
    expect(moveFocus(items, items[0], 'ArrowRight', 'horizontal')).toBe(items[1])
    expect(moveFocus(items, items[0], 'ArrowLeft', 'horizontal')).toBe(items[2])
    expect(moveFocus(items, items[0], 'ArrowDown', 'horizontal')).toBeNull()
    expect(moveFocus(items, items[1], 'End')).toBe(items[2])
    expect(moveFocus(items, items[1], 'Home')).toBe(items[0])
    expect(document.activeElement).toBe(items[0])
    expect(moveFocus(items, items[1], 'x')).toBeNull()
  })
})
