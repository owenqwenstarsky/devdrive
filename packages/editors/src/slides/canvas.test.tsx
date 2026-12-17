// @vitest-environment jsdom
// The editing stage driven with pointer and keyboard events: moving with and without snapping, every
// resize handle, rotation, marquee selection, connector ends, cropping, double-click actions, locked
// objects, inline editors and master (layout) targets. Each completed gesture commits one transaction.
import { act, useState } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import type { Op } from '../model/ops'
import type { Slide, SlideObject, SlidesFile } from '../model/v2'
import { Canvas, withOverrides, type CanvasProps } from './Canvas'
import {
  actEnvironment,
  drag,
  key,
  mount,
  pointer,
  unmountAll,
  useSessionVersion,
} from './dom.test-utils'
import { instantiateLayout, layoutTarget, slideTarget } from './edits'
import { makeImage, makeLine, makeShape, makeTable, makeTextBox } from './Insert'
import { deterministicIds, mockSession, type MockSession } from './testkit'

beforeAll(() => actEnvironment())
let restoreIds: () => void
beforeEach(() => {
  restoreIds = deterministicIds()
})
afterEach(() => {
  unmountAll()
  restoreIds()
})

const Z = 0.5
const IMG = '00000000-0000-4000-8000-0000000000c1'

function deck(objects: SlideObject[], layout = 'layout-blank'): SlidesFile {
  const f = blankSlides()
  const slide: Slide = { ...f.slides[0], layout, objects }
  return { ...f, slides: [slide] }
}
const rect = (x: number, y: number, w: number, h: number, extra: Partial<SlideObject> = {}) =>
  ({ ...makeShape('rect', { width: 1920, height: 1080 }), x, y, w, h, ...extra }) as SlideObject

type Spy = ReturnType<typeof vi.fn<(...args: unknown[]) => void>>
type Spies = {
  onSelect: Spy
  onEdit: Spy
  onCrop: Spy
  onPlaceholder: Spy
  onKeyDown: Spy
  onTextChange: Spy
  onTableChange: Spy
}

function setup(
  file: SlidesFile,
  opts: {
    selection?: string[]
    editing?: string | null
    cropping?: string | null
    snapping?: boolean
    readOnly?: boolean
    layout?: boolean
    extra?: Partial<CanvasProps>
  } = {},
) {
  const session = mockSession(file, { readOnly: opts.readOnly })
  const spies: Spies = {
    onSelect: vi.fn(),
    onEdit: vi.fn(),
    onCrop: vi.fn(),
    onPlaceholder: vi.fn(),
    onKeyDown: vi.fn(),
    onTextChange: vi.fn(),
    onTableChange: vi.fn(),
  }
  const state = { selection: opts.selection ?? [] }
  function Harness({ s }: { s: MockSession }) {
    useSessionVersion(s)
    const [selection, setSelection] = useState<string[]>(opts.selection ?? [])
    const [editing, setEditing] = useState<string | null>(opts.editing ?? null)
    const [cropping, setCropping] = useState<string | null>(opts.cropping ?? null)
    state.selection = selection
    const target = opts.layout ? layoutTarget(s.model.layouts[0]) : slideTarget(s.model.slides[0])
    return (
      <Canvas
        file={s.model}
        target={target}
        env={{}}
        zoom={Z}
        selection={selection}
        onSelect={(ids) => {
          spies.onSelect(ids)
          setSelection(ids)
        }}
        editing={editing}
        onEdit={(id, caret) => {
          spies.onEdit(id, caret)
          setEditing(id)
        }}
        cropping={cropping}
        onCrop={(id) => {
          spies.onCrop(id)
          setCropping(id)
        }}
        readOnly={s.readOnly}
        snapping={!!opts.snapping}
        commit={(ops: Op[], label, sel) =>
          s.apply({ ops, label, before: { selection: { objects: sel } }, after: undefined } as never)
        }
        onTextChange={spies.onTextChange}
        onTableChange={spies.onTableChange}
        onPlaceholder={spies.onPlaceholder}
        onKeyDown={spies.onKeyDown}
        overlays={(scene) => <div className="test-overlay">{scene.objects.length}</div>}
        label="Slide 1"
        {...opts.extra}
      />
    )
  }
  const host = mount(<Harness s={session} />)
  const stage = host.querySelector<HTMLElement>('.sl-stage')!
  const obj = (id: string) =>
    (opts.layout ? session.model.layouts[0] : session.model.slides[0]).objects.find((o) => o.id === id)!
  return { session, spies, host, stage, state, obj }
}
/** A drag whose modifier keys are held only after the press (a modified press is an additive click). */
function dragHeld(
  el: Element,
  stage: Element,
  from: [number, number],
  to: [number, number],
  mods: Record<string, unknown>,
) {
  pointer(el, 'pointerdown', ...from)
  for (let i = 1; i <= 4; i++)
    pointer(
      stage,
      'pointermove',
      from[0] + ((to[0] - from[0]) * i) / 4,
      from[1] + ((to[1] - from[1]) * i) / 4,
      mods,
    )
  pointer(stage, 'pointerup', ...to, mods)
}
/** Screen coordinates of a slide point at zoom 0.5 (the stage sits at 0,0 in jsdom). */
const at = (x: number, y: number): [number, number] => [x * Z, y * Z]

