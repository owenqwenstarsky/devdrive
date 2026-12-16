// Deterministic animation timeline. A pure function of the slide and a step index: which objects are
// visible and which effects play, with start times relative to the step. Step 0 is the slide as it
// first appears (including animations that start automatically); each click-triggered animation
// begins the next step. The final state (all steps complete) is what print and export show.
import type { Animation, Slide } from '../model/v2'

export type AnimState = 'hidden' | 'visible' | 'entering' | 'exiting' | 'emphasis' | 'gone'
export type ObjectFrame = {
  state: AnimState
  /** The effect playing in this step, with timing relative to the step start (ms). */
  effect?: Animation['effect']
  direction?: Animation['direction']
  start?: number
  duration?: number
}
export type Frame = { step: number; steps: number; objects: Record<string, ObjectFrame>; length: number }

export type TimedAnimation = Animation & { group: number; start: number; end: number }

/**
 * Animations grouped into steps with start/end times inside their step. "With previous" starts when
 * the previous animation was triggered; "after previous" starts when everything before it in the
 * step has finished. Delays add to either. Animations of missing objects are ignored.
 */
export function schedule(slide: Slide): { steps: number; items: TimedAnimation[] } {
  const present = new Set(slide.objects.map((o) => o.id))
  const items: TimedAnimation[] = []
  let group = 0,
    prevBase = 0,
    groupEnd = 0
  for (const a of slide.animations) {
    if (!present.has(a.object)) continue
    let base: number
    if (a.trigger === 'click') {
      group += 1
      base = 0
      groupEnd = 0
    } else if (a.trigger === 'with') base = prevBase
    else base = groupEnd
    const start = base + a.delay
    const end = start + a.duration
    items.push({ ...a, group, start, end })
    prevBase = base
    groupEnd = Math.max(groupEnd, end)
  }
  return { steps: group, items }
}

/** Number of click steps on a slide (0 when nothing waits for a click). */
export const stepCount = (slide: Slide) => schedule(slide).steps

/**
 * The frame shown at `step` (0…steps). Objects whose first effect is an entrance start hidden;
 * completed exits leave objects gone. Effects in the current step carry their timing.
 */
export function frameAt(slide: Slide, step: number): Frame {
  const { steps, items } = schedule(slide)
  const s = Math.max(0, Math.min(steps, Math.floor(step)))
  const objects: Record<string, ObjectFrame> = {}
  for (const o of slide.objects) {
    const first = items.find((i) => i.object === o.id)
    objects[o.id] = { state: first?.kind === 'entrance' ? 'hidden' : 'visible' }
  }
  let length = 0
  for (const a of items) {
    if (a.group > s) break
    const current = a.group === s
    if (current) length = Math.max(length, a.end)
    const timing = current
      ? { effect: a.effect, direction: a.direction, start: a.start, duration: a.duration }
      : {}
    if (a.kind === 'entrance') objects[a.object] = { state: current ? 'entering' : 'visible', ...timing }
    else if (a.kind === 'exit') objects[a.object] = { state: current ? 'exiting' : 'gone', ...timing }
    else objects[a.object] = { state: current ? 'emphasis' : 'visible', ...timing }
  }
  return { step: s, steps, objects, length }
}

/** The settled state after every animation (for print, thumbnails of the final build and export). */
export function finalFrame(slide: Slide): Frame {
  const f = frameAt(slide, Number.MAX_SAFE_INTEGER)
  const objects: Record<string, ObjectFrame> = {}
  for (const [id, o] of Object.entries(f.objects))
    objects[id] = {
      state:
        o.state === 'entering' || o.state === 'emphasis'
          ? 'visible'
          : o.state === 'exiting'
            ? 'gone'
            : o.state,
    }
  return { ...f, objects, length: 0 }
}

/** Whether an object is drawn in a frame. */
export const visibleIn = (f: Frame | undefined, id: string) => {
  const s = f?.objects[id]?.state
  return s !== 'hidden' && s !== 'gone'
}
