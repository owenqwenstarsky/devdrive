// The presenter's private view (separate window, or a drawer in single-screen mode): current and next
// slides, speaker notes, timers and controls. Never shown to the audience.
import {
  ChevronLeft,
  ChevronRight,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Square,
  SquareDashed,
  Target,
  X,
} from 'lucide-react'
import { useState, type PointerEvent } from 'react'
import type { Point } from './geometry'
import { useClientSize, type ClientSize } from './measure'
import { clock, type AudienceFrame, type NavAction } from './present'
import { SceneView } from './SceneView'

export type PresenterControls = {
  nav: (a: NavAction) => void
  blank: 'black' | 'white' | null
  setBlank: (b: 'black' | 'white' | null) => void
  laser: boolean
  setLaser: (on: boolean) => void
  /** Laser position in logical slide coordinates (null hides it). */
  pointAt: (p: Point | null) => void
  exit: () => void
}

/**
 * Width (in pixels) of a slide preview fitted inside `box`. Falls back to `fallback` until the box is
 * measured (or when it has no size, as in a hidden window). `box.height` 0 means width only.
 */
export function previewWidth(
  box: ClientSize | null,
  aspect: number,
  fallback: number,
  fitHeight = true,
): number {
  if (!box?.width) return fallback
  const byHeight = fitHeight && box.height > 0 ? box.height * aspect : Infinity
  return Math.max(1, Math.floor(Math.min(box.width, byHeight)))
}

export function PresenterView({
  current,
  next,
  notes,
  position,
  total,
  elapsed,
  slideElapsed,
  paused,
  onPause,
  onReset,
  controls,
  laserAt,
  ended,
}: {
  current: AudienceFrame
  next: AudienceFrame | null
  notes: string
  position: number
  total: number
  elapsed: number
  slideElapsed: number
  paused: boolean
  onPause: () => void
  onReset: () => void
  controls: PresenterControls
  laserAt: Point | null
  ended: boolean
}) {
  const [notesSize, setNotesSize] = useState(20)
  const [jump, setJump] = useState('')
  // The previews fit the space they get, so a narrow presenter window never clips them.
  const [measureFrame, frameBox] = useClientSize<HTMLDivElement>()
  const [measureNext, nextBox] = useClientSize<HTMLDivElement>()
  const aspect = current.scene.width / current.scene.height
  const scale = previewWidth(frameBox, aspect, 720) / current.scene.width
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!controls.laser) return
    // Measure the slide, not the frame: the frame fills its column and centers the slide, so its
    // corner is offset from the slide's by the centering margins.
    const slide = e.currentTarget.querySelector('.sl-scene-box') ?? e.currentTarget
    const r = slide.getBoundingClientRect()
    controls.pointAt({ x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale })
  }
  return (
    <div className="sl-presenter" role="application" aria-label="Presenter view">
      <header className="sl-presenter-bar">
        <strong>
          Slide {current.number} · {position} of {total}
          {ended ? ' · end of presentation' : ''}
        </strong>
        <span className="sl-presenter-timer" aria-live="off">
          <span title="Total time">{clock(elapsed)}</span>
          <small title="Time on this slide">{clock(slideElapsed)}</small>
          <button
            type="button"
            className="flat icon"
            aria-label={paused ? 'Resume timer' : 'Pause timer'}
            onClick={onPause}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
          </button>
          <button type="button" className="flat icon" aria-label="Reset timer" onClick={onReset}>
            <RotateCcw size={14} />
          </button>
        </span>
        <button type="button" className="small danger" onClick={controls.exit}>
          <X size={14} /> End
        </button>
      </header>
      <div className="sl-presenter-main">
        <section aria-label="Current slide" className="sl-presenter-current">
          <div
            ref={measureFrame}
            className="sl-presenter-frame"
            onPointerMove={move}
            onPointerLeave={() => controls.pointAt(null)}
          >
            <SceneView scene={current.scene} scale={scale} frame={current.frame}>
              {laserAt && controls.laser && (
                <div className="sl-laser" style={{ left: laserAt.x, top: laserAt.y }} />
              )}
            </SceneView>
          </div>
          <div className="sl-presenter-nav" role="toolbar" aria-label="Presentation controls">
            <button type="button" onClick={() => controls.nav({ type: 'prev' })} aria-label="Previous">
              <ChevronLeft size={16} /> Previous
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => controls.nav({ type: 'next' })}
              aria-label="Next"
            >
              Next <ChevronRight size={16} />
            </button>
            <button
              type="button"
              aria-pressed={controls.blank === 'black'}
              onClick={() => controls.setBlank(controls.blank === 'black' ? null : 'black')}
              title="Black screen (B)"
            >
              <Square size={14} /> Black
            </button>
            <button
              type="button"
              aria-pressed={controls.blank === 'white'}
              onClick={() => controls.setBlank(controls.blank === 'white' ? null : 'white')}
              title="White screen (W)"
            >
              <SquareDashed size={14} /> White
            </button>
            <button
              type="button"
              aria-pressed={controls.laser}
              onClick={() => controls.setLaser(!controls.laser)}
              title="Laser pointer (L)"
            >
              <Target size={14} /> Laser
            </button>
            <form
              className="sl-jump"
              onSubmit={(e) => {
                e.preventDefault()
                const n = Number(jump)
                if (n) controls.nav({ type: 'goto', number: n })
                setJump('')
              }}
            >
              <input
                type="text"
                inputMode="numeric"
                aria-label="Go to slide number"
                placeholder="Go to…"
                value={jump}
                onChange={(e) => setJump(e.target.value.replace(/\D/g, ''))}
              />
            </form>
          </div>
        </section>
        <aside className="sl-presenter-side">
          <section aria-label="Next" className="sl-presenter-next">
            <h3>Next</h3>
            <div ref={measureNext} className="sl-presenter-next-frame">
              {next ? (
                <SceneView
                  scene={next.scene}
                  scale={
                    previewWidth(nextBox, next.scene.width / next.scene.height, 300, false) /
                    next.scene.width
                  }
                  frame={next.frame}
                />
              ) : (
                <p className="sl-empty-note">End of presentation</p>
              )}
            </div>
          </section>
          <section aria-label="Speaker notes" className="sl-presenter-notes">
            <h3>
              Notes
              <span>
                <button
                  type="button"
                  className="flat icon"
                  aria-label="Smaller notes text"
                  onClick={() => setNotesSize(Math.max(12, notesSize - 2))}
                >
                  <Minus size={14} />
                </button>
                <button
                  type="button"
                  className="flat icon"
                  aria-label="Larger notes text"
                  onClick={() => setNotesSize(Math.min(48, notesSize + 2))}
                >
                  <Plus size={14} />
                </button>
              </span>
            </h3>
            <div className="sl-presenter-notes-text" style={{ fontSize: notesSize }}>
              {notes || <span className="sl-empty-note">No notes for this slide.</span>}
            </div>
          </section>
        </aside>
      </div>
    </div>
  )
}
