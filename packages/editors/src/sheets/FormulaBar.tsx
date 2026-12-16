// Name box and formula bar. The formula bar edits the same draft and caret as the in-cell editor.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { EditState } from './editing'

export function FormulaBar({
  name,
  raw,
  edit,
  readOnly,
  info,
  onJump,
  onFocusEdit,
  onText,
  onCaret,
  onKeyDown,
  popup,
}: {
  /** Name box text: active cell or range ("B4", "A1:C9"). */
  name: string
  /** Raw input of the active cell (shown while not editing). */
  raw: string
  edit: EditState | null
  readOnly: boolean
  /** Error explanation or other notes about the active cell. */
  info?: { tone: 'error' | 'note'; text: string } | null
  /** Name box submitted: a cell, range, named range or "Tab!A1". Returns an error message or null. */
  onJump: (text: string) => string | null
  /** The formula bar got focus: start editing there (caret at the given offset). */
  onFocusEdit: (caret: number) => void
  onText: (value: string, caret: number, caretEnd: number) => void
  onCaret: (caret: number, caretEnd: number) => void
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void
  popup?: ReactNode
}) {
  const [box, setBox] = useState(name)
  const [boxError, setBoxError] = useState<string | null>(null)
  const boxFocused = useRef(false)
  useEffect(() => {
    if (!boxFocused.current) setBox(name)
  }, [name])

  const bar = useRef<HTMLTextAreaElement>(null)
  const mine = edit?.source === 'bar'
  const value = edit ? edit.draft : raw
  useLayoutEffect(() => {
    const ta = bar.current
    if (!ta) return
    if (ta.value !== value) ta.value = value
    if (
      mine &&
      document.activeElement === ta &&
      (ta.selectionStart !== edit!.caret || ta.selectionEnd !== edit!.caretEnd)
    )
      ta.setSelectionRange(edit!.caret, edit!.caretEnd)
  })
  useEffect(() => {
    if (mine && document.activeElement !== bar.current) bar.current?.focus({ preventScroll: true })
  }, [mine])

  const lines = Math.min(6, Math.max(1, value.split('\n').length))
  return (
    <div className="sg-formula" role="group" aria-label="Formula bar">
      <form
        className="sg-namebox"
        onSubmit={(e) => {
          e.preventDefault()
          const err = onJump(box)
          setBoxError(err)
          if (!err) (e.currentTarget.elements[0] as HTMLInputElement).blur()
        }}
      >
        <input
          aria-label="Name box: go to a cell, range or named range"
          title="Go to a cell, range or named range (for example B4, A1:C9 or Budget!A1)"
          value={box}
          aria-invalid={!!boxError}
          onFocus={(e) => {
            boxFocused.current = true
            e.currentTarget.select()
          }}
          onBlur={() => {
            boxFocused.current = false
            setBox(name)
            setBoxError(null)
          }}
          onChange={(e) => setBox(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setBox(name)
              setBoxError(null)
              e.currentTarget.blur()
            }
          }}
        />
        {boxError && (
          <span className="sg-namebox-error" role="alert">
            {boxError}
          </span>
        )}
      </form>
      <span className="sg-fx" aria-hidden>
        ƒx
      </span>
      <div className="sg-formula-input">
        <textarea
          ref={bar}
          rows={lines}
          aria-label="Cell contents"
          placeholder={readOnly ? '' : 'Enter a value or formula, for example =SUM(B2:B5)'}
          readOnly={readOnly}
          spellCheck={false}
          defaultValue={value}
          onFocus={(e) => {
            if (!readOnly && !mine) onFocusEdit(e.currentTarget.selectionStart ?? value.length)
          }}
          onInput={(e) => {
            const t = e.currentTarget
            onText(t.value, t.selectionStart, t.selectionEnd)
          }}
          onSelect={(e) => {
            const t = e.currentTarget
            if (mine) onCaret(t.selectionStart, t.selectionEnd)
          }}
          onKeyDown={onKeyDown}
        />
        {mine && popup}
      </div>
      {info && (
        <div
          className={'sg-formula-info ' + info.tone}
          role={info.tone === 'error' ? 'status' : undefined}
        >
          {info.text}
        </div>
      )}
    </div>
  )
}
