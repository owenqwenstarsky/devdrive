// Sheet tabs: switch, add, rename (double-click or menu), duplicate, drag to move, color, hide/unhide
// and delete. The last visible tab cannot be hidden or deleted.
import { ChevronDown, List, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { SheetFile } from '../model/v2'

const TAB_COLORS = [
  '#e5484d',
  '#f5a524',
  '#f7d154',
  '#30a46c',
  '#0ea5e9',
  '#4f8cff',
  '#a855f7',
  '#ec4899',
  '#8b8d98',
]

export type TabActions = {
  select: (id: string) => void
  add: () => void
  /** Returns an error message when the name is not allowed. */
  rename: (id: string, name: string) => string | null
  duplicate: (id: string) => void
  remove: (id: string) => void
  move: (id: string, toIndex: number) => void
  color: (id: string, color: string | null) => void
  hide: (id: string, hidden: boolean) => void
}

type MenuState = { id: string; x: number; y: number } | null

export function Tabs({
  file,
  active,
  readOnly,
  actions,
}: {
  file: SheetFile
  active: string
  readOnly: boolean
  actions: TabActions
}) {
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<MenuState>(null)
  const [list, setList] = useState(false)
  const [drag, setDrag] = useState<{
    id: string
    x: number
    over: number | null
    moved: boolean
  } | null>(null)
  const strip = useRef<HTMLDivElement>(null)
  const visible = file.tabs.filter((t) => !t.hidden)
  const hiddenCount = file.tabs.length - visible.length

  function dropIndex(x: number) {
    const els = Array.from(strip.current?.querySelectorAll<HTMLElement>('[role=tab]') ?? [])
    for (let i = 0; i < els.length; i++) {
      const r = els[i].getBoundingClientRect()
      if (x < r.left + r.width / 2) return i
    }
    return els.length
  }

  function focusTab(id: string) {
    requestAnimationFrame(() => strip.current?.querySelector<HTMLElement>(`[data-tab="${id}"]`)?.focus())
  }

  return (
    <div className="sg-tabs">
      {!readOnly && (
        <button
          type="button"
          className="flat icon"
          aria-label="Add sheet"
          title="Add sheet (Shift+F11)"
          onClick={actions.add}
        >
          <Plus />
        </button>
      )}
      <div className="sg-tabs-menu">
        <button
          type="button"
          className="flat icon"
          aria-label="All sheets"
          title={'All sheets' + (hiddenCount ? ' (' + hiddenCount + ' hidden)' : '')}
          aria-haspopup="menu"
          aria-expanded={list}
          onClick={() => setList((v) => !v)}
        >
          <List />
        </button>
        {list && (
          <Popup onClose={() => setList(false)} label="All sheets" className="sg-tabs-list">
            {file.tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="menuitemradio"
                aria-checked={t.id === active}
                onClick={() => {
                  setList(false)
                  if (t.hidden && !readOnly) actions.hide(t.id, false)
                  actions.select(t.id)
                }}
              >
                {t.color && <span className="sg-tab-swatch" style={{ background: t.color }} />}
                {t.name}
                {t.hidden && <small>{readOnly ? 'Hidden' : 'Hidden · click to show'}</small>}
              </button>
            ))}
          </Popup>
        )}
      </div>
      <div
        ref={strip}
        className="sg-tab-strip"
        role="tablist"
        aria-label="Sheets"
        onPointerMove={(e) => {
          if (!drag) return
          const moved = drag.moved || Math.abs(e.clientX - drag.x) > 5
          setDrag({ ...drag, moved, over: moved ? dropIndex(e.clientX) : null })
        }}
        onPointerUp={() => {
          if (drag?.moved && drag.over !== null) {
            const from = visible.findIndex((t) => t.id === drag.id)
            const to = drag.over > from ? drag.over - 1 : drag.over
            if (to !== from) {
              // Map the drop slot among visible tabs to a final index in the full list.
              const restVisible = visible.filter((t) => t.id !== drag.id)
              const rest = file.tabs.filter((t) => t.id !== drag.id)
              const anchor = restVisible[to]
              actions.move(drag.id, anchor ? rest.indexOf(anchor) : rest.length)
            }
          }
          setDrag(null)
        }}
        onPointerCancel={() => setDrag(null)}
      >
        {visible.map((t, i) => (
          <div key={t.id} className="sg-tab-wrap">
            {drag?.moved && drag.over === i && <span className="sg-tab-drop" aria-hidden />}
            {renaming === t.id ? (
              <RenameField
                name={t.name}
                onDone={(name) => {
                  if (name === null || name === t.name) {
                    setRenaming(null)
                    focusTab(t.id)
                    return null
                  }
                  const err = actions.rename(t.id, name)
                  if (!err) {
                    setRenaming(null)
                    focusTab(t.id)
                  }
                  return err
                }}
              />
            ) : (
              <button
                type="button"
                role="tab"
                data-tab={t.id}
                aria-selected={t.id === active}
                tabIndex={t.id === active ? 0 : -1}
                className={'sg-tab' + (t.id === active ? ' active' : '')}
                style={t.color ? { ['--tab-color' as string]: t.color } : undefined}
                title={readOnly ? t.name : t.name + ' · double-click to rename, drag to move'}
                onClick={() => actions.select(t.id)}
                onDoubleClick={() => !readOnly && setRenaming(t.id)}
                onPointerDown={(e) => {
                  if (e.button === 0 && !readOnly) {
                    setDrag({ id: t.id, x: e.clientX, over: null, moved: false })
                    strip.current?.setPointerCapture?.(e.pointerId)
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  actions.select(t.id)
                  setMenu({ id: t.id, x: e.clientX, y: e.clientY })
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                    e.preventDefault()
                    const next =
                      visible[(i + (e.key === 'ArrowRight' ? 1 : -1) + visible.length) % visible.length]
                    actions.select(next.id)
                    focusTab(next.id)
                  } else if (e.key === 'F2' && !readOnly) {
                    e.preventDefault()
                    setRenaming(t.id)
                  } else if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
                    e.preventDefault()
                    const r = e.currentTarget.getBoundingClientRect()
                    setMenu({ id: t.id, x: r.left, y: r.top })
                  }
                }}
              >
                {t.name}
              </button>
            )}
            {t.id === active && renaming !== t.id && (
              <button
                type="button"
                className="flat icon sg-tab-more"
                aria-label={'Options for ' + t.name}
                aria-haspopup="menu"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  setMenu({ id: t.id, x: r.left, y: r.top })
                }}
              >
                <ChevronDown />
              </button>
            )}
          </div>
        ))}
        {drag?.moved && drag.over === visible.length && <span className="sg-tab-drop" aria-hidden />}
      </div>
      {menu && (
        <TabMenu
          file={file}
          id={menu.id}
          x={menu.x}
          y={menu.y}
          readOnly={readOnly}
          onClose={() => {
            setMenu(null)
            focusTab(menu.id)
          }}
          onRename={() => setRenaming(menu.id)}
          actions={actions}
        />
      )}
    </div>
  )
}

