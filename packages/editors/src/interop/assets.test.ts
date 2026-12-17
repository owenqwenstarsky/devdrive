import { describe, expect, test, vi } from 'vitest'
import { RequestError, type Item } from '../../../contracts/src/client'
import {
  AssetCache,
  assetPlaceholder,
  assetUrl,
  invalidateAsset,
  resolveAsset,
  resolveAssets,
} from './assets'

const ID = '0b8f5a52-1d1e-4b39-9a4b-6f2a4a8d7c01'
const ID2 = '1c9e6b63-2e2f-4c4a-8b5c-7a3b5b9e8d12'
const item = (over: Partial<Item> = {}): Partial<Item> => ({
  id: ID,
  name: 'photo.png',
  head: 3,
  kind: 'file',
  size: 10,
  ...over,
})

describe('resolveAsset', () => {
  test('returns asset metadata and caches it', async () => {
    const cache = new AssetCache()
    const fetcher = vi.fn(async () => item())
    const r = await resolveAsset(ID, fetcher, cache)
    expect(r).toEqual({
      status: 'ok',
      asset: { id: ID, name: 'photo.png', head: 3, kind: 'file', size: 10 },
    })
    await resolveAsset(ID, fetcher, cache)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  test('concurrent lookups share one request', async () => {
    const cache = new AssetCache()
    let release!: () => void
    const fetcher = vi.fn(() => new Promise<Partial<Item>>((res) => (release = () => res(item()))))
    const a = resolveAsset(ID, fetcher, cache),
      b = resolveAsset(ID, fetcher, cache)
    release()
    expect(await a).toEqual(await b)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  test.each([
    [404, 'missing'],
    [410, 'missing'],
    [401, 'denied'],
    [403, 'denied'],
  ])('HTTP %i resolves to a typed %s placeholder', async (status, kind) => {
    const r = await resolveAsset(
      ID,
      async () => Promise.reject(new RequestError('x', status)),
      new AssetCache(),
    )
    expect(r).toEqual({
      status: kind,
      id: ID,
      placeholder: assetPlaceholder(ID, kind as 'missing' | 'denied'),
    })
  })

  test('trashed items, folders and invalid ids are missing without leaking details', async () => {
    const cache = new AssetCache()
    expect(
      (await resolveAsset(ID, async () => item({ trashed: '2026-01-01T00:00:00Z' }), cache)).status,
    ).toBe('missing')
    expect((await resolveAsset(ID2, async () => item({ kind: 'folder' }), cache)).status).toBe('missing')
    const fetcher = vi.fn()
    expect((await resolveAsset('../etc', fetcher, cache)).status).toBe('missing')
    expect(fetcher).not.toHaveBeenCalled()
  })

  test('transient errors reject and are not cached', async () => {
    const cache = new AssetCache()
    const fetcher = vi
      .fn<(id: string) => Promise<Partial<Item>>>()
      .mockRejectedValueOnce(new RequestError('down', 503))
      .mockResolvedValueOnce(item())
    await expect(resolveAsset(ID, fetcher, cache)).rejects.toThrow('down')
    await Promise.resolve()
    expect((await resolveAsset(ID, fetcher, cache)).status).toBe('ok')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  test('failures are rechecked sooner than successes', async () => {
    let t = 0
    const cache = new AssetCache(1000, 100, () => t)
    const fetcher = vi
      .fn<(id: string) => Promise<Partial<Item>>>()
      .mockRejectedValueOnce(new RequestError('no', 403))
      .mockResolvedValue(item())
    expect((await resolveAsset(ID, fetcher, cache)).status).toBe('denied')
    t = 50
    expect((await resolveAsset(ID, fetcher, cache)).status).toBe('denied')
    t = 150
    expect((await resolveAsset(ID, fetcher, cache)).status).toBe('ok')
    t = 900
    await resolveAsset(ID, fetcher, cache)
    expect(fetcher).toHaveBeenCalledTimes(2)
    t = 1200
    await resolveAsset(ID, fetcher, cache)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  test('invalidateAsset forces a new lookup', async () => {
    const cache = new AssetCache()
    const fetcher = vi.fn(async () => item())
    await resolveAsset(ID, fetcher, cache)
    invalidateAsset(ID, cache)
    await resolveAsset(ID, fetcher, cache)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  test('resolveAssets deduplicates and turns transient errors into placeholders', async () => {
    const fetcher = vi.fn(async (id: string) => {
      if (id === ID2) throw new Error('network')
      return item()
    })
    const map = await resolveAssets([ID, ID, ID2], fetcher, new AssetCache())
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(map.get(ID)!.status).toBe('ok')
    expect(map.get(ID2)!.status).toBe('missing')
  })
})

test('assetUrl points at an immutable revision', () => {
  expect(assetUrl({ id: ID, head: 7 })).toBe('/api/v1/download/' + ID + '?v=7')
  expect(assetUrl({ id: ID, head: 7 }, '&w=200')).toBe('/api/v1/download/' + ID + '?v=7&w=200')
})
