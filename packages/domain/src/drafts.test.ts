import { describe, expect, test } from 'vitest'
import { toResponse } from './errors'
import {
  acceptDraft,
  clearAfterSave,
  copiedRevision,
  decideDraftWrite,
  decideSave,
  liveDrafts,
  TOMBSTONE,
} from './drafts'

const failure = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return toResponse(e)
  }
  throw new Error('did not throw')
}

describe('draft writes', () => {
  test('first write and advancing sequences are stored', () => {
    expect(decideDraftWrite(null, { sequence: 1, body: 'a', base: 1 })).toEqual({
      action: 'write',
      sequence: 1,
    })
    expect(
      decideDraftWrite({ sequence: 1, body: 'a', base: 1 }, { sequence: 2, body: 'b', base: 1 }),
    ).toEqual({
      action: 'write',
      sequence: 2,
    })
  })
  test('late draft (older sequence after newer) is stale', () => {
    expect(
      decideDraftWrite({ sequence: 5, body: 'new', base: 1 }, { sequence: 4, body: 'old', base: 1 }),
    ).toEqual({ action: 'stale', sequence: 5 })
    expect(
      failure(() =>
        acceptDraft({ sequence: 5, body: 'new', base: 1 }, { sequence: 3, body: 'x', base: 1 }),
      ),
    ).toMatchObject({ status: 409, body: { code: 'stale_draft', details: { sequence: 5 } } })
  })
  test('lost response: an exact retry is acknowledged again without a write', () =>
    expect(
      acceptDraft({ sequence: 5, body: 'b', base: 1 }, { sequence: 5, body: 'b', base: 1 }),
    ).toEqual({
      action: 'duplicate',
      sequence: 5,
    }))
  test('same sequence with different content is stale, not merged', () => {
    expect(
      decideDraftWrite({ sequence: 5, body: 'b', base: 1 }, { sequence: 5, body: 'c', base: 1 }).action,
    ).toBe('stale')
    expect(
      decideDraftWrite({ sequence: 5, body: 'b', base: 1 }, { sequence: 5, body: 'b', base: 2 }).action,
    ).toBe('stale')
  })
  test('a late draft after its save hits the tombstone and is stale', () => {
    const tomb = { sequence: 7, body: TOMBSTONE, base: 2 }
    expect(decideDraftWrite(tomb, { sequence: 7, body: TOMBSTONE, base: 2 }).action).toBe('stale')
    expect(decideDraftWrite(tomb, { sequence: 6, body: 'x', base: 1 }).action).toBe('stale')
    expect(decideDraftWrite(tomb, { sequence: 8, body: 'y', base: 2 }).action).toBe('write')
  })
  test('old clients without sequences keep last-writer-wins and the stored sequence', () => {
    expect(decideDraftWrite(null, { body: 'a', base: 0 })).toEqual({ action: 'write', sequence: 0 })
    expect(decideDraftWrite({ sequence: 3, body: 'a', base: 0 }, { body: 'b', base: 0 })).toEqual({
      action: 'write',
      sequence: 3,
    })
  })
  test('two sessions (two tabs) never block each other: decisions are per stored row', () => {
    const tabA = { sequence: 9, body: 'A', base: 1 }
    expect(decideDraftWrite(null, { sequence: 1, body: 'B', base: 1 }).action).toBe('write')
    expect(decideDraftWrite(tabA, { sequence: 10, body: 'A2', base: 1 }).action).toBe('write')
  })
})

describe('saves', () => {
  test('fresh head creates the next revision', () =>
    expect(decideSave({ head: 3, base: 3, body: 'x' })).toEqual({ action: 'create', revision: 4 }))
  test('stale head carries both numbers', () =>
    expect(failure(() => decideSave({ head: 4, base: 3, body: 'x' }))).toMatchObject({
      status: 409,
      body: { code: 'stale_head', details: { head: 4, base: 3 } },
    }))
  test('retried save replays its revision even though the head moved', () =>
    expect(decideSave({ head: 4, base: 3, body: 'x', existing: { number: 4, body: 'x' } })).toEqual({
      action: 'replay',
      revision: 4,
    }))
  test('a request key reused for other content is a conflict', () =>
    expect(
      failure(() => decideSave({ head: 4, base: 4, body: 'y', existing: { number: 4, body: 'x' } })),
    ).toMatchObject({ status: 409, body: { code: 'conflict', details: { revision: 4 } } }))
})

describe('clearing the acknowledged draft', () => {
  test('typing during save keeps the newer draft', () =>
    expect(clearAfterSave({ sequence: 6 }, 5)).toEqual({ action: 'keep' }))
  test('acknowledged drafts become tombstones at the acknowledged sequence', () => {
    expect(clearAfterSave({ sequence: 5 }, 5)).toEqual({ action: 'tombstone', sequence: 5 })
    expect(clearAfterSave({ sequence: 3 }, 5)).toEqual({ action: 'tombstone', sequence: 5 })
  })
  test('save before the debounce leaves a tombstone so the late draft is rejected', () =>
    expect(clearAfterSave(null, 7)).toEqual({ action: 'tombstone', sequence: 7 }))
  test('old clients clear by matching body', () =>
    expect(clearAfterSave({ sequence: 0 }, undefined).action).toBe('legacy'))
  test('recovery lists hide tombstones and put the newest first', () => {
    const rows = [
      { session: 'a', body: 'x', updated: new Date(1000) },
      { session: 'b', body: TOMBSTONE, updated: new Date(3000) },
      { session: 'c', body: 'y', updated: new Date(2000) },
    ]
    expect(liveDrafts(rows).map((d) => d.session)).toEqual(['c', 'a'])
  })
})

test('copied revisions drop the idempotency key and label', () => {
  const rev = {
    item: 'i',
    number: 3,
    size: 10n,
    key: null,
    digest: null,
    body: '{}',
    author: 'u',
    created: new Date(0),
    label: 'Final',
    format: 2,
    request: 'req-1',
  }
  expect(copiedRevision(rev)).toEqual({ size: 10n, key: null, digest: null, body: '{}', format: 2 })
})
