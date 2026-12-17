// @vitest-environment jsdom
// The properties panel (Inspector): geometry fields, lock, appearance, text formatting, image crop,
// lines and connectors, tables, chart data, alt text and reading order, arrange buttons and the
// slide settings shown with nothing selected. Each edit is checked against the resulting model.
import { act, useState } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi, type Mock } from 'vitest'
import { blankSlides } from '../model/defaults'
import { applyOps, set } from '../model/ops'
import type { Slide, SlideObject, SlidesFile } from '../model/v2'
import { insertObjects, slideTarget } from './edits'
import {
  actEnvironment,
  buttonNamed,
  click,
  fire,
  key,
  mount,
  setValue,
  unmountAll,
  useSessionVersion,
} from './dom.test-utils'
import { setCropOps } from './ImageCrop'
import { makeChart, makeImage, makeLine, makeShape, makeTable, makeTextBox } from './Insert'
import { Inspector, type InspectorProps } from './Inspector'
import { buildScene, type OverflowIssue } from './scene'
import { deterministicIds, mockSession, type MockSession } from './testkit'

beforeAll(actEnvironment)
let restoreIds: () => void
beforeEach(() => {
  restoreIds = deterministicIds()
})
afterEach(() => {
  unmountAll()
  restoreIds()
})

/** A one-slide deck (blank layout) holding the given objects. */
function deck(objects: SlideObject[]): SlidesFile {
  const f = blankSlides()
  const slide: Slide = { ...f.slides[0], layout: 'layout-blank', objects: [] }
  const file = { ...f, slides: [slide] }
  return applyOps(file, insertObjects(slideTarget(slide), objects)).root
}

type Spy = Mock<(...args: unknown[]) => void>
type Spies = Record<
  'format' | 'run' | 'onReplaceImage' | 'onBackgroundImage' | 'onCrop' | 'onReveal',
  Spy
>
const spy = (): Spy => vi.fn<(...args: unknown[]) => void>()

function setup(
  objects: SlideObject[],
  opts: {
    selection?: string[]
    readOnly?: boolean
    natural?: { width: number; height: number }
    cropping?: string | null
    overflow?: OverflowIssue[]
    file?: SlidesFile
    slides?: (f: SlidesFile) => Slide[]
    layoutName?: string
  } = {},
) {
  const session = mockSession(opts.file ?? deck(objects), { readOnly: opts.readOnly })
  const spies: Spies = {
    format: spy(),
    run: spy(),
    onReplaceImage: spy(),
    onBackgroundImage: spy(),
    onCrop: spy(),
    onReveal: spy(),
  }
  let select: (ids: string[]) => void = () => {}
  function Harness() {
    useSessionVersion(session)
    const [selection, setSelection] = useState(opts.selection ?? objects.map((o) => o.id))
    select = setSelection
    const file = session.model
    const slide = file.slides[0]
    const props: InspectorProps = {
      file,
      target: slideTarget(slide),
      slides: opts.slides ? opts.slides(file) : [slide],
      scene: buildScene(file, slide, 'edit'),
      selection,
      readOnly: session.readOnly,
      commit: (ops, label, group) => session.apply({ ops, label, group }),
      format: spies.format,
      run: spies.run,
      onReplaceImage: spies.onReplaceImage,
      onBackgroundImage: spies.onBackgroundImage,
      cropping: opts.cropping ?? null,
      onCrop: spies.onCrop,
      natural: () => opts.natural,
      overflow: opts.overflow ?? [],
      onReveal: spies.onReveal,
      layoutName: opts.layoutName,
    }
    return <Inspector {...props} />
  }
  const el = mount(<Harness />)
  const obj = (id: string) => session.model.slides[0].objects.find((o) => o.id === id)!
  const last = () => session.transactions.at(-1)!
  const field = (label: string) => el.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
  /** Type into a NumberField and press Enter (one commit). */
  const number = (label: string, v: string | number) => {
    const input = field(label)
    setValue(input, String(v))
    key(input, 'Enter')
  }
  /** The last section with this title (the first one is titled after the object itself). */
  const section = (title: string) =>
    [...el.querySelectorAll('section')].findLast((s) => s.querySelector('h3')?.textContent === title)
  const selectIn = (title: string, label: string) =>
    [...section(title)!.querySelectorAll('label.sl-row')]
      .find((r) => r.querySelector('.sl-row-label')?.textContent === label)!
      .querySelector('select')!
  const check = (label: string) =>
    [...el.querySelectorAll('label.sl-check')]
      .find((l) => l.textContent?.trim() === label)!
      .querySelector('input')!
  return {
    session,
    spies,
    el,
    obj,
    last,
    field,
    number,
    section,
    selectIn,
    check,
    select: (ids: string[]) => select(ids),
  }
}

