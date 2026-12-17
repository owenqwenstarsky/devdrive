// Small form controls for slide panels: numeric fields that commit once (Enter or blur) with arrow
// key steps, color fields with a "none" option, and labeled rows.
import { useEffect, useState, type ReactNode } from 'react'

export function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="sl-row">
      <span className="sl-row-label">{label}</span>
      <span className="sl-row-control">{children}</span>
      {hint && <small>{hint}</small>}
    </label>
  )
}

export function Section({
  title,
  children,
  actions,
}: {
  title: string
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <section className="sl-section">
      <header>
        <h3>{title}</h3>
        {actions}
      </header>
      {children}
    </section>
  )
}

/**
 * A number input that commits on Enter or blur (one undo step), steps with arrows (Shift = ×10) and
 * shows an empty value for mixed selections.
 */
export function NumberField({
  value,
  onCommit,
  min,
  max,
  step = 1,
  suffix,
  label,
  disabled,
  decimals = 2,
}: {
  value: number | null
  onCommit: (v: number) => void
  min?: number
  max?: number
  step?: number
  suffix?: string
  label: string
  disabled?: boolean
  decimals?: number
}) {
  const show = (v: number | null) =>
    v === null ? '' : String(Math.round(v * 10 ** decimals) / 10 ** decimals)
  const [draft, setDraft] = useState(show(value))
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (!focused) setDraft(show(value))
  }, [value, focused])
  const clampV = (v: number) => Math.max(min ?? -Infinity, Math.min(max ?? Infinity, v))
  const commit = (text: string) => {
    const v = Number(text)
    if (text.trim() === '' || !Number.isFinite(v)) {
      setDraft(show(value))
      return
    }
    const c = clampV(v)
    setDraft(show(c))
    if (value === null || Math.abs(c - value) > 1e-9) onCommit(c)
  }
  return (
    <span className="sl-number">
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        value={draft}
        disabled={disabled}
        placeholder={value === null ? 'Mixed' : undefined}
        onFocus={() => setFocused(true)}
        onBlur={(e) => {
          setFocused(false)
          commit(e.target.value)
        }}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit(e.currentTarget.value)
          } else if (e.key === 'Escape') {
            setDraft(show(value))
            e.currentTarget.blur()
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const base = Number(e.currentTarget.value) || value || 0
            const next = clampV(base + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1))
            setDraft(show(next))
            onCommit(next)
          }
        }}
      />
      {suffix && <span className="sl-suffix">{suffix}</span>}
    </span>
  )
}

export function ColorField({
  value,
  onChange,
  label,
  allowNone,
  disabled,
  fallback = '#000000',
}: {
  /** '' = mixed, 'none' = no color, undefined = inherited (theme). */
  value: string | undefined
  onChange: (v: string | undefined) => void
  label: string
  allowNone?: boolean
  disabled?: boolean
  fallback?: string
}) {
  const shown = value && value !== 'none' ? value.slice(0, 7) : fallback
  return (
    <span className="sl-color">
      <input
        type="color"
        aria-label={label}
        value={shown}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
      {allowNone && (
        <button
          type="button"
          className={'small' + (value === 'none' ? ' is-on' : '')}
          disabled={disabled}
          onClick={() => onChange('none')}
          aria-pressed={value === 'none'}
        >
          None
        </button>
      )}
      <button
        type="button"
        className="small flat"
        disabled={disabled || value === undefined}
        onClick={() => onChange(undefined)}
        title="Use the theme's color"
      >
        Theme
      </button>
    </span>
  )
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean | 'mixed'
  onChange: (v: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <label className="sl-check">
      <input
        type="checkbox"
        checked={checked === true}
        ref={(el) => {
          if (el) el.indeterminate = checked === 'mixed'
        }}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  )
}

/** The common value of a list, or null when values differ (mixed). */
export function common<T>(values: T[]): T | null {
  if (!values.length) return null
  const first = JSON.stringify(values[0])
  return values.every((v) => JSON.stringify(v) === first) ? values[0] : null
}
