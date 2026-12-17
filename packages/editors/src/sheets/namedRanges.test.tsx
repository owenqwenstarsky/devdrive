// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest'
import type { SheetFile } from '../model/v2'
import { sheetFrom } from './calc/testkit'
import { labelFor, NamedRangesPanel, parseRangeInput, ReadOnlyNote } from './NamedRanges'
import { selectRect } from './selection'
import {
  budgetFile,
  button,
  cleanup,
  click,
  field,
  mountPanel,
  renderNode,
  submit,
  typeInto,
} from './panels.test-utils'

afterEach(cleanup)

function withNames(): SheetFile {
  const file = budgetFile({ 'My tab': { A1: 'x' } })
  file.names = [
    { id: 'n1', name: 'Amounts', tab: 't0', range: { r0: 't0r1', c0: 't0c1', r1: 't0r3', c1: 't0c1' } },
    { id: 'n2', name: 'Lost', tab: 't0', range: { r0: 'gone', c0: 't0c1', r1: 't0r3', c1: 't0c1' } },
  ]
  return file
}

describe('parseRangeInput / labelFor', () => {
  const file = sheetFrom({ Budget: {}, 'My tab': {} }, { rows: 10, cols: 4 })
  test('parses ranges on the default tab and on a named tab', () => {
    expect(parseRangeInput(file, 't0', 'B2:C3')).toEqual({
      tabId: 't0',
      rect: { r0: 1, c0: 1, r1: 2, c1: 2 },
    })
    expect(parseRangeInput(file, 't0', "'My tab'!A1")).toEqual({
      tabId: 't1',
      rect: { r0: 0, c0: 0, r1: 0, c1: 0 },
    })
  })
  test('whole rows and columns span the tab', () => {
    expect(parseRangeInput(file, 't0', 'A:A')).toEqual({
      tabId: 't0',
      rect: { r0: 0, c0: 0, r1: 9, c1: 0 },
    })
    expect(parseRangeInput(file, 't0', '2:3')).toEqual({
      tabId: 't0',
      rect: { r0: 1, c0: 0, r1: 2, c1: 3 },
    })
  })
  test('reports bad text, unknown tabs and ranges outside the tab', () => {
    expect(parseRangeInput(file, 't0', 'not a range!!')).toEqual({
      error: 'Enter a range like B2:C9, A:A or Sheet1!A1.',
    })
    expect(parseRangeInput(file, 't0', 'Nope!A1')).toEqual({ error: 'No tab named “Nope”.' })
    expect(parseRangeInput(file, 't0', 'A1:Z99')).toEqual({ error: 'The range is outside Budget.' })
  })
  test('labelFor names the tab', () => {
    expect(labelFor(file, 't1', { r0: 0, c0: 0, r1: 1, c1: 1 })).toMatch(/My tab.*!A1:B2/)
  })
  test('ReadOnlyNote defaults its reason', () => {
    const { el } = renderNode(<ReadOnlyNote />)
    expect(el.textContent).toBe('View only. You can look but not change these settings.')
  })
})

