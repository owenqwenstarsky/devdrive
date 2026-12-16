// Presenting: an audience surface rendered only from audience frames (scene data without notes or
// editing state), full screen with an in-page fallback, keyboard navigation (arrows, Space, Page keys,
// number + Enter), laser pointer, black/white screens, timers, rehearsal and an optional presenter
// window. A blocked window falls back to single-screen mode with a notes drawer; a closed window is
// detected and can be reopened. Transitions play on slide advance and respect reduced motion.
import { ChevronLeft, ChevronRight, Maximize, MonitorUp, NotebookText, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SlidesFile } from '../model/v2'
import type { Point } from './geometry'
import {
  clock,
  currentFrame,
  navigate,
  nextPreview,
  reconcile,
  startPresenting,
  type AudienceFrame,
  type NavAction,
  type PresentState,
} from './present'
import { useClientSize } from './measure'
import { PresenterView, type PresenterControls } from './PresenterView'
import type { SceneEnv } from './scene'
import { SceneView } from './SceneView'
import { transitionStyle, useReducedMotion } from './Transitions'

/**
 * What the audience sees. Takes only audience frames, so speaker notes and editing controls cannot
 * reach it; the blank screen and laser dot are the only additions.
 */
export function AudienceSurface({
  frame,
  from,
  scale,
  reduce,
  blank,
  laser,
}: {
  frame: AudienceFrame
  /** The previous slide's frame while a transition plays. */
  from?: AudienceFrame | null
  scale: number
  reduce: boolean
  blank?: 'black' | 'white' | null
  laser?: Point | null
}) {
  const t = from ? transitionStyle(frame.transition, reduce) : { className: '', style: {} }
  return (
    <div className="sl-audience" aria-live="polite" aria-label={'Slide ' + frame.number}>
      {from && t.className && (
        <div
          className={'sl-audience-layer sl-tr-from sl-tr-from-' + frame.transition?.type}
          style={t.style}
          key={'from-' + from.slide}
        >
          <SceneView scene={from.scene} scale={scale} frame={from.frame} animate={false} />
        </div>
      )}
      <div className={'sl-audience-layer ' + t.className} style={t.style} key={frame.slide}>
        <SceneView scene={frame.scene} scale={scale} frame={frame.frame} animate={!reduce}>
          {laser && <div className="sl-laser" style={{ left: laser.x, top: laser.y }} />}
        </SceneView>
      </div>
      {blank && (
        <div
          className={'sl-blank sl-blank-' + blank}
          aria-label={blank === 'black' ? 'Black screen' : 'White screen'}
        />
      )}
    </div>
  )
}

export type PresentResult = { slide: string; timings?: Record<string, number> }

export type PresentationProps = {
  file: SlidesFile
  env: SceneEnv
  /** Slide to start from (the first presented slide at or after it). */
  start?: string
  /** Try to open a separate presenter window. */
  presenterWindow?: boolean
  rehearse?: boolean
  /** Rehearsed milliseconds per slide to advance automatically. */
  autoAdvance?: Record<string, number>
  title: string
  onExit: (r: PresentResult) => void
  /** Window factory (tests); defaults to window.open. */
  openWindow?: (name: string, features: string) => Window | null
  notify?: (message: string) => void
}

/**
 * Ask for full screen. Resolves false when the browser lacks the API, refuses (no user gesture,
 * permission denied, iframe without allowfullscreen) or throws; never rejects.
 */
export async function enterFullscreen(el: Element): Promise<boolean> {
  try {
    if (typeof el.requestFullscreen !== 'function') return false
    await el.requestFullscreen()
    return true
  } catch {
    return false
  }
}

/** Leave full screen if this document is in it; never throws or rejects. */
export function leaveFullscreen() {
  try {
    if (typeof document === 'undefined' || !document.fullscreenElement) return
    void Promise.resolve(document.exitFullscreen?.()).catch(() => {})
  } catch {
    // Already out of full screen.
  }
}

/** The layout viewport without scrollbars, before the presentation box is measured. */
function viewportSize() {
  const d = typeof document !== 'undefined' ? document.documentElement : null
  const w = typeof window !== 'undefined' ? window : null
  return {
    width: d?.clientWidth || w?.innerWidth || 1280,
    height: d?.clientHeight || w?.innerHeight || 720,
  }
}

function copyStyles(from: Document, to: Document) {
  from
    .querySelectorAll('link[rel="stylesheet"], style')
    .forEach((n) => to.head.appendChild(n.cloneNode(true)))
}

