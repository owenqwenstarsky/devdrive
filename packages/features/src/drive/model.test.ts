import { test, expect } from 'vitest'
import { trail, filter, link, select } from './model'
const x = {
  name: 'readme',
  kind: 'file',
  owner: 'me',
  star: false,
  trashed: null,
  updated: '2026',
  head: 1,
  id: '1',
  parent: null,
  level: 3,
  tags: ['foo'],
  size: 13,
}
const repo = { ...x, id: '2', name: 'app', kind: 'repo', parent: '1', star: true }
test('breadcrumb', () => expect(trail([x, repo], '2')).toEqual([x, repo]))
test('global repo list', () =>
  expect(filter([x, repo], 'repositories', undefined, 'me', '', '', 'Name')).toEqual([repo]))
test('move preserves URL', () => expect(link(repo)).toBe(link({ ...repo, parent: null })))
test('tag search', () => expect(filter([x], 'files', undefined, 'me', 'FOO', '', 'Name')).toEqual([x]))
test('toggle one selection', () => expect(select(['x', 'y'], 'x', true)).toEqual(['y']))
