// Keyboard shortcuts: parse platform-neutral specs ('Mod+Shift+Z'), format them for display, match
// keyboard events and decide which registered command a key press belongs to.
//
// Rules for routing (see findShortcut):
//   • Never act while an input method is composing text (IME) or when another handler already
//     consumed the event (for example ProseMirror's own keymap).
//   • A command whose scope matches the focused region wins (text, grid, canvas, panel).
//   • Global commands do not steal native text-editing keys (undo, select all, clipboard, plain keys)
//     from inputs, textareas or contenteditable regions.
//   • Dialogs own the keyboard while open, and nothing outside the editor root is intercepted.
import type { Command, Scope } from './registry'
import { shortcutsOf } from './registry'
import type { FocusInfo } from './focus'

export type Platform = 'mac' | 'other'

export function detectPlatform(): Platform {
  if (typeof navigator === 'undefined') return 'other'
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  const name = nav.userAgentData?.platform || nav.platform || nav.userAgent || ''
  return /mac|iphone|ipad|ipod/i.test(name) ? 'mac' : 'other'
}

export type Chord = {
  /** Normalized key: lowercase letter or digit, punctuation character or a named key ('enter'). */
  key: string
  /** ⌘ on macOS, Ctrl elsewhere. */
  mod: boolean
  ctrl: boolean
  meta: boolean
  alt: boolean
  shift: boolean
}

const named: Record<string, string> = {
  esc: 'escape',
  escape: 'escape',
  enter: 'enter',
  return: 'enter',
  tab: 'tab',
  space: ' ',
  spacebar: ' ',
  backspace: 'backspace',
  delete: 'delete',
  del: 'delete',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  arrowup: 'arrowup',
  arrowdown: 'arrowdown',
  arrowleft: 'arrowleft',
  arrowright: 'arrowright',
  home: 'home',
  end: 'end',
  pageup: 'pageup',
  pagedown: 'pagedown',
  plus: '=',
  minus: '-',
  slash: '/',
}

function normalizeKey(key: string) {
  const k = key.toLowerCase()
  if (named[k]) return named[k]
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(k)) return k
  return k
}

/** Parse 'Mod+Shift+Z', 'Alt+Mod+1', 'Ctrl+Enter', 'Shift+/', 'F2'. Throws on an empty key. */
export function parseShortcut(spec: string): Chord {
  const chord: Chord = { key: '', mod: false, ctrl: false, meta: false, alt: false, shift: false }
  // A trailing '+' is the plus key itself ('Mod++').
  const parts = spec.endsWith('++') ? [...spec.slice(0, -2).split('+'), '+'] : spec.split('+')
  for (const raw of parts) {
    const p = raw.trim().toLowerCase()
    if (p === 'mod' || p === 'cmdorctrl') chord.mod = true
    else if (p === 'ctrl' || p === 'control') chord.ctrl = true
    else if (p === 'cmd' || p === 'meta' || p === 'command') chord.meta = true
    else if (p === 'alt' || p === 'option' || p === 'opt') chord.alt = true
    else if (p === 'shift') chord.shift = true
    else if (p) chord.key = normalizeKey(raw.trim())
  }
  if (!chord.key) throw new Error('Shortcut needs a key: ' + spec)
  return chord
}

const codeKeys: Record<string, string> = {
  Slash: '/',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Equal: '=',
  Minus: '-',
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Space: ' ',
  NumpadAdd: '=',
  NumpadSubtract: '-',
}

/** The normalized key of a keyboard event, stable under Shift and Option (macOS) modifiers. */
export function eventKey(e: Pick<KeyboardEvent, 'key' | 'code'>): string {
  const key = e.key || ''
  // Letters and digits as typed (respects the user's keyboard layout).
  if (/^[a-z0-9]$/i.test(key)) return key.toLowerCase()
  const code = e.code || ''
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase()
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (codeKeys[code]) return codeKeys[code]
  return normalizeKey(key)
}

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>

/** True when the event matches the chord on the given platform. */
export function matchChord(chord: Chord, e: KeyLike, platform: Platform = detectPlatform()) {
  const mac = platform === 'mac'
  const meta = mac ? chord.mod || chord.meta : chord.meta
  const ctrl = mac ? chord.ctrl : chord.mod || chord.ctrl
  return (
    eventKey(e) === chord.key &&
    e.metaKey === meta &&
    e.ctrlKey === ctrl &&
    e.altKey === chord.alt &&
    e.shiftKey === chord.shift
  )
}

const cache = new Map<string, Chord | null>()
function cached(spec: string) {
  if (!cache.has(spec)) {
    try {
      cache.set(spec, parseShortcut(spec))
    } catch {
      cache.set(spec, null)
    }
  }
  return cache.get(spec) ?? null
}

/** True when the event matches the shortcut spec. Invalid specs never match. */
export function matches(spec: string, e: KeyLike, platform: Platform = detectPlatform()) {
  const chord = cached(spec)
  return !!chord && matchChord(chord, e, platform)
}

