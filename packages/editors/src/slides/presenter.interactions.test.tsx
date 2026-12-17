// @vitest-environment jsdom
// Presenting, driven like a presenter would: every navigation key, number + Enter, click and right
// click, blank screens, laser, the notes drawer, animation steps, the end screen, transitions,
// rehearsal timings and automatic advance (fake timers), live edits, and the presenter window (opened,
// blocked, closed, keyboard, timer controls).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import { applyOps, set } from '../model/ops'
import type { SlidesFile } from '../model/v2'
import { actEnvironment, buttonNamed, click, key, pointer, setRect, setValue } from './dom.test-utils'
import { addAnimation, insertObjects, insertSlide, slideTarget } from './edits'
import { makeShape } from './Insert'
import { AudienceSurface, Presentation, type PresentationProps, type PresentResult } from './Presenter'
import { PresenterView } from './PresenterView'
import { audienceFrame } from './present'
import { deterministicIds } from './testkit'

beforeAll(() => actEnvironment())
let restoreIds: () => void
let root: Root | null = null
beforeEach(() => {
  restoreIds = deterministicIds()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  restoreIds()
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete (HTMLElement.prototype as Partial<HTMLElement>).requestFullscreen
  delete (window as Partial<Window>).matchMedia
})

/** Three slides; the second has a shape that enters on click; notes on the first. */
function deck(): SlidesFile {
  let f = blankSlides()
  f = applyOps(f, insertSlide(f, f.slides[0].id).ops).root
  f = applyOps(f, insertSlide(f, f.slides[1].id).ops).root
  const shape = makeShape('rect', f.size)
  f = applyOps(f, insertObjects(slideTarget(f.slides[1]), [shape])).root
  f = applyOps(
    f,
    addAnimation(f.slides[1], {
      object: shape.id,
      kind: 'entrance',
      effect: 'fade',
      trigger: 'click',
      delay: 0,
      duration: 300,
    }).ops,
  ).root
  return applyOps(f, [set(['slides', f.slides[0].id, 'notes'], 'Opening line')]).root
}

const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })

function present(file: SlidesFile, props: Partial<PresentationProps> = {}) {
  const onExit = vi.fn<(r: PresentResult) => void>()
  const notify = vi.fn()
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  const render = (f: SlidesFile, extra: Partial<PresentationProps> = {}) =>
    act(() =>
      root!.render(
        <Presentation
          file={f}
          env={{}}
          title="Deck"
          onExit={onExit}
          notify={notify}
          openWindow={() => null}
          {...props}
          {...extra}
        />,
      ),
    )
  render(file)
  const audience = () => document.querySelector('.sl-audience')
  const label = () => audience()?.getAttribute('aria-label')
  const overlay = () => document.querySelector<HTMLElement>('.sl-present')!
  return { onExit, notify, render, audience, label, overlay }
}
const press = (k: string, opts: KeyboardEventInit = {}) => key(window, k, opts)

