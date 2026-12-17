import { Check, Copy, LoaderCircle, X, type LucideIcon } from 'lucide-react'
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

/** Storage units offered by SizeInput, in the same binary steps as `bytes()`. */
export const sizeUnits = [
  ['MB', 1024 ** 2],
  ['GB', 1024 ** 3],
  ['TB', 1024 ** 4],
] as const
export type SizeUnit = (typeof sizeUnits)[number][0]
const unitBytes = (unit: SizeUnit) => sizeUnits.find(([u]) => u === unit)![1]

/** Splits a byte count into an amount and the largest unit it fills, e.g. 53687091200 → 50 GB. */
export function splitBytes(n: number | null | undefined): { amount: string; unit: SizeUnit } {
  if (n == null) return { amount: '', unit: 'GB' }
  if (n === 0) return { amount: '0', unit: 'GB' }
  const [unit, size] = [...sizeUnits].reverse().find(([, size]) => n >= size) ?? sizeUnits[0]
  return { amount: String(+(n / size).toFixed(2)), unit }
}

/** Converts an amount in a unit to whole bytes; '' stays '' (blank means "use the default"). */
export function toBytes(amount: string, unit: SizeUnit): string {
  if (amount.trim() === '') return ''
  const value = Number(amount)
  return Number.isFinite(value) && value >= 0 ? String(Math.round(value * unitBytes(unit))) : ''
}

/**
 * A storage size field: an amount plus a MB/GB/TB unit. Submits whole bytes under `name` through
 * a hidden input, so forms keep sending the byte values the server expects.
 */
export function SizeInput({
  name,
  defaultValue,
  label,
  placeholder,
  required,
  onChange,
}: {
  name: string
  defaultValue: number | null
  label: string
  placeholder?: string
  required?: boolean
  onChange?: () => void
}) {
  const [value, set] = useState(() => splitBytes(defaultValue))
  const update = (next: Partial<typeof value>) => {
    set({ ...value, ...next })
    onChange?.()
  }
  return (
    <span className="size-input">
      <input
        type="number"
        min={0}
        step="any"
        inputMode="decimal"
        required={required}
        aria-label={label}
        placeholder={placeholder}
        value={value.amount}
        onChange={(e) => update({ amount: e.target.value })}
      />
      <select
        aria-label={label + ' unit'}
        value={value.unit}
        onChange={(e) => update({ unit: e.target.value as SizeUnit })}
      >
        {sizeUnits.map(([u]) => (
          <option key={u}>{u}</option>
        ))}
      </select>
      <input type="hidden" name={name} value={toBytes(value.amount, value.unit)} />
    </span>
  )
}

/**
 * A short-lived status message at the bottom of the window, with an optional action such as Undo.
 * Dismisses itself after `timeout` milliseconds. Give each new message a new `key` to restart the timer.
 */
export function Notice({
  children,
  close,
  action,
  timeout = 8000,
}: {
  children: ReactNode
  close: () => void
  action?: { label: string; run: () => void }
  timeout?: number
}) {
  const done = useRef(close)
  done.current = close
  useEffect(() => {
    const timer = setTimeout(() => done.current(), timeout)
    return () => clearTimeout(timer)
  }, [timeout])
  return (
    <div className="notice" role="status">
      <span>{children}</span>
      {action && (
        <button
          className="flat"
          onClick={() => {
            action.run()
            close()
          }}
        >
          {action.label}
        </button>
      )}
      <button className="flat" aria-label="Dismiss" onClick={close}>
        <X />
      </button>
    </div>
  )
}

/** Short, locale-aware date, e.g. "Dec 16, 2026". */
export function day(value: string | number | Date) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleDateString(undefined, { dateStyle: 'medium' })
}
