// @vitest-environment jsdom
// Every SlidesEditor command through the real registry: inserting, object actions, text formatting,
// arranging, slide management, design panels, presenting, zoom and comments, with the transactions,
// selection, panels and messages each one produces.
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import { applyOps, set } from '../model/ops'
import { takeCommentRequest } from '../review/compose'
import {
  actEnvironment,
  click,
  mount,
  setupEditor,
  stubImages,
  unmountAll,
  type EditorHarness,
} from './dom.test-utils'
import { deckWith, lastTx, objectOf, select, shape, stageLabel, textBox } from './editor.test-utils'
import { insertSlide } from './edits'
import { shapeKinds } from './shapes'
import { deterministicIds } from './testkit'

beforeAll(() => {
  actEnvironment()
  stubImages()
})
let restoreIds: () => void
beforeEach(() => {
  restoreIds = deterministicIds()
})
afterEach(() => {
  unmountAll()
  restoreIds()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const objs = (j: EditorHarness, i = 0) => j.session.model.slides[i].objects
const announced = (j: EditorHarness) =>
  j.el.querySelector('.sl-editor > [aria-live="polite"]')!.textContent
const state = (j: EditorHarness, id: string) => j.registry.state(j.registry.get(id)!)
const checked = (j: EditorHarness, id: string) => j.registry.get(id)!.checked!()
const value = (j: EditorHarness, id: string) => j.registry.get(id)!.value!()

describe('insert commands', () => {
  test('text box, every shape, lines, chart and tables insert one selected object each', async () => {
    const j = setupEditor(deckWith([]))
    await j.run('insert.textBox')
    expect(objs(j).at(-1)!.type).toBe('text')
    expect(lastTx(j).label).toBe('Insert text box')
    // A new text box opens for typing.
    expect(j.el.querySelector('[contenteditable="true"]')).toBeTruthy()
    for (const k of shapeKinds) {
      expect(await j.run('insert.shape.' + k)).toBe(true)
      expect(objs(j).at(-1)!.shape).toBe(k)
    }
    await j.run('insert.shape', 'ellipse')
    expect(objs(j).at(-1)!.shape).toBe('ellipse')
    await j.run('insert.shape')
    expect(objs(j).at(-1)!.shape).toBe('rect')
    expect(j.registry.get('insert.shape')!.options!().map((o) => o.value)).toEqual(shapeKinds)
    expect(value(j, 'insert.shape')).toBe('')
    await j.run('insert.line')
    expect(objs(j).at(-1)!.line).toEqual({ start: 'none', end: 'none' })
    await j.run('insert.arrow')
    expect(objs(j).at(-1)!.line!.end).toBe('arrow')
    await j.run('insert.chart')
    expect(objs(j).at(-1)!.type).toBe('chart')
    await j.run('insert.table', '2x4')
    expect(objs(j).at(-1)!.table!.rows).toHaveLength(2)
    expect(objs(j).at(-1)!.table!.rows[0]).toHaveLength(4)
    // Every insert is one undo step and selects the new object.
    expect(j.session.steps()).toBe(j.session.transactions.length)
    expect(lastTx(j).after!.selection).toEqual({ objects: [objs(j).at(-1)!.id] })
  })

  test('Table… without a size opens the picker; Cancel closes it and Insert adds the table', async () => {
    const j = setupEditor(deckWith([]))
    await j.run('insert.table')
    const dialog = () => document.querySelector('.sl-dialog')
    expect(dialog()!.getAttribute('aria-label')).toBe('Insert table')
    click([...dialog()!.querySelectorAll('button')].find((b) => b.textContent === 'Cancel'))
    expect(dialog()).toBeNull()
    await j.run('insert.table')
    act(() => dialog()!.querySelector('form')!.requestSubmit())
    expect(dialog()).toBeNull()
    expect(objs(j).at(-1)!.table!.rows).toHaveLength(3)
    expect(lastTx(j).label).toBe('Insert table')
  })

  test('a connector needs exactly two objects and joins them', async () => {
    const a = shape(100, 100),
      b = shape(800, 100)
    const j = setupEditor(deckWith([a, b]))
    expect(state(j, 'insert.connector')).toBe('Select exactly two objects')
    select(j, [a.id, b.id])
    expect(await j.run('insert.connector')).toBe(true)
    const line = objs(j).at(-1)!
    expect(line.line).toMatchObject({ from: a.id, to: b.id, end: 'arrow' })
    expect(lastTx(j).label).toBe('Insert connector')
  })

  test('New slide (toolbar, filmstrip and Slide menu) inserts after the current slide and shows it', async () => {
    const j = setupEditor(blankSlides())
    await j.run('insert.slide')
    expect(j.session.model.slides).toHaveLength(2)
    expect(stageLabel(j)).toMatch(/^Slide 2 of 2/)
    await j.run('slide.new')
    expect(j.session.model.slides).toHaveLength(3)
    click(j.el.querySelector('.sl-film-new'))
    expect(j.session.model.slides).toHaveLength(4)
    expect(stageLabel(j)).toMatch(/^Slide 4 of 4/)
  })
})

describe('object commands', () => {
  test('duplicate, delete and select all/none need and keep a sensible selection', async () => {
    const a = shape(100, 100),
      b = shape(500, 100)
    const j = setupEditor(deckWith([a, b]))
    expect(state(j, 'object.duplicate')).toBe('Select an object first')
    expect(state(j, 'object.delete')).toBe('Select an object first')
    await j.run('object.selectAll')
    expect(announced(j)).toBe('2 objects selected')
    await j.run('object.duplicate')
    expect(objs(j)).toHaveLength(4)
    expect(lastTx(j).label).toBe('Duplicate')
    // The copies are selected; deleting removes just them.
    await j.run('object.delete')
    expect(lastTx(j).label).toBe('Delete objects')
    expect(objs(j).map((o) => o.id)).toEqual([a.id, b.id])
    select(j, [a.id])
    expect(announced(j)).toMatch(/^Selected /)
    await j.run('object.delete')
    expect(lastTx(j).label).toBe('Delete')
    expect(objs(j).map((o) => o.id)).toEqual([b.id])
    select(j, [b.id])
    await j.run('object.deselect')
    expect(state(j, 'object.delete')).toBe('Select an object first')
  })

  test('locked objects are neither deleted nor moved, with a note', async () => {
    const a = shape(100, 100, 200, 100, { locked: true }),
      b = shape(500, 100)
    const j = setupEditor(deckWith([a, b]))
    select(j, [a.id, b.id])
    await j.run('object.delete')
    expect(j.notes.at(-1)!.message).toBe('Locked objects weren’t deleted. Unlock them first.')
    expect(objs(j).map((o) => o.id)).toEqual([a.id])
    select(j, [a.id])
    const n = j.session.transactions.length
    await j.run('object.delete')
    expect(j.session.transactions.length).toBe(n)
    await j.run('object.nudgeRight')
    expect(j.notes.at(-1)!.message).toBe('Locked objects don’t move.')
    expect(objectOf(j, a.id).x).toBe(100)
  })

  test('nudging moves by 1px or 10px and repeated nudges are one undo step', async () => {
    const a = shape(100, 100)
    const j = setupEditor(deckWith([a]))
    select(j, [a.id])
    const moves: [string, number, number][] = [
      ['object.nudgeLeft', -1, 0],
      ['object.nudgeRight', 1, 0],
      ['object.nudgeUp', 0, -1],
      ['object.nudgeDown', 0, 1],
      ['object.nudgeLeftFar', -10, 0],
      ['object.nudgeRightFar', 10, 0],
      ['object.nudgeUpFar', 0, -10],
      ['object.nudgeDownFar', 0, 10],
    ]
    for (const [id, dx, dy] of moves) {
      const { x, y } = objectOf(j, a.id)
      await j.run(id)
      expect([objectOf(j, a.id).x - x, objectOf(j, a.id).y - y]).toEqual([dx, dy])
    }
    expect(j.session.steps()).toBe(1)
    expect(lastTx(j).group).toBe('nudge:' + a.id)
  })

  test('Tab and Shift+Tab walk the objects; Enter edits text, shapes and tables only', async () => {
    const t = textBox('Hello'),
      s = shape(500, 500),
      img = {
        ...shape(900, 100),
        type: 'image' as const,
        shape: undefined,
        image: { item: 'i', crop: { l: 0, t: 0, r: 0, b: 0 }, mask: 'none' as const },
      }
    const j = setupEditor(deckWith([t, s, img]))
    await j.run('object.next')
    expect(lastSelection(j)).toEqual([t.id])
    await j.run('object.next')
    expect(lastSelection(j)).toEqual([s.id])
    await j.run('object.previous')
    expect(lastSelection(j)).toEqual([t.id])
    expect(state(j, 'object.editText')).toBe(true)
    await j.run('object.editText')
    expect(j.el.querySelector('[contenteditable="true"]')).toBeTruthy()
    select(j, [img.id])
    expect(state(j, 'object.editText')).toBe('Select a text box, shape or table')
    select(j, [s.id])
    expect(state(j, 'object.editText')).toBe(true)
  })

  test('format.crop toggles crop mode for an image; Escape leaves crop mode before clearing selection', async () => {
    const img = {
      ...shape(100, 100, 400, 300),
      type: 'image' as const,
      shape: undefined,
      image: { item: 'i', crop: { l: 0, t: 0, r: 0, b: 0 }, mask: 'none' as const },
    }
    const j = setupEditor(deckWith([img, shape(800, 600)]))
    expect(state(j, 'format.crop')).toBe('Select an image')
    select(j, [img.id])
    await j.run('format.crop')
    expect(checked(j, 'format.crop')).toBe(true)
    expect(j.el.querySelector('[data-handle="crop-r"]')).toBeTruthy()
    await j.run('format.crop')
    expect(checked(j, 'format.crop')).toBe(false)
    await j.run('format.crop')
    await j.run('object.deselect')
    expect(checked(j, 'format.crop')).toBe(false)
    expect(state(j, 'format.crop')).toBe(true)
    await j.run('object.deselect')
    expect(state(j, 'format.crop')).toBe('Select an image')
  })

  test('alt text and format options open the properties panel and focus the alt text field', () => {
    vi.useFakeTimers()
    const a = shape(100, 100)
    const j = setupEditor(deckWith([a]))
    act(() => void j.registry.run('format.options'))
    expect(j.opened).toEqual(['properties'])
    expect(j.registry.state(j.registry.get('format.altText')!)).toBe('Select one object')
    select(j, [a.id])
    const field = document.createElement('textarea')
    field.id = 'sl-alt-text'
    document.body.appendChild(field)
    act(() => void j.registry.run('format.altText'))
    expect(j.opened).toEqual(['properties', 'properties'])
    expect(document.activeElement).not.toBe(field)
    act(() => void vi.advanceTimersByTime(50))
    expect(document.activeElement).toBe(field)
  })
})

function lastSelection(j: EditorHarness) {
  // The announced selection is the most reliable read of the editor's local selection.
  const capture = j.anchors()!.capture() as { object?: string; objects?: string[] }
  return capture.objects ?? (capture.object ? [capture.object] : [])
}

describe('text formatting', () => {
  function fmt() {
    const t1 = textBox('Hello'),
      t2 = textBox([{ runs: [{ text: 'Bold', bold: true }] }], { y: 300 })
    const j = setupEditor(deckWith([t1, t2, shape(900, 900)]))
    return { j, t1, t2 }
  }
  const runsOf = (j: EditorHarness, id: string) =>
    objectOf(j, id).text!.paragraphs.flatMap((p) => p.runs)
  const parasOf = (j: EditorHarness, id: string) => objectOf(j, id).text!.paragraphs

  test('marks toggle on all selected text, reporting mixed states', async () => {
    const { j, t1, t2 } = fmt()
    expect(state(j, 'format.bold')).toBe('Select text or a text box')
    select(j, [t1.id, t2.id])
    expect(checked(j, 'format.bold')).toBe('mixed')
    await j.run('format.bold')
    expect(runsOf(j, t1.id)[0].bold).toBe(true)
    expect(runsOf(j, t2.id)[0].bold).toBe(true)
    expect(checked(j, 'format.bold')).toBe(true)
    await j.run('format.bold')
    expect(runsOf(j, t1.id)[0].bold).toBeFalsy()
    expect(checked(j, 'format.bold')).toBe(false)
    for (const [id, k] of [
      ['format.italic', 'italic'],
      ['format.underline', 'underline'],
      ['format.strike', 'strike'],
    ] as const) {
      await j.run(id)
      expect(runsOf(j, t1.id)[0][k]).toBe(true)
      expect(checked(j, id)).toBe(true)
    }
    await j.run('format.clear')
    expect(runsOf(j, t1.id)[0]).toEqual({ text: 'Hello' })
    expect(lastTx(j).label).toBe('Format text')
  })

  test('marks report off for boxes without text', async () => {
    const empty = textBox([{ runs: [] }])
    const j = setupEditor(deckWith([empty]))
    select(j, [empty.id])
    expect(checked(j, 'format.italic')).toBe(false)
  })

  test('color, highlight-free size and font controls read and write runs', async () => {
    const { j, t1, t2 } = fmt()
    select(j, [t1.id])
    await j.run('format.textColor', '#ff0000')
    expect(runsOf(j, t1.id)[0].color).toBe('#ff0000')
    expect(value(j, 'format.textColor')).toBe('#ff0000')
    await j.run('format.textColor', '')
    expect(runsOf(j, t1.id)[0].color).toBeUndefined()
    await j.run('format.fontSize', '48')
    expect(runsOf(j, t1.id)[0].size).toBe(48)
    expect(value(j, 'format.fontSize')).toBe('48')
    const n = j.session.transactions.length
    await j.run('format.fontSize', '')
    expect(j.session.transactions.length).toBe(n)
    select(j, [t1.id, t2.id])
    await j.run('format.fontSize', '20')
    await j.run('format.textColor', '#00ff00')
    select(j, [t1.id])
    await j.run('format.textColor', '#0000ff')
    select(j, [t1.id, t2.id])
    expect(value(j, 'format.textColor')).toBe('')
  })

  test('paragraph alignment, lists and indentation', async () => {
    const { j, t1 } = fmt()
    select(j, [t1.id])
    expect(j.registry.get('format.align')!.options!().map((o) => o.label)).toEqual([
      'Left',
      'Center',
      'Right',
      'Justify',
    ])
    await j.run('format.align', 'center')
    expect(parasOf(j, t1.id)[0].align).toBe('center')
    expect(value(j, 'format.align')).toBe('center')
    const n = j.session.transactions.length
    await j.run('format.align', '')
    expect(j.session.transactions.length).toBe(n)
    for (const [id, a] of [
      ['format.alignLeft', 'left'],
      ['format.alignRight', 'right'],
      ['format.alignJustify', 'justify'],
      ['format.alignCenter', 'center'],
    ] as const) {
      await j.run(id)
      expect(parasOf(j, t1.id)[0].align).toBe(a)
    }
    await j.run('format.bullets')
    expect(parasOf(j, t1.id)[0].bullet).toBe('disc')
    await j.run('format.numbered')
    expect(parasOf(j, t1.id)[0].bullet).toBe('number')
    // The same list again turns it off.
    await j.run('format.numbered')
    expect(parasOf(j, t1.id)[0].bullet).toBeUndefined()
    await j.run('format.indent')
    await j.run('format.indent')
    expect(parasOf(j, t1.id)[0].level).toBe(2)
    await j.run('format.outdent')
    await j.run('format.outdent')
    await j.run('format.outdent')
    expect(parasOf(j, t1.id)[0].level).toBeUndefined()
    // Mixed alignment reads as empty.
    const t2 = j.session.model.slides[0].objects[1]
    select(j, [t1.id, t2.id])
    expect(value(j, 'format.align')).toBe('')
  })

  test('while editing, formatting goes to the inline editor', async () => {
    const { j, t1 } = fmt()
    select(j, [t1.id])
    await j.run('object.editText')
    const execCommand = vi.fn((..._args: unknown[]) => true)
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true })
    Object.defineProperty(document, 'queryCommandState', { value: () => false, configurable: true })
    try {
      const n = j.session.transactions.length
      await j.run('format.bold')
      expect(execCommand).toHaveBeenCalledWith('bold', false, undefined)
      expect(j.session.transactions.length).toBe(n)
      expect(typeof checked(j, 'format.bold')).not.toBe('undefined')
    } finally {
      delete (document as Partial<Document>).execCommand
      delete (document as Partial<Document> & { queryCommandState?: unknown }).queryCommandState
    }
  })
})