/* ───────────────────────── Geometry, lock and appearance ───────────────────────── */

describe('a single shape', () => {
  const shape = () => ({ ...makeShape('rect', { width: 1920, height: 1080 }), x: 100, y: 200 })

  test('position, size and rotation fields each commit one labeled step', () => {
    const s = shape()
    const j = setup([s])
    expect(j.section(j.el.querySelector('h3')!.textContent!)).toBeTruthy()
    expect(j.field('X position').value).toBe('100')
    j.number('X position', 150)
    expect(j.obj(s.id).x).toBe(150)
    expect(j.last().label).toBe('Move')
    j.number('Y position', 260)
    expect(j.obj(s.id).y).toBe(260)
    j.number('Width', 600)
    expect(j.obj(s.id).w).toBe(600)
    expect(j.last().label).toBe('Resize')
    j.number('Height', 0)
    // Height is clamped to the 1px minimum for boxes.
    expect(j.obj(s.id).h).toBe(1)
    j.number('Rotation in degrees', 45)
    expect(j.obj(s.id).rotation).toBe(45)
    expect(j.last().label).toBe('Rotate')
    // Committing the same value again does nothing.
    const n = j.session.transactions.length
    j.number('X position', 150)
    expect(j.session.transactions).toHaveLength(n)
  })

  test('lock disables geometry; unlock restores it', () => {
    const s = shape()
    const j = setup([s])
    const lock = buttonNamed(j.el, 'Lock')!
    expect(lock.getAttribute('aria-pressed')).toBe('false')
    click(lock)
    expect(j.obj(s.id).locked).toBe(true)
    expect(j.last().label).toBe('Lock')
    expect(j.field('X position').disabled).toBe(true)
    click(buttonNamed(j.el, 'Locked'))
    expect(j.obj(s.id).locked).toBeUndefined()
    expect(j.last().label).toBe('Unlock')
    expect(j.field('X position').disabled).toBe(false)
  })

  test('fill: pick a color, none, and back to the theme color', () => {
    const s = shape()
    const j = setup([s])
    const fillRow = j.field('Fill color').closest('.sl-color')!
    const themeBtn = () => buttonNamed(fillRow, 'Theme')!
    expect(themeBtn().disabled).toBe(true)
    setValue(j.field('Fill color'), '#123456')
    expect(j.obj(s.id).fill).toBe('#123456')
    expect(j.last()).toMatchObject({ label: 'Fill color', group: 'fill' })
    click(buttonNamed(fillRow, 'None'))
    expect(j.obj(s.id).fill).toBe('none')
    expect(buttonNamed(fillRow, 'None')!.getAttribute('aria-pressed')).toBe('true')
    // With 'none' the swatch shows the theme accent as its fallback.
    expect(j.field('Fill color').value).toBe(
      j.session.model.theme.colors.accent.slice(0, 7).toLowerCase(),
    )
    click(themeBtn())
    expect(j.obj(s.id).fill).toBeUndefined()
  })

  test('border color, width and dash; width 0 removes the border', () => {
    const s = shape()
    const j = setup([s])
    expect(j.check('Dashed').disabled).toBe(true)
    expect(j.field('Border width').value).toBe('0')
    setValue(j.field('Border color'), '#ff0000')
    expect(j.obj(s.id).stroke).toEqual({ width: 2, color: '#ff0000' })
    expect(j.last()).toMatchObject({ label: 'Border color', group: 'stroke' })
    j.number('Border width', 6)
    expect(j.obj(s.id).stroke).toEqual({ width: 6, color: '#ff0000' })
    click(j.check('Dashed'))
    expect(j.obj(s.id).stroke).toEqual({ width: 6, color: '#ff0000', dash: true })
    click(j.check('Dashed'))
    expect(j.obj(s.id).stroke?.dash).toBeUndefined()
    j.number('Border width', 0)
    expect(j.obj(s.id).stroke).toBeUndefined()
    // Setting a width on a borderless box uses the theme text color.
    j.number('Border width', 3)
    expect(j.obj(s.id).stroke).toEqual({ width: 3, color: j.session.model.theme.colors.text })
  })

  test('corner radius, opacity slider and field, shadow with blur and offset', () => {
    const s = shape()
    const j = setup([s])
    j.number('Corner radius', 24)
    expect(j.obj(s.id).radius).toBe(24)
    j.number('Corner radius', 0)
    expect(j.obj(s.id).radius).toBeUndefined()

    setValue(j.field('Opacity'), '40')
    expect(j.obj(s.id).opacity).toBe(0.4)
    expect(j.last()).toMatchObject({ label: 'Opacity', group: 'opacity' })
    expect(j.field('Opacity percent').value).toBe('40')
    setValue(j.field('Opacity'), '100')
    expect(j.obj(s.id).opacity).toBeUndefined()
    j.number('Opacity percent', 75)
    expect(j.obj(s.id).opacity).toBe(0.75)
    j.number('Opacity percent', 100)
    expect(j.obj(s.id).opacity).toBeUndefined()

    expect(j.field('Shadow blur')).toBeNull()
    click(j.check('Shadow'))
    expect(j.obj(s.id).shadow).toEqual({ x: 0, y: 8, blur: 24, color: '#00000059' })
    expect(j.last().label).toBe('Add shadow')
    j.number('Shadow blur', 40)
    j.number('Shadow offset', -12)
    expect(j.obj(s.id).shadow).toMatchObject({ blur: 40, y: -12 })
    click(j.check('Shadow'))
    expect(j.obj(s.id).shadow).toBeUndefined()
    expect(j.last().label).toBe('Remove shadow')
  })

  test('text style buttons, font, size, color and lists go through format()', () => {
    const s = shape()
    const j = setup([s])
    for (const name of ['Bold', 'Italic', 'Underline'])
      click(j.el.querySelector(`[aria-label="${name}"]`))
    for (const a of ['left', 'center', 'right', 'justify'])
      click(j.el.querySelector(`[aria-label="Align ${a}"]`))
    expect(j.spies.format.mock.calls).toEqual([
      ['bold'],
      ['italic'],
      ['underline'],
      ['align', 'left'],
      ['align', 'center'],
      ['align', 'right'],
      ['align', 'justify'],
    ])
    j.spies.format.mockClear()
    setValue(j.selectIn('Text', 'Font'), 'Georgia, Times New Roman, serif')
    j.number('Font size', 48)
    setValue(j.field('Text color'), '#00ff00')
    setValue(j.selectIn('Text', 'Lists'), 'number')
    expect(j.spies.format.mock.calls).toEqual([
      ['font', 'Georgia, Times New Roman, serif'],
      ['size', '48'],
      ['color', '#00ff00'],
      ['bullet', 'number'],
    ])
    // A shape without text has no paragraph settings.
    expect(j.el.textContent).not.toContain('Spacing')
  })

  test('alt text commits on blur only when changed; arrange runs commands', () => {
    const s = shape()
    const j = setup([s])
    const alt = j.el.querySelector<HTMLTextAreaElement>('#sl-alt-text')!
    expect(alt.placeholder).toBe('Optional description')
    fire(alt, 'focusout')
    expect(j.session.transactions).toHaveLength(0)
    setValue(alt, 'A red box')
    fire(alt, 'focusout')
    expect(j.obj(s.id).alt).toBe('A red box')
    expect(j.last().label).toBe('Alt text')
    setValue(alt, '')
    fire(alt, 'focusout')
    expect(j.obj(s.id).alt).toBeUndefined()

    // One object: reading order is 1 of 1, both moves disabled.
    expect(j.el.textContent).toContain('1 of 1')
    expect(j.field('Move earlier in reading order').disabled).toBe(true)
    expect(j.field('Move later in reading order').disabled).toBe(true)

    click(j.el.querySelector('button[title="Align left"]'))
    click(j.el.querySelector('button[title="Align bottom"]'))
    expect(j.spies.run.mock.calls).toEqual([['arrange.align.left'], ['arrange.align.bottom']])
    expect(buttonNamed(j.el, 'Distribute horizontally')!.disabled).toBe(true)
    expect(j.el.textContent).toContain('Aligns to the slide.')
  })

  test('non-rectangular shapes have no corner radius', () => {
    const j = setup([makeShape('ellipse', { width: 1920, height: 1080 })])
    expect(j.field('Corner radius')).toBeNull()
  })
})

