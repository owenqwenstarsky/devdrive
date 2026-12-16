// Document tabs: one text stream per tab. Editors add, rename, duplicate, reorder and delete tabs
// (the last tab cannot be deleted); everyone can switch. Pure helpers build the tab operations so
// they can be tested and undone through the session history.
import { ChevronDown, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { withFreshIds } from '../interop/fragments'
import { newId } from '../model/ids'
import type { Op } from '../model/ops'
import { del, ins, mov, set } from '../model/ops'
import type { RichNode } from '../model/richtext'
import type { DocFile, DocTab } from '../model/v2'

export const MAX_TABS = 100

/** A fresh empty tab with a unique title ("Tab 2", "Tab 3", …). */
export function newTab(tabs: readonly DocTab[]): DocTab {
  const titles = new Set(tabs.map((t) => t.title))
  let n = tabs.length + 1
  while (titles.has('Tab ' + n)) n++
  return {
    id: newId('t'),
    title: 'Tab ' + n,
    doc: { type: 'doc', content: [{ type: 'paragraph', attrs: { id: newId() } }] },
  }
}

export function addTabOps(file: DocFile, after: string | null): { ops: Op[]; tab: DocTab } | null {
  if (file.tabs.length >= MAX_TABS) return null
  const tab = newTab(file.tabs)
  return { ops: [ins(['tabs'], tab, after)], tab }
}

export function duplicateTabOps(file: DocFile, id: string): { ops: Op[]; tab: DocTab } | null {
  const source = file.tabs.find((t) => t.id === id)
  if (!source || file.tabs.length >= MAX_TABS) return null
  const titles = new Set(file.tabs.map((t) => t.title))
  let title = 'Copy of ' + source.title
  for (let n = 2; titles.has(title); n++) title = 'Copy of ' + source.title + ' (' + n + ')'
  const doc: RichNode = { ...source.doc, content: withFreshIds(source.doc.content ?? []) }
  const tab: DocTab = { id: newId('t'), title: title.slice(0, 200), doc }
  return { ops: [ins(['tabs'], tab, id)], tab }
}

/** Delete a tab; null for the last remaining tab. `next` is the tab to show afterwards. */
export function removeTabOps(file: DocFile, id: string): { ops: Op[]; next: string } | null {
  const i = file.tabs.findIndex((t) => t.id === id)
  if (i < 0 || file.tabs.length <= 1) return null
  const next = (file.tabs[i + 1] ?? file.tabs[i - 1]).id
  return { ops: [del(['tabs'], id)], next }
}

/** Move a tab one place left (-1) or right (+1); null at either end. */
export function moveTabOps(file: DocFile, id: string, dir: -1 | 1): Op[] | null {
  const i = file.tabs.findIndex((t) => t.id === id)
  const j = i + dir
  if (i < 0 || j < 0 || j >= file.tabs.length) return null
  const rest = file.tabs.filter((t) => t.id !== id)
  // After removal, the tab goes to index j; anchor to the element before that slot.
  const after = j === 0 ? null : rest[j - 1].id
  const before = rest[j]?.id ?? null
  return [mov(['tabs'], id, after, before)]
}

export function renameTabOps(file: DocFile, id: string, title: string): Op[] | null {
  const t = file.tabs.find((x) => x.id === id)
  const clean = title.trim().slice(0, 200)
  if (!t || !clean || clean === t.title) return null
  return [set(['tabs', id, 'title'], clean)]
}

export type DocTabsProps = {
  tabs: readonly DocTab[]
  active: string
  canEdit: boolean
  onSelect: (id: string) => void
  onAdd: () => void
  onRename: (id: string) => void
  onDuplicate: (id: string) => void
  onRemove: (id: string) => void
  onMove: (id: string, dir: -1 | 1) => void
}

export function DocTabs({
  tabs,
  active,
  canEdit,
  onSelect,
  onAdd,
  onRename,
  onDuplicate,
  onRemove,
  onMove,
}: DocTabsProps) {
  const [menu, setMenu] = useState<string | null>(null)
  // The menu is a fixed popover placed under its tab: an absolute one would be clipped by the
  // strip, which scrolls horizontally.
  const [menuAt, setMenuAt] = useState<{ top: number; left: number } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const openMenu = (id: string, tab: Element | null) => {
    const r = tab?.getBoundingClientRect()
    setMenuAt(
      r ? { top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 196)) } : null,
    )
    setMenu(id)
  }
  useEffect(() => {
    if (!menu) return
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setMenu(null)
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [menu])
  if (tabs.length < 2 && !canEdit) return null
  const focusTab = (id: string) =>
    ref.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(id)}"]`)?.focus()
  const keys = (e: ReactKeyboardEvent, i: number) => {
    const go = (j: number) => {
      e.preventDefault()
      const t = tabs[(j + tabs.length) % tabs.length]
      onSelect(t.id)
      requestAnimationFrame(() => focusTab(t.id))
    }
    if (e.key === 'ArrowRight') go(i + 1)
    else if (e.key === 'ArrowLeft') go(i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(tabs.length - 1)
    else if (canEdit && e.key === 'F2') {
      e.preventDefault()
      onRename(tabs[i].id)
    } else if (canEdit && e.altKey && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      onMove(tabs[i].id, e.key === 'ArrowLeft' ? -1 : 1)
    }
  }
  return (
    <div className="doc-tabs" ref={ref} onScroll={() => menu && setMenu(null)}>
      <div role="tablist" aria-label="Document tabs">
        {tabs.map((t, i) => (
          <span key={t.id} className={'doc-tab-item' + (t.id === active ? ' is-active' : '')}>
            <button
              type="button"
              role="tab"
              data-tab={t.id}
              aria-selected={t.id === active}
              tabIndex={t.id === active ? 0 : -1}
              onClick={() => onSelect(t.id)}
              onDoubleClick={() => canEdit && onRename(t.id)}
              onKeyDown={(e) => keys(e, i)}
              onContextMenu={(e) => {
                if (!canEdit) return
                e.preventDefault()
                openMenu(t.id, e.currentTarget.parentElement)
              }}
              title={t.title}
            >
              {t.title}
            </button>
            {canEdit && t.id === active && (
              <button
                type="button"
                className="flat icon doc-tab-menu"
                aria-label={'Options for ' + t.title}
                aria-haspopup="menu"
                aria-expanded={menu === t.id}
                onClick={(e) =>
                  menu === t.id ? setMenu(null) : openMenu(t.id, e.currentTarget.parentElement)
                }
              >
                <ChevronDown size={14} />
              </button>
            )}
            {menu === t.id && (
              <div
                className="doc-popover doc-menu doc-tab-popup"
                role="menu"
                style={menuAt ?? undefined}
                onKeyDown={(e) => e.key === 'Escape' && setMenu(null)}
              >
                {(
                  [
                    ['Rename', () => onRename(t.id), true],
                    ['Duplicate', () => onDuplicate(t.id), tabs.length < MAX_TABS],
                    ['Move left', () => onMove(t.id, -1), i > 0],
                    ['Move right', () => onMove(t.id, 1), i < tabs.length - 1],
                    ['Delete', () => onRemove(t.id), tabs.length > 1],
                  ] as const
                ).map(([label, run, ok]) => (
                  <button
                    key={label}
                    type="button"
                    role="menuitem"
                    disabled={!ok}
                    title={!ok && label === 'Delete' ? 'A document needs at least one tab' : undefined}
                    onClick={() => {
                      setMenu(null)
                      run()
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </span>
        ))}
      </div>
      {canEdit && (
        <button
          type="button"
          className="flat icon"
          aria-label="Add tab"
          title="Add tab"
          disabled={tabs.length >= MAX_TABS}
          onClick={onAdd}
        >
          <Plus size={16} />
        </button>
      )}
    </div>
  )
}
