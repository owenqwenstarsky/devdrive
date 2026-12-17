import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Command } from './registry'
import type { FocusInfo } from './focus'
import {
  ariaShortcut,
  composing,
  detectPlatform,
  eventKey,
  findShortcut,
  formatShortcut,
  matches,
  parseShortcut,
  scopeLabel,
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

afterEach(() => vi.unstubAllGlobals())

describe('detectPlatform', () => {
  test('uses userAgentData, then platform, then userAgent, and defaults to other', () => {
    vi.stubGlobal('navigator', { userAgentData: { platform: 'macOS' }, platform: 'Win32' })
    expect(detectPlatform()).toBe('mac')
    vi.stubGlobal('navigator', { platform: 'iPhone' })
    expect(detectPlatform()).toBe('mac')
    vi.stubGlobal('navigator', { platform: '', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })
    expect(detectPlatform()).toBe('other')
    vi.stubGlobal('navigator', {})
    expect(detectPlatform()).toBe('other')
    vi.stubGlobal('navigator', undefined)
    expect(detectPlatform()).toBe('other')
  })
})

describe('parsing and keys', () => {
  test('accepts modifier aliases, function keys and the plus key', () => {
    expect(parseShortcut('CmdOrCtrl+Control+Command+Option+Shift+F12')).toEqual({
      key: 'f12',
      mod: true,
      ctrl: true,
      meta: true,
      alt: true,
      shift: true,
    })
    expect(parseShortcut('Opt+Esc')).toMatchObject({ alt: true, key: 'escape' })
    expect(parseShortcut('Mod++')).toMatchObject({ mod: true, key: '+' })
    expect(parseShortcut('Ctrl+Plus').key).toBe('=')
    expect(() => parseShortcut('Mod+Shift')).toThrow('Shortcut needs a key')
  })

  test('eventKey falls back through key, code and named keys', () => {
    expect(eventKey({ key: '', code: 'KeyQ' })).toBe('q')
    expect(eventKey({ key: 'Dead', code: 'Digit7' })).toBe('7')
    expect(eventKey({ key: '¨', code: 'Backslash' })).toBe('\\')
    expect(eventKey({ key: 'Escape', code: '' })).toBe('escape')
    expect(eventKey({ key: undefined as unknown as string, code: undefined as unknown as string })).toBe(
      '',
    )
  })

  test('composing detects IME by flag or keyCode 229', () => {
    expect(composing({ isComposing: false, keyCode: 229 })).toBe(true)
    expect(composing({ isComposing: true, keyCode: 0 })).toBe(true)
    expect(composing({ isComposing: false, keyCode: 65 })).toBe(false)
  })

  test('invalid specs never match and are shown verbatim', () => {
    expect(matches('Mod+', key('b', { ctrlKey: true }), 'other')).toBe(false)
    expect(formatShortcut('Shift+', 'mac')).toBe('Shift+')
    expect(ariaShortcut('Alt+', 'other')).toBeUndefined()
  })
})

describe('formatting', () => {
  test('macOS symbols and modifier order', () => {
    expect(formatShortcut('Ctrl+Alt+Shift+Cmd+Enter', 'mac')).toBe('⌃⌥⇧⌘↩')
    expect(formatShortcut('F5', 'mac')).toBe('f5')
    expect(formatShortcut('Mod+/', 'mac')).toBe('⌘/')
    expect(formatShortcut('Space', 'mac')).toBe('Space')
  })

  test('other platforms spell out modifiers including Win', () => {
    expect(formatShortcut('Meta+Alt+Shift+Left', 'other')).toBe('Win+Alt+Shift+Left')
    expect(formatShortcut('Ctrl+PageDown', 'other')).toBe('Ctrl+PgDn')
    expect(formatShortcut('Tab', 'other')).toBe('Tab')
  })

  test('aria descriptions for each platform', () => {
    expect(ariaShortcut('Mod+Space', 'mac')).toBe('Meta+Space')
    expect(ariaShortcut('Ctrl+Alt+Shift+k', 'mac')).toBe('Control+Alt+Shift+K')
    expect(ariaShortcut('Mod+Meta+k', 'other')).toBe('Control+Meta+K')
    expect(ariaShortcut('Cmd+x', 'mac')).toBe('Meta+X')
    expect(scopeLabel.canvas).toBe('On the slide')
  })
})

describe('findShortcut routing', () => {
  test('nothing matches, or only a non-matching scoped command matches', () => {
    expect(findShortcut([cmd('a', 'Mod+B')], key('q', { ctrlKey: true }), where(), 'other')).toBeNull()
    const grid = cmd('grid.x', 'Mod+B', 'grid')
    expect(
      findShortcut([grid], key('b', { ctrlKey: true }), where({ scope: 'text' }), 'other'),
    ).toBeNull()
  })

  test('global Alt+Mod chords still work in text fields; plain keys outside the editor do not', () => {
    const heading = cmd('format.h1', 'Alt+Mod+1')
    const hit = findShortcut(
      [heading],
      key('1', { ctrlKey: true, altKey: true }),
      where({ editable: true }),
      'other',
    )
    expect(hit?.command.id).toBe('format.h1')
    expect(
      findShortcut(
        [heading],
        key('1', { ctrlKey: true, altKey: true }),
        where({ inEditor: false }),
        'other',
      ),
    ).toBeNull()
  })

  test('canvas commands keep plain keys inside editable fields but non-text Mod chords still fire', () => {
    const del = cmd('canvas.delete', 'Delete', 'canvas')
    const dup = cmd('canvas.duplicate', 'Mod+D', 'canvas')
    const focus = where({ scope: 'canvas', editable: true })
    expect(findShortcut([del], key('Delete'), focus, 'other')).toBeNull()
    expect(findShortcut([dup], key('d', { ctrlKey: true }), focus, 'other')?.command.id).toBe(
      'canvas.duplicate',
    )
    expect(findShortcut([dup], key('d', { metaKey: true }), focus, 'mac')?.command.id).toBe(
      'canvas.duplicate',
    )
  })
})