describe('NamedRangesPanel', () => {
  test('adds a name for the selection and clears the input', () => {
    const h = mountPanel(() => <NamedRangesPanel />, budgetFile(), {
      selection: selectRect({ r0: 1, c0: 1, r1: 3, c1: 1 }),
    })
    expect(h.el.textContent).toContain('No named ranges yet')
    const input = field(h.el, 'Name for')
    expect(input.closest('label')!.textContent).toContain('Budget!B2:B4')
    typeInto(input, '  Spend  ')
    submit(h.el.querySelector('form'))
    expect(h.apply).toHaveBeenCalledWith(expect.any(Array), 'Add named range')
    expect(h.file().names).toEqual([
      expect.objectContaining({
        name: 'Spend',
        tab: 't0',
        range: { r0: 't0r1', c0: 't0c1', r1: 't0r3', c1: 't0c1' },
      }),
    ])
    expect(field(h.el, 'Name for').value).toBe('')
    expect(h.el.querySelector('[aria-label="Named ranges"]')!.textContent).toContain('Spend')
  })

  test('an empty name or an invalid one shows an error and applies nothing', () => {
    const h = mountPanel(() => <NamedRangesPanel />, budgetFile())
    submit(h.el.querySelector('form'))
    expect(h.el.querySelector('[role="alert"]')!.textContent).toBe('Enter a name, for example TaxRate.')
    typeInto(field(h.el, 'Name for'), 'B2')
    submit(h.el.querySelector('form'))
    expect(h.el.querySelector('[role="alert"]')!.textContent).toContain('looks like a cell reference')
    expect(h.apply).not.toHaveBeenCalled()
    // A valid name clears the error.
    typeInto(field(h.el, 'Name for'), 'Ok')
    submit(h.el.querySelector('form'))
    expect(h.el.querySelector('[role="alert"]')).toBeNull()
  })

  test('a blocked edit keeps the typed name', () => {
    const h = mountPanel(() => <NamedRangesPanel />, budgetFile(), {}, { applyResult: false })
    typeInto(field(h.el, 'Name for'), 'Rate')
    submit(h.el.querySelector('form'))
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(field(h.el, 'Name for').value).toBe('Rate')
    expect(h.ctx().notify).not.toHaveBeenCalled()
  })

  test('lists names, jumps to them and marks broken ones #REF!', () => {
    const h = mountPanel(() => <NamedRangesPanel />, withNames())
    const go = [...h.el.querySelectorAll<HTMLButtonElement>('button[title="Go to range"]')]
    expect(go.map((b) => b.textContent)).toEqual(['Amounts Budget!B2:B4', 'Lost #REF!'])
    expect(go[1].disabled).toBe(true)
    click(go[0])
    expect(h.ctx().select).toHaveBeenCalledWith({ r0: 1, c0: 1, r1: 3, c1: 1 }, 't0')
  })

  test('edits a name and range, with errors for bad ranges', () => {
    const h = mountPanel(() => <NamedRangesPanel />, withNames())
    click(button(h.el, 'Edit Amounts'))
    const name = field(h.el, /^Name$/)
    const range = field(h.el, /^Range$/)
    expect(name.value).toBe('Amounts')
    expect(range.value).toBe('Budget!B2:B4')
    typeInto(range, '???')
    submit(name.closest('form'))
    expect(h.el.querySelector('[role="alert"]')!.textContent).toContain('Enter a range like')
    expect(h.apply).not.toHaveBeenCalled()

    typeInto(name, ' Totals ')
    typeInto(range, "'My tab'!A1:A2")
    submit(name.closest('form'))
    expect(h.apply).toHaveBeenLastCalledWith(expect.any(Array), 'Edit named range')
    expect(h.file().names[0]).toEqual({
      id: 'n1',
      name: 'Totals',
      tab: 't1',
      range: { r0: 't1r0', c0: 't1c0', r1: 't1r1', c1: 't1c0' },
    })
    // Back to the list.
    expect(h.el.querySelector('[role="alert"]')).toBeNull()
    expect(() => field(h.el, /^Range$/)).toThrow()
  })

  test('editing to a clashing name keeps the form open with the error', () => {
    const h = mountPanel(() => <NamedRangesPanel />, withNames())
    click(button(h.el, 'Edit Lost'))
    expect(field(h.el, /^Range$/).value).toBe('#REF!')
    typeInto(field(h.el, /^Range$/), 'A1')
    typeInto(field(h.el, /^Name$/), 'amounts')
    submit(field(h.el, /^Name$/).closest('form'))
    expect(h.el.querySelector('[role="alert"]')!.textContent).toBe('The name “Amounts” is already used.')
    expect(field(h.el, /^Name$/).value).toBe('amounts')
    click(button(h.el, 'Cancel'))
    expect(() => field(h.el, /^Name$/)).toThrow()
    expect(h.apply).not.toHaveBeenCalled()
  })

  test('a blocked save keeps the edit form open', () => {
    const h = mountPanel(() => <NamedRangesPanel />, withNames(), {}, { applyResult: false })
    click(button(h.el, 'Edit Amounts'))
    submit(field(h.el, /^Name$/).closest('form'))
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(field(h.el, /^Range$/).value).toBe('Budget!B2:B4')
  })

  test('deletes a name', () => {
    const h = mountPanel(() => <NamedRangesPanel />, withNames())
    click(button(h.el, 'Delete Lost'))
    expect(h.apply).toHaveBeenCalledWith([{ t: 'del', p: ['names'], id: 'n2' }], 'Delete named range')
    expect(h.file().names.map((n) => n.name)).toEqual(['Amounts'])
  })

  test('viewers can jump but not edit', () => {
    const h = mountPanel(() => <NamedRangesPanel />, withNames(), { readOnly: true })
    expect(h.el.querySelector('form')).toBeNull()
    expect(h.el.textContent).toContain('View only. You can look')
    expect(h.el.querySelector('[aria-label^="Edit"]')).toBeNull()
    expect(h.el.querySelector('[aria-label^="Delete"]')).toBeNull()
  })
})