describe('withOverrides', () => {
  test('returns the slide itself without overrides and patches only overridden objects', () => {
    const a = rect(0, 0, 10, 10),
      b = rect(20, 0, 10, 10)
    const slide = deck([a, b]).slides[0]
    expect(withOverrides(slide, null)).toBe(slide)
    const out = withOverrides(slide, { [a.id]: { x: 5 } })
    expect(out.objects[0].x).toBe(5)
    expect(out.objects[1]).toBe(b)
  })
})

describe('moving', () => {
  test('snapping aligns to another object, shows guides while dragging, and commits once', () => {
    const a = rect(100, 100, 200, 100),
      b = rect(600, 400, 200, 100)
    const { session, stage, host } = setup(deck([a, b]), { snapping: true })
    // Drag a so its left edge lands 4px from b's left edge (600): it snaps to 600.
    pointer(stage, 'pointerdown', ...at(150, 150))
    pointer(stage, 'pointermove', ...at(400, 300))
    pointer(stage, 'pointermove', ...at(654, 200))
    expect(stage.className).toContain('sl-dragging')
    expect(host.querySelector('.sl-guides line')).toBeTruthy()
    pointer(stage, 'pointerup', ...at(654, 200))
    expect(session.transactions).toHaveLength(1)
    expect(session.transactions[0].label).toBe('Move')
    const moved = session.model.slides[0].objects[0]
    expect(moved.x).toBe(600)
    expect(host.querySelector('.sl-guides')).toBeNull()
  })

  test('Ctrl/Cmd moves freely even with snapping on; Shift constrains to the dominant axis', () => {
    const a = rect(100, 100, 200, 100),
      b = rect(600, 400, 200, 100)
    const { session, stage } = setup(deck([a, b]), { snapping: true })
    dragHeld(stage, stage, at(150, 150), at(654, 160), { metaKey: true })
    expect(session.model.slides[0].objects[0].x).toBe(604)
    // Shift: horizontal motion wins, vertical drift is dropped.
    dragHeld(stage, stage, at(700, 160), at(900, 200), { shiftKey: true })
    let o = session.model.slides[0].objects[0]
    expect(o.y).toBe(110)
    expect(o.x).toBeGreaterThan(780)
    // Shift with mostly vertical motion keeps x.
    const x = o.x
    dragHeld(stage, stage, at(x + 50, 150), at(x + 60, 500), { shiftKey: true, ctrlKey: true })
    o = session.model.slides[0].objects[0]
    expect(o.x).toBe(x)
    expect(o.y).toBe(460)
    expect(session.transactions).toHaveLength(3)
  })

  test('a click without moving past the drag threshold commits nothing', () => {
    const a = rect(100, 100, 200, 100)
    const { session, stage, spies } = setup(deck([a]))
    drag(stage, stage, at(150, 150), at(151, 151), 2)
    expect(session.transactions).toHaveLength(0)
    expect(spies.onSelect).toHaveBeenCalledWith([a.id])
  })

  test('moving a group moves every member; moving a connector alone detaches it', () => {
    const a = rect(100, 100, 200, 100, { group: 'g1' }),
      b = rect(400, 100, 200, 100, { group: 'g1' }),
      c = rect(100, 600, 200, 100)
    const line: SlideObject = {
      ...makeLine({ width: 1920, height: 1080 }),
      x: 300,
      y: 650,
      w: 400,
      h: 0,
      line: { start: 'none', end: 'arrow', from: c.id, to: a.id },
    }
    const { session, stage } = setup(deck([a, b, c, line]))
    // The connector is drawn between c's top edge (200, 600) and a's bottom edge (200, 200).
    // Drag it sideways by its middle.
    drag(stage, stage, at(200, 400), at(300, 400))
    const l = session.model.slides[0].objects.find((o) => o.id === line.id)!
    expect([l.x, l.y]).toEqual([300, 200])
    expect(l.line!.from).toBeUndefined()
    expect(l.line!.to).toBeUndefined()
    drag(stage, stage, at(150, 150), at(250, 250))
    const objs = session.model.slides[0].objects
    expect([objs[0].x, objs[0].y, objs[1].x, objs[1].y]).toEqual([200, 200, 500, 200])
    expect(session.transactions.map((t) => t.label)).toEqual(['Move', 'Move'])
  })

  test('a connector moved with both ends keeps its links', () => {
    const c = rect(100, 600, 200, 100)
    const d = rect(800, 600, 200, 100)
    const line: SlideObject = {
      ...makeLine({ width: 1920, height: 1080 }),
      x: 300,
      y: 650,
      w: 500,
      h: 0,
      line: { start: 'none', end: 'arrow', from: c.id, to: d.id },
    }
    const { session, stage } = setup(deck([c, d, line]), { selection: [c.id, d.id, line.id] })
    drag(stage, stage, at(150, 650), at(150, 700))
    const l = session.model.slides[0].objects.find((o) => o.id === line.id)!
    expect(l.line).toMatchObject({ from: c.id, to: d.id })
  })

  test('locked objects select (with a locked frame) but do not move', () => {
    const a = rect(100, 100, 200, 100, { locked: true })
    const { session, stage, host } = setup(deck([a]))
    drag(stage, stage, at(150, 150), at(400, 400))
    expect(session.transactions).toHaveLength(0)
    expect(host.querySelector('.sl-frame-locked')).toBeTruthy()
    expect(host.querySelector('[data-handle]')).toBeNull()
  })

  test('Shift/Cmd-click toggles selection without starting a move', () => {
    const a = rect(100, 100, 200, 100),
      b = rect(600, 100, 200, 100)
    const { session, stage, spies, host } = setup(deck([a, b]), { selection: [a.id] })
    drag(stage, stage, at(650, 150), at(800, 300), 3, { shiftKey: true })
    expect(spies.onSelect).toHaveBeenLastCalledWith([a.id, b.id])
    expect(session.transactions).toHaveLength(0)
    expect(host.querySelector('.sl-frame-multi')).toBeTruthy()
    pointer(stage, 'pointerdown', ...at(650, 150), { metaKey: true })
    pointer(stage, 'pointerup', ...at(650, 150), { metaKey: true })
    expect(spies.onSelect).toHaveBeenLastCalledWith([a.id])
  })

  test('a secondary click selects what is under the pointer and nothing else', () => {
    const a = rect(100, 100, 200, 100),
      b = rect(600, 100, 200, 100)
    const { spies, stage, session } = setup(deck([a, b]), { selection: [a.id] })
    pointer(stage, 'pointerdown', ...at(150, 150), { button: 2 })
    expect(spies.onSelect).not.toHaveBeenCalled()
    pointer(stage, 'pointerdown', ...at(650, 150), { button: 2 })
    expect(spies.onSelect).toHaveBeenCalledWith([b.id])
    pointer(stage, 'pointerdown', ...at(1500, 900), { button: 2 })
    expect(spies.onSelect).toHaveBeenCalledTimes(1)
    pointer(stage, 'pointermove', ...at(900, 900))
    expect(session.transactions).toHaveLength(0)
  })

  test('pointer cancel, lost capture and Escape end a gesture without committing', () => {
    const a = rect(100, 100, 200, 100)
    const { session, stage, spies } = setup(deck([a]))
    const release = vi.fn()
    stage.hasPointerCapture = () => true
    stage.releasePointerCapture = release
    stage.setPointerCapture = () => {
      throw new Error('InvalidPointerId')
    }
    pointer(stage, 'pointerdown', ...at(150, 150), { pointerId: 1 })
    pointer(stage, 'pointermove', ...at(400, 400), { pointerId: 1 })
    pointer(stage, 'pointercancel', ...at(400, 400), { pointerId: 1 })
    expect(release).toHaveBeenCalled()
    pointer(stage, 'pointerdown', ...at(150, 150))
    pointer(stage, 'pointermove', ...at(400, 400))
    pointer(stage, 'lostpointercapture', 0, 0)
    pointer(stage, 'pointerup', ...at(400, 400))
    expect(session.transactions).toHaveLength(0)
    // Without a gesture, Escape goes to the editor's key handler.
    key(stage, 'Escape')
    expect(spies.onKeyDown).toHaveBeenCalledTimes(1)
    pointer(stage, 'pointerdown', ...at(150, 150))
    pointer(stage, 'pointermove', ...at(400, 400))
    key(stage, 'Escape')
    expect(spies.onKeyDown).toHaveBeenCalledTimes(1)
    expect(session.transactions).toHaveLength(0)
  })
})

