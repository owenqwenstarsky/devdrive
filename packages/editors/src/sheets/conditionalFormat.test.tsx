// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest'
import type { ConditionalRule, SheetFile } from '../model/v2'
import { describeConditional, ConditionalPanel } from './ConditionalFormat'
import {
  budgetFile,
  button,
  cleanup,
  click,
  field,
  mountPanel,
  queryButton,
  selectOption,
  submit,
  typeInto,
  type Harness,
} from './panels.test-utils'
import { selectRect } from './selection'

afterEach(cleanup)

const rule = (id: string, patch: Partial<ConditionalRule> = {}): ConditionalRule => ({
  id,
  range: { r0: 't0r1', c0: 't0c1', r1: 't0r3', c1: 't0c1' },
  rule: { type: 'gt', values: ['1000'] },
  style: { fill: '#ff0000' },
  ...patch,
})

function withRules(...rules: ConditionalRule[]): SheetFile {
  const f = budgetFile({ Notes: {} })
  f.tabs[0].conditional = rules
  return f
}

const mount = (file = budgetFile({ Notes: {} }), patch = {}, opts = {}) =>
  mountPanel(() => <ConditionalPanel />, file, patch, opts)

const form = (h: Harness) => h.el.querySelector('form')!
const alert = (h: Harness) => h.el.querySelector('[role="alert"]')?.textContent
const rules = (h: Harness) => h.file().tabs[0].conditional
const check = (h: Harness, label: string) => click(field(h.el, label))

