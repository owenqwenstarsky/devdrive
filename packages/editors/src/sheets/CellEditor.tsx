// The one active editor. A single textarea sits on the active cell and keeps keyboard focus in the grid:
// while navigating it is invisible (so typing, IME composition and clipboard events reach it), while
// editing it shows the shared draft. The value is synchronized imperatively so React never resets text
// during IME composition.
import { useEffect, useLayoutEffect, useRef, type CSSProperties, type RefObject } from 'react'
import type { Completion, EditState } from './editing'
import type { FunctionSpec } from './calc/functions'

const NAV_VALUE = ' '

export type EditorHandlers = {
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void
  /** Text changed (navigation mode: typing starts an edit). */
  onText: (value: string, caret: number, caretEnd: number, composing: boolean) => void
  /** Caret moved without text change. */
  onCaret: (caret: number, caretEnd: number) => void
  onCopy: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void
  onCut: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void
  onPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void
  onCompositionStart: () => void
}

export function CellEditor({
  inputRef,
  edit,
  active,
  label,
  describedBy,
  style,
  handlers,
  listbox,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>
  /** The draft when this editor owns it (source 'cell'), otherwise null (navigation or formula bar). */
  edit: EditState | null
  /** Whether an edit is in progress anywhere (formula bar included). */
  active: boolean
  label: string
  describedBy?: string
  style: CSSProperties
  handlers: EditorHandlers
  /** The open suggestion list (rendered by the workbook, outside the grid) and its highlighted option. */
  listbox?: { id: string; active: number }
}) {
  const composing = useRef(false)

  // Keep the DOM value in sync with the draft (or the navigation placeholder) without interrupting IME.
  useLayoutEffect(() => {
    const ta = inputRef.current
    if (!ta || composing.current) return
    if (!edit) {
      if (!active && ta.value !== NAV_VALUE) ta.value = NAV_VALUE
      if (!active && document.activeElement === ta) ta.select()
      return
    }
    if (ta.value !== edit.draft) ta.value = edit.draft
    if (
      document.activeElement === ta &&
      (ta.selectionStart !== edit.caret || ta.selectionEnd !== edit.caretEnd)
    )
      ta.setSelectionRange(edit.caret, edit.caretEnd)
  })

  // Select the placeholder whenever navigation resumes so copy events always fire.
  useEffect(() => {
    const ta = inputRef.current
    if (ta && !edit && !active && document.activeElement === ta) ta.select()
  }, [edit, active, inputRef])

  const editing = !!edit
  return (
    <textarea
      ref={inputRef}
      className={'sg-editor' + (editing ? ' editing' : '')}
      style={style}
      aria-label={label}
      aria-describedby={describedBy}
      aria-multiline={editing}
      aria-autocomplete={editing ? 'list' : undefined}
      aria-controls={editing && listbox ? listbox.id : undefined}
      aria-activedescendant={editing && listbox ? listbox.id + '-' + listbox.active : undefined}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      autoComplete="off"
      defaultValue={NAV_VALUE}
      wrap={editing ? 'soft' : 'off'}
      onKeyDown={handlers.onKeyDown}
      onInput={(e) => {
        const t = e.currentTarget
        handlers.onText(t.value, t.selectionStart, t.selectionEnd, composing.current)
      }}
      onSelect={(e) => {
        const t = e.currentTarget
        if (editing) handlers.onCaret(t.selectionStart, t.selectionEnd)
      }}
      onCompositionStart={() => {
        composing.current = true
        handlers.onCompositionStart()
      }}
      onCompositionEnd={(e) => {
        composing.current = false
        const t = e.currentTarget
        handlers.onText(t.value, t.selectionStart, t.selectionEnd, false)
      }}
      onCopy={handlers.onCopy}
      onCut={handlers.onCut}
      onPaste={handlers.onPaste}
      onScroll={(e) => {
        if (!editing) e.currentTarget.scrollTop = 0
      }}
    />
  )
}

/** Function/name suggestions under the editor. */
export function CompletionList({
  id,
  items,
  index,
  onPick,
}: {
  id: string
  items: Completion[]
  index: number
  onPick: (c: Completion) => void
}) {
  return (
    <ul className="sg-completions" id={id} role="listbox" aria-label="Suggestions">
      {items.map((c, i) => (
        <li
          key={c.kind + c.label}
          id={id + '-' + i}
          role="option"
          aria-selected={i === index}
          className={i === index ? 'active' : ''}
          onPointerDown={(e) => {
            e.preventDefault()
            onPick(c)
          }}
        >
          <strong>{c.label}</strong>
          <span>{c.detail}</span>
        </li>
      ))}
      <li className="sg-completions-help" aria-hidden>
        Tab or Enter to insert · Esc to dismiss
      </li>
    </ul>
  )
}

/** Argument hint: the function syntax with the current argument emphasized. */
export function ArgumentHint({ spec, argIndex }: { spec: FunctionSpec; argIndex: number }) {
  const args = spec.args
  const repeatAt = args.findIndex((a) => a.repeat)
  const current = argIndex < args.length ? argIndex : repeatAt >= 0 ? repeatAt : args.length - 1
  return (
    <div className="sg-arghint" role="note" aria-live="polite">
      <div className="sg-arghint-sig">
        <strong>{spec.name}</strong>(
        {args.map((a, i) => (
          <span key={i}>
            {i > 0 && ', '}
            <span className={i === current ? 'current' : ''}>
              {a.optional ? '[' + a.name + ']' : a.name}
              {a.repeat ? ', …' : ''}
            </span>
          </span>
        ))}
        )
      </div>
      {args[current] && <div className="sg-arghint-arg">{args[current].description}</div>}
      <div className="sg-arghint-desc">{spec.description}</div>
    </div>
  )
}
