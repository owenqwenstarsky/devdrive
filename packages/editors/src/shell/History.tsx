// Version history panel: versions with labels, authors and sizes; immutable previews; comparison with
// the working copy using the per-kind diff; naming; restore through the preview (which creates a new
// version after a fresh-head check and keeps current work).
import { Eye, GitCompare, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { bytes } from '../../../contracts/src/client'
import { when } from '../../../ui/src/Parts'
import type { DiffResult } from '../session/diff'
import type { SessionController, SessionSnapshot } from '../session/useEditorSession'
import { PanelState } from './Panel'

export function HistoryPanel({
  controller,
  snap,
}: {
  controller: SessionController
  snap: SessionSnapshot
}) {
  const [compare, setCompare] = useState<{
    n: number
    result: DiffResult | null | 'loading' | 'error'
  } | null>(null)
  const [naming, setNaming] = useState<number | null>(null)
  const d = snap.detail
  if (!d) return <PanelState kind="loading">Loading versions…</PanelState>
  const revisions = d.revisions.slice().sort((a, b) => b.number - a.number)
  const canEdit = !snap.access.readOnly
  return (
    <div className="ed-history">
      <div className="ed-history-current">
        <strong>Current</strong>
        <small>
          {snap.dirty
            ? 'Unsaved changes · only you'
            : snap.base
              ? 'Same as version ' + snap.base
              : 'Not saved yet'}
        </small>
        {canEdit && snap.dirty && (
          <button type="button" className="small" onClick={() => void controller.saveVersion()}>
            Save version
          </button>
        )}
      </div>
      {!revisions.length && (
        <PanelState kind="empty">No versions yet. Save a version to create one.</PanelState>
      )}
      <ol className="ed-history-list" aria-label="Versions">
        {revisions.map((r) => {
          const previewing = snap.preview?.revision === r.number
          // Mounted files: versions the host replaced before DevDrive could keep them.
          if (r.host && r.available === false && !r.author)
            return (
              <li key={'gap' + r.number} className="ed-history-gap">
                <small>
                  {r.count && r.count > 1 ? r.count + ' versions changed' : 'Changed'} on the host (not
                  kept)
                </small>
              </li>
            )
          const missing = r.available === false
          return (
            <li key={r.number} className={previewing ? 'active' : ''}>
              <div className="ed-history-row">
                <div className="ed-history-main">
                  <strong>
                    Version {r.number}
                    {r.number === d.head && <span className="ed-badge">Latest</span>}
                  </strong>
                  {r.label && <span className="ed-history-label">“{r.label}”</span>}
                  <small>
                    {[
                      r.author ?? (snap.item.mount ? 'On the host' : ''),
                      when(r.created),
                      r.size ? bytes(r.size) : '',
                      missing ? (r.host ? 'Replaced on the host (not kept)' : 'Unavailable') : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </div>
                <div className="ed-history-actions" hidden={missing}>
                  <button
                    type="button"
                    className="flat icon"
                    aria-label={'Preview version ' + r.number}
                    title="Preview"
                    aria-pressed={previewing}
                    onClick={() =>
                      previewing ? controller.closePreview() : void controller.preview(r.number)
                    }
                  >
                    <Eye size={16} />
                  </button>
                  <button
                    type="button"
                    className="flat icon"
                    aria-label={'Compare version ' + r.number + ' with current'}
                    title="Compare with current"
                    onClick={async () => {
                      if (compare?.n === r.number) return setCompare(null)
                      setCompare({ n: r.number, result: 'loading' })
                      try {
                        setCompare({
                          n: r.number,
                          result: await controller.compare(r.number, 'current'),
                        })
                      } catch {
                        setCompare({ n: r.number, result: 'error' })
                      }
                    }}
                  >
                    <GitCompare size={16} />
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      className="flat icon"
                      aria-label={'Name version ' + r.number}
                      title="Name this version"
                      onClick={() => setNaming(naming === r.number ? null : r.number)}
                    >
                      <Pencil size={16} />
                    </button>
                  )}
                  {d.deleteVersions && r.number !== d.head && (
                    <button
                      type="button"
                      className="flat icon"
                      aria-label={'Delete version ' + r.number}
                      title="Delete this version"
                      onClick={() => {
                        if (confirm('Delete version ' + r.number + ' permanently?'))
                          void controller.deleteVersion(r.number)
                      }}
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              </div>
              {naming === r.number && (
                <form
                  className="ed-history-name"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const value = String(new FormData(e.currentTarget).get('label') ?? '').trim()
                    setNaming(null)
                    void controller.setLabel(r.number, value)
                  }}
                >
                  <input
                    name="label"
                    aria-label="Version name"
                    defaultValue={r.label ?? ''}
                    autoFocus
                    maxLength={200}
                  />
                  <button className="small primary">Save</button>
                </form>
              )}
              {compare?.n === r.number && <DiffView result={compare.result} />}
            </li>
          )
        })}
      </ol>
    </div>
  )
}

function DiffView({ result }: { result: DiffResult | null | 'loading' | 'error' }) {
  if (result === 'loading') return <PanelState kind="loading">Comparing…</PanelState>
  if (result === 'error') return <PanelState kind="error">Couldn’t load this version.</PanelState>
  if (!result) return <PanelState kind="empty">Comparison isn’t available for this version.</PanelState>
  return (
    <div className="ed-diff">
      <p>{result.summary}</p>
      {result.changes.length > 0 && (
        <ul>
          {result.changes.slice(0, 50).map((c, i) => (
            <li key={i} data-change={c.kind}>
              <strong>{c.label}</strong>
              {c.before !== undefined && <del>{c.before}</del>}
              {c.after !== undefined && <ins>{c.after}</ins>}
            </li>
          ))}
          {result.changes.length > 50 && <li>…and {result.changes.length - 50} more</li>}
        </ul>
      )}
    </div>
  )
}

/** Banner over the work surface while a version preview is open. */
export function PreviewBar({
  controller,
  snap,
}: {
  controller: SessionController
  snap: SessionSnapshot
}) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const p = snap.preview
  if (!p) return null
  const r = snap.detail?.revisions.find((x) => x.number === p.revision)
  const canRestore = !snap.access.readOnly && p.status === 'ready' && p.revision !== snap.detail?.head
  return (
    <div className="ed-banner ed-preview-bar" role="region" aria-label="Version preview">
      <Eye size={16} aria-hidden />
      <span>
        <strong>Viewing version {p.revision}</strong>
        {r ? ' · ' + when(r.created) : ''} · read-only
        {p.status === 'loading' && ' · Loading…'}
        {p.message && ' · ' + p.message}
      </span>
      <span className="end" />
      {confirm ? (
        <>
          <span>
            Restore as version {(snap.detail?.head ?? 0) + 1}?
            {snap.dirty ? ' Your unsaved work is kept as a draft.' : ''}
          </span>
          <button
            type="button"
            className="primary small"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              await controller.restore(p.revision)
              setBusy(false)
              setConfirm(false)
            }}
          >
            {busy ? 'Restoring…' : 'Restore'}
          </button>
          <button type="button" className="small" onClick={() => setConfirm(false)}>
            Cancel
          </button>
        </>
      ) : (
        <>
          {canRestore && (
            <button type="button" className="small" onClick={() => setConfirm(true)}>
              <RotateCcw size={14} /> Restore this version
            </button>
          )}
          <button type="button" className="small primary" onClick={() => controller.closePreview()}>
            Back to current
          </button>
        </>
      )}
    </div>
  )
}
