import { expect, test } from 'vitest'
import { callback, plan, unique, safeSegment } from './planner'
const old = { id: 'abc', digest: 'a', head: 1 },
  updated = { ...old, digest: 'b', head: 2 }
test('replayed change', () => expect(plan(old, 'a', old)).toBe('record'))
test('remote change', () => expect(plan(old, 'a', updated)).toBe('download'))
test('dirty local edit', () => expect(plan(old, 'x', old)).toBe('upload'))
test('concurrent edits', () => expect(plan(old, 'x', updated)).toBe('conflict'))
test('changed identity', () => expect(plan(old, 'a', { ...updated, id: 'xyz' })).toBe('conflict'))
test('permission removed', () => expect(plan(old, 'a', undefined)).toBe('hold'))
test('local deletion', () => expect(plan(old, undefined, old)).toBe('hold'))
test('case collision', () => expect(() => unique(['Project', 'project'])).toThrow())
test('unicode normalization', () => expect(() => unique(['é', 'e\u0301'])).toThrow())
test('skip git data', () => expect(() => safeSegment('.git')).toThrow())
test('OAuth state mismatch', () =>
  expect(() => callback(new URL('http://127.0.0.1/callback?state=bad&code=x'), 'expected')).toThrow())
test('canceled OAuth', () =>
  expect(() => callback(new URL('http://127.0.0.1/callback?state=x&error=denied'), 'x')).toThrow())
