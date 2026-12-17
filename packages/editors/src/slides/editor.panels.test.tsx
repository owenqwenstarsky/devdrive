// @vitest-environment jsdom
// SlidesEditor panels, modes and stage state: the properties, theme, layouts and motion panels wired
// to the editor, editing layouts (master mode) with geometry propagating to slides, the status bar,
// text and table editing on the stage, collaborator presence, speaker-notes height, fit zoom, and
// keeping state consistent when slides or objects disappear underneath it.
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import { applyOps, set } from '../model/ops'
import type { SlideObject } from '../model/v2'
import type { Peer } from '../session/types'
import {
  actEnvironment,
  buttonNamed,
  click,
  fire,
  key,
  mount,
  pointer,
  setupEditor,
  setValue,
  stubImages,
  unmountAll,
  type EditorHarness,
} from './dom.test-utils'
import { deckWith, lastTx, objectOf, select, shape, stageLabel, textBox } from './editor.test-utils'
import { deleteObjects, deleteSlides, insertSlide, slideTarget } from './edits'
import { makeTable } from './Insert'
import { deterministicIds, FakeResizeObserver } from './testkit'

beforeAll(() => {
  actEnvironment()
  stubImages()
})
let restoreIds: () => void
beforeEach(() => {
  restoreIds = deterministicIds()
  localStorage.clear()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0)
    return 0
  })
})
afterEach(() => {
  unmountAll()
  restoreIds()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  stubImages()
})

const objs = (j: EditorHarness, i = 0) => j.session.model.slides[i].objects
const at = (x: number, y: number) => ({ clientX: x * 0.5, clientY: y * 0.5 })
function dblclick(el: Element, x: number, y: number) {
  act(() => {
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, ...at(x, y) }))
  })
}
const rerender = (j: EditorHarness) => act(() => j.session.listeners.forEach((l) => l()))

/** A fixed-height text box with more text than fits. */
function overflowing(y = 100): SlideObject {
  const t = textBox('word '.repeat(60).trim(), { y, h: 60 })
  return { ...t, text: { ...t.text!, autoHeight: false } }
}

/* ───────────────────────── Panels ───────────────────────── */

describe('properties panel', () => {
  test('edits the selection, opens related panels and reveals text that doesn’t fit', async () => {
    const a = shape(100, 100)
    const over = overflowing(600)
    const j = setupEditor(deckWith([a], 2))
    // Put the overflowing box on slide 2.
    act(() =>
      j.session.apply({
        ops: [set(['slides', j.session.model.slides[1].id, 'objects'], [over])],
        label: 'setup',
      }),
    )
    select(j, [a.id])
    const panel = j.panel('properties')
    const x = panel.querySelector<HTMLInputElement>('input[aria-label="X position"]')!
    key(x, 'ArrowUp')
    expect(objectOf(j, a.id).x).toBe(101)
    // Bold from the panel formats the selected text through the editor.
    const t = textBox('Hi')
    act(() =>
      j.session.apply({
        ops: [set(['slides', j.session.model.slides[0].id, 'objects'], [a, t])],
        label: 's',
      }),
    )
    select(j, [t.id])
    j.refreshPanels()
    click(panel.querySelector('button[aria-label="Bold"]'))
    expect(objectOf(j, t.id).text!.paragraphs[0].runs[0].bold).toBe(true)
    // Slide settings: no selection.
    select(j, [])
    j.refreshPanels()
    click(buttonNamed(panel, /^\s*Theme: /))
    expect(j.opened).toContain('theme')
    const issue = buttonNamed(panel, 'Slide 2 · ')!
    click(issue)
    expect(stageLabel(j)).toMatch(/^Slide 2 of 2/)
    expect(j.anchors()!.capture()).toMatchObject({ object: over.id })
  })

  test('in master mode the properties panel edits the layout', async () => {
    const j = setupEditor(blankSlides())
    await j.run('slide.editMaster')
    const panel = j.panel('properties')
    const add = panel.querySelector<HTMLSelectElement>('select[aria-label="Add placeholder"]')!
    setValue(add, 'body')
    const layout = j.session.model.layouts.find((l) => l.id === 'layout-title')!
    expect(layout.objects.some((o) => o.placeholder === 'body')).toBe(true)
    expect(lastTx(j).label).toBe('Add placeholder')
    expect(lastTx(j).after!.selection).toMatchObject({ layout: 'layout-title' })
  })
})

