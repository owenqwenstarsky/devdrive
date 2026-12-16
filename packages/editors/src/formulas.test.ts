import { expect, test } from 'vitest'
import { calculator } from './formulas'
test.each([
  ['SUM(A1:A3)', '6'],
  ['AVERAGE(A1:A3)', '2'],
  ['MAX(A1:A3)', '3'],
  ['MIN(A1:A3)', '1'],
  ['COUNT(A1:A3)', '3'],
  ['(A1+2)*A3', '9'],
  ['1+2*3', '7'],
  ['1/0', '#VALUE'],
  ['B1', '#CYCLE'],
  ['process.exit()', '#ERROR'],
])('evaluate %s', (formula, result) =>
  expect(calculator({ A1: '1', A2: '2', A3: '3', B1: '=' + formula })('B1')).toBe(result),
)
test('recalculate when dependencies change', () => {
  const a = { A1: '=B1+1', B1: '=C1', C1: '4' }
  expect(calculator(a)('A1')).toBe('5')
  expect(calculator({ ...a, C1: '5' })('A1')).toBe('6')
})
