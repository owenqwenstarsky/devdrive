import { createReadStream } from 'node:fs'
import { mkdir, open, link, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { open as zip } from 'yauzl'
import { db, write } from '../../database/src/client'
import { event, need, quota } from '../../domain/src/access'
import { archiveSafe, check, Fault, fresh, name, nextOffset } from '../../domain/src/policy'
import { z } from 'zod'
export const root = () => process.env.BLOB_ROOT || '/data/files'
export function file(key: string) {
  check(/^[a-f0-9-]{36}(\.part)?$/.test(key))
  return join(root(), key)
}
export async function limited(r: Request, max: number) {
  const reader = r.body?.getReader(),
    chunks: Buffer[] = []
  let size = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > max) {
      await reader.cancel()
      throw new Fault('Too large', 413, 'too_large')
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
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
  return write(async (tx) => {
    const node = b.id ? await need(tx, user, b.id, 2) : null
    if (node) {
      check(node.kind === 'file')
      fresh(b.base, node.head)
    }
    const parent = node ? node.parent : b.parent || null
    const folder = !node && parent ? await need(tx, user, parent, 2) : null
    check(!folder || folder.kind === 'folder')
    const owner = node?.owner ?? folder?.owner ?? user
    check((await quota(tx, owner, BigInt(b.size))).allowed, 'Storage quota exceeded', 409, 'quota')
    return tx.upload.create({
      data: {
        user,
        owner,
        parent,
        item: node?.id,
        name: name(node?.name ?? b.name),
        size: b.size,
        base: b.base,
      },
    })
  })
}
export async function transfer(user: string, id: string, verb: string, start: number, r: Request) {
  const data = verb === 'PATCH' ? await limited(r, 4194304) : null
  const where = { id, user }
  const upload = await db.upload.findFirst({ where })
  check(upload, 'Missing upload', 404)
  if (verb === 'GET' || upload.result) return upload
  const temp = file(id + '.part')
  if (verb === 'DELETE') {
    await write(async (tx) => {
      await tx.upload.deleteMany({ where: { ...where, result: null } })
    })
    await unlink(temp).catch(() => {})
    return { ok: true }
  }
  await mkdir(root(), { recursive: true })
  if (data)
    return write(async (tx) => {
      const u = await tx.upload.findFirst({ where })
      check(u && !u.result)
      const offset = nextOffset(Number(u.offset), start, data.length, Number(u.size))
      const h = await open(temp, start ? 'r+' : 'w', 0o600)
      try {
        let i = 0
        while (i < data.length) i += (await h.write(data, i, data.length - i, start + i)).bytesWritten
        await h.truncate(offset)
        await h.sync()
      } finally {
        await h.close()
      }
      return tx.upload.update({ where: { id }, data: { offset } })
    })
  check(verb === 'POST' && upload.size === upload.offset, 'Incomplete upload', 409)
  if (!upload.size) await (await open(temp, 'a', 0o600)).close()
  const hash = createHash('sha256')
  let length = 0n
  for await (const part of createReadStream(temp)) {
    hash.update(part)
    length += BigInt(part.length)
  }
  const digest = hash.digest('hex'),
    expected = r.headers.get('x-sha256')
  check(length === upload.size && (!expected || expected === digest), 'Checksum mismatch', 400)
  const result = await write(async (tx) => {
    const u = await tx.upload.findFirst({ where })
    check(u)
    if (u.result) return u
    if (u.parent && !u.item) check((await need(tx, user, u.parent, 2)).owner === u.owner)
    const target = u.item
      ? await need(tx, user, u.item, 2)
      : await tx.item.create({ data: { owner: u.owner, parent: u.parent, name: u.name, kind: 'file' } })
    fresh(u.base, target.head)
    check((await quota(tx, u.owner, u.size, id)).allowed, 'Storage quota exceeded', 409, 'quota')
    await link(temp, file(id)).catch((err) => {
      if (err.code !== 'EEXIST') throw err
    })
    const item = target.id,
      number = target.head + 1
    await tx.revision.create({ data: { item, number, author: user, size: u.size, key: id, digest } })
    await tx.item.update({ where: { id: item }, data: { head: number, size: u.size } })
    await tx.job.create({ data: { type: 'index', key: item + ':' + number } })
    await event(tx, user, 'upload', item)
    return tx.upload.update({ where: { id }, data: { result: item } })
  })
  await unlink(temp).catch(() => {})
  return result
}
export const entries = async (key: string) => archive(file(key))
/** Lists archive entry names with path and size limits. Shared by managed and mounted files. */
export function archive(path: string) {
  return new Promise<string[]>((resolve, reject) =>
    zip(path, { lazyEntries: true, autoClose: true }, (err, z) => {
      if (err || !z) return reject(new Fault('Invalid archive'))
      const rows: string[] = []
      z.on('error', () => reject(new Fault('Invalid archive')))
        .on('end', () => resolve(rows))
        .on('entry', (e) => {
          if (!archiveSafe(e.fileName) || e.fileName.length > 512 || rows.length >= 2000) {
            z.close()
            reject(new Fault('Unsafe or oversized archive'))
            return
          }
          rows.push(e.fileName)
          z.readEntry()
        })
      z.readEntry()
    }),
  )
}
export async function download(user: string, id: string, r: Request) {
  const x = await need(db, user, id),
    p = new URL(r.url).searchParams
  const v = await db.revision.findUnique({
    where: { item_number: { item: id, number: Number(p.get('v') || x.head) } },
  })
  check(v?.key, 'Revision missing', 404)
  if (p.has('archive')) return Response.json(await entries(v.key))
  const key = v.key
  return respond(x.name, Number(v.size), r, (start, end) => createReadStream(file(key), { start, end }))
}
const types: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
}
/** Streams file content with sandboxing headers and single-range support. */
export function respond(
  name: string,
  size: number,
  r: Request,
  open: (start: number, end: number) => Readable,
) {
  const p = new URL(r.url).searchParams
  const range = r.headers.get('range'),
    m = range?.match(/^bytes=(\d*)-(\d*)$/)
  const start = m ? (m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))) : 0,
    end = m?.[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1
  if (range && (!m || start > end))
    return new Response(null, { status: 416, headers: { 'content-range': 'bytes */' + size } })
  const type = types[name.split('.').pop()!.toLowerCase()]
  const inline = !!type && !p.has('save')
  const headers = new Headers({
    'content-type': type || 'application/octet-stream',
    'x-content-type-options': 'nosniff',
    'cache-control': 'private,no-store',
    'accept-ranges': 'bytes',
    'content-length': String(end - start + 1),
    'content-disposition':
      (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(name),
  })
  // Files are sandboxed documents if anything renders them as a page. Inline PDFs are the exception:
  // the preview shows them in an iframe and browsers' PDF viewers refuse to run in a sandboxed
  // document. nosniff keeps the declared type, so the file can't be reinterpreted as HTML.
  if (!(inline && type === 'application/pdf'))
    headers.set('content-security-policy', "sandbox; default-src 'none'")
  if (m) headers.set('content-range', 'bytes ' + start + '-' + end + '/' + size)
  return new Response(size ? (Readable.toWeb(open(start, end)) as ReadableStream) : null, {
    headers,
    status: m ? 206 : 200,
  })
}
