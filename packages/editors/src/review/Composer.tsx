// Comment composer with @mention autocomplete. Mentions are offered only from members (people who
// can view the file); the server filters again. Keyboard: arrows choose a suggestion, Enter or Tab
// inserts it, Escape closes the list (or cancels), Cmd/Ctrl+Enter posts.
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { Member } from '../../../contracts/src/client'

/** The @query being typed at the caret, if any. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret)
  const m = /(^|[\s(])@([\w.-]{0,40})$/.exec(before)
  if (!m) return null
  return { start: caret - m[2].length - 1, query: m[2] }
}

/** Member IDs whose @handle appears in the text as a whole token. */
export function mentionsIn(text: string, members: readonly Member[]): string[] {
  const out: string[] = []
  for (const m of members) {
    const re = new RegExp(
      '(^|[^\\w.@-])@' + m.handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])',
      'i',
    )
    if (re.test(text) && !out.includes(m.id)) out.push(m.id)
  }
  return out
}

/** Members matching a query (handle or email prefix first, then substring). */
export function suggest(members: readonly Member[], query: string, limit = 6) {
  const q = query.toLowerCase()
  const score = (m: Member) => {
    const h = m.handle.toLowerCase(),
      e = (m.email ?? '').toLowerCase()
    if (!q) return 1
    if (h.startsWith(q) || e.startsWith(q)) return 2
    if (h.includes(q)) return 1
    return 0
  }
  return members
    .map((m) => ({ m, s: score(m) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.m.handle.localeCompare(b.m.handle))
    .slice(0, limit)
    .map((x) => x.m)
}

export type ComposerProps = {
  members: Member[]
  /** Exclude from suggestions (usually the current person). */
  me?: string
  label: string
  placeholder?: string
  initial?: string
  submitLabel: string
  autoFocus?: boolean
  /** Shown above the field (the quoted text a new comment refers to). */
  quote?: string
  onSubmit: (text: string, mentions: string[]) => Promise<unknown> | unknown
  onCancel?: () => void
}

export function Composer({
  members,
  me,
  label,
  placeholder = 'Comment or add others with @',
  initial = '',
  submitLabel,
  autoFocus,
  quote,
  onSubmit,
  onCancel,
}: ComposerProps) {
  const [text, setText] = useState(initial)
  const [caret, setCaret] = useState(initial.length)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  const listId = useId()
  const others = useMemo(() => members.filter((m) => m.id !== me), [members, me])
  const query = mentionQuery(text, caret)
  const options = query && dismissed !== query.start ? suggest(others, query.query) : []
  const open = options.length > 0

  function insert(m: Member) {
    if (!query) return
    const next = text.slice(0, query.start) + '@' + m.handle + ' ' + text.slice(caret)
    const at = query.start + m.handle.length + 2
    setText(next)
    setCaret(at)
    setActive(0)
    requestAnimationFrame(() => {
      field.current?.focus()
      field.current?.setSelectionRange(at, at)
    })
  }

  async function submit() {
    const value = text.trim()
    if (!value || busy) return
    setBusy(true)
    setError('')
    try {
      await onSubmit(value, mentionsIn(value, others))
      setText('')
      setCaret(0)
    } catch (e) {
      setError((e as Error).message || 'Couldn’t post. Try again.')
    } finally {
      setBusy(false)
    }
  }

  function keyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return
    if (open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const d = e.key === 'ArrowDown' ? 1 : -1
        setActive((active + d + options.length) % options.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        insert(options[Math.min(active, options.length - 1)])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setDismissed(query!.start)
        return
      }
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      void submit()
    } else if (e.key === 'Escape' && onCancel) {
      e.preventDefault()
      e.stopPropagation()
      onCancel()
    }
  }

  return (
    <form
      className="review-composer"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {quote && <blockquote className="review-quote">{quote}</blockquote>}
      <div className="review-field">
        <textarea
          ref={field}
          aria-label={label}
          placeholder={placeholder}
          value={text}
          rows={2}
          maxLength={5000}
          autoFocus={autoFocus}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open ? listId + '-' + Math.min(active, options.length - 1) : undefined}
          onChange={(e) => {
            setText(e.target.value)
            setCaret(e.target.selectionStart ?? e.target.value.length)
            setDismissed(null)
            setActive(0)
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onKeyDown={keyDown}
        />
        {open && (
          <ul className="review-mentions" role="listbox" id={listId} aria-label="People to mention">
            {options.map((m, i) => (
              <li
                key={m.id}
                id={listId + '-' + i}
                role="option"
                aria-selected={i === Math.min(active, options.length - 1)}
                onMouseDown={(e) => {
                  e.preventDefault()
                  insert(m)
                }}
              >
                <span className="review-mention-handle">@{m.handle}</span>
                {m.email && <span className="review-mention-email">{m.email}</span>}
                {!m.comment && <span className="review-mention-note">can view</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      {error && (
        <p className="review-error" role="alert">
          {error}
        </p>
      )}
      <div className="review-composer-actions">
        {onCancel && (
          <button type="button" className="flat" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="submit" className="primary" disabled={busy || !text.trim()}>
          {busy ? 'Posting…' : submitLabel}
        </button>
      </div>
    </form>
  )
}
