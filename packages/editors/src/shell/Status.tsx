// Save status in the file header and the bottom status bar (word count, sheet aggregates or slide
// count contributed by editors via useStatus, plus zoom). Save transitions worth hearing are
// announced through a polite live region; the bar itself never shifts the work surface.
import { RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { CommandRegistry } from '../commands/registry'
import { useRegistryVersion } from '../commands/registry'
import { describeSave } from '../session/status'
import type { SaveState } from '../session/types'
import { useStore, type Store } from './store'

export function SaveStatus({ save, live, head }: { save: SaveState; live?: boolean; head?: number }) {
  const view = describeSave(save, { live, head })
  if (!view.label) return null
  return (
    <span className="ed-save" data-tone={view.tone} title={view.detail}>
      <span className="ed-save-dot" aria-hidden />
      <span className="ed-save-label">{view.label}</span>
      {view.retry && (
        <button type="button" className="ed-link" onClick={view.retry}>
          <RotateCcw size={13} aria-hidden /> Retry
        </button>
      )}
    </span>
  )
}

/** Visually hidden polite live region. Re-announces when `message` changes. */
export function Announcer({ message }: { message: string | undefined }) {
  const [text, setText] = useState('')
  const last = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!message || message === last.current) return
    last.current = message
    setText(message)
  }, [message])
  return (
    <div className="ed-sr" role="status" aria-live="polite" aria-atomic="true">
      {text}
    </div>
  )
}

export function announcement(save: SaveState, live?: boolean) {
  return describeSave(save, { live }).announce
}

export function StatusBar({
  store,
  registry,
  children,
}: {
  store: Store<Map<string, ReactNode>>
  registry: CommandRegistry
  children?: ReactNode
}) {
  const entries = useStore(store)
  useRegistryVersion(registry)
  const zoom = registry.get('view.zoom')
  const state = zoom ? registry.state(zoom) : false
  return (
    <footer className="ed-status" aria-label="Status">
      <div className="ed-status-items">
        {[...entries].map(([owner, content]) => (
          <div key={owner} className="ed-status-item">
            {content}
          </div>
        ))}
      </div>
      <div className="ed-status-end">
        {children}
        {zoom && zoom.options && (
          <select
            aria-label="Zoom"
            value={zoom.value?.() ?? ''}
            disabled={state !== true}
            onChange={(e) => void registry.run('view.zoom', e.target.value)}
          >
            {zoom.value?.() === '' && <option value="">—</option>}
            {zoom.options().map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
      </div>
    </footer>
  )
}