describe('multiple objects', () => {
  test('mixed values, group move skips locked objects, reading order and distribute', () => {
    const a = { ...makeShape('rect', { width: 1920, height: 1080 }), x: 100, y: 100, w: 100, h: 100 }
    const b = {
      ...makeShape('rect', { width: 1920, height: 1080 }),
      x: 400,
      y: 300,
      w: 100,
      h: 100,
      shadow: { x: 0, y: 8, blur: 24, color: '#00000059' },
      opacity: 0.5,
      fill: '#abcdef',
    }
    const c = {
      ...makeShape('rect', { width: 1920, height: 1080 }),
      x: 800,
      y: 50,
      w: 50,
      h: 50,
      locked: true,
    }
    const j = setup([a, b, c], { selection: [a.id, b.id] })
    expect(j.el.querySelector('h3')!.textContent).toBe('2 objects')
    // Bounds of the selection.
    expect(j.field('X position').value).toBe('100')
    expect(j.field('Y position').value).toBe('100')
    expect(j.field('Width')).toBeNull()
    // Mixed values are blank.
    expect(j.field('Opacity percent').value).toBe('')
    expect(j.field('Opacity percent').placeholder).toBe('Mixed')
    expect(j.check('Shadow').indeterminate).toBe(true)
    expect(j.field('Fill color').value).toBe(
      j.session.model.theme.colors.accent.slice(0, 7).toLowerCase(),
    )
    expect(j.el.textContent).toContain('Select one object to edit its alt text')
    expect(j.el.textContent).toContain('Aligns objects to each other.')
    expect(buttonNamed(j.el, 'Distribute horizontally')!.disabled).toBe(true)

    j.number('X position', 150)
    expect([j.obj(a.id).x, j.obj(b.id).x]).toEqual([150, 450])
    j.number('Y position', 90)
    expect([j.obj(a.id).y, j.obj(b.id).y]).toEqual([90, 290])

    // Everything selected: a locked object stays put, distribute is available.
    act(() => j.select([a.id, b.id, c.id]))
    j.number('X position', 200)
    expect(j.obj(c.id).x).toBe(800)
    expect(j.obj(a.id).x).toBe(200)
    click(buttonNamed(j.el, 'Distribute horizontally'))
    click(buttonNamed(j.el, 'Distribute vertically'))
    expect(j.spies.run.mock.calls).toEqual([
      ['arrange.distribute.horizontal'],
      ['arrange.distribute.vertical'],
    ])

    // Lock all, then every one is unlocked together.
    click(buttonNamed(j.el, 'Lock'))
    expect([a, b, c].map((o) => j.obj(o.id).locked)).toEqual([true, true, true])
    click(buttonNamed(j.el, 'Locked'))
    expect([a, b, c].map((o) => j.obj(o.id).locked)).toEqual([undefined, undefined, undefined])

    // Reading order: the middle object moves up and down the stacking order.
    act(() => j.select([b.id]))
    expect(j.el.textContent).toContain('2 of 3')
    click(j.field('Move earlier in reading order'))
    expect(j.session.model.slides[0].objects.map((o) => o.id)).toEqual([b.id, a.id, c.id])
    expect(j.last().label).toBe('Reading order')
    click(j.field('Move later in reading order'))
    click(j.field('Move later in reading order'))
    expect(j.session.model.slides[0].objects.map((o) => o.id)).toEqual([a.id, c.id, b.id])
  })

  test('dash applies only to objects with a border', () => {
    const a = {
      ...makeShape('rect', { width: 1920, height: 1080 }),
      stroke: { width: 3, color: '#111111' },
    }
    const b = makeShape('rect', { width: 1920, height: 1080 })
    const j = setup([a, b])
    expect(j.field('Border width').value).toBe('')
    click(j.check('Dashed'))
    expect(j.obj(a.id).stroke).toEqual({ width: 3, color: '#111111', dash: true })
    expect(j.obj(b.id).stroke).toBeUndefined()
  })
})

