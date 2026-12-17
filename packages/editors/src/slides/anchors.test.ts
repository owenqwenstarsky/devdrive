// Comment anchors on slides: capturing the selection, resolving labels for live and deleted targets,
// and badge counts per slide and object.
import { describe, expect, test } from 'vitest'
import type { Slide, SlideObject, SlidesFile } from '../model/v2'
import { blankSlides } from '../model/defaults'
import type { CommentTarget } from '../session/types'
import { badgeCounts, captureTarget, resolveTarget } from './anchors'

const text = (id: string, t: string, extra: Partial<SlideObject> = {}): SlideObject => ({
  id,
  type: 'text',
  x: 0,
  y: 0,
  w: 10,
  h: 10,
  rotation: 0,
  text: { paragraphs: [{ runs: [{ text: t }] }], autoHeight: false, valign: 'top' },
  ...extra,
})
const slide = (id: string, objects: SlideObject[]): Slide => ({ id, objects, notes: '', animations: [] })
function deck(): SlidesFile {
  return {
    ...blankSlides(),
    slides: [
      slide('s1', [
        text('title', 'Plan', { placeholder: 'title' }),
        text('long', '  ' + 'x'.repeat(250) + '  '),
      ]),
      slide('s2', [{ id: 'shape', type: 'shape', x: 0, y: 0, w: 1, h: 1, rotation: 0 }]),
    ],
  }
}
const t = (over: Partial<Extract<CommentTarget, { kind: 'slides' }>>): CommentTarget => ({
  v: 1,
  kind: 'slides',
  slide: 's1',
  ...over,
})

describe('captureTarget', () => {
  test('captures the slide and the first selected object with a trimmed quote', () => {
    const f = deck()
    expect(captureTarget(f, 'nope', [])).toBeNull()
    expect(captureTarget(f, undefined, [])).toBeNull()
    expect(captureTarget(f, 's1', [])).toEqual({ v: 1, kind: 'slides', slide: 's1' })
    expect(captureTarget(f, 's1', ['long', 'title'])).toEqual({
      v: 1,
      kind: 'slides',
      slide: 's1',
      object: 'title',
      quote: 'Plan',
    })
    expect(captureTarget(f, 's1', ['long'])!.quote).toHaveLength(200)
    // Objects without text get no quote.
    expect(captureTarget(f, 's2', ['shape'])).toEqual({
      v: 1,
      kind: 'slides',
      slide: 's2',
      object: 'shape',
    })
  })
})

describe('resolveTarget', () => {
  test('labels slides by number and title, objects by kind and excerpt', () => {
    const f = deck()
    expect(resolveTarget(f, t({}))).toEqual({ placed: true, label: 'Slide 1 · Plan' })
    expect(resolveTarget(f, t({ slide: 's2' }))).toEqual({ placed: true, label: 'Slide 2' })
    expect(resolveTarget(f, t({ object: 'title' }))).toEqual({
      placed: true,
      label: 'Slide 1 · Title “Plan”',
    })
  })

  test('deleted slides and objects are unplaced, with the saved quote when there is one', () => {
    const f = deck()
    const q = 'q'.repeat(60)
    expect(resolveTarget(f, t({ slide: 'gone' }))).toEqual({ placed: false, label: 'Deleted slide' })
    expect(resolveTarget(f, t({ slide: 'gone', quote: q }))).toEqual({
      placed: false,
      label: 'Deleted slide · “' + 'q'.repeat(40) + '”',
    })
    expect(resolveTarget(f, t({ object: 'gone' }))).toEqual({
      placed: false,
      label: 'Slide 1 · deleted object',
    })
    expect(resolveTarget(f, t({ object: 'gone', quote: 'hey' }))).toEqual({
      placed: false,
      label: 'Slide 1 · deleted object “hey”',
    })
  })

  test('targets in other editors are elsewhere', () => {
    expect(resolveTarget(deck(), { kind: 'doc' } as unknown as CommentTarget)).toEqual({
      placed: false,
      label: 'Elsewhere',
    })
  })
})

describe('badgeCounts', () => {
  test('counts per slide and per object, active if any thread is', () => {
    const { slides, objects } = badgeCounts([
      { target: t({}), active: false },
      { target: t({ object: 'title' }), active: true },
      { target: t({ object: 'title' }), active: false },
      { target: t({ slide: 's2', object: 'shape' }), active: false },
      { target: { kind: 'doc' } as unknown as CommentTarget, active: true },
    ])
    expect(Object.fromEntries(slides)).toEqual({
      s1: { count: 3, active: true },
      s2: { count: 1, active: false },
    })
    expect(Object.fromEntries(objects)).toEqual({
      title: { count: 2, active: true },
      shape: { count: 1, active: false },
    })
  })
})
