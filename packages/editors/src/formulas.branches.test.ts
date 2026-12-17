// The legacy calculator ignores keys it cannot place and inputs it does not need to evaluate.
import { expect, test } from 'vitest'
import { calculator } from './formulas'

test('unplaceable, absolute and empty keys are not part of the grid', () => {
  const calc = calculator({ A1: '2', $B$1: '5', C1: '', 'not a cell': '=1', D1: '=A1*3' })
  expect(calc('D1')).toBe('6')
  expect(calc('A1')).toBe('2')
  expect(calc('C1')).toBe('')
  expect(calc('Z9')).toBe('')
  // A formula stored under a key that is not an address has no value.
  expect(calc('not a cell')).toBe('')
})
