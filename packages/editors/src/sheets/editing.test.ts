// The shared edit draft beyond grid.test.ts: re-picking a reference typed before the caret, highlights
// for references the file cannot resolve, completion edge cases and resilience when the formula
// scanner rejects a draft.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { rect } from './addresses'
import * as references from './calc/references'
import { sheetFrom } from './calc/testkit'
import {
  applyCompletion,
  argumentHint,
  beginEdit,
  completionsFor,
  pickReference,
  picking,
  referenceHighlights,
  referenceText,
  typed,
} from './editing'

vi.mock('./calc/references', async (orig) => {
  const real = await orig<typeof import('./calc/references')>()
  return {
    ...real,
    formulaRefs: vi.fn(real.formulaRefs),
    wordAtCaret: vi.fn(real.wordAtCaret),
    callAtCaret: vi.fn(real.callAtCaret),
  }
})

const file = sheetFrom({ Budget: {}, Other: {} }, { rows: 20, cols: 10 })
file.names = [
  { id: 'n1', name: 'Rates', tab: 't1', range: { r0: 't1r0', c0: 't1c0', r1: 't1r1', c1: 't1c0' } },
  { id: 'n2', name: 'Orphan', tab: 'gone', range: { r0: 'x', c0: 'x', r1: 'x', c1: 'x' } },
  { id: 'n3', name: 'Broken', tab: 't0', range: { r0: 'x', c0: 'x', r1: 'x', c1: 'x' } },
]
const enter = (draft: string, caret = draft.length) => ({
  ...beginEdit('t0', 5, 5, '', { initial: draft, mode: 'enter' }),
  caret,
  caretEnd: caret,
})

afterEach(() => vi.clearAllMocks())

describe('picking', () => {
  test('a bare "=" picks; a caret just after the last picked reference keeps picking', () => {
    expect(picking(null)).toBe(false)
    expect(picking(enter('='))).toBe(true)
    const e = pickReference(file, enter('=1+'), 't0', { r: 0, c: 0 }, { r: 0, c: 0 })
    expect(e.draft).toBe('=1+A1')
    expect(picking(e)).toBe(true)
    expect(picking({ ...e, caret: 2, caretEnd: 2 })).toBe(false)
  })

  test('picking right after a typed reference replaces it', () => {
    const e = pickReference(file, enter('=A1+B2'), 't0', { r: 3, c: 2 }, { r: 3, c: 2 })
    expect(e.draft).toBe('=A1+C4')
    expect(e.pick).toMatchObject({ start: 4, end: 6 })
    // With a selection instead of a caret, the selection is replaced.
    const sel = { ...enter('=A1+B2'), caret: 1, caretEnd: 3 }
    expect(pickReference(file, sel, 't0', { r: 0, c: 1 }, { r: 0, c: 1 }).draft).toBe('=B1+B2')
  })

  test('reference text is sheet-qualified on other tabs', () => {
    expect(referenceText(file, 't0', 't1', rect(0, 0, 1, 1))).toBe('Other!A1:B2')
    expect(referenceText(file, 't0', 'missing', rect(0, 0))).toBe("''!A1")
  })

  test('typing ends the pick gesture', () => {
    const e = pickReference(file, enter('=SUM('), 't0', { r: 0, c: 0 }, { r: 0, c: 0 })
    expect(typed(e, '=SUM(A1)', 8).pick).toBeUndefined()
  })
})

describe('reference highlights', () => {
  const bounds = { rows: 20, cols: 10 }

  test('references to other tabs, unknown sheets and unresolvable names are left out', () => {
    expect(referenceHighlights(file, null, 't0', bounds)).toEqual([])
    expect(referenceHighlights(file, enter('plain'), 't0', bounds)).toEqual([])
    const e = enter('=A1+Nope!B2+Rates+Orphan+Broken+Missing+Other!C3')
    expect(referenceHighlights(file, e, 't0', bounds).map((x) => x.rect)).toEqual([rect(0, 0)])
    const onOther = referenceHighlights(file, e, 't1', bounds)
    expect(onOther.map((x) => x.rect)).toEqual([rect(0, 0, 1, 0), rect(2, 2)])
  })

  test('a draft the scanner rejects has no highlights', () => {
    vi.mocked(references.formulaRefs).mockImplementationOnce(() => {
      throw new Error('bad')
    })
    expect(referenceHighlights(file, enter('=A1'), 't0', bounds)).toEqual([])
  })
})

describe('completions', () => {
  test('nothing while selecting text, after numbers or for a name typed in full', () => {
    expect(completionsFor(file, null)).toBeNull()
    expect(completionsFor(file, { ...enter('=SU'), caret: 1 })).toBeNull()
    expect(completionsFor(file, enter('=1'))).toBeNull()
    expect(completionsFor(file, enter('=SUM(1, '))).toBeNull()
    expect(completionsFor(file, enter('=Rates'))).toBeNull()
    expect(completionsFor(file, enter('=zzzz'))).toBeNull()
    const named = completionsFor(file, enter('=Rat'))!
    expect(named.items.map((x) => x.label)).toContain('Rates')
  })

  test('a draft the scanner rejects has no completions or hint', () => {
    vi.mocked(references.wordAtCaret).mockImplementationOnce(() => {
      throw new Error('bad')
    })
    expect(completionsFor(file, enter('=SU'))).toBeNull()
    vi.mocked(references.callAtCaret).mockImplementationOnce(() => {
      throw new Error('bad')
    })
    expect(argumentHint(enter('=SUM('))).toBeNull()
  })

  test('accepting a function before an existing parenthesis does not add another', () => {
    const e = { ...enter('=SU(A1)'), caret: 3, caretEnd: 3 }
    const c = completionsFor(file, e)!
    const sum = c.items.find((x) => x.label === 'SUM')!
    const done = applyCompletion(e, sum, c)
    expect(done.draft).toBe('=SUM(A1)')
    expect(done.caret).toBe(5)
    // Names insert as typed.
    const n = completionsFor(file, enter('=Rat'))!
    expect(
      applyCompletion(
        enter('=Rat'),
        n.items.find((x) => x.kind === 'name')!,
        n,
      ).draft,
    ).toBe('=Rates')
  })

  test('argument hints only for known functions', () => {
    expect(argumentHint(null)).toBeNull()
    expect(argumentHint(enter('text'))).toBeNull()
    expect(argumentHint(enter('=1+2'))).toBeNull()
    expect(argumentHint(enter('=NOTAFUNCTION(1,'))).toBeNull()
    expect(argumentHint(enter('=ROUND(1,'))).toMatchObject({ argIndex: 1 })
  })
})
