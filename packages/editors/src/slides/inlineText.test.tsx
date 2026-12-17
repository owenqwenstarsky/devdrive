// @vitest-environment jsdom
// On-stage text editing: HTML parsing of everything browsers produce (tags, inline styles, nested
// blocks, loose text), list markers, the debounced commit, formatting commands, keyboard shortcuts,
// IME composition, paste, caret placement, and the table cell editor's keyboard navigation.
import { act, createRef } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import type { Paragraph } from '../model/v2'
import { actEnvironment, fire, key, mount, paste, unmountAll } from './dom.test-utils'
import { insertObjects, slideTarget } from './edits'
import {
  domToParagraphs,
  InlineText,
  normColor,
  paragraphsToHtml,
  refreshMarkers,
  TableEditor,
  type InlineTextHandle,
} from './InlineText'
import { makeTable } from './Insert'
import { applyOps } from '../model/ops'
import { buildScene, type SceneObject } from './scene'
import { deterministicIds } from './testkit'

beforeAll(() => actEnvironment())
let restoreIds: () => void
let execCommand: ReturnType<typeof vi.fn<(cmd: string, ui?: boolean, value?: string) => boolean>>
beforeEach(() => {
  restoreIds = deterministicIds()
  execCommand = vi.fn<(cmd: string, ui?: boolean, value?: string) => boolean>(() => true)
  Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true })
})
afterEach(() => {
  unmountAll()
  restoreIds()
  vi.useRealTimers()
  delete (document as Partial<Document>).execCommand
  delete (document as Partial<Document>).queryCommandState
  delete (document as { caretRangeFromPoint?: unknown }).caretRangeFromPoint
  delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint
})

const parse = (html: string) => {
  const el = document.createElement('div')
  el.innerHTML = html
  return domToParagraphs(el)
}

describe('normColor', () => {
  test.each([
    [undefined, undefined],
    ['', undefined],
    ['#ABCDEF', '#abcdef'],
    [' #abc ', '#aabbcc'],
    ['rgb(255, 0, 16)', '#ff0010'],
    ['rgba(1, 2, 3, 0.5)', '#010203'],
    ['rgba(1, 2, 3, 0)', undefined],
    ['rgb(300 2 3)', '#ff0203'],
    ['red', undefined],
  ])('%s → %s', (input, out) => expect(normColor(input)).toBe(out))
})