describe('keyboard navigation', () => {
  test('next and previous keys walk slides and animation steps; Home and End jump', () => {
    const file = deck()
    const p = present(file)
    expect(p.label()).toBe('Slide 1')
    for (const k of ['ArrowRight', 'ArrowDown']) press(k)
    // Slide 2 has a click step: the shape enters on the second press.
    expect(p.label()).toBe('Slide 2')
    expect(document.querySelector('.sl-audience .sl-in-fade')).toBeTruthy()
    press(' ')
    expect(p.label()).toBe('Slide 3')
    for (const k of ['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace']) press(k)
    expect(p.label()).toBe('Slide 1')
    press('End')
    expect(p.label()).toBe('Slide 3')
    press('p')
    press('P')
    expect(p.label()).toBe('Slide 2')
    press('Home')
    expect(p.label()).toBe('Slide 1')
    press('n')
    press('N')
    press('Enter')
    expect(p.label()).toBe('Slide 3')
    // Past the last slide: the end screen, then exit.
    press('PageDown')
    expect(document.querySelector('.sl-present-end')).toBeTruthy()
    expect(p.audience()).toBeNull()
    press('ArrowLeft')
    expect(p.label()).toBe('Slide 3')
    press('ArrowRight')
    press('ArrowRight')
    expect(p.onExit).toHaveBeenCalledWith({ slide: file.slides[2].id })
  })

  test('typing a number and Enter jumps to that slide; Escape clears the number first', () => {
    const file = deck()
    const p = present(file)
    press('3')
    expect(document.querySelector('.sl-present-time')!.textContent).toBe('Go to 3')
    press('Enter')
    expect(p.label()).toBe('Slide 3')
    press('1')
    press('Escape')
    expect(document.querySelector('.sl-present-time')).toBeNull()
    expect(p.onExit).not.toHaveBeenCalled()
    // Out-of-range numbers do nothing.
    press('9')
    press('Enter')
    expect(p.label()).toBe('Slide 3')
    press('Escape')
    expect(p.onExit).toHaveBeenCalledWith({ slide: file.slides[2].id })
    // Exiting twice reports once.
    press('Escape')
    expect(p.onExit).toHaveBeenCalledTimes(1)
  })

  test('B, W, period and comma toggle blank screens; any other key clears them', () => {
    const p = present(deck())
    press('b')
    expect(document.querySelector('.sl-blank-black')!.getAttribute('aria-label')).toBe('Black screen')
    press('B')
    expect(document.querySelector('.sl-blank')).toBeNull()
    press('.')
    press('w')
    expect(document.querySelector('.sl-blank-white')!.getAttribute('aria-label')).toBe('White screen')
    press('W')
    press(',')
    expect(document.querySelector('.sl-blank-white')).toBeTruthy()
    // A navigation key while blank only clears the blank screen.
    press('ArrowRight')
    expect(document.querySelector('.sl-blank')).toBeNull()
    expect(p.label()).toBe('Slide 1')
    press(',')
    press(',')
    expect(document.querySelector('.sl-blank')).toBeNull()
  })

  test('keys with modifiers, in text fields, while composing or already handled are ignored', () => {
    const p = present(deck())
    for (const mod of ['metaKey', 'ctrlKey', 'altKey']) press('ArrowRight', { [mod]: true })
    press('ArrowRight', { isComposing: true } as KeyboardEventInit)
    const input = document.createElement('input')
    document.body.appendChild(input)
    key(input, 'ArrowRight')
    const ta = document.createElement('textarea')
    document.body.appendChild(ta)
    key(ta, 'ArrowRight')
    const handled = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true })
    handled.preventDefault()
    act(() => void window.dispatchEvent(handled))
    expect(p.label()).toBe('Slide 1')
    // Unknown keys are left alone.
    expect(press('q').defaultPrevented).toBe(false)
    expect(press('ArrowRight').defaultPrevented).toBe(true)
  })
})

describe('pointer and controls', () => {
  test('clicks advance, right clicks go back, and control clicks do neither', () => {
    const p = present(deck())
    click(p.overlay())
    expect(p.label()).toBe('Slide 2')
    act(() => {
      p.overlay().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    expect(p.label()).toBe('Slide 1')
    act(() => buttonNamed(document.body, 'Next slide')!.click())
    expect(p.label()).toBe('Slide 2')
    act(() => buttonNamed(document.body, 'Previous slide')!.click())
    expect(p.label()).toBe('Slide 1')
    act(() => buttonNamed(document.body, 'Exit')!.click())
    expect(p.onExit).toHaveBeenCalledTimes(1)
  })

  test('the controls hide after a pause and return when the pointer moves', () => {
    const p = present(deck())
    expect(p.overlay().className).toContain('show-controls')
    act(() => void vi.advanceTimersByTime(2600))
    expect(p.overlay().className).not.toContain('show-controls')
    pointer(p.overlay(), 'pointermove', 10, 10)
    expect(p.overlay().className).toContain('show-controls')
  })

  test('L turns on the laser, which follows the pointer over the slide', () => {
    const p = present(deck())
    pointer(p.overlay(), 'pointermove', 100, 100)
    expect(document.querySelector('.sl-laser')).toBeNull()
    press('l')
    expect(p.overlay().className).toContain('is-laser')
    setRect(document.querySelector('.sl-audience .sl-scene-box')!, 50, 20, 0, 0)
    pointer(p.overlay(), 'pointermove', 150, 120)
    const dot = document.querySelector<HTMLElement>('.sl-laser')!
    const scale =
      parseFloat(document.querySelector<HTMLElement>('.sl-audience .sl-scene-box')!.style.width) / 1920
    expect(parseFloat(dot.style.left)).toBeCloseTo(100 / scale, 3)
    expect(parseFloat(dot.style.top)).toBeCloseTo(100 / scale, 3)
    press('L')
    expect(document.querySelector('.sl-laser')).toBeNull()
  })

  test('the notes drawer opens with S or the Notes button and shows the current notes', () => {
    present(deck())
    press('s')
    const notes = () => document.querySelector('.sl-present-notes')
    expect(notes()!.textContent).toContain('Opening line')
    // Clicks inside the drawer do not advance.
    click(notes()!.querySelector('p'))
    expect(notes()!.textContent).toContain('Opening line')
    act(() => buttonNamed(document.body, 'Hide notes')!.click())
    expect(notes()).toBeNull()
    const btn = buttonNamed(document.body, 'Notes')!
    act(() => btn.click())
    expect(btn.getAttribute('aria-pressed')).toBe('true')
    press('ArrowRight')
    expect(notes()!.textContent).toContain('No notes for this slide.')
    press('S')
    expect(notes()).toBeNull()
  })

  test('a failed full-screen retry explains that presenting stays in the window', async () => {
    const p = present(deck())
    await settle()
    expect(document.querySelector('.sl-present-note')!.textContent).toMatch(
      /Full screen isn’t available/,
    )
    act(() => buttonNamed(document.body, 'Full screen')!.click())
    await settle()
    expect(p.notify).toHaveBeenCalledWith('Full screen isn’t available here. Presenting in this window.')
    // Success on a later try hides the button and the note.
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
      value: () => Promise.resolve(),
      configurable: true,
    })
    act(() => buttonNamed(document.body, 'Full screen')!.click())
    await settle()
    expect(buttonNamed(document.body, 'Full screen')).toBeUndefined()
    expect(document.querySelector('.sl-present-note')).toBeNull()
  })
})