/* ───────────────────────── Text boxes ───────────────────────── */

describe('text boxes', () => {
  test('resize-to-fit, vertical alignment, line spacing and shrink to fit', () => {
    const t = makeTextBox({ width: 1920, height: 1080 })
    const j = setup([t])
    expect(j.field('Height').disabled).toBe(true)
    // Auto height hides the shrink option.
    expect(j.el.textContent).not.toContain('Shrink text to fit')
    click(j.check('Resize box to fit text'))
    expect(j.obj(t.id).text!.autoHeight).toBe(false)
    expect(j.last().label).toBe('Resize to fit')
    expect(j.field('Height').disabled).toBe(false)

    setValue(j.selectIn('Text', 'Vertical'), 'middle')
    expect(j.obj(t.id).text!.valign).toBe('middle')
    j.number('Line spacing', 1.5)
    expect(j.obj(t.id).text!.paragraphs[0].lineHeight).toBe(1.5)
    expect(j.last().label).toBe('Line spacing')

    click(j.check('Shrink text to fit'))
    expect(j.obj(t.id).text!.fit).toBe('shrink')
    click(j.check('Shrink text to fit'))
    expect(j.obj(t.id).text!.fit).toBe('none')
  })

  test('shows run styles: pressed bold, custom font option, size and lists of the text', () => {
    const t: SlideObject = {
      ...makeTextBox({ width: 1920, height: 1080 }),
      text: {
        paragraphs: [
          {
            runs: [
              { text: 'Hi', bold: true, font: 'Comic Sans MS, cursive', size: 40, color: '#222222' },
            ],
            bullet: 'disc',
          },
        ],
        autoHeight: true,
        valign: 'top',
      },
    }
    const j = setup([t])
    expect(j.el.querySelector('[aria-label="Bold"]')!.getAttribute('aria-pressed')).toBe('true')
    expect(j.el.querySelector('[aria-label="Italic"]')!.getAttribute('aria-pressed')).toBe('false')
    const font = j.selectIn('Text', 'Font')
    expect(font.value).toBe('Comic Sans MS, cursive')
    expect([...font.options].some((o) => o.textContent === 'Comic Sans MS')).toBe(true)
    expect(j.field('Font size').value).toBe('40')
    expect(j.field('Text color').value).toBe('#222222')
    expect(j.selectIn('Text', 'Lists').value).toBe('disc')
    click(buttonNamed(j.field('Text color').closest('.sl-color')!, 'Theme'))
    expect(j.spies.format).toHaveBeenLastCalledWith('color', '')
  })

  test('warns when text overflows a fixed box', () => {
    const t: SlideObject = {
      ...makeTextBox({ width: 1920, height: 1080 }),
      w: 120,
      h: 30,
      text: {
        paragraphs: Array.from({ length: 12 }, () => ({
          runs: [{ text: 'A long line of words here' }],
        })),
        autoHeight: false,
        valign: 'top',
        fit: 'none',
      },
    }
    const j = setup([t])
    expect(j.el.querySelector('.sl-warn')?.textContent).toMatch(/doesn’t fit this box/)
  })
})

