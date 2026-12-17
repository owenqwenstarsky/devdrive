// @vitest-environment jsdom
// Slide side panels and their controls: number/color/toggle fields, zoom, snapping guides, the speaker
// notes pane, the theme panel, the layouts panel and master (layout) editing.
import { act, useState, type ReactNode } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import { applyOps, set } from '../model/ops'
import type { SlidesFile } from '../model/v2'
import { ColorField, common, NumberField, Row, Section, Toggle } from './controls'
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
import { insertSlide } from './edits'
import { Guides } from './Guides'
import { LayoutsPanel } from './Layouts'
import { MasterPanel, MasterRail } from './Master'
import { Notes, NOTES_MAX, NOTES_MIN } from './Notes'
import { ThemePanel, themePresets } from './Theme'
import { deterministicIds, mockSession, type MockSession } from './testkit'
import { stepZoom, ZoomControl, zoomLabel, zoomSteps } from './Zoom'

beforeAll(actEnvironment)
let restoreIds: () => void
beforeEach(() => {
  restoreIds = deterministicIds()
})
afterEach(() => {
  unmountAll()
  restoreIds()
})

const q = <T extends Element = HTMLInputElement>(root: ParentNode, sel: string) =>
  root.querySelector<T>(sel)!

/* ───────────────────────── controls ───────────────────────── */

describe('NumberField', () => {
  function setup(props: Partial<Parameters<typeof NumberField>[0]> = {}, initial: number | null = 10) {
    const onCommit = vi.fn()
    let setOuter: (v: number | null) => void = () => {}
    function H() {
      const [value, setValueState] = useState<number | null>(initial)
      setOuter = setValueState
      return (
        <NumberField
          label="N"
          value={value}
          onCommit={(v) => {
            onCommit(v)
            setValueState(v)
          }}
          {...props}
        />
      )
    }
    const el = mount(<H />)
    return { el, input: q(el, 'input'), onCommit, setOuter: (v: number | null) => setOuter(v) }
  }

  test('Enter and blur commit once, clamped; unchanged values and junk do not commit', () => {
    const f = setup({ min: 0, max: 50, suffix: 'px' })
    expect(f.el.querySelector('.sl-suffix')!.textContent).toBe('px')
    setValue(f.input, '70')
    key(f.input, 'Enter')
    expect(f.onCommit).toHaveBeenLastCalledWith(50)
    expect(f.input.value).toBe('50')
    setValue(f.input, '50')
    key(f.input, 'Enter')
    expect(f.onCommit).toHaveBeenCalledTimes(1)
    setValue(f.input, 'abc')
    fire(f.input, 'focusout')
    expect(f.input.value).toBe('50')
    setValue(f.input, '  ')
    key(f.input, 'Enter')
    expect(f.input.value).toBe('50')
    setValue(f.input, '-4')
    fire(f.input, 'focusout')
    expect(f.onCommit).toHaveBeenLastCalledWith(0)
    expect(f.onCommit).toHaveBeenCalledTimes(2)
    // Other keys do nothing.
    key(f.input, 'a')
    expect(f.onCommit).toHaveBeenCalledTimes(2)
  })

  test('arrow keys step (Shift ×10) and commit immediately; Escape restores the value', () => {
    const f = setup({ step: 2, decimals: 1 }, 1.25)
    expect(f.input.value).toBe('1.3')
    key(f.input, 'ArrowUp')
    expect(f.onCommit).toHaveBeenLastCalledWith(3.3)
    key(f.input, 'ArrowDown', { shiftKey: true })
    expect(f.onCommit).toHaveBeenLastCalledWith(-16.7)
    setValue(f.input, '99')
    key(f.input, 'Escape')
    expect(f.input.value).toBe('-16.7')
  })

  test('mixed values show a placeholder and step from zero; outside changes update unless focused', () => {
    const f = setup({}, null)
    expect(f.input.value).toBe('')
    expect(f.input.placeholder).toBe('Mixed')
    setValue(f.input, '5')
    key(f.input, 'Enter')
    // A mixed value commits whatever is typed.
    expect(f.onCommit).toHaveBeenLastCalledWith(5)
    act(() => f.setOuter(null))
    setValue(f.input, '')
    key(f.input, 'ArrowUp')
    expect(f.onCommit).toHaveBeenLastCalledWith(1)
    // While focused, a new outside value does not overwrite the draft; after blur it does.
    fire(f.input, 'focusin')
    setValue(f.input, '7')
    act(() => f.setOuter(42))
    expect(f.input.value).toBe('7')
    key(f.input, 'Escape')
    fire(f.input, 'focusout')
    expect(f.input.value).toBe('42')
  })
})

