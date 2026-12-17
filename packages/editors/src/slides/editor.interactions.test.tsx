// @vitest-environment jsdom
// SlidesEditor interactions beyond single commands: images from Drive (insert, replace, background,
// placeholders), clipboard copy/cut/paste of objects and slides, stage and filmstrip keyboard
// routing, rehearsal timings, comment anchors and badges, and find/replace through the shell adapter.
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import { applyOps, set } from '../model/ops'
import type { SlidesFile } from '../model/v2'
import {
  actEnvironment,
  buttonNamed,
  click,
  flush,
  IMAGE_ID,
  key,
  setupEditor,
  stubImages,
  unmountAll,
  type EditorHarness,
} from './dom.test-utils'
import { FRAGMENT_MIME } from './clipboard'
import { deckWith, lastTx, objectOf, select, shape, stageLabel, textBox } from './editor.test-utils'
import { insertSlide, setParagraphs, slideTarget } from './edits'
import { deterministicIds } from './testkit'

beforeAll(() => {
  actEnvironment()
  stubImages()
})
let restoreIds: () => void
beforeEach(() => {
  restoreIds = deterministicIds()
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
const image = (x = 100, y = 100, w = 400, h = 300, item = 'old-image') => ({
  ...shape(x, y, w, h),
  type: 'image' as const,
  shape: undefined,
  image: { item, crop: { l: 0, t: 0, r: 0, b: 0 }, mask: 'none' as const },
})
/** Screen point for a slide point at the default fit zoom (0.5) on a stage at the origin. */
const at = (x: number, y: number) => ({ clientX: x * 0.5, clientY: y * 0.5 })
function dblclick(el: Element, x: number, y: number) {
  act(() => {
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, ...at(x, y) }))
  })
}

/* ───────────────────────── Images ───────────────────────── */