describe('timing', () => {
  test('a transition shows the outgoing slide underneath until it finishes; going back skips it', () => {
    let file = deck()
    file = applyOps(file, [
      set(['slides', file.slides[1].id, 'transition'], { type: 'push', duration: 400 }),
    ]).root
    const p = present(file)
    press('ArrowRight')
    const from = document.querySelector('.sl-tr-from')!
    expect(from.className).toContain('sl-tr-from-push')
    expect(document.querySelector('.sl-tr-push')).toBeTruthy()
    act(() => void vi.advanceTimersByTime(460))
    expect(document.querySelector('.sl-tr-from')).toBeNull()
    expect(p.label()).toBe('Slide 2')
    press('End')
    press('Home')
    expect(document.querySelector('.sl-tr-from')).toBeNull()
  })

  test('reduced motion plays no transition', () => {
    window.matchMedia = ((q: string) => ({
      matches: q.includes('reduce'),
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia
    let file = deck()
    file = applyOps(file, [
      set(['slides', file.slides[1].id, 'transition'], { type: 'fade', duration: 400 }),
    ]).root
    present(file)
    press('ArrowRight')
    expect(document.querySelector('.sl-tr-from')).toBeNull()
    expect(document.querySelector('.sl-tr')).toBeNull()
  })

  test('rehearsing shows timers and reports time per slide on exit', () => {
    const file = deck()
    const p = present(file, { rehearse: true })
    expect(document.querySelector('.sl-rehearse')!.textContent).toContain('Rehearsing')
    act(() => void vi.advanceTimersByTime(3000))
    expect(document.querySelector('.sl-present-time')!.textContent).toBe('0:03 · 0:03')
    press('ArrowRight')
    act(() => void vi.advanceTimersByTime(2000))
    press('Escape')
    const r = p.onExit.mock.calls[0][0]
    expect(r.slide).toBe(file.slides[1].id)
    expect(r.timings![file.slides[0].id]).toBe(3000)
    expect(r.timings![file.slides[1].id]).toBe(2000)
  })

  test('rehearsed timings advance automatically, ending after the last slide', () => {
    const file = deck()
    const [a, b, c] = file.slides.map((s) => s.id)
    const p = present(file, { autoAdvance: { [a]: 1000, [b]: 500, [c]: 500 } })
    act(() => void vi.advanceTimersByTime(1000))
    expect(p.label()).toBe('Slide 2')
    act(() => void vi.advanceTimersByTime(500))
    expect(p.label()).toBe('Slide 3')
    act(() => void vi.advanceTimersByTime(500))
    expect(document.querySelector('.sl-present-end')).toBeTruthy()
    act(() => void vi.advanceTimersByTime(5000))
    expect(p.onExit).not.toHaveBeenCalled()
  })
})

describe('deck changes and edge cases', () => {
  test('presenting starts at the first presented slide at or after the start', () => {
    let file = deck()
    file = applyOps(file, [set(['slides', file.slides[1].id, 'skip'], true)]).root
    const p = present(file, { start: file.slides[1].id })
    expect(p.label()).toBe('Slide 3')
  })

  test('live edits keep presenting valid; skipping every slide exits with a note', () => {
    const file = deck()
    const p = present(file)
    press('ArrowRight')
    // The current slide is deleted: continue on the next one.
    const without = { ...file, slides: [file.slides[0], file.slides[2]] }
    p.render(without)
    expect(p.label()).toBe('Slide 2')
    unmountRoot()
    const all = applyOps(
      file,
      file.slides.map((s) => set(['slides', s.id, 'skip'], true)),
    ).root
    const q = present(all, { start: file.slides[1].id })
    expect(q.notify).toHaveBeenCalledWith('Every slide is skipped. Unskip a slide to present.')
    expect(q.onExit).toHaveBeenCalledWith({ slide: file.slides[1].id })
    expect(document.querySelector('.sl-present')).toBeNull()
    unmountRoot()
    const r = present(all)
    expect(r.onExit).toHaveBeenCalledWith({ slide: file.slides[0].id })
  })

  test('the audience surface draws the laser only when given a point', () => {
    const f = blankSlides()
    const frame = audienceFrame(f, f.slides[0].id, 0)!
    const el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    act(() =>
      root!.render(<AudienceSurface frame={frame} scale={0.5} reduce={false} laser={{ x: 5, y: 6 }} />),
    )
    expect(el.querySelector<HTMLElement>('.sl-laser')!.style.left).toBe('5px')
    // A "from" frame without a transition class is not layered.
    act(() =>
      root!.render(
        <AudienceSurface frame={frame} from={frame} scale={0.5} reduce={false} blank="white" />,
      ),
    )
    expect(el.querySelector('.sl-tr-from')).toBeNull()
    expect(el.querySelector('.sl-blank-white')).toBeTruthy()
  })
})

function unmountRoot() {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
}

/* ───────────────────────── Presenter window ───────────────────────── */

function fakeWindow() {
  const doc = document.implementation.createHTMLDocument('popup')
  const target = new EventTarget()
  const win = {
    document: doc,
    closed: false,
    close: vi.fn(() => {
      win.closed = true
    }),
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  }
  return win
}

describe('presenter window', () => {
  test('opens with copied styles, mirrors the presentation and controls it', () => {
    const style = document.createElement('style')
    style.textContent = '.x{}'
    document.head.appendChild(style)
    const win = fakeWindow()
    const openWindow = vi.fn(() => win as unknown as Window)
    const file = deck()
    const p = present(file, { presenterWindow: true, openWindow })
    expect(openWindow).toHaveBeenCalledWith('devdrive-presenter', 'popup,width=1180,height=760')
    const doc = win.document
    expect(doc.title).toBe('Presenter view · Deck')
    expect(doc.head.querySelector('style')!.textContent).toBe('.x{}')
    expect(doc.body.className).toBe('sl-presenter-doc')
    const view = () => doc.querySelector('.sl-presenter')!
    expect(view().textContent).toContain('Opening line')
    expect(view().textContent).toContain('Slide 1 · 1 of 3')
    // With a presenter window there is no notes drawer or reopen button on the audience screen.
    expect(buttonNamed(document.body, 'Presenter view')).toBeUndefined()
    press('s')
    expect(document.querySelector('.sl-present-notes')).toBeNull()

    // Keys pressed in the presenter window drive the presentation.
    act(
      () =>
        void win.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true })),
    )
    expect(p.label()).toBe('Slide 2')
    // Presenter controls: next, previous, black, white, laser, go to.
    act(() => buttonNamed(view(), 'Next')!.click())
    act(() => buttonNamed(view(), 'Next')!.click())
    expect(p.label()).toBe('Slide 3')
    expect(view().textContent).toContain('End of presentation')
    act(() => buttonNamed(view(), 'Previous')!.click())
    act(() => buttonNamed(view(), 'Black')!.click())
    expect(document.querySelector('.sl-blank-black')).toBeTruthy()
    act(() => buttonNamed(view(), 'Black')!.click())
    act(() => buttonNamed(view(), 'White')!.click())
    expect(document.querySelector('.sl-blank-white')).toBeTruthy()
    act(() => buttonNamed(view(), 'White')!.click())
    expect(document.querySelector('.sl-blank')).toBeNull()
    act(() => buttonNamed(view(), 'Laser')!.click())
    expect(p.overlay().className).toContain('is-laser')
    const frameEl = view().querySelector<HTMLElement>('.sl-presenter-frame')!
    setRect(frameEl.querySelector('.sl-scene-box')!, 0, 0, 0, 0)
    pointer(frameEl, 'pointermove', 72, 36)
    expect(view().querySelector('.sl-laser')).toBeTruthy()
    expect(document.querySelector('.sl-audience .sl-laser')).toBeTruthy()
    pointer(frameEl, 'pointerleave', 0, 0)
    act(() => {
      frameEl.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: doc.body }))
    })
    const jump = view().querySelector<HTMLInputElement>('input[aria-label="Go to slide number"]')!
    setValue(jump, 'x1y')
    expect(jump.value).toBe('1')
    // The popup document has no browsing context of its own, so submit by event.
    const submit = () =>
      act(() => void jump.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    submit()
    expect(p.label()).toBe('Slide 1')
    expect(jump.value).toBe('')
    submit()
    expect(p.label()).toBe('Slide 1')

    // Timer: pause, resume, reset.
    act(() => void vi.advanceTimersByTime(2000))
    act(() => buttonNamed(view(), 'Pause timer')!.click())
    act(() => void vi.advanceTimersByTime(5000))
    expect(view().querySelector('[title="Total time"]')!.textContent).toBe('0:02')
    act(() => buttonNamed(view(), 'Resume timer')!.click())
    act(() => void vi.advanceTimersByTime(1000))
    expect(view().querySelector('[title="Total time"]')!.textContent).toBe('0:03')
    act(() => buttonNamed(view(), 'Reset timer')!.click())
    expect(view().querySelector('[title="Total time"]')!.textContent).toBe('0:00')

    // Notes text size.
    const notesText = () => view().querySelector<HTMLElement>('.sl-presenter-notes-text')!
    act(() => buttonNamed(view(), 'Larger notes text')!.click())
    expect(notesText().style.fontSize).toBe('22px')
    for (let i = 0; i < 20; i++) act(() => buttonNamed(view(), 'Larger notes text')!.click())
    expect(notesText().style.fontSize).toBe('48px')
    for (let i = 0; i < 30; i++) act(() => buttonNamed(view(), 'Smaller notes text')!.click())
    expect(notesText().style.fontSize).toBe('12px')

    // End closes the presenter window and exits.
    act(() => buttonNamed(view(), 'End')!.click())
    expect(win.close).toHaveBeenCalled()
    expect(p.onExit).toHaveBeenCalledTimes(1)
  })

  test('a closed presenter window is detected and can be reopened', () => {
    const win = fakeWindow()
    const p = present(deck(), { openWindow: () => win as unknown as Window })
    act(() => buttonNamed(document.body, 'Presenter view')!.click())
    expect(win.document.querySelector('.sl-presenter')).toBeTruthy()
    win.closed = true
    act(() => void vi.advanceTimersByTime(800))
    expect(document.querySelector('.sl-present-note')!.textContent).toContain('Presenter view closed')
    expect(buttonNamed(document.body, 'Presenter view')).toBeDefined()
    expect(p.onExit).not.toHaveBeenCalled()
  })

  test('a blocked or failing window falls back to notes on this screen', () => {
    const p = present(deck(), {
      openWindow: () => {
        throw new Error('blocked')
      },
    })
    act(() => buttonNamed(document.body, 'Presenter view')!.click())
    expect(document.querySelector('.sl-present-note')!.textContent).toContain(
      'presenter window was blocked',
    )
    expect(p.notify).toHaveBeenCalledWith(
      'Presenter window blocked. Press S to show notes on this screen.',
    )
    unmountRoot()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    present(deck(), { openWindow: undefined, presenterWindow: true })
    expect(open).toHaveBeenCalledWith('', 'devdrive-presenter', 'popup,width=1180,height=760')
    expect(document.querySelector('.sl-present-note')!.textContent).toContain('blocked')
  })

  test('the presenter view without a laser ignores pointer moves', () => {
    const f = blankSlides()
    const frame = audienceFrame(f, f.slides[0].id, 0)!
    const pointAt = vi.fn()
    const el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    act(() =>
      root!.render(
        <PresenterView
          current={frame}
          next={null}
          notes=""
          position={1}
          total={1}
          elapsed={3_723_000}
          slideElapsed={0}
          paused
          onPause={() => {}}
          onReset={() => {}}
          controls={{
            nav: () => {},
            blank: 'black',
            setBlank: () => {},
            laser: false,
            setLaser: () => {},
            pointAt,
            exit: () => {},
          }}
          laserAt={{ x: 1, y: 1 }}
          ended
        />,
      ),
    )
    pointer(el.querySelector('.sl-presenter-frame')!, 'pointermove', 5, 5)
    expect(pointAt).not.toHaveBeenCalled()
    expect(el.querySelector('.sl-laser')).toBeNull()
    expect(el.textContent).toContain('end of presentation')
    expect(el.textContent).toContain('1:02:03')
    expect(el.textContent).toContain('No notes for this slide.')
    expect(buttonNamed(el, 'Black')!.getAttribute('aria-pressed')).toBe('true')
  })
})
