// @vitest-environment jsdom
// Insertable objects and their dialogs: sizes and placement of new objects, cover-cropping images into
// boxes, connectors between objects, image loading, and the dialog focus trap, image search and
// table size form.
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import { actEnvironment, click, key, mount, pointer, setValue, unmountAll } from './dom.test-utils'
import {
  Dialog,
  ImagePicker,
  TablePicker,
  imageSrc,
  isImageItem,
  loadNatural,
  makeChart,
  makeConnector,
  makeImage,
  makeLine,
  makeShape,
  makeTable,
  makeTextBox,
} from './Insert'
import { item } from './dom.test-utils'
import type { SceneObject } from './scene'
import { deterministicIds } from './testkit'

const size = blankSlides().size // 1920 x 1080

beforeAll(actEnvironment)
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

describe('new objects', () => {
  test('text boxes, shapes and lines are centered and carry no theme overrides', () => {
    const t = makeTextBox(size)
    expect(t).toMatchObject({ type: 'text', x: 600, y: 500, w: 720, h: 80, rotation: 0 })
    expect(t.text).toEqual({ paragraphs: [{ runs: [] }], autoHeight: true, valign: 'top' })
    expect(makeShape('ellipse', size)).toMatchObject({ shape: 'ellipse', w: 360, h: 360, x: 780 })
    expect(makeShape('arrowRight', size)).toMatchObject({ w: 480, h: 240 })
    expect(makeShape('rect', size)).toMatchObject({ w: 480, h: 320, x: 720, y: 380 })
    expect(makeLine(size)).toMatchObject({ x: 660, y: 540, w: 600, h: 0, line: { end: 'none' } })
    expect(makeLine(size, true).line).toEqual({ start: 'none', end: 'arrow' })
    const c = makeChart(size)
    expect(c).toMatchObject({ type: 'chart', w: 1080, h: 640, alt: 'Column chart' })
    expect(c.chart!.series[0].values).toEqual([12, 19, 15, 24])
  })

  test('tables clamp their rows and columns and fit inside the slide', () => {
    const t = makeTable(2, 3, size)
    expect(t.table!.rows).toEqual([
      ['', '', ''],
      ['', '', ''],
    ])
    expect(t.table!.header).toBe(true)
    expect([t.w, t.h]).toEqual([840, 144])
    const big = makeTable(500, 0, size)
    expect(big.table!.rows).toHaveLength(200)
    expect(big.table!.rows[0]).toHaveLength(1)
    expect(big.h).toBe(size.height - 240)
    expect(makeTable(1, 80, size).table!.rows[0]).toHaveLength(50)
  })

  test('connectors join the facing edges and record flips for leftward and upward links', () => {
    const box = (id: string, x: number, y: number) =>
      ({ id, x, y, w: 100, h: 100, rotation: 0 }) as SceneObject
    const right = makeConnector(box('a', 0, 0), box('b', 300, 0))
    expect(right).toMatchObject({ type: 'line', x: 100, y: 50, w: 200, h: 0 })
    expect(right.line).toEqual({ start: 'none', end: 'arrow', from: 'a', to: 'b' })
    const back = makeConnector(box('a', 300, 300), box('b', 0, 0))
    expect(back.line).toMatchObject({ from: 'a', to: 'b', flipX: true, flipY: true })
  })

  test('images fit the slide with their natural aspect, or wait for it', () => {
    const wide = makeImage('img', size, { width: 4000, height: 1000 })
    expect([wide.w, wide.h]).toEqual([1152, 288])
    expect(wide.image).toEqual({ item: 'img', crop: { l: 0, t: 0, r: 0, b: 0 }, mask: 'none' })
    // Small pictures grow at most 2x.
    const tiny = makeImage('img', size, { width: 100, height: 50 })
    expect([tiny.w, tiny.h]).toEqual([200, 100])
    // Unknown size: 16:9 at 60% width, flagged to take the natural aspect once loaded.
    const unknown = makeImage('img', size, null, undefined, 'Alt')
    expect([unknown.w, unknown.h]).toEqual([1152, 648])
    expect(unknown.image!.natural).toBe(true)
    expect(unknown.alt).toBe('Alt')
  })

  test('images placed into a box are cover-cropped around the center', () => {
    const into = { x: 10, y: 20, w: 400, h: 200, rotation: 15 }
    const wide = makeImage('img', size, { width: 800, height: 200 }, into)
    expect(wide).toMatchObject({ x: 10, y: 20, w: 400, h: 200, rotation: 15 })
    expect(wide.image!.crop).toEqual({ l: 0.25, t: 0, r: 0.25, b: 0 })
    const tall = makeImage('img', size, { width: 200, height: 200 }, into)
    expect(tall.image!.crop).toEqual({ l: 0, t: 0.25, r: 0, b: 0.25 })
    const noNatural = makeImage('img', size, undefined, into)
    expect(noNatural.image!.crop).toEqual({ l: 0, t: 0, r: 0, b: 0 })
  })
})

