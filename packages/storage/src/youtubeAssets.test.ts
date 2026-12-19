// Stored thumbnails, subtitles and comments of archived videos, in memory only.
import { beforeEach, expect, test, vi } from 'vitest'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
import { memory } from '../../database/src/memory'
import {
  assetPath,
  assetResponse,
  putAsset,
  readAsset,
  removeAsset,
  workDir,
  youtubeRoot,
} from './youtubeAssets'
import { setup } from './fixture'
import type { MemoryFs } from './memory'

let fs: MemoryFs
beforeEach(() => {
  fs = setup()
})
const id = '0f8fad5b-d9cb-469f-a165-70867728950e'

test('paths live under BLOB_ROOT/.youtube and only take ids', () => {
  expect(youtubeRoot()).toBe('/data/files/.youtube')
  expect(assetPath(id)).toBe('/data/files/.youtube/assets/' + id)
  expect(workDir(id)).toBe('/data/files/.youtube/work/' + id)
  expect(() => assetPath('../../etc/passwd')).toThrow('Invalid asset')
  expect(() => workDir('a/b')).toThrow('Invalid download')
})

test('stores, reads and removes an asset with its row', async () => {
  const a = await putAsset(Buffer.from('jpeg bytes'), 'jpeg')
  expect(memory.tables.youtubeAsset).toEqual([
    expect.objectContaining({ id: a, type: 'jpeg', bytes: 10 }),
  ])
  expect((await readAsset(a)).toString()).toBe('jpeg bytes')
  await removeAsset(a)
  expect(memory.tables.youtubeAsset).toHaveLength(0)
  expect(fs.exists(assetPath(a))).toBe(false)
  // Removing again is fine.
  await removeAsset(a)
})

test('removing fails on errors other than a missing file', async () => {
  const a = await putAsset(Buffer.from('x'), 'png')
  vi.spyOn(fs, 'unlink').mockRejectedValueOnce(Object.assign(Error('busy'), { code: 'EBUSY' }))
  await expect(removeAsset(a)).rejects.toThrow('busy')
  expect(memory.tables.youtubeAsset).toHaveLength(1)
})

test('serves assets with safe, long-lived headers', async () => {
  const a = await putAsset(Buffer.from('WEBVTT\n'), 'vtt')
  const r = await assetResponse(a)
  expect(r.headers.get('content-type')).toBe('text/vtt; charset=utf-8')
  expect(r.headers.get('content-length')).toBe('7')
  expect(r.headers.get('x-content-type-options')).toBe('nosniff')
  expect(r.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'")
  expect(r.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
  expect(await r.text()).toBe('WEBVTT\n')
})

test('unknown assets and unknown types are unavailable', async () => {
  await expect(assetResponse(id)).rejects.toThrow('Asset unavailable')
  memory.tables.youtubeAsset.push({ id, type: 'html', bytes: 1, created: new Date() })
  await expect(assetResponse(id)).rejects.toThrow('Asset unavailable')
})