describe('arrange commands', () => {
  function three() {
    const a = shape(100, 100, 100, 100),
      b = shape(400, 300, 300, 50),
      c = shape(1000, 500, 200, 200)
    return { a, b, c, j: setupEditor(deckWith([a, b, c])) }
  }
  const order = (j: EditorHarness) => objs(j).map((o) => o.id)

  test('stacking order commands', async () => {
    const { a, b, c, j } = three()
    select(j, [a.id])
    await j.run('arrange.front')
    expect(order(j)).toEqual([b.id, c.id, a.id])
    await j.run('arrange.backward')
    expect(order(j)).toEqual([b.id, a.id, c.id])
    await j.run('arrange.back')
    expect(order(j)).toEqual([a.id, b.id, c.id])
    await j.run('arrange.forward')
    expect(order(j)).toEqual([b.id, a.id, c.id])
  })

  test('align, distribute, rotate', async () => {
    const { a, b, c, j } = three()
    select(j, [a.id, b.id])
    expect(state(j, 'arrange.distribute.horizontal')).toBe('Select three or more objects')
    await j.run('arrange.align.left')
    expect(objectOf(j, b.id).x).toBe(100)
    expect(lastTx(j).label).toBe('Align left')
    for (const m of ['center', 'right', 'top', 'middle', 'bottom']) {
      expect(await j.run('arrange.align.' + m)).toBe(true)
      expect(lastTx(j).label).toBe('Align ' + m)
    }
    // Last aligned by bottoms.
    expect(objectOf(j, a.id).y + 100).toBe(objectOf(j, b.id).y + 50)
    const n = j.session.transactions.length
    await j.run('arrange.align', '')
    expect(j.session.transactions.length).toBe(n)
    await j.run('arrange.align', 'top')
    expect(lastTx(j).label).toBe('Align top')
    expect(j.registry.get('arrange.align')!.options!()).toHaveLength(6)
    expect(value(j, 'arrange.align')).toBe('')

    select(j, [a.id, b.id, c.id])
    await j.run('arrange.distribute.horizontal')
    expect(lastTx(j).label).toBe('Distribute')
    await j.run('arrange.distribute.vertical')
    expect(lastTx(j).label).toBe('Distribute')

    select(j, [c.id])
    await j.run('arrange.rotateRight')
    expect(objectOf(j, c.id).rotation).toBe(90)
    await j.run('arrange.rotateLeft')
    await j.run('arrange.rotateLeft')
    expect(objectOf(j, c.id).rotation).toBe(270)
  })

  test('group and ungroup; lock and unlock', async () => {
    const { a, b, j } = three()
    select(j, [a.id])
    expect(state(j, 'arrange.group')).toBe('Select two or more objects')
    expect(state(j, 'arrange.ungroup')).toBe('Select a group')
    select(j, [a.id, b.id])
    await j.run('arrange.group')
    const group = objectOf(j, a.id).group
    expect(group).toBeTruthy()
    expect(objectOf(j, b.id).group).toBe(group)
    expect(state(j, 'arrange.ungroup')).toBe(true)
    await j.run('arrange.ungroup')
    expect(objectOf(j, a.id).group).toBeUndefined()

    expect(checked(j, 'arrange.lock')).toBe(false)
    await j.run('arrange.lock')
    expect(objectOf(j, a.id).locked).toBe(true)
    expect(lastTx(j).label).toBe('Lock')
    expect(checked(j, 'arrange.lock')).toBe(true)
    await j.run('arrange.lock')
    expect(objectOf(j, a.id).locked).toBeUndefined()
    expect(lastTx(j).label).toBe('Unlock')
  })

  test('snapping toggles', async () => {
    const { j } = three()
    expect(checked(j, 'arrange.snap')).toBe(true)
    await j.run('arrange.snap')
    expect(checked(j, 'arrange.snap')).toBe(false)
  })
})