function RenameField({
  name,
  onDone,
}: {
  name: string
  onDone: (name: string | null) => string | null
}) {
  const [value, setValue] = useState(name)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  return (
    <span className="sg-tab-rename">
      <input
        ref={ref}
        aria-label="Sheet name"
        value={value}
        maxLength={100}
        aria-invalid={!!error}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => setError(onDone(value.trim() || null))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            setError(onDone(value.trim() || null))
          } else if (e.key === 'Escape') {
            e.preventDefault()
            onDone(null)
          }
        }}
      />
      {error && (
        <span className="sg-tab-error" role="alert">
          {error}
        </span>
      )}
    </span>
  )
}

function TabMenu({
  file,
  id,
  x,
  y,
  readOnly,
  onClose,
  onRename,
  actions,
}: {
  file: SheetFile
  id: string
  x: number
  y: number
  readOnly: boolean
  onClose: () => void
  onRename: () => void
  actions: TabActions
}) {
  const index = file.tabs.findIndex((t) => t.id === id)
  const tab = file.tabs[index]
  const visibleCount = file.tabs.filter((t) => !t.hidden).length
  if (!tab) return null
  const run = (fn: () => void) => () => {
    onClose()
    fn()
  }
  const lastVisible = visibleCount <= 1 ? 'The last visible sheet can’t be hidden or deleted' : undefined
  return (
    <Popup
      onClose={onClose}
      label={'Options for ' + tab.name}
      className="sg-tab-menu"
      style={{ left: x, bottom: `calc(100vh - ${y}px + 4px)` }}
    >
      <button type="button" role="menuitem" disabled={readOnly} onClick={run(onRename)}>
        Rename
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={readOnly}
        onClick={run(() => actions.duplicate(id))}
      >
        Duplicate
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={readOnly || index === 0}
        onClick={run(() => actions.move(id, index - 1))}
      >
        Move left
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={readOnly || index === file.tabs.length - 1}
        onClick={run(() => actions.move(id, index + 1))}
      >
        Move right
      </button>
      <div className="sg-tab-colors" role="group" aria-label="Tab color">
        {TAB_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            role="menuitemradio"
            aria-checked={tab.color === c}
            aria-label={'Color ' + c}
            disabled={readOnly}
            style={{ background: c }}
            onClick={run(() => actions.color(id, c))}
          />
        ))}
        <button
          type="button"
          role="menuitem"
          disabled={readOnly || !tab.color}
          onClick={run(() => actions.color(id, null))}
        >
          No color
        </button>
      </div>
      <button
        type="button"
        role="menuitem"
        disabled={readOnly || !!lastVisible}
        title={lastVisible}
        onClick={run(() => actions.hide(id, true))}
      >
        Hide sheet
      </button>
      <button
        type="button"
        role="menuitem"
        className="danger"
        disabled={readOnly || !!lastVisible}
        title={lastVisible}
        onClick={run(() => actions.remove(id))}
      >
        Delete
      </button>
    </Popup>
  )
}

/** Small menu popup: closes on outside click, Escape or Tab; arrow keys move between items. */
function Popup({
  children,
  onClose,
  label,
  className,
  style,
}: {
  children: React.ReactNode
  onClose: () => void
  label: string
  className?: string
  style?: React.CSSProperties
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLElement>('button:not([disabled])')
    first?.focus()
    const down = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    document.addEventListener('pointerdown', down, true)
    return () => document.removeEventListener('pointerdown', down, true)
  }, [onClose])
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      className={'sg-popup ' + (className ?? '')}
      style={style}
      onKeyDown={(e) => {
        const items = Array.from(
          ref.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [],
        )
        const i = items.indexOf(document.activeElement as HTMLElement)
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault()
          onClose()
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
          e.preventDefault()
          items[(i + 1) % items.length]?.focus()
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
          e.preventDefault()
          items[(i - 1 + items.length) % items.length]?.focus()
        }
      }}
    >
      {children}
    </div>
  )
}
