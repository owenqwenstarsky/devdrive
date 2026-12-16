// Shared accessible primitives for the shell: modal dialogs and command menus (menubar menus,
// toolbar overflow, header "More" menu). Menus are built from the command registry so labels,
// shortcuts, checked state and disabled reasons are the same everywhere.
import { Check, ChevronRight, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Command, CommandRegistry, MenuId } from '../commands/registry'
import { focusFirst, moveFocus, rememberFocus, trapTab } from '../commands/focus'
import { ariaShortcut, formatShortcut } from '../commands/shortcuts'

/* ───────────────────────── Modal ───────────────────────── */

export function Modal({
  title,
  onClose,
  children,
  wide,
  className,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const id = useId()
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    const restore = rememberFocus()
    const el = ref.current
    const preferred = el?.querySelector<HTMLElement>('[data-autofocus]')
    if (preferred) preferred.focus()
    else focusFirst(el?.querySelector<HTMLElement>('.ed-dialog-body') ?? el)
    return () => restore()
  }, [])
  return (
    <div
      className="ed-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close.current()
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        className={'ed-dialog' + (wide ? ' wide' : '') + (className ? ' ' + className : '')}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            e.preventDefault()
            close.current()
          } else if (ref.current) trapTab(e, ref.current)
        }}
      >
        <div className="ed-dialog-head">
          <h2 id={id}>{title}</h2>
          <button type="button" className="flat icon" aria-label="Close" onClick={() => close.current()}>
            <X />
          </button>
        </div>
        <div className="ed-dialog-body">{children}</div>
      </div>
    </div>
  )
}

/* ───────────────────────── Menu model ───────────────────────── */

export type MenuEntry =
  | { type: 'command'; command: Command }
  | { type: 'separator'; key: string }
  | { type: 'submenu'; label: string; entries: MenuEntry[] }

/** Entries for a menu: commands in registration order, grouped, with one level of submenus. */
export function menuEntries(commands: readonly Command[], filter: (c: Command) => boolean): MenuEntry[] {
  const list = commands.filter((c) => !c.hidden && filter(c))
  const groups: { key: string; items: Command[] }[] = []
  for (const c of list) {
    const key = c.group ?? ''
    const g = groups.find((x) => x.key === key)
    if (g) g.items.push(c)
    else groups.push({ key, items: [c] })
  }
  const out: MenuEntry[] = []
  groups.forEach((g, i) => {
    if (i > 0) out.push({ type: 'separator', key: 'sep-' + g.key + i })
    const subs = new Map<string, MenuEntry[]>()
    for (const c of g.items) {
      if (c.submenu) {
        let entries = subs.get(c.submenu)
        if (!entries) {
          entries = []
          subs.set(c.submenu, entries)
          out.push({ type: 'submenu', label: c.submenu, entries })
        }
        entries.push({ type: 'command', command: c })
      } else out.push({ type: 'command', command: c })
    }
  })
  return out
}

export const menuLabels: Record<MenuId, string> = {
  file: 'File',
  edit: 'Edit',
  view: 'View',
  insert: 'Insert',
  format: 'Format',
  data: 'Data',
  slide: 'Slide',
  arrange: 'Arrange',
  tools: 'Tools',
  help: 'Help',
}

/* ───────────────────────── Menu popup ───────────────────────── */

type PopupProps = {
  entries: MenuEntry[]
  registry: CommandRegistry
  label: string
  /** Run a command after the menu closes (focus is restored first). */
  onRun: (c: Command) => void
  onClose: (reason: 'escape' | 'tab' | 'left' | 'right' | 'outside') => void
  /** Focus the last item instead of the first (ArrowUp on the opener). */
  focusLast?: boolean
  className?: string
}

const itemsOf = (el: HTMLElement | null) =>
  el
    ? Array.from(
        el.querySelectorAll<HTMLElement>(
          ':scope > [role^="menuitem"], :scope > .ed-submenu > [role^="menuitem"]',
        ),
      )
    : []

