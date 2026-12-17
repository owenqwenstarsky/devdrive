// Presenting as pure data: start, navigate through slides and click steps, reconcile with deck edits,
// audience frames without notes, next-slide previews and the clock; plus the animation timeline.
import { describe, expect, test } from 'vitest'
import { blankSlides } from '../model/defaults'
import type { Animation, Slide, SlideObject, SlidesFile } from '../model/v2'
import {
  audienceFrame,
  clock,
  currentFrame,
  navigate,
  nextPreview,
  presentedSlides,
  reconcile,
  startPresenting,
  type PresentState,
} from './present'
import { finalFrame, frameAt, schedule, stepCount, visibleIn } from './timeline'

const shape = (id: string): SlideObject => ({ id, type: 'shape', x: 0, y: 0, w: 1, h: 1, rotation: 0 })
const anim = (id: string, object: string, over: Partial<Animation> = {}): Animation => ({
  id,
  object,
  kind: 'entrance',
  effect: 'fade',
  trigger: 'click',
  delay: 0,
  duration: 500,
  ...over,
})
const slide = (id: string, over: Partial<Slide> = {}): Slide => ({
  id,
  objects: [shape('o-' + id)],
  notes: 'secret ' + id,
  animations: [],
  ...over,
})
function deck(slides: Slide[]): SlidesFile {
  return { ...blankSlides(), slides }
}
/** a (2 click steps), b (skipped), c, d. */
const sample = () =>
  deck([
    slide('a', { animations: [anim('x1', 'o-a'), anim('x2', 'o-a', { kind: 'exit' })] }),
    slide('b', { skip: true }),
    slide('c', { transition: { type: 'fade', duration: 300 } }),
    slide('d'),
  ])

describe('starting', () => {
  test('presents non-skipped slides from the start or from a slide', () => {
    const f = sample()
    expect(presentedSlides(f).map((s) => s.id)).toEqual(['a', 'c', 'd'])
    expect(startPresenting(f)).toEqual({ order: ['a', 'c', 'd'], index: 0, step: 0, ended: false })
    expect(startPresenting(f, 'c')!.index).toBe(1)
    // A skipped slide starts at the next presented one.
    expect(startPresenting(f, 'b')!.index).toBe(1)
    // An unknown slide starts from the beginning.
    expect(startPresenting(f, 'zz')!.index).toBe(0)
  })

  test('a skipped tail starts at the last presented slide; nothing to present is null', () => {
    const f = deck([slide('a'), slide('b', { skip: true })])
    expect(startPresenting(f, 'b')!.index).toBe(0)
    expect(startPresenting(deck([slide('a', { skip: true })]))).toBeNull()
  })
})

