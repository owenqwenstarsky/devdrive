// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest'
import { AuditPanel } from './Audit'
import { createEngine } from './calc/graph'
import { sheetFrom } from './calc/testkit'
import { single } from './selection'
import { button, cleanup, click, mountPanel } from './panels.test-utils'

afterEach(cleanup)

const dd = (el: HTMLElement) => [...el.querySelectorAll('dd')].map((d) => d.textContent)

describe('AuditPanel', () => {
  test('shows the formula, result, precedents and dependents, each jumping to its cells', () => {
    const file = sheetFrom({ S: { A1: '4', B1: '=A1*2', C1: '=B1+1', D1: '=B1*3' } })
    const h = mountPanel(() => <AuditPanel />, file, { selection: single(0, 1) })
    expect(h.el.querySelector('h3')!.textContent).toBe('Formula audit · B1')
    expect(dd(h.el)).toEqual(['=A1*2', '8'])

    const prec = h.el.querySelector('[aria-label="Precedents"]')!
    expect(prec.textContent).toContain('A1')
    click(prec.querySelector('button'))
    expect(h.ctx().select).toHaveBeenCalledWith({ r0: 0, c0: 0, r1: 0, c1: 0 }, 't0')

    const deps = h.el.querySelector('[aria-label="Dependents"]')!
    const labels = [...deps.querySelectorAll('button')].map((b) => b.textContent)
    expect(labels).toHaveLength(2)
    const d1 = [...deps.querySelectorAll('button')].find((b) => b.textContent!.includes('D1'))!
    expect(d1.disabled).toBe(false)
    click(d1)
    expect(h.ctx().select).toHaveBeenLastCalledWith({ r0: 0, c0: 3, r1: 0, c1: 3 }, 't0')
    expect(h.el.querySelector('[role="note"]')).toBeNull()
  })

  test('a plain value has no formula and no precedents; a blank cell says so', () => {
    const file = sheetFrom({ S: { A1: '42' } })
    const h = mountPanel(() => <AuditPanel />, file, { selection: single(0, 0) })
    expect(dd(h.el)).toEqual(['None (value: 42)', '42'])
    expect(h.el.textContent).toContain('Precedents (cells this formula reads)None')
    expect(h.el.textContent).toContain('Dependents (formulas that read this cell)None')

    h.update({ selection: single(3, 3) })
    expect(dd(h.el)).toEqual(['None', 'Blank'])
    expect(h.el.querySelector('dd .sp-muted')!.textContent).toBe('Blank')
  })

  test('explains errors and shows the reference cycle path', () => {
    const file = sheetFrom({ S: { A1: '=1/0', B1: '=C1', C1: '=B1' } })
    const h = mountPanel(() => <AuditPanel />, file, { selection: single(0, 0) })
    const note = h.el.querySelector('[role="note"]')!
    expect(note.querySelector('strong')!.textContent).toBe('#DIV/0!')
    expect(note.textContent!.length).toBeGreaterThan('#DIV/0! '.length)
    expect(note.textContent).not.toContain('Cycle:')

    h.update({ selection: single(0, 1) })
    const cyc = h.el.querySelector('[role="note"]')!
    expect(cyc.textContent).toContain('#CYCLE!')
    expect(cyc.textContent).toMatch(/Cycle: B1 → C1 → B1|Cycle: C1 → B1 → C1/)
  })

  test('a spilled cell links back to the array formula that fills it', () => {
    const file = sheetFrom({ S: { B2: '=SEQUENCE(3)' } })
    const h = mountPanel(() => <AuditPanel />, file, { selection: single(2, 1) })
    expect(dd(h.el)).toEqual(['None', '2'])
    expect(h.el.textContent).toContain('This cell shows part of an array from')
    click(button(h.el, 'B2'))
    expect(h.ctx().select).toHaveBeenCalledWith({ r0: 1, c0: 1, r1: 1, c1: 1 })
  })

  test('a spill anchor that no longer exists on the tab shows no link', () => {
    const file = sheetFrom({ S: { A1: '1' } })
    const engine = createEngine(file)
    engine.info = () => ({ spilledFrom: { row: 'gone', col: 't0c0' } })
    const h = mountPanel(() => <AuditPanel />, file, { selection: single(0, 0), engine })
    expect(h.el.textContent).not.toContain('This cell shows part of an array')
  })

  test('dependents on unknown tabs or rows are disabled and labelled #REF!', () => {
    const file = sheetFrom({ S: { A1: '1', B1: '=A1' } })
    const engine = createEngine(file)
    engine.dependents = () => [
      { tab: 't0', row: 't0r0', col: 't0c1', label: '' },
      { tab: 'missing', row: 'x', col: 'y', label: '' },
      { tab: 't0', row: 'deleted', col: 't0c1', label: 'S!B9' },
    ]
    const h = mountPanel(() => <AuditPanel />, file, { selection: single(0, 0), engine })
    const btns = [...h.el.querySelectorAll<HTMLButtonElement>('[aria-label="Dependents"] button')]
    expect(btns.map((b) => [b.textContent, b.disabled])).toEqual([
      ['S!B1', false],
      ['#REF!', true],
      ['S!B9', true],
    ])
    click(btns[0])
    expect(h.ctx().select).toHaveBeenCalledWith({ r0: 0, c0: 1, r1: 0, c1: 1 }, 't0')
  })

  test('falls back to the raw cell when the engine throws', () => {
    const file = sheetFrom({ S: { A1: '=SUM(1,2)' } })
    const engine = createEngine(file)
    engine.info = () => {
      throw new Error('engine down')
    }
    const h = mountPanel(() => <AuditPanel />, file, { selection: single(0, 0), engine })
    expect(dd(h.el)).toEqual(['=SUM(1,2)', 'Blank'])
  })

  test('renders nothing when the active cell is outside the tab', () => {
    const file = sheetFrom({ S: { A1: '1' } }, { rows: 5, cols: 5 })
    const h = mountPanel(() => <AuditPanel />, file, { selection: single(50, 0) })
    expect(h.el.innerHTML).toBe('')
  })
})
