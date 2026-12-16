// One command registry drives menus, toolbars, tooltips, context menus, command search and keyboard
// shortcuts. Editors register commands; the shell renders them. A command declares everything the UI
// needs: label, search aliases, shortcut, scope, enabled reason, checked/mixed state and handler.
import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react'
import type { ComponentType } from 'react'

export type MenuId =
  'file' | 'edit' | 'view' | 'insert' | 'format' | 'data' | 'slide' | 'arrange' | 'tools' | 'help'

/** Focus scope: where a shortcut applies. 'global' works anywhere in the editor (not inside inputs). */
export type Scope = 'global' | 'text' | 'grid' | 'canvas' | 'panel'
export type Requirement = 'view' | 'comment' | 'edit'

export type Command = {
  /** Stable dotted ID, e.g. 'format.bold', 'insert.table'. */
  id: string
  label: string
  /** Extra words people search for ("line spacing" → 'format.lineHeight'). */
  aliases?: string[]
  /** Platform-neutral shortcut, e.g. 'Mod+B', 'Mod+Shift+Z', 'Alt+Mod+1'. Mod = ⌘ on macOS, Ctrl elsewhere. */
  shortcut?: string
  /** Additional shortcuts for the same command. */
  shortcuts?: string[]
  scope: Scope
  menu?: MenuId
  /** Commands with the same group are separated from other groups in menus and toolbars. */
  group?: string
  /** Submenu label inside a menu (one level). */
  submenu?: string
  icon?: ComponentType<{ size?: number | string }>
  /** Capability needed. Default 'edit'. */
  requires?: Requirement
  /** true when enabled, otherwise a short reason shown as the disabled tooltip. */
  enabled?: () => true | string
  checked?: () => boolean | 'mixed'
  /** Toolbar control type. Default 'button' (or 'toggle' when checked is set). */
  control?: 'button' | 'toggle' | 'select' | 'color' | 'number'
  /** Current value for select/color/number controls ('' = mixed). */
  value?: () => string
  options?: () => { value: string; label: string }[]
  /** Lower numbers stay visible longer when the toolbar narrows. Omit to keep out of the toolbar. */
  toolbar?: number
  /** Shown in context menus for these scopes. */
  context?: Scope[]
  /** Hidden from search and menus (keyboard-only or internal). */
  hidden?: boolean
  run: (arg?: string) => void | Promise<void>
}

type Listener = () => void

/** Mutable store of commands with subscription for React. */
export class CommandRegistry {
  private map = new Map<string, Command>()
  private owners = new Map<string, symbol>()
  /** Commands used only while no primary command with the same ID is registered (shell defaults). */
  private fallbacks = new Map<string, Command>()
  private fallbackOwners = new Map<string, symbol>()
  private listeners = new Set<Listener>()
  private version = 0
  /** Capabilities used to compute enabled state. */
  can: (r: Requirement) => boolean = () => true
  readOnlyReason = 'View only'

  /**
   * Register commands. With `{ fallback: true }` they act as defaults: an editor registering the same
   * ID (in any order) takes precedence, and the default returns when that editor unregisters.
   */
  register(list: Command[], owner = Symbol('commands'), options: { fallback?: boolean } = {}) {
    const map = options.fallback ? this.fallbacks : this.map
    const owners = options.fallback ? this.fallbackOwners : this.owners
    for (const c of list) {
      map.set(c.id, c)
      owners.set(c.id, owner)
    }
    this.bump()
    return () => {
      for (const c of list)
        if (owners.get(c.id) === owner) {
          map.delete(c.id)
          owners.delete(c.id)
        }
      this.bump()
    }
  }
  get(id: string) {
    return this.map.get(id) ?? this.fallbacks.get(id)
  }
  all() {
    const out = [...this.map.values()]
    for (const [id, c] of this.fallbacks) if (!this.map.has(id)) out.push(c)
    return out
  }
  /** true when the command may run now, otherwise the reason. */
  state(c: Command): true | string {
    const need = c.requires ?? 'edit'
    if (!this.can(need))
      return need === 'comment' ? 'You can’t comment on this file' : this.readOnlyReason
    return c.enabled ? c.enabled() : true
  }
  async run(id: string, arg?: string) {
    const c = this.get(id)
    if (!c || this.state(c) !== true) return false
    await c.run(arg)
    this.bump()
    return true
  }
  /** Re-render subscribers (call after selection or model changes so checked/value refresh). */
  bump() {
    this.version++
    for (const l of this.listeners) l()
  }
  subscribe = (l: Listener) => {
    this.listeners.add(l)
    return () => void this.listeners.delete(l)
  }
  snapshot = () => this.version
}

export const RegistryContext = createContext<CommandRegistry | null>(null)

export function useRegistry() {
  const r = useContext(RegistryContext)
  if (!r) throw new Error('Command registry missing')
  return r
}

/** Re-render when commands change or `bump()` is called. */
export function useRegistryVersion(r = useRegistry()) {
  return useSyncExternalStore(r.subscribe, r.snapshot, r.snapshot)
}

/**
 * Register commands for the lifetime of the calling component. The latest closures are always used,
 * so handlers can read fresh state without re-registering.
 */
export function useCommands(list: Command[], options: { fallback?: boolean } = {}) {
  const r = useRegistry()
  const fallback = !!options.fallback
  const latest = useRef(list)
  latest.current = list
  const ids = list.map((c) => c.id).join('|')
  useEffect(() => {
    const proxies = latest.current.map((c): Command => {
      const live = () => latest.current.find((x) => x.id === c.id) ?? c
      return {
        ...c,
        get label() {
          return live().label
        },
        enabled: () => (live().enabled ? live().enabled!() : true),
        checked: c.checked ? () => live().checked?.() ?? false : undefined,
        value: c.value ? () => live().value?.() ?? '' : undefined,
        options: c.options ? () => live().options?.() ?? [] : undefined,
        run: (arg) => live().run(arg),
      }
    })
    return r.register(proxies, undefined, { fallback })
  }, [r, ids, fallback])
  // Refresh checked/value displays after each render of the owner.
  useEffect(() => r.bump())
}

/** Every shortcut a command declares (primary first). */
export const shortcutsOf = (c: Command) =>
  [c.shortcut, ...(c.shortcuts ?? [])].filter((s): s is string => !!s)

/** Fuzzy-ish search over labels, aliases and menu names. Exact and prefix matches rank first. */
export function searchCommands(list: Command[], query: string) {
  const q = query.trim().toLowerCase()
  if (!q) return list.filter((c) => !c.hidden)
  const words = q.split(/\s+/)
  return list
    .filter((c) => !c.hidden)
    .map((c) => {
      const hay = [c.label, ...(c.aliases ?? []), c.menu ?? '', c.submenu ?? ''].join(' ').toLowerCase()
      if (!words.every((w) => hay.includes(w))) return null
      const label = c.label.toLowerCase()
      const score =
        label === q
          ? 0
          : label.startsWith(q)
            ? 1
            : (c.aliases ?? []).some((a) => a.toLowerCase().startsWith(q))
              ? 2
              : 3
      return { c, score }
    })
    .filter((x): x is { c: Command; score: number } => !!x)
    .sort((a, b) => a.score - b.score || a.c.label.localeCompare(b.c.label))
    .map((x) => x.c)
}
