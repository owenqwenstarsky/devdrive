import { describe, expect, test } from 'vitest'
import type { Command } from './registry'
import type { FocusInfo } from './focus'
import {
  ariaShortcut,
  eventKey,
  findShortcut,
  formatShortcut,
  matches,
  parseShortcut,
} from './shortcuts'

const key = (k: string, mods: Partial<KeyboardEvent> = {}, code = '') =>
  ({
    key: k,
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 0,
    defaultPrevented: false,
    ...mods,
  }) as KeyboardEvent

const cmd = (id: string, shortcut: string, scope: Command['scope'] = 'global'): Command => ({
  id,
  label: id,
  shortcut,
  scope,
  run: () => {},
})
const where = (f: Partial<FocusInfo> = {}): FocusInfo => ({
  scope: null,
  editable: false,
  inEditor: true,
  inDialog: false,
  ...f,
})

describe('shortcuts', () => {
  test('parses platform-neutral specs', () => {
    expect(parseShortcut('Mod+Shift+Z')).toMatchObject({ key: 'z', mod: true, shift: true, alt: false })
    expect(parseShortcut('Alt+Mod+1')).toMatchObject({ key: '1', mod: true, alt: true })
    expect(parseShortcut('Mod++').key).toBe('+')
    expect(parseShortcut('Esc').key).toBe('escape')
    expect(() => parseShortcut('Mod+')).toThrow()
  })

  test('Mod is Command on macOS and Ctrl elsewhere', () => {
    expect(matches('Mod+Z', key('z', { metaKey: true }), 'mac')).toBe(true)
    expect(matches('Mod+Z', key('z', { ctrlKey: true }), 'mac')).toBe(false)
    expect(matches('Mod+Z', key('z', { ctrlKey: true }), 'other')).toBe(true)
    expect(matches('Mod+Z', key('Z', { ctrlKey: true, shiftKey: true }), 'other')).toBe(false)
    expect(matches('Mod+Shift+Z', key('Z', { ctrlKey: true, shiftKey: true }), 'other')).toBe(true)
  })

  test('keys stay stable under Shift and Option', () => {
    expect(eventKey(key('?', {}, 'Slash'))).toBe('/')
    expect(eventKey(key('Ω', {}, 'KeyZ'))).toBe('z')
    expect(matches('Mod+Shift+/', key('?', { metaKey: true, shiftKey: true }, 'Slash'), 'mac')).toBe(
      true,
    )
    expect(matches('Alt+Mod+1', key('¡', { metaKey: true, altKey: true }, 'Digit1'), 'mac')).toBe(true)
  })

  test('formats for each platform', () => {
    expect(formatShortcut('Mod+Shift+Z', 'mac')).toBe('⇧⌘Z')
    expect(formatShortcut('Mod+Shift+Z', 'other')).toBe('Ctrl+Shift+Z')
    expect(formatShortcut('Alt+Mod+ArrowUp', 'mac')).toBe('⌥⌘↑')
    expect(ariaShortcut('Mod+/', 'mac')).toBe('Meta+/')
    expect(ariaShortcut('Mod+/', 'other')).toBe('Control+/')
  })

  test('ignores IME composition and already handled events', () => {
    const list = [cmd('save', 'Mod+S')]
    expect(
      findShortcut(list, key('s', { ctrlKey: true, isComposing: true }), where(), 'other'),
    ).toBeNull()
    expect(findShortcut(list, key('s', { ctrlKey: true, keyCode: 229 }), where(), 'other')).toBeNull()
    expect(
      findShortcut(list, key('s', { ctrlKey: true, defaultPrevented: true }), where(), 'other'),
    ).toBeNull()
  })

  test('does not steal text-editing keys from inputs unless the scope matches', () => {
    const list = [
      cmd('edit.undo', 'Mod+Z'),
      cmd('file.save', 'Mod+S'),
      cmd('help', 'Shift+/'),
      cmd('text.bold', 'Mod+B', 'text'),
    ]
    const undo = key('z', { ctrlKey: true })
    expect(findShortcut(list, undo, where({ scope: 'grid' }), 'other')?.command.id).toBe('edit.undo')
    expect(findShortcut(list, undo, where({ editable: true }), 'other')).toBeNull()
    expect(findShortcut(list, undo, where({ editable: true, scope: 'grid' }), 'other')).toBeNull()
    // Save is not a text-editing key: it works while typing.
    expect(
      findShortcut(list, key('s', { ctrlKey: true }), where({ editable: true }), 'other')?.command.id,
    ).toBe('file.save')
    // Plain keys never fire inside inputs.
    expect(
      findShortcut(list, key('?', { shiftKey: true }, 'Slash'), where({ editable: true }), 'other'),
    ).toBeNull()
    expect(findShortcut(list, key('?', { shiftKey: true }, 'Slash'), where(), 'other')?.command.id).toBe(
      'help',
    )
    // A scoped command matching the focused region wins even in contenteditable.
    expect(
      findShortcut(list, key('b', { ctrlKey: true }), where({ editable: true, scope: 'text' }), 'other')
        ?.command.id,
    ).toBe('text.bold')
    expect(findShortcut(list, key('b', { ctrlKey: true }), where({ scope: 'grid' }), 'other')).toBeNull()
  })

  test('dialogs and pages outside the editor keep their keys', () => {
    const list = [cmd('file.save', 'Mod+S')]
    expect(
      findShortcut(list, key('s', { ctrlKey: true }), where({ inDialog: true }), 'other'),
    ).toBeNull()
    expect(
      findShortcut(list, key('s', { ctrlKey: true }), where({ inEditor: false }), 'other'),
    ).toBeNull()
  })
})

test('text fields in panels keep native editing keys; the grid key surface does not', () => {
  const del = (scope: Command['scope']): Command => ({
    id: scope + '.delete',
    label: 'Delete',
    shortcut: 'Backspace',
    scope,
    run: () => {},
  })
  const key = {
    key: 'Backspace',
    code: 'Backspace',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 8,
    defaultPrevented: false,
  }
  const at = (scope: Command['scope'], editable: boolean) => ({
    scope,
    editable,
    inEditor: true,
    inDialog: false,
  })
  expect(findShortcut([del('panel')], key, at('panel', true), 'mac')).toBeNull()
  expect(findShortcut([del('panel')], key, at('panel', false), 'mac')?.command.id).toBe('panel.delete')
  expect(findShortcut([del('grid')], key, at('grid', true), 'mac')?.command.id).toBe('grid.delete')
})
