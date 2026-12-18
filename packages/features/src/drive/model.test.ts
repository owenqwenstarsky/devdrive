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
test('starred, shared and other views filter by flag, owner or nothing', () => {
  const theirs = { ...x, id: '3', name: 'theirs', owner: 'them' }
  const gone = { ...x, id: '4', name: 'gone', trashed: '2026-01-01' }
  const all = [x, repo, theirs, gone]
  expect(filter(all, 'starred', undefined, 'me', '', '', 'Name')).toEqual([repo])
  expect(filter(all, 'shared', undefined, 'me', '', '', 'Name')).toEqual([theirs])
  expect(filter(all, 'recent', undefined, 'me', '', '', 'Name')).toEqual([repo, x, theirs])
  expect(filter(all, 'trash', undefined, 'me', '', '', 'Name')).toEqual([gone])
  expect(link({ ...x, kind: 'unknown' })).toBe('/preview/1')
})
test('sites open in the site editor', () => expect(link({ ...x, kind: 'site' })).toBe('/sites/1'))