describe('Drive images', () => {
  test('only live image files count as images', () => {
    expect(isImageItem(item({ kind: 'file', name: 'a.JPG' }))).toBe(true)
    expect(isImageItem(item({ kind: 'file', name: 'a.webp' }))).toBe(true)
    expect(isImageItem(item({ kind: 'file', name: 'a.pdf' }))).toBe(false)
    expect(isImageItem(item({ kind: 'slides', name: 'a.png' }))).toBe(false)
    expect(isImageItem(item({ kind: 'file', name: 'a.png', trashed: '2026-01-01' as never }))).toBe(
      false,
    )
  })

  test('image URLs use the item head when known and fall back to the ID alone', () => {
    const known = item({ id: 'img-1', head: 7, kind: 'file', name: 'a.png' })
    expect(imageSrc([known], 'img-1')).toMatch(/download\/img-1\?v=7$/)
    expect(imageSrc([known], 'other')).toMatch(/download\/other\?v=0$/)
  })

  test('loadNatural reports the size, null on errors, empty images and timeouts', async () => {
    vi.useFakeTimers()
    let behave: 'load' | 'empty' | 'error' | 'hang' = 'load'
    class FakeImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      naturalWidth = 0
      naturalHeight = 0
      set src(_: string) {
        if (behave === 'load') {
          this.naturalWidth = 640
          this.naturalHeight = 480
          queueMicrotask(() => this.onload?.())
        } else if (behave === 'empty') queueMicrotask(() => this.onload?.())
        else if (behave === 'error') queueMicrotask(() => this.onerror?.())
      }
    }
    vi.stubGlobal('Image', FakeImage)
    await expect(loadNatural('x')).resolves.toEqual({ width: 640, height: 480 })
    behave = 'empty'
    await expect(loadNatural('x')).resolves.toBeNull()
    behave = 'error'
    await expect(loadNatural('x')).resolves.toBeNull()
    behave = 'hang'
    const p = loadNatural('x', 1000)
    vi.advanceTimersByTime(1000)
    await expect(p).resolves.toBeNull()
    vi.stubGlobal('Image', undefined)
    await expect(loadNatural('x')).resolves.toBeNull()
  })
})