describe('marquee', () => {
  test('dragging on empty space selects intersecting objects and Escape restores the previous selection', () => {
    const a = rect(100, 100, 200, 100),
      b = rect(400, 100, 200, 100, { group: 'g' }),
      b2 = rect(400, 800, 100, 100, { group: 'g' }),
      c = rect(1200, 800, 200, 100)
    const { spies, stage, host, session } = setup(deck([a, b, b2, c]), { selection: [c.id] })
    pointer(stage, 'pointerdown', ...at(50, 50))
    expect(spies.onSelect).toHaveBeenLastCalledWith([])
    // Below the drag threshold nothing happens yet.
    pointer(stage, 'pointermove', ...at(52, 52))
    expect(host.querySelector('.sl-marquee')).toBeNull()
    pointer(stage, 'pointermove', ...at(450, 150))
    // The group member outside the marquee comes along.
    expect(spies.onSelect).toHaveBeenLastCalledWith([a.id, b.id, b2.id])
    expect(host.querySelector('.sl-marquee')).toBeTruthy()
    pointer(stage, 'pointerup', ...at(450, 150))
    expect(host.querySelector('.sl-marquee')).toBeNull()
    expect(session.transactions).toHaveLength(0)

    // Additive marquee keeps the base; Escape restores it.
    pointer(stage, 'pointerdown', ...at(1000, 50), { shiftKey: true })
    pointer(stage, 'pointermove', ...at(1300, 900), { shiftKey: true })
    expect(spies.onSelect).toHaveBeenLastCalledWith([a.id, b.id, b2.id, c.id])
    key(stage, 'Escape')
    expect(spies.onSelect).toHaveBeenLastCalledWith([a.id, b.id, b2.id])
  })
})

