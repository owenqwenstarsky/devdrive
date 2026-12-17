// Application menu bar (File, Edit, View, Insert, Format, editor menus, Tools, Help) built from the
// command registry. Follows the WAI-ARIA menubar pattern: arrow keys move between menus and items,
// Enter/Space activate, Escape closes and returns focus. Focus and selection in the document are
// restored before a command runs, so commands act on what the person had selected.
import { useRef, useState } from 'react'
import type { Command, CommandRegistry, MenuId } from '../commands/registry'
import { useRegistryVersion } from '../commands/registry'
import { moveFocus, rememberFocus } from '../commands/focus'
import { MenuPopup, menuEntries, menuLabels } from './Menu'

export function menuOrder(kind: string): MenuId[] {
  const extra: MenuId[] = kind === 'sheet' ? ['data'] : kind === 'slides' ? ['slide', 'arrange'] : []
  return ['file', 'edit', 'view', 'insert', 'format', ...extra, 'tools', 'help']
}

export function MenuBar({
  registry,
  kind,
  onRun,
}: {
  registry: CommandRegistry
  kind: string
  onRun: (c: Command) => void
}) {
  useRegistryVersion(registry)
  const [open, setOpen] = useState<{ menu: MenuId; last?: boolean } | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  const restore = useRef<(() => void) | null>(null)
  const commands = registry.all()
  const menus = menuOrder(kind).filter((m) => commands.some((c) => c.menu === m && !c.hidden))
  const buttons = () =>
    Array.from(bar.current?.querySelectorAll<HTMLElement>(':scope > div > [role=menuitem]') ?? [])
  const focusMenu = (m: MenuId) =>
    bar.current?.querySelector<HTMLElement>('[data-menu="' + m + '"]')?.focus()
  const openMenu = (m: MenuId, last = false) => {
    restore.current ??= rememberFocus()
    setOpen({ menu: m, last })
  }
  const step = (m: MenuId, d: number) => menus[(menus.indexOf(m) + d + menus.length) % menus.length]
  return (
    <div
      ref={bar}
      role="menubar"
      aria-label="Editor menus"
      className="ed-menubar"
      onKeyDown={(e) => {
        if (open) return
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
          e.preventDefault()
          moveFocus(buttons(), document.activeElement, e.key, 'horizontal')
        }
      }}
    >
      {menus.map((m, i) => (
        <div key={m} className="ed-menubar-item">
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={open?.menu === m}
            data-menu={m}
            data-menu-opener
            tabIndex={i === 0 ? 0 : -1}
            className={open?.menu === m ? 'open' : ''}
            onMouseDown={() => (restore.current ??= rememberFocus())}
            onClick={() => (open?.menu === m ? (setOpen(null), (restore.current = null)) : openMenu(m))}
            onMouseEnter={() => open && open.menu !== m && setOpen({ menu: m })}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                openMenu(m)
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                openMenu(m, true)
              } else if (e.key === 'Escape') {
                const r = restore.current
                restore.current = null
                r?.()
              }
            }}
          >
            {menuLabels[m]}
          </button>
          {open?.menu === m && (
            <MenuPopup
              key={m}
              label={menuLabels[m]}
              entries={menuEntries(commands, (c) => c.menu === m)}
              registry={registry}
              focusLast={open.last}
              onRun={(c) => {
                setOpen(null)
                const r = restore.current
                restore.current = null
                r?.()
                onRun(c)
              }}
              onClose={(reason) => {
                if (reason === 'left' || reason === 'right') {
                  const next = step(m, reason === 'left' ? -1 : 1)
                  setOpen({ menu: next })
                  return
                }
                setOpen(null)
                if (reason === 'escape') focusMenu(m)
                else if (reason === 'tab') {
                  const r = restore.current
                  restore.current = null
                  r?.()
                } else restore.current = null
              }}
            />
          )}
        </div>
      ))}
    </div>
  )
}