describe('slide commands', () => {
  test('duplicate, skip, move, delete and navigate', async () => {
    const f = deckWith([], 3)
    const ids = f.slides.map((s) => s.id)
    const j = setupEditor(f)
    const order = () => j.session.model.slides.map((s) => s.id)
    expect(state(j, 'slide.moveUp')).toBe('Already first')
    await j.run('slide.previous')
    expect(stageLabel(j)).toMatch(/^Slide 1 of 3/)
    await j.run('slide.moveEnd')
    expect(order()).toEqual([ids[1], ids[2], ids[0]])
    expect(stageLabel(j)).toMatch(/^Slide 3 of 3/)
    expect(state(j, 'slide.moveDown')).toBe('Already last')
    await j.run('slide.next')
    expect(stageLabel(j)).toMatch(/^Slide 3 of 3/)
    await j.run('slide.moveStart')
    expect(order()).toEqual(ids)
    await j.run('slide.moveDown')
    expect(order()).toEqual([ids[1], ids[0], ids[2]])
    await j.run('slide.moveUp')
    expect(order()).toEqual(ids)
    // Nothing to do: no transaction.
    const n = j.session.transactions.length
    await j.run('slide.moveStart')
    expect(j.session.transactions.length).toBe(n)

    expect(checked(j, 'slide.skip')).toBe(false)
    await j.run('slide.skip')
    expect(j.session.model.slides[0].skip).toBe(true)
    expect(lastTx(j).label).toBe('Skip slide')
    expect(checked(j, 'slide.skip')).toBe(true)
    await j.run('slide.skip')
    expect(lastTx(j).label).toBe('Unskip slide')

    await j.run('slide.duplicate')
    expect(j.session.model.slides).toHaveLength(4)
    expect(stageLabel(j)).toMatch(/^Slide 2 of 4/)
    await j.run('slide.delete')
    expect(j.session.model.slides.map((s) => s.id)).toEqual(ids)
    expect(lastTx(j).label).toBe('Delete slide')
  })

  test('commands act on every slide selected in the filmstrip', async () => {
    const f = deckWith([], 4)
    const ids = f.slides.map((s) => s.id)
    const j = setupEditor(f)
    const thumb = (i: number) => j.el.querySelector(`[data-slide="${ids[i]}"]`)!
    act(() => {
      thumb(1).dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, shiftKey: true }),
      )
    })
    expect(j.el.querySelectorAll('.sl-film-item.is-selected')).toHaveLength(2)
    await j.run('slide.skip')
    expect(j.session.model.slides.filter((s) => s.skip).map((s) => s.id)).toEqual([ids[0], ids[1]])
    await j.run('slide.moveEnd')
    expect(j.session.model.slides.map((s) => s.id)).toEqual([ids[2], ids[3], ids[0], ids[1]])
    expect(lastTx(j).label).toBe('Move slide')
    await j.run('slide.duplicate')
    expect(j.session.model.slides).toHaveLength(6)
    await j.run('slide.delete')
    expect(lastTx(j).label).toBe('Delete slides')
    expect(j.session.model.slides).toHaveLength(4)
  })

  test('layouts: apply from the toolbar select, open the panel, reset placeholders', async () => {
    let f = blankSlides()
    f = applyOps(f, insertSlide(f, f.slides[0].id).ops).root
    const j = setupEditor(f)
    expect(value(j, 'slide.layout')).toBe('layout-title')
    expect(j.registry.get('slide.layout')!.options!().length).toBe(f.layouts.length)
    await j.run('slide.layout', 'layout-title-body')
    expect(j.session.model.slides[0].layout).toBe('layout-title-body')
    expect(lastTx(j).label).toBe('Apply layout')
    await j.run('slide.layout', '')
    await j.run('slide.layouts')
    expect(j.opened).toEqual(['layouts', 'layouts'])
    // Move the title placeholder, then reset the layout.
    const title = j.session.model.slides[0].objects.find((o) => o.placeholder === 'title')!
    select(j, [title.id])
    await j.run('object.nudgeRightFar')
    expect(objectOf(j, title.id).x).not.toBe(120)
    await j.run('slide.resetLayout')
    expect(lastTx(j).label).toBe('Reset layout')
    expect(objectOf(j, title.id).x).toBe(120)
  })

  test('slides without a layout cannot be reset', () => {
    const j = setupEditor(deckWith([], 1, { layout: undefined }))
    expect(state(j, 'slide.resetLayout')).toBe('This slide has no layout')
  })

  test('design and motion panels, notes and master editing', async () => {
    const j = setupEditor(blankSlides())
    await j.run('slide.theme')
    await j.run('slide.transition')
    await j.run('slide.animations')
    expect(j.opened).toEqual(['theme', 'motion', 'motion'])
    expect(checked(j, 'slide.notes')).toBe(true)
    await j.run('slide.notes')
    expect(j.el.querySelector('.sl-notes-text')).toBeNull()
    expect(checked(j, 'slide.notes')).toBe(false)
    await j.run('slide.notes')
    expect(j.el.querySelector('.sl-notes-text')).toBeTruthy()

    await j.run('slide.editMaster')
    expect(checked(j, 'slide.editMaster')).toBe(true)
    expect(j.el.querySelector('.sl-editor')!.getAttribute('data-mode')).toBe('master')
    expect(j.el.querySelector('.sl-master-rail')).toBeTruthy()
    expect(stageLabel(j)).toBe('Layout Title slide')
    // Slide-only commands explain why they are unavailable.
    expect(state(j, 'insert.textBox')).toBe('Not available while editing layouts')
    expect(state(j, 'insert.connector')).toBe('Not available while editing layouts')
    expect(state(j, 'slide.moveDown')).toBe('Already last')
    await j.run('slide.editMaster')
    expect(j.el.querySelector('.sl-editor')!.getAttribute('data-mode')).toBe('slides')
  })

  test('master editing starts on the first layout when the slide has none', async () => {
    const j = setupEditor(deckWith([], 1, { layout: undefined }))
    await j.run('slide.editMaster')
    expect(stageLabel(j)).toBe('Layout ' + j.session.model.layouts[0].name)
  })
})