describe('resizing', () => {
  const corner = (o: { x: number; y: number; w: number; h: number }, h: string): [number, number] => {
    const x = h.includes('w') ? o.x : h.includes('e') ? o.x + o.w : o.x + o.w / 2
    const y = h.includes('n') ? o.y : h.includes('s') ? o.y + o.h : o.y + o.h / 2
    return at(x, y)
  }

  test.each([
    ['nw', [-50, -40], [50, 60, 250, 140]],
    ['n', [0, -40], [100, 60, 200, 140]],
    ['ne', [50, -40], [100, 60, 250, 140]],
    ['e', [50, 0], [100, 100, 250, 100]],
    ['se', [50, 40], [100, 100, 250, 140]],
    ['s', [0, 40], [100, 100, 200, 140]],
    ['sw', [-50, 40], [50, 100, 250, 140]],
    ['w', [-50, 0], [50, 100, 250, 100]],
  ] as const)('the %s handle resizes from the opposite side', (h, [dx, dy], box) => {
    const a = rect(100, 100, 200, 100)
    const { session, stage, host } = setup(deck([a]), { selection: [a.id] })
    const handle = host.querySelector(`[data-handle="${h}"]`)!
    const from = corner(a, h)
    drag(handle, stage, from, [from[0] + dx * Z, from[1] + dy * Z])
    const o = session.model.slides[0].objects[0]
    expect([o.x, o.y, o.w, o.h]).toEqual(box)
    expect(session.transactions).toHaveLength(1)
    expect(session.transactions[0].label).toBe('Resize')
  })

  test('Shift keeps the aspect ratio and Alt resizes from the center', () => {
    const a = rect(100, 100, 200, 100)
    const { session, stage, host } = setup(deck([a]), { selection: [a.id] })
    drag(host.querySelector('[data-handle="se"]')!, stage, at(300, 200), at(500, 220), 4, {
      shiftKey: true,
    })
    let o = session.model.slides[0].objects[0]
    expect(o.w / o.h).toBeCloseTo(2, 5)
    act(() => void session.undo())
    drag(host.querySelector('[data-handle="e"]')!, stage, at(300, 150), at(350, 150), 4, {
      altKey: true,
    })
    o = session.model.slides[0].objects[0]
    expect([o.x, o.w]).toEqual([50, 300])
  })

  test('snapping pulls a resized edge onto a nearby object edge and shows a guide', () => {
    const a = rect(100, 100, 200, 100),
      b = rect(500, 400, 200, 100)
    const { session, stage, host } = setup(deck([a, b]), { selection: [a.id], snapping: true })
    const handle = host.querySelector('[data-handle="e"]')!
    pointer(handle, 'pointerdown', ...at(300, 150))
    pointer(stage, 'pointermove', ...at(496, 150))
    expect(host.querySelector('.sl-guides')).toBeTruthy()
    pointer(stage, 'pointerup', ...at(496, 150))
    expect(session.model.slides[0].objects[0].w).toBe(400)
  })

  test('several objects scale together inside their shared frame', () => {
    const a = rect(100, 100, 100, 100),
      b = rect(300, 100, 100, 100)
    const { session, stage, host } = setup(deck([a, b]), { selection: [a.id, b.id] })
    expect(host.querySelector('.sl-frame-multi')).toBeTruthy()
    drag(host.querySelector('[data-handle="e"]')!, stage, at(400, 150), at(700, 150))
    const [oa, ob] = session.model.slides[0].objects
    expect([oa.x, oa.w, ob.x, ob.w]).toEqual([100, 200, 500, 200])
  })

  test('mixed rotations keep the aspect ratio when scaled together', () => {
    const a = rect(100, 100, 100, 100, { rotation: 30 }),
      b = rect(300, 100, 100, 100)
    const { session, stage, host } = setup(deck([a, b]), { selection: [a.id, b.id] })
    const frameEl = host.querySelector<HTMLElement>('.sl-frame')!
    const fx = parseFloat(frameEl.style.left) + parseFloat(frameEl.style.width)
    const fy = parseFloat(frameEl.style.top) + parseFloat(frameEl.style.height)
    drag(host.querySelector('[data-handle="se"]')!, stage, at(fx, fy), at(fx + 100, fy))
    const [oa, ob] = session.model.slides[0].objects
    // Uniform scale: both stay square.
    expect(oa.w).toBeCloseTo(oa.h, 5)
    expect(ob.w).toBeCloseTo(ob.h, 5)
    expect(ob.w).toBeGreaterThan(100)
  })

  test('resizing a natural-size image fixes its size; auto-height text only drops height when dragged vertically', () => {
    const img = makeImage(IMG, { width: 1920, height: 1080 })
    const text = {
      ...makeTextBox({ width: 1920, height: 1080 }),
      type: 'shape',
      shape: 'rect',
      x: 100,
      y: 700,
      w: 400,
      h: 100,
    } as SlideObject
    text.text = { paragraphs: [{ runs: [{ text: 'Hi' }] }], autoHeight: true, valign: 'top' }
    const { session, stage, host } = setup(deck([img, text]), { selection: [img.id] })
    expect(img.image!.natural).toBe(true)
    const ix = img.x + img.w,
      iy = img.y + img.h / 2
    drag(host.querySelector('[data-handle="e"]')!, stage, at(ix, iy), at(ix + 40, iy))
    const i2 = session.model.slides[0].objects[0]
    expect(i2.image!.natural).toBeFalsy()
    expect(i2.w).toBe(img.w + 40)

    // Select the auto-height text and drag its right edge: the height keeps following the content.
    drag(stage, stage, at(150, 720), at(150, 720), 1)
    drag(host.querySelector('[data-handle="e"]')!, stage, at(500, 750), at(600, 750))
    let t = session.model.slides[0].objects[1]
    expect(t.w).toBe(500)
    expect(t.text!.autoHeight).toBe(true)
    // Dragging its bottom edge turns automatic height off.
    drag(host.querySelector('[data-handle="s"]')!, stage, at(350, 800), at(350, 900))
    t = session.model.slides[0].objects[1]
    expect(t.text!.autoHeight).toBe(false)
    expect(t.h).toBe(200)
  })

  test('automatic-height text boxes only show horizontal handles', () => {
    const t = { ...makeTextBox({ width: 1920, height: 1080 }), x: 100, y: 100 }
    const { host } = setup(deck([t]), { selection: [t.id] })
    expect(
      [...host.querySelectorAll('[data-handle]')].map((h) => h.getAttribute('data-handle')),
    ).toEqual(['e', 'w', 'rotate'])
  })

  test('locked members of a selection stay put while the others resize', () => {
    const a = rect(100, 100, 100, 100, { locked: true }),
      b = rect(300, 100, 100, 100)
    const { session, stage, host } = setup(deck([a, b]), { selection: [a.id, b.id] })
    drag(host.querySelector('[data-handle="e"]')!, stage, at(400, 150), at(500, 150))
    const [oa, ob] = session.model.slides[0].objects
    expect([oa.x, oa.w]).toEqual([100, 100])
    expect(ob.w).toBeGreaterThan(100)
  })
})