describe('navigation', () => {
  const at = (index: number, step = 0, ended = false): PresentState => ({
    order: ['a', 'c', 'd'],
    index,
    step,
    ended,
  })

  test('next walks click steps, then slides, then the end screen, then exits', () => {
    const f = sample()
    let s: PresentState | 'exit' = at(0)
    const seen: string[] = []
    for (let i = 0; i < 6; i++) {
      s = navigate(f, s as PresentState, { type: 'next' })
      seen.push(s === 'exit' ? 'exit' : `${s.index}.${s.step}${s.ended ? 'E' : ''}`)
    }
    expect(seen).toEqual(['0.1', '0.2', '1.0', '2.0', '2.0E', 'exit'])
  })

  test('prev leaves the end screen, steps back, lands on the last step of the previous slide, stops at the start', () => {
    const f = sample()
    expect(navigate(f, at(2, 0, true), { type: 'prev' })).toEqual(at(2))
    expect(navigate(f, at(0, 2), { type: 'prev' })).toEqual(at(0, 1))
    expect(navigate(f, at(1), { type: 'prev' })).toEqual(at(0, 2))
    const first = at(0)
    expect(navigate(f, first, { type: 'prev' })).toBe(first)
    // A previous slide that vanished from the deck lands on step 0.
    const odd: PresentState = { order: ['gone', 'c'], index: 1, step: 0, ended: false }
    expect(navigate(f, odd, { type: 'prev' })).toMatchObject({ index: 0, step: 0 })
  })

  test('first, last and goto by deck number', () => {
    const f = sample()
    expect(navigate(f, at(2, 0, true), { type: 'first' })).toEqual(at(0))
    expect(navigate(f, at(1), { type: 'last' })).toEqual(at(2))
    const lastAnimated = deck([slide('a'), slide('z', { animations: [anim('q', 'o-z')] })])
    expect(
      navigate(lastAnimated, { order: ['a', 'z'], index: 0, step: 0, ended: false }, { type: 'last' }),
    ).toMatchObject({
      index: 1,
      step: 1,
    })
    expect(
      navigate(f, { order: ['a', 'gone'], index: 0, step: 0, ended: false }, { type: 'last' }),
    ).toMatchObject({ step: 0 })
    // Deck number 2 is skipped: it goes to the next presented slide (c).
    expect(navigate(f, at(0), { type: 'goto', number: 2 })).toEqual(at(1))
    expect(navigate(f, at(0, 1, true), { type: 'goto', number: 4.7 })).toEqual(at(2))
    const s = at(1)
    expect(navigate(f, s, { type: 'goto', number: 0 })).toBe(s)
    expect(navigate(f, s, { type: 'goto', number: 5 })).toBe(s)
    // A trailing skipped slide has nowhere to go.
    const tail = deck([slide('a'), slide('b', { skip: true })])
    const ts: PresentState = { order: ['a'], index: 0, step: 0, ended: false }
    expect(navigate(tail, ts, { type: 'goto', number: 2 })).toBe(ts)
    // A slide that is in the deck but not in this presentation's order.
    const stale: PresentState = { order: ['a', 'd'], index: 0, step: 0, ended: false }
    expect(navigate(f, stale, { type: 'goto', number: 3 })).toBe(stale)
  })

  test('next on a slide missing from the deck moves on', () => {
    const f = sample()
    expect(
      navigate(f, { order: ['gone', 'c'], index: 0, step: 0, ended: false }, { type: 'next' }),
    ).toMatchObject({ index: 1 })
  })
})

describe('reconcile', () => {
  test('keeps the current slide, clamps the step and keeps the end state', () => {
    const f = sample()
    expect(reconcile(f, { order: ['a', 'c', 'd'], index: 0, step: 9, ended: true })).toEqual({
      order: ['a', 'c', 'd'],
      index: 0,
      step: 2,
      ended: true,
    })
  })

  test('a removed or newly skipped current slide continues with the next surviving one, else the last', () => {
    const f = sample()
    const s: PresentState = { order: ['a', 'x', 'c', 'd'], index: 1, step: 3, ended: false }
    expect(reconcile(f, s)).toMatchObject({ order: ['a', 'c', 'd'], index: 1, step: 0 })
    const end: PresentState = { order: ['a', 'c', 'd', 'x'], index: 3, step: 0, ended: false }
    expect(reconcile(f, end)!.index).toBe(2)
    expect(reconcile(deck([slide('a', { skip: true })]), s)).toBeNull()
  })
})

describe('audience frames', () => {
  test('carry the scene, frame, number and transition but never notes', () => {
    const f = sample()
    const fr = audienceFrame(f, 'c', 0)!
    expect(fr).toMatchObject({ slide: 'c', number: 3, transition: { type: 'fade', duration: 300 } })
    expect(fr.scene.slide).toBe('c')
    expect(JSON.stringify(fr)).not.toContain('secret')
    expect(audienceFrame(f, 'd', 0)).not.toHaveProperty('transition')
    expect(audienceFrame(f, 'nope', 0)).toBeNull()
    expect(currentFrame(f, { order: ['a', 'c', 'd'], index: 1, step: 0, ended: false })!.slide).toBe('c')
  })

  test('next preview is the next step on this slide, else the next slide, else nothing', () => {
    const f = sample()
    const s = (index: number, step = 0): PresentState => ({
      order: ['a', 'c', 'd'],
      index,
      step,
      ended: false,
    })
    expect(nextPreview(f, s(0))).toMatchObject({ slide: 'a', frame: { step: 1 } })
    expect(nextPreview(f, s(0, 2))).toMatchObject({ slide: 'c', frame: { step: 0 } })
    expect(nextPreview(f, s(2))).toBeNull()
    expect(nextPreview(f, { order: ['gone', 'c'], index: 0, step: 0, ended: false })!.slide).toBe('c')
  })

  test('clock formats m:ss and h:mm:ss and never goes negative', () => {
    expect(clock(0)).toBe('0:00')
    expect(clock(-5000)).toBe('0:00')
    expect(clock(61_999)).toBe('1:01')
    expect(clock(3_600_000 + 5 * 60_000 + 7_000)).toBe('1:05:07')
  })
})

