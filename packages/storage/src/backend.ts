// Storage backend selection. Authorization happens before dispatch: need() applies managed
// ownership and grants or mounted-folder roles depending on the item, then the request goes to
// the managed blob adapter or the mounted host-filesystem adapter.
import { z } from 'zod'
import { db } from '../../database/src/client'
import { need } from '../../domain/src/access'
import { check, Fault } from '../../domain/src/policy'
import * as managed from './managed'
import * as mounted from './mounted'
import * as transfers from './transfers'
import * as versions from './versions'

export const backend = (x: { mount?: string | null }) => (x.mount ? 'mounted' : 'managed')

export async function download(user: string, id: string, r: Request) {
  const x = await need(db, user, id)
  if (!x.mount) return managed.download(user, id, r)
  // An older version of a mounted file is served from its kept copy in .devdrive/versions.
  const v = Number(new URL(r.url).searchParams.get('v'))
  return v && v !== x.head ? versions.download(x, v, r) : mounted.download(x, r)
}
export async function begin(user: string, input: unknown) {
  const b = z
    .object({
      parent: z.string().nullish(),
      id: z.string().optional(),
      base: z.int().nonnegative().default(0),
      name: z.string(),
      size: z.int().nonnegative(),
    })
    .parse(input)
  const target = b.id || b.parent
  const anchor = target ? await db.item.findUnique({ where: { id: target } }) : null
  return anchor?.mount ? transfers.begin(user, b) : managed.begin(user, b)
}
export async function transfer(user: string, id: string, verb: string, start: number, r: Request) {
  const upload = await db.upload.findFirst({ where: { id, user } })
  check(upload, 'Missing upload', 404)
  if (!transfers.uploadMount(upload)) return managed.transfer(user, id, verb, start, r)
  const data = verb === 'PATCH' ? await managed.limited(r, 4194304) : null
  return transfers.transfer(upload, verb, start, data, r)
}

/** The start of a file, or of one of its versions, read in memory. */
export type Bytes = { data: Buffer; size: number; truncated: boolean }
/**
 * Reads up to `limit` bytes from the start of a file after the same access checks as a download.
 * `version` reads an older version (0 means the current one). For tools that work on content in
 * memory, such as agents reading a file, rather than streaming it to a browser.
 */
export async function readBytes(user: string, id: string, limit: number, version = 0): Promise<Bytes> {
  const url = new URL('http://devdrive.internal/')
  url.searchParams.set('save', '')
  if (version) url.searchParams.set('v', String(version))
  const r = await download(user, id, new Request(url, { headers: { range: 'bytes=0-' + (limit - 1) } }))
  // An empty file can't satisfy a range: the response is 416 with "bytes */0".
  if (r.status === 416) return { data: Buffer.alloc(0), size: 0, truncated: false }
  const data = Buffer.from(await r.arrayBuffer())
  const total = Number(r.headers.get('content-range')?.split('/')[1] ?? data.length)
  return { data, size: total, truncated: total > data.length }
}
/** Entry names of a ZIP file (or one of its versions), with the archive's path and size limits. */
export async function readArchive(user: string, id: string, version = 0): Promise<string[]> {
  const url = new URL('http://devdrive.internal/?archive')
  if (version) url.searchParams.set('v', String(version))
  const r = await download(user, id, new Request(url))
  // Kept versions of mounted files are served as files only.
  if (!r.headers.get('content-type')?.startsWith('application/json')) {
    await r.body?.cancel()
    throw new Fault('Entries are only listed for the current version of this file', 400, 'invalid')
  }
  return r.json()
}

/** Largest part one upload request carries. */
export const UPLOAD_PART = 4194304
/**
 * Creates a file in `parent`, or a new version of file `id` whose current version is `base`, from
 * bytes in memory: the same upload steps, checks and quota as an upload from the app. Returns the
 * file's id. A failed upload is canceled so its reservation doesn't count against the quota.
 */
export async function writeBytes(
  user: string,
  input: { parent?: string | null; id?: string; base?: number; name: string; data: Buffer },
): Promise<string> {
  const { data, ...rest } = input
  const upload = await begin(user, { ...rest, size: data.length })
  const url = 'http://devdrive.internal/'
  try {
    for (let start = 0; start < data.length; start += UPLOAD_PART) {
      const body = data.subarray(start, start + UPLOAD_PART)
      await transfer(
        user,
        upload.id,
        'PATCH',
        start,
        new Request(url, { method: 'PATCH', body: new Uint8Array(body) }),
      )
    }
    const done = await transfer(user, upload.id, 'POST', 0, new Request(url, { method: 'POST' }))
    return (done as { result: string }).result
  } catch (e) {
    await transfer(user, upload.id, 'DELETE', 0, new Request(url, { method: 'DELETE' })).catch(() => {})
    throw e
  }
}