describe('ColorField, Toggle, Row, Section and common', () => {
  test('color field picks, sets none and returns to the theme', () => {
    const onChange = vi.fn()
    const el = mount(
      <>
        <ColorField label="A" value="#11223344" onChange={onChange} allowNone />
        <ColorField label="B" value={undefined} onChange={onChange} />
        <ColorField label="C" value="none" onChange={onChange} allowNone disabled fallback="#abcdef" />
      </>,
    )
    const [a, b, c] = [...el.querySelectorAll<HTMLElement>('.sl-color')]
    expect(q(a, 'input').value).toBe('#112233')
    setValue(q(a, 'input'), '#445566')
    expect(onChange).toHaveBeenLastCalledWith('#445566')
    click(buttonNamed(a, 'None'))
    expect(onChange).toHaveBeenLastCalledWith('none')
    click(buttonNamed(a, 'Theme'))
    expect(onChange).toHaveBeenLastCalledWith(undefined)
    // Inherited: no "None" option and Theme is already in effect.
    expect(buttonNamed(b, 'None')).toBeUndefined()
    expect(buttonNamed(b, 'Theme')!.disabled).toBe(true)
    expect(q(b, 'input').value).toBe('#000000')
    expect(q(c, 'input').value).toBe('#abcdef')
    expect(buttonNamed(c, 'None')!.getAttribute('aria-pressed')).toBe('true')
    expect(buttonNamed(c, 'None')!.className).toContain('is-on')
  })

  test('toggle reports changes and shows mixed as indeterminate', () => {
    const onChange = vi.fn()
    const el = mount(
      <>
        <Toggle label="On" checked onChange={onChange} />
        <Toggle label="Mixed" checked="mixed" onChange={onChange} />
      </>,
    )
    const [on, mixed] = [...el.querySelectorAll('input')]
    expect(on.checked).toBe(true)
    expect(mixed.indeterminate).toBe(true)
    click(on)
    expect(onChange).toHaveBeenLastCalledWith(false)
    click(mixed)
    expect(onChange).toHaveBeenLastCalledWith(true)
  })

  test('rows show hints, sections show actions; common finds shared values', () => {
    const el = mount(
      <Section title="S" actions={<button type="button">Act</button>}>
        <Row label="L" hint="A hint">
          <input />
        </Row>
        <Row label="M">
          <input />
        </Row>
      </Section>,
    )
    expect(el.querySelector('header')!.textContent).toBe('SAct')
    expect(el.querySelectorAll('small')).toHaveLength(1)
    expect(el.querySelector('small')!.textContent).toBe('A hint')
    expect(common([])).toBeNull()
    expect(common([{ a: 1 }, { a: 1 }])).toEqual({ a: 1 })
    expect(common([1, 2])).toBeNull()
  })
})

/* ───────────────────────── Zoom and guides ───────────────────────── */

