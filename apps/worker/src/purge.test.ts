import { expect, test } from 'vitest'
import type { Tx } from '../../../packages/database/src/client'
import { purgeItem } from './purge'

test('purge removes every row that belongs to the item and unlinks stored blobs', async () => {
  const calls: string[] = []
  const tx = new Proxy(
    {},
    {
      get: (_, table: string) =>
        new Proxy(
          {},
          {
            get: (_, method: string) => async (q: { where: Record<string, unknown> }) => {
              calls.push(table + '.' + method + ' ' + JSON.stringify(q.where ?? {}))
              return method === 'findMany' ? [{ key: 'blob-1' }, { key: null }] : {}
            },
          },
        ),
    },
  ) as unknown as Tx
  const unlinked: string[] = []
  await purgeItem(tx, 'i1', async (key) => void unlinked.push(key))
  expect(unlinked).toEqual(['blob-1'])
  for (const table of [
    'notification',
    'comment',
    'favorite',
    'draft',
    'editorUpdate',
    'editorRoom',
    'preview',
    'shareLink',
  ])
    expect(calls).toContain(table + '.deleteMany {"item":"i1"}')
  // Drafts are removed for every session, not only the legacy one.
  expect(calls.filter((c) => c.startsWith('draft.'))).toEqual(['draft.deleteMany {"item":"i1"}'])
  expect(calls.indexOf('item.delete {"id":"i1"}')).toBeGreaterThan(
    calls.indexOf('editorRoom.deleteMany {"item":"i1"}'),
  )
  expect(calls.at(-1)).toMatch(/^change\.create/)
})