export function MenuPopup({
  entries,
  registry,
  label,
  onRun,
  onClose,
  focusLast,
  className,
}: PopupProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [sub, setSub] = useState<number | null>(null)
  useLayoutEffect(() => {
    const items = itemsOf(ref.current)
    ;(focusLast ? items.at(-1) : items[0])?.focus()
  }, [])
  useEffect(() => {
    const outside = (e: MouseEvent) => {
      if (
        ref.current &&
        !ref.current.contains(e.target as Node) &&
        !(e.target as Element)?.closest?.('[data-menu-opener]')
      )
        onClose('outside')
    }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [onClose])
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      className={'ed-menu' + (className ? ' ' + className : '')}
      onKeyDown={(e) => {
        const items = itemsOf(ref.current)
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
          e.preventDefault()
          e.stopPropagation()
          moveFocus(items, document.activeElement, e.key)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onClose('escape')
        } else if (e.key === 'Tab') {
          e.preventDefault()
          onClose('tab')
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const target = document.activeElement as HTMLElement
          if (e.key === 'ArrowRight' && target?.getAttribute('aria-haspopup') === 'menu') return
          e.preventDefault()
          e.stopPropagation()
          onClose(e.key === 'ArrowLeft' ? 'left' : 'right')
        } else if (e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
          // Type-ahead: jump to the next item starting with the letter.
          const i = items.indexOf(document.activeElement as HTMLElement)
          const k = e.key.toLowerCase()
          const order = [...items.slice(i + 1), ...items.slice(0, i + 1)]
          order.find((el) => (el.textContent ?? '').trim().toLowerCase().startsWith(k))?.focus()
        }
      }}
    >
      {entries.map((entry, i) => {
        if (entry.type === 'separator')
          return <div key={entry.key} role="separator" className="ed-menu-sep" />
        if (entry.type === 'submenu')
          return (
            <div key={'sub-' + entry.label} className="ed-submenu" onMouseLeave={() => setSub(null)}>
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={sub === i}
                tabIndex={-1}
                className="ed-menu-item"
                onMouseEnter={() => setSub(i)}
                onClick={() => setSub(i)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    e.stopPropagation()
                    setSub(i)
                  }
                }}
              >
                <span className="ed-menu-check" aria-hidden />
                <span className="ed-menu-label">{entry.label}</span>
                <ChevronRight className="ed-menu-chevron" aria-hidden />
              </button>
              {sub === i && (
                <MenuPopup
                  entries={entry.entries}
                  registry={registry}
                  label={entry.label}
                  onRun={onRun}
                  className="ed-menu-flyout"
                  onClose={(reason) => {
                    setSub(null)
                    if (reason === 'left' || reason === 'escape')
                      itemsOf(ref.current)
                        .find(
                          (el) =>
                            el.getAttribute('aria-haspopup') === 'menu' &&
                            el.textContent === entry.label,
                        )
                        ?.focus()
                    else onClose(reason)
                  }}
                />
              )}
            </div>
          )
        return (
          <MenuItem key={entry.command.id} command={entry.command} registry={registry} onRun={onRun} />
        )
      })}
    </div>
  )
}

function MenuItem({
  command: c,
  registry,
  onRun,
}: {
  command: Command
  registry: CommandRegistry
  onRun: (c: Command) => void
}) {
  const state = registry.state(c)
  const checked = c.checked?.()
  const shortcut = c.shortcut ? formatShortcut(c.shortcut) : ''
  const Icon = c.icon
  return (
    <button
      type="button"
      role={c.checked ? 'menuitemcheckbox' : 'menuitem'}
      aria-checked={c.checked ? (checked === 'mixed' ? 'mixed' : !!checked) : undefined}
      aria-disabled={state !== true || undefined}
      aria-keyshortcuts={c.shortcut ? ariaShortcut(c.shortcut) : undefined}
      title={state !== true ? state : undefined}
      tabIndex={-1}
      className="ed-menu-item"
      data-command={c.id}
      onClick={() => state === true && onRun(c)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          e.stopPropagation()
          if (state === true) onRun(c)
        }
      }}
    >
      <span className="ed-menu-check" aria-hidden>
        {checked === true ? <Check /> : checked === 'mixed' ? '–' : Icon ? <Icon size={15} /> : null}
      </span>
      <span className="ed-menu-label">{c.label}</span>
      {state !== true && <span className="ed-menu-reason">{state}</span>}
      {shortcut && <kbd className="ed-menu-kbd">{shortcut}</kbd>}
    </button>
  )
}

/** A button that opens a command menu (toolbar More, header More). */
export function MenuButton({
  label,
  entries,
  registry,
  onRun,
  children,
  className,
}: {
  label: string
  entries: MenuEntry[]
  registry: CommandRegistry
  onRun: (c: Command) => void
  children: ReactNode
  className?: string
}) {
  const [open, setOpen] = useState<false | 'first' | 'last'>(false)
  const button = useRef<HTMLButtonElement>(null)
  const restore = useRef<(() => void) | null>(null)
  return (
    <div className="ed-menu-anchor">
      <button
        ref={button}
        type="button"
        className={className ?? 'flat'}
        aria-haspopup="menu"
        aria-expanded={!!open}
        aria-label={label}
        title={label}
        data-menu-opener
        onMouseDown={() => (restore.current ??= rememberFocus())}
        onClick={() => setOpen(open ? false : 'first')}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            restore.current ??= rememberFocus()
            setOpen(e.key === 'ArrowDown' ? 'first' : 'last')
          }
        }}
      >
        {children}
      </button>
      {open && (
        <MenuPopup
          entries={entries}
          registry={registry}
          label={label}
          focusLast={open === 'last'}
          onRun={(c) => {
            setOpen(false)
            const r = restore.current
            restore.current = null
            r?.()
            onRun(c)
          }}
          onClose={(reason) => {
            setOpen(false)
            restore.current = null
            if (reason !== 'outside') button.current?.focus()
          }}
        />
      )}
    </div>
  )
}