describe('dialogs', () => {
  test('a dialog focuses its first field, traps Tab, closes on Escape, backdrop and the close button', () => {
    const before = document.createElement('button')
    document.body.appendChild(before)
    before.focus()
    const onClose = vi.fn()
    const host = mount(
      <Dialog title="Pick" onClose={onClose}>
        <input aria-label="first" />
        <button type="button">last</button>
      </Dialog>,
    )
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.getAttribute('aria-label')).toBe('Pick')
    const input = host.querySelector('input')!
    expect(document.activeElement).toBe(input)
    const buttons = host.querySelectorAll<HTMLButtonElement>('button')
    const close = buttons[0],
      last = buttons[1]
    // Tab order: close, input, last. Tab from the last wraps to the first; Shift+Tab from the first wraps back.
    act(() => last.focus())
    let ev = key(last, 'Tab')
    expect(ev.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(close)
    ev = key(close, 'Tab', { shiftKey: true })
    expect(ev.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(last)
    // In the middle Tab is left to the browser.
    act(() => input.focus())
    expect(key(input, 'Tab').defaultPrevented).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
    key(input, 'Escape')
    expect(onClose).toHaveBeenCalledTimes(1)
    // Pointer down inside the dialog is not the backdrop.
    pointer(dialog, 'pointerdown', 0, 0)
    expect(onClose).toHaveBeenCalledTimes(1)
    pointer(host.querySelector('.sl-dialog-backdrop')!, 'pointerdown', 0, 0)
    expect(onClose).toHaveBeenCalledTimes(2)
    click(close)
    expect(onClose).toHaveBeenCalledTimes(3)
    // Closing returns focus to where it was.
    unmountAll()
    expect(document.activeElement === before || !before.isConnected).toBe(true)
  })

  test('Tab does nothing special in a dialog without focusable content', () => {
    const host = mount(
      <Dialog title="Empty" onClose={() => {}} wide>
        <p>Nothing here</p>
      </Dialog>,
    )
    // Only the (enabled) close button: it is first and last, so Tab wraps onto itself.
    const close = host.querySelector<HTMLButtonElement>('.sl-dialog-close')!
    close.disabled = true
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.className).toContain('is-wide')
    expect(key(dialog, 'Tab').defaultPrevented).toBe(false)
  })

  test('the image picker lists Drive images, filters them by name and picks one', () => {
    const items = [
      item({ id: 'i1', name: 'Harbour.jpg', kind: 'file' }),
      item({ id: 'i2', name: 'Team.png', kind: 'file' }),
      item({ id: 'd1', name: 'Notes.doc', kind: 'file' }),
    ]
    const onPick = vi.fn()
    const host = mount(<ImagePicker items={items} onPick={onPick} onClose={() => {}} />)
    expect(host.querySelector('[role="dialog"]')!.getAttribute('aria-label')).toBe(
      'Insert image from Drive',
    )
    const names = () => [...host.querySelectorAll('.sl-image-grid span')].map((s) => s.textContent)
    expect(names()).toEqual(['Harbour.jpg', 'Team.png'])
    setValue(host.querySelector('input[type="search"]'), '  team ')
    expect(names()).toEqual(['Team.png'])
    click(host.querySelector('.sl-image-grid button'))
    expect(onPick).toHaveBeenCalledWith(items[1])
    setValue(host.querySelector('input[type="search"]'), 'zzz')
    expect(host.querySelector('.sl-empty-note')!.textContent).toContain('No images match.')
  })

  test('the image picker explains how to add images when Drive has none', () => {
    const host = mount(
      <ImagePicker items={[]} title="Replace image" onPick={() => {}} onClose={() => {}} />,
    )
    expect(host.querySelector('[role="dialog"]')!.getAttribute('aria-label')).toBe('Replace image')
    expect(host.querySelector('.sl-empty-note')!.textContent).toMatch(/No images in Drive yet/)
  })

  test('the table picker clamps sizes and inserts on submit; Cancel closes', () => {
    const onInsert = vi.fn()
    const onClose = vi.fn()
    const host = mount(<TablePicker onInsert={onInsert} onClose={onClose} />)
    const [rows, cols] = host.querySelectorAll('input')
    setValue(rows, '999')
    setValue(cols, 'abc')
    expect(rows.value).toBe('200')
    expect(cols.value).toBe('1')
    setValue(rows, '4')
    setValue(cols, '0')
    act(() => host.querySelector('form')!.requestSubmit())
    expect(onInsert).toHaveBeenCalledWith(4, 1)
    setValue(cols, '75')
    act(() => host.querySelector('form')!.requestSubmit())
    expect(onInsert).toHaveBeenLastCalledWith(4, 50)
    click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Cancel'))
    expect(onClose).toHaveBeenCalled()
  })
})
