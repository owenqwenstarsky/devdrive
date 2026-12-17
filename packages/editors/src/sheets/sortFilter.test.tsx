// @vitest-environment jsdom
// Sort panel, column filter menu, slicer chips and filter views, driven through the DOM against an
// in-memory file (see panels.test-utils). Asserts the resulting file state, labels and ctx callbacks.
import { act } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { applyOps } from '../model/ops'
import type { Filter, FilterView, SheetFile } from '../model/v2'
import { toRangeRef } from './addresses'
import type { SheetEngine } from './calc/graph'
import { keyOf, sheetFrom } from './calc/testkit'
import type { SheetContext } from './context'
import {
  budgetFile,
  button,
  cleanup,
  click,
  keyDown,
  mountPanel,
  selectOption,
  submit,
  toggle,
  typeInto,
} from './panels.test-utils'
import { selectRect, single } from './selection'
import {
  commitFilter,
  describeCriteria,
  FilterChips,
  FilterMenu,
  FilterViewsPanel,
  SortPanel,
} from './SortFilter'

afterEach(cleanup)

const A = 't0c0'
const B = 't0c1'
const C = 't0c2'
const tableRange = (f: SheetFile, r1 = 3, c1 = 1) => toRangeRef(f.tabs[0], { r0: 0, c0: 0, r1, c1 })
const colA = (f: SheetFile) => [1, 2, 3].map((r) => f.tabs[0].cells[keyOf(f.tabs[0], 'A' + (r + 1))]?.v)
const colB = (f: SheetFile) => [1, 2, 3].map((r) => f.tabs[0].cells[keyOf(f.tabs[0], 'B' + (r + 1))]?.v)
const withFilter = (f: SheetFile, criteria: Filter['criteria'] = {}, r1 = 3, c1 = 1): SheetFile => {
  f.tabs[0].filter = { range: tableRange(f, r1, c1), criteria }
  return f
}
const selects = (el: ParentNode) => [...el.querySelectorAll<HTMLSelectElement>('select')]
const valueBoxes = (el: ParentNode) => [
  ...el.querySelectorAll<HTMLInputElement>('[aria-label="Values"] input[type=checkbox]'),
]
const valueLabels = (el: ParentNode) =>
  [...el.querySelectorAll('[aria-label="Values"] label')].map((l) => l.textContent)

describe('describeCriteria', () => {
  test('summarises conditions (with as many values as the op takes) and hidden values', () => {
    expect(describeCriteria({ condition: { op: 'eq', values: ['5', 'x'] }, hidden: ['a', 'b'] })).toBe(
      'is equal to 5, 2 hidden',
    )
    expect(describeCriteria({ condition: { op: 'between', values: ['1', '9'] } })).toBe(
      'is between 1 and 9',
    )
    expect(describeCriteria({ condition: { op: 'empty', values: [] } })).toBe('is empty')
    expect(describeCriteria({ hidden: ['x'] })).toBe('1 hidden')
    expect(describeCriteria({ hidden: [] })).toBe('')
    // Unknown ops (future data) fall back to the raw op name without values.
    expect(describeCriteria({ condition: { op: 'Matches' as 'eq', values: ['z'] } })).toBe('matches')
  })
})

