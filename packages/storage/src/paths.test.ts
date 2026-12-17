import { expect, test } from 'vitest'
import { conflictMode, inside, keepBoth, overlaps, parseRoots, segment, segments, under } from './paths'

test('parses named roots', () =>
  expect(parseRoots(' media=/mounts/media/ , storage=/mounts/storage')).toEqual([
    { name: 'media', path: '/mounts/media' },
    { name: 'storage', path: '/mounts/storage' },
  ]))
test.each(['media=relative', 'Media=/m', 'a=/m,a=/n', 'a=/m,b=/m/inner', '=/m', 'a=/'])(
  'rejects root configuration %s',
  (v) => expect(() => parseRoots(v)).toThrow(),
)
test.each(['..', '.', 'a/b', 'a\\b', '.devdrive', '.DevDrive', '\0', 'x'.repeat(181)])(
  'rejects segment %s',
  (n) => expect(() => segment(n)).toThrow(),
)
test('rejects traversal in relative paths', () => {
  expect(() => segments('a/../../etc')).toThrow()
  expect(() => segments('/etc')).toThrow()
  expect(() => under('/mounts/media', 'a/../..')).toThrow()
  expect(under('/mounts/media', 'a/b')).toBe('/mounts/media/a/b')
})
test('containment and overlap', () => {
  expect(inside('/m/a', '/m/a/b')).toBe(true)
  expect(inside('/m/a', '/m/ab')).toBe(false)
  expect(overlaps('/m/a/b', '/m/a')).toBe(true)
  expect(overlaps('/m/a', '/m/b')).toBe(false)
})
test('keep both naming', () => {
  const used = new Set(['report.pdf', 'report (1).pdf', 'notes'])
  expect(keepBoth('report.pdf', (n) => used.has(n))).toBe('report (2).pdf')
  expect(keepBoth('notes', (n) => used.has(n))).toBe('notes (1)')
  expect(keepBoth('.env', (n) => n === '.env')).toBe('.env (1)')
  expect(keepBoth('free.txt', (n) => used.has(n))).toBe('free.txt')
})
test('defaults to keep both', () => {
  expect(conflictMode(undefined)).toBe('keep')
  expect(conflictMode('replace')).toBe('replace')
  expect(conflictMode('overwrite')).toBe('keep')
})