describe('rotating', () => {
  test('one object rotates about its center, snapping to 15° with Shift', () => {
    const a = rect(100, 100, 200, 100)
    const { session, stage, host } = setup(deck([a]), { selection: [a.id] })
    const handle = host.querySelector('[data-handle="rotate"]')!
    // Center (200, 150). Start straight above, end to the right: +90°.
    drag(handle, stage, at(200, 50), at(300, 151), 4, { shiftKey: true })
    expect(session.model.slides[0].objects[0].rotation).toBe(90)
    expect(session.transactions[0].label).toBe('Rotate')
    // Counter-clockwise without Shift normalizes into [0, 360).
    drag(host.querySelector('[data-handle="rotate"]')!, stage, at(200, 50), at(100, 150))
    expect(session.model.slides[0].objects[0].rotation).toBeCloseTo(0, 5)
  })

  test('several objects rotate around the shared center', () => {
    const a = rect(100, 100, 100, 100),
      b = rect(300, 100, 100, 100)
    const { session, stage, host } = setup(deck([a, b]), { selection: [a.id, b.id] })
    // Frame center (250, 150); start above, end below-right → ~+93° snapped to 90 with Shift.
    drag(host.querySelector('[data-handle="rotate"]')!, stage, at(250, 50), at(350, 145), 4, {
      shiftKey: true,
    })
    const [oa, ob] = session.model.slides[0].objects
    expect(oa.rotation).toBe(90)
    expect(ob.rotation).toBe(90)
    expect(oa.y).toBeLessThan(ob.y)
    drag(host.querySelector('[data-handle="rotate"]')!, stage, at(250, 0), at(260, 0))
    expect(session.transactions).toHaveLength(2)
  })
})