describe('images from Drive', () => {
  test('Insert › Image uses the shell picker, keeps the natural aspect and prompts for alt text', async () => {
    const pickAsset = vi.fn(async () => ({ id: IMAGE_ID, name: 'Harbour.jpg', head: 1, kind: 'file' }))
    const j = setupEditor(deckWith([]), { pickAsset })
    await j.run('insert.image')
    await flush()
    expect(pickAsset).toHaveBeenCalledWith({ accept: 'image', title: 'Insert image from Drive' })
    const img = objs(j).at(-1)!
    expect(img.image!.item).toBe(IMAGE_ID)
    expect(img.w / img.h).toBeCloseTo(4 / 3, 2)
    const note = j.notes.at(-1)!
    expect(note.message).toMatch(/^Image inserted/)
    act(() => note.action!.run())
    expect(j.opened).toEqual(['properties'])
    // A cancelled picker inserts nothing.
    pickAsset.mockResolvedValueOnce(null as never)
    const n = j.session.transactions.length
    await j.run('insert.image')
    await flush()
    expect(j.session.transactions.length).toBe(n)
  })

  test('without the shell picker the editor’s own picker is used and can be closed', async () => {
    const j = setupEditor(deckWith([]), { pickAsset: null })
    await j.run('insert.image')
    const dialog = () => document.querySelector('.sl-dialog')
    expect(dialog()!.getAttribute('aria-label')).toBe('Insert image from Drive')
    click(dialog()!.querySelector('.sl-dialog-close'))
    expect(dialog()).toBeNull()
    await j.run('insert.image')
    click(dialog()!.querySelector('.sl-image-grid button'))
    await flush()
    expect(dialog()).toBeNull()
    expect(objs(j).at(-1)!.image!.item).toBe(IMAGE_ID)
    expect(lastTx(j).label).toBe('Insert image')
  })

  test('Replace… keeps the image box and cover-crops the new picture; the background image applies to the slide', async () => {
    const old = image(100, 100, 400, 400)
    const pickAsset = vi.fn(async () => ({ id: IMAGE_ID, name: 'Harbour.jpg', head: 1, kind: 'file' }))
    const j = setupEditor(deckWith([old]), { pickAsset })
    select(j, [old.id])
    const panel = j.panel('properties')
    click(buttonNamed(panel, 'Replace…'))
    await flush()
    expect(pickAsset).toHaveBeenLastCalledWith({ accept: 'image', title: 'Replace image' })
    const replaced = objectOf(j, old.id)
    expect(replaced.image!.item).toBe(IMAGE_ID)
    expect([replaced.x, replaced.y, replaced.w, replaced.h]).toEqual([100, 100, 400, 400])
    // 4:3 into a square: the sides are cropped equally.
    expect(replaced.image!.crop.l).toBeCloseTo(1 / 8)
    expect(replaced.image!.crop.r).toBeCloseTo(1 / 8)
    expect(lastTx(j).label).toBe('Replace image')

    select(j, [])
    j.refreshPanels()
    click(buttonNamed(panel, 'Choose…'))
    await flush()
    expect(pickAsset).toHaveBeenLastCalledWith({ accept: 'image', title: 'Background image' })
    expect(j.session.model.slides[0].background).toMatchObject({ image: IMAGE_ID })
    expect(lastTx(j).label).toBe('Background image')
  })

  test('the editor’s picker is titled for replace and background requests', async () => {
    const old = image()
    const j = setupEditor(deckWith([old]), { pickAsset: null })
    select(j, [old.id])
    const panel = j.panel('properties')
    click(buttonNamed(panel, 'Replace…'))
    expect(document.querySelector('.sl-dialog')!.getAttribute('aria-label')).toBe('Replace image')
    click(document.querySelector('.sl-dialog-close'))
    select(j, [])
    j.refreshPanels()
    click(buttonNamed(panel, 'Choose…'))
    expect(document.querySelector('.sl-dialog')!.getAttribute('aria-label')).toBe('Background image')
  })

  test('double-clicking an empty image placeholder fills it in place; a chart placeholder explains how', async () => {
    let f = blankSlides()
    const imageLayout = f.layouts.find((l) => l.id === 'layout-image')!
    const chartLayout = f.layouts.find((l) => l.id === 'layout-chart')!
    f = applyOps(f, insertSlide(f, f.slides[0].id, imageLayout.id).ops).root
    f = applyOps(f, insertSlide(f, f.slides[1].id, chartLayout.id).ops).root
    const j = setupEditor(f)
    await j.run('slide.next')
    const ph = objs(j, 1).find((o) => o.placeholder === 'image')!
    const index = objs(j, 1).indexOf(ph)
    dblclick(j.stage(), ph.x + 10, ph.y + 10)
    await flush()
    const filled = objs(j, 1)[index]
    expect(filled.id).not.toBe(ph.id)
    expect(filled).toMatchObject({
      type: 'image',
      placeholder: 'image',
      x: ph.x,
      y: ph.y,
      w: ph.w,
      h: ph.h,
    })
    expect(filled.image!.item).toBe(IMAGE_ID)
    expect(lastTx(j).label).toBe('Insert image')
    expect(j.notes.at(-1)!.message).toMatch(/^Image inserted/)

    await j.run('slide.next')
    const chart = objs(j, 2).find((o) => o.placeholder === 'chart')!
    dblclick(j.stage(), chart.x + 10, chart.y + 10)
    const note = j.notes.at(-1)!
    expect(note.message).toMatch(/^Copy a chart in Sheets/)
    await act(async () => note.action!.run())
    expect(objs(j, 2).at(-1)!.type).toBe('chart')
  })

  test('read-only viewers can select a placeholder but not fill it', async () => {
    let f = blankSlides()
    f = applyOps(f, insertSlide(f, f.slides[0].id, 'layout-image').ops).root
    const pickAsset = vi.fn(async () => null)
    const j = setupEditor(f, { readOnly: true, pickAsset })
    j.registry.can = (r) => r !== 'edit'
    await j.run('slide.next')
    const ph = objs(j, 1).find((o) => o.placeholder === 'image')!
    dblclick(j.stage(), ph.x + 10, ph.y + 10)
    await flush()
    expect(pickAsset).not.toHaveBeenCalled()
    expect(j.anchors()!.capture()).toMatchObject({ object: ph.id })
  })
})

/* ───────────────────────── Clipboard ───────────────────────── */

function clip(type: 'copy' | 'cut' | 'paste', data: Record<string, string> = {}, files: string[] = []) {
  const store: Record<string, string> = { ...data }
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(e, 'clipboardData', {
    value: {
      getData: (t: string) => store[t] ?? '',
      setData: (t: string, v: string) => void (store[t] = v),
      items: files.map((t) => ({ kind: 'file', type: t })),
    },
  })
  const target = document.activeElement ?? document.body
  act(() => void target.dispatchEvent(e))
  return { prevented: e.defaultPrevented, store }
}

