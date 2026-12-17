// Helpers for SlidesEditor tests built on dom.test-utils: decks with known objects, selecting through
// the shell's location event, and reading objects back from the session.
import { act } from 'react'
import { blankSlides } from '../model/defaults'
import { applyOps } from '../model/ops'
import type { Paragraph, Slide, SlideObject, SlidesFile } from '../model/v2'
import type { Location } from '../session/types'
import type { EditorHarness } from './dom.test-utils'
import { insertSlide } from './edits'
import { makeShape, makeTextBox } from './Insert'

/** A text box with the given text (one run per paragraph line). */
export function textBox(text: string | Paragraph[], over: Partial<SlideObject> = {}): SlideObject {
  const t = makeTextBox(blankSlides().size)
  const paragraphs =
    typeof text === 'string' ? text.split('\n').map((line) => ({ runs: [{ text: line }] })) : text
  return { ...t, ...over, text: { ...t.text!, paragraphs, ...over.text } }
}

export function shape(
  x: number,
  y: number,
  w = 200,
  h = 100,
  over: Partial<SlideObject> = {},
): SlideObject {
  return { ...makeShape('rect', blankSlides().size), x, y, w, h, ...over }
}

/** A deck of `n` slides; the first is blank-layout with the given objects. */
export function deckWith(objects: SlideObject[], n = 1, first: Partial<Slide> = {}): SlidesFile {
  let f = blankSlides()
  for (let i = 1; i < n; i++) f = applyOps(f, insertSlide(f, f.slides[i - 1].id).ops).root
  const s0: Slide = { ...f.slides[0], layout: 'layout-blank', objects, ...first }
  return { ...f, slides: [s0, ...f.slides.slice(1)] }
}

/** Select objects (and optionally go to a slide) the way the shell restores a location after undo. */
export function select(
  j: EditorHarness,
  objects: string[],
  slide = j.session.model.slides[0].id,
  layout?: string,
) {
  const detail: Location = { slide, selection: { objects, ...(layout ? { layout } : {}) } }
  act(() => {
    j.el.dispatchEvent(new CustomEvent('editor:location', { detail }))
  })
}

export function objectOf(j: EditorHarness, id: string, slideIndex = 0) {
  return j.session.model.slides[slideIndex].objects.find((o) => o.id === id)!
}

/** Run a command without waiting on timers (for tests that use fake timers). */
export function runNow(j: EditorHarness, id: string, arg?: string) {
  let ok: boolean | Promise<boolean> = false
  act(() => {
    ok = j.registry.run(id, arg)
  })
  return ok
}

export const stageLabel = (j: EditorHarness) => j.stage().getAttribute('aria-label') ?? ''
export const lastTx = (j: EditorHarness) => j.session.transactions[j.session.transactions.length - 1]
