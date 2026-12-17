// Recovery comparison: shown when unsaved work from another session, device or an earlier visit
// differs from the current version. Each candidate shows when and where it was edited, which version
// it is based on, its format and a preview. Choices: resume, save as a separate copy, keep the
// current version (the work stays stored), or discard (explicit, confirmed).
import { HardDrive, Cloud, MonitorSmartphone } from 'lucide-react'
import { useState } from 'react'
import { when } from '../../../ui/src/Parts'
import { describeCandidate, type Recovery, type RecoveryChoice } from '../session/recovery'
import { Modal } from './Menu'

export function RecoveryDialog({
  recovery,
  name,
  otherTabs,
  onChoose,
  onDownload,
}: {
  recovery: Recovery
  name: string
  otherTabs: number
  onChoose: (choice: RecoveryChoice, candidate?: string) => Promise<void> | void
  onDownload: (body: string) => void
}) {
  const [confirm, setConfirm] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const choose = async (choice: RecoveryChoice, id?: string) => {
    setBusy(id ?? choice)
    try {
      await onChoose(choice, id)
    } finally {
      setBusy(null)
    }
  }
  const { head } = recovery
  return (
    <Modal title="Unsaved work found" onClose={() => void choose('keep')} wide className="ed-recovery">
      <p>
        “{name}” has work that isn’t in the current version. Compare and choose what to keep. Nothing is
        removed unless you discard it.
      </p>
      {otherTabs > 0 && (
        <p className="ed-note">
          This file is also open in another tab. Work from open tabs isn’t listed here.
        </p>
      )}
      <div className="ed-recovery-grid">
        <section className="ed-recovery-card current" aria-label="Current version">
          <h3>Current version</h3>
          <small>
            {head.empty
              ? 'Empty file'
              : 'Version ' + head.head + (head.updated ? ' · ' + when(head.updated) : '')}
          </small>
          <blockquote>{head.preview}</blockquote>
          <button type="button" data-autofocus disabled={!!busy} onClick={() => void choose('keep')}>
            Keep current version
          </button>
        </section>
        {recovery.candidates.map((c, i) => {
          const Icon =
            c.source === 'device' ? HardDrive : c.source === 'server' ? Cloud : MonitorSmartphone
          return (
            <section key={c.id} className="ed-recovery-card" aria-label={'Unsaved work ' + (i + 1)}>
              <h3>
                <Icon size={16} aria-hidden /> {c.source === 'server' ? 'Server draft' : 'Unsaved work'}
              </h3>
              <small>
                {c.updated ? when(c.updated) + ' · ' : ''}
                {describeCandidate(c, head.head)}
                {c.format ? ' · format ' + c.format : ''}
              </small>
              <blockquote>{c.preview}</blockquote>
              {!c.valid && (
                <p className="ed-note bad" role="note">
                  Can’t be opened here: {c.issues[0]}. Download it to keep a copy.
                </p>
              )}
              {c.behind && c.valid && (
                <p className="ed-note">
                  Someone saved newer versions since. Saving it as a copy keeps both.
                </p>
              )}
              <div className="ed-actions">
                {c.valid && (
                  <>
                    <button
                      type="button"
                      className={c.behind ? '' : 'primary'}
                      disabled={!!busy}
                      onClick={() => void choose('resume', c.id)}
                    >
                      {busy === c.id ? 'Opening…' : 'Resume'}
                    </button>
                    <button
                      type="button"
                      className={c.behind ? 'primary' : ''}
                      disabled={!!busy}
                      onClick={() => void choose('copy', c.id)}
                    >
                      Save as copy
                    </button>
                  </>
                )}
                <button type="button" className="flat" onClick={() => onDownload(c.body)}>
                  Download
                </button>
                {confirm === c.id ? (
                  <span className="ed-confirm" role="group" aria-label="Confirm discard">
                    <span>Discard permanently?</span>
                    <button
                      type="button"
                      className="danger"
                      disabled={!!busy}
                      onClick={() => void choose('discard', c.id)}
                    >
                      Discard
                    </button>
                    <button type="button" className="flat" onClick={() => setConfirm(null)}>
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button type="button" className="flat danger" onClick={() => setConfirm(c.id)}>
                    Discard…
                  </button>
                )}
              </div>
            </section>
          )
        })}
      </div>
    </Modal>
  )
}