describe('clipboard', () => {
  test('copy and paste objects on the stage; repeated pastes cascade', async () => {
    const a = shape(100, 100)
    const j = setupEditor(deckWith([a]))
    act(() => j.stage().focus())
    // Nothing selected: the browser handles the copy.
    expect(clip('copy').prevented).toBe(false)
    select(j, [a.id])
    act(() => j.stage().focus())
    const copied = clip('copy')
    expect(copied.prevented).toBe(true)
    expect(JSON.parse(copied.store[FRAGMENT_MIME]).objects).toHaveLength(1)
    expect(copied.store['text/html']).toBeDefined()
    clip('paste', copied.store)
    clip('paste', copied.store)
    const pasted = objs(j).slice(1)
    expect(pasted.map((o) => [o.x, o.y])).toEqual([
      [120, 120],
      [140, 140],
    ])
    expect(lastTx(j).label).toBe('Paste')
    // Cut copies and deletes the selection.
    select(j, [a.id])
    act(() => j.stage().focus())
    const cut = clip('cut')
    expect(cut.prevented).toBe(true)
    expect(objs(j).some((o) => o.id === a.id)).toBe(false)
  })

  test('copy, cut and paste slides from the filmstrip', async () => {
    const f = deckWith([shape(10, 10)], 3)
    const ids = f.slides.map((s) => s.id)
    const j = setupEditor(f)
    const active = () => j.el.querySelector<HTMLElement>('.sl-film-item.is-active')!
    act(() => active().focus())
    const copied = clip('copy')
    expect(JSON.parse(copied.store[FRAGMENT_MIME]).slides).toHaveLength(1)
    clip('paste', copied.store)
    expect(j.session.model.slides).toHaveLength(4)
    expect(lastTx(j).label).toBe('Paste slide')
    expect(stageLabel(j)).toMatch(/^Slide 2 of 4/)
    // Mod-select a second slide and cut both.
    act(() => {
      j.el
        .querySelector(`[data-slide="${ids[2]}"]`)!
        .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: true }))
    })
    act(() => active().focus())
    const cut = clip('cut')
    expect(JSON.parse(cut.store[FRAGMENT_MIME]).slides).toHaveLength(2)
    expect(j.session.model.slides).toHaveLength(2)
    expect(lastTx(j).label).toBe('Delete slides')
    act(() => active().focus())
    clip('paste', cut.store)
    expect(lastTx(j).label).toBe('Paste slides')
  })

  test('pasted text becomes a text box; images explain how to insert from Drive', async () => {
    const pickAsset = vi.fn(async () => null)
    const j = setupEditor(deckWith([]), { pickAsset })
    act(() => j.stage().focus())
    clip('paste', { 'text/plain': 'Hello from the clipboard' })
    expect(objs(j)[0].text!.paragraphs[0].runs[0].text).toBe('Hello from the clipboard')
    clip('paste', {}, ['image/png'])
    const note = j.notes.at(-1)!
    expect(note.message).toMatch(/upload it to Drive/)
    act(() => note.action!.run())
    expect(pickAsset).toHaveBeenCalled()
    // An empty clipboard does nothing.
    const n = j.session.transactions.length
    clip('paste', {})
    expect(j.session.transactions.length).toBe(n)
  })

  test('pasting a chart from Sheets explains the snapshot', () => {
    const j = setupEditor(deckWith([]))
    act(() => j.stage().focus())
    const chart = {
      v: 1,
      source: { item: 'sheet-1', kind: 'sheet', name: 'Budget' },
      chart: {
        spec: { type: 'column', title: 'Revenue', colors: [] },
        data: { labels: ['Q1'], series: [{ name: 'Revenue', values: [10] }] },
      },
    }
    clip('paste', { [FRAGMENT_MIME]: JSON.stringify(chart) })
    expect(j.notes.at(-1)!.message).toMatch(/chart snapshot/)
  })

  test('copying is blocked when the file turns it off', () => {
    const a = shape(100, 100)
    const j = setupEditor(deckWith([a]))
    j.session.caps = { ...j.session.caps, copy: false }
    select(j, [a.id])
    act(() => j.stage().focus())
    const r = clip('copy')
    expect(r.prevented).toBe(true)
    expect(r.store[FRAGMENT_MIME]).toBeUndefined()
    expect(j.notes.at(-1)!.message).toBe('Copying is turned off for this file.')
  })

  test('the clipboard is left alone in text fields, outside the editor, while presenting and when read-only', async () => {
    const a = shape(100, 100)
    const j = setupEditor(deckWith([a]))
    const fragment = { [FRAGMENT_MIME]: JSON.stringify({ v: 1, objects: [a] }) }
    // Notes text field.
    act(() => j.el.querySelector<HTMLElement>('.sl-notes-text')!.focus())
    expect(clip('paste', fragment).prevented).toBe(false)
    // Outside the editor.
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    act(() => outside.focus())
    expect(clip('paste', fragment).prevented).toBe(false)
    // No clipboard data.
    act(() => j.stage().focus())
    act(() => void j.stage().dispatchEvent(new Event('paste', { bubbles: true, cancelable: true })))
    expect(objs(j)).toHaveLength(1)
    // While presenting.
    await j.run('slide.present')
    act(() => j.stage().focus())
    expect(clip('paste', fragment).prevented).toBe(false)
    key(window, 'Escape')
    expect(document.querySelector('.sl-present')).toBeNull()
    // Read-only.
    j.session.readOnly = true
    act(() => j.session.listeners.forEach((l) => l()))
    act(() => j.stage().focus())
    expect(clip('paste', fragment).prevented).toBe(false)
    expect(objs(j)).toHaveLength(1)
  })

  test('slides cannot be pasted while editing layouts; objects paste into the layout', async () => {
    const f = deckWith([shape(10, 10)], 2)
    const j = setupEditor(f)
    act(() => j.el.querySelector<HTMLElement>('.sl-film-item.is-active')!.focus())
    const copied = clip('copy')
    const slidesOnly = JSON.parse(copied.store[FRAGMENT_MIME])
    delete slidesOnly.objects
    await j.run('slide.editMaster')
    act(() => j.stage().focus())
    const n = j.session.transactions.length
    clip('paste', { [FRAGMENT_MIME]: JSON.stringify(slidesOnly) })
    expect(j.session.transactions.length).toBe(n)
    clip('paste', { 'text/plain': 'Layout note' })
    expect(lastTx(j).after!.selection).toMatchObject({ layout: expect.any(String) })
  })
})

