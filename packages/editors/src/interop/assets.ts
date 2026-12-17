// Resolve Drive assets (images and other files referenced by native documents) by ID and permission,
// independently of the inventory currently loaded in the Drive view. A reference to an asset the
// viewer cannot open, or that was deleted, resolves to typed placeholder metadata so editors show a
// replaceable placeholder instead of a broken image.
import { action, api, RequestError, type Item } from '../../../contracts/src/client'

export type AssetInfo = Pick<Item, 'id' | 'name' | 'head'> &
  Partial<Pick<Item, 'kind' | 'size' | 'updated'>>
export type AssetPlaceholder = {
  id: string
  /** Short label for the placeholder. */
  label: string
  /** Explanation and next step. */
  message: string
}
export type AssetResult =
  | { status: 'ok'; asset: AssetInfo }
  | { status: 'missing' | 'denied'; id: string; placeholder: AssetPlaceholder }

export type AssetFetcher = (id: string) => Promise<Partial<Item> | null | undefined>

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const defaultAssetFetcher: AssetFetcher = (id) => action<Item>('asset', { id })

/** Placeholder metadata for an unavailable asset. */
export function assetPlaceholder(id: string, status: 'missing' | 'denied'): AssetPlaceholder {
  return status === 'denied'
    ? {
        id,
        label: 'Image unavailable',
        message: "You don't have access to this image. Ask its owner to share it, or replace it.",
      }
    : {
        id,
        label: 'Missing image',
        message: 'This image was deleted or moved to trash. Replace it or remove it.',
      }
}

type Entry = { at: number; value: Promise<AssetResult> }

/** In-memory cache with separate lifetimes for found and unavailable assets. Concurrent lookups share one request. */
export class AssetCache {
  private map = new Map<string, Entry>()
  constructor(
    /** Found assets are reused this long (ms). */
    public okTtl = 5 * 60_000,
    /** Missing or denied results are rechecked sooner, since access can be granted. */
    public failTtl = 30_000,
    private now: () => number = Date.now,
  ) {}
  get(id: string): Promise<AssetResult> | undefined {
    const e = this.map.get(id)
    if (!e) return undefined
    return e.value
  }
  fresh(id: string, result: AssetResult | undefined) {
    const e = this.map.get(id)
    if (!e) return false
    if (!result) return true // still pending
    const ttl = result.status === 'ok' ? this.okTtl : this.failTtl
    return this.now() - e.at < ttl
  }
  set(id: string, value: Promise<AssetResult>) {
    this.map.set(id, { at: this.now(), value })
  }
  delete(id: string) {
    this.map.delete(id)
  }
  clear() {
    this.map.clear()
  }
}

export const assetCache = new AssetCache()
const settled = new WeakMap<Promise<AssetResult>, AssetResult>()

async function lookup(id: string, fetcher: AssetFetcher): Promise<AssetResult> {
  try {
    const item = await fetcher(id)
    if (!item || item.trashed || typeof item.head !== 'number' || item.kind === 'folder')
      return { status: 'missing', id, placeholder: assetPlaceholder(id, 'missing') }
    return {
      status: 'ok',
      asset: {
        id: item.id ?? id,
        name: item.name ?? '',
        head: item.head,
        ...(item.kind ? { kind: item.kind } : {}),
        ...(typeof item.size === 'number' ? { size: item.size } : {}),
        ...(item.updated ? { updated: item.updated } : {}),
      },
    }
  } catch (e) {
    if (e instanceof RequestError || typeof (e as { status?: unknown })?.status === 'number') {
      const status = (e as { status: number }).status
      if (status === 404 || status === 410)
        return { status: 'missing', id, placeholder: assetPlaceholder(id, 'missing') }
      if (status === 401 || status === 403)
        return { status: 'denied', id, placeholder: assetPlaceholder(id, 'denied') }
    }
    // Network and server errors are not cached; the caller may retry.
    throw e
  }
}

/**
 * Resolve an asset by ID with the viewer's permissions. Results are cached; concurrent requests for
 * the same ID share one fetch. Transient failures reject (and are not cached).
 */
export function resolveAsset(
  id: string,
  fetcher: AssetFetcher = defaultAssetFetcher,
  cache: AssetCache = assetCache,
): Promise<AssetResult> {
  if (!UUID.test(id))
    return Promise.resolve({ status: 'missing', id, placeholder: assetPlaceholder(id, 'missing') })
  const existing = cache.get(id)
  if (existing && cache.fresh(id, settled.get(existing))) return existing
  const value = lookup(id, fetcher)
  cache.set(id, value)
  value.then(
    (r) => settled.set(value, r),
    () => cache.get(id) === value && cache.delete(id),
  )
  return value
}

/** Resolve several assets at once (deduplicated). */
export async function resolveAssets(
  ids: Iterable<string>,
  fetcher: AssetFetcher = defaultAssetFetcher,
  cache: AssetCache = assetCache,
): Promise<Map<string, AssetResult>> {
  const unique = [...new Set(ids)]
  const results = await Promise.all(
    unique.map((id) =>
      resolveAsset(id, fetcher, cache).catch((): AssetResult => ({
        status: 'missing',
        id,
        placeholder: assetPlaceholder(id, 'missing'),
      })),
    ),
  )
  return new Map(unique.map((id, i) => [id, results[i]]))
}

/** Forget a cached asset (after upload, replacement or a permission change). */
export const invalidateAsset = (id: string, cache: AssetCache = assetCache) => cache.delete(id)

/**
 * Download URL for an asset revision, following `media()` in contracts/client.ts:
 * `/api/v1/download/<id>?v=<head>`. The revision in the URL makes it cacheable and immutable.
 */
export function assetUrl(asset: Pick<AssetInfo, 'id' | 'head'>, query = '') {
  return api('download/' + encodeURIComponent(asset.id) + '?v=' + asset.head + query)
}