/* ───────────────────────── Images ───────────────────────── */

describe('images', () => {
  const ITEM = '00000000-0000-4000-8000-0000000000b1'
  const image = () =>
    makeImage(ITEM, { width: 1920, height: 1080 }, null, { x: 100, y: 100, w: 400, h: 300, rotation: 0 })

  test('numeric crop keeps the image scale; opposite edges cannot overlap; reset restores', () => {
    const img = image()
    const j = setup([img], { natural: { width: 800, height: 600 } })
    expect(j.field('Fill color')).toBeNull()
    j.number('Crop left percent', 10)
    let o = j.obj(img.id)
    expect(o.image!.crop.l).toBeCloseTo(0.1)
    expect(o.w).toBeCloseTo(360)
    expect(o.x).toBeCloseTo(140)
    expect(j.last().label).toBe('Crop image')
    // Right 90% would overlap left 10%: clamped so 5% stays visible.
    j.number('Crop right percent', 90)
    o = j.obj(img.id)
    expect(o.image!.crop.r).toBeCloseTo(0.85)
    j.number('Crop top percent', 20)
    j.number('Crop bottom percent', 95)
    o = j.obj(img.id)
    expect(o.image!.crop.t + o.image!.crop.b).toBeCloseTo(0.95)
    click(buttonNamed(j.el, 'Reset crop'))
    o = j.obj(img.id)
    expect(o.image!.crop).toEqual({ l: 0, t: 0, r: 0, b: 0 })
    expect([o.x, o.y, o.w, o.h].map((v) => Math.round(v))).toEqual([100, 100, 400, 300])
    expect(buttonNamed(j.el, 'Reset crop')!.disabled).toBe(true)
  })

  test('mask, replace, crop on slide and original proportions', () => {
    const img = image()
    const j = setup([img], { natural: { width: 800, height: 400 } })
    setValue(j.selectIn('Image', 'Mask'), 'circle')
    expect(j.obj(img.id).image!.mask).toBe('circle')
    expect(j.last().label).toBe('Image mask')
    click(buttonNamed(j.el, 'Replace'))
    expect(j.spies.onReplaceImage).toHaveBeenCalledWith(img.id)
    click(buttonNamed(j.el, 'Crop on slide'))
    expect(j.spies.onCrop).toHaveBeenCalledWith(img.id)
    const orig = buttonNamed(j.el, 'Original proportions')!
    expect(orig.title).toMatch(/follows the picture/)
    click(orig)
    expect(j.obj(img.id).h).toBeCloseTo(200)
    expect(j.last().label).toBe('Original proportions')
    // Alt text prompts for a description of images.
    expect(j.el.querySelector<HTMLTextAreaElement>('#sl-alt-text')!.placeholder).toMatch(/Describe/)
  })

  test('while cropping the button ends cropping; without a natural size proportions are unknown', () => {
    const img = image()
    const j = setup([img], { cropping: img.id })
    const done = buttonNamed(j.el, 'Done cropping')!
    expect(done.getAttribute('aria-pressed')).toBe('true')
    click(done)
    expect(j.spies.onCrop).toHaveBeenCalledWith(null)
    const orig = buttonNamed(j.el, 'Original proportions')!
    expect(orig.disabled).toBe(true)
    expect(orig.title).toMatch(/once the image loads/)
  })

  test('setCropOps clears the legacy natural flag and ignores non-images', () => {
    const legacy = makeImage(ITEM, { width: 1920, height: 1080 })
    expect(legacy.image!.natural).toBe(true)
    const f = deck([legacy])
    const t = slideTarget(f.slides[0])
    const ops = setCropOps(t, legacy, { l: 0.1, t: 0, r: 0, b: 0 })
    const after = applyOps(f, ops).root.slides[0].objects[0]
    expect(after.image!.natural).toBe(false)
    expect(after.image!.crop.l).toBe(0.1)
    expect(setCropOps(t, makeShape('rect', f.size), { l: 0, t: 0, r: 0, b: 0 })).toEqual([])
  })
})