const macSymbols: Record<string, string> = {
  enter: '↩',
  escape: 'Esc',
  tab: '⇥',
  backspace: '⌫',
  delete: '⌦',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  ' ': 'Space',
  pageup: 'PgUp',
  pagedown: 'PgDn',
  home: 'Home',
  end: 'End',
}
const otherNames: Record<string, string> = {
  enter: 'Enter',
  escape: 'Esc',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
  ' ': 'Space',
  pageup: 'PgUp',
  pagedown: 'PgDn',
  home: 'Home',
  end: 'End',
}

/** Human-readable shortcut: '⇧⌘Z' on macOS, 'Ctrl+Shift+Z' elsewhere. */
export function formatShortcut(spec: string, platform: Platform = detectPlatform()) {
  const c = cached(spec)
  if (!c) return spec
  const mac = platform === 'mac'
  const key =
    (mac ? macSymbols : otherNames)[c.key] ?? (c.key.length === 1 ? c.key.toUpperCase() : c.key)
  if (mac) {
    // macOS order: Control, Option, Shift, Command.
    return (
      (c.ctrl ? '⌃' : '') +
      (c.alt ? '⌥' : '') +
      (c.shift ? '⇧' : '') +
      (c.mod || c.meta ? '⌘' : '') +
      key
    )
  }
  const mods = [
    c.mod || c.ctrl ? 'Ctrl' : '',
    c.meta ? 'Win' : '',
    c.alt ? 'Alt' : '',
    c.shift ? 'Shift' : '',
  ]
  return [...mods.filter(Boolean), key].join('+')
}

/** Accessible description for aria-keyshortcuts ('Meta+Shift+Z' / 'Control+Shift+Z'). */
export function ariaShortcut(spec: string, platform: Platform = detectPlatform()) {
  const c = cached(spec)
  if (!c) return undefined
  const mac = platform === 'mac'
  const key = c.key === ' ' ? 'Space' : c.key.length === 1 ? c.key.toUpperCase() : c.key
  return [
    (mac ? c.ctrl : c.mod || c.ctrl) ? 'Control' : '',
    (mac ? c.mod || c.meta : c.meta) ? 'Meta' : '',
    c.alt ? 'Alt' : '',
    c.shift ? 'Shift' : '',
    key,
  ]
    .filter(Boolean)
    .join('+')
}

/** True while an input method editor is composing (never treat these keys as shortcuts). */
export const composing = (e: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>) =>
  !!e.isComposing || e.keyCode === 229

/** Keys that belong to text editing inside inputs and contenteditable regions. */
function nativeTextKey(c: Chord) {
  const primary = c.mod || c.ctrl || c.meta
  if (!primary) return true
  if (c.alt) return false
  return [
    'z',
    'y',
    'a',
    'c',
    'x',
    'v',
    'backspace',
    'delete',
    'arrowleft',
    'arrowright',
    'arrowup',
    'arrowdown',
    'home',
    'end',
  ].includes(c.key)
}

export type ShortcutMatch = { command: Command; spec: string }

/**
 * Find the command a key press belongs to, or null to let the browser and focused control handle
 * it. `focus` describes where the event happened (see focus.ts).
 */
export function findShortcut(
  commands: readonly Command[],
  e: KeyLike & Pick<KeyboardEvent, 'isComposing' | 'keyCode' | 'defaultPrevented'>,
  focus: FocusInfo,
  platform: Platform = detectPlatform(),
): ShortcutMatch | null {
  if (composing(e) || e.defaultPrevented || focus.inDialog) return null
  const hits: ShortcutMatch[] = []
  for (const command of commands)
    for (const spec of shortcutsOf(command)) if (matches(spec, e, platform)) hits.push({ command, spec })
  if (!hits.length) return null
  const scoped = hits.find(
    (h) =>
      h.command.scope !== 'global' &&
      h.command.scope === focus.scope &&
      // A text field inside a panel or on the canvas keeps its native editing keys (Backspace in the
      // speaker notes must not delete the slide). The grid is exempt: its key surface is always a
      // textarea and the grid decides itself whether a cell is being edited.
      !(
        focus.editable &&
        h.command.scope !== 'text' &&
        h.command.scope !== 'grid' &&
        nativeTextKey(cached(h.spec)!)
      ),
  )
  if (scoped) return scoped
  const global = hits.find((h) => h.command.scope === 'global')
  if (!global) return null
  const chord = cached(global.spec)!
  if (focus.editable && nativeTextKey(chord)) return null
  if (!focus.inEditor) return null
  return global
}

/** Scopes a command can be triggered from, for shortcut help. */
export const scopeLabel: Record<Scope, string> = {
  global: 'Anywhere',
  text: 'In text',
  grid: 'In the grid',
  canvas: 'On the slide',
  panel: 'In panels',
}
