// openBody for each stored state, and reorder bounds.
import { expect, test } from 'vitest'
import { blankFile } from './model/defaults'
import { blankV1 } from './model/v1'
import { openBody, reorder } from './schema'

const ctx = { file: '6c1e8f7e-2f7c-4a55-9d2b-111111111111', revision: 1 }

test('openBody: blank, legacy, native, future and invalid bodies', () => {
  expect(openBody(null, 'sheet', ctx)).toMatchObject({
    status: 'ready',
    source: 'blank',
    migrated: false,
  })
  expect(openBody(JSON.stringify(blankV1('sheet')), 'sheet', ctx)).toMatchObject({
    status: 'ready',
    source: 1,
    migrated: true,
    file: { version: 2, kind: 'sheet' },
  })
  const native = blankFile('doc')
  expect(openBody(JSON.stringify(native), 'doc', ctx)).toEqual({
    status: 'ready',
    file: native,
    source: 2,
    migrated: false,
  })
  expect(openBody('{"version":99,"kind":"doc"}', 'doc', ctx)).toEqual({ status: 'future', version: 99 })
  expect(openBody('{', 'doc', ctx)).toMatchObject({ status: 'invalid' })
})

test('reorder leaves the list unchanged for out-of-range positions', () => {
  const list = ['a', 'b']
  for (const [from, to] of [
    [-1, 0],
    [0, -1],
    [2, 0],
    [0, 2],
  ])
    expect(reorder(list, from, to)).toEqual(['a', 'b'])
  expect(reorder(list, 0, 1)).toEqual(['b', 'a'])
})