describe('view, zoom and comments', () => {
  test('zoom in, out, to a preset and back to fit', async () => {
    const j = setupEditor(blankSlides())
    expect(checked(j, 'view.zoomFit')).toBe(true)
    expect(value(j, 'view.zoom')).toBe('fit')
    await j.run('view.zoomIn')
    expect(checked(j, 'view.zoomFit')).toBe(false)
    const zin = Number(value(j, 'view.zoom'))
    expect(zin).toBeGreaterThan(0.5)
    await j.run('view.zoomOut')
    expect(Number(value(j, 'view.zoom'))).toBeLessThan(zin)
    await j.run('view.zoom', '2')
    expect(value(j, 'view.zoom')).toBe('2')
    expect(j.stage().style.width).toBe(2 * 1920 + 'px')
    await j.run('view.zoom', '')
    expect(value(j, 'view.zoom')).toBe('fit')
    await j.run('view.zoom', '1')
    await j.run('view.zoomFit')
    expect(value(j, 'view.zoom')).toBe('fit')
    expect(j.registry.get('view.zoom')!.options!().map((o) => o.label)).toEqual([
      'Fit',
      '50%',
      '75%',
      '100%',
      '150%',
      '200%',
    ])
  })

  test('comment on selection opens the threads panel and asks for a new comment', async () => {
    const j = setupEditor(blankSlides())
    takeCommentRequest()
    await j.run('view.comments')
    expect(j.opened).toEqual(['threads'])
    expect(takeCommentRequest()).toBe(true)
  })
})

