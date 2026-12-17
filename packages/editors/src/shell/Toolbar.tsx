// Toolbar built from registry commands with a `toolbar` priority. Controls show current values and
// mixed state. When the available width shrinks, the lowest-priority controls move into a labeled
// "More" menu in priority order (never horizontally hidden). Pointer presses do not take focus from
// the document, so the selection is preserved.
import { Ellipsis } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Command, CommandRegistry } from '../commands/registry'
import { useRegistryVersion } from '../commands/registry'
import { moveFocus, rememberFocus } from '../commands/focus'
import { ariaShortcut, formatShortcut } from '../commands/shortcuts'
import { MenuButton, type MenuEntry } from './Menu'

const MORE_WIDTH = 44
const GAP = 2

/** Visible commands for a width: keep the highest-priority (lowest number) items that fit. */
export function fitToolbar(items: { id: string; priority: number; width: number }[], available: number) {
  if (available <= 0) return new Set(items.map((i) => i.id))
  const total = items.reduce((n, i) => n + i.width + GAP, 0)
  if (total <= available) return new Set(items.map((i) => i.id))
  const keep = new Set<string>()
  let used = MORE_WIDTH
  for (const i of [...items].sort((a, b) => a.priority - b.priority)) {
    if (used + i.width + GAP > available) break
    used += i.width + GAP
    keep.add(i.id)
  }
  return keep
}

function tip(c: Command, state: true | string) {
  if (state !== true) return c.label + ' — ' + state
  return c.shortcut ? c.label + ' (' + formatShortcut(c.shortcut) + ')' : c.label
}

function Control({
  c,
  registry,
  onRun,
}: {
  c: Command
  registry: CommandRegistry
  onRun: (c: Command, arg?: string) => void
}) {
  const state = registry.state(c)
  const disabled = state !== true
  const Icon = c.icon
  const control = c.control ?? (c.checked ? 'toggle' : 'button')
  const restore = useRef<(() => void) | null>(null)
  const remember = () => (restore.current ??= rememberFocus())
  const commit = (value: string) => {
    const r = restore.current
    restore.current = null
    r?.()
    onRun(c, value)
  }
  if (control === 'select') {
    const value = c.value?.() ?? ''
    const options = c.options?.() ?? []
    return (
      <select
        aria-label={c.label}
        title={tip(c, state)}
        disabled={disabled}
        value={value}
        data-command={c.id}
        onMouseDown={remember}
        onFocus={remember}
        onChange={(e) => commit(e.target.value)}
      >
        {value === '' && <option value="">—</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    )
  }
  if (control === 'color') {
    const value = c.value?.() || '#000000'
    return (
      <label className="ed-tool-color" title={tip(c, state)} data-command={c.id}>
        {Icon ? <Icon size={16} /> : null}
        <span className="ed-sr">{c.label}</span>
        <input
          type="color"
          disabled={disabled}
          value={value}
          onMouseDown={remember}
          onFocus={remember}
          onChange={(e) => commit(e.target.value)}
        />
        <span
          className="ed-tool-swatch"
          style={{ background: c.value?.() || 'transparent' }}
          aria-hidden
        />
      </label>
    )
  }
  if (control === 'number') {
    return <NumberControl c={c} state={state} onFocus={remember} onCommit={commit} />
  }
  const checked = c.checked?.()
  return (
    <button
      type="button"
      className="ed-tool"
      aria-label={c.label}
      title={tip(c, state)}
      aria-pressed={control === 'toggle' ? (checked === 'mixed' ? 'mixed' : !!checked) : undefined}
      aria-disabled={disabled || undefined}
      aria-keyshortcuts={c.shortcut ? ariaShortcut(c.shortcut) : undefined}
      data-command={c.id}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => !disabled && onRun(c)}
    >
      {Icon ? <Icon size={17} /> : <span className="ed-tool-text">{c.label}</span>}
    </button>
  )
}

