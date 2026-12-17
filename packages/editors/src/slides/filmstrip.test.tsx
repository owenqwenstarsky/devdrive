// @vitest-environment jsdom
// The slide filmstrip on its own: click, Shift and Mod selection, drag reorder with its insertion
// marker and auto-scroll, cancelling, keyboard navigation, virtualization of long decks, and the
// skip, section, comment and presence markers.
import { act, useState } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import { applyOps, set } from '../model/ops'
import type { SlidesFile } from '../model/v2'
import type { Peer } from '../session/types'
import { actEnvironment, click, fire, key, mount, pointer, setRect, unmountAll } from './dom.test-utils'
import { insertSlide } from './edits'
import { Filmstrip, THUMB_W, type FilmstripProps } from './Filmstrip'
import { deterministicIds, FakeResizeObserver } from './testkit'

beforeAll(actEnvironment)
let restoreIds: () => void
let restoreRO: () => void
beforeEach(() => {
  restoreIds = deterministicIds()
  restoreRO = FakeResizeObserver.install()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0)
    return 0
  })
})
afterEach(() => {
  unmountAll()
  restoreIds()
  restoreRO()
  vi.unstubAllGlobals()
})

function deck(n: number): SlidesFile {
  let f = blankSlides()
  for (let i = 1; i < n; i++) f = applyOps(f, insertSlide(f, f.slides[i - 1].id).ops).root
  return f
}

const ITEM = (THUMB_W * 1080) / 1920 + 20

function strip(file: SlidesFile, over: Partial<FilmstripProps> = {}) {
  const onSelect = vi.fn<FilmstripProps['onSelect']>()
  const onMove = vi.fn<FilmstripProps['onMove']>()
  const onNewSlide = vi.fn()
  const onKeyDown = vi.fn()
  const props: FilmstripProps = {
    file,
    env: {},
    active: file.slides[0].id,
    selected: [file.slides[0].id],
    onSelect,
    onMove,
    onNewSlide,
    readOnly: false,
    onKeyDown,
    ...over,
  }
  const el = mount(<Filmstrip {...props} />)
  const list = el.querySelector<HTMLElement>('.sl-film-list')!
  setRect(list, 0, 0, 200, 600)
  const thumb = (i: number) => el.querySelector<HTMLElement>(`[data-slide="${file.slides[i].id}"]`)!
  return { el, list, thumb, onSelect, onMove, onNewSlide, onKeyDown }
}