describe('line ends', () => {
  function lineDeck() {
    const target = rect(1000, 400, 200, 200)
    const line: SlideObject = {
      ...makeLine({ width: 1920, height: 1080 }),
      x: 100,
      y: 500,
      w: 400,
      h: 0,
    }
    return { target, line, file: deck([target, line]) }
  }

  test('dropping an end on an object connects it to the object center and shows a drop target', () => {
    const { target, line, file } = lineDeck()
    const { session, stage, host } = setup(file, { selection: [line.id], snapping: true })
    expect(host.querySelector('.sl-line-frame')).toBeTruthy()
    const end = host.querySelector('[data-handle="end-b"]')!
    pointer(end, 'pointerdown', ...at(500, 500))
    pointer(stage, 'pointermove', ...at(1050, 450))
    expect(host.querySelector('.sl-drop-target')).toBeTruthy()
    pointer(stage, 'pointerup', ...at(1050, 450))
    const l = session.model.slides[0].objects.find((o) => o.id === line.id)!
    expect(session.transactions[0].label).toBe('Connect')
    expect(l.line!.to).toBe(target.id)
    // Connected ends sit on the target's edge, facing the other end.
    expect([l.x + l.w, l.y]).toEqual([1000, 500])
  })

  test('moving the start end with Ctrl does not connect and flips the box when crossed', () => {
    const { line, file } = lineDeck()
    const { session, stage, host } = setup(file, { selection: [line.id], snapping: true })
    dragHeld(host.querySelector('[data-handle="end-a"]')!, stage, at(100, 500), at(1100, 700), {
      ctrlKey: true,
    })
    const l = session.model.slides[0].objects.find((o) => o.id === line.id)!
    expect(session.transactions[0].label).toBe('Move line end')
    expect(l.line!.from).toBeUndefined()
    expect(l.line!.flipX).toBe(true)
    expect([l.x, l.y, l.w, l.h]).toEqual([500, 500, 600, 200])
  })
})