/* ───────────────────────── Keyboard routing ───────────────────────── */

describe('keyboard', () => {
  test('stage shortcuts run canvas commands; unknown and handled keys are ignored', () => {
    const a = shape(100, 100)
    const j = setupEditor(deckWith([a]))
    select(j, [a.id])
    key(j.stage(), 'ArrowRight')
    expect(objectOf(j, a.id).x).toBe(101)
    key(j.stage(), 'ArrowDown', { shiftKey: true })
    expect(objectOf(j, a.id).y).toBe(110)
    key(j.stage(), 'q')
    expect(objectOf(j, a.id)).toMatchObject({ x: 101, y: 110 })
  })

  test('filmstrip keys delete, duplicate and move slides and keep focus on the active thumbnail', async () => {
    const f = deckWith([], 3)
    const ids = f.slides.map((s) => s.id)
    const j = setupEditor(f)
    const order = () => j.session.model.slides.map((s) => s.id)
    const active = () => j.el.querySelector<HTMLElement>('.sl-film-item.is-active')!
    const press = async (k: string, opts: KeyboardEventInit = {}) => {
      act(() => active().focus())
      key(active(), k, opts)
      await flush()
    }
    await press('ArrowDown', { ctrlKey: true })
    expect(order()).toEqual([ids[1], ids[0], ids[2]])
    expect(document.activeElement).toBe(active())
    await press('ArrowDown', { ctrlKey: true, shiftKey: true })
    expect(order()).toEqual([ids[1], ids[2], ids[0]])
    await press('ArrowUp', { metaKey: true, shiftKey: true })
    expect(order()).toEqual([ids[0], ids[1], ids[2]])
    await press('ArrowDown')
    await press('ArrowUp', { ctrlKey: true })
    expect(order()).toEqual([ids[1], ids[0], ids[2]])
    await press('d', { ctrlKey: true })
    expect(j.session.model.slides).toHaveLength(4)
    await press('Backspace')
    expect(order()).toEqual([ids[1], ids[0], ids[2]])
    // Alt and composition keys are not slide commands.
    await press('Delete', { altKey: true })
    await press('Delete', { isComposing: true } as KeyboardEventInit)
    expect(j.session.model.slides).toHaveLength(3)
  })
})

/* ───────────────────────── Rehearsal ───────────────────────── */