describe('selection', () => {
  test('click selects one slide; Shift selects a range; Mod toggles', () => {
    const f = deck(5)
    const ids = f.slides.map((s) => s.id)
    const s = strip(f, { active: ids[1], selected: [ids[1]] })
    pointer(s.thumb(3), 'pointerdown', 0, 0)
    expect(s.onSelect).toHaveBeenLastCalledWith([ids[3]], ids[3])
    pointer(s.list, 'pointerup', 0, 0)
    // The anchor is now slide 4: Shift+click slide 2 selects 2..4.
    pointer(s.thumb(1), 'pointerdown', 0, 0, { shiftKey: true })
    expect(s.onSelect).toHaveBeenLastCalledWith([ids[1], ids[2], ids[3]], ids[1])
    // Mod adds in deck order and makes the slide active.
    pointer(s.thumb(4), 'pointerdown', 0, 0, { ctrlKey: true })
    expect(s.onSelect).toHaveBeenLastCalledWith([ids[1], ids[4]], ids[4])
    expect(s.onMove).not.toHaveBeenCalled()
  })

  test('Mod-click removes a selected slide, moving the active slide when needed, but never empties', () => {
    const f = deck(4)
    const ids = f.slides.map((s) => s.id)
    const s = strip(f, { active: ids[0], selected: [ids[0], ids[2]] })
    pointer(s.thumb(0), 'pointerdown', 0, 0, { metaKey: true })
    expect(s.onSelect).toHaveBeenLastCalledWith([ids[2]], ids[2])
    pointer(s.thumb(2), 'pointerdown', 0, 0, { metaKey: true })
    expect(s.onSelect).toHaveBeenLastCalledWith([ids[0]], ids[0])
    unmountAll()
    const one = strip(f, { active: ids[1], selected: [ids[1]] })
    pointer(one.thumb(1), 'pointerdown', 0, 0, { ctrlKey: true })
    expect(one.onSelect).not.toHaveBeenCalled()
  })

  test('right-click selects an unselected slide and keeps a multi-selection', () => {
    const f = deck(3)
    const ids = f.slides.map((s) => s.id)
    const s = strip(f, { active: ids[0], selected: [ids[0], ids[1]] })
    pointer(s.thumb(1), 'pointerdown', 0, 0, { button: 2 })
    expect(s.onSelect).not.toHaveBeenCalled()
    pointer(s.thumb(2), 'pointerdown', 0, 0, { button: 2 })
    expect(s.onSelect).toHaveBeenCalledWith([ids[2]], ids[2])
  })

  test('pressing a selected slide keeps the selection; releasing without moving selects just it', () => {
    const f = deck(3)
    const ids = f.slides.map((s) => s.id)
    const s = strip(f, { active: ids[0], selected: [ids[0], ids[1]] })
    pointer(s.thumb(1), 'pointerdown', 0, 200)
    expect(s.onSelect).toHaveBeenLastCalledWith([ids[0], ids[1]], ids[1])
    // A small wobble is not a drag.
    pointer(s.list, 'pointermove', 0, 202)
    expect(s.el.querySelector('.sl-film-marker')).toBeNull()
    pointer(s.list, 'pointerup', 0, 202)
    expect(s.onSelect).toHaveBeenLastCalledWith([ids[1]], ids[1])
    expect(s.onMove).not.toHaveBeenCalled()
    // A release with no press in progress does nothing.
    const calls = s.onSelect.mock.calls.length
    pointer(s.list, 'pointerup', 0, 0)
    expect(s.onSelect.mock.calls.length).toBe(calls)
  })
})

describe('drag reorder', () => {
  test('dragging shows an insertion marker, announces the move and commits on release', () => {
    const f = deck(5)
    const ids = f.slides.map((s) => s.id)
    const s = strip(f, { active: ids[0], selected: [ids[0], ids[1]] })
    const capture = vi.fn()
    let captured = false
    s.list.setPointerCapture = (id) => {
      capture(id)
      captured = true
    }
    s.list.hasPointerCapture = () => captured
    s.list.releasePointerCapture = vi.fn(() => void (captured = false))
    pointer(s.thumb(0), 'pointerdown', 0, 50, { pointerId: 7 })
    expect(capture).toHaveBeenCalledWith(7)
    // Slide position 4 starts at 4 * ITEM + 6.
    const y = 4 * ITEM + 6
    pointer(s.list, 'pointermove', 0, y)
    const marker = s.el.querySelector<HTMLElement>('.sl-film-marker')!
    expect(marker).toBeTruthy()
    expect(parseFloat(marker.style.top)).toBeCloseTo(4 * ITEM + 2)
    expect(s.el.querySelector('[aria-live]')!.textContent).toBe('Move 2 slides to position 5')
    pointer(s.list, 'pointerup', 0, y)
    expect(s.onMove).toHaveBeenCalledWith([ids[0], ids[1]], 4)
    expect(s.list.releasePointerCapture).toHaveBeenCalledWith(7)
    expect(s.el.querySelector('.sl-film-marker')).toBeNull()
  })

  test('dragging near the edges scrolls the list; a lost pointer capture is ignored', () => {
    const f = deck(8)
    const ids = f.slides.map((s) => s.id)
    const s = strip(f, { active: ids[2], selected: [ids[2]] })
    s.list.setPointerCapture = () => {
      throw new Error('InvalidPointerId')
    }
    s.list.scrollTop = 100
    pointer(s.thumb(2), 'pointerdown', 0, 300)
    pointer(s.list, 'pointermove', 0, 590)
    expect(s.list.scrollTop).toBe(112)
    pointer(s.list, 'pointermove', 0, 10)
    expect(s.list.scrollTop).toBe(100)
    // Cancelling the pointer (or Escape) never moves slides.
    fire(s.list, 'pointercancel')
    expect(s.onMove).not.toHaveBeenCalled()
    pointer(s.thumb(2), 'pointerdown', 0, 300)
    pointer(s.list, 'pointermove', 0, 450)
    key(s.list, 'Escape')
    pointer(s.list, 'pointerup', 0, 450)
    expect(s.onMove).not.toHaveBeenCalled()
    expect(s.onKeyDown).not.toHaveBeenCalled()
  })

  test('additive clicks and read-only strips never start a drag', () => {
    const f = deck(3)
    const ids = f.slides.map((s) => s.id)
    const s = strip(f, { active: ids[0], selected: [ids[0]] })
    pointer(s.thumb(1), 'pointerdown', 0, 0, { shiftKey: true })
    pointer(s.list, 'pointermove', 0, 300)
    pointer(s.list, 'pointerup', 0, 300)
    expect(s.onMove).not.toHaveBeenCalled()
    unmountAll()
    const ro = strip(f, { readOnly: true })
    expect(ro.el.querySelector('.sl-film-new')).toBeNull()
    pointer(ro.thumb(0), 'pointerdown', 0, 0)
    pointer(ro.list, 'pointermove', 0, 300)
    pointer(ro.list, 'pointerup', 0, 300)
    expect(ro.onMove).not.toHaveBeenCalled()
  })

  test('the New slide button adds a slide', () => {
    const s = strip(deck(1))
    click(s.el.querySelector('.sl-film-new'))
    expect(s.onNewSlide).toHaveBeenCalledTimes(1)
  })
})