describe('cropping', () => {
  function imageDeck(natural = false) {
    const img = makeImage(
      IMG,
      { width: 1920, height: 1080 },
      natural ? null : { width: 800, height: 400 },
      {
        x: 200,
        y: 200,
        w: 800,
        h: 400,
        rotation: 0,
      },
    )
    if (natural) img.image!.natural = true
    return { img, file: deck([img]) }
  }

  test.each([
    ['l', [100, 0], 'l'],
    ['r', [-100, 0], 'r'],
    ['t', [0, 50], 't'],
    ['b', [0, -50], 'b'],
  ] as const)('dragging the %s crop bar trims that edge', (edge, [dx, dy], key_) => {
    const { img, file } = imageDeck()
    const { session, stage, host } = setup(file, { selection: [img.id], cropping: img.id })
    const bar = host.querySelector(`[data-handle="crop-${edge}"]`)!
    expect(host.querySelector('.sl-crop-ghost')).toBeTruthy()
    const p: [number, number] =
      edge === 'l'
        ? at(200, 400)
        : edge === 'r'
          ? at(1000, 400)
          : edge === 't'
            ? at(600, 200)
            : at(600, 600)
    drag(bar, stage, p, [p[0] + dx * Z, p[1] + dy * Z])
    const o = session.model.slides[0].objects[0]
    expect(session.transactions[0].label).toBe('Crop image')
    expect(o.image!.crop[key_]).toBeCloseTo(edge === 'l' || edge === 'r' ? 100 / 800 : 50 / 400, 5)
    expect(edge === 'l' || edge === 'r' ? o.w : o.h).toBeCloseTo(
      edge === 'l' || edge === 'r' ? 700 : 350,
      5,
    )
  })

  test('cropping a natural-size image fixes its size; Enter/Escape leave crop mode', () => {
    const { img, file } = imageDeck(true)
    const { session, stage, host, spies } = setup(file, { selection: [img.id], cropping: img.id })
    const o0 = session.model.slides[0].objects[0]
    const right = at(o0.x + o0.w, o0.y + o0.h / 2)
    drag(host.querySelector('[data-handle="crop-r"]')!, stage, right, [right[0] - 20, right[1]])
    const ops = session.transactions[0].ops
    expect(ops.some((op) => JSON.stringify(op).includes('"natural"'))).toBe(true)
    expect(session.model.slides[0].objects[0].image!.natural).toBe(false)
    key(stage, 'Enter')
    expect(spies.onCrop).toHaveBeenLastCalledWith(null)
    expect(host.querySelector('.sl-crop-ghost')).toBeNull()
    expect(spies.onKeyDown).not.toHaveBeenCalled()
  })

  test('clicking off the image ends crop mode; Escape also ends it', () => {
    const { img, file } = imageDeck()
    const a = setup(file, { selection: [img.id], cropping: img.id })
    key(a.stage, 'Escape')
    expect(a.spies.onCrop).toHaveBeenCalledWith(null)
    unmountAll()
    const b = setup(file, { selection: [img.id], cropping: img.id })
    pointer(b.stage, 'pointerdown', ...at(1500, 900))
    expect(b.spies.onCrop).toHaveBeenCalledWith(null)
  })
})

describe('double-click', () => {
  const dbl = (el: Element, x: number, y: number) =>
    act(() => {
      el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: x, clientY: y }))
    })

  test('text and shapes enter text editing with a caret; tables without one', () => {
    const shape = rect(100, 100, 200, 100)
    const table = { ...makeTable(2, 2, { width: 1920, height: 1080 }), x: 600, y: 100, w: 400, h: 200 }
    const { stage, spies, host } = setup(deck([shape, table]))
    dbl(stage, ...at(150, 150))
    expect(spies.onSelect).toHaveBeenLastCalledWith([shape.id])
    expect(spies.onEdit).toHaveBeenLastCalledWith(shape.id, { x: 75, y: 75 })
    // The shape has no text yet: the inline editor uses the fallback body.
    expect(host.querySelector('.sl-inline')).toBeTruthy()
    // Pointer events inside the inline editor are left alone.
    pointer(host.querySelector('.sl-inline')!, 'pointerdown', ...at(150, 150))
    dbl(host.querySelector('.sl-inline')!, ...at(150, 150))
    expect(spies.onEdit).toHaveBeenCalledTimes(1)
    dbl(stage, ...at(700, 200))
    expect(spies.onEdit).toHaveBeenLastCalledWith(table.id, null)
    expect(host.querySelector('.sl-table-edit, .sl-inline-table, table')).toBeTruthy()
    // Clicking the stage while editing stops editing.
    pointer(stage, 'pointerdown', ...at(1500, 900))
    expect(spies.onEdit).toHaveBeenLastCalledWith(null, undefined)
  })

  test('images enter crop mode; empty space does nothing; read-only does not edit', () => {
    const img = makeImage(
      IMG,
      { width: 1920, height: 1080 },
      { width: 4, height: 3 },
      {
        x: 200,
        y: 200,
        w: 400,
        h: 300,
        rotation: 0,
      },
    )
    const { stage, spies } = setup(deck([img]))
    dbl(stage, ...at(1500, 900))
    expect(spies.onSelect).not.toHaveBeenCalled()
    dbl(stage, ...at(300, 300))
    expect(spies.onCrop).toHaveBeenCalledWith(img.id)
    unmountAll()
    const ro = setup(deck([img, rect(1000, 100, 100, 100)]), { readOnly: true })
    dbl(ro.stage, ...at(300, 300))
    dbl(ro.stage, ...at(1050, 150))
    expect(ro.spies.onCrop).not.toHaveBeenCalled()
    expect(ro.spies.onEdit).not.toHaveBeenCalled()
  })

  test('double-clicking a group member steps into the group', () => {
    const a = rect(100, 100, 100, 100, { group: 'g' }),
      b = rect(300, 100, 100, 100, { group: 'g' })
    const { stage, spies } = setup(deck([a, b]), { selection: [a.id, b.id] })
    dbl(stage, ...at(350, 150))
    expect(spies.onSelect).toHaveBeenLastCalledWith([b.id])
    expect(spies.onEdit).not.toHaveBeenCalled()
    dbl(stage, ...at(350, 150))
    expect(spies.onEdit).toHaveBeenCalledWith(b.id, expect.anything())
  })

  test('empty image and chart placeholders ask the editor to fill them', () => {
    const f = blankSlides()
    for (const id of ['layout-image', 'layout-chart']) {
      const slide = instantiateLayout(f.layouts.find((l) => l.id === id))
      const ph = slide.objects.find((o) => o.placeholder === 'image' || o.placeholder === 'chart')!
      const { stage, spies } = setup({ ...f, slides: [slide] })
      dbl(stage, ...at(ph.x + 10, ph.y + 10))
      expect(spies.onPlaceholder).toHaveBeenCalledWith(
        expect.objectContaining({ id: ph.id, empty: true }),
      )
      unmountAll()
    }
  })
})