describe('rehearsing timings', () => {
  function rehearse(j: EditorHarness) {
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    return (ms: number) => void (now += ms)
  }

  test('a rehearsal offers to keep its timings; editors save them to the deck', async () => {
    const j = setupEditor(deckWith([], 2))
    const tick = rehearse(j)
    await j.run('slide.rehearse')
    expect(document.querySelector('.sl-rehearse')).toBeTruthy()
    tick(3000)
    key(window, 'ArrowRight')
    tick(5000)
    key(window, 'Escape')
    const note = j.notes.find((n) => n.message.startsWith('Rehearsal recorded'))!
    expect(note.message).toBe('Rehearsal recorded · 0:08 total.')
    act(() => note.action!.run())
    expect(lastTx(j).label).toBe('Apply rehearsed timings')
    expect(j.session.model.slides.map((s) => s.transition?.advance)).toEqual([3000, 5000])
    expect(j.registry.state(j.registry.get('slide.clearTimings')!)).toBe(true)
  })

  test('viewers keep rehearsed timings for this session only', async () => {
    const j = setupEditor(deckWith([], 2), { readOnly: true })
    j.registry.can = (r) => r !== 'edit'
    const tick = rehearse(j)
    await j.run('slide.rehearse')
    tick(2000)
    key(window, 'Escape')
    const note = j.notes.find((n) => n.message.startsWith('Rehearsal recorded'))!
    act(() => note.action!.run())
    expect(j.session.transactions).toHaveLength(0)
    expect(j.registry.state(j.registry.get('slide.clearTimings')!)).toBe(true)
    await j.run('slide.clearTimings')
    expect(j.session.transactions).toHaveLength(0)
    expect(j.registry.state(j.registry.get('slide.clearTimings')!)).toBe('No rehearsed timings in use')
  })

  test('presenter view opens the presenter window and exiting returns focus to the stage', async () => {
    const open = vi.fn(() => null)
    vi.stubGlobal('open', open)
    const j = setupEditor(deckWith([], 2))
    // Focus was on a control that is gone by the time the presentation ends.
    const button = document.createElement('button')
    document.body.appendChild(button)
    act(() => button.focus())
    await j.run('slide.presenterView')
    expect(document.querySelector('.sl-present')).toBeTruthy()
    expect(open).toHaveBeenCalled()
    button.remove()
    key(window, 'Escape')
    expect(document.activeElement).toBe(j.stage())
  })
})

/* ───────────────────────── Comment anchors ───────────────────────── */

