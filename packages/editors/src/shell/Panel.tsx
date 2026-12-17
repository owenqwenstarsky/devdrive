// The single right panel (threads, history or properties) and the left dock (outline, filmstrip).
// Resizable by pointer and keyboard; width persists per side. Escape closes the right panel and
// returns focus to where it was before it opened.
import { X } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { rememberFocus } from '../commands/focus'

const MIN = 220
const MAX = 640

function stored(key: string, fallback: number) {
  try {
    const v = Number(localStorage.getItem(key))
    return v >= MIN && v <= MAX ? v : fallback
  } catch {
    return fallback
  }
}

export function PanelFrame({
  id,
  title,
  side = 'right',
  onClose,
  children,
}: {
  id: string
  title: string
  side?: 'left' | 'right'
  onClose?: () => void
  children: ReactNode
}) {
  const key = 'devdrive-panel-width-' + side
  const [width, setWidth] = useState(() => stored(key, side === 'right' ? 340 : 240))
  const drag = useRef<{ x: number; w: number } | null>(null)
  const restore = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    restore.current = rememberFocus()
  }, [])
  const set = (w: number) => {
    const next = Math.max(MIN, Math.min(MAX, Math.round(w)))
    setWidth(next)
    try {
      localStorage.setItem(key, String(next))
    } catch {
      // Width persistence is optional.
    }
  }
  const dir = side === 'right' ? -1 : 1
  const close = () => {
    onClose?.()
    restore.current?.()
  }
  return (
    <aside
      className={'ed-panel ed-panel-' + side}
      aria-label={title}
      data-panel={id}
      style={{ width }}
      data-scope="panel"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && onClose && !e.defaultPrevented) {
          e.preventDefault()
          close()
        }
      }}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={'Resize ' + title}
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        aria-valuenow={width}
        tabIndex={0}
        className="ed-panel-resize"
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, w: width }
          e.currentTarget.setPointerCapture?.(e.pointerId)
        }}
        onPointerMove={(e) => drag.current && set(drag.current.w + dir * (e.clientX - drag.current.x))}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 64 : 16
          if (e.key === 'ArrowLeft') set(width + step * (side === 'right' ? 1 : -1))
          else if (e.key === 'ArrowRight') set(width - step * (side === 'right' ? 1 : -1))
          else if (e.key === 'Home') set(MIN)
          else if (e.key === 'End') set(MAX)
          else return
          e.preventDefault()
        }}
      />
      <div className="ed-panel-head">
        <h2>{title}</h2>
        {onClose && (
          <button type="button" className="flat icon" aria-label={'Close ' + title} onClick={close}>
            <X />
          </button>
        )}
      </div>
      <div className="ed-panel-body">{children}</div>
    </aside>
  )
}

/** Loading, empty and failed states shared by panels. */
export function PanelState({
  kind,
  children,
}: {
  kind: 'loading' | 'empty' | 'error' | 'offline'
  children: ReactNode
}) {
  return (
    <div className={'ed-panel-state ' + kind} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  )
}
