// Presentation state as pure data: which slides are presented, navigation through slides and
// animation steps, and the audience frame. Audience frames are built from scene data only, so they
// can never carry speaker notes or editing controls.
import type { Slide, SlidesFile } from '../model/v2'
import { buildScene, type Scene, type SceneEnv } from './scene'
import { frameAt, stepCount, type Frame } from './timeline'

export type PresentState = {
  /** Presented slide IDs (skipped slides removed), in deck order. */
  order: string[]
  index: number
  step: number
  /** Past the last slide: the audience sees an end screen. */
  ended: boolean
}

export type NavAction =
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'first' }
  | { type: 'last' }
  /** Jump to a deck slide number (1-based, as numbered in the filmstrip). */
  | { type: 'goto'; number: number }

export const presentedSlides = (file: SlidesFile) => file.slides.filter((s) => !s.skip)

/** Start presenting at `from` (or the first presented slide at or after it). Null when every slide is skipped. */
export function startPresenting(file: SlidesFile, from?: string): PresentState | null {
  const order = presentedSlides(file).map((s) => s.id)
  if (!order.length) return null
  let index = 0
  if (from) {
    const deck = file.slides.findIndex((s) => s.id === from)
    const after = file.slides.slice(Math.max(0, deck)).find((s) => !s.skip)
    index = after ? order.indexOf(after.id) : order.length - 1
  }
  return { order, index: Math.max(0, index), step: 0, ended: false }
}

const slideAt = (file: SlidesFile, s: PresentState): Slide | undefined =>
  file.slides.find((x) => x.id === s.order[s.index])

/** Keep the state valid after the deck changed (slides removed or skipped while presenting). */
export function reconcile(file: SlidesFile, s: PresentState): PresentState | null {
  const order = presentedSlides(file).map((x) => x.id)
  if (!order.length) return null
  const current = s.order[s.index]
  let index = order.indexOf(current)
  if (index < 0) {
    // The current slide went away: continue with the next surviving slide.
    const later = s.order.slice(s.index + 1).find((id) => order.includes(id))
    index = later ? order.indexOf(later) : order.length - 1
  }
  const slide = file.slides.find((x) => x.id === order[index])
  const step = Math.min(s.step, slide ? stepCount(slide) : 0)
  return { order, index, step, ended: s.ended }
}

/** Next state, or 'exit' when advancing past the end screen. */
export function navigate(file: SlidesFile, s: PresentState, a: NavAction): PresentState | 'exit' {
  const slide = slideAt(file, s)
  const steps = slide ? stepCount(slide) : 0
  switch (a.type) {
    case 'next':
      if (s.ended) return 'exit'
      if (s.step < steps) return { ...s, step: s.step + 1 }
      if (s.index < s.order.length - 1) return { ...s, index: s.index + 1, step: 0 }
      return { ...s, ended: true }
    case 'prev': {
      if (s.ended) return { ...s, ended: false }
      if (s.step > 0) return { ...s, step: s.step - 1 }
      if (s.index === 0) return s
      const prev = file.slides.find((x) => x.id === s.order[s.index - 1])
      return { ...s, index: s.index - 1, step: prev ? stepCount(prev) : 0 }
    }
    case 'first':
      return { ...s, index: 0, step: 0, ended: false }
    case 'last': {
      const last = file.slides.find((x) => x.id === s.order[s.order.length - 1])
      return { ...s, index: s.order.length - 1, step: last ? stepCount(last) : 0, ended: false }
    }
    case 'goto': {
      const n = Math.floor(a.number)
      if (n < 1 || n > file.slides.length) return s
      const target = file.slides.slice(n - 1).find((x) => !x.skip)
      const index = target ? s.order.indexOf(target.id) : -1
      return index < 0 ? s : { ...s, index, step: 0, ended: false }
    }
  }
}

/** What the audience sees. Built from scene data: no notes, no editing state. */
export type AudienceFrame = {
  slide: string
  /** Deck slide number (1-based). */
  number: number
  scene: Scene
  frame: Frame
  transition?: Slide['transition']
}

export function audienceFrame(
  file: SlidesFile,
  slideId: string,
  step: number,
  env: SceneEnv = {},
): AudienceFrame | null {
  const index = file.slides.findIndex((s) => s.id === slideId)
  const slide = file.slides[index]
  if (!slide) return null
  return {
    slide: slide.id,
    number: index + 1,
    scene: buildScene(file, slide, 'present', env),
    frame: frameAt(slide, step),
    ...(slide.transition ? { transition: slide.transition } : {}),
  }
}

/** The frame for the current presentation state. */
export const currentFrame = (file: SlidesFile, s: PresentState, env: SceneEnv = {}) =>
  audienceFrame(file, s.order[s.index], s.step, env)

/** The slide that follows (for the presenter's next-slide preview). */
export function nextPreview(file: SlidesFile, s: PresentState, env: SceneEnv = {}) {
  const slide = slideAt(file, s)
  if (slide && s.step < stepCount(slide)) return audienceFrame(file, slide.id, s.step + 1, env)
  const next = s.order[s.index + 1]
  return next ? audienceFrame(file, next, 0, env) : null
}

/** Format elapsed milliseconds as m:ss or h:mm:ss. */
export function clock(ms: number) {
  const t = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(t / 3600),
    m = Math.floor((t % 3600) / 60),
    sec = t % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h ? h + ':' + pad(m) + ':' + pad(sec) : m + ':' + pad(sec)
}
