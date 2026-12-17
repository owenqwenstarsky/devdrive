// Slide transitions: settings in the Motion panel, previews only when requested (or on slide advance
// while presenting), and reduced-motion handling.
import { Play } from 'lucide-react'
import { useEffect, useState, type CSSProperties } from 'react'
import { set, type Op } from '../model/ops'
import type { Slide, SlidesFile } from '../model/v2'
import { NumberField, Row, Section } from './controls'

export const transitionTypes = ['none', 'fade', 'slide', 'push', 'zoom'] as const
export type TransitionType = (typeof transitionTypes)[number]
export const transitionLabels: Record<TransitionType, string> = {
  none: 'None',
  fade: 'Fade',
  slide: 'Slide from right',
  push: 'Push',
  zoom: 'Zoom',
}

/** Whether the person asked the system to reduce motion. */
export function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  )
}

export function useReducedMotion() {
  const [reduce, setReduce] = useState(prefersReducedMotion)
  useEffect(() => {
    const m =
      typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined
    if (!m) return
    const on = () => setReduce(m.matches)
    m.addEventListener?.('change', on)
    return () => m.removeEventListener?.('change', on)
  }, [])
  return reduce
}

/** Class and timing for an incoming slide's transition (nothing under reduced motion). */
export function transitionStyle(
  t: Slide['transition'] | undefined,
  reduce: boolean,
): { className: string; style: CSSProperties } {
  if (!t || t.type === 'none' || reduce || !t.duration) return { className: '', style: {} }
  return { className: 'sl-tr sl-tr-' + t.type, style: { animationDuration: t.duration + 'ms' } }
}

export function transitionOps(
  file: SlidesFile,
  ids: string[],
  t: NonNullable<Slide['transition']>,
): Op[] {
  return file.slides
    .filter((s) => ids.includes(s.id) && JSON.stringify(s.transition ?? null) !== JSON.stringify(t))
    .map((s) => set(['slides', s.id, 'transition'], t))
}

export function TransitionSection({
  file,
  slides,
  readOnly,
  commit,
  onPreview,
  reduce,
}: {
  file: SlidesFile
  /** Selected slides (settings apply to all of them). */
  slides: Slide[]
  readOnly: boolean
  commit: (ops: Op[], label: string) => void
  onPreview: () => void
  reduce: boolean
}) {
  const first = slides[0]
  const t = first?.transition ?? { type: 'none' as const, duration: 0 }
  const ids = slides.map((s) => s.id)
  const change = (next: NonNullable<Slide['transition']>) =>
    commit(transitionOps(file, ids, next), 'Transition')
  return (
    <Section
      title={slides.length > 1 ? `Transition · ${slides.length} slides` : 'Transition'}
      actions={
        <button
          type="button"
          className="small"
          onClick={onPreview}
          disabled={t.type === 'none'}
          title="Preview on the slide"
        >
          <Play size={14} /> Preview
        </button>
      }
    >
      <Row label="Effect">
        <select
          value={t.type}
          disabled={readOnly}
          onChange={(e) => {
            const type = e.target.value as TransitionType
            change({ type, duration: type === 'none' ? 0 : t.duration || 500 })
          }}
        >
          {transitionTypes.map((x) => (
            <option key={x} value={x}>
              {transitionLabels[x]}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Duration">
        <NumberField
          label="Transition duration in seconds"
          value={t.duration / 1000}
          min={0}
          max={5}
          step={0.1}
          suffix="s"
          disabled={readOnly || t.type === 'none'}
          onCommit={(v) => change({ ...t, duration: Math.round(v * 1000) })}
        />
      </Row>
      <div className="sl-actions">
        <button
          type="button"
          className="small"
          disabled={readOnly}
          onClick={() =>
            commit(
              transitionOps(
                file,
                file.slides.map((s) => s.id),
                t,
              ),
              'Transition for all slides',
            )
          }
        >
          Apply to all slides
        </button>
      </div>
      {reduce && <small>Reduced motion is on: transitions play instantly on this device.</small>}
    </Section>
  )
}
