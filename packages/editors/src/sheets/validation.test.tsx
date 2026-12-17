// @vitest-environment jsdom
// ValidationPanel (create/edit/remove rules of every type, input errors, read-only) and the in-cell
// ListDropdown (keyboard, pointer and blur handling).
import { act } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { SheetFile, Validation } from '../model/v2'
import { toRangeRef } from './addresses'
import { describeRule, listOptions } from './rules'
import { selectRect } from './selection'
import { ListDropdown, ValidationPanel } from './Validation'
import {
  budgetFile,
  button,
  cleanup,
  click,
  field,
  keyDown,
  mountPanel,
  queryButton,
  selectOption,
  submit,
  toggle,
  typeInto,
} from './panels.test-utils'

vi.mock('./rules', async (importOriginal) => {
  const real = await importOriginal<typeof import('./rules')>()
  return { ...real, describeRule: vi.fn(real.describeRule), listOptions: vi.fn(real.listOptions) }
})

afterEach(() => {
  cleanup()
  vi.mocked(describeRule).mockClear()
  vi.mocked(listOptions).mockClear()
})

const B2 = { r0: 1, c0: 1, r1: 1, c1: 1 }

function withRules(
  rules: Omit<Validation, 'range'>[],
  rect = { r0: 1, c0: 1, r1: 3, c1: 1 },
): SheetFile {
  const file = budgetFile({ Lists: { A1: 'Red', A2: 'Green', A3: '', A4: 'Red' } })
  file.tabs[0].validations = rules.map(
    (v) => ({ ...v, range: toRangeRef(file.tabs[0], rect) }) as Validation,
  )
  return file
}

const criteria = (el: HTMLElement) => field<HTMLSelectElement>(el, 'Criteria')
const form = (el: HTMLElement) => el.querySelector('form')!
const alertText = (el: HTMLElement) => el.querySelector('[role=alert]')?.textContent
const saved = (h: { file: () => SheetFile }) => h.file().tabs[0].validations