describe('inline editors on the stage', () => {
  test('editing text renders InlineText; edits and exit report back and refocus the stage', () => {
    const t = { ...makeTextBox({ width: 1920, height: 1080 }), x: 100, y: 100 }
    t.text = { paragraphs: [{ runs: [{ text: 'Hello' }] }], autoHeight: true, valign: 'top' }
    const { host, spies, stage } = setup(deck([t]), { selection: [t.id], editing: t.id })
    const inline = host.querySelector<HTMLElement>('.sl-inline [contenteditable]')!
    expect(inline.textContent).toContain('Hello')
    // No handles while editing.
    expect(host.querySelector('[data-handle]')).toBeNull()
    act(() => {
      inline.querySelector('.sl-p')!.textContent = 'Hello there'
      inline.dispatchEvent(new Event('input', { bubbles: true }))
    })
    key(inline, 'Escape')
    expect(spies.onTextChange).toHaveBeenCalledWith(t.id, [{ runs: [{ text: 'Hello there' }] }])
    expect(spies.onEdit).toHaveBeenLastCalledWith(null, undefined)
    expect(document.activeElement).toBe(stage)
  })

  test('editing a table renders the table editor and reports cell changes', () => {
    const table = { ...makeTable(2, 2, { width: 1920, height: 1080 }), x: 100, y: 100, w: 400, h: 200 }
    const { host, spies, stage } = setup(deck([table]), { selection: [table.id], editing: table.id })
    const cell = host.querySelector<HTMLElement>('textarea, input, [contenteditable]')!
    expect(cell).toBeTruthy()
    const setter = Object.getOwnPropertyDescriptor(
      cell instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
      'value',
    )!.set!
    act(() => {
      setter.call(cell, 'A1')
      cell.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(spies.onTableChange).toHaveBeenCalledWith(table.id, [
      ['A1', ''],
      ['', ''],
    ])
    key(cell, 'Escape')
    expect(spies.onEdit).toHaveBeenLastCalledWith(null, undefined)
    expect(document.activeElement).toBe(stage)
  })
})

describe('master editing', () => {
  test('a layout target is drawn and edited like a slide', () => {
    const f = blankSlides()
    const { session, stage, host } = setup(f, { layout: true })
    const ph = session.model.layouts[0].objects[0]
    expect(host.querySelector(`[data-object="${ph.id}"]`)).toBeTruthy()
    expect(host.querySelector('.test-overlay')!.textContent).toBe(
      String(session.model.layouts[0].objects.length),
    )
    drag(stage, stage, at(ph.x + 20, ph.y + 20), at(ph.x + 120, ph.y + 20))
    expect(session.transactions).toHaveLength(1)
    expect(session.model.layouts[0].objects[0].x).toBe(ph.x + 100)
  })
})