describe('zoom', () => {
  test('steps between fixed levels and stops at the ends', () => {
    expect(stepZoom(0.6, 1)).toBe(0.75)
    expect(stepZoom(0.6, -1)).toBe(0.5)
    expect(stepZoom(1, 1)).toBe(1.25)
    expect(stepZoom(1, -1)).toBe(0.75)
    expect(stepZoom(3, 1)).toBe(3)
    expect(stepZoom(0.25, -1)).toBe(0.25)
    expect(stepZoom(10, -1)).toBe(3)
    expect(zoomLabel('fit', 0.456)).toBe('Fit · 46%')
    expect(zoomLabel(1.5, 1.5)).toBe('150%')
  })

  test('the control steps from the effective zoom and picks fit or a level', () => {
    const onChange = vi.fn()
    const el = mount(<ZoomControl setting="fit" effective={0.6} onChange={onChange} />)
    click(el.querySelector('[aria-label="Zoom in"]'))
    click(el.querySelector('[aria-label="Zoom out"]'))
    const select = q<HTMLSelectElement>(el, 'select')
    expect(select.value).toBe('fit')
    expect(select.options).toHaveLength(zoomSteps.length + 1)
    setValue(select, '2')
    setValue(select, 'fit')
    expect(onChange.mock.calls).toEqual([[0.75], [0.5], [2], ['fit']])
  })

  test('a custom zoom level gets its own option', () => {
    const el = mount(<ZoomControl setting={0.6} effective={0.6} onChange={() => {}} />)
    const select = q<HTMLSelectElement>(el, 'select')
    expect(select.value).toBe('0.6')
    expect(select.options[select.options.length - 1].textContent).toBe('60%')
  })
})

describe('guides', () => {
  test('nothing to draw renders nothing', () => {
    const el = mount(<Guides guides={[]} zoom={1} />)
    expect(el.querySelector('svg')).toBeNull()
  })

  test('alignment lines and equal-gap markers on both axes, stroke scaled by zoom', () => {
    const el = mount(
      <Guides
        zoom={0.5}
        guides={[
          { kind: 'line', axis: 'x', at: 100, from: 0, to: 500 },
          { kind: 'line', axis: 'y', at: 200, from: 10, to: 300 },
          {
            kind: 'gap',
            axis: 'x',
            cross: 50,
            segments: [
              [10, 20],
              [40, 50],
            ],
          },
          { kind: 'gap', axis: 'y', cross: 70, segments: [[5, 15]] },
        ]}
      />,
    )
    const lines = [...el.querySelectorAll('svg > line')]
    expect(
      lines.map((l) => [
        l.getAttribute('x1'),
        l.getAttribute('y1'),
        l.getAttribute('x2'),
        l.getAttribute('y2'),
      ]),
    ).toEqual([
      ['100', '0', '100', '500'],
      ['10', '200', '300', '200'],
    ])
    expect(lines[0].getAttribute('stroke-width')).toBe('2')
    const gaps = el.querySelectorAll('.sl-gap')
    expect(gaps).toHaveLength(2)
    expect(gaps[0].querySelectorAll('line')).toHaveLength(6)
    // Gap ticks are 8 screen px long either side: 16 slide px at half zoom.
    const tick = gaps[0].querySelectorAll('line')[1]
    expect([tick.getAttribute('y1'), tick.getAttribute('y2')]).toEqual(['34', '66'])
    const vertical = gaps[1].querySelectorAll('line')
    expect([
      vertical[0].getAttribute('x1'),
      vertical[0].getAttribute('y1'),
      vertical[0].getAttribute('y2'),
    ]).toEqual(['70', '5', '15'])
    expect([vertical[2].getAttribute('x1'), vertical[2].getAttribute('x2')]).toEqual(['54', '86'])
  })
})

/* ───────────────────────── Speaker notes ───────────────────────── */