export function Presentation(props: PresentationProps) {
  const { file, env, notify } = props
  const [state, setState] = useState<PresentState | null>(() => startPresenting(file, props.start))
  const [blank, setBlank] = useState<'black' | 'white' | null>(null)
  const [laser, setLaser] = useState(false)
  const [laserAt, setLaserAt] = useState<Point | null>(null)
  const [digits, setDigits] = useState('')
  const [notesOpen, setNotesOpen] = useState(false)
  const [popup, setPopup] = useState<{ win: Window; root: HTMLElement } | null>(null)
  const [windowNote, setWindowNote] = useState<string | null>(null)
  const [fullscreenNote, setFullscreenNote] = useState(false)
  const [controls, setControls] = useState(true)
  // The audience slide fits the presentation's client box, which excludes scrollbars (the window's
  // innerWidth/innerHeight include them, so a slide sized from those could overflow).
  const [measureRoot, measured] = useClientSize<HTMLDivElement>()
  const [now, setNow] = useState(() => Date.now())
  const [timer, setTimer] = useState({ start: Date.now(), pausedAt: 0 as number, pausedTotal: 0 })
  const [slideStart, setSlideStart] = useState(() => Date.now())
  const [from, setFrom] = useState<AudienceFrame | null>(null)
  const timings = useRef<Record<string, number>>({})
  const root = useRef<HTMLDivElement | null>(null)
  const setRoot = useCallback(
    (el: HTMLDivElement | null) => {
      root.current = el
      measureRoot(el)
    },
    [measureRoot],
  )
  const exiting = useRef(false)
  const enteredFullscreen = useRef(false)
  const reduce = useReducedMotion()

  // Keep the state valid if the deck changes while presenting (live edits).
  useEffect(() => {
    setState((s) => (s ? reconcile(file, s) : s))
  }, [file])

  const frame = state ? currentFrame(file, state, env) : null
  const next = state ? nextPreview(file, state, env) : null
  const slideId = state?.order[state.index]
  const notes = file.slides.find((s) => s.id === slideId)?.notes ?? ''

  const exit = useCallback(() => {
    if (exiting.current) return
    exiting.current = true
    if (slideId && props.rehearse)
      timings.current[slideId] = (timings.current[slideId] ?? 0) + (Date.now() - slideStart)
    popup?.win.close()
    leaveFullscreen()
    props.onExit({
      slide: slideId ?? props.start ?? file.slides[0].id,
      ...(props.rehearse ? { timings: { ...timings.current } } : {}),
    })
  }, [popup, slideId, slideStart, props, file.slides])
  // The fullscreenchange listener lives for the whole presentation; it must end with the current
  // slide and timings, not the ones from when presenting started.
  const exitRef = useRef(exit)
  useLayoutEffect(() => {
    exitRef.current = exit
  }, [exit])

  const go = useCallback(
    (a: NavAction) => {
      if (!state) return
      const r = navigate(file, state, a)
      if (r === 'exit') {
        exit()
        return
      }
      if (r.index !== state.index) {
        const old = currentFrame(file, state, env)
        setFrom(r.index === state.index + 1 && a.type === 'next' ? old : null)
        const leaving = state.order[state.index]
        if (props.rehearse && leaving)
          timings.current[leaving] = (timings.current[leaving] ?? 0) + (Date.now() - slideStart)
        setSlideStart(Date.now())
      }
      setState(r)
      setBlank(null)
    },
    [state, file, env, exit, props.rehearse, slideStart],
  )

  // Clear the outgoing layer once the transition finishes.
  useEffect(() => {
    if (!from || !frame?.transition) return
    const t = setTimeout(() => setFrom(null), frame.transition.duration + 50)
    return () => clearTimeout(t)
  }, [from, frame?.transition])

  // Ticking clock for timers.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [])

  // Automatic advance with rehearsed timings.
  useEffect(() => {
    if (!state || !slideId || state.ended) return
    const ms = props.autoAdvance?.[slideId]
    if (!ms) return
    const t = setTimeout(() => {
      setState((s) => {
        if (!s) return s
        if (s.index < s.order.length - 1) return { ...s, index: s.index + 1, step: 0 }
        return { ...s, ended: true }
      })
      setSlideStart(Date.now())
    }, ms)
    return () => clearTimeout(t)
  }, [slideId, state?.ended, props.autoAdvance, state])

  // Full screen, with an in-page fallback when the browser refuses.
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    // Requested during the click that started presenting; refusal keeps presenting in the window.
    void enterFullscreen(el).then((ok) => {
      if (ok) enteredFullscreen.current = true
      else setFullscreenNote(true)
    })
    const onChange = () => {
      if (enteredFullscreen.current && !document.fullscreenElement) exitRef.current()
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  const openPresenter = useCallback(() => {
    const open =
      props.openWindow ?? ((name: string, features: string) => window.open('', name, features))
    let win: Window | null = null
    try {
      win = open('devdrive-presenter', 'popup,width=1180,height=760')
    } catch {
      win = null
    }
    if (!win) {
      setWindowNote('The presenter window was blocked. Notes are available on this screen: press S.')
      notify?.('Presenter window blocked. Press S to show notes on this screen.')
      return
    }
    const doc = win.document
    doc.title = 'Presenter view · ' + props.title
    copyStyles(document, doc)
    doc.body.className = 'sl-presenter-doc'
    doc.body.replaceChildren()
    const container = doc.createElement('div')
    doc.body.appendChild(container)
    setPopup({ win, root: container })
    setWindowNote(null)
  }, [props.openWindow, props.title, notify])

  useEffect(() => {
    if (props.presenterWindow) openPresenter()
  }, [])

  // Detect the presenter window closing (or disconnecting).
  useEffect(() => {
    if (!popup) return
    const check = setInterval(() => {
      if (popup.win.closed && !exiting.current) {
        setPopup(null)
        setWindowNote('Presenter view closed. Press S for notes on this screen, or reopen it.')
      }
    }, 800)
    return () => clearInterval(check)
  }, [popup])

  // Keyboard, in this window and the presenter window.
  const onKey = useCallback(
    (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const k = e.key
      let handled = true
      if (/^[0-9]$/.test(k)) setDigits((d) => (d + k).slice(-4))
      else if (k === 'Enter' && digits) {
        go({ type: 'goto', number: Number(digits) })
        setDigits('')
      } else if (k === 'Escape') {
        if (digits) setDigits('')
        else exit()
      } else if (blank && k !== 'b' && k !== 'B' && k !== 'w' && k !== 'W' && k !== '.' && k !== ',')
        setBlank(null)
      else if (
        k === 'ArrowRight' ||
        k === 'ArrowDown' ||
        k === ' ' ||
        k === 'PageDown' ||
        k === 'Enter' ||
        k === 'n' ||
        k === 'N'
      )
        go({ type: 'next' })
      else if (
        k === 'ArrowLeft' ||
        k === 'ArrowUp' ||
        k === 'PageUp' ||
        k === 'Backspace' ||
        k === 'p' ||
        k === 'P'
      )
        go({ type: 'prev' })
      else if (k === 'Home') go({ type: 'first' })
      else if (k === 'End') go({ type: 'last' })
      else if (k === 'b' || k === 'B' || k === '.') setBlank((b) => (b === 'black' ? null : 'black'))
      else if (k === 'w' || k === 'W' || k === ',') setBlank((b) => (b === 'white' ? null : 'white'))
      else if (k === 'l' || k === 'L') setLaser((v) => !v)
      else if ((k === 's' || k === 'S') && !popup) setNotesOpen((v) => !v)
      else handled = false
      if (handled) {
        e.preventDefault()
        e.stopPropagation()
      }
    },
    [digits, go, exit, blank, popup],
  )
  useEffect(() => {
    window.addEventListener('keydown', onKey, true)
    const w = popup?.win
    w?.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      w?.removeEventListener('keydown', onKey, true)
    }
  }, [onKey, popup])

  // Auto-hide the on-screen controls.
  useEffect(() => {
    if (!controls) return
    const t = setTimeout(() => setControls(false), 2500)
    return () => clearTimeout(t)
  }, [controls, now])

  useEffect(() => {
    if (!state) {
      notify?.('Every slide is skipped. Unskip a slide to present.')
      props.onExit({ slide: props.start ?? file.slides[0].id })
    }
  }, [])

  const size = measured?.width && measured.height ? measured : viewportSize()
  const scale = useMemo(
    () => (frame ? Math.min(size.width / frame.scene.width, size.height / frame.scene.height) : 1),
    [size.width, size.height, frame],
  )
  if (!state || !frame) return null

  const elapsed = (timer.pausedAt || now) - timer.start - timer.pausedTotal
  const pc: PresenterControls = {
    nav: go,
    blank,
    setBlank,
    laser,
    setLaser,
    pointAt: setLaserAt,
    exit,
  }
  const position = state.index + 1

  const overlay = (
    <div
      ref={setRoot}
      className={'sl-present' + (controls ? ' show-controls' : '') + (laser ? ' is-laser' : '')}
      role="dialog"
      aria-modal="true"
      aria-label={'Presenting ' + props.title}
      onPointerMove={(e) => {
        setControls(true)
        if (laser) {
          const stage = (
            e.currentTarget.querySelector('.sl-audience .sl-scene-box') as HTMLElement | null
          )?.getBoundingClientRect()
          if (stage)
            setLaserAt({ x: (e.clientX - stage.left) / scale, y: (e.clientY - stage.top) / scale })
        }
      }}
      onClick={(e) => {
        if ((e.target as Element).closest('button, input, form, .sl-present-notes')) return
        go({ type: 'next' })
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        go({ type: 'prev' })
      }}
    >
      <div className="sl-present-stage">
        {state.ended ? (
          <div className="sl-present-end">
            <p>End of presentation. Click or press any arrow key to exit.</p>
          </div>
        ) : (
          <AudienceSurface
            frame={frame}
            from={from}
            scale={scale}
            reduce={reduce}
            blank={blank}
            laser={laser ? laserAt : null}
          />
        )}
      </div>
      <div className="sl-present-controls" role="toolbar" aria-label="Presentation controls">
        <button
          type="button"
          className="flat icon"
          aria-label="Previous slide"
          onClick={() => go({ type: 'prev' })}
        >
          <ChevronLeft size={18} />
        </button>
        <span>
          {position} / {state.order.length}
        </span>
        <button
          type="button"
          className="flat icon"
          aria-label="Next slide"
          onClick={() => go({ type: 'next' })}
        >
          <ChevronRight size={18} />
        </button>
        {!popup && (
          <button
            type="button"
            className="flat"
            aria-pressed={notesOpen}
            onClick={() => setNotesOpen(!notesOpen)}
            title="Speaker notes on this screen (S)"
          >
            <NotebookText size={16} /> Notes
          </button>
        )}
        {!popup && (
          <button
            type="button"
            className="flat"
            onClick={openPresenter}
            title="Open presenter view in a new window"
          >
            <MonitorUp size={16} /> Presenter view
          </button>
        )}
        {fullscreenNote && (
          <button
            type="button"
            className="flat"
            onClick={() => {
              if (!root.current) return
              void enterFullscreen(root.current).then((ok) => {
                if (!ok) return notify?.('Full screen isn’t available here. Presenting in this window.')
                enteredFullscreen.current = true
                setFullscreenNote(false)
              })
            }}
          >
            <Maximize size={16} /> Full screen
          </button>
        )}
        {(props.rehearse || digits) && (
          <span className="sl-present-time">
            {digits ? 'Go to ' + digits : clock(now - slideStart) + ' · ' + clock(elapsed)}
          </span>
        )}
        <button type="button" className="flat" onClick={exit}>
          <X size={16} /> Exit
        </button>
      </div>
      {(windowNote || fullscreenNote) && (
        <div className="sl-present-note" role="status">
          {windowNote ??
            'Full screen isn’t available here. Use your browser’s full-screen command or the Full screen button.'}
        </div>
      )}
      {props.rehearse && (
        <div className="sl-rehearse" role="status" aria-label="Rehearsal timer">
          <strong>Rehearsing</strong> {clock(now - slideStart)} on this slide · {clock(elapsed)} total
        </div>
      )}
      {notesOpen && !popup && (
        <aside className="sl-present-notes" aria-label="Speaker notes (visible on this screen)">
          <header>
            <strong>Speaker notes · visible on this screen</strong>
            <button
              type="button"
              className="flat icon"
              aria-label="Hide notes"
              onClick={() => setNotesOpen(false)}
            >
              <X size={14} />
            </button>
          </header>
          <p>{notes || 'No notes for this slide.'}</p>
        </aside>
      )}
    </div>
  )

  return (
    <>
      {createPortal(overlay, document.body)}
      {popup &&
        createPortal(
          <PresenterView
            current={frame}
            next={next}
            notes={notes}
            position={position}
            total={state.order.length}
            elapsed={elapsed}
            slideElapsed={now - slideStart}
            paused={!!timer.pausedAt}
            onPause={() =>
              setTimer((t) =>
                t.pausedAt
                  ? { ...t, pausedAt: 0, pausedTotal: t.pausedTotal + (Date.now() - t.pausedAt) }
                  : { ...t, pausedAt: Date.now() },
              )
            }
            onReset={() => setTimer({ start: Date.now(), pausedAt: 0, pausedTotal: 0 })}
            controls={pc}
            laserAt={laserAt}
            ended={state.ended}
          />,
          popup.root,
        )}
    </>
  )
}