describe('serialization', () => {
  test('every explicit run property is written as inline CSS and parsed back', () => {
    const paragraphs: Paragraph[] = [
      {
        runs: [
          {
            text: 'All',
            bold: false,
            italic: false,
            underline: true,
            strike: true,
            color: '#112233',
            highlight: '#ffff00',
            size: 40,
            font: 'Georgia',
            baseline: 'super',
          },
          { text: 'plain' },
          { text: 'nodeco', underline: false, strike: false },
          { text: 'inert', link: '/files/a' },
        ],
        lineHeight: 1.5,
        spaceAfter: 8,
      },
    ]
    const el = document.createElement('div')
    el.innerHTML = paragraphsToHtml(paragraphs)
    const p = el.querySelector<HTMLElement>('.sl-p')!
    expect(p.getAttribute('data-lh')).toBe('1.5')
    expect(p.getAttribute('data-sa')).toBe('8')
    const back = domToParagraphs(el)
    expect(back[0]).toMatchObject({ lineHeight: 1.5, spaceAfter: 8 })
    expect(back[0].runs[0]).toEqual(paragraphs[0].runs[0])
    expect(back[0].runs[1]).toEqual({ text: 'plain' })
    expect(back[0].runs[2]).toEqual({ text: 'nodeco', underline: false, strike: false })
    expect(back[0].runs[3]).toEqual({ text: 'inert', link: '/files/a' })
  })

  test('an empty paragraph list renders one empty paragraph; scene line heights are applied', () => {
    const f = blankSlides()
    const scene = buildScene(f, f.slides[0], 'edit')
    const title = scene.objects.find((o) => o.placeholder === 'title')!
    const html = paragraphsToHtml([], title.text)
    expect(html).toMatch(/^<div class="sl-p" style="line-height:[\d.]+"><br><\/div>$/)
  })

  test('browser formatting tags, font elements and style keywords become run marks', () => {
    const [p] = parse(
      '<div class="sl-p" style="text-align: justify"><b>b</b><strong>s</strong><i>i</i><em>e</em>' +
        '<u>u</u><ins>n</ins><s>x</s><strike>k</strike><del>d</del><sup>p</sup><sub>q</sub>' +
        '<font color="#f00" face="Arial">f</font><font>g</font>' +
        '<span style="font-weight: bolder">w</span><span style="font-weight: 300">l</span>' +
        '<span style="font-style: oblique">o</span><span style="vertical-align: sub">v</span>' +
        '<span style="font-size: 2000px">z</span><span style="font-family: &quot;Fira&quot;">m</span>' +
        '<span style="background-color: rgb(0, 0, 255)">h</span>' +
        '<script>bad()</script><style>.x{}</style><!-- c --></div>',
    )
    expect(p.align).toBe('justify')
    const byText = Object.fromEntries(p.runs.map(({ text, ...m }) => [text, m]))
    expect(byText.bs).toEqual({ bold: true })
    expect(byText.ie).toEqual({ italic: true })
    expect(byText.un).toEqual({ underline: true })
    expect(byText.xkd).toEqual({ strike: true })
    expect(byText.p).toEqual({ baseline: 'super' })
    expect(byText.q).toEqual({ baseline: 'sub' })
    expect(byText.f).toEqual({ color: '#ff0000', font: 'Arial' })
    expect(byText.g).toEqual({})
    expect(byText.w).toEqual({ bold: true })
    expect(byText.l).toEqual({ bold: false })
    expect(byText.o).toEqual({ italic: true })
    expect(byText.v).toEqual({ baseline: 'sub' })
    expect(byText.z).toEqual({ size: 1000 })
    expect(byText.m).toEqual({ font: 'Fira' })
    expect(byText.h).toEqual({ highlight: '#0000ff' })
    expect(p.runs.map((r) => r.text).join('')).not.toContain('bad')
  })

  test('nested blocks, loose text and zero-width characters', () => {
    const out = parse(
      'loose <b>text</b>' +
        '<div style="font-weight:700"><p>one</p><p data-level="12" data-bullet="dash">two</p></div>' +
        '<p data-bullet="weird" data-level="-1" data-lh="x" data-sa="3">a\u200bb\u00a0c<br></p>' +
        '<div><br></div>' +
        'tail',
    )
    expect(out.map((p) => p.runs.map((r) => r.text).join(''))).toEqual([
      'loose text',
      'one',
      'two',
      'ab c',
      '',
      'tail',
    ])
    expect(out[0].runs).toEqual([{ text: 'loose ' }, { text: 'text', bold: true }])
    // Nested blocks inherit the wrapper's marks.
    expect(out[1].runs[0]).toEqual({ text: 'one', bold: true })
    expect(out[2]).toMatchObject({ bullet: 'dash', level: 8 })
    expect(out[3].bullet).toBeUndefined()
    expect(out[3].level).toBeUndefined()
    expect(out[3].lineHeight).toBeUndefined()
    expect(out[3].spaceAfter).toBe(3)
    expect(out[4].runs).toEqual([])
    expect(parse('')).toEqual([{ runs: [] }])
  })

  test('list markers count per level and restart below a shallower bullet', () => {
    const el = document.createElement('div')
    el.innerHTML =
      '<div class="sl-p" data-bullet="number">a</div>' +
      '<div class="sl-p" data-bullet="number" data-level="1">b</div>' +
      '<div class="sl-p" data-bullet="number" data-level="1">c</div>' +
      '<div class="sl-p" data-bullet="disc">d</div>' +
      '<div class="sl-p" data-bullet="disc" data-level="1">e</div>' +
      '<div class="sl-p" data-bullet="dash" data-level="2">f</div>' +
      '<div class="sl-p" data-bullet="number">g</div>' +
      '<p>h</p>' +
      '<div data-level="20">i</div>'
    refreshMarkers(el, 10)
    const ps = [...el.children] as HTMLElement[]
    expect(ps.map((p) => p.getAttribute('data-marker'))).toEqual([
      '1.',
      '1.',
      '2.',
      '•',
      '◦',
      '–',
      '1.',
      null,
      null,
    ])
    expect(ps.every((p) => p.classList.contains('sl-p'))).toBe(true)
    expect(ps[1].style.paddingLeft).toBe(`${48 + 12}px`)
    expect(ps[8].style.paddingLeft).toBe(`${8 * 48}px`)
  })
})