describe('ValidationPanel: new rules', () => {
  test('list rule: splits, trims and de-duplicates items, targets the selection', () => {
    const h = mountPanel(() => <ValidationPanel />, budgetFile())
    expect(h.el.textContent).toContain('New rule for B2')
    expect(h.el.textContent).toContain('No validation rules.')
    submit(form(h.el))
    expect(alertText(h.el)).toBe('Enter at least one item, separated by commas or new lines.')
    expect(h.apply).not.toHaveBeenCalled()

    typeInto(field<HTMLTextAreaElement>(h.el, 'Items'), 'Yes, No\nYes, ,Maybe')
    click(button(h.el, 'Add rule'))
    expect(h.apply.mock.calls[0][1]).toBe('Add validation')
    expect(alertText(h.el)).toBeUndefined()
    const [v] = saved(h)
    expect(v.rule).toEqual({ type: 'list', values: ['Yes', 'No', 'Maybe'] })
    expect(v.strict).toBe(true)
    expect(v.dropdown).toBe(true)
    expect(v.message).toBeUndefined()
    expect(v.range).toEqual(toRangeRef(h.file().tabs[0], B2))
    // The draft resets after saving and the rule is listed.
    expect(field<HTMLTextAreaElement>(h.el, 'Items').value).toBe('')
    const list = h.el.querySelector('[aria-label="Validation rules"]')!
    expect(list.textContent).toContain('B2')
    expect(list.textContent).toContain('Value from the list: Yes, No, Maybe')
  })

  test('range rule: requires a valid range on an existing tab, keeps the dropdown choice', () => {
    const h = mountPanel(() => <ValidationPanel />, withRules([]), {
      selection: selectRect({ r0: 1, c0: 0, r1: 3, c1: 0 }),
    })
    selectOption(criteria(h.el), 'range')
    expect(h.el.textContent).toContain('New rule for A2:A4')
    submit(form(h.el))
    expect(alertText(h.el)).toBe('Enter the range holding the items, for example Lists!A2:A20.')
    typeInto(field(h.el, 'Range with items'), '1:x')
    submit(form(h.el))
    expect(alertText(h.el)).toBe('Enter a range like B2:C9, A:A or Sheet1!A1.')
    typeInto(field(h.el, 'Range with items'), 'Nope!A1:A3')
    submit(form(h.el))
    expect(alertText(h.el)).toBe('No tab named “Nope”.')
    expect(h.apply).not.toHaveBeenCalled()

    typeInto(field(h.el, 'Range with items'), '  Lists!A1:A4 ')
    toggle(field(h.el, 'Show dropdown in cells'))
    submit(form(h.el))
    const [v] = saved(h)
    expect(v.rule).toEqual({ type: 'range', values: ['Lists!A1:A4'] })
    expect(v.dropdown).toBe(false)
  })

  test('number rule: between needs both values; a one-value condition needs one', () => {
    const h = mountPanel(() => <ValidationPanel />, budgetFile())
    selectOption(criteria(h.el), 'number')
    const cond = field<HTMLSelectElement>(h.el, 'Condition')
    expect(cond.value).toBe('between')
    expect([...cond.options].map((o) => o.value)).toEqual([
      'between',
      'notBetween',
      'eq',
      'ne',
      'gt',
      'gte',
      'lt',
      'lte',
    ])
    typeInto(field(h.el, 'Value'), '1')
    submit(form(h.el))
    expect(alertText(h.el)).toBe('Enter both values.')
    typeInto(field(h.el, 'And'), ' 10 ')
    submit(form(h.el))
    expect(saved(h)[0].rule).toEqual({ type: 'number', op: 'between', values: ['1', '10'] })
    // No dropdown flag for non-list rules.
    expect('dropdown' in saved(h)[0]).toBe(false)

    selectOption(criteria(h.el), 'number')
    selectOption(field<HTMLSelectElement>(h.el, 'Condition'), 'gt')
    expect(() => field(h.el, 'And')).toThrow()
    submit(form(h.el))
    expect(alertText(h.el)).toBe('Enter a value.')
    typeInto(field(h.el, 'Value'), '5')
    submit(form(h.el))
    expect(saved(h)[1].rule).toEqual({ type: 'number', op: 'gt', values: ['5'] })
  })

  test('date rule with a warning and help text', () => {
    const h = mountPanel(() => <ValidationPanel />, budgetFile())
    selectOption(criteria(h.el), 'date')
    expect(field(h.el, 'Value').placeholder).toBe('2025-01-31')
    selectOption(field<HTMLSelectElement>(h.el, 'Condition'), 'lte')
    typeInto(field(h.el, 'Value'), '2025-12-31')
    toggle(field(h.el, 'Show a warning'))
    typeInto(field(h.el, 'Help text'), '  Use a date this year.  ')
    submit(form(h.el))
    const [v] = saved(h)
    expect(v.rule).toEqual({ type: 'date', op: 'lte', values: ['2025-12-31'] })
    expect(v.strict).toBe(false)
    expect(v.message).toBe('Use a date this year.')
    expect(h.el.querySelector('[aria-label="Validation rules"]')!.textContent).toContain('· warn')
  })

  test('text rules: contains needs text; email needs no value', () => {
    const h = mountPanel(() => <ValidationPanel />, budgetFile())
    selectOption(criteria(h.el), 'text')
    const cond = () => field<HTMLSelectElement>(h.el, 'Condition')
    expect(cond().value).toBe('contains')
    expect([...cond().options].map((o) => o.value)).toEqual(['contains', 'eq', 'email', 'url'])
    expect(field(h.el, 'Value').placeholder).toBe('')
    submit(form(h.el))
    expect(alertText(h.el)).toBe('Enter the text to check.')
    typeInto(field(h.el, 'Value'), 'ACME')
    submit(form(h.el))
    expect(saved(h)[0].rule).toEqual({ type: 'text', op: 'contains', values: ['ACME'] })

    selectOption(criteria(h.el), 'text')
    selectOption(cond(), 'email')
    expect(() => field(h.el, 'Value')).toThrow()
    submit(form(h.el))
    expect(saved(h)[1].rule).toEqual({ type: 'text', op: 'email', values: [] })
  })

  test('checkbox and custom formula rules', () => {
    const h = mountPanel(() => <ValidationPanel />, budgetFile())
    selectOption(criteria(h.el), 'checkbox')
    submit(form(h.el))
    expect(saved(h)[0].rule).toEqual({ type: 'checkbox' })

    selectOption(criteria(h.el), 'custom')
    submit(form(h.el))
    expect(alertText(h.el)).toBe('Enter a formula, for example =B2>0.')
    typeInto(field(h.el, 'Formula'), 'B2>0')
    submit(form(h.el))
    expect(saved(h)[1].rule).toEqual({ type: 'custom', formula: '=B2>0' })
    selectOption(criteria(h.el), 'custom')
    typeInto(field(h.el, 'Formula'), ' =ISNUMBER(B2) ')
    submit(form(h.el))
    expect(saved(h)[2].rule).toEqual({ type: 'custom', formula: '=ISNUMBER(B2)' })
  })

  test('a blocked save keeps the draft', () => {
    const h = mountPanel(() => <ValidationPanel />, budgetFile(), {}, { applyResult: false })
    typeInto(field<HTMLTextAreaElement>(h.el, 'Items'), 'a')
    submit(form(h.el))
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(field<HTMLTextAreaElement>(h.el, 'Items').value).toBe('a')
  })
})