describe('keyboard', () => {
  test('arrows, Home and End move the active slide and focus it; Shift extends; others pass through', () => {
    const f = deck(4)
    const ids = f.slides.map((s) => s.id)
    const s = strip(f, { active: ids[1], selected: [ids[1]] })
    key(s.thumb(1), 'ArrowDown')
    expect(s.onSelect).toHaveBeenLastCalledWith([ids[2]], ids[2])
    expect(document.activeElement).toBe(s.thumb(2))
    key(s.thumb(1), 'ArrowUp')
    expect(s.onSelect).toHaveBeenLastCalledWith([ids[0]], ids[0])
    key(s.thumb(1), 'End')
    expect(s.onSelect).toHaveBeenLastCalledWith([ids[3]], ids[3])
    key(s.thumb(1), 'Home')
    expect(s.onSelect).toHaveBeenLastCalledWith([ids[0]], ids[0])
    // Anchor is slide 1 now: Shift+ArrowDown from active (slide 2) selects slides 1..3.
    key(s.thumb(1), 'ArrowDown', { shiftKey: true })
    expect(s.onSelect).toHaveBeenLastCalledWith([ids[0], ids[1], ids[2]], ids[2])
    // Mod/Alt arrows and other keys go to the editor's handler.
    key(s.thumb(1), 'ArrowDown', { ctrlKey: true })
    key(s.thumb(1), 'ArrowUp', { altKey: true })
    key(s.thumb(1), 'Delete')
    expect(s.onKeyDown).toHaveBeenCalledTimes(3)
  })

  test('arrows stop at the ends of the deck', () => {
    const f = deck(2)
    const ids = f.slides.map((s) => s.id)
    const s = strip(f, { active: ids[1], selected: [ids[1]] })
    key(s.thumb(1), 'ArrowDown')
    expect(s.onSelect).toHaveBeenLastCalledWith([ids[1]], ids[1])
  })

  test('a new focus key moves focus to the active thumbnail', () => {
    const f = deck(3)
    const ids = f.slides.map((s) => s.id)
    const props = {
      file: f,
      env: {},
      active: ids[2],
      selected: [ids[2]],
      onSelect: () => {},
      onMove: () => {},
      onNewSlide: () => {},
      readOnly: false,
    }
    const el = mount(<Filmstrip {...props} focusKey={0} />)
    expect(document.activeElement).toBe(document.body)
    // Re-render the same root with a new key.
    unmountAll()
    const el2 = mount(<Filmstrip {...props} focusKey={1} />)
    expect(el2).not.toBe(el)
    expect(document.activeElement).toBe(el2.querySelector(`[data-slide="${ids[2]}"]`))
  })
})