describe('present commands', () => {
  test('presenting is unavailable when the file turns it off', () => {
    const j = setupEditor(blankSlides())
    j.session.caps = { ...j.session.caps, present: false, download: false }
    for (const id of [
      'slide.present',
      'slides.present',
      'slide.presentFromStart',
      'slide.presenterView',
      'slide.rehearse',
    ])
      expect(state(j, id)).toBe('Presenting is turned off for this file')
    expect(state(j, 'file.exportPng')).toBe('Downloading is turned off for this file')
    expect(state(j, 'file.exportSvg')).toBe('Downloading is turned off for this file')
    expect(state(j, 'file.print')).toBe('Printing is turned off for this file')
    expect(state(j, 'slide.clearTimings')).toBe('No rehearsed timings in use')
    expect(state(j, 'tools.overflow')).toBe('All text fits')
  })

  test('present from the beginning starts on slide 1 and returns to where editing was', async () => {
    const f = deckWith([], 3)
    const j = setupEditor(f)
    await j.run('slide.next')
    await j.run('slide.next')
    await j.run('slide.presentFromStart')
    expect(document.querySelector('.sl-audience')!.getAttribute('aria-label')).toBe('Slide 1')
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.querySelector('.sl-present')).toBeNull()
    expect(stageLabel(j)).toMatch(/^Slide 3 of 3/)
    // Stopping on a different slide offers to go there.
    const note = j.notes.at(-1)!
    expect(note.message).toBe('You stopped on slide 1.')
    act(() => note.action!.run())
    expect(stageLabel(j)).toMatch(/^Slide 1 of 3/)
    await j.run('slides.present')
    expect(document.querySelector('.sl-present')).toBeTruthy()
  })
})

describe('saved timings', () => {
  test('stop auto-advance clears timings saved in the deck', async () => {
    let f = deckWith([], 2)
    f = applyOps(f, [
      set(['slides', f.slides[0].id, 'transition'], { type: 'fade', duration: 300, advance: 2000 }),
    ]).root
    const j = setupEditor(f)
    const status = mount(<>{j.status.get('slides')}</>)
    expect(status.textContent).toContain('Auto-advance on')
    expect(state(j, 'slide.clearTimings')).toBe(true)
    await j.run('slide.clearTimings')
    expect(j.session.model.slides[0].transition).toEqual({ type: 'fade', duration: 300 })
    expect(lastTx(j).label).toBe('Stop auto-advance')
    expect(state(j, 'slide.clearTimings')).toBe('No rehearsed timings in use')
  })
})
