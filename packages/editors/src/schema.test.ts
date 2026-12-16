import { test, expect } from 'vitest'
import { documentContent, reorder } from './schema'
const fixture = {
  version: 1,
  kind: 'slides',
  sheets: [{ name: 'sheet', cells: {}, bold: [], chart: false }],
  slides: [{ nodes: [], notes: 'abc', bg: '#abcdef', fade: false }],
}
test('round trip scene', () =>
  expect(documentContent(JSON.stringify(fixture), 'slides')).toEqual(fixture))
test('reject other editor', () =>
  expect(() => documentContent(JSON.stringify(fixture), 'doc')).toThrow())
test('reject future schemas', () =>
  expect(() => documentContent(JSON.stringify({ ...fixture, version: 2 }), 'slides')).toThrow())
test('slide order is immutable for undo', () => {
  const before = ['a', 'b', 'c']
  expect(reorder(before, 2, 0)).toEqual(['c', 'a', 'b'])
  expect(before[0]).toBe('a')
})
