// @vitest-environment jsdom
// The Motion panel: adding object animations with each kind and effect, editing their start, effect,
// direction, delay and duration, reordering and removing them, the step-through preview (fake timers,
// reduced motion), and slide transitions (effect, duration, apply to all, preview, reduced motion).
import { act, useState } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import { applyOps, type Op } from '../model/ops'
import type { Slide, SlidesFile } from '../model/v2'
import { AnimationsSection, MotionPreview } from './Animations'
import {
  actEnvironment,
  buttonNamed,
  click,
  fire,
  key,
  mount,
  pointer,
  setValue,
  unmountAll,
  useSessionVersion,
} from './dom.test-utils'
import { insertObjects, insertSlide, slideTarget } from './edits'
import { makeShape } from './Insert'
import { deterministicIds, mockSession, type MockSession } from './testkit'
import {
  prefersReducedMotion,
  transitionOps,
  TransitionSection,
  transitionStyle,
  useReducedMotion,
} from './Transitions'

beforeAll(() => actEnvironment())
let restoreIds: () => void
beforeEach(() => {
  restoreIds = deterministicIds()
})
afterEach(() => {
  unmountAll()
  restoreIds()
  vi.useRealTimers()
  delete (window as Partial<Window>).matchMedia
})

function deckWithShapes(): SlidesFile {
  let f = blankSlides()
  const a = { ...makeShape('rect', f.size), name: 'Box A' }
  const b = { ...makeShape('ellipse', f.size), name: 'Circle B' }
  f = applyOps(f, insertObjects(slideTarget(f.slides[0]), [a, b])).root
  return applyOps(f, insertSlide(f, f.slides[0].id).ops).root
}

function animations(file: SlidesFile, opts: { selection?: string[]; readOnly?: boolean } = {}) {
  const session = mockSession(file, { readOnly: opts.readOnly })
  const onPreview = vi.fn()
  const groups: (string | undefined)[] = []
  let select: (ids: string[]) => void = () => {}
  function Harness() {
    useSessionVersion(session)
    const [selection, setSelection] = useState(opts.selection ?? [])
    select = setSelection
    return (
      <AnimationsSection
        slide={session.model.slides[0]}
        selection={selection}
        readOnly={session.readOnly}
        commit={(ops: Op[], label, group) => {
          groups.push(group)
          session.apply({ ops, label })
        }}
        onPreview={onPreview}
      />
    )
  }
  const host = mount(<Harness />)
  const anims = () => session.model.slides[0].animations
  const items = () => [...host.querySelectorAll<HTMLElement>('.sl-anim-list > li')]
  return { session, host, onPreview, anims, items, select: (ids: string[]) => act(() => select(ids)) }
}
const labels = (s: MockSession) => s.transactions.map((t) => t.label)