describe('ValidationPanel: existing rules', () => {
  test('edit loads the rule, keeps its range and saves under the same id; cancel discards', () => {
    const h = mountPanel(
      () => <ValidationPanel />,
      withRules([
        { id: 'dv1', rule: { type: 'list', values: ['a', 'b'] }, strict: false, message: 'Pick one' },
      ]),
    )
    click(button(h.el, 'Edit'))
    expect(h.el.textContent).toContain('Editing rule for B2:B4')
    expect(field<HTMLTextAreaElement>(h.el, 'Items').value).toBe('a, b')
    expect(field<HTMLInputElement>(h.el, 'Show a warning').checked).toBe(true)
    expect(field<HTMLInputElement>(h.el, 'Show dropdown in cells').checked).toBe(false)
    expect(field(h.el, 'Help text').value).toBe('Pick one')
    click(button(h.el, 'Cancel'))
    expect(h.el.textContent).toContain('New rule for B2')
    expect(queryButton(h.el, 'Cancel')).toBeUndefined()

    click(button(h.el, 'Edit'))
    typeInto(field<HTMLTextAreaElement>(h.el, 'Items'), 'a, b, c')
    toggle(field(h.el, 'Reject the input'))
    typeInto(field(h.el, 'Help text'), '')
    click(button(h.el, 'Save rule'))
    expect(h.apply.mock.calls[0][1]).toBe('Edit validation')
    const [v] = saved(h)
    expect(v).toEqual({
      id: 'dv1',
      range: toRangeRef(h.file().tabs[0], { r0: 1, c0: 1, r1: 3, c1: 1 }),
      rule: { type: 'list', values: ['a', 'b', 'c'] },
      strict: true,
      dropdown: false,
    })
  })

  test('editing number, text and custom rules restores their fields', () => {
    const h = mountPanel(
      () => <ValidationPanel />,
      withRules([
        { id: 'n', rule: { type: 'number', op: 'gte', values: ['3'] }, strict: true },
        { id: 'd', rule: { type: 'date' }, strict: true },
        { id: 't', rule: { type: 'text' }, strict: true },
        { id: 'c', rule: { type: 'custom', formula: '=B2>1' }, strict: true },
      ]),
    )
    const edits = () => h.el.querySelectorAll<HTMLButtonElement>('.sp-actions button:first-child')
    click(edits()[0])
    expect(criteria(h.el).value).toBe('number')
    expect(field<HTMLSelectElement>(h.el, 'Condition').value).toBe('gte')
    expect(field(h.el, 'Value').value).toBe('3')
    click(edits()[1])
    expect(criteria(h.el).value).toBe('date')
    expect(field<HTMLSelectElement>(h.el, 'Condition').value).toBe('between')
    click(edits()[2])
    expect(field<HTMLSelectElement>(h.el, 'Condition').value).toBe('contains')
    click(edits()[3])
    expect(field(h.el, 'Formula').value).toBe('=B2>1')
  })

  test('rules with operators the form does not offer fall back to defaults', () => {
    const h = mountPanel(
      () => <ValidationPanel />,
      withRules([
        { id: 't', rule: { type: 'text', op: 'gt', values: ['m'] }, strict: true },
        { id: 'n', rule: { type: 'number', op: 'email', values: ['4', '9'] }, strict: true },
      ]),
    )
    const edits = () => h.el.querySelectorAll<HTMLButtonElement>('.sp-actions button:first-child')
    click(edits()[0])
    // One value input (unknown text op counts as one value); saved as "contains".
    expect(field(h.el, 'Value').value).toBe('m')
    expect(() => field(h.el, 'And')).toThrow()
    submit(form(h.el))
    expect(saved(h).find((v) => v.id === 't')!.rule).toEqual({
      type: 'text',
      op: 'contains',
      values: ['m'],
    })
    click(edits()[1])
    submit(form(h.el))
    expect(saved(h).find((v) => v.id === 'n')!.rule).toEqual({
      type: 'number',
      op: 'email',
      values: ['4'],
    })
  })

  test('selecting a listed rule selects its range; remove deletes it', () => {
    const h = mountPanel(
      () => <ValidationPanel />,
      withRules([{ id: 'dv1', rule: { type: 'checkbox' }, strict: true }]),
    )
    click(h.el.querySelector('[aria-label="Validation rules"] .sp-link'))
    expect(h.ctx().select).toHaveBeenCalledWith({ r0: 1, c0: 1, r1: 3, c1: 1 })
    click(button(h.el, 'Remove'))
    expect(h.apply.mock.calls[0][1]).toBe('Remove validation')
    expect(saved(h)).toEqual([])
    expect(h.el.textContent).toContain('No validation rules.')
  })

  test('a rule whose range was deleted shows #REF! and cannot be selected', () => {
    const file = withRules([{ id: 'dv1', rule: { type: 'checkbox' }, strict: true }])
    file.tabs[0].validations[0].range = { r0: 'gone', c0: 'gone', r1: 'gone', c1: 'gone' }
    const h = mountPanel(() => <ValidationPanel />, file)
    const link = h.el.querySelector<HTMLButtonElement>('[aria-label="Validation rules"] .sp-link')!
    expect(link.disabled).toBe(true)
    expect(link.textContent).toContain('#REF!')
    click(button(h.el, 'Edit'))
    expect(h.el.querySelector('form .sp-muted')!.textContent).toBe('Editing rule for #REF!')
  })

  test('a rule that cannot be described shows its type', () => {
    vi.mocked(describeRule).mockImplementationOnce(() => {
      throw new Error('bad rule')
    })
    const h = mountPanel(
      () => <ValidationPanel />,
      withRules([{ id: 'dv1', rule: { type: 'custom', formula: '=1' }, strict: true }]),
    )
    expect(h.el.querySelector('[aria-label="Validation rules"]')!.textContent).toContain('custom')
  })

  test('viewers see rules without the form or actions', () => {
    const h = mountPanel(
      () => <ValidationPanel />,
      withRules([{ id: 'dv1', rule: { type: 'checkbox' }, strict: true }]),
      { readOnly: true, readOnlyReason: 'Locked' },
    )
    expect(h.el.querySelector('[role=note]')!.textContent).toContain('Locked')
    expect(h.el.querySelector('form')).toBeNull()
    expect(queryButton(h.el, 'Edit')).toBeUndefined()
    expect(queryButton(h.el, 'Remove')).toBeUndefined()
    expect(h.el.textContent).toContain('Checkbox')
  })
})