describe('commitFilter', () => {
  function ctxFor(file: SheetFile, patch: Partial<SheetContext>): SheetContext {
    return {
      file,
      tab: file.tabs[0],
      user: 'u1',
      readOnly: false,
      localFilter: undefined,
      filterView: null,
      apply: vi.fn(() => true),
      setLocalFilter: vi.fn(),
      ...patch,
    } as unknown as SheetContext
  }
  const next = (f: SheetFile): Filter => ({
    range: tableRange(f),
    criteria: { [A]: { hidden: ['Travel'] } },
    sort: [{ col: B, desc: true }],
  })

  test('a local filter in use stays local even for editors', () => {
    const f = budgetFile()
    const ctx = ctxFor(f, { localFilter: next(f) })
    expect(commitFilter(ctx, undefined, 'Filter')).toBe(true)
    expect(ctx.setLocalFilter).toHaveBeenCalledWith(undefined)
    expect(ctx.apply).not.toHaveBeenCalled()
  })

  test('an owned filter view keeps its range when cleared and takes a new sort', () => {
    const f = budgetFile()
    const view: FilterView = {
      id: 'fv1',
      name: 'Mine',
      owner: 'u1',
      range: tableRange(f, 2),
      criteria: {},
    }
    f.tabs[0].filterViews = [view]
    const ctx = ctxFor(f, { filterView: 'fv1' })
    commitFilter(ctx, next(f), 'Filter')
    const [ops, label] = (ctx.apply as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(label).toBe('Filter')
    expect(ops[0].v).toEqual({
      ...view,
      range: tableRange(f),
      criteria: next(f).criteria,
      sort: next(f).sort,
    })
    commitFilter(ctx, undefined, 'Clear')
    expect((ctx.apply as ReturnType<typeof vi.fn>).mock.calls[1][0][0].v).toEqual({
      ...view,
      criteria: {},
    })
  })

  test('someone else’s or a missing view falls back to the shared filter', () => {
    const f = budgetFile()
    f.tabs[0].filterViews = [
      { id: 'fv1', name: 'Theirs', owner: 'u2', range: tableRange(f), criteria: {} },
    ]
    for (const filterView of ['fv1', 'gone']) {
      const ctx = ctxFor(f, { filterView })
      commitFilter(ctx, next(f), 'Filter')
      const [ops] = (ctx.apply as ReturnType<typeof vi.fn>).mock.calls[0]
      expect(ops[0].p).toEqual(['tabs', 't0', 'filter'])
    }
  })
})

describe('SortPanel', () => {
  test('a single cell expands to its table, detects the header and sorts records by the active column', () => {
    const h = mountPanel(() => <SortPanel />, budgetFile())
    expect(h.el.textContent).toContain('Sorting A1:B4.')
    const header = h.el.querySelector<HTMLInputElement>('input[type=checkbox]')!
    expect(header.checked).toBe(true)
    const [by] = selects(h.el)
    expect([...by.options].map((o) => o.textContent)).toEqual([
      'Column A — Category',
      'Column B — Amount',
    ])
    expect(by.value).toBe('1')
    click(button(h.el, 'Sort'))
    expect(h.apply).toHaveBeenCalledWith(expect.any(Array), 'Sort range')
    expect(colB(h.file())).toEqual(['50', '1200', '3400'])
    expect(colA(h.file())).toEqual(['Travel', 'Travel', 'Hardware'])
    expect(h.ctx().select).toHaveBeenCalledWith({ r0: 0, c0: 0, r1: 3, c1: 1 })
    // Sorting again changes nothing.
    click(button(h.el, 'Sort'))
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(h.ctx().notify).toHaveBeenCalledWith('Already sorted')
  })

  test('multiple keys: descending order, a second key, changing and removing keys', () => {
    const h = mountPanel(() => <SortPanel />, budgetFile())
    selectOption(selects(h.el)[0], '0') // Sort by Category
    click(button(h.el, 'Add another sort column'))
    expect(h.el.querySelectorAll('[aria-label="Sort keys"] li')).toHaveLength(2)
    expect(h.el.textContent).toContain('Then by')
    selectOption(selects(h.el)[2], '1') // Then by Amount
    selectOption(selects(h.el)[3], 'desc')
    click(button(h.el, 'Sort'))
    // Hardware first, then Travel records by Amount descending.
    expect(colA(h.file())).toEqual(['Hardware', 'Travel', 'Travel'])
    expect(colB(h.file())).toEqual(['3400', '1200', '50'])
    // Flip the first key to Z → A and drop the second.
    selectOption(selects(h.el)[1], 'desc')
    click(button(h.el, 'Remove sort key 2'))
    expect(h.el.querySelector('[aria-label^="Remove sort key"]')).toBeNull()
    click(button(h.el, 'Sort'))
    expect(colA(h.file())).toEqual(['Travel', 'Travel', 'Hardware'])
  })

  test('turning the header off names columns by letter and sorts the header row too', () => {
    const h = mountPanel(() => <SortPanel />, budgetFile(), { selection: single(1, 0) })
    toggle(h.el.querySelector<HTMLInputElement>('input[type=checkbox]')!)
    expect([...selects(h.el)[0].options].map((o) => o.textContent)).toEqual(['Column A', 'Column B'])
    click(button(h.el, 'Sort'))
    const a1 = h.file().tabs[0].cells[keyOf(h.file().tabs[0], 'A1')].v
    expect(a1).toBe('Category')
    expect(colA(h.file())).toEqual(['Hardware', 'Travel', 'Travel'])
  })

  test('a single selected column inside a table warns and can sort just that column', () => {
    const f = budgetFile()
    const h = mountPanel(() => <SortPanel />, f, { selection: single(1, 1) })
    // Keys start on column B; then the selection narrows to column A.
    h.update({ selection: selectRect({ r0: 0, c0: 0, r1: 3, c1: 0 }) })
    const warn = h.el.querySelector('[role=alert]')!
    expect(warn.textContent).toContain('Expand selection to A1:B4 (recommended)')
    expect(h.el.textContent).toContain('Sorting A1:B4.')
    const [expand, only] = [...warn.querySelectorAll<HTMLInputElement>('input[type=radio]')]
    expect(expand.checked).toBe(true)
    toggle(only)
    expect(h.el.textContent).toContain('Sorting A1:A4.')
    // The B key is outside A1:A4, so it snaps to column A.
    expect(selects(h.el)[0].value).toBe('0')
    click(button(h.el, 'Sort'))
    expect(colA(h.file())).toEqual(['Hardware', 'Travel', 'Travel'])
    // Amounts stayed put: records were deliberately split.
    expect(colB(h.file())).toEqual(['1200', '3400', '50'])
    toggle(expand)
    expect(h.el.textContent).toContain('Sorting A1:B4.')
  })

  test('selections outside the data, empty tabs and up to 20 keys', () => {
    const empty = sheetFrom({ Blank: {} }, { rows: 5, cols: 3 })
    const h = mountPanel(() => <SortPanel />, empty, { selection: single(2, 2) })
    expect(h.el.textContent).toContain('Sorting C3.')
    expect(h.el.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false)
    click(button(h.el, 'Sort'))
    expect(h.ctx().notify).toHaveBeenCalledWith('Already sorted')
    const add = button(h.el, 'Add another sort column')
    for (let i = 0; i < 19; i++) click(add)
    expect(h.el.querySelectorAll('[aria-label="Sort keys"] li')).toHaveLength(20)
    expect(add.disabled).toBe(true)

    // A range selection outside the used area keeps the selection as is.
    const other = mountPanel(() => <SortPanel />, budgetFile(), {
      selection: selectRect({ r0: 6, c0: 3, r1: 8, c1: 4 }),
    })
    expect(other.el.textContent).toContain('Sorting D7:E9.')
  })

  test('a blocked sort does not move the selection; viewers cannot sort', () => {
    const h = mountPanel(() => <SortPanel />, budgetFile(), {}, { applyResult: false })
    click(button(h.el, 'Sort'))
    expect(h.apply).toHaveBeenCalled()
    expect(h.ctx().select).not.toHaveBeenCalled()

    const v = mountPanel(() => <SortPanel />, budgetFile(), { readOnly: true, readOnlyReason: 'Locked' })
    expect(v.el.querySelector('[role=note]')!.textContent).toContain('Locked.')
    expect(button(v.el, 'Sort').disabled).toBe(true)
  })

  test('an engine failure while sizing the region falls back to the selection without a header', () => {
    const f = budgetFile()
    const h = mountPanel(() => <SortPanel />, f)
    const broken: SheetEngine = {
      ...h.ctx().engine,
      generation: 99,
      valueAt: () => {
        throw new Error('engine down')
      },
    }
    h.update({ engine: broken, selection: single(1, 1) })
    expect(h.el.textContent).toContain('Sorting B2.')
    expect(h.el.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false)
    // A range selection whose header check fails is treated as headerless.
    h.update({ selection: selectRect({ r0: 0, c0: 0, r1: 3, c1: 1 }) })
    expect(h.el.textContent).toContain('Sorting A1:B4.')
    expect(h.el.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false)

    // Creating a filter from a single cell falls back to that cell.
    const v = mountPanel(() => <FilterViewsPanel />, budgetFile())
    v.update({ engine: broken })
    click(button(v.el, 'Create a filter'))
    expect(v.file().tabs[0].filter!.range).toEqual(toRangeRef(f.tabs[0], { r0: 1, c0: 1, r1: 1, c1: 1 }))
  })
})

describe('FilterMenu', () => {
  test('without a filter it explains how to create one', () => {
    const onClose = vi.fn()
    const h = mountPanel(() => <FilterMenu col={0} onClose={onClose} />, budgetFile())
    expect(h.el.textContent).toContain('No filter on this tab.')
    click(button(h.el, 'Close'))
    expect(onClose).toHaveBeenCalled()
    // A filter whose range no longer resolves behaves the same.
    const f = budgetFile()
    const g = mountPanel(() => <FilterMenu col={0} onClose={onClose} />, f, {
      activeFilter: { range: { r0: 'gone', c0: A, r1: 't0r3', c1: B }, criteria: {} },
    })
    expect(g.el.textContent).toContain('No filter on this tab.')
  })

  test('hide values and add a two-value condition for the shared filter', () => {
    const f = withFilter(budgetFile())
    const onClose = vi.fn()
    const h = mountPanel(() => <FilterMenu col={0} onClose={onClose} />, f, {
      activeFilter: f.tabs[0].filter,
    })
    expect(h.el.querySelector('[role=dialog]')!.getAttribute('aria-label')).toBe(
      'Filter Column A — Category',
    )
    expect(valueLabels(h.el)).toEqual(['Hardware1', 'Travel2'])
    // Search narrows the list (case-insensitive); no match shows a hint.
    const search = h.el.querySelector<HTMLInputElement>('input[placeholder="Search values"]')!
    typeInto(search, 'TRA')
    expect(valueLabels(h.el)).toEqual(['Travel2'])
    typeInto(search, 'zzz')
    expect(h.el.textContent).toContain('No matching values')
    typeInto(search, '')
    toggle(valueBoxes(h.el)[1])
    expect(valueBoxes(h.el)[1].checked).toBe(false)
    const cond = selects(h.el)[0]
    selectOption(cond, 'between')
    const inputs = [...h.el.querySelectorAll<HTMLLabelElement>('label.sp-field')].filter((l) =>
      ['Value', 'And'].includes(l.querySelector('span')!.textContent!),
    )
    expect(inputs.map((l) => l.querySelector('span')!.textContent)).toEqual(['Value', 'And'])
    typeInto(inputs[0].querySelector('input')!, '10')
    typeInto(inputs[1].querySelector('input')!, '2000')
    click(button(h.el, 'Apply'))
    expect(h.apply).toHaveBeenCalledWith(expect.any(Array), 'Filter')
    expect(h.file().tabs[0].filter!.criteria[A]).toEqual({
      hidden: ['Travel'],
      condition: { op: 'between', values: ['10', '2000'] },
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('starts from existing criteria; Select all + no condition removes the column’s criteria', () => {
    const f = withFilter(budgetFile(), {
      [A]: { hidden: ['Hardware'], condition: { op: 'contains', values: ['a'] } },
      [B]: { hidden: ['50'] },
    })
    const onClose = vi.fn()
    const h = mountPanel(() => <FilterMenu col={0} onClose={onClose} />, f, {
      activeFilter: f.tabs[0].filter,
    })
    expect(valueBoxes(h.el).map((b) => b.checked)).toEqual([false, true])
    expect(selects(h.el)[0].value).toBe('contains')
    expect(h.el.querySelector<HTMLInputElement>('label.sp-field input:not([placeholder])')!.value).toBe(
      'a',
    )
    click(button(h.el, 'Clear'))
    expect(valueBoxes(h.el).every((b) => !b.checked)).toBe(true)
    click(button(h.el, 'Select all'))
    expect(valueBoxes(h.el).every((b) => b.checked)).toBe(true)
    selectOption(selects(h.el)[0], '')
    click(button(h.el, 'Apply'))
    expect(h.file().tabs[0].filter!.criteria).toEqual({ [B]: { hidden: ['50'] } })
  })

  test('zero-value conditions, blanks and a blocked apply that keeps the menu open', () => {
    const f = budgetFile()
    // A fifth record with a blank category.
    f.tabs[0].cells[keyOf(f.tabs[0], 'B5')] = { v: '7' }
    withFilter(f, {}, 4)
    const onClose = vi.fn()
    const h = mountPanel(
      () => <FilterMenu col={0} onClose={onClose} />,
      f,
      { activeFilter: f.tabs[0].filter },
      { applyResult: false },
    )
    // Blanks sort last and get a readable label.
    expect(valueLabels(h.el)).toEqual(['Hardware1', 'Travel2', '(Blanks)1'])
    selectOption(selects(h.el)[0], 'notEmpty')
    expect(h.el.querySelectorAll('label.sp-field input:not([placeholder])')).toHaveLength(0)
    click(button(h.el, 'Apply'))
    // The attempted edit carries the condition, but the menu stays open because it was blocked.
    expect(applyOps(f, h.apply.mock.calls[0][0]).root.tabs[0].filter!.criteria[A]).toEqual({
      condition: { op: 'notEmpty', values: [] },
    })
    expect(onClose).not.toHaveBeenCalled()
  })

  test('sort buttons sort the filter range by this column and close', () => {
    const f = withFilter(budgetFile())
    const onClose = vi.fn()
    const h = mountPanel(() => <FilterMenu col={1} onClose={onClose} />, f, {
      activeFilter: f.tabs[0].filter,
    })
    click(button(h.el, 'Sort Z → A'))
    expect(colB(h.file())).toEqual(['3400', '1200', '50'])
    expect(onClose).toHaveBeenCalledTimes(1)
    click(button(h.el, 'Sort A → Z'))
    expect(colB(h.file())).toEqual(['50', '1200', '3400'])
    // Already sorted: nothing applied, still closes.
    click(button(h.el, 'Sort A → Z'))
    expect(h.apply).toHaveBeenCalledTimes(2)
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  test('Escape closes; other keys do not; Cancel closes', () => {
    const f = withFilter(budgetFile())
    const onClose = vi.fn()
    const h = mountPanel(() => <FilterMenu col={0} onClose={onClose} />, f, {
      activeFilter: f.tabs[0].filter,
    })
    const dialog = h.el.querySelector('[role=dialog]')!
    keyDown(dialog, 'Enter')
    expect(onClose).not.toHaveBeenCalled()
    keyDown(dialog, 'Escape')
    expect(onClose).toHaveBeenCalledTimes(1)
    click(button(h.el, 'Cancel'))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  test('viewers see a temporary-filter note and sorting is disabled with a reason', () => {
    const f = withFilter(budgetFile())
    const h = mountPanel(() => <FilterMenu col={0} onClose={() => {}} />, f, {
      readOnly: true,
      activeFilter: f.tabs[0].filter,
    })
    expect(h.el.textContent).toContain('Your filter is temporary and only visible to you.')
    const sort = button(h.el, 'Sort A → Z')
    expect(sort.disabled).toBe(true)
    expect(sort.title).toContain('Sorting changes the data')
    expect(button(h.el, 'Sort A → Z').title).not.toBe('')
  })
})

describe('FilterChips', () => {
  test('renders nothing without a filter, without active criteria, or for unknown columns', () => {
    expect(mountPanel(() => <FilterChips />, budgetFile()).el.innerHTML).toBe('')
    const f = withFilter(budgetFile(), { [A]: { hidden: [] }, gone: { hidden: ['x'] } })
    expect(mountPanel(() => <FilterChips />, f, { activeFilter: f.tabs[0].filter }).el.innerHTML).toBe(
      '',
    )
    const g = budgetFile()
    expect(
      mountPanel(() => <FilterChips />, g, {
        activeFilter: {
          range: { r0: 'gone', c0: A, r1: 't0r3', c1: B },
          criteria: { [A]: { hidden: ['x'] } },
        },
      }).el.innerHTML,
    ).toBe('')
  })

  test('one chip per filtered column in column order; open, close and clear', () => {
    const f = withFilter(
      budgetFile(),
      { [C]: { condition: { op: 'notEmpty', values: [] } }, [A]: { hidden: ['Travel'] } },
      3,
      2,
    )
    const h = mountPanel(() => <FilterChips />, f, { activeFilter: f.tabs[0].filter })
    const chips = [...h.el.querySelectorAll('.sp-chip-label')]
    expect(chips.map((c) => c.textContent)).toEqual(['Category 1 hidden', 'Column C is not empty'])
    // Open the Category menu, then toggle it shut.
    click(chips[0])
    expect(chips[0].getAttribute('aria-expanded')).toBe('true')
    expect(h.el.querySelector('.sp-popover [role=dialog]')).toBeTruthy()
    click(chips[0])
    expect(h.el.querySelector('.sp-popover')).toBeNull()
    // Open again and close from inside the menu.
    click(chips[0])
    click(button(h.el.querySelector('.sp-popover')!, 'Cancel'))
    expect(h.el.querySelector('.sp-popover')).toBeNull()
    // Clearing the open chip closes its menu and removes its criteria.
    click(chips[1])
    click(button(h.el, 'Clear filter on Column C'))
    expect(h.apply).toHaveBeenCalledWith(expect.any(Array), 'Clear filter')
    expect(h.file().tabs[0].filter!.criteria).toEqual({ [A]: { hidden: ['Travel'] } })
    expect(h.el.querySelector('.sp-popover')).toBeNull()
    // Clearing a closed chip leaves any open one alone.
    click(chips[0])
    expect(h.el.querySelector('.sp-popover')).toBeTruthy()
    click(button(h.el, 'Clear filter on Column C'))
    expect(h.el.querySelector('.sp-popover')).toBeTruthy()
  })
})

describe('FilterViewsPanel', () => {
  test('an editor creates, applies and removes the shared filter', () => {
    const h = mountPanel(() => <FilterViewsPanel />, budgetFile())
    expect(h.el.textContent).toContain('No shared filter.')
    expect(h.el.textContent).toContain('No filter views yet.')
    click(button(h.el, 'Create a filter'))
    expect(h.apply).toHaveBeenCalledWith(expect.any(Array), 'Create filter')
    expect(h.file().tabs[0].filter).toEqual({ range: tableRange(h.file()), criteria: {} })
    expect(h.ctx().setFilterView).toHaveBeenCalledWith(null)
    // Once there is a shared filter it is listed (and applied) and there is no create button.
    expect(button(h.el, /A1:B4 \(applied\)/)).toBeTruthy()
    expect(h.el.textContent).not.toContain('Create a filter')
    click(button(h.el, /A1:B4/))
    expect(h.ctx().setFilterView).toHaveBeenCalledTimes(2)
    click(button(h.el, 'Remove'))
    expect(h.file().tabs[0].filter).toBeUndefined()
  })

  test('a range selection becomes the filter range as selected (clamped to the data)', () => {
    const h = mountPanel(() => <FilterViewsPanel />, budgetFile(), {
      selection: selectRect({ r0: 0, c0: 0, r1: 10, c1: 0 }),
    })
    click(button(h.el, 'Create a filter'))
    expect(h.file().tabs[0].filter!.range).toEqual(tableRange(h.file(), 3, 0))
  })

  test('a blocked create leaves the applied view alone', () => {
    const h = mountPanel(() => <FilterViewsPanel />, budgetFile(), {}, { applyResult: false })
    click(button(h.el, 'Create a filter'))
    expect(h.ctx().setFilterView).not.toHaveBeenCalled()
  })

  test('viewers create a temporary local filter, and can clear it', () => {
    const f = withFilter(budgetFile())
    const h = mountPanel(() => <FilterViewsPanel />, f, { readOnly: true })
    expect(h.el.querySelector('[role=note]')!.textContent).toBe(
      'View only. Filters you apply are temporary and visible only to you.',
    )
    // Viewers can still create their own filter even though a shared one exists; there is no Remove.
    expect(h.el.textContent).not.toContain('Remove')
    expect(h.el.textContent).not.toContain('New filter view')
    click(button(h.el, 'Create a filter'))
    expect(h.apply).not.toHaveBeenCalled()
    expect(h.ctx().setLocalFilter).toHaveBeenCalledWith({ range: tableRange(f), criteria: {} })

    const local = { range: tableRange(f), criteria: {} }
    h.update({ localFilter: local, readOnlyReason: 'Comment only' })
    expect(h.el.querySelector('[role=note]')!.textContent).toContain('Comment only.')
    expect(h.el.textContent).not.toContain('Create a filter')
    expect(button(h.el, 'A1:B4').textContent).toBe('A1:B4')
    click(button(h.el, 'Clear my temporary filter'))
    expect(h.ctx().setLocalFilter).toHaveBeenLastCalledWith(undefined)
  })

  test('saves filter views with unique names and lists only mine', () => {
    const f = budgetFile()
    const range = tableRange(f)
    f.tabs[0].filterViews = [
      { id: 'fv1', name: 'Filter view 2', owner: 'u1', range, criteria: {} },
      { id: 'fv2', name: 'Theirs', owner: 'u2', range, criteria: {} },
      { id: 'fv3', name: 'Broken', owner: 'u1', range: { ...range, r0: 'gone' }, criteria: {} },
    ]
    const active: Filter = { range, criteria: { [A]: { hidden: ['Travel'] } } }
    const h = mountPanel(() => <FilterViewsPanel />, f, { activeFilter: active })
    const list = h.el.querySelector('[aria-label="My filter views"]')!
    expect(
      [...list.querySelectorAll('li')].map((li) => li.querySelector('button')!.textContent),
    ).toEqual(['Filter view 2 A1:B4', 'Broken #REF!'])
    click(button(h.el, 'Save current filter as a view'))
    expect(h.apply).toHaveBeenCalledWith(expect.any(Array), 'Save filter view')
    const saved = h.file().tabs[0].filterViews.at(-1)!
    // Two of mine exist and "Filter view 2" is taken, so 3 is used, which collides with nothing.
    expect(saved).toMatchObject({ name: 'Filter view 3', owner: 'u1', criteria: active.criteria, range })
    expect(h.ctx().setLocalFilter).toHaveBeenCalledWith(undefined)
    expect(h.ctx().setFilterView).toHaveBeenCalledWith(saved.id)
  })

  test('a new view from scratch uses the data region; a blocked save changes nothing', () => {
    const h = mountPanel(() => <FilterViewsPanel />, budgetFile())
    click(button(h.el, 'New filter view'))
    expect(h.file().tabs[0].filterViews[0]).toMatchObject({
      name: 'Filter view 1',
      range: tableRange(h.file()),
      criteria: {},
    })
    const blocked = mountPanel(() => <FilterViewsPanel />, budgetFile(), {}, { applyResult: false })
    click(button(blocked.el, 'New filter view'))
    expect(blocked.ctx().setFilterView).not.toHaveBeenCalled()
    expect(blocked.ctx().setLocalFilter).not.toHaveBeenCalled()
  })

  test('apply/unapply, rename and delete a view', () => {
    const f = budgetFile()
    const range = tableRange(f)
    f.tabs[0].filterViews = [
      { id: 'fv1', name: 'Q1', owner: 'u1', range, criteria: {} },
      { id: 'fv2', name: 'Q2', owner: 'u1', range, criteria: {} },
    ]
    const h = mountPanel(() => <FilterViewsPanel />, f, { filterView: 'fv1' })
    const q1 = button(h.el, 'Q1 A1:B4')
    expect(q1.getAttribute('aria-pressed')).toBe('true')
    expect(q1.closest('li')!.getAttribute('data-active')).toBe('true')
    click(q1)
    expect(h.ctx().setFilterView).toHaveBeenLastCalledWith(null)
    click(button(h.el, 'Q2 A1:B4'))
    expect(h.ctx().setFilterView).toHaveBeenLastCalledWith('fv2')

    // Rename trims the new name.
    click(button(h.el, 'Rename Q2'))
    const input = h.el.querySelector<HTMLInputElement>('input')!
    expect(input.value).toBe('Q2')
    expect(document.activeElement).toBe(input)
    typeInto(input, '  Second quarter  ')
    submit(input.closest('form'))
    expect(h.apply).toHaveBeenLastCalledWith(expect.any(Array), 'Rename filter view')
    expect(h.file().tabs[0].filterViews[1].name).toBe('Second quarter')
    expect(h.el.querySelector('form')).toBeNull()
    // A blank name just closes the form.
    click(button(h.el, 'Rename Q1'))
    typeInto(h.el.querySelector<HTMLInputElement>('form input')!, '   ')
    act(() => button(h.el, 'Save').click())
    expect(h.apply).toHaveBeenCalledTimes(1)
    expect(h.el.querySelector('form')).toBeNull()

    // Deleting a view that is not applied keeps the current view.
    click(button(h.el, 'Delete Second quarter'))
    expect(h.file().tabs[0].filterViews.map((v) => v.id)).toEqual(['fv1'])
    expect(h.ctx().setFilterView).toHaveBeenCalledTimes(2)
    // Deleting the applied view returns to the shared filter.
    click(button(h.el, 'Delete Q1'))
    expect(h.file().tabs[0].filterViews).toEqual([])
    expect(h.ctx().setFilterView).toHaveBeenLastCalledWith(null)
    expect(h.ctx().setFilterView).toHaveBeenCalledTimes(3)
  })

  test('a blocked delete of the applied view keeps it applied', () => {
    const f = budgetFile()
    f.tabs[0].filterViews = [{ id: 'fv1', name: 'Q1', owner: 'u1', range: tableRange(f), criteria: {} }]
    const h = mountPanel(() => <FilterViewsPanel />, f, { filterView: 'fv1' }, { applyResult: false })
    click(button(h.el, 'Delete Q1'))
    expect(h.ctx().setFilterView).not.toHaveBeenCalled()
  })
})