describe('theme, layouts and motion panels', () => {
  test('apply a theme from the theme panel', () => {
    const j = setupEditor(blankSlides())
    const panel = j.panel('theme')
    click(buttonNamed(panel, 'Midnight'))
    expect(j.session.model.theme.name).toBe('Midnight')
    expect(lastTx(j).label).toBe('Apply theme Midnight')
  })

  test('the layouts panel adds slides with a layout, resets and opens layout editing', async () => {
    let f = blankSlides()
    f = applyOps(f, insertSlide(f, f.slides[0].id, 'layout-title-body').ops).root
    const j = setupEditor(f)
    const panel = j.panel('layouts')
    click(panel.querySelector('button[aria-label="New slide with Title only"]'))
    expect(j.session.model.slides[1].layout).toBe('layout-title-only')
    expect(stageLabel(j)).toMatch(/^Slide 2 of 3/)
    const title = j.session.model.slides[1].objects.find((o) => o.placeholder === 'title')!
    select(j, [title.id], j.session.model.slides[1].id)
    await j.run('object.nudgeDownFar')
    j.refreshPanels()
    click(buttonNamed(panel, 'Reset layout'))
    expect(objectOf(j, title.id, 1).y).toBe(title.y)
    expect(lastTx(j).label).toBe('Reset layout')
    click(buttonNamed(panel, 'Edit layouts'))
    expect(stageLabel(j)).toBe('Layout Title only')
  })

  test('editing layouts from a slide without one starts on the first layout', () => {
    const j = setupEditor(deckWith([], 1, { layout: undefined }))
    click(buttonNamed(j.panel('layouts'), 'Edit layouts'))
    expect(stageLabel(j)).toBe('Layout ' + j.session.model.layouts[0].name)
  })

  test('motion previews: no transition preview without a transition; animations play and stop', () => {
    const a = shape(100, 100)
    const j = setupEditor(
      deckWith([a], 1, {
        animations: [
          {
            id: 'an1',
            object: a.id,
            kind: 'entrance',
            effect: 'fade',
            trigger: 'click',
            delay: 0,
            duration: 300,
          },
        ],
      }),
    )
    const panel = j.panel('motion')
    expect(buttonNamed(panel, 'Preview on the slide')!.disabled).toBe(true)
    const play = buttonNamed(panel, 'Play')!
    expect(play.disabled).toBe(false)
    click(play)
    expect(j.el.querySelector('.sl-motion-preview')).toBeTruthy()
    click(j.el.querySelector('.sl-motion-stop'))
    expect(j.el.querySelector('.sl-motion-preview')).toBeNull()
  })
})

/* ───────────────────────── Master mode ───────────────────────── */

