import { Check, Copy, LoaderCircle, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { COPY_FAILED, copyText, initialInstanceOrigin, instanceOrigin, selectText } from './platform'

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
  const [status, set] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const code = useRef<HTMLElement>(null)
  useEffect(() => () => clearTimeout(timer.current), [])
  const hint = status === 'copied' ? 'Copied' : status === 'failed' ? COPY_FAILED : undefined
  return (
    <div className="copy-field">
      <code ref={code} title={value}>
        {value}
      </code>
      <button
        type="button"
        className="flat"
        aria-label={hint ?? 'Copy ' + label}
        title={hint ?? 'Copy'}
        onClick={() => {
          // Start the copy inside the click so the browser still counts it as a user gesture.
          void copyText(value).then((ok) => {
            if (!ok) selectText(code.current)
            set(ok ? 'copied' : 'failed')
            clearTimeout(timer.current)
            timer.current = setTimeout(() => set('idle'), ok ? 1600 : 6000)
          })
        }}
      >
        {status === 'copied' ? <Check /> : <Copy />}
      </button>
    </div>
  )
}

/**
 * The instance's public origin (see platform.ts), resolved ahead of time so copy buttons can use it
 * inside the click: an `await` before the clipboard write would lose the user gesture.
 */
export function useInstanceOrigin(): string {
  const [origin, setOrigin] = useState(initialInstanceOrigin)
  useEffect(() => {
    let live = true
    void instanceOrigin().then((o) => live && setOrigin(o))
    return () => {
      live = false
    }
  }, [])
  return origin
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
