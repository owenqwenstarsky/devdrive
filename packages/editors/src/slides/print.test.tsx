// @vitest-environment jsdom
// Printing: the options dialog (slides per page, notes, skipped slides, cancel) and the print pages
// (pagination, grid columns and preview widths per layout, notes captions, final animation state,
// print dialog timing, afterprint and a throwing print).
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import { applyOps, set } from '../model/ops'
import type { SlidesFile } from '../model/v2'
import { actEnvironment, buttonNamed, click, fire, mount, setValue, unmountAll } from './dom.test-utils'
import { addAnimation, insertObjects, insertSlide, slideTarget } from './edits'
import { makeShape } from './Insert'
import { paginate, PrintDialog, PrintPages, type PrintOptions } from './Print'
import { deterministicIds } from './testkit'

beforeAll(() => actEnvironment())
let restoreIds: () => void
beforeEach(() => {
  restoreIds = deterministicIds()
})
afterEach(() => {
  unmountAll()
  restoreIds()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Five slides; the third is skipped and has notes; the first has an entrance animation. */
function deck(): SlidesFile {
  let f = blankSlides()
  for (let i = 0; i < 4; i++) f = applyOps(f, insertSlide(f, f.slides[f.slides.length - 1].id).ops).root
  const shape = makeShape('rect', f.size)
  f = applyOps(f, insertObjects(slideTarget(f.slides[0]), [shape])).root
  f = applyOps(
    f,
    addAnimation(f.slides[0], {
      object: shape.id,
      kind: 'entrance',
      effect: 'fade',
      trigger: 'click',
      delay: 0,
      duration: 300,
    }).ops,
  ).root
  return applyOps(f, [
    set(['slides', f.slides[2].id, 'skip'], true),
    set(['slides', f.slides[2].id, 'notes'], 'Hidden notes'),
    set(['slides', f.slides[1].id, 'notes'], 'Second notes'),
  ]).root
}

test('paginate splits a list into pages', () => {
  expect(paginate([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
  expect(paginate([], 3)).toEqual([])
})

describe('PrintDialog', () => {
  test('collects slides per page, notes and skipped slides', () => {
    const onPrint = vi.fn()
    const onClose = vi.fn()
    const host = mount(<PrintDialog onPrint={onPrint} onClose={onClose} />)
    const select = host.querySelector('select')!
    expect(document.activeElement).toBe(select)
    setValue(select, '6')
    const [notes, skipped] = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    click(notes)
    click(skipped)
    act(() => void host.querySelector('form')!.requestSubmit())
    expect(onPrint).toHaveBeenCalledWith({ perPage: 6, notes: true, skipped: true })
    act(() => buttonNamed(host, 'Cancel')!.click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('PrintPages', () => {
  function print(file: SlidesFile, options: PrintOptions) {
    const onDone = vi.fn()
    mount(<PrintPages file={file} env={{}} options={options} onDone={onDone} />)
    const root = document.querySelector('.sl-print-root')!
    const pages = () => [...root.querySelectorAll<HTMLElement>('.sl-print-page')]
    const widths = () =>
      [...root.querySelectorAll<HTMLElement>('.sl-print-slide .sl-scene-box')].map((b) =>
        parseFloat(b.style.width),
      )
    return { onDone, root, pages, widths }
  }

  test('opens the print dialog after a short delay and finishes on afterprint', () => {
    vi.useFakeTimers()
    const printFn = vi.fn()
    vi.stubGlobal('print', printFn)
    const p = print(deck(), { perPage: 1, notes: false, skipped: false })
    act(() => void vi.advanceTimersByTime(299))
    expect(printFn).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(1))
    expect(printFn).toHaveBeenCalledTimes(1)
    expect(p.onDone).not.toHaveBeenCalled()
    fire(window, 'afterprint', {})
    expect(p.onDone).toHaveBeenCalledTimes(1)
    // Unmounting stops listening.
    unmountAll()
    fire(window, 'afterprint', {})
    expect(p.onDone).toHaveBeenCalledTimes(1)
  })

  test('a print that throws finishes immediately', () => {
    vi.useFakeTimers()
    vi.stubGlobal('print', () => {
      throw new Error('not supported')
    })
    const p = print(deck(), { perPage: 1, notes: false, skipped: false })
    act(() => void vi.advanceTimersByTime(300))
    expect(p.onDone).toHaveBeenCalledTimes(1)
  })

  test('one slide per page, without skipped slides, in its final animation state', () => {
    const file = deck()
    const p = print(file, { perPage: 1, notes: false, skipped: false })
    expect(p.pages()).toHaveLength(4)
    expect(p.pages()[0].className).toBe('sl-print-page per-1')
    expect(p.pages()[0].style.gridTemplateColumns).toBe('repeat(1, auto)')
    expect(p.widths()).toEqual([960, 960, 960, 960])
    // The animated shape is visible (final state), not hidden as before its click.
    const shape = file.slides[0].objects.at(-1)!
    expect(p.root.querySelector<HTMLElement>(`[data-object="${shape.id}"]`)!.style.visibility).toBe('')
    expect(p.root.querySelector('figcaption')).toBeNull()
  })

  test.each([
    [1, true, 680, 1, 5],
    [2, false, 460, 1, 3],
    [3, true, 360, 1, 2],
    [4, false, 340, 2, 2],
    [6, true, 220, 3, 1],
    [9, false, 220, 3, 1],
  ] as const)(
    '%i per page (notes %s): %ipx previews in %i columns',
    (perPage, notes, width, cols, pages) => {
      const file = deck()
      const p = print(file, { perPage, notes, skipped: true })
      expect(p.pages()).toHaveLength(pages)
      expect(p.pages()[0].className).toBe(`sl-print-page per-${perPage}${notes ? ' with-notes' : ''}`)
      expect(p.pages()[0].style.gridTemplateColumns).toBe(`repeat(${cols}, auto)`)
      expect(new Set(p.widths())).toEqual(new Set([width]))
      const captions = [...p.root.querySelectorAll('figcaption')]
      if (notes) {
        // Captions number slides as in the deck and show notes when there are any.
        expect(captions.map((c) => c.querySelector('strong')!.textContent)).toEqual([
          'Slide 1',
          'Slide 2',
          'Slide 3',
          'Slide 4',
          'Slide 5',
        ])
        expect(captions[1].querySelector('p')!.textContent).toBe('Second notes')
        expect(captions[2].querySelector('p')!.textContent).toBe('Hidden notes')
        expect(captions[0].querySelector('p')).toBeNull()
      } else expect(captions).toHaveLength(0)
    },
  )
})