describe('AnimationsSection', () => {
  test('adding needs a selected object; each kind offers its effects', () => {
    const file = deckWithShapes()
    const [a, b] = file.slides[0].objects.slice(-2)
    const p = animations(file)
    expect(p.host.textContent).toContain('Select an object to animate it.')
    const add = buttonNamed(p.host, 'Add')!
    expect(add.disabled).toBe(true)
    expect(add.title).toBe('Select an object on the slide first')
    expect(buttonNamed(p.host, 'Play')!.disabled).toBe(true)
    p.select([a.id])
    expect(p.host.textContent).toContain('Choose an effect and select Add.')
    expect(add.title).toBe('Animate Box A')

    // Entrance · Fade (the default).
    act(() => add.click())
    expect(p.anims()[0]).toMatchObject({
      object: a.id,
      kind: 'entrance',
      effect: 'fade',
      trigger: 'click',
      duration: 500,
    })
    // Emphasis defaults to its first effect.
    const kind = p.host.querySelector<HTMLSelectElement>('select[aria-label="Animation type"]')!
    const effect = () => p.host.querySelector<HTMLSelectElement>('select[aria-label="Effect"]')!
    setValue(kind, 'emphasis')
    expect(effect().value).toBe('pulse')
    expect([...effect().options].map((o) => o.value)).toEqual(['pulse', 'spin'])
    p.select([b.id])
    act(() => add.click())
    expect(p.anims()[1]).toMatchObject({ object: b.id, kind: 'emphasis', effect: 'pulse' })
    expect(p.anims()[1].direction).toBeUndefined()
    // Exit · Fly in gets a direction; Appear has no duration.
    setValue(kind, 'exit')
    expect(effect().value).toBe('fly')
    act(() => add.click())
    expect(p.anims()[2]).toMatchObject({ kind: 'exit', effect: 'fly', direction: 'left' })
    setValue(effect(), 'appear')
    act(() => add.click())
    expect(p.anims()[3]).toMatchObject({ effect: 'appear', duration: 0 })
    expect(labels(p.session)).toEqual([
      'Add animation',
      'Add animation',
      'Add animation',
      'Add animation',
    ])
    // The list shows steps, names and which rows belong to the selection.
    expect(p.items()).toHaveLength(4)
    expect(p.items()[0].querySelector('.sl-anim-step')!.textContent).toBe('1')
    expect(p.items()[0].textContent).toContain('Entrance · Fade')
    expect(p.items()[1].className).toBe('is-selected')
    expect(p.host.textContent).toContain('4 clicks on this slide before advancing.')
    act(() => buttonNamed(p.host, 'Play')!.click())
    expect(p.onPreview).toHaveBeenCalled()
  })

  test('each row edits start, effect, direction, delay and duration; reorder and remove', () => {
    const file = deckWithShapes()
    const [a, b] = file.slides[0].objects.slice(-2)
    const p = animations(file, { selection: [a.id] })
    const add = buttonNamed(p.host, 'Add')!
    act(() => add.click())
    p.select([b.id])
    act(() => add.click())
    const [first, second] = p.anims().map((x) => x.id)
    const row = (i: number) => p.items()[i]
    const selects = (i: number) => [
      ...row(i).querySelectorAll<HTMLSelectElement>('.sl-anim-fields select'),
    ]

    setValue(selects(1)[0], 'with')
    expect(p.anims()[1].trigger).toBe('with')
    expect(row(1).querySelector('.sl-anim-step')!.textContent).toBe('1')
    expect(p.host.textContent).toContain('1 click on this slide before advancing.')
    setValue(selects(1)[1], 'wipe')
    expect(p.anims()[1].effect).toBe('wipe')
    // Wipe offers a direction (shown as Left until set).
    expect(selects(1)[2].value).toBe('left')
    setValue(selects(1)[2], 'up')
    expect(p.anims()[1].direction).toBe('up')

    const delay = row(1).querySelector<HTMLInputElement>('input[aria-label="Delay in seconds"]')!
    fire(delay, 'focusin')
    setValue(delay, '1.25')
    key(delay, 'Enter')
    expect(p.anims()[1].delay).toBe(1250)
    const duration = row(1).querySelector<HTMLInputElement>('input[aria-label="Duration in seconds"]')!
    fire(duration, 'focusin')
    setValue(duration, '2')
    fire(duration, 'focusout')
    expect(p.anims()[1].duration).toBe(2000)
    expect(labels(p.session).slice(2)).toEqual([
      'Animation start',
      'Animation effect',
      'Animation direction',
      'Animation delay',
      'Animation duration',
    ])

    // Reorder: the first row cannot move earlier, the last cannot move later.
    expect(buttonNamed(row(0), 'Move earlier')!.disabled).toBe(true)
    expect(buttonNamed(row(1), 'Move later')!.disabled).toBe(true)
    act(() => buttonNamed(row(0), 'Move later')!.click())
    expect(p.anims().map((x) => x.id)).toEqual([second, first])
    act(() => buttonNamed(row(1), 'Move earlier')!.click())
    expect(p.anims().map((x) => x.id)).toEqual([first, second])
    act(() => buttonNamed(row(0), 'Remove animation')!.click())
    expect(p.anims().map((x) => x.id)).toEqual([second])
    expect(labels(p.session).slice(-3)).toEqual([
      'Reorder animation',
      'Reorder animation',
      'Remove animation',
    ])
  })

  test('animations of deleted objects are listed as missing and take no step', () => {
    let file = deckWithShapes()
    const [a] = file.slides[0].objects.slice(-2)
    const s = file.slides[0]
    file = {
      ...file,
      slides: [
        {
          ...s,
          animations: [
            {
              id: 'a1',
              object: 'gone',
              kind: 'entrance',
              effect: 'fade',
              trigger: 'click',
              delay: 0,
              duration: 1,
            },
          ],
        } as Slide,
        ...file.slides.slice(1),
      ],
    }
    const p = animations(file, { selection: [a.id], readOnly: true })
    expect(p.items()[0].textContent).toContain('Missing object')
    expect(p.items()[0].querySelector('.sl-anim-step')!.textContent).toBe('–')
    // Read-only: no add controls, no row tools, disabled fields.
    expect(p.host.querySelector('.sl-anim-add')).toBeNull()
    expect(p.host.querySelector('.sl-anim-tools')).toBeNull()
    expect(p.items()[0].querySelector('select')!.disabled).toBe(true)
  })
})

