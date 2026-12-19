// Archive settings of a channel or playlist: the same choices as when it was added, plus checking
// now, pausing and removing it.
import { useState } from 'react'
import { LoaderCircle, Pause, Play, RefreshCw, Trash2 } from 'lucide-react'
import { bytes, type State } from '../../../contracts/src/client'
import { videoAction, type SourceInfo, type SourceOptions } from '../../../contracts/src/videos'
import { Dialog } from '../../../ui/src/Shell'
import { ago, plural } from './format'
import { optionsOf, SourceForm } from './SourceForm'

export function SourceSettings({
  s,
  source,
  close,
  run,
  changed,
}: {
  s: State
  source: SourceInfo
  close: () => void
  run: (fn: () => Promise<unknown>) => Promise<void>
  /** Called with the source after a change, or null once it was removed. */
  changed: (x: SourceInfo | null) => void
}) {
  const [x, setX] = useState(source),
    [value, setValue] = useState<SourceOptions>(() => optionsOf(source)),
    [removing, setRemoving] = useState(false),
    [trash, setTrash] = useState(false),
    [busy, setBusy] = useState(false)
  const act = (fn: () => Promise<SourceInfo | null>) =>
    run(async () => {
      setBusy(true)
      try {
        const next = await fn()
        if (next) setX(next)
        changed(next)
      } finally {
        setBusy(false)
      }
    })
  return (
    <Dialog title={'Archive settings · ' + (x.title || x.input)} close={close} wide>
      <div className="source-status">
        <span className={'badge ' + (x.state === 'error' ? 'bad' : x.paused ? 'warn' : 'ok')}>
          {x.state === 'error'
            ? 'Problem'
            : x.paused
              ? 'Paused'
              : x.state === 'resolving'
                ? 'Looking it up'
                : 'Archiving'}
        </span>
        <small>
          {[
            plural(x.counts.done, 'archived video'),
            x.counts.queued ? x.counts.queued + ' queued' : '',
            x.counts.failed ? x.counts.failed + ' failed' : '',
            bytes(x.counts.bytes),
            x.checked ? 'checked ' + ago(x.checked) : 'not checked yet',
          ]
            .filter(Boolean)
            .join(' · ')}
        </small>
        {x.error && <p className="warn-text">{x.error}</p>}
      </div>
      <div className="row wrap">
        <button
          disabled={busy}
          onClick={() => act(() => videoAction<SourceInfo>('checkNow', { id: x.id }))}
        >
          <RefreshCw /> Check now
        </button>
        <button
          disabled={busy}
          onClick={() =>
            act(() => videoAction<SourceInfo>('pauseSource', { id: x.id, paused: !x.paused }))
          }
        >
          {x.paused ? <Play /> : <Pause />} {x.paused ? 'Resume' : 'Pause'}
        </button>
        <button className="danger end" disabled={busy} onClick={() => setRemoving(true)}>
          <Trash2 /> Stop archiving
        </button>
      </div>
      {removing ? (
        <section className="stack danger-zone">
          <p>
            DevDrive stops checking this {x.kind} and forgets the videos it listed or queued.{' '}
            {x.counts.done
              ? 'The ' +
                plural(x.counts.done, 'archived video') +
                ' stay in your Drive unless you move them to trash.'
              : ''}
          </p>
          {x.counts.done > 0 && (
            <label className="check">
              <input type="checkbox" checked={trash} onChange={(e) => setTrash(e.target.checked)} />
              Also move the archived videos to trash
            </label>
          )}
          <div className="dialog-actions">
            <button onClick={() => setRemoving(false)}>Keep archiving</button>
            <button
              className="primary danger"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await videoAction('removeSource', { id: x.id, trashFiles: trash })
                  close()
                  return null
                })
              }
            >
              Stop archiving
            </button>
          </div>
        </section>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void act(() => videoAction<SourceInfo>('updateSource', { id: x.id, ...value }))
          }}
        >
          <SourceForm kind={x.kind} value={value} onChange={setValue} s={s} info={x} />
          <div className="dialog-actions">
            <button type="button" onClick={close}>
              Close
            </button>
            <button className="primary" disabled={busy}>
              {busy && <LoaderCircle className="spin" />} Save
            </button>
          </div>
        </form>
      )}
    </Dialog>
  )
}
