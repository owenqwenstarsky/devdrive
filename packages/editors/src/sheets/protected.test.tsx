// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest'
import type { ProtectedRange, SheetFile } from '../model/v2'
import { ProtectedPanel } from './Protected'
import {
  budgetFile,
  button,
  cleanup,
  click,
  field,
  mountPanel,
  queryButton,
  submit,
  typeInto,
  type Harness,
} from './panels.test-utils'
import { selectRect } from './selection'

afterEach(cleanup)

const B2B4 = { r0: 't0r1', c0: 't0c1', r1: 't0r3', c1: 't0c1' }

function withRules(...rules: ProtectedRange[]): SheetFile {
  const f = budgetFile()
  f.tabs[0].protected = rules
  return f
}

const mount = (file = budgetFile(), patch = {}, opts = {}) =>
  mountPanel(() => <ProtectedPanel />, file, patch, opts)
const rules = (h: Harness) => h.file().tabs[0].protected
const items = (h: Harness) => [...h.el.querySelectorAll('[aria-label="Protected ranges"] li')]

describe('ProtectedPanel: adding protection', () => {
  test('the owner protects the selected range with a description, editors and warning only', () => {
    const h = mount(undefined, { selection: selectRect({ r0: 1, c0: 1, r1: 3, c1: 1 }) })
    expect(h.el.textContent).toContain('Nothing on this tab is protected.')
    click(button(h.el, 'Add protection'))
    expect(field(h.el, 'Selected range B2:B4').checked).toBe(true)
    typeInto(field(h.el, 'Description'), '  Tax rates  ')
    typeInto(field(h.el, 'Who else can edit'), 'bob, carol;bob  dave')
    click(field(h.el, 'Only show a warning'))
    click(button(h.el, 'Protect'))
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(h.apply.mock.calls[0][1]).toBe('Protect range')
    const [p] = rules(h)
    expect(p.id).toMatch(/^pr/)
    // The owner is always allowed, so they are not added to the editors.
    expect(p).toMatchObject({
      range: B2B4,
      editors: ['bob', 'carol', 'dave'],
      description: 'Tax rates',
      warningOnly: true,
    })
    expect(h.el.querySelector('form')).toBeNull()
    expect(items(h)[0].textContent).toContain('B2:B4')
    expect(items(h)[0].textContent).toContain('Tax rates')
    expect(items(h)[0].textContent).toContain('warning only')
  })

  test('a non-owner protecting the whole tab is added as an editor', () => {
    const h = mount(undefined, { owner: false })
    click(button(h.el, 'Add protection'))
    click(field(h.el, 'Whole tab Budget'))
    submit(h.el.querySelector('form'))
    const [p] = rules(h)
    expect(p.range).toBeUndefined()
    expect(p.editors).toEqual(['u1'])
    expect(p.description).toBe('')
    expect(p.warningOnly).toBeUndefined()
    expect(items(h)[0].textContent).toContain('Whole tab')
    expect(items(h)[0].textContent).toContain('No description')
    expect(items(h)[0].textContent).toContain('editors: u1')
  })

  test('a non-owner who lists themselves is not duplicated; switching back to range scope works', () => {
    const h = mount(undefined, { owner: false })
    click(button(h.el, 'Add protection'))
    click(field(h.el, 'Whole tab'))
    click(field(h.el, 'Selected range'))
    typeInto(field(h.el, 'Who else can edit'), 'zed u1')
    submit(h.el.querySelector('form'))
    expect(rules(h)[0].editors).toEqual(['zed', 'u1'])
    expect(rules(h)[0].range).toEqual({ r0: 't0r1', c0: 't0c1', r1: 't0r1', c1: 't0c1' })
  })

  test('cancel discards the draft and a blocked apply keeps it', () => {
    const h = mount(undefined, {}, { applyResult: false })
    click(button(h.el, 'Add protection'))
    submit(h.el.querySelector('form'))
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(h.el.querySelector('form')).not.toBeNull()
    click(button(h.el, 'Cancel'))
    expect(h.el.querySelector('form')).toBeNull()
    expect(button(h.el, 'Add protection')).toBeTruthy()
  })
})