describe('timeline', () => {
  const s = (animations: Animation[], objects = ['a', 'b', 'c'].map(shape)): Slide => ({
    id: 's',
    objects,
    notes: '',
    animations,
  })

  test('schedule groups clicks into steps; with/after start relative to the previous animation', () => {
    const { steps, items } = schedule(
      s([
        anim('1', 'a', { trigger: 'with', delay: 100 }),
        anim('2', 'b', { trigger: 'click', duration: 400 }),
        anim('3', 'c', { trigger: 'with', delay: 50, duration: 100 }),
        anim('4', 'a', { trigger: 'after', kind: 'emphasis', duration: 200 }),
        anim('5', 'missing', { trigger: 'click' }),
      ]),
    )
    expect(steps).toBe(1)
    expect(items.map((i) => [i.id, i.group, i.start, i.end])).toEqual([
      ['1', 0, 100, 600],
      ['2', 1, 0, 400],
      ['3', 1, 50, 150],
      ['4', 1, 400, 600],
    ])
  })

  test('frames: entrances start hidden, effects carry timing in their step, exits leave objects gone', () => {
    const sl = s([
      anim('in', 'a', { direction: 'left' }),
      anim('pulse', 'b', { kind: 'emphasis', trigger: 'with', delay: 10 }),
      anim('out', 'c', { kind: 'exit' }),
    ])
    expect(stepCount(sl)).toBe(2)
    const f0 = frameAt(sl, 0)
    expect(f0).toMatchObject({ step: 0, steps: 2, length: 0 })
    expect(f0.objects).toEqual({
      a: { state: 'hidden' },
      b: { state: 'visible' },
      c: { state: 'visible' },
    })
    const f1 = frameAt(sl, 1.9)
    expect(f1.step).toBe(1)
    expect(f1.length).toBe(510)
    expect(f1.objects.a).toEqual({
      state: 'entering',
      effect: 'fade',
      direction: 'left',
      start: 0,
      duration: 500,
    })
    expect(f1.objects.b).toMatchObject({ state: 'emphasis', start: 10 })
    const f2 = frameAt(sl, 99)
    expect(f2.objects).toMatchObject({
      a: { state: 'visible' },
      b: { state: 'visible' },
      c: { state: 'exiting' },
    })
    expect(frameAt(sl, -3).step).toBe(0)
    expect(visibleIn(f0, 'a')).toBe(false)
    expect(visibleIn(f0, 'b')).toBe(true)
    expect(visibleIn(undefined, 'a')).toBe(true)
    expect(visibleIn(f0, 'unknown')).toBe(true)
  })

  test('the final frame settles every effect', () => {
    const sl = s([
      anim('in', 'a'),
      anim('pulse', 'b', { kind: 'emphasis' }),
      anim('out', 'c', { kind: 'exit' }),
    ])
    const f = finalFrame(sl)
    expect(f).toMatchObject({ step: 3, steps: 3, length: 0 })
    expect(f.objects).toEqual({ a: { state: 'visible' }, b: { state: 'visible' }, c: { state: 'gone' } })
    expect(visibleIn(f, 'c')).toBe(false)
    // Earlier steps settle too: an exit from a past step is gone, an entrance visible.
    const twoExits = s([
      anim('o1', 'a', { kind: 'exit' }),
      anim('o2', 'b', { kind: 'exit' }),
      anim('i', 'c'),
    ])
    expect(frameAt(twoExits, 2).objects).toMatchObject({
      a: { state: 'gone' },
      b: { state: 'exiting' },
      c: { state: 'hidden' },
    })
    expect(finalFrame(twoExits).objects).toEqual({
      a: { state: 'gone' },
      b: { state: 'gone' },
      c: { state: 'visible' },
    })
  })
})
