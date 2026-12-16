import { Check, Copy, LoaderCircle, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <LoaderCircle className="spin" size={18} />
      {label}
    </div>
  )
}

export function Empty({
  icon: Icon,
  title,
  children,
  compact,
}: {
  icon: LucideIcon
  title: string
  children?: ReactNode
  compact?: boolean
}) {
  return (
    <div className={'empty' + (compact ? ' compact' : '')}>
      <Icon />
      <h2>{title}</h2>
      {children}
    </div>
  )
}

export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, set] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <div className="copy-field">
      <code title={value}>{value}</code>
      <button
        type="button"
        className="flat"
        aria-label={copied ? 'Copied' : 'Copy ' + label}
        title={copied ? 'Copied' : 'Copy'}
        onClick={async () => {
          await navigator.clipboard?.writeText(value)
          set(true)
          clearTimeout(timer.current)
          timer.current = setTimeout(() => set(false), 1600)
        }}
      >
        {copied ? <Check /> : <Copy />}
      </button>
    </div>
  )
}

export function Avatar({ name }: { name: string }) {
  return (
    <span className="avatar-sm" aria-hidden>
      {name.replace(/[^a-z0-9]/gi, '').slice(0, 2) || '?'}
    </span>
  )
}

/** Short, locale-aware date and time, e.g. "Dec 16, 2026, 2:30 PM". */
export function when(value: string | number | Date) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

/** Short, locale-aware date, e.g. "Dec 16, 2026". */
export function day(value: string | number | Date) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleDateString(undefined, { dateStyle: 'medium' })
}