describe('ProtectedPanel: existing rules', () => {
  const sample = () =>
    withRules(
      { id: 'p1', range: B2B4, editors: ['bob'], description: 'Rates' },
      { id: 'p2', editors: [], description: '' },
      {
        id: 'p3',
        range: { r0: 'gone', c0: 't0c0', r1: 'gone', c1: 't0c0' },
        editors: [],
        description: 'Old',
      },
    )

  test('lists each rule with its scope, description and who may edit', () => {
    const h = mount(sample())
    const text = items(h).map((li) => li.querySelector('.sp-link')!.textContent)
    expect(text[0]).toBe('B2:B4 Rates · editors: bob')
    expect(text[1]).toBe('Whole tab No description · owner only')
    expect(text[2]).toBe('#REF! Old · owner only')
    const links = items(h).map((li) => li.querySelector<HTMLButtonElement>('.sp-link')!)
    expect(links.map((l) => l.disabled)).toEqual([false, false, true])
    click(links[0])
    expect(h.ctx().select).toHaveBeenCalledWith({ r0: 1, c0: 1, r1: 3, c1: 1 })
    // The whole-tab rule has no range to select.
    click(links[1])
    expect(h.ctx().select).toHaveBeenCalledTimes(1)
  })

  test('editing keeps the stored range even when the selection moved', () => {
    const h = mount(sample(), { selection: selectRect({ r0: 5, c0: 4, r1: 6, c1: 4 }) })
    click(button(items(h)[0], 'Edit'))
    // The scope cannot change while editing.
    expect(h.el.querySelector('fieldset')).toBeNull()
    expect(field(h.el, 'Description').value).toBe('Rates')
    expect(field(h.el, 'Who else can edit').value).toBe('bob')
    expect(field(h.el, 'Only show a warning').checked).toBe(false)
    typeInto(field(h.el, 'Who else can edit'), 'bob, erin')
    click(button(h.el, 'Save'))
    expect(h.apply.mock.calls[0][1]).toBe('Edit protection')
    expect(rules(h)[0]).toEqual({
      id: 'p1',
      range: B2B4,
      editors: ['bob', 'erin'],
      description: 'Rates',
    })
  })

  test('editing a whole-tab warning-only rule keeps it whole-tab', () => {
    const h = mount(withRules({ id: 'w', editors: [], description: 'Heads up', warningOnly: true }))
    click(button(h.el, 'Edit'))
    expect(field(h.el, 'Only show a warning').checked).toBe(true)
    click(field(h.el, 'Only show a warning'))
    click(button(h.el, 'Save'))
    expect(rules(h)[0]).toEqual({ id: 'w', editors: [], description: 'Heads up' })
  })

  test('remove deletes the rule', () => {
    const h = mount(sample())
    click(button(items(h)[1], 'Remove'))
    expect(h.apply.mock.calls[0][1]).toBe('Remove protection')
    expect(rules(h).map((p) => p.id)).toEqual(['p1', 'p3'])
  })

  test('only the owner and a rule’s editors can change or remove it', () => {
    const h = mount(sample(), { owner: false, user: 'bob' })
    const [mine, other] = items(h)
    expect(button(mine, 'Edit').disabled).toBe(false)
    expect(button(mine, 'Edit').title).toBe('')
    expect(button(other, 'Edit').disabled).toBe(true)
    expect(button(other, 'Edit').title).toBe('Only the owner and this range’s editors can change it')
    expect(button(other, 'Remove').disabled).toBe(true)
    expect(button(other, 'Remove').title).toBe('Only the owner and this range’s editors can remove it')
  })

  test('viewers see the rules without editing controls', () => {
    const h = mount(sample(), { readOnly: true })
    expect(h.el.querySelector('[role="note"]')!.textContent).toContain('View only')
    expect(queryButton(h.el, 'Add protection')).toBeUndefined()
    expect(h.el.querySelector('.sp-actions')).toBeNull()
    expect(items(h)).toHaveLength(3)
  })
})