describe('MotionPreview', () => {
  function previewDeck() {
    let f = deckWithShapes()
    const [a] = f.slides[0].objects.slice(-2)
    const anim = (id: string, trigger: 'click' | 'after') => ({
      id,
      object: a.id,
      kind: 'entrance' as const,
      effect: 'fade' as const,
      trigger,
      delay: 0,
      duration: 300,
    })
    f = {
      ...f,
      slides: [{ ...f.slides[0], animations: [anim('a1', 'click'), anim('a2', 'click')] }, f.slides[1]],
    }
    return f
  }

  test('steps through every click step and then finishes; Stop and a click end it early', () => {
    vi.useFakeTimers()
    const f = previewDeck()
    const onDone = vi.fn()
    const host = mount(
      <MotionPreview file={f} slide={f.slides[0]} env={{}} scale={0.5} reduce={false} onDone={onDone} />,
    )
    const stop = () => host.querySelector('.sl-motion-stop')!
    expect(stop().textContent).toContain('step 0 of 2')
    act(() => void vi.advanceTimersByTime(700))
    expect(stop().textContent).toContain('step 1 of 2')
    expect(host.querySelector('.sl-anim')).toBeTruthy()
    // Each step waits for its effects plus a pause.
    act(() => void vi.advanceTimersByTime(999))
    expect(stop().textContent).toContain('step 1 of 2')
    act(() => void vi.advanceTimersByTime(1))
    expect(stop().textContent).toContain('step 2 of 2')
    act(() => void vi.advanceTimersByTime(1000))
    expect(onDone).toHaveBeenCalledTimes(1)
    click(stop())
    expect(onDone).toHaveBeenCalledTimes(2)
    pointer(host.querySelector('.sl-motion-preview')!, 'pointerdown', 0, 0)
    expect(onDone).toHaveBeenCalledTimes(3)
  })

  test('under reduced motion each step settles without effects', () => {
    vi.useFakeTimers()
    const f = previewDeck()
    const onDone = vi.fn()
    const host = mount(
      <MotionPreview file={f} slide={f.slides[0]} env={{}} scale={0.5} reduce onDone={onDone} />,
    )
    act(() => void vi.advanceTimersByTime(700))
    expect(host.querySelector('.sl-motion-stop')!.textContent).toContain('step 1 of 2')
    expect(host.querySelector('.sl-anim')).toBeNull()
    act(() => void vi.advanceTimersByTime(700))
    expect(onDone).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(700))
    expect(onDone).toHaveBeenCalledTimes(1)
  })
})

/* ───────────────────────── Transitions ───────────────────────── */

