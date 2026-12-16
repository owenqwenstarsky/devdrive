// Object animations: an ordered list per slide (entrance, emphasis, exit), click/with/after triggers,
// delay and duration, reordering, and an on-request preview that steps through the timeline.
import { ArrowDown, ArrowUp, Play, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Op } from '../model/ops'
import type { Animation, Slide, SlidesFile } from '../model/v2'
import { addAnimation, moveAnimation, removeAnimation, updateAnimation } from './edits'
import { NumberField, Row, Section } from './controls'
import { buildScene, objectLabel, type SceneEnv } from './scene'
import { SceneView } from './SceneView'
import { frameAt, schedule, stepCount } from './timeline'

const effects: Record<Animation['kind'], Animation['effect'][]> = {
  entrance: ['appear', 'fade', 'fly', 'zoom', 'wipe'],
  emphasis: ['pulse', 'spin'],
  exit: ['fade', 'fly', 'zoom', 'wipe', 'appear'],
}
const effectLabel: Record<Animation['effect'], string> = {
  appear: 'Appear',
  fade: 'Fade',
  fly: 'Fly in',
  zoom: 'Zoom',
  spin: 'Spin',
  pulse: 'Pulse',
  wipe: 'Wipe',
}
const triggerLabel: Record<Animation['trigger'], string> = {
  click: 'On click',
  with: 'With previous',
  after: 'After previous',
}
const kindLabel: Record<Animation['kind'], string> = {
  entrance: 'Entrance',
  emphasis: 'Emphasis',
  exit: 'Exit',
}