describe('ConditionalPanel: adding rules', () => {
  test('adds a "greater than" rule for a typed range with the default fill', () => {
    const h = mount()
    expect(h.el.textContent).toContain('No conditional formatting rules.')
    click(button(h.el, 'Add rule for B2'))
    expect(field(h.el, 'Apply to range').value).toBe('B2')
    typeInto(field(h.el, 'Apply to range'), 'B2:B4')
    typeInto(field(h.el, 'Value'), ' 1000 ')
    submit(form(h))
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(h.apply.mock.calls[0][1]).toBe('Add conditional format')
    const [r] = rules(h)
    expect(r.id).toMatch(/^cf/)
    expect(r.range).toEqual({ r0: 't0r1', c0: 't0c1', r1: 't0r3', c1: 't0c1' })
    expect(r.rule).toEqual({ type: 'gt', values: ['1000'] })
    expect(r.style).toEqual({ fill: '#ffe8a3' })
    expect(r.scale).toBeUndefined()
    expect(r.stop).toBeUndefined()
    // The form closes and the list shows the rule.
    expect(h.el.querySelector('form')).toBeNull()
    const item = h.el.querySelector('[aria-label="Conditional formatting rules"] li')!
    expect(item.textContent).toContain('B2:B4')
    expect(item.textContent).toContain('Greater than 1000')
    expect((item.querySelector('.sp-swatch') as HTMLElement).style.background).toBe('rgb(255, 232, 163)')
  })

  test('the add button labels the current selection range', () => {
    const h = mount(undefined, { selection: selectRect({ r0: 0, c0: 0, r1: 3, c1: 1 }) })
    click(button(h.el, 'Add rule for A1:B4'))
    expect(field(h.el, 'Apply to range').value).toBe('A1:B4')
  })

  test('validates the range, tab, values and formats before applying', () => {
    const h = mount()
    click(button(h.el, /Add rule for/))
    typeInto(field(h.el, 'Apply to range'), 'not a range')
    submit(form(h))
    expect(alert(h)).toBe('Enter a range like B2:C9, A:A or Sheet1!A1.')

    typeInto(field(h.el, 'Apply to range'), 'Notes!A1')
    submit(form(h))
    expect(alert(h)).toBe('Rules apply to cells on this tab.')

    typeInto(field(h.el, 'Apply to range'), 'B2:B4')
    submit(form(h))
    expect(alert(h)).toBe('Enter a value.')

    selectOption(field<HTMLSelectElement>(h.el, 'Format cells if'), 'between')
    expect(field(h.el, 'And')).toBeTruthy()
    typeInto(field(h.el, 'Value'), '1')
    submit(form(h))
    expect(alert(h)).toBe('Enter both values.')

    typeInto(field(h.el, 'And'), '5')
    click(field(h.el, 'Apply fill color'))
    submit(form(h))
    expect(alert(h)).toBe('Choose at least one format to apply.')
    expect(h.apply).not.toHaveBeenCalled()

    check(h, 'Bold')
    submit(form(h))
    expect(alert(h)).toBeUndefined()
    expect(rules(h)[0].rule).toEqual({ type: 'between', values: ['1', '5'] })
    expect(rules(h)[0].style).toEqual({ bold: true })
    expect(h.el.textContent).toContain('Is between 1 and 5')
  })

  test('custom formulas get a leading "=" and every style option is saved, with stop', () => {
    const h = mount()
    click(button(h.el, /Add rule for/))
    selectOption(field<HTMLSelectElement>(h.el, 'Format cells if'), 'formula')
    const formula = field(h.el, 'Formula (relative to the top-left cell)')
    expect(formula.placeholder).toBe('=B2>C2')
    typeInto(formula, 'B2>100')
    typeInto(field(h.el, 'Text color'), '#0000ff')
    typeInto(field(h.el, 'Fill color'), '#00ff00')
    check(h, 'Bold')
    check(h, 'Italic')
    check(h, 'Strikethrough')
    check(h, 'Stop evaluating')
    const preview = h.el.querySelector<HTMLElement>('.sp-cf-preview')!
    expect(preview.style.color).toBe('rgb(0, 0, 255)')
    expect(preview.style.background).toBe('rgb(0, 255, 0)')
    expect(preview.style.fontWeight).toBe('700')
    expect(preview.style.fontStyle).toBe('italic')
    expect(preview.style.textDecoration).toBe('line-through')
    submit(form(h))
    const [r] = rules(h)
    expect(r.rule).toEqual({ type: 'formula', values: ['=B2>100'] })
    expect(r.style).toEqual({
      color: '#0000ff',
      fill: '#00ff00',
      bold: true,
      italic: true,
      strike: true,
    })
    expect(r.stop).toBe(true)
    expect(h.el.textContent).toContain('Custom formula is true =B2>100 · stop')
  })

  test('a formula that already starts with "=" is kept as typed', () => {
    const h = mount()
    click(button(h.el, /Add rule for/))
    selectOption(field<HTMLSelectElement>(h.el, 'Format cells if'), 'formula')
    typeInto(field(h.el, 'Formula'), '=B2>1')
    submit(form(h))
    expect(rules(h)[0].rule.values).toEqual(['=B2>1'])
  })

  test('the text color applies only once chosen or ticked', () => {
    const h = mount()
    click(button(h.el, /Add rule for/))
    selectOption(field<HTMLSelectElement>(h.el, 'Format cells if'), 'notEmpty')
    // Zero-argument rules show no value inputs.
    expect(() => field(h.el, 'Value')).toThrow()
    click(field(h.el, 'Apply fill color'))
    click(field(h.el, 'Apply text color'))
    submit(form(h))
    expect(rules(h)[0]).toMatchObject({
      rule: { type: 'notEmpty', values: [] },
      style: { color: '#1f1f1f' },
    })
    expect(h.el.textContent).toContain('Is not empty')
  })

  test('color scales save three colors, or two without a midpoint, and need no style', () => {
    const h = mount()
    click(button(h.el, /Add rule for/))
    selectOption(field<HTMLSelectElement>(h.el, 'Format cells if'), 'scale')
    expect(h.el.querySelector('.sp-cf-preview')).toBeNull()
    const colors = () => [...h.el.querySelectorAll<HTMLInputElement>('input[type=color]')]
    expect(colors().map((c) => c.nextElementSibling!.textContent)).toEqual([
      'Minimum',
      'Midpoint',
      'Maximum',
    ])
    typeInto(colors()[1], '#123456')
    submit(form(h))
    expect(rules(h)[0].scale).toEqual(['#f8696b', '#123456', '#63be7b'])
    expect(rules(h)[0].style).toEqual({})
    expect(h.el.textContent).toContain('Color scale (3 colors)')

    click(button(h.el, /Add rule for/))
    selectOption(field<HTMLSelectElement>(h.el, 'Format cells if'), 'scale')
    check(h, 'Use a midpoint color')
    expect(colors().map((c) => c.nextElementSibling!.textContent)).toEqual(['Minimum', 'Maximum'])
    typeInto(colors()[1], '#000000')
    submit(form(h))
    expect(rules(h)[1].scale).toEqual(['#f8696b', '#000000'])
    const swatch = h.el.querySelectorAll<HTMLElement>('.sp-swatch')[1]
    expect(swatch.textContent).toBe('')
    expect(swatch.style.background).toContain('linear-gradient')
  })

  test('cancel discards the draft', () => {
    const h = mount()
    click(button(h.el, /Add rule for/))
    click(button(h.el, 'Cancel'))
    expect(h.el.querySelector('form')).toBeNull()
    expect(h.apply).not.toHaveBeenCalled()
  })

  test('a blocked apply keeps the form open', () => {
    const h = mount(undefined, {}, { applyResult: false })
    click(button(h.el, /Add rule for/))
    typeInto(field(h.el, 'Value'), '5')
    submit(form(h))
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(h.el.querySelector('form')).not.toBeNull()
  })
})