/* ───────────────────────── Lines, tables and charts ───────────────────────── */

describe('lines and connectors', () => {
  test('line ends, line border defaults and detaching a connector', () => {
    const a = { ...makeShape('rect', { width: 1920, height: 1080 }), x: 0, y: 0, w: 100, h: 100 }
    const b = { ...makeShape('rect', { width: 1920, height: 1080 }), x: 500, y: 0, w: 100, h: 100 }
    const line = {
      ...makeLine({ width: 1920, height: 1080 }),
      line: { start: 'none', end: 'arrow', from: a.id, to: b.id },
    } as SlideObject
    const j = setup([a, b, line], { selection: [line.id] })
    expect(j.section('Connector')).toBeTruthy()
    expect(j.field('Fill color')).toBeNull()
    expect(j.field('Rotation in degrees')).toBeNull()
    expect(j.field('Corner radius')).toBeNull()
    // The border row is the line itself.
    expect([...j.el.querySelectorAll('.sl-row-label')].some((l) => l.textContent === 'Line')).toBe(true)
    expect(j.check('Dashed').disabled).toBe(false)
    setValue(j.selectIn('Connector', 'Start'), 'dot')
    setValue(j.selectIn('Connector', 'End'), 'none')
    expect(j.obj(line.id).line).toMatchObject({ start: 'dot', end: 'none', from: a.id, to: b.id })
    setValue(j.field('Border color'), '#0000ff')
    expect(j.obj(line.id).stroke).toEqual({ width: 4, color: '#0000ff' })
    click(buttonNamed(j.el, 'Detach from objects'))
    expect(j.obj(line.id).line).toEqual({ start: 'dot', end: 'none' })
    expect(j.last().label).toBe('Detach connector')
    expect(j.section('Line')).toBeTruthy()
    // A line keeps a 0px border width instead of losing its stroke.
    j.number('Border width', 0)
    expect(j.obj(line.id).stroke).toEqual({ width: 0, color: '#0000ff' })
  })

  test('dashing a bare line gives it a default stroke', () => {
    const line = makeLine({ width: 1920, height: 1080 })
    const j = setup([line])
    click(j.check('Dashed'))
    expect(j.obj(line.id).stroke).toEqual({
      color: j.session.model.theme.colors.text,
      width: 4,
      dash: true,
    })
  })
})