describe('notes pane', () => {
  function setup(readOnly = false, height = 150) {
    const onChange = vi.fn()
    const onResize = vi.fn()
    const el = mount(
      <Notes
        value="Hello"
        onChange={onChange}
        readOnly={readOnly}
        height={height}
        onResize={onResize}
        slideNumber={3}
      />,
    )
    return {
      el,
      onChange,
      onResize,
      split: q<HTMLElement>(el, '[role="separator"]'),
      text: q<HTMLTextAreaElement>(el, 'textarea'),
    }
  }

  test('typing reports the text; the label names the slide', () => {
    const n = setup()
    expect(n.text.getAttribute('aria-label')).toBe('Speaker notes for slide 3')
    expect(n.text.placeholder).toBe('Click to add speaker notes')
    setValue(n.text, 'Hello world')
    expect(n.onChange).toHaveBeenLastCalledWith('Hello world')
  })

  test('read-only notes say there are none', () => {
    const n = setup(true)
    expect(n.text.readOnly).toBe(true)
    expect(n.text.placeholder).toBe('No speaker notes')
  })

  test('dragging the separator resizes within limits; moves without a drag are ignored', () => {
    const n = setup()
    pointer(n.split, 'pointermove', 0, 100)
    expect(n.onResize).not.toHaveBeenCalled()
    // Capturing can throw when the pointer is gone; the drag still works.
    n.split.setPointerCapture = () => {
      throw new Error('InvalidStateError')
    }
    pointer(n.split, 'pointerdown', 0, 500, { pointerId: 1 })
    pointer(n.split, 'pointermove', 0, 450)
    expect(n.onResize).toHaveBeenLastCalledWith(200)
    pointer(n.split, 'pointermove', 0, -1000)
    expect(n.onResize).toHaveBeenLastCalledWith(NOTES_MAX)
    pointer(n.split, 'pointermove', 0, 1000)
    expect(n.onResize).toHaveBeenLastCalledWith(NOTES_MIN)
    pointer(n.split, 'pointerup', 0, 1000)
    n.onResize.mockClear()
    pointer(n.split, 'pointermove', 0, 0)
    expect(n.onResize).not.toHaveBeenCalled()
    // A cancelled drag ends too.
    delete (n.split as Partial<HTMLElement>).setPointerCapture
    pointer(n.split, 'pointerdown', 0, 500)
    pointer(n.split, 'pointercancel', 0, 500)
    pointer(n.split, 'pointermove', 0, 400)
    expect(n.onResize).not.toHaveBeenCalled()
  })

  test('keyboard resizing on the separator', () => {
    const n = setup()
    expect(key(n.split, 'ArrowUp').defaultPrevented).toBe(true)
    key(n.split, 'ArrowDown')
    key(n.split, 'ArrowUp', { shiftKey: true })
    key(n.split, 'Home')
    key(n.split, 'End')
    expect(n.onResize.mock.calls).toEqual([[166], [134], [214], [NOTES_MAX], [NOTES_MIN]])
    expect(key(n.split, 'Tab').defaultPrevented).toBe(false)
    expect(n.onResize).toHaveBeenCalledTimes(5)
  })
})

/* ───────────────────────── Theme panel ───────────────────────── */

function SessionPanel({
  session,
  render,
}: {
  session: MockSession
  render: (
    commit: (ops: Parameters<MockSession['apply']>[0]['ops'], label: string, group?: string) => void,
  ) => ReactNode
}) {
  useSessionVersion(session)
  return <>{render((ops, label, group) => session.apply({ ops, label, group }))}</>
}

