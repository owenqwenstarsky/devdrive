// Command search (⌘/ or ⇧⌘P): find any command by label or alias ("line spacing", "freeze",
// "align") and run it directly. Commands with options (selects) continue to a second step listing the
// values. Disabled commands stay listed with their reason, so people learn why something is
// unavailable instead of not finding it.
import { CornerDownLeft, Search } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Command, CommandRegistry } from '../commands/registry'
import { searchCommands, useRegistryVersion } from '../commands/registry'
import { formatShortcut } from '../commands/shortcuts'
import { Modal, menuLabels } from './Menu'

const RECENT_KEY = 'devdrive-recent-commands'

function recent(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]')
  } catch {
    return []
  }
}
function remember(id: string) {
  try {
    localStorage.setItem(
      RECENT_KEY,
      JSON.stringify([id, ...recent().filter((x) => x !== id)].slice(0, 8)),
    )
  } catch {
    // Recent commands are optional.
  }
}

type Row = {
  key: string
  label: string
  detail?: string
  shortcut?: string
  reason?: string
  run: () => void
}

export function CommandSearch({
  registry,
  onClose,
  onRun,
}: {
  registry: CommandRegistry
  onClose: () => void
  /** Runs the command after the dialog closes and focus returns to the document. */
  onRun: (c: Command, arg?: string) => void
}) {
  useRegistryVersion(registry)
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const [options, setOptions] = useState<Command | null>(null)
  const list = useId()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => setActive(0), [q, options])

  const rows: Row[] = useMemo(() => {
    if (options) {
      const current = options.value?.()
      return (options.options?.() ?? [])
        .filter((o) => o.label.toLowerCase().includes(q.trim().toLowerCase()))
        .map((o) => ({
          key: o.value,
          label: o.label,
          detail: o.value === current ? 'Current' : undefined,
          run: () => {
            remember(options.id)
            onRun(options, o.value)
          },
        }))
    }
    let found = searchCommands(registry.all(), q)
    if (!q.trim()) {
      const ids = recent()
      found = [
        ...ids.map((id) => found.find((c) => c.id === id)).filter((c): c is Command => !!c),
        ...found.filter((c) => !ids.includes(c.id)),
      ]
    }
    return found.slice(0, 50).map((c) => {
      const state = registry.state(c)
      const path = [c.menu ? menuLabels[c.menu] : '', c.submenu].filter(Boolean).join(' › ')
      return {
        key: c.id,
        label: c.label,
        detail: path,
        shortcut: c.shortcut ? formatShortcut(c.shortcut) : undefined,
        reason: state === true ? undefined : state,
        run: () => {
          if (state !== true) return
          if (c.control === 'select' && c.options?.().length) {
            setOptions(c)
            setQ('')
            input.current?.focus()
            return
          }
          remember(c.id)
          onRun(c)
        },
      }
    })
  }, [registry, q, options, onRun, registry.snapshot()])

  const optionId = (i: number) => list + '-' + i
  return (
    <Modal
      title={options ? options.label : 'Search commands'}
      onClose={onClose}
      className="ed-command-search"
    >
      <div className="ed-search-field">
        <Search aria-hidden />
        <input
          ref={input}
          data-autofocus
          role="combobox"
          aria-expanded="true"
          aria-controls={list}
          aria-autocomplete="list"
          aria-activedescendant={rows[active] ? optionId(active) : undefined}
          aria-label={options ? 'Choose ' + options.label.toLowerCase() : 'Search commands'}
          placeholder={
            options ? 'Choose a value' : 'Search menus and commands (for example “line spacing”)'
          }
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const d = e.key === 'ArrowDown' ? 1 : -1
              setActive((a) => (rows.length ? (a + d + rows.length) % rows.length : 0))
            } else if (e.key === 'Enter') {
              e.preventDefault()
              rows[active]?.run()
            } else if (e.key === 'Backspace' && !q && options) setOptions(null)
          }}
        />
      </div>
      <div role="listbox" id={list} aria-label="Commands" className="ed-search-results">
        {rows.map((r, i) => (
          <div
            key={r.key}
            id={optionId(i)}
            role="option"
            aria-selected={i === active}
            aria-disabled={r.reason ? true : undefined}
            className="ed-search-row"
            onMouseEnter={() => setActive(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => r.run()}
          >
            <span className="ed-search-label">{r.label}</span>
            {r.detail && <small>{r.detail}</small>}
            {r.reason && <small className="ed-search-reason">{r.reason}</small>}
            <span className="end">
              {r.shortcut && <kbd>{r.shortcut}</kbd>}
              {i === active && !r.reason && <CornerDownLeft size={14} aria-hidden />}
            </span>
          </div>
        ))}
        {!rows.length && (
          <p role="status" className="ed-search-empty">
            No matching commands
          </p>
        )}
      </div>
    </Modal>
  )
}

/** Keyboard shortcut reference, generated from the registry. */
export function ShortcutHelp({ registry, onClose }: { registry: CommandRegistry; onClose: () => void }) {
  useRegistryVersion(registry)
  const groups = new Map<string, Command[]>()
  for (const c of registry.all()) {
    if (!c.shortcut || c.hidden) continue
    const k = c.menu ? menuLabels[c.menu] : 'Other'
    groups.set(k, [...(groups.get(k) ?? []), c])
  }
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} wide>
      <div className="ed-shortcuts">
        {[...groups].map(([menu, list]) => (
          <section key={menu}>
            <h3>{menu}</h3>
            <dl>
              {list.map((c) => (
                <div key={c.id}>
                  <dt>{c.label}</dt>
                  <dd>
                    {[c.shortcut!, ...(c.shortcuts ?? [])].map((s) => (
                      <kbd key={s}>{formatShortcut(s)}</kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  )
}