describe('transitions', () => {
  test('transitionStyle plays nothing for none, zero duration or reduced motion', () => {
    expect(transitionStyle(undefined, false)).toEqual({ className: '', style: {} })
    expect(transitionStyle({ type: 'none', duration: 400 }, false).className).toBe('')
    expect(transitionStyle({ type: 'fade', duration: 0 }, false).className).toBe('')
    expect(transitionStyle({ type: 'fade', duration: 400 }, true).className).toBe('')
    expect(transitionStyle({ type: 'zoom', duration: 400 }, false)).toEqual({
      className: 'sl-tr sl-tr-zoom',
      style: { animationDuration: '400ms' },
    })
  })

  test('transitionOps only touches the chosen slides whose transition differs', () => {
    let f = deckWithShapes()
    f = applyOps(f, transitionOps(f, [f.slides[0].id], { type: 'fade', duration: 300 })).root
    const again = transitionOps(
      f,
      f.slides.map((s) => s.id),
      { type: 'fade', duration: 300 },
    )
    expect(again).toHaveLength(1)
    expect(JSON.stringify(again[0])).toContain(f.slides[1].id)
  })

  test('reduced motion follows the system setting and its changes', () => {
    expect(prefersReducedMotion()).toBe(false)
    const listeners = new Set<() => void>()
    const mq = {
      matches: true,
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    }
    window.matchMedia = (() => mq) as unknown as typeof window.matchMedia
    expect(prefersReducedMotion()).toBe(true)
    function Probe() {
      return <i>{String(useReducedMotion())}</i>
    }
    const host = mount(<Probe />)
    expect(host.textContent).toBe('true')
    mq.matches = false
    act(() => listeners.forEach((l) => l()))
    expect(host.textContent).toBe('false')
    unmountAll()
    expect(listeners.size).toBe(0)
  })

  function transitionPanel(
    file: SlidesFile,
    ids: string[],
    opts: { readOnly?: boolean; reduce?: boolean } = {},
  ) {
    const session = mockSession(file, { readOnly: opts.readOnly })
    const onPreview = vi.fn()
    function Harness() {
      useSessionVersion(session)
      return (
        <TransitionSection
          file={session.model}
          slides={session.model.slides.filter((s) => ids.includes(s.id))}
          readOnly={session.readOnly}
          commit={(ops, label) => session.apply({ ops, label })}
          onPreview={onPreview}
          reduce={!!opts.reduce}
        />
      )
    }
    const host = mount(<Harness />)
    return { session, host, onPreview }
  }

  test('choosing an effect sets a default duration; duration edits; apply to all; preview', () => {
    const f = deckWithShapes()
    const [s1, s2] = f.slides.map((s) => s.id)
    const p = transitionPanel(f, [s1])
    const effect = p.host.querySelector<HTMLSelectElement>('select')!
    const duration = p.host.querySelector<HTMLInputElement>(
      'input[aria-label="Transition duration in seconds"]',
    )!
    expect(effect.value).toBe('none')
    expect(duration.disabled).toBe(true)
    expect(buttonNamed(p.host, 'Preview')!.disabled).toBe(true)
    setValue(effect, 'push')
    expect(p.session.model.slides[0].transition).toEqual({ type: 'push', duration: 500 })
    expect(duration.disabled).toBe(false)
    fire(duration, 'focusin')
    setValue(duration, '1.2')
    key(duration, 'Enter')
    expect(p.session.model.slides[0].transition).toEqual({ type: 'push', duration: 1200 })
    // Changing the effect keeps the chosen duration; None clears it.
    setValue(effect, 'zoom')
    expect(p.session.model.slides[0].transition).toEqual({ type: 'zoom', duration: 1200 })
    act(() => buttonNamed(p.host, 'Apply to all slides')!.click())
    expect(p.session.model.slides.find((s) => s.id === s2)!.transition).toEqual({
      type: 'zoom',
      duration: 1200,
    })
    act(() => buttonNamed(p.host, 'Preview')!.click())
    expect(p.onPreview).toHaveBeenCalled()
    setValue(effect, 'none')
    expect(p.session.model.slides[0].transition).toEqual({ type: 'none', duration: 0 })
    expect(p.session.transactions.map((t) => t.label)).toEqual([
      'Transition',
      'Transition',
      'Transition',
      'Transition for all slides',
      'Transition',
    ])
  })

  test('several slides share the settings; read-only disables them; reduced motion is explained', () => {
    const f = deckWithShapes()
    const p = transitionPanel(
      f,
      f.slides.map((s) => s.id),
      { readOnly: true, reduce: true },
    )
    expect(p.host.textContent).toContain('Transition · 2 slides')
    expect(p.host.querySelector('select')!.disabled).toBe(true)
    expect(buttonNamed(p.host, 'Apply to all slides')!.disabled).toBe(true)
    expect(p.host.textContent).toContain('Reduced motion is on')
    unmountAll()
    const none = transitionPanel(f, [])
    expect(none.host.querySelector('select')!.value).toBe('none')
  })
})