describe('theme panel', () => {
  function setup(file: SlidesFile = blankSlides(), readOnly = false) {
    const session = mockSession(file, { readOnly })
    const el = mount(
      <SessionPanel
        session={session}
        render={(commit) => (
          <ThemePanel file={session.model} readOnly={session.readOnly} commit={commit} />
        )}
      />,
    )
    const selects = () => [...el.querySelectorAll('select')]
    return { session, el, selects, last: () => session.transactions.at(-1)! }
  }

  test('applying a preset marks it; reapplying the same theme commits nothing', () => {
    const j = setup()
    const pressed = () =>
      [...j.el.querySelectorAll('.sl-theme-list button[aria-pressed="true"]')].map((b) =>
        b.querySelector(':scope > span:not(.sl-theme-swatch)'),
      )
    expect(pressed().map((b) => b!.textContent)).toEqual([themePresets()[0].name])
    click(buttonNamed(j.el, 'Ocean'))
    expect(j.session.model.theme.name).toBe('Ocean')
    expect(j.last().label).toBe('Apply theme Ocean')
    expect(pressed().map((b) => b!.textContent)).toEqual(['Ocean'])
    click(buttonNamed(j.el, 'Ocean'))
    expect(j.session.transactions.at(-1)!.ops).toEqual([])
  })

  test('font and color edits make a custom theme once, grouped per color', () => {
    const j = setup()
    const base = j.session.model.theme
    const [heading, body] = j.selects()
    setValue(heading, 'Georgia, Times New Roman, serif')
    let t = j.session.model.theme
    expect(t).toMatchObject({ id: 'theme-custom', name: base.name + ' (custom)' })
    expect(t.fonts.heading).toBe('Georgia, Times New Roman, serif')
    expect(j.last().label).toBe('Heading font')
    setValue(body, 'Geist Mono, ui-monospace, Menlo, Consolas, monospace')
    t = j.session.model.theme
    expect(t.name).toBe(base.name + ' (custom)')
    expect(t.fonts.body).toMatch(/^Geist Mono/)
    expect(j.last().label).toBe('Body font')
    setValue(q(j.el, '[aria-label="Accent 2 color"]'), '#123123')
    expect(j.session.model.theme.colors.accent2).toBe('#123123')
    expect(j.last()).toMatchObject({ label: 'Theme color', group: 'theme-color-accent2' })
    // No preset matches a custom theme.
    expect(j.el.querySelectorAll('.sl-theme-list button[aria-pressed="true"]')).toHaveLength(0)
  })

  test('unknown fonts are listed by their first family; read-only disables everything', () => {
    const f = blankSlides()
    const file = applyOps(f, [
      set(['theme'], {
        ...f.theme,
        id: 'theme-custom-1',
        name: 'Mine (custom)',
        fonts: { heading: 'Comic Sans MS, cursive', body: 'Papyrus, fantasy' },
      }),
    ]).root
    const j = setup(file, true)
    const [heading, body] = j.selects()
    expect(heading.value).toBe('Comic Sans MS, cursive')
    expect(heading.options[0].textContent).toBe('Comic Sans MS')
    expect(body.options[0].textContent).toBe('Papyrus')
    expect(heading.disabled).toBe(true)
    expect(buttonNamed(j.el, 'Midnight')!.disabled).toBe(true)
    expect(q(j.el, '[aria-label="Background color"]').disabled).toBe(true)
  })

  test('an existing custom theme keeps its id and name', () => {
    const f = blankSlides()
    const file = applyOps(f, [
      set(['theme'], { ...f.theme, id: 'theme-custom-1', name: 'Mine (custom)' }),
    ]).root
    const j = setup(file)
    setValue(q(j.el, '[aria-label="Headings color"]'), '#ff00ff')
    expect(j.session.model.theme).toMatchObject({ id: 'theme-custom-1', name: 'Mine (custom)' })
    expect(j.session.model.theme.colors.heading).toBe('#ff00ff')
  })
})

/* ───────────────────────── Layouts panel ───────────────────────── */