describe('editing layouts', () => {
  test('moving a layout placeholder moves it on slides that use the layout; undo returns to the layout', async () => {
    const j = setupEditor(blankSlides())
    const slideTitle = objs(j).find((o) => o.placeholder === 'title')!
    await j.run('slide.editMaster')
    const layout = () => j.session.model.layouts.find((l) => l.id === 'layout-title')!
    const title = layout().objects.find((o) => o.placeholder === 'title')!
    select(j, [title.id], j.session.model.slides[0].id, 'layout-title')
    await j.run('object.nudgeRightFar')
    expect(layout().objects.find((o) => o.id === title.id)!.x).toBe(title.x + 10)
    expect(objectOf(j, slideTitle.id).x).toBe(slideTitle.x + 10)
    // Back to slides, then restore the layout location as the shell does after undo.
    await j.run('slide.editMaster')
    expect(j.el.querySelector('.sl-editor')!.getAttribute('data-mode')).toBe('slides')
    let loc: ReturnType<typeof j.session.undo>
    act(() => {
      loc = j.session.undo()
      j.el.dispatchEvent(new CustomEvent('editor:location', { detail: loc }))
    })
    expect(j.el.querySelector('.sl-editor')!.getAttribute('data-mode')).toBe('master')
    expect(stageLabel(j)).toBe('Layout Title slide')
    // A location without a slide or for a missing layout keeps or leaves master mode accordingly.
    act(() => void j.el.dispatchEvent(new CustomEvent('editor:location', { detail: undefined })))
    expect(j.el.querySelector('.sl-editor')!.getAttribute('data-mode')).toBe('master')
    select(j, [], j.session.model.slides[0].id, 'no-such-layout')
    expect(j.el.querySelector('.sl-editor')!.getAttribute('data-mode')).toBe('slides')
  })

  test('the layout rail switches layouts and Done returns to the slides', async () => {
    const j = setupEditor(blankSlides())
    await j.run('slide.editMaster')
    const rail = j.el.querySelector('.sl-master-rail')!
    click(buttonNamed(rail, 'Blank'))
    expect(stageLabel(j)).toBe('Layout Blank')
    const status = mount(<>{j.status.get('slides')}</>)
    expect(status.textContent).toContain('Editing layout · Blank')
    click(buttonNamed(rail, 'Done'))
    expect(j.el.querySelector('.sl-master-rail')).toBeNull()
    expect(stageLabel(j)).toMatch(/^Slide 1 of 1/)
  })

  test('master mode ends when its layout is removed', async () => {
    const j = setupEditor(blankSlides())
    await j.run('slide.editMaster')
    act(() =>
      j.session.apply({
        ops: [
          set(
            ['layouts'],
            j.session.model.layouts.filter((l) => l.id !== 'layout-title'),
          ),
        ],
        label: 'remote',
      }),
    )
    expect(j.el.querySelector('.sl-editor')!.getAttribute('data-mode')).toBe('slides')
  })
})

/* ───────────────────────── Status bar ───────────────────────── */

describe('status bar', () => {
  test('counts text that doesn’t fit and jumps to the next one', async () => {
    const o1 = overflowing(100),
      o2 = overflowing(300)
    let f = deckWith([o1], 3)
    f = applyOps(f, [set(['slides', f.slides[2].id, 'objects'], [o2])]).root
    const j = setupEditor(f)
    const status = mount(<>{j.status.get('slides')}</>)
    const warn = status.querySelector<HTMLButtonElement>('.sl-status-warn')!
    expect(warn.textContent).toContain('2 overflows · this slide')
    expect(j.el.querySelectorAll('.sl-overflow-badge')).toHaveLength(1)
    click(warn)
    await act(async () => {})
    expect(stageLabel(j)).toMatch(/^Slide 3 of 3/)
    // From the last one it wraps to the first.
    await j.run('tools.overflow')
    expect(stageLabel(j)).toMatch(/^Slide 1 of 3/)
    expect(j.anchors()!.capture()).toMatchObject({ object: o1.id })
  })

  test('a single overflow elsewhere is singular and not marked for this slide', async () => {
    const f = deckWith([], 2)
    const g = applyOps(f, [set(['slides', f.slides[1].id, 'objects'], [overflowing()])]).root
    const j = setupEditor(g)
    const status = mount(<>{j.status.get('slides')}</>)
    expect(status.querySelector('.sl-status-warn')!.textContent).toMatch(/1 overflow$/)
  })

  test('the zoom control sets the stage zoom', () => {
    const j = setupEditor(blankSlides())
    const status = mount(<>{j.status.get('slides')}</>)
    const select = status.querySelector('select')
    if (select) {
      setValue(select, '1')
      expect(j.stage().style.width).toBe('1920px')
    } else {
      click(status.querySelector('button'))
      expect(j.registry.get('view.zoom')!.value!()).not.toBe('fit')
    }
  })
})

/* ───────────────────────── Stage editing ───────────────────────── */