describe('rendering', () => {
  test('markers for skipped slides, sections, comments and collaborators', () => {
    let f = deck(3)
    const ids = f.slides.map((s) => s.id)
    f = applyOps(f, [
      set(['slides', ids[0], 'skip'], true),
      set(['slides', ids[1], 'section'], 'Intro'),
      set(['slides', ids[2], 'section'], 'Intro'),
    ]).root
    const peers = [
      { client: 'c1', name: 'Ana', color: 'red', location: { slide: ids[1] } },
      { client: 'c2', name: 'Bo', color: 'blue', location: { slide: ids[1] } },
      { client: 'c3', name: 'Cy', color: 'green' },
    ] as unknown as Peer[]
    const badges = new Map([
      [ids[0], { count: 1, active: true }],
      [ids[2], { count: 3, active: false }],
    ])
    const s = strip(f, { peers, badges, selected: [ids[0], ids[1]] })
    expect(s.thumb(0).getAttribute('aria-label')).toBe('Slide 1, skipped, 1 comment')
    expect(s.thumb(0).className).toBe('sl-film-item is-active is-selected is-skipped')
    expect(s.thumb(0).querySelector('.sl-film-skip')).toBeTruthy()
    expect(s.thumb(0).querySelector('.sl-film-badge.is-active')!.getAttribute('title')).toBe('1 comment')
    expect(s.thumb(2).getAttribute('aria-label')).toBe('Slide 3, 3 comments')
    expect(s.thumb(2).querySelector('.sl-film-badge')!.getAttribute('title')).toBe('3 comments')
    // The section label shows where a section starts only.
    expect(s.thumb(1).querySelector('.sl-film-section')!.textContent).toBe('Intro')
    expect(s.thumb(2).querySelector('.sl-film-section')).toBeNull()
    expect(
      [...s.thumb(1).querySelectorAll('.sl-film-peers span')].map((x) => x.getAttribute('title')),
    ).toEqual(['Ana', 'Bo'])
    expect(s.list.getAttribute('aria-label')).toBe('Slides, 3 total')
  })

  test('long decks render only the thumbnails in view (plus the active one) and follow scrolling', () => {
    const f = deck(60)
    const ids = f.slides.map((s) => s.id)
    const s = strip(f, { active: ids[59], selected: [ids[59]] })
    // Unmeasured: the first screenful plus overscan, and the active slide.
    const shown = () =>
      [...s.el.querySelectorAll('[data-slide]')].map((e) => ids.indexOf(e.getAttribute('data-slide')!))
    expect(shown()).toContain(0)
    expect(shown()).toContain(59)
    expect(shown().length).toBeLessThan(40)
    act(() => FakeResizeObserver.resize(s.list, 200, 3 * ITEM))
    act(() => {
      s.list.scrollTop = 30 * ITEM
    })
    fire(s.list, 'scroll')
    expect(shown()).toContain(30)
    expect(shown()).not.toContain(0)
    expect(shown().length).toBeLessThan(20)
  })

  test('the active slide scrolls into view above and below the visible range', () => {
    const f = deck(10)
    const ids = f.slides.map((s) => s.id)
    let setActive: (id: string) => void = () => {}
    function Harness() {
      const [active, set] = useState(ids[0])
      setActive = set
      return (
        <Filmstrip
          file={f}
          env={{}}
          active={active}
          selected={[active]}
          onSelect={() => {}}
          onMove={() => {}}
          onNewSlide={() => {}}
          readOnly={false}
        />
      )
    }
    // jsdom elements have no height: give the list one before the effects run.
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => 2 * ITEM,
    })
    try {
      const el = mount(<Harness />)
      const list = el.querySelector<HTMLElement>('.sl-film-list')!
      expect(list.scrollTop).toBe(0)
      act(() => setActive(ids[8]))
      expect(list.scrollTop).toBeCloseTo(9 * ITEM - 2 * ITEM)
      act(() => setActive(ids[1]))
      expect(list.scrollTop).toBeCloseTo(ITEM)
      // Already in view: no scrolling.
      act(() => setActive(ids[2]))
      expect(list.scrollTop).toBeCloseTo(ITEM)
    } finally {
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
    }
  })
})