describe('layouts panel', () => {
  function setup(opts: { readOnly?: boolean; all?: boolean; none?: boolean } = {}) {
    let f = blankSlides()
    f = applyOps(f, insertSlide(f, f.slides[0].id).ops).root
    const session = mockSession(f, { readOnly: opts.readOnly })
    const onNewSlide = vi.fn()
    const onEditMaster = vi.fn()
    const el = mount(
      <SessionPanel
        session={session}
        render={(commit) => (
          <LayoutsPanel
            file={session.model}
            slides={opts.none ? [] : opts.all ? session.model.slides : [session.model.slides[0]]}
            env={{}}
            readOnly={session.readOnly}
            commit={commit}
            onNewSlide={onNewSlide}
            onEditMaster={onEditMaster}
          />
        )}
      />,
    )
    return { session, el, onNewSlide, onEditMaster }
  }

  test('applies a layout to the selected slides, adds slides and resets placeholders', () => {
    const j = setup({ all: true })
    expect(j.el.querySelector('h3')!.textContent).toBe('Layout · 2 slides')
    const pressed = () =>
      j.el.querySelector('.sl-layout-list button[aria-pressed="true"] > span')!.textContent
    expect(pressed()).toBe('Title slide')
    click(j.el.querySelector('button[title="Apply Comparison"]'))
    expect(j.session.model.slides.map((s) => s.layout)).toEqual([
      'layout-comparison',
      'layout-comparison',
    ])
    expect(j.session.transactions.at(-1)!.label).toBe('Apply layout Comparison')
    expect(pressed()).toBe('Comparison')

    click(j.el.querySelector('[aria-label="New slide with Blank"]'))
    expect(j.onNewSlide).toHaveBeenCalledWith('layout-blank')

    // Move a placeholder, then reset: it returns to the layout's geometry.
    const s = j.session.model.slides[0]
    const title = s.objects.find((o) => o.placeholder === 'title')!
    act(() =>
      j.session.apply({ ops: [set(['slides', s.id, 'objects', title.id, 'x'], 999)], label: 'Move' }),
    )
    click(buttonNamed(j.el, 'Reset layout'))
    expect(j.session.model.slides[0].objects.find((o) => o.id === title.id)!.x).toBe(120)
    expect(j.session.transactions.at(-1)!.label).toBe('Reset layout')

    click(buttonNamed(j.el, 'Edit layouts'))
    expect(j.onEditMaster).toHaveBeenCalled()
  })

  test('read-only: nothing applies and there are no add buttons', () => {
    const j = setup({ readOnly: true })
    expect(j.el.querySelector('h3')!.textContent).toBe('Layout')
    expect(j.el.querySelector('.sl-layout-add')).toBeNull()
    expect(j.el.querySelector<HTMLButtonElement>('button[title="Apply Blank"]')!.disabled).toBe(true)
    expect(buttonNamed(j.el, 'Reset layout')!.disabled).toBe(true)
  })

  test('with no slide selected nothing is current and reset is unavailable', () => {
    const j = setup({ none: true })
    expect(j.el.querySelector('.sl-layout-list button[aria-pressed="true"]')).toBeNull()
    expect(buttonNamed(j.el, 'Reset layout')!.disabled).toBe(true)
  })
})

/* ───────────────────────── Master editing ───────────────────────── */

describe('master rail', () => {
  test('lists layouts with slide counts, selects one and finishes', () => {
    let f = blankSlides()
    f = applyOps(f, insertSlide(f, f.slides[0].id).ops).root
    const onSelect = vi.fn()
    const onDone = vi.fn()
    const el = mount(
      <MasterRail file={f} env={{}} active="layout-title-body" onSelect={onSelect} onDone={onDone} />,
    )
    const options = [...el.querySelectorAll('[role="option"]')]
    expect(options).toHaveLength(f.layouts.length)
    const active = el.querySelector('[aria-selected="true"]')!
    expect(active.textContent).toContain('Title and body')
    expect(active.textContent).toContain('1 slides')
    expect(active.querySelector('button')!.className).toBe('is-active')
    click(buttonNamed(el, 'Comparison'))
    expect(onSelect).toHaveBeenCalledWith('layout-comparison')
    click(buttonNamed(el, 'Done'))
    expect(onDone).toHaveBeenCalled()
  })
})