describe('editing on the stage', () => {
  test('double-click a text box, type, and click away: one Edit text step', () => {
    const t = textBox('Hello', { x: 100, y: 100, w: 600, h: 80 })
    const j = setupEditor(deckWith([t]))
    dblclick(j.stage(), 200, 120)
    const editable = j.el.querySelector<HTMLElement>('[contenteditable="true"]')!
    expect(editable).toBeTruthy()
    act(() => {
      editable.innerHTML = '<div class="sl-p">Hello world</div>'
      editable.dispatchEvent(new Event('input', { bubbles: true }))
    })
    // Click on an empty part of the slide.
    pointer(j.stage(), 'pointerdown', 450, 400)
    pointer(j.stage(), 'pointerup', 450, 400)
    expect(j.el.querySelector('[contenteditable="true"]')).toBeNull()
    const tx = j.session.transactions.find((x) => x.label === 'Edit text')!
    expect(tx.group).toBe('text:' + t.id)
    expect(
      objectOf(j, t.id)
        .text!.paragraphs[0].runs.map((r) => r.text)
        .join(''),
    ).toBe('Hello world')
  })

  test('double-click a table and type in a cell: Edit table', () => {
    const table = { ...makeTable(2, 2, blankSlides().size), x: 100, y: 100 }
    const j = setupEditor(deckWith([table]))
    dblclick(j.stage(), table.x + 20, table.y + 20)
    const cell = j.el.querySelector<HTMLInputElement>('input[data-cell="0:0"]')!
    expect(cell).toBeTruthy()
    setValue(cell, 'Name')
    expect(objectOf(j, table.id).table!.rows[0][0]).toBe('Name')
    expect(lastTx(j)).toMatchObject({ label: 'Edit table', group: 'table:' + table.id })
  })

  test('selecting another object leaves crop mode', async () => {
    const img: SlideObject = {
      ...shape(100, 100, 400, 300),
      type: 'image',
      shape: undefined,
      image: { item: 'i', crop: { l: 0, t: 0, r: 0, b: 0 }, mask: 'none' },
    }
    const other = shape(1200, 700, 200, 100)
    const j = setupEditor(deckWith([img, other]))
    select(j, [img.id])
    await j.run('format.crop')
    expect(j.el.querySelector('[data-handle="crop-r"]')).toBeTruthy()
    pointer(j.stage(), 'pointerdown', 650, 375)
    pointer(j.stage(), 'pointerup', 650, 375)
    expect(j.el.querySelector('[data-handle="crop-r"]')).toBeNull()
    expect(j.anchors()!.capture()).toMatchObject({ object: other.id })
  })

  test('editing and cropping end when their object is removed by someone else', async () => {
    const t = textBox('Hello')
    const img: SlideObject = {
      ...shape(900, 600, 400, 300),
      type: 'image',
      shape: undefined,
      image: { item: 'i', crop: { l: 0, t: 0, r: 0, b: 0 }, mask: 'none' },
    }
    const j = setupEditor(deckWith([t, img]))
    select(j, [t.id])
    await j.run('object.editText')
    expect(j.el.querySelector('[contenteditable="true"]')).toBeTruthy()
    const target = () => slideTarget(j.session.model.slides[0])
    act(() => j.session.apply({ ops: deleteObjects(target(), [t.id]), label: 'remote' }))
    expect(j.el.querySelector('[contenteditable="true"]')).toBeNull()
    select(j, [img.id])
    await j.run('format.crop')
    act(() => j.session.apply({ ops: deleteObjects(target(), [img.id]), label: 'remote' }))
    expect(j.registry.get('format.crop')!.checked!()).toBe(false)
  })

  test('when the current slide is deleted elsewhere the editor shows its neighbour', async () => {
    const j = setupEditor(deckWith([], 3))
    await j.run('slide.next')
    await j.run('slide.next')
    const ids = j.session.model.slides.map((s) => s.id)
    act(() => j.session.apply({ ops: deleteSlides(j.session.model, [ids[2]]).ops, label: 'remote' }))
    expect(stageLabel(j)).toMatch(/^Slide 2 of 2/)
    expect(j.el.querySelector('.sl-film-item.is-active')!.getAttribute('data-slide')).toBe(ids[1])
  })
})

