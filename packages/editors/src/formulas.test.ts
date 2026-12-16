import { expect, test } from 'vitest'
import { address, calculator } from './formulas'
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
test('facade: multi-letter addresses and the new engine behind v1 spellings', () => {
  expect(address(25, 0)).toBe('Z1')
  expect(address(26, 9)).toBe('AA10')
  const calc = calculator({
    Z1: '2',
    AA1: '3',
    AB1: '=Z1*AA1',
    A1: '=sum(z1:ab1)',
    A2: '=A1/0',
    A3: '=VLOOKUP(9,{1,2},2,FALSE)',
  })
  expect(calc('AB1')).toBe('6')
  expect(calc('A1')).toBe('11')
  expect(calc('A2')).toBe('#VALUE')
  expect(calc('A3')).toBe('#N/A')
  expect(calc('Z1')).toBe('2')
  expect(calc('Q9')).toBe('')
})