/* ───────────────────────── Component ───────────────────────── */

function titleObject(): SceneObject {
  const f = blankSlides()
  return buildScene(f, f.slides[0], 'edit').objects.find((o) => o.placeholder === 'title')!
}

function editor(
  paragraphs: Paragraph[] = [{ runs: [{ text: 'Hello' }] }, { runs: [{ text: 'World' }] }],
  extra: { caret?: { x: number; y: number } | null; object?: SceneObject } = {},
) {
  const onChange = vi.fn()
  const onExit = vi.fn()
  const handle = createRef<InlineTextHandle>()
  const host = mount(
    <InlineText
      object={extra.object ?? titleObject()}
      paragraphs={paragraphs}
      caret={extra.caret}
      onChange={onChange}
      onExit={onExit}
      handle={handle}
    />,
  )
  const el = host.querySelector<HTMLElement>('.sl-inline-edit')!
  const ps = () => [...el.querySelectorAll<HTMLElement>(':scope > .sl-p')]
  /** Put the saved selection inside a node (the editor tracks selectionchange). */
  const select = (node: Node) => {
    const r = document.createRange()
    r.selectNodeContents(node)
    const sel = document.getSelection()!
    sel.removeAllRanges()
    sel.addRange(r)
    fire(document, 'selectionchange', {})
  }
  return { host, el, ps, onChange, onExit, handle, select }
}

