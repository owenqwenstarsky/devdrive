import { expect, test } from 'vitest'
import { callback, plan, unique, safeSegment, windowsName } from './planner'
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
test('new local file uploads; nothing on either side is skipped', () => {
  expect(plan(undefined, 'a', undefined)).toBe('upload')
  expect(plan(undefined, undefined, undefined)).toBe('skip')
})
test('first sync downloads remote files and flags differing local copies', () => {
  expect(plan(undefined, undefined, old)).toBe('download')
  expect(plan(undefined, 'x', old)).toBe('conflict')
  expect(plan(undefined, 'a', old)).toBe('record')
})
test.each(['', '.', '..', 'a/b', 'a\\b', 'a:b', 'tab\there', '.GIT', '.gitignore', '.devdrive-state'])(
  'unsafe segment %j is refused',
  (name) => expect(() => safeSegment(name)).toThrow('Unsupported sync path'),
)
test('safe segments pass through unchanged', () => {
  expect(safeSegment('Report v2.docx')).toBe('Report v2.docx')
  expect(() => unique(['a', 'b', 'é'])).not.toThrow()
})
test('valid OAuth callback yields the code', () =>
  expect(callback(new URL('http://127.0.0.1/callback?state=x&code=abc'), 'x')).toBe('abc'))
test('OAuth callback on another path is refused', () =>
  expect(() => callback(new URL('http://127.0.0.1/other?state=x&code=abc'), 'x')).toThrow(
    'Authorization canceled or invalid state',
  ))
test('names Windows can store', () => {
  for (const name of ['a.txt', '.env', 'console.log', 'com10', 'nul-1', 'été (1).txt', "it's & more"])
    expect(windowsName(name), name).toBe(true)
  for (const name of [
    'a?.txt',
    'a:b',
    'a|b',
    'a"b',
    'a\\b',
    'a\tb',
    'end.',
    'end ',
    'CON',
    'nul.txt',
    'Com1.tar.gz',
    'lpt² .txt',
  ])
    expect(windowsName(name), name).toBe(false)
})
