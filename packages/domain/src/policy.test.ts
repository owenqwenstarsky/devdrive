import { describe, test, expect } from 'vitest'
import {
  access,
  archiveSafe,
  chain,
  fresh,
  name,
  nextOffset,
  page,
  reserve,
  type NodeInfo,
} from './policy'
import { branch, reviewed } from './git'
const folder: NodeInfo = {
  id: 'root',
  owner: 'a',
  parent: null,
  trashed: null,
  grants: [{ user: 'b', edit: false }],
}
const child = { ...folder, id: 'child', parent: 'root', grants: [] }
const rows = new Map<string, NodeInfo>([
  ['root', folder],
  ['child', child],
])
describe('permissions', () => {
  test('inherited read does not allow edit', () => expect(access(chain(rows, 'child'), 'b')).toBe(1))
  test('ancestor removal revokes child', () =>
    expect(access([child, { ...folder, grants: [] }], 'b')).toBe(0))
  test('administrators have no implicit access', () => expect(access([child, folder], 'admin')).toBe(0))
  test('owner can recover trash', () =>
    expect(access([{ ...folder, trashed: true }], 'a', true)).toBe(3))
  test('trash overrides inherited grants', () =>
    expect(access([child, { ...folder, trashed: true }], 'b', true)).toBe(0))
  test('cycles rejected', () =>
    expect(() => chain(new Map([['child', { ...child, parent: 'child' }]]), 'child')).toThrow())
  test('missing parent rejected', () =>
    expect(() => chain(new Map([['child', child]]), 'child')).toThrow())
})
test.each(['.', '..', '/bad', 'bad\\name', '\0'])('reject %s', (n) => expect(() => name(n)).toThrow())
test.each(['../file', 'a/../../x', 'C:\\a', '/etc'])('archive guard %s', (n) =>
  expect(archiveSafe(n)).toBe(false),
)
test('bounded pages', () =>
  expect(page([folder, child], 'root', 1)).toEqual({ items: [child], next: null }))
test('stale revision', () => expect(() => fresh(2, 3)).toThrow())
test('quota includes reservations', () => {
  reserve(50n, 50n, 100n)
  expect(() => reserve(100n, 1n, 100n)).toThrow()
})
test('resume only at committed offset', () => {
  expect(nextOffset(10, 10, 2, 12)).toBe(12)
  expect(() => nextOffset(12, 10, 2, 12)).toThrow()
})
test('chunks bounded', () => expect(() => nextOffset(0, 0, 4194305, 4194305)).toThrow())
test.each(['../foo', '-f', 'a\nb', 'name.lock', 'two words'])('invalid branch %s', (n) =>
  expect(() => branch(n)).toThrow(),
)
test('both reviewed heads must match', () => {
  reviewed('a', 'b', 'a', 'b')
  expect(() => reviewed('a', 'b', 'a', 'c')).toThrow()
  expect(() => reviewed('a', 'b', 'd', 'b')).toThrow()
})
