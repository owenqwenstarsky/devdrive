// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import { focusInfo, moveFocus, rememberFocus } from './focus'

describe('focus', () => {
  test('reports scope, editability and dialogs', () => {
    document.body.innerHTML = `
      <div data-editor-root>
        <div data-scope="grid"><div id="grid" tabindex="0"></div><input id="cell"></div>
        <div data-scope="text"><div id="text" contenteditable="true"></div></div>
        <input id="title">
        <div role="dialog"><input id="dialog"></div>
      </div>
      <input id="outside">`
    const at = (id: string) => focusInfo(document.getElementById(id))
    expect(at('grid')).toEqual({ scope: 'grid', editable: false, inEditor: true, inDialog: false })
    expect(at('cell')).toMatchObject({ scope: 'grid', editable: true })
    expect(at('text')).toMatchObject({ scope: 'text', editable: true })
    expect(at('title')).toMatchObject({ scope: null, editable: true, inEditor: true })
    expect(at('dialog').inDialog).toBe(true)
    expect(at('outside').inEditor).toBe(false)
  })

  test('restores focus and input selection after a menu', () => {
    document.body.innerHTML = '<input id="a" value="hello world"><button id="menu">Menu</button>'
    const input = document.getElementById('a') as HTMLInputElement
    input.focus()
    input.setSelectionRange(2, 5)
    const restore = rememberFocus()
    document.getElementById('menu')!.focus()
    input.setSelectionRange(0, 0)
    restore()
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 5])
  })

  test('roving focus wraps', () => {
    document.body.innerHTML = '<button>a</button><button>b</button><button>c</button>'
    const items = Array.from(document.querySelectorAll('button'))
    items[2].focus()
    expect(moveFocus(items, items[2], 'ArrowDown')).toBe(items[0])
    expect(moveFocus(items, items[0], 'ArrowUp')).toBe(items[2])
    expect(moveFocus(items, items[0], 'End')).toBe(items[2])
    expect(moveFocus(items, items[0], 'x')).toBeNull()
  })
})
