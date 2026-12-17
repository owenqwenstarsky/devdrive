// Speaker notes under the stage: a resizable pane (drag or keyboard on the separator). Notes are
// private to the presenter and never part of the audience scene.
import { useRef, type KeyboardEvent, type PointerEvent } from 'react'

export const NOTES_MIN = 56
export const NOTES_MAX = 520

export function Notes({
  value,
  onChange,
  readOnly,
  height,
  onResize,
  slideNumber,
}: {
  value: string
  onChange: (text: string) => void
  readOnly: boolean
  height: number
  onResize: (h: number) => void
  slideNumber: number
}) {
  const start = useRef<{ y: number; h: number } | null>(null)
  const clampH = (h: number) => Math.round(Math.max(NOTES_MIN, Math.min(NOTES_MAX, h)))
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    start.current = { y: e.clientY, h: height }
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId)
    } catch {
      // Pointer no longer active.
    }
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (start.current) onResize(clampH(start.current.h + start.current.y - e.clientY))
  }
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16
    if (e.key === 'ArrowUp') onResize(clampH(height + step))
    else if (e.key === 'ArrowDown') onResize(clampH(height - step))
    else if (e.key === 'Home') onResize(NOTES_MAX)
    else if (e.key === 'End') onResize(NOTES_MIN)
    else return
    e.preventDefault()
  }
  return (
    <section className="sl-notes" style={{ height }} aria-label="Speaker notes" data-scope="text">
      <div
        className="sl-notes-split"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize speaker notes"
        aria-valuemin={NOTES_MIN}
        aria-valuemax={NOTES_MAX}
        aria-valuenow={height}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => (start.current = null)}
        onPointerCancel={() => (start.current = null)}
        onKeyDown={onKey}
      />
      <textarea
        className="sl-notes-text"
        aria-label={`Speaker notes for slide ${slideNumber}`}
        placeholder={readOnly ? 'No speaker notes' : 'Click to add speaker notes'}
        value={value}
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)}
      />
    </section>
  )
}