describe('InlineText', () => {
  test('seeds the region, focuses it, selects everything and sets editing defaults', () => {
    const { el, ps } = editor()
    expect(ps().map((p) => p.textContent)).toEqual(['Hello', 'World'])
    expect(document.activeElement).toBe(el)
    expect(document.getSelection()!.toString()).toBe('HelloWorld')
    expect(execCommand).toHaveBeenCalledWith('defaultParagraphSeparator', false, 'div')
    expect(execCommand).toHaveBeenCalledWith('styleWithCSS', false, 'false')
  })

  test('typing commits after a pause, once; unchanged text is not committed', () => {
    vi.useFakeTimers()
    const { el, ps, onChange } = editor()
    act(() => {
      ps()[0].textContent = 'Hello!'
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(onChange).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(400))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0][0][0].runs).toEqual([{ text: 'Hello!' }])
    fire(el, 'input')
    act(() => void vi.advanceTimersByTime(400))
    fire(el, 'blur', {})
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  test('composition defers parsing until it ends', () => {
    const { el, ps, handle, onChange } = editor()
    fire(el, 'compositionstart')
    act(() => {
      ps()[0].textContent = 'Hellか'
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    // Keys during composition are ignored.
    const k = key(el, 'b', { ctrlKey: true, isComposing: true } as KeyboardEventInit)
    expect(k.defaultPrevented).toBe(false)
    act(() => handle.current!.flush())
    // flush() parses again; still composing so the old paragraphs stand.
    expect(onChange).not.toHaveBeenCalled()
    fire(el, 'compositionend')
    act(() => handle.current!.flush())
    expect(onChange.mock.calls[0][0][0].runs[0].text).toBe('Hellか')
  })

  test('unmounting commits pending edits', () => {
    const { el, ps, onChange } = editor()
    act(() => {
      ps()[1].textContent = 'Earth'
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    unmountAll()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0][0][1].runs[0].text).toBe('Earth')
  })

  test('keyboard: Escape exits, Tab indents, formatting chords run commands, Shift+Enter breaks lines', () => {
    const { el, ps, onExit, onChange } = editor()
    expect(key(el, 'Tab').defaultPrevented).toBe(true)
    expect(ps().every((p) => p.getAttribute('data-level') === '1')).toBe(true)
    key(el, 'Tab', { shiftKey: true })
    expect(ps().some((p) => p.hasAttribute('data-level'))).toBe(false)
    key(el, 'b', { ctrlKey: true })
    key(el, 'I', { metaKey: true })
    key(el, 'u', { ctrlKey: true })
    key(el, 'x', { ctrlKey: true, shiftKey: true })
    key(el, 'Enter', { shiftKey: true })
    expect(execCommand.mock.calls.map((c) => c[0])).toEqual(
      expect.arrayContaining(['bold', 'italic', 'underline', 'strikeThrough', 'insertLineBreak']),
    )
    // Plain typing and native shortcuts stay in the box; other chords bubble to the editor.
    const outer = vi.fn()
    document.body.addEventListener('keydown', outer)
    key(el, 'a')
    key(el, 'z', { ctrlKey: true })
    key(el, 'IME', { keyCode: 229 } as KeyboardEventInit)
    expect(outer).toHaveBeenCalledTimes(1)
    key(el, 's', { ctrlKey: true })
    expect(outer).toHaveBeenCalledTimes(2)
    document.body.removeEventListener('keydown', outer)
    key(el, 'Escape')
    expect(onExit).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalled()
  })

  test('paste inserts plain text only; drops are refused', () => {
    const { el } = editor()
    const e = paste(el, { 'text/plain': 'pasted', 'text/html': '<b>x</b>' })
    expect(e.defaultPrevented).toBe(true)
    expect(execCommand).toHaveBeenCalledWith('insertText', false, 'pasted')
    execCommand.mockClear()
    paste(el, {})
    expect(execCommand).not.toHaveBeenCalledWith('insertText', expect.anything(), expect.anything())
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    act(() => void el.dispatchEvent(drop))
    expect(drop.defaultPrevented).toBe(true)
  })

  test('formatting commands map to editing commands and commit immediately', () => {
    const { handle, onChange } = editor()
    const run = (cmd: Parameters<InlineTextHandle['exec']>[0], v?: string) =>
      act(() => handle.current!.exec(cmd, v))
    run('strike')
    run('color', '#ff0000')
    run('color')
    run('highlight', '#ffff00')
    run('highlight')
    run('clear')
    run('size', '0')
    run('font')
    const calls = execCommand.mock.calls.map((c) => [c[0], c[2]])
    expect(calls).toEqual(
      expect.arrayContaining([
        ['strikeThrough', undefined],
        ['foreColor', '#ff0000'],
        ['hiliteColor', '#ffff00'],
        ['hiliteColor', 'transparent'],
        ['removeFormat', undefined],
      ]),
    )
    expect(calls.filter((c) => c[0] === 'foreColor')).toHaveLength(1)
    expect(calls.some((c) => c[0] === 'fontSize' || c[0] === 'fontName')).toBe(false)
    // Nothing changed in the DOM, so nothing is committed.
    expect(onChange).not.toHaveBeenCalled()
  })

  test('size and font replace the browser marker elements with explicit styles', () => {
    const { el, ps, handle, onChange } = editor()
    execCommand.mockImplementation((cmd, _ui, value) => {
      const p = ps()[0]
      if (cmd === 'fontSize') {
        p.innerHTML = `<font size="${value}">Hel</font><span style="font-size: xxx-large">lo</span>`
      }
      if (cmd === 'fontName') ps()[1].innerHTML = `<font face="${value}">World</font>`
      return true
    })
    act(() => handle.current!.exec('size', '48'))
    expect(el.querySelector('font')).toBeNull()
    expect(onChange.mock.calls.at(-1)![0][0].runs).toEqual([{ text: 'Hello', size: 48 }])
    act(() => handle.current!.exec('font', 'Lato'))
    expect(onChange.mock.calls.at(-1)![0][1].runs).toEqual([{ text: 'World', font: 'Lato' }])
  })

  test('align, bullets and indent apply to the paragraphs in the saved selection', () => {
    const { ps, handle, select, onChange, el } = editor([
      { runs: [{ text: 'One' }] },
      { runs: [{ text: 'Two' }] },
      { runs: [{ text: 'Three' }] },
    ])
    select(ps()[1].firstChild!)
    act(() => handle.current!.exec('align', 'center'))
    expect(ps().map((p) => p.style.textAlign)).toEqual(['', 'center', ''])
    act(() => handle.current!.exec('bullet', 'number'))
    expect(ps().map((p) => p.getAttribute('data-marker'))).toEqual([null, '1.', null])
    // Toggling the same bullet removes it; 'none' never sets one.
    act(() => handle.current!.exec('bullet', 'number'))
    act(() => handle.current!.exec('bullet', 'none'))
    expect(ps()[1].hasAttribute('data-bullet')).toBe(false)
    act(() => handle.current!.exec('indent'))
    act(() => handle.current!.exec('indent'))
    act(() => handle.current!.exec('outdent'))
    expect(ps()[1].getAttribute('data-level')).toBe('1')
    act(() => handle.current!.exec('align'))
    expect(ps()[1].style.textAlign).toBe('')
    expect(onChange.mock.calls.at(-1)![0][1]).toMatchObject({ level: 1 })
    // A selection change outside the editor does not replace the saved range.
    const outside = document.createElement('p')
    outside.textContent = 'elsewhere'
    document.body.appendChild(outside)
    select(outside)
    // Running a command restores focus and the saved range inside the editor.
    act(() => handle.current!.exec('indent'))
    expect(document.activeElement).toBe(el)
    expect(ps().map((p) => p.getAttribute('data-level'))).toEqual([null, '2', null])
    // When the saved range covers no paragraph node, commands apply to every paragraph.
    select(el)
    act(() => handle.current!.exec('align', 'right'))
    expect(ps().every((p) => p.style.textAlign === 'right')).toBe(true)
  })

  test('state() reports the formatting at the caret and survives a throwing queryCommandState', () => {
    const { handle } = editor()
    expect(handle.current!.state()).toEqual({
      bold: false,
      italic: false,
      underline: false,
      strike: false,
    })
    Object.defineProperty(document, 'queryCommandState', {
      value: (c: string) => c === 'bold' || c === 'strikeThrough',
      configurable: true,
    })
    expect(handle.current!.state()).toEqual({
      bold: true,
      italic: false,
      underline: false,
      strike: true,
    })
    expect(handle.current!.element()).toBe(document.querySelector('.sl-inline-edit'))
  })

  test('execCommand failures are swallowed', () => {
    execCommand.mockImplementation(() => {
      throw new Error('unsupported')
    })
    const { handle } = editor()
    expect(() => act(() => handle.current!.exec('bold'))).not.toThrow()
  })

  test('a caret point places the caret (caretRangeFromPoint or caretPositionFromPoint)', () => {
    let target: Node | null = null
    Object.defineProperty(document, 'caretRangeFromPoint', {
      configurable: true,
      value: () => {
        const r = document.createRange()
        const t = document.querySelector('.sl-inline-edit .sl-p')!.firstChild!
        target = t
        r.setStart(t, 2)
        r.collapse(true)
        return r
      },
    })
    editor(undefined, { caret: { x: 10, y: 10 } })
    const sel = document.getSelection()!
    expect(sel.anchorNode).toBe(target)
    expect(sel.anchorOffset).toBe(2)
    expect(sel.isCollapsed).toBe(true)
    unmountAll()
    delete (document as { caretRangeFromPoint?: unknown }).caretRangeFromPoint

    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({
        offsetNode: document.querySelectorAll('.sl-inline-edit .sl-p')[1].firstChild,
        offset: 3,
      }),
    })
    editor(undefined, { caret: { x: 10, y: 10 } })
    expect(document.getSelection()!.anchorOffset).toBe(3)
    unmountAll()

    // No position, or a point outside the editor: select everything.
    Object.defineProperty(document, 'caretPositionFromPoint', { configurable: true, value: () => null })
    editor(undefined, { caret: { x: 10, y: 10 } })
    expect(document.getSelection()!.toString()).toBe('HelloWorld')
  })

  test('the container follows the object box, rotation and vertical alignment', () => {
    const base = titleObject()
    const obj: SceneObject = { ...base, rotation: 15, text: { ...base.text!, valign: 'middle' } }
    const { host } = editor(undefined, { object: obj })
    const box = host.querySelector<HTMLElement>('.sl-inline')!
    expect(box.style.transform).toBe('rotate(15deg)')
    expect(box.style.justifyContent).toBe('center')
    unmountAll()
    const b = editor(undefined, { object: { ...base, text: { ...base.text!, valign: 'bottom' } } })
    expect(b.host.querySelector<HTMLElement>('.sl-inline')!.style.justifyContent).toBe('flex-end')
    unmountAll()
    const none = editor(undefined, { object: { ...base, text: undefined } })
    expect(none.host.querySelector('.sl-inline')).toBeNull()
    expect(none.handle.current!.state().bold).toBe(false)
  })
})

/* ───────────────────────── Tables ───────────────────────── */

function tableObject(rotation = 0) {
  let f = blankSlides()
  const t = { ...makeTable(2, 3, f.size), rotation }
  f = applyOps(f, insertObjects(slideTarget(f.slides[0]), [t])).root
  return buildScene(f, f.slides[0], 'edit').objects.find((o) => o.id === t.id)!
}

describe('TableEditor', () => {
  test('focuses the first cell; edits pad short rows; Tab, Shift+Tab, Enter and Escape navigate', () => {
    const onChange = vi.fn()
    const onExit = vi.fn()
    const obj = tableObject(10)
    const host = mount(
      <TableEditor object={obj} rows={[['a', 'b', 'c'], ['d']]} onChange={onChange} onExit={onExit} />,
    )
    const cell = (r: number, c: number) =>
      host.querySelector<HTMLInputElement>(`input[data-cell="${r}:${c}"]`)!
    expect(host.querySelector<HTMLElement>('.sl-table-edit')!.style.transform).toBe('rotate(10deg)')
    expect(document.activeElement).toBe(cell(0, 0))
    expect(cell(0, 0).style.fontWeight).toBe('700')
    expect(cell(1, 0).style.fontWeight).toBe('400')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setter.call(cell(1, 2), 'f')
      cell(1, 2).dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(onChange).toHaveBeenCalledWith([
      ['a', 'b', 'c'],
      ['d', '', 'f'],
    ])
    key(cell(0, 2), 'Tab')
    expect(document.activeElement).toBe(cell(1, 0))
    key(cell(1, 0), 'Tab', { shiftKey: true })
    expect(document.activeElement).toBe(cell(0, 2))
    key(cell(0, 0), 'Tab', { shiftKey: true })
    // Before the first cell: focus stays.
    key(cell(1, 2), 'Tab')
    key(cell(0, 1), 'Enter')
    expect(document.activeElement).toBe(cell(1, 1))
    key(cell(1, 1), 'Enter')
    expect(document.activeElement).toBe(cell(1, 1))
    key(cell(1, 1), 'Enter', { shiftKey: true })
    expect(document.activeElement).toBe(cell(0, 1))
    const outer = vi.fn()
    document.body.addEventListener('keydown', outer)
    key(cell(0, 1), 'a')
    document.body.removeEventListener('keydown', outer)
    expect(outer).not.toHaveBeenCalled()
    key(cell(0, 1), 'Escape')
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  test('renders nothing for an object without a table', () => {
    const obj = tableObject()
    const host = mount(
      <TableEditor
        object={{ ...obj, table: undefined }}
        rows={[]}
        onChange={() => {}}
        onExit={() => {}}
      />,
    )
    expect(host.querySelector('.sl-table-edit')).toBeNull()
  })
})
