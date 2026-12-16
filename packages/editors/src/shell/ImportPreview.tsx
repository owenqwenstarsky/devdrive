// Office import and export with a loss preview. Before converting, people see what stays editable,
// what is approximated, preserved or unsupported, and choose: create a native copy, keep the original
// only, replace this file's content (confirmed, undoable), or cancel. Exports with losses show the
// same report before downloading.
import { FileUp, LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { upload, type Item } from '../../../contracts/src/client'
import type { NativeFile } from '../model/v2'
import type { ConversionReport, FeatureStatus } from '../interop/report'
import { createWithBody } from './Templates'
import { Modal } from './Menu'

/** Save bytes or text as a download. */
export function download(
  content: Uint8Array | string,
  filename: string,
  type = 'application/octet-stream',
) {
  const blob = new Blob([typeof content === 'string' ? content : (content as Uint8Array<ArrayBuffer>)], {
    type,
  })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.rel = 'noopener'
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

const statusLabels: Record<FeatureStatus, string> = {
  editable: 'Editable',
  approximated: 'Approximated',
  preserved: 'Kept, not editable',
  unsupported: 'Not converted',
}

export const lossy = (r: ConversionReport) => r.items.some((i) => i.status !== 'editable')

export function ReportTable({ report }: { report: ConversionReport }) {
  if (!report.items.length)
    return <p className="ed-note">Nothing to report: the content converts as-is.</p>
  const totals = (['unsupported', 'approximated', 'preserved', 'editable'] as FeatureStatus[])
    .map(
      (s) => [s, report.items.filter((i) => i.status === s).reduce((n, i) => n + i.count, 0)] as const,
    )
    .filter(([, n]) => n > 0)
  return (
    <>
      <p className="ed-report-summary">
        {totals.map(([s, n]) => (
          <span key={s} data-status={s}>
            {statusLabels[s]}: {n}
          </span>
        ))}
      </p>
      <table className="ed-report">
        <thead>
          <tr>
            <th scope="col">Feature</th>
            <th scope="col">Result</th>
            <th scope="col">Count</th>
          </tr>
        </thead>
        <tbody>
          {report.items.map((i) => (
            <tr key={i.status + i.feature} data-status={i.status}>
              <th scope="row">
                {i.feature}
                {i.note && <small>{i.note}</small>}
              </th>
              <td>{statusLabels[i.status]}</td>
              <td>{i.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

type Converted = { kind: string; file: NativeFile; report: ConversionReport; source: File }

const baseName = (name: string) => name.replace(/\.[^.]+$/, '') || 'Imported'

export function ImportPreview({
  parent,
  account,
  current,
  onReplace,
  onCreated,
  onClose,
}: {
  parent: string | null
  /** Upload scope (the person's ID), for keeping the original. */
  account: string
  /** The open file, when replacing its content is possible. */
  current?: { kind: string; canReplace: boolean }
  onReplace?: (file: NativeFile) => void
  /** Called after creating a native copy (with the new item) or keeping the original only (null). */
  onCreated: (x: Item | null, message: string) => void
  onClose: () => void
}) {
  const [step, setStep] = useState<'pick' | 'converting' | 'ready' | 'saving'>('pick')
  const [result, setResult] = useState<Converted | null>(null)
  const [error, setError] = useState('')
  const [confirmReplace, setConfirmReplace] = useState(false)
  const generation = useRef(0)
  useEffect(() => () => void generation.current++, [])

  async function convert(source: File) {
    const gen = ++generation.current
    setStep('converting')
    setError('')
    try {
      const bytes = new Uint8Array(await source.arrayBuffer())
      const { importOffice } = await import('../interop/office')
      const r = await importOffice(source.name, bytes)
      if (gen !== generation.current) return
      setResult({ ...r, source })
      setStep('ready')
    } catch (e) {
      if (gen !== generation.current) return
      setError((e as Error).message || 'This file couldn’t be converted.')
      setStep('pick')
    }
  }

  const sameKind = !!result && !!current && current.kind === result.kind && current.canReplace
  return (
    <Modal title="Import a file" onClose={onClose} wide className="ed-import">
      {step === 'pick' && (
        <>
          <p>
            Choose a Word, Excel or PowerPoint file. You’ll see what converts before anything is created.
          </p>
          <label className="ed-file-drop">
            <FileUp aria-hidden />
            <span>Choose file…</span>
            <input
              type="file"
              data-autofocus
              accept=".docx,.xlsx,.pptx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void convert(f)
              }}
            />
          </label>
        </>
      )}
      {step === 'converting' && (
        <p role="status" className="row">
          <LoaderCircle className="spin" size={16} /> Checking what converts…{' '}
          <button
            type="button"
            className="flat"
            onClick={() => {
              generation.current++
              setStep('pick')
            }}
          >
            Cancel
          </button>
        </p>
      )}
      {error && (
        <p role="alert" className="ed-note bad">
          {error}
        </p>
      )}
      {result && (step === 'ready' || step === 'saving') && (
        <>
          <p>
            <strong>{result.source.name}</strong> converts to a DevDrive{' '}
            {result.kind === 'doc'
              ? 'document'
              : result.kind === 'sheet'
                ? 'spreadsheet'
                : 'presentation'}
            .{lossy(result.report) ? ' Some features change; review them below.' : ''}
          </p>
          <ReportTable report={result.report} />
          {confirmReplace ? (
            <div className="ed-confirm" role="group" aria-label="Confirm replace">
              <span>
                Replace all content of this file? You can undo, and earlier versions stay in history.
              </span>
              <button type="button" className="danger" onClick={() => onReplace?.(result.file)}>
                Replace content
              </button>
              <button type="button" className="flat" onClick={() => setConfirmReplace(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <div className="dialog-actions ed-actions">
              <button type="button" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                disabled={step === 'saving'}
                onClick={async () => {
                  setStep('saving')
                  try {
                    await upload(result.source, parent, () => {}, undefined, account)
                    onClose()
                    onCreated(null, 'Uploaded the original “' + result.source.name + '”.')
                  } catch (e) {
                    setError((e as Error).message)
                    setStep('ready')
                  }
                }}
              >
                Keep original only
              </button>
              {sameKind && (
                <button type="button" onClick={() => setConfirmReplace(true)}>
                  Replace this file’s content…
                </button>
              )}
              <button
                type="button"
                className="primary"
                disabled={step === 'saving'}
                onClick={async () => {
                  setStep('saving')
                  try {
                    const x = await createWithBody({
                      name: baseName(result.source.name),
                      kind: result.kind,
                      parent,
                      body: JSON.stringify(result.file),
                    })
                    onCreated(x, 'Created “' + x.name + '”.')
                  } catch (e) {
                    setError((e as Error).message)
                    setStep('ready')
                  }
                }}
              >
                {step === 'saving' ? 'Creating…' : 'Create native copy'}
              </button>
            </div>
          )}
        </>
      )}
    </Modal>
  )
}

/** Export to Office: downloads directly when lossless, otherwise previews the report first. */
export function ExportPreview({
  file,
  name,
  onClose,
}: {
  file: NativeFile
  name: string
  onClose: () => void
}) {
  const [state, setState] = useState<
    | { status: 'working' }
    | { status: 'ready'; bytes: Uint8Array; filename: string; report: ConversionReport }
    | { status: 'error'; message: string }
  >({ status: 'working' })
  useEffect(() => {
    let live = true
    import('../interop/office')
      .then(({ exportOffice }) => exportOffice(file, name))
      .then((r) => {
        if (!live) return
        if (!lossy(r.report)) {
          download(r.bytes, r.filename)
          onClose()
        } else setState({ status: 'ready', ...r })
      })
      .catch(
        (e) => live && setState({ status: 'error', message: (e as Error).message || 'Export failed' }),
      )
    return () => {
      live = false
    }
  }, [])
  return (
    <Modal title="Download" onClose={onClose} wide>
      {state.status === 'working' && (
        <p role="status" className="row">
          <LoaderCircle className="spin" size={16} /> Preparing the file…
        </p>
      )}
      {state.status === 'error' && (
        <p role="alert" className="ed-note bad">
          {state.message}
        </p>
      )}
      {state.status === 'ready' && (
        <>
          <p>Some features change in {state.filename}. The DevDrive file keeps everything.</p>
          <ReportTable report={state.report} />
          <div className="dialog-actions ed-actions">
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              data-autofocus
              onClick={() => {
                download(state.bytes, state.filename)
                onClose()
              }}
            >
              Download anyway
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}