/* ───────────────────────── Presence ───────────────────────── */

describe('collaborators', () => {
  test('presence is published and peers’ selections are outlined on the stage', () => {
    const a = shape(100, 100, 200, 100, { rotation: 30 })
    const b = shape(600, 100)
    const j = setupEditor(deckWith([a, b], 2))
    const s1 = j.session.model.slides[0].id
    const setPresence = vi.fn()
    const peers = [
      {
        client: 'c1',
        name: 'Ana',
        color: '#f00',
        location: { slide: s1 },
        selection: { objects: [a.id, 'gone'] },
      },
      { client: 'c2', name: 'Bo', color: '#00f', location: { slide: s1 } },
      {
        client: 'c3',
        name: 'Cy',
        color: '#0f0',
        location: { slide: 'other' },
        selection: { objects: [b.id] },
      },
    ] as unknown as Peer[]
    j.session.live = { setPresence, peers } as never
    rerender(j)
    expect(setPresence).toHaveBeenLastCalledWith({ location: { slide: s1 }, selection: { objects: [] } })
    const outlines = j.el.querySelectorAll<HTMLElement>('.sl-peer')
    expect(outlines).toHaveLength(1)
    expect(outlines[0].textContent).toBe('Ana')
    expect(outlines[0].style.transform).toBe('rotate(30deg)')
    select(j, [b.id])
    expect(setPresence).toHaveBeenLastCalledWith({
      location: { slide: s1 },
      selection: { objects: [b.id] },
    })
    expect(j.el.querySelectorAll('.sl-film-peers span')).toHaveLength(2)
  })
})

/* ───────────────────────── Notes and zoom ───────────────────────── */

describe('notes height and fit zoom', () => {
  test('the notes height is remembered', () => {
    localStorage.setItem('devdrive:slides:notes-height', '300')
    const j = setupEditor(blankSlides())
    const notes = () => j.el.querySelector<HTMLElement>('.sl-notes')!
    expect(notes().style.height).toBe('300px')
    key(j.el.querySelector('.sl-notes-split')!, 'ArrowUp')
    expect(notes().style.height).toBe('316px')
    expect(localStorage.getItem('devdrive:slides:notes-height')).toBe('316')
  })

  test('unavailable storage falls back to the default height', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const j = setupEditor(blankSlides())
    expect(j.el.querySelector<HTMLElement>('.sl-notes')!.style.height).toBe('150px')
    key(j.el.querySelector('.sl-notes-split')!, 'ArrowDown')
    expect(j.el.querySelector<HTMLElement>('.sl-notes')!.style.height).toBe('134px')
  })

  test('fit zoom follows the work area', () => {
    const restore = FakeResizeObserver.install()
    try {
      const j = setupEditor(blankSlides())
      const viewport = j.el.querySelector<HTMLElement>('.sl-viewport')!
      act(() => FakeResizeObserver.resize(viewport, 1000 + 64, 800))
      expect(parseFloat(j.stage().style.width)).toBeCloseTo(1000, 0)
      // A zero-size area (hidden) keeps the last fit.
      act(() => FakeResizeObserver.resize(viewport, 0, 0))
      expect(parseFloat(j.stage().style.width)).toBeCloseTo(1000, 0)
    } finally {
      restore()
    }
  })

  test('fit zoom is measured once when ResizeObserver is unavailable', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 1024 })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 900 })
    try {
      const j = setupEditor(blankSlides())
      expect(parseFloat(j.stage().style.width)).toBeLessThan(1024)
      expect(parseFloat(j.stage().style.width)).toBeGreaterThan(500)
    } finally {
      delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth
      delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight
    }
  })
})