describe('ConditionalPanel: existing rules', () => {
  test('edit prefills the form and saves under the same id', () => {
    const h = mount(
      withRules(
        rule('a', {
          rule: { type: 'between', values: ['1', '9'] },
          style: { color: '#00ff00', bold: true, italic: true, strike: true },
          stop: true,
        }),
      ),
    )
    click(button(h.el, 'Edit'))
    expect(field(h.el, 'Apply to range').value).toBe('B2:B4')
    expect(field<HTMLSelectElement>(h.el, 'Format cells if').value).toBe('between')
    expect(field(h.el, 'Value').value).toBe('1')
    expect(field(h.el, 'And').value).toBe('9')
    expect(field(h.el, 'Apply fill color').checked).toBe(false)
    expect(field(h.el, 'Apply text color').checked).toBe(true)
    expect(field(h.el, 'Text color').value).toBe('#00ff00')
    expect(field(h.el, 'Fill color').value).toBe('#ffe8a3')
    expect(field(h.el, 'Bold').checked).toBe(true)
    expect(field(h.el, 'Stop evaluating').checked).toBe(true)
    typeInto(field(h.el, 'And'), '10')
    click(button(h.el, 'Save rule'))
    expect(h.apply.mock.calls[0][1]).toBe('Edit conditional format')
    expect(rules(h)).toHaveLength(1)
    expect(rules(h)[0]).toMatchObject({ id: 'a', rule: { values: ['1', '10'] } })
  })

  test('editing a two-color scale turns the midpoint off; a scale without colors keeps it on', () => {
    const h = mount(
      withRules(
        rule('two', { rule: { type: 'scale', values: [] }, style: {}, scale: ['#000000', '#ffffff'] }),
        rule('none', { rule: { type: 'scale', values: [] }, style: {} }),
      ),
    )
    expect(h.el.textContent).toContain('Color scale (2 colors)')
    click(button(h.el.querySelectorAll('li')[0], 'Edit'))
    expect(field(h.el, 'Use a midpoint color').checked).toBe(false)
    const colors = [...h.el.querySelectorAll<HTMLInputElement>('input[type=color]')].map((c) => c.value)
    expect(colors).toEqual(['#000000', '#63be7b'])
    click(button(h.el, 'Cancel'))

    click(button(h.el.querySelectorAll('li')[1], 'Edit'))
    expect(field(h.el, 'Use a midpoint color').checked).toBe(true)
    const defaults = [...h.el.querySelectorAll<HTMLInputElement>('input[type=color]')].map(
      (c) => c.value,
    )
    expect(defaults).toEqual(['#f8696b', '#ffeb84', '#63be7b'])
  })

  test('rules are reordered, removed and selected from the list', () => {
    const h = mount(withRules(rule('a'), rule('b', { rule: { type: 'lt', values: ['5'] } })))
    const items = () => [...h.el.querySelectorAll('li')]
    const up = (i: number) => items()[i].querySelector<HTMLButtonElement>('[aria-label="Move rule up"]')!
    const down = (i: number) =>
      items()[i].querySelector<HTMLButtonElement>('[aria-label="Move rule down"]')!
    expect(up(0).disabled).toBe(true)
    expect(down(1).disabled).toBe(true)
    click(down(0))
    expect(h.apply.mock.calls[0][1]).toBe('Reorder rules')
    expect(rules(h).map((r) => r.id)).toEqual(['b', 'a'])
    click(up(1))
    expect(rules(h).map((r) => r.id)).toEqual(['a', 'b'])

    click(items()[1].querySelector('.sp-link'))
    expect(h.ctx().select).toHaveBeenCalledWith({ r0: 1, c0: 1, r1: 3, c1: 1 })

    click(button(items()[0], 'Remove'))
    expect(h.apply.mock.calls.at(-1)![1]).toBe('Remove conditional format')
    expect(rules(h).map((r) => r.id)).toEqual(['b'])
  })

  test('a rule whose range was deleted shows #REF! and cannot be selected', () => {
    const h = mount(
      withRules(rule('gone', { range: { r0: 'x', c0: 'x', r1: 'x', c1: 'x' }, style: {} })),
    )
    const link = h.el.querySelector<HTMLButtonElement>('li .sp-link')!
    expect(link.textContent).toContain('#REF!')
    expect(link.disabled).toBe(true)
    // No fill: a transparent "Aa" swatch (jsdom serialises transparent as "none").
    const swatch = h.el.querySelector<HTMLElement>('.sp-swatch')!
    expect(swatch.textContent).toBe('Aa')
    expect(['transparent', 'none']).toContain(swatch.style.background)
    click(button(h.el, 'Edit'))
    expect(field(h.el, 'Apply to range').value).toBe('')
  })

  test('viewers see rules but no editing controls', () => {
    const h = mount(withRules(rule('a')), { readOnly: true, readOnlyReason: 'Comment only' })
    expect(h.el.querySelector('[role="note"]')!.textContent).toContain('Comment only')
    expect(queryButton(h.el, /Add rule for/)).toBeUndefined()
    expect(h.el.querySelector('.sp-actions')).toBeNull()
    expect(h.el.textContent).toContain('Greater than 1000')
  })
})

describe('describeConditional', () => {
  test('labels each rule type with its values', () => {
    expect(describeConditional(rule('a', { rule: { type: 'contains', values: ['x', 'extra'] } }))).toBe(
      'Text contains x',
    )
    expect(describeConditional(rule('a', { rule: { type: 'unique', values: [] } }))).toBe(
      'Unique values',
    )
    expect(describeConditional(rule('a', { rule: { type: 'scale', values: [] } }))).toBe(
      'Color scale (2 colors)',
    )
    expect(describeConditional(rule('a', { rule: { type: 'weird' as never, values: ['1'] } }))).toBe(
      'weird',
    )
  })
})