export function AnimationsSection({
  slide,
  selection,
  readOnly,
  commit,
  onPreview,
}: {
  slide: Slide
  selection: string[]
  readOnly: boolean
  commit: (ops: Op[], label: string, group?: string) => void
  onPreview: () => void
}) {
  const [kind, setKind] = useState<Animation['kind']>('entrance')
  const [effect, setEffect] = useState<Animation['effect']>('fade')
  const target = slide.objects.find((o) => selection.includes(o.id))
  const timed = schedule(slide).items
  const steps = stepCount(slide)
  return (
    <Section
      title="Animations"
      actions={
        <button type="button" className="small" onClick={onPreview} disabled={!slide.animations.length}>
          <Play size={14} /> Play
        </button>
      }
    >
      {!readOnly && (
        <div className="sl-anim-add">
          <select
            aria-label="Animation type"
            value={kind}
            onChange={(e) => {
              const k = e.target.value as Animation['kind']
              setKind(k)
              setEffect(effects[k][k === 'emphasis' ? 0 : 1])
            }}
          >
            {(['entrance', 'emphasis', 'exit'] as const).map((k) => (
              <option key={k} value={k}>
                {kindLabel[k]}
              </option>
            ))}
          </select>
          <select
            aria-label="Effect"
            value={effect}
            onChange={(e) => setEffect(e.target.value as Animation['effect'])}
          >
            {effects[kind].map((x) => (
              <option key={x} value={x}>
                {effectLabel[x]}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="small"
            disabled={!target}
            title={target ? 'Animate ' + objectLabel(target) : 'Select an object on the slide first'}
            onClick={() => {
              if (!target) return
              const { ops } = addAnimation(slide, {
                object: target.id,
                kind,
                effect,
                trigger: 'click',
                delay: 0,
                duration: effect === 'appear' ? 0 : 500,
                ...(effect === 'fly' || effect === 'wipe' ? { direction: 'left' as const } : {}),
              })
              commit(ops, 'Add animation')
            }}
          >
            <Plus size={14} /> Add
          </button>
        </div>
      )}
      {!slide.animations.length ? (
        <p className="sl-empty-note">
          {target ? 'Choose an effect and select Add.' : 'Select an object to animate it.'}
        </p>
      ) : (
        <ol className="sl-anim-list">
          {slide.animations.map((a, i) => {
            const o = slide.objects.find((x) => x.id === a.object)
            const t = timed.find((x) => x.id === a.id)
            return (
              <li key={a.id} className={o && selection.includes(o.id) ? 'is-selected' : ''}>
                <div className="sl-anim-head">
                  <span className="sl-anim-step" title="Click step">
                    {t ? t.group : '–'}
                  </span>
                  <span className="sl-anim-name">
                    {kindLabel[a.kind]} · {effectLabel[a.effect]}
                    <small>{o ? objectLabel(o) : 'Missing object'}</small>
                  </span>
                  {!readOnly && (
                    <span className="sl-anim-tools">
                      <button
                        type="button"
                        className="flat icon"
                        aria-label="Move earlier"
                        disabled={i === 0}
                        onClick={() => commit(moveAnimation(slide, a.id, -1), 'Reorder animation')}
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="flat icon"
                        aria-label="Move later"
                        disabled={i === slide.animations.length - 1}
                        onClick={() => commit(moveAnimation(slide, a.id, 1), 'Reorder animation')}
                      >
                        <ArrowDown size={14} />
                      </button>
                      <button
                        type="button"
                        className="flat icon"
                        aria-label="Remove animation"
                        onClick={() => commit(removeAnimation(slide, a.id), 'Remove animation')}
                      >
                        <Trash2 size={14} />
                      </button>
                    </span>
                  )}
                </div>
                <div className="sl-anim-fields">
                  <Row label="Start">
                    <select
                      value={a.trigger}
                      disabled={readOnly}
                      onChange={(e) =>
                        commit(
                          updateAnimation(slide, a.id, {
                            trigger: e.target.value as Animation['trigger'],
                          }),
                          'Animation start',
                        )
                      }
                    >
                      {(['click', 'with', 'after'] as const).map((x) => (
                        <option key={x} value={x}>
                          {triggerLabel[x]}
                        </option>
                      ))}
                    </select>
                  </Row>
                  <Row label="Effect">
                    <select
                      value={a.effect}
                      disabled={readOnly}
                      onChange={(e) =>
                        commit(
                          updateAnimation(slide, a.id, {
                            effect: e.target.value as Animation['effect'],
                          }),
                          'Animation effect',
                        )
                      }
                    >
                      {effects[a.kind].map((x) => (
                        <option key={x} value={x}>
                          {effectLabel[x]}
                        </option>
                      ))}
                    </select>
                  </Row>
                  {(a.effect === 'fly' || a.effect === 'wipe') && (
                    <Row label="From">
                      <select
                        value={a.direction ?? 'left'}
                        disabled={readOnly}
                        onChange={(e) =>
                          commit(
                            updateAnimation(slide, a.id, {
                              direction: e.target.value as Animation['direction'],
                            }),
                            'Animation direction',
                          )
                        }
                      >
                        {(['left', 'right', 'up', 'down'] as const).map((x) => (
                          <option key={x} value={x}>
                            {x[0].toUpperCase() + x.slice(1)}
                          </option>
                        ))}
                      </select>
                    </Row>
                  )}
                  <Row label="Delay">
                    <NumberField
                      label="Delay in seconds"
                      value={a.delay / 1000}
                      min={0}
                      max={60}
                      step={0.1}
                      suffix="s"
                      disabled={readOnly}
                      onCommit={(v) =>
                        commit(
                          updateAnimation(slide, a.id, { delay: Math.round(v * 1000) }),
                          'Animation delay',
                        )
                      }
                    />
                  </Row>
                  <Row label="Duration">
                    <NumberField
                      label="Duration in seconds"
                      value={a.duration / 1000}
                      min={0}
                      max={60}
                      step={0.1}
                      suffix="s"
                      disabled={readOnly}
                      onCommit={(v) =>
                        commit(
                          updateAnimation(slide, a.id, { duration: Math.round(v * 1000) }),
                          'Animation duration',
                        )
                      }
                    />
                  </Row>
                </div>
              </li>
            )
          })}
        </ol>
      )}
      {steps > 0 && (
        <small>
          {steps} click{steps === 1 ? '' : 's'} on this slide before advancing.
        </small>
      )}
    </Section>
  )
}

/**
 * Plays a slide's animation steps over the stage, on request. Under reduced motion each step is
 * shown in its settled state.
 */
export function MotionPreview({
  file,
  slide,
  env,
  scale,
  reduce,
  onDone,
}: {
  file: SlidesFile
  slide: Slide
  env: SceneEnv
  scale: number
  reduce: boolean
  onDone: () => void
}) {
  const [step, setStep] = useState(0)
  const steps = stepCount(slide)
  const frame = frameAt(slide, step)
  useEffect(() => {
    const wait = (reduce ? 0 : frame.length) + 700
    const t = setTimeout(() => (step < steps ? setStep(step + 1) : onDone()), wait)
    return () => clearTimeout(t)
  }, [step, steps, frame.length, reduce, onDone])
  return (
    <div className="sl-motion-preview" onPointerDown={onDone} role="presentation">
      <SceneView
        scene={buildScene(file, slide, 'present', env)}
        scale={scale}
        frame={frame}
        animate={!reduce}
        key={step}
      />
      <button type="button" className="small sl-motion-stop" onClick={onDone}>
        <X size={14} /> Stop preview · step {step} of {steps}
      </button>
    </div>
  )
}
