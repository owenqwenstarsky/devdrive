// Files the YouTube archive keeps outside Drive: thumbnails, channel images, subtitles, info.json and
// saved comments in BLOB_ROOT/.youtube/assets/<id>, and each download's working directory in
// BLOB_ROOT/.youtube/work/<copy>. Assets are written once and never change, so they can be cached
// forever. They're shared by everyone who archives the same video and don't count toward quotas.
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { db, write } from '../../database/src/client'
import { check, Fault } from '../../domain/src/policy'
import { fs } from './fs'
import { root } from './local'

const uuid = /^[a-f0-9-]{36}$/
export const youtubeRoot = () => join(root(), '.youtube')
export function assetPath(id: string) {
  check(uuid.test(id), 'Invalid asset', 400)
  return join(youtubeRoot(), 'assets', id)
}
export function workDir(copy: string) {
  check(uuid.test(copy), 'Invalid download', 400)
  return join(youtubeRoot(), 'work', copy)
}
/** Asset types that may be stored and served, with the content type they're served as. */
export const ASSET_TYPES = {
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  png: 'image/png',
  vtt: 'text/vtt; charset=utf-8',
  json: 'application/json',
  gzip: 'application/gzip',
} as const
export type AssetType = keyof typeof ASSET_TYPES

/** Stores bytes as a new asset and returns its id. */
export async function putAsset(data: Buffer, type: AssetType) {
  const id = randomUUID()
  const path = assetPath(id)
  await fs().mkdir(dirname(path), true)
  await fs().writeFile(path, data)
  await write((tx) => tx.youtubeAsset.create({ data: { id, type, bytes: data.length } }))
  return id
}
export async function readAsset(id: string) {
  return fs().readFile(assetPath(id))
}
/** Deletes an asset's file and row. Missing files are fine. */
export async function removeAsset(id: string) {
  await fs()
    .unlink(assetPath(id))
    .catch((e) => {
      if ((e as { code?: string }).code !== 'ENOENT') throw e
    })
  await write((tx) => tx.youtubeAsset.deleteMany({ where: { id } }))
}
/** Serves an asset after the caller checked access. Assets never change, so browsers keep them. */
export async function assetResponse(id: string) {
  const row = await db.youtubeAsset.findUnique({ where: { id } })
  if (!row || !(row.type in ASSET_TYPES)) throw new Fault('Asset unavailable', 404, 'unavailable')
  const stream = fs().read(assetPath(id))
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    headers: {
      'content-type': ASSET_TYPES[row.type as AssetType],
      'content-length': String(row.bytes),
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      'cache-control': 'private, max-age=31536000, immutable',
    },
  })
}
