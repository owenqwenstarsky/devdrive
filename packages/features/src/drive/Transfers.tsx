// Progress for cross-storage copies and moves running in the background. Polls only while a
// transfer is active, refreshes Drive when one finishes, and remembers dismissed results for the
// browser session.
import { useEffect, useRef, useState } from 'react'
import { ArrowRightLeft, CircleAlert, CircleCheck, X } from 'lucide-react'
import { action, bytes, type TransferInfo } from '../../../contracts/src/client'

const KEY = 'devdrive-dismissed-transfers'
const RECENT = 10 * 60 * 1000
const active = (t: TransferInfo) => ['planning', 'copying', 'finishing', 'canceling'].includes(t.state)
function dismissed(): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) || '[]')
  } catch {
    return []
  }
}
/** Plain-language status for one transfer. */
export function describe(t: TransferInfo) {
  const verb = t.kind === 'move' ? 'Moving' : 'Copying'
  const files = t.files === 1 ? '1 file' : t.files + ' files'
  const skipped = t.skipped ? ' · ' + t.skipped + ' skipped' : ''
  switch (t.state) {
    case 'planning':
      return 'Preparing to ' + t.kind + '…'
    case 'copying':
      return (
        verb + ' ' + t.doneFiles + ' of ' + files + ' · ' + bytes(t.doneBytes) + ' of ' + bytes(t.bytes)
      )
    case 'finishing':
      return 'Verified · moving originals to trash…'
    case 'canceling':
      return 'Canceling and removing partial copies…'
    case 'canceled':
      return 'Canceled. Partial copies were removed.'
    case 'failed':
      return (t.kind === 'move' ? 'Couldn’t move: ' : 'Couldn’t copy: ') + (t.error || 'Unknown error')
    default:
      return (
        (t.kind === 'move' ? 'Moved ' : 'Copied ') + files + skipped + (t.error ? '. ' + t.error : '')
      )
  }
}
export function Transfers({
  version,
  refresh,
  run,
}: {
  /** Changes whenever a transfer is started, to load it at once. */
  version: number
  refresh: () => Promise<void>
  run: (fn: () => Promise<unknown>) => Promise<void>
}) {
  const [list, set] = useState<TransferInfo[]>([]),
    [hidden, hide] = useState(dismissed)
  const seen = useRef(new Map<string, string>())
  useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout> | undefined
    async function load() {
      try {
        const rows = await action<TransferInfo[]>('transfers')
        if (!live) return
        set(rows)
        // Refresh Drive once when a transfer finishes.
        let finished = false
        for (const t of rows) {
          const before = seen.current.get(t.id)
          if (before && before !== t.state && !active(t)) finished = true
          seen.current.set(t.id, t.state)
        }
        if (finished) await refresh()
        if (rows.some(active)) timer = setTimeout(load, 2000)
      } catch {
        if (live) timer = setTimeout(load, 10000)
      }
    }
    void load()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [version])
  const shown = list.filter(
    (t) => !hidden.includes(t.id) && (active(t) || Date.now() - Date.parse(t.updated) < RECENT),
  )
  if (!shown.length) return null
  function dismiss(id: string) {
    const next = [...hidden, id].slice(-50)
    hide(next)
    try {
      sessionStorage.setItem(KEY, JSON.stringify(next))
    } catch {}
  }
  return (
    <section className="transfers" aria-label="Transfers">
      {shown.map((t) => {
        const Icon = t.state === 'failed' ? CircleAlert : active(t) ? ArrowRightLeft : CircleCheck
        return (
          <div key={t.id} className={'transfer ' + t.state} role="status">
            <Icon size={16} aria-hidden />
            <span className="grow">{describe(t)}</span>
            {t.state === 'copying' && (
              <progress aria-label="Transfer progress" value={t.doneBytes} max={Math.max(1, t.bytes)} />
            )}
            {['planning', 'copying'].includes(t.state) ? (
              <button
                className="small"
                onClick={() =>
                  run(async () => {
                    await action('transferCancel', { id: t.id })
                    // Polling continues while the transfer is active and shows the result.
                    set((rows) => rows.map((r) => (r.id === t.id ? { ...r, state: 'canceling' } : r)))
                  })
                }
              >
                Cancel
              </button>
            ) : (
              !active(t) && (
                <button className="flat" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
                  <X />
                </button>
              )
            )}
          </div>
        )
      })}
    </section>
  )
}