function NumberControl({
  c,
  state,
  onFocus,
  onCommit,
}: {
  c: Command
  state: true | string
  onFocus: () => void
  onCommit: (v: string) => void
}) {
  const current = c.value?.() ?? ''
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      type="number"
      className="ed-tool-number"
      aria-label={c.label}
      title={tip(c, state)}
      disabled={state !== true}
      value={draft ?? current}
      placeholder={current === '' ? '—' : undefined}
      data-command={c.id}
      onFocus={onFocus}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && draft !== null) {
          e.preventDefault()
          onCommit(draft)
          setDraft(null)
        } else if (e.key === 'Escape') setDraft(null)
      }}
    />
  )
}

export function Toolbar({
  registry,
  onRun,
  label = 'Formatting',
  end,
}: {
  registry: CommandRegistry
  onRun: (c: Command, arg?: string) => void
  label?: string
  /** Extra content at the end (for example the command search button). */
  end?: ReactNode
}) {
  useRegistryVersion(registry)
  const bar = useRef<HTMLDivElement>(null)
  const measure = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [widths, setWidths] = useState<Record<string, number>>({})
  const items = registry.all().filter((c) => c.toolbar !== undefined && !c.hidden)
  const ids = items.map((c) => c.id).join('|')

  useLayoutEffect(() => {
    const el = bar.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  useLayoutEffect(() => {
    const next: Record<string, number> = {}
    measure.current?.querySelectorAll<HTMLElement>('[data-measure]').forEach((el) => {
      next[el.dataset.measure!] = el.offsetWidth
    })
    setWidths((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
  }, [ids])

  const endWidth = 40
  const visible = fitToolbar(
    items.map((c) => ({ id: c.id, priority: c.toolbar!, width: widths[c.id] ?? 0 })),
    width ? width - endWidth : 0,
  )
  const shown = items.filter((c) => visible.has(c.id))
  const hidden = items.filter((c) => !visible.has(c.id)).sort((a, b) => a.toolbar! - b.toolbar!)
  const groups = (list: Command[]) => {
    const out: (Command | string)[] = []
    let last: string | undefined
    list.forEach((c, i) => {
      if (i > 0 && (c.group ?? '') !== last) out.push('sep-' + i)
      out.push(c)
      last = c.group ?? ''
    })
    return out
  }
  const overflow: MenuEntry[] = hidden.map((command) => ({ type: 'command', command }))
  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={label}
      className="ed-toolbar"
      onKeyDown={(e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
        const target = e.target as HTMLElement
        if (target.tagName === 'INPUT' || target.tagName === 'SELECT') return
        const controls = Array.from(
          bar.current!.querySelectorAll<HTMLElement>(
            '.ed-toolbar-items > [data-command], .ed-toolbar-items > label input, .ed-toolbar-end button',
          ),
        )
        e.preventDefault()
        moveFocus(controls, document.activeElement, e.key, 'horizontal')
      }}
    >
      <div className="ed-toolbar-items">
        {groups(shown).map((x) =>
          typeof x === 'string' ? (
            <span key={x} role="separator" aria-orientation="vertical" className="ed-toolbar-sep" />
          ) : (
            <Control key={x.id} c={x} registry={registry} onRun={onRun} />
          ),
        )}
        {hidden.length > 0 && (
          <MenuButton
            label={'More tools (' + hidden.length + ')'}
            entries={overflow}
            registry={registry}
            onRun={(c) => onRun(c)}
            className="ed-tool"
          >
            <Ellipsis size={17} />
          </MenuButton>
        )}
      </div>
      {end && <div className="ed-toolbar-end">{end}</div>}
      <div ref={measure} className="ed-toolbar-measure" aria-hidden inert>
        {items.map((c) => (
          <span key={c.id} data-measure={c.id}>
            <Control c={c} registry={registry} onRun={() => {}} />
          </span>
        ))}
      </div>
    </div>
  )
}
