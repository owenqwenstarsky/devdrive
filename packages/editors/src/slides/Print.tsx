// Printing: slides or handouts (1–9 slides per page, optionally with notes), in each slide's final
// animation state, through the browser's print dialog with print-only CSS.
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SlidesFile } from '../model/v2'
import { Dialog } from './Insert'
import { buildScene, type SceneEnv } from './scene'
import { SceneView } from './SceneView'
import { finalFrame } from './timeline'

export type PrintOptions = { perPage: 1 | 2 | 3 | 4 | 6 | 9; notes: boolean; skipped: boolean }

/** Split slides into pages. */
export function paginate<T>(list: T[], perPage: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += perPage) out.push(list.slice(i, i + perPage))
  return out
}

export function PrintDialog({
  onPrint,
  onClose,
}: {
  onPrint: (o: PrintOptions) => void
  onClose: () => void
}) {
  const [o, setO] = useState<PrintOptions>({ perPage: 1, notes: false, skipped: false })
  return (
    <Dialog title="Print slides and handouts" onClose={onClose}>
      <form
        className="sl-form"
        onSubmit={(e) => {
          e.preventDefault()
          onPrint(o)
        }}
      >
        <label>
          Slides per page
          <select
            value={o.perPage}
            onChange={(e) => setO({ ...o, perPage: Number(e.target.value) as PrintOptions['perPage'] })}
          >
            {[1, 2, 3, 4, 6, 9].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="sl-check">
          <input
            type="checkbox"
            checked={o.notes}
            onChange={(e) => setO({ ...o, notes: e.target.checked })}
          />
          Include speaker notes
        </label>
        <label className="sl-check">
          <input
            type="checkbox"
            checked={o.skipped}
            onChange={(e) => setO({ ...o, skipped: e.target.checked })}
          />
          Include skipped slides
        </label>
        <div className="sl-dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Print
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/** Print-only pages rendered into the document body while printing. */
export function PrintPages({
  file,
  env,
  options,
  onDone,
}: {
  file: SlidesFile
  env: SceneEnv
  options: PrintOptions
  onDone: () => void
}) {
  useEffect(() => {
    const done = () => onDone()
    window.addEventListener('afterprint', done)
    // Let images start loading before the dialog opens.
    const t = setTimeout(() => {
      try {
        window.print()
      } catch {
        onDone()
      }
    }, 300)
    return () => {
      clearTimeout(t)
      window.removeEventListener('afterprint', done)
    }
  }, [onDone])
  const slides = file.slides.filter((s) => options.skipped || !s.skip)
  const pages = paginate(slides, options.perPage)
  const cols = options.perPage === 1 ? 1 : options.perPage <= 3 ? 1 : options.perPage === 4 ? 2 : 3
  const width =
    options.perPage === 1
      ? options.notes
        ? 680
        : 960
      : options.perPage <= 3
        ? options.notes
          ? 360
          : 460
        : options.perPage === 4
          ? 340
          : 220
  return createPortal(
    <div className="sl-print-root" aria-hidden="true">
      {pages.map((page, i) => (
        <section
          key={i}
          className={'sl-print-page per-' + options.perPage + (options.notes ? ' with-notes' : '')}
          style={{ gridTemplateColumns: `repeat(${cols}, auto)` }}
        >
          {page.map((s) => (
            <figure key={s.id} className="sl-print-slide">
              <SceneView
                scene={buildScene(file, s, 'export', env)}
                scale={width / file.size.width}
                frame={finalFrame(s)}
              />
              {options.notes && (
                <figcaption>
                  <strong>Slide {file.slides.indexOf(s) + 1}</strong>
                  {s.notes ? <p>{s.notes}</p> : null}
                </figcaption>
              )}
            </figure>
          ))}
        </section>
      ))}
    </div>,
    document.body,
  )
}