describe('tables', () => {
  test('header row and adding or removing rows and columns', () => {
    const table = { ...makeTable(1, 1, { width: 1920, height: 1080 }) }
    table.table = { ...table.table!, colWidths: [100] }
    const j = setup([table])
    click(j.check('Header row'))
    expect(j.obj(table.id).table!.header).toBe(false)
    // Removing the only row or column does nothing.
    const n = j.session.transactions.length
    click(buttonNamed(j.el, 'Remove row'))
    click(buttonNamed(j.el, 'Remove column'))
    expect(j.session.transactions).toHaveLength(n)
    click(buttonNamed(j.el, 'Add row'))
    click(buttonNamed(j.el, 'Add column'))
    let t = j.obj(table.id).table!
    expect(t.rows).toEqual([
      ['', ''],
      ['', ''],
    ])
    // Changing the grid drops custom column widths.
    expect(t.colWidths).toBeUndefined()
    click(buttonNamed(j.el, 'Remove row'))
    click(buttonNamed(j.el, 'Remove column'))
    t = j.obj(table.id).table!
    expect(t.rows).toEqual([['']])
    expect(j.last().label).toBe('Remove column')
  })

  test('tables stop growing at 200 rows and 50 columns', () => {
    const table = makeTable(200, 50, { width: 1920, height: 1080 })
    const j = setup([table])
    click(buttonNamed(j.el, 'Add row'))
    click(buttonNamed(j.el, 'Add column'))
    expect(j.session.transactions).toHaveLength(0)
  })
})

describe('charts', () => {
  test('type, title and CSV data edits', () => {
    const chart = makeChart({ width: 1920, height: 1080 })
    chart.chart!.series[0].color = '#ff0000'
    const j = setup([chart])
    setValue(j.selectIn('Chart', 'Type'), 'pie')
    expect(j.obj(chart.id).chart!.type).toBe('pie')
    const title = j.section('Chart')!.querySelector<HTMLInputElement>('input[type="text"]')!
    fire(title, 'focusout')
    expect(j.last().label).toBe('Chart type')
    setValue(title, 'Revenue')
    fire(title, 'focusout')
    expect(j.obj(chart.id).chart!.title).toBe('Revenue')

    const data = j.section('Chart')!.querySelector('textarea')!
    expect(data.value).toBe('Series 1\nQ1,12\nQ2,19\nQ3,15\nQ4,24'.replace(/^/, ','))
    // Unchanged data and a single row are ignored.
    const n = j.session.transactions.length
    fire(data, 'focusout')
    setValue(data, 'only,a,header')
    fire(data, 'focusout')
    expect(j.session.transactions).toHaveLength(n)
    setValue(data, ',Sales,\nJan,5,x\r\nFeb,,3\n\nMar\t7\t8')
    fire(data, 'focusout')
    const c = j.obj(chart.id).chart!
    expect(c.labels).toEqual(['Jan', 'Feb', 'Mar'])
    expect(c.series).toEqual([
      { name: 'Sales', values: [5, null, 7], color: '#ff0000' },
      { name: 'Series 2', values: [null, 3, 8] },
    ])
    expect(j.last().label).toBe('Chart data')
    expect(j.el.textContent).toContain('Snapshot: values don’t change')
  })

  test('a linked chart shows its source, locks the data and can be unlinked', () => {
    const chart = makeChart({ width: 1920, height: 1080 })
    chart.chart!.source = {
      item: '00000000-0000-4000-8000-0000000000d1',
      tab: 't1',
      range: { r0: 'r0', c0: 'c0', r1: 'r1', c1: 'c1' },
      refreshed: '',
    }
    const j = setup([chart])
    expect(j.section('Chart')!.querySelector('textarea')!.disabled).toBe(true)
    expect(j.el.textContent).toContain('last refreshed unknown')
    click(buttonNamed(j.el, 'Unlink'))
    expect(j.obj(chart.id).chart!.source).toBeUndefined()
    expect(j.obj(chart.id).chart!.labels).toEqual(['Q1', 'Q2', 'Q3', 'Q4'])
    expect(j.last().label).toBe('Unlink chart')
  })
})

/* ───────────────────────── Read-only ───────────────────────── */

describe('read-only', () => {
  test('controls are disabled and there is no Arrange section', () => {
    const s = makeShape('rect', { width: 1920, height: 1080 })
    const j = setup([s], { readOnly: true })
    expect(j.section('Arrange')).toBeUndefined()
    for (const label of ['X position', 'Fill color', 'Border color', 'Opacity', 'Font size'])
      expect(j.field(label).disabled).toBe(true)
    expect(buttonNamed(j.el, 'Lock')!.disabled).toBe(true)
  })
})

/* ───────────────────────── Slide settings ───────────────────────── */