describe('comment anchors', () => {
  test('reveal ignores other kinds and missing slides, and drops objects not on the slide', () => {
    const a = shape(100, 100)
    const j = setupEditor(deckWith([a], 2))
    const s2 = j.session.model.slides[1].id
    const anchors = j.anchors()!
    act(() => anchors.reveal({ v: 1, kind: 'doc', from: 0, to: 1 } as never))
    act(() => anchors.reveal({ v: 1, kind: 'slides', slide: 'missing' }))
    expect(stageLabel(j)).toMatch(/^Slide 1 of 2/)
    act(() => anchors.reveal({ v: 1, kind: 'slides', slide: s2, object: a.id }))
    expect(stageLabel(j)).toMatch(/^Slide 2 of 2/)
    expect(anchors.capture()).toEqual({ v: 1, kind: 'slides', slide: s2 })
    expect(anchors.resolve({ v: 1, kind: 'slides', slide: s2 })).toMatchObject({ placed: true })
  })

  test('comment badges on objects and the slide open the comments panel', () => {
    const a = shape(100, 100)
    const j = setupEditor(deckWith([a]))
    const s = j.session.model.slides[0].id
    act(() =>
      j.anchors()!.highlight!([
        { id: 't1', target: { v: 1, kind: 'slides', slide: s, object: a.id }, active: false },
        { id: 't2', target: { v: 1, kind: 'slides', slide: s, object: a.id }, active: false },
        { id: 't3', target: { v: 1, kind: 'slides', slide: s }, active: true },
        { id: 't4', target: { v: 1, kind: 'slides', slide: s, object: 'gone' }, active: false },
      ]),
    )
    const badge = j.el.querySelector<HTMLElement>('.sl-badge')!
    expect(badge.getAttribute('aria-label')).toBe('2 comments on shape')
    expect(j.el.querySelectorAll('.sl-badge')).toHaveLength(1)
    // Pressing the badge does not start a drag on the stage.
    act(() => void badge.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    click(badge)
    expect(j.opened).toEqual(['threads'])
    expect(j.anchors()!.capture()).toMatchObject({ object: a.id })
    const slideBadge = j.el.querySelector<HTMLElement>('.sl-slide-badge')!
    expect(slideBadge.className).toContain('is-active')
    click(slideBadge)
    expect(j.opened).toEqual(['threads', 'threads'])
    // The filmstrip shows the count too.
    expect(j.el.querySelector('.sl-film-badge')).toBeTruthy()
  })

  test('the anchor adapter is removed on unmount', () => {
    const j = setupEditor(blankSlides())
    expect(j.anchors()).not.toBeNull()
    unmountAll()
    expect(j.anchors()).toBeNull()
  })
})

/* ───────────────────────── Find and replace ───────────────────────── */

describe('find and replace', () => {
  function findDeck(): SlidesFile {
    let f = deckWith([textBox('alpha one')], 3)
    const s2 = f.slides[1],
      s3 = f.slides[2]
    const t2 = s2.objects.find((o) => o.placeholder === 'title')!
    f = applyOps(f, [
      ...setParagraphs(slideTarget(s2), t2.id, [{ runs: [{ text: 'alpha two' }] }]),
      set(['slides', s3.id, 'notes'], 'say alpha'),
    ]).root
    return f
  }

  test('search starts at the current slide, wraps with next and previous, and reveals notes', async () => {
    const j = setupEditor(findDeck())
    await j.run('slide.next')
    await j.run('slide.notes')
    expect(j.el.querySelector('.sl-notes-text')).toBeNull()
    const find = j.find()!
    let n = 0
    act(() => void (n = find.search('alpha', { caseSensitive: false, wholeWord: false })))
    expect(n).toBe(3)
    expect(find.current()).toBe(1)
    expect(stageLabel(j)).toMatch(/^Slide 2 of 3/)
    expect(j.el.querySelector('.sl-find-hit')).toBeTruthy()
    act(() => find.next())
    expect(stageLabel(j)).toMatch(/^Slide 3 of 3/)
    // A notes match opens the notes.
    expect(j.el.querySelector('.sl-notes-text')).toBeTruthy()
    act(() => find.next())
    expect(find.current()).toBe(0)
    expect(stageLabel(j)).toMatch(/^Slide 1 of 3/)
    act(() => find.previous())
    expect(find.current()).toBe(2)
    act(() => find.clear())
    expect(find.current()).toBe(-1)
    expect(j.el.querySelector('.sl-find-hit')).toBeNull()
  })

  test('replace one match at a time, then nothing is left to replace', () => {
    const j = setupEditor(findDeck())
    const find = j.find()!
    act(() => void find.search('alpha', { caseSensitive: true, wholeWord: true }))
    act(() => find.replace!('beta'))
    expect(lastTx(j).label).toBe('Replace')
    expect(objs(j)[0].text!.paragraphs[0].runs[0].text).toBe('beta one')
    act(() => find.replace!('beta'))
    act(() => find.replace!('beta'))
    expect(j.session.model.slides[2].notes).toBe('say beta')
    expect(find.current()).toBe(-1)
    const n = j.session.transactions.length
    act(() => find.replace!('beta'))
    act(() => find.next())
    act(() => find.previous())
    expect(j.session.transactions.length).toBe(n)
    let r = -1
    act(() => void (r = find.replaceAll!('x')))
    expect(r).toBe(0)
  })

  test('replace all is one step and clears the matches', () => {
    const j = setupEditor(findDeck())
    const find = j.find()!
    act(() => void find.search('alpha', { caseSensitive: false, wholeWord: false }))
    let r = -1
    act(() => void (r = find.replaceAll!('omega')))
    expect(r).toBe(3)
    expect(lastTx(j).label).toBe('Replace all')
    expect(j.session.steps()).toBe(1)
    expect(find.current()).toBe(-1)
    expect(j.session.model.slides[2].notes).toBe('say omega')
  })

  test('searching for nothing found and read-only sessions change nothing', () => {
    const j = setupEditor(findDeck(), { readOnly: true })
    const find = j.find()!
    let n = -1
    act(() => void (n = find.search('zzz', { caseSensitive: false, wholeWord: false })))
    expect(n).toBe(0)
    expect(find.current()).toBe(-1)
    act(() => void find.search('alpha', { caseSensitive: false, wholeWord: false }))
    act(() => find.replace!('beta'))
    let r = -1
    act(() => void (r = find.replaceAll!('beta')))
    expect(r).toBe(0)
    expect(j.session.transactions).toHaveLength(0)
  })
})
