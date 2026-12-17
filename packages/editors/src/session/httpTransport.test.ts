import { describe, expect, test, vi } from 'vitest'

const client = vi.hoisted(() => ({
  action: vi.fn(async (op: string, r: unknown) => ({ op, r })),
  detail: vi.fn(async (id: string, base?: number) => ({ id, base })),
}))

vi.mock('../../../contracts/src/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../contracts/src/client')>()),
  action: client.action,
  detail: client.detail,
}))

const { httpTransport } = await import('./useEditorSession')

describe('httpTransport', () => {
  test('detail goes to the detail endpoint with an optional base', async () => {
    expect(await httpTransport.detail('i1', 3)).toEqual({ id: 'i1', base: 3 })
    expect(client.detail).toHaveBeenCalledWith('i1', 3)
  })

  test.each([
    'draft',
    'save',
    'discardDraft',
    'label',
    'restoreVersion',
    'create',
    'rename',
    'star',
    'move',
    'live',
    'checkpoint',
  ] as const)('%s posts the matching action with the request unchanged', async (op) => {
    const request = { id: 'i1', marker: op }
    const send = httpTransport[op] as (r: unknown) => Promise<unknown>
    expect(await send(request)).toEqual({ op, r: request })
    expect(client.action).toHaveBeenLastCalledWith(op, request)
  })
})