describe('slide settings (nothing selected)', () => {
  const BG = '00000000-0000-4000-8000-0000000000c3'

  test('layout, background color and image, skip, section, transition and theme', () => {
    const j = setup([], { selection: [], layoutName: 'Blank' })
    const sid = j.session.model.slides[0].id
    const slide = () => j.session.model.slides[0]
    expect(j.el.querySelector('h3')!.textContent).toBe('Slide 1')
    expect(j.el.textContent).toContain('Blank')
    click(buttonNamed(j.el, 'Change'))
    expect(j.spies.run).toHaveBeenLastCalledWith('slide.layouts')

    setValue(j.field('Background color'), '#101010')
    expect(slide().background).toEqual({ color: '#101010' })
    expect(j.last()).toMatchObject({ label: 'Background', group: 'background' })
    click(buttonNamed(j.field('Background color').closest('.sl-color')!, 'Theme'))
    expect(slide().background).toBeUndefined()

    click(buttonNamed(j.el, 'Choose'))
    expect(j.spies.onBackgroundImage).toHaveBeenCalled()
    expect(buttonNamed(j.el, 'Remove')).toBeUndefined()

    click(j.check('Skip in presentation'))
    expect(slide().skip).toBe(true)
    expect(j.last().label).toBe('Skip slide')
    click(j.check('Skip in presentation'))
    expect(slide().skip).toBeUndefined()
    expect(j.last().label).toBe('Unskip slide')

    const section = j.el.querySelector<HTMLInputElement>('input[placeholder="No section"]')!
    fire(section, 'focusout')
    const n = j.session.transactions.length
    expect(n).toBe(4)
    setValue(section, '  Intro  ')
    fire(section, 'focusout')
    expect(slide().section).toBe('Intro')
    expect(j.last().label).toBe('Section')

    click(buttonNamed(j.el, 'Transition: none'))
    click(buttonNamed(j.el, 'Theme: '))
    expect(j.spies.run.mock.calls.slice(-2)).toEqual([['slide.transition'], ['slide.theme']])
    expect(sid).toBe(slide().id)
  })

  test('background image: removing keeps the color; clearing the color keeps the image', () => {
    const f = deck([])
    const s = f.slides[0]
    const file = applyOps(f, [set(['slides', s.id, 'background'], { color: '#202020', image: BG })]).root
    const j = setup([], { file, selection: [] })
    const slide = () => j.session.model.slides[0]
    click(buttonNamed(j.field('Background color').closest('.sl-color')!, 'Theme'))
    expect(slide().background).toEqual({ image: BG })
    setValue(j.field('Background color'), '#303030')
    expect(slide().background).toEqual({ image: BG, color: '#303030' })
    click(buttonNamed(j.el, 'Remove'))
    expect(slide().background).toEqual({ color: '#303030' })
    expect(j.last().label).toBe('Remove background image')
  })

  test('several slides: mixed values, shared transition label, overflow issues reveal', () => {
    let f = deck([])
    const s0 = f.slides[0]
    const s1: Slide = {
      ...s0,
      id: '00000000-0000-4000-8000-0000000000e2',
      background: { color: '#ffffff' },
      skip: true,
      section: 'Two',
      objects: [],
    }
    f = { ...f, slides: [{ ...s0, transition: { type: 'fade', duration: 300 } }, s1] }
    const issue: OverflowIssue = { slide: s1.id, object: 'x', index: 1, label: 'Slide 2 · Text' }
    const j = setup([], { file: f, selection: [], slides: (file) => file.slides, overflow: [issue] })
    expect(j.el.querySelector('h3')!.textContent).toBe('2 slides')
    expect(j.check('Skip in presentation').indeterminate).toBe(true)
    expect(j.el.querySelector<HTMLInputElement>('input[placeholder="No section"]')!.value).toBe('')
    expect(buttonNamed(j.el, 'Transition: fade')).toBeTruthy()
    expect(j.el.textContent).toContain('None')
    click(buttonNamed(j.el, 'Slide 2 · Text'))
    expect(j.spies.onReveal).toHaveBeenCalledWith(issue)
    // Section edits only touch slides whose section differs.
    const section = j.el.querySelector<HTMLInputElement>('input[placeholder="No section"]')!
    setValue(section, 'Two')
    fire(section, 'focusout')
    expect(j.last().ops).toHaveLength(1)
    expect(j.session.model.slides.map((s) => s.section)).toEqual(['Two', 'Two'])
    setValue(section, '')
    fire(section, 'focusout')
    expect(j.session.model.slides.map((s) => s.section)).toEqual([undefined, undefined])
  })

  test('with no slides (master editing) it asks for a placeholder', () => {
    const j = setup([], { selection: [], slides: () => [] })
    expect(j.el.textContent).toContain('Select a placeholder to edit its default style.')
  })
})