describe('master panel', () => {
  function setup(layoutId: string, selection: string[] = [], readOnly = false) {
    const session = mockSession(blankSlides(), { readOnly })
    const sel: string[][] = []
    let pick: (ids: string[]) => void = () => {}
    function H() {
      useSessionVersion(session)
      const [selected, setSelected] = useState(selection)
      pick = setSelected
      const layout = session.model.layouts.find((l) => l.id === layoutId)!
      return (
        <MasterPanel
          file={session.model}
          layout={layout}
          selection={selected}
          readOnly={session.readOnly}
          commit={(ops, label, s) => {
            session.apply({ ops, label })
            if (s) {
              sel.push(s)
              setSelected(s)
            }
          }}
        />
      )
    }
    const el = mount(<H />)
    const layout = () => session.model.layouts.find((l) => l.id === layoutId)!
    const ph = (id: string) => layout().objects.find((o) => o.id === id)!
    const run0 = (id: string) => ph(id).text!.paragraphs[0].runs[0]
    const row = (label: string) =>
      [...el.querySelectorAll('label.sl-row')].find(
        (r) => r.querySelector('.sl-row-label')?.textContent === label,
      )!
    const check = (label: string) =>
      [...el.querySelectorAll('label.sl-check')]
        .find((l) => l.textContent === label)!
        .querySelector('input')!
    return {
      session,
      el,
      layout,
      ph,
      run0,
      row,
      check,
      sel,
      select: (ids: string[]) => act(() => pick(ids)),
      last: () => session.transactions.at(-1)!,
    }
  }

  test('renames the layout on blur, ignoring blanks and unchanged names', () => {
    const j = setup('layout-title')
    expect(j.el.querySelector('h3')!.textContent).toBe('Layout · Title slide')
    expect(j.el.textContent).toContain('1 slides use this layout')
    const name = q(j.row('Name'), 'input')
    fire(name, 'focusout')
    setValue(name, '   ')
    fire(name, 'focusout')
    expect(j.session.transactions).toHaveLength(0)
    setValue(name, '  Opening  ')
    fire(name, 'focusout')
    expect(j.layout().name).toBe('Opening')
    expect(j.last().label).toBe('Rename layout')
    expect(j.el.textContent).toContain('Select a placeholder on the layout')
  })

  test('adds a missing placeholder and selects it', () => {
    const j = setup('layout-title-only')
    const add = q<HTMLSelectElement>(j.el, '[aria-label="Add placeholder"]')
    expect([...add.options].map((o) => o.value)).toEqual([
      '',
      'subtitle',
      'body',
      'body2',
      'image',
      'chart',
      'footer',
    ])
    setValue(add, '')
    expect(j.session.transactions).toHaveLength(0)
    setValue(add, 'footer')
    const added = j.layout().objects.at(-1)!
    expect(added).toMatchObject({ placeholder: 'footer', type: 'text', x: 160, y: 160, h: 300 })
    expect(j.last().label).toBe('Add placeholder')
    expect(j.sel).toEqual([[added.id]])
    expect(j.el.textContent).toContain('Footer placeholder')
  })

  test('a layout with every role has nothing to add; read-only hides adding', () => {
    expect(setup('layout-blank', [], true).el.querySelector('[aria-label="Add placeholder"]')).toBeNull()
  })

  test('title placeholder style: font, size, color, bold, italic, align, bullets and vertical', () => {
    const j = setup('layout-title', ['ph-title'])
    expect(j.el.textContent).toContain('Title placeholder')
    expect(j.el.textContent).toContain('Prompt: “Click to add title”')
    const font = q<HTMLSelectElement>(j.row('Font'), 'select')
    expect(font.options[0].textContent).toBe('Theme heading font')
    setValue(font, 'Georgia, Times New Roman, serif')
    expect(j.run0('ph-title').font).toBe('Georgia, Times New Roman, serif')
    expect(j.last().label).toBe('Placeholder font')
    setValue(font, '')
    expect(j.run0('ph-title').font).toBeUndefined()

    const size = q(j.el, '[aria-label="Font size"]')
    expect(size.value).toBe('72')
    setValue(size, '90')
    key(size, 'Enter')
    expect(j.run0('ph-title').size).toBe(90)

    const color = q(j.el, '[aria-label="Text color"]')
    expect(color.value).toBe(j.session.model.theme.colors.heading)
    const themeBtn = buttonNamed(j.row('Color'), 'Theme')!
    expect(themeBtn.disabled).toBe(true)
    setValue(color, '#aa0000')
    expect(j.run0('ph-title').color).toBe('#aa0000')
    click(buttonNamed(j.row('Color'), 'Theme'))
    expect(j.run0('ph-title').color).toBeUndefined()

    // Titles are bold by default.
    expect(j.check('Bold').checked).toBe(true)
    click(j.check('Bold'))
    expect(j.run0('ph-title').bold).toBe(false)
    click(j.check('Italic'))
    expect(j.run0('ph-title').italic).toBe(true)
    click(j.check('Italic'))
    expect(j.run0('ph-title').italic).toBeUndefined()

    const para = () => j.ph('ph-title').text!.paragraphs[0]
    const align = q<HTMLSelectElement>(j.row('Align'), 'select')
    expect(align.value).toBe('center')
    setValue(align, 'right')
    expect(para().align).toBe('right')
    expect(j.last().label).toBe('Placeholder style')
    // The run style set above survives a paragraph change.
    expect(para().runs[0].bold).toBe(false)
    const bullets = q<HTMLSelectElement>(j.row('Bullets'), 'select')
    setValue(bullets, 'number')
    expect(para().bullet).toBe('number')
    setValue(bullets, 'none')
    expect(para().bullet).toBeUndefined()
    const vertical = q<HTMLSelectElement>(j.row('Vertical'), 'select')
    expect(vertical.value).toBe('bottom')
    setValue(vertical, 'middle')
    expect(j.ph('ph-title').text!.valign).toBe('middle')
    expect(j.last().label).toBe('Placeholder alignment')
  })

  test('subtitle and body placeholders fall back to their theme colors and body font', () => {
    const j = setup('layout-title', ['ph-subtitle'])
    expect(q(j.el, '[aria-label="Text color"]').value).toBe(j.session.model.theme.colors.muted)
    expect(q<HTMLSelectElement>(j.row('Font'), 'select').options[0].textContent).toBe(
      'Theme heading font',
    )
    expect(j.check('Bold').checked).toBe(false)
    j.select([])
    expect(j.el.textContent).toContain('Placeholders')

    const b = setup('layout-title-body', ['ph-body'])
    const color = b.el.querySelectorAll<HTMLInputElement>('[aria-label="Text color"]')
    expect(color[color.length - 1].value).toBe(b.session.model.theme.colors.text)
    expect(b.el.textContent).toContain('Theme body font')
  })

  test('a placeholder without text has no paragraph to style', () => {
    const f = blankSlides()
    const layout = f.layouts.find((l) => l.id === 'layout-title')!
    const file = applyOps(f, [
      set(['layouts', layout.id, 'objects', 'ph-title', 'text'], undefined),
    ]).root
    const session = mockSession(file)
    const commit = vi.fn()
    const el = mount(
      <MasterPanel
        file={session.model}
        layout={session.model.layouts.find((l) => l.id === layout.id)!}
        selection={['ph-title']}
        readOnly={false}
        commit={commit}
      />,
    )
    const vertical = [...el.querySelectorAll('label.sl-row')]
      .find((r) => r.querySelector('.sl-row-label')?.textContent === 'Vertical')!
      .querySelector('select')!
    expect(vertical.disabled).toBe(true)
    const align = [...el.querySelectorAll('label.sl-row')]
      .find((r) => r.querySelector('.sl-row-label')?.textContent === 'Align')!
      .querySelector('select')!
    setValue(align, 'center')
    expect(commit).not.toHaveBeenCalled()
  })
})