describe('transition preview', () => {
  test('an animation ending inside the stage does not end the preview', () => {
    let f = blankSlides()
    f = applyOps(f, [
      set(['slides', f.slides[0].id, 'transition'], { type: 'fade', duration: 300 }),
    ]).root
    const j = setupEditor(f)
    click(buttonNamed(j.panel('motion'), 'Preview on the slide'))
    const wrap = j.el.querySelector<HTMLElement>('.sl-stage-wrap')!
    expect(wrap.className).toMatch(/sl-tr-fade/)
    for (const type of ['animationend', 'webkitAnimationEnd']) fire(j.stage(), type)
    expect(wrap.className).toMatch(/sl-tr-fade/)
    for (const type of ['animationend', 'webkitAnimationEnd']) fire(wrap, type)
    expect(j.el.querySelector<HTMLElement>('.sl-stage-wrap')!.className).not.toMatch(/sl-tr-/)
  })
})

describe('more panel and stage wiring', () => {
  test('the motion panel sets transitions and adds animations as undoable steps', () => {
    const a = shape(100, 100)
    const j = setupEditor(deckWith([a]))
    const panel = j.panel('motion')
    const effect = [...panel.querySelectorAll('select')].find((x) =>
      [...x.options].some((o) => o.value === 'fade' && x.getAttribute('aria-label') !== 'Effect'),
    )!
    setValue(effect, 'fade')
    expect(j.session.model.slides[0].transition).toMatchObject({ type: 'fade' })
    select(j, [a.id])
    j.refreshPanels()
    click(buttonNamed(panel, 'Add'))
    expect(j.session.model.slides[0].animations).toHaveLength(1)
    expect(lastTx(j).label).toBe('Add animation')
  })

  test('the properties panel changes the font of the selected text', () => {
    const t = textBox('Hi')
    const j = setupEditor(deckWith([t]))
    select(j, [t.id])
    const panel = j.panel('properties')
    const font = [...panel.querySelectorAll('select')].find((x) =>
      [...x.options].some((o) => o.textContent === 'Theme font'),
    )!
    const choice = [...font.options].find((o) => o.value)!.value
    setValue(font, choice)
    expect(objectOf(j, t.id).text!.paragraphs[0].runs[0].font).toBe(choice)
  })

  test('dragging thumbnails in the filmstrip moves the slides', () => {
    const j = setupEditor(deckWith([], 4))
    const ids = j.session.model.slides.map((s) => s.id)
    const list = j.el.querySelector<HTMLElement>('.sl-film-list')!
    act(() => {
      j.el
        .querySelector(`[data-slide="${ids[1]}"]`)!
        .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: true }))
    })
    pointer(j.el.querySelector(`[data-slide="${ids[0]}"]`)!, 'pointerdown', 0, 10)
    pointer(list, 'pointermove', 0, 4 * 114.5 + 6)
    pointer(list, 'pointerup', 0, 4 * 114.5 + 6)
    expect(j.session.model.slides.map((s) => s.id)).toEqual([ids[2], ids[3], ids[0], ids[1]])
    expect(lastTx(j).label).toBe('Move slides')
    // A single slide.
    pointer(j.el.querySelector(`[data-slide="${ids[3]}"]`)!, 'pointerdown', 0, 10)
    pointer(list, 'pointermove', 0, 6)
    pointer(list, 'pointerup', 0, 6)
    expect(j.session.model.slides[0].id).toBe(ids[3])
    expect(lastTx(j).label).toBe('Move slide')
  })

  test('dragging a shape on the stage is one Move step; notes typing is grouped per slide', () => {
    const a = shape(100, 100)
    const j = setupEditor(deckWith([a]))
    pointer(j.stage(), 'pointerdown', 100, 75)
    pointer(j.stage(), 'pointermove', 150, 75)
    pointer(j.stage(), 'pointerup', 150, 75)
    expect(objectOf(j, a.id).x).toBe(200)
    expect(lastTx(j).label).toBe('Move')
    const notes = j.el.querySelector<HTMLTextAreaElement>('.sl-notes-text')!
    setValue(notes, 'Say hi')
    expect(j.session.model.slides[0].notes).toBe('Say hi')
    expect(lastTx(j).group).toBe('notes:' + j.session.model.slides[0].id)
  })
})
