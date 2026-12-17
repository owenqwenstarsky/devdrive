import { beforeEach, describe, expect, test, vi } from 'vitest'

const action = vi.hoisted(() => vi.fn())
vi.mock('../../../contracts/src/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../contracts/src/client')>()),
  action,
}))

import { AssetCache, defaultAssetFetcher, resolveAsset } from './assets'

const ID = '0b8f5a52-1d1e-4b39-9a4b-6f2a4a8d7c01'

beforeEach(() => action.mockReset())

describe('asset resolution edge cases', () => {
  test('the default fetcher asks the items endpoint for the asset', async () => {
    action.mockResolvedValue({ id: ID, head: 2 })
    expect(await defaultAssetFetcher(ID)).toEqual({ id: ID, head: 2 })
    expect(action).toHaveBeenCalledWith('asset', { id: ID })
  })

  test('sparse metadata falls back to the requested id and an empty name', async () => {
    const r = await resolveAsset(
      ID,
      async () => ({ head: 4, updated: '2026-01-01T00:00:00Z' }),
      new AssetCache(),
    )
    expect(r).toEqual({
      status: 'ok',
      asset: { id: ID, name: '', head: 4, updated: '2026-01-01T00:00:00Z' },
    })
  })

  test('errors carrying a numeric status are classified like RequestErrors', async () => {
    const fetcher = async () => {
      throw Object.assign(new Error('gone'), { status: 410 })
    }
    expect(await resolveAsset(ID, fetcher, new AssetCache())).toMatchObject({ status: 'missing' })
    const other = async () => {
      throw Object.assign(new Error('teapot'), { status: 418 })
    }
    await expect(resolveAsset(ID, other, new AssetCache())).rejects.toThrow('teapot')
  })

  test('cache: fresh() is false for unknown ids and clear() forgets everything', async () => {
    const cache = new AssetCache()
    expect(cache.fresh(ID, undefined)).toBe(false)
    const fetcher = vi.fn(async () => ({ id: ID, head: 1 }))
    await resolveAsset(ID, fetcher, cache)
    await resolveAsset(ID, fetcher, cache)
    expect(fetcher).toHaveBeenCalledTimes(1)
    cache.clear()
    expect(cache.get(ID)).toBeUndefined()
    await resolveAsset(ID, fetcher, cache)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