describe('ListDropdown', () => {
  function mountDropdown(file: SheetFile, r = 1, c = 1) {
    const onPick = vi.fn()
    const onClose = vi.fn()
    const h = mountPanel(() => <ListDropdown r={r} c={c} onPick={onPick} onClose={onClose} />, file)
    const list = h.el.querySelector<HTMLUListElement>('[role=listbox]')!
    const options = () => [...list.querySelectorAll<HTMLLIElement>('[role=option]')]
    const active = () => options().findIndex((o) => o.getAttribute('aria-selected') === 'true')
    return { h, list, options, active, onPick, onClose }
  }
  const listRule = withRules([
    { id: 'dv1', rule: { type: 'list', values: ['a', 'b', 'c'] }, strict: true, dropdown: true },
  ])

  test('focuses itself and moves the active option with the keyboard', () => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    const d = mountDropdown(listRule)
    expect(document.activeElement).toBe(d.list)
    expect(d.options().map((o) => o.textContent)).toEqual(['a', 'b', 'c'])
    expect(d.list.getAttribute('aria-activedescendant')).toBe('sp-dd-1-1-0')
    expect(d.active()).toBe(0)
    keyDown(d.list, 'ArrowUp')
    expect(d.active()).toBe(0)
    keyDown(d.list, 'ArrowDown')
    keyDown(d.list, 'ArrowDown')
    keyDown(d.list, 'ArrowDown')
    expect(d.active()).toBe(2)
    expect(d.list.getAttribute('aria-activedescendant')).toBe('sp-dd-1-1-2')
    expect(scroll).toHaveBeenLastCalledWith({ block: 'nearest' })
    keyDown(d.list, 'Home')
    expect(d.active()).toBe(0)
    keyDown(d.list, 'End')
    expect(d.active()).toBe(2)
    keyDown(d.list, 'ArrowUp')
    expect(d.active()).toBe(1)
    keyDown(d.list, 'Enter')
    expect(d.onPick).toHaveBeenCalledWith('b')
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
  })

  test('Escape and Tab close; other keys are left alone', () => {
    const d = mountDropdown(listRule)
    keyDown(d.list, 'Escape')
    keyDown(d.list, 'Tab')
    expect(d.onClose).toHaveBeenCalledTimes(2)
    const ev = new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true })
    act(() => void d.list.dispatchEvent(ev))
    expect(ev.defaultPrevented).toBe(false)
    expect(d.onPick).not.toHaveBeenCalled()
  })

  test('pointer hover activates and pointer down picks', () => {
    const d = mountDropdown(listRule)
    act(() => void d.options()[2].dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
    expect(d.active()).toBe(2)
    const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true })
    act(() => void d.options()[1].dispatchEvent(down))
    expect(down.defaultPrevented).toBe(true)
    expect(d.onPick).toHaveBeenCalledWith('b')
  })

  test('blur closes only when focus leaves the list', () => {
    const d = mountDropdown(listRule)
    const inner = d.options()[0]
    act(
      () =>
        void d.list.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: inner })),
    )
    expect(d.onClose).not.toHaveBeenCalled()
    act(
      () =>
        void d.list.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null })),
    )
    expect(d.onClose).toHaveBeenCalledTimes(1)
  })

  test('range rules list the distinct non-blank values of the range', () => {
    const d = mountDropdown(
      withRules([{ id: 'dv1', rule: { type: 'range', values: ['Lists!A1:A4'] }, strict: true }]),
    )
    expect(d.options().map((o) => o.textContent)).toEqual(['Red', 'Green'])
  })

  test('cells without a rule, or whose options fail, show "No items" and Enter does nothing', () => {
    const d = mountDropdown(listRule, 10, 4)
    expect(d.options().map((o) => o.textContent)).toEqual(['No items'])
    expect(d.list.hasAttribute('aria-activedescendant')).toBe(false)
    keyDown(d.list, 'Enter')
    expect(d.onPick).not.toHaveBeenCalled()
    cleanup()

    vi.mocked(listOptions).mockImplementationOnce(() => {
      throw new Error('boom')
    })
    const e = mountDropdown(listRule)
    expect(e.options().map((o) => o.textContent)).toEqual(['No items'])
  })

  test('a blank option is labelled', () => {
    vi.mocked(listOptions).mockImplementationOnce(() => ['', 'x'])
    const d = mountDropdown(listRule)
    expect(d.options().map((o) => o.textContent)).toEqual(['(Blank)', 'x'])
    keyDown(d.list, 'Enter')
    expect(d.onPick).toHaveBeenCalledWith('')
  })
})
