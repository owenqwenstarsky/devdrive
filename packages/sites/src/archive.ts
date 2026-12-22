// Reads a pushed build: a tar, a gzipped tar or a ZIP, told apart by their first bytes. Tars are read as
// they arrive, one file in memory at a time; a ZIP has to be held whole because its index is at the end.
// Server only. Paths come out as written in the archive, and callers check them (files.ts).
import { Readable, pipeline } from 'node:stream'
import { createGunzip } from 'node:zlib'
import { fromBufferPromise, type Entry, type ZipFile } from 'yauzl'
import { Fault } from '../../domain/src/policy'
import { FILE_LIMIT, FILES_MAX, PUSH_LIMIT } from './rules'

/** A file in an archive. `data` is null for links and other things sites don't store. */
export type ArchiveFile = { path: string; data: Buffer | null }
type Chunks = AsyncIterable<Uint8Array>

const broken = (why: string) => new Fault('The archive can’t be read: ' + why, 400, 'invalid')
export const MB = (n: number) => Math.round(n / 1000000) + ' MB'
export const fileTooLarge = (path: string) =>
  new Fault(`${path} is over the ${MB(FILE_LIMIT)} limit for one file`, 413, 'too_large', {
    limit: FILE_LIMIT,
  })
export const pushTooLarge = () =>
  new Fault(`A site can be at most ${MB(PUSH_LIMIT)}`, 413, 'too_large', { limit: PUSH_LIMIT })

/** Buffers a stream so it can be read in exact lengths. */
class Reader {
  private parts: Buffer[] = []
  private have = 0
  private it: AsyncIterator<Uint8Array>
  constructor(chunks: Chunks) {
    this.it = chunks[Symbol.asyncIterator]()
  }
  /** The next `n` bytes, or fewer at the end of the stream. */
  async read(n: number): Promise<Buffer> {
    while (this.have < n) {
      const { done, value } = await this.it.next()
      if (done) break
      this.parts.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
      this.have += value.length
    }
    const all = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts, this.have)
    const out = all.subarray(0, n)
    this.parts = all.length > n ? [all.subarray(n)] : []
    this.have = all.length - out.length
    return out
  }
  async skip(n: number) {
    while (n > 0) {
      const got = (await this.read(Math.min(n, 65536))).length
      if (!got) throw broken('it ends early')
      n -= got
    }
  }
  /** What's left, starting with anything read ahead. */
  async *rest(): AsyncGenerator<Uint8Array> {
    if (this.have) yield Buffer.concat(this.parts, this.have)
    this.parts = []
    this.have = 0
    for (;;) {
      const { done, value } = await this.it.next()
      if (done) return
      yield value
    }
  }
}

export async function* readArchive(body: Chunks): AsyncGenerator<ArchiveFile> {
  const input = new Reader(body)
  const magic = await input.read(4)
  const all = prepend(magic, input.rest())
  if (!magic.length) throw broken('it’s empty')
  if (magic[0] === 0x1f && magic[1] === 0x8b) yield* readTar(gunzip(all))
  else if (magic[0] === 0x50 && magic[1] === 0x4b) yield* readZip(all)
  else yield* readTar(all)
}
async function* prepend(first: Uint8Array, rest: Chunks) {
  yield first
  yield* rest
}
async function* gunzip(chunks: Chunks): AsyncGenerator<Uint8Array> {
  // pipeline() carries a failed upload into the gunzip stream, and ends the source if reading stops.
  const out = pipeline(Readable.from(chunks), createGunzip(), () => {})
  try {
    for await (const chunk of out) yield chunk as Buffer
  } catch (e) {
    throw String((e as { code?: unknown }).code).startsWith('Z_')
      ? broken('its gzip data is damaged')
      : e
  }
}

/** A NUL-terminated text field. */
const field = (b: Buffer, at: number, n: number) => {
  const raw = b.subarray(at, at + n)
  const end = raw.indexOf(0)
  return raw.subarray(0, end < 0 ? n : end).toString('utf8')
}
/** A number field: octal text, or big-endian binary when the first bit is set (GNU tar). */
function numeric(b: Buffer, at: number, n: number) {
  if (b[at] & 0x80) {
    let v = b[at] & 0x7f
    for (let i = at + 1; i < at + n; i++) v = v * 256 + b[i]
    return v
  }
  const text = field(b, at, n).trim()
  return text === '' ? 0 : /^[0-7]+$/.test(text) ? parseInt(text, 8) : NaN
}
/** Records of a pax header: "<length> key=value\n". */
function pax(data: Buffer) {
  const out: Record<string, string> = {}
  for (let at = 0; at < data.length;) {
    const space = data.indexOf(0x20, at)
    const length = space < 0 ? NaN : Number(data.subarray(at, space).toString('latin1'))
    if (!(length > space - at) || at + length > data.length) throw broken('a header is damaged')
    const record = data.subarray(space + 1, at + length - 1).toString('utf8')
    const eq = record.indexOf('=')
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1)
    at += length
  }
  return out
}
async function* readTar(chunks: Chunks): AsyncGenerator<ArchiveFile> {
  const input = new Reader(chunks)
  let next: { path?: string; size?: number } = {}
  let total = 0
  // Headers and folders cost nothing against the size limit, so their number is limited too.
  let entries = 0
  for (;;) {
    const h = await input.read(512)
    if (!h.length) return
    if (h.length < 512) throw broken('it ends early')
    if (h.every((b) => b === 0)) {
      // The end. Read what's left, so the sender isn't cut off.
      for await (const chunk of input.rest())
        if ((total += chunk.length) > PUSH_LIMIT * 2) throw pushTooLarge()
      return
    }
    let sum = 256
    for (let i = 0; i < 512; i++) if (i < 148 || i >= 156) sum += h[i]
    if (numeric(h, 148, 8) !== sum) throw broken('it isn’t a tar, .tar.gz or .zip file')
    if (++entries > FILES_MAX * 5) throw broken('it has too many entries')
    const type = String.fromCharCode(h[156])
    const size = 'xgLK'.includes(type) ? numeric(h, 124, 12) : (next.size ?? numeric(h, 124, 12))
    if (!Number.isSafeInteger(size) || size < 0) throw broken('a header is damaged')
    const pad = (512 - (size % 512)) % 512
    if ('xgLK'.includes(type)) {
      if (size > 1000000) throw broken('a header is too long')
      const data = await input.read(size)
      if (data.length < size) throw broken('it ends early')
      await input.skip(pad)
      if (type === 'x') {
        const p = pax(data)
        if (p.path !== undefined) next.path = p.path
        if (p.size !== undefined) next.size = Number(p.size)
      } else if (type === 'L') next.path = field(data, 0, data.length)
      continue
    }
    const prefix = field(h, 257, 6) === 'ustar' ? field(h, 345, 155) : ''
    const path = next.path ?? (prefix ? prefix + '/' : '') + field(h, 0, 100)
    next = {}
    if (type === '5' || path.endsWith('/')) {
      await input.skip(size + pad)
      continue
    }
    if (type !== '0' && type !== '\0' && type !== '7') {
      await input.skip(size + pad)
      yield { path, data: null }
      continue
    }
    if (size > FILE_LIMIT) throw fileTooLarge(path)
    if ((total += size) > PUSH_LIMIT) throw pushTooLarge()
    const data = await input.read(size)
    if (data.length < size) throw broken('it ends early')
    await input.skip(pad)
    yield { path, data }
  }
}

async function* readZip(chunks: Chunks): AsyncGenerator<ArchiveFile> {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const chunk of chunks) {
    if ((size += chunk.length) > PUSH_LIMIT) throw pushTooLarge()
    parts.push(chunk)
  }
  const zip = await fromBufferPromise(Buffer.concat(parts, size), { lazyEntries: true }).catch(() => {
    throw broken('the ZIP is damaged')
  })
  let total = 0
  const entries = zip.eachEntry()[Symbol.asyncIterator]()
  for (;;) {
    // yauzl refuses absolute paths and ".." itself.
    const { done, value: e } = await entries.next().catch((err: Error) => {
      throw broken(err.message)
    })
    if (done) return
    const path = e.fileName
    if (path.endsWith('/')) continue
    // Unix file type in the upper half of the attributes: a symbolic link.
    if (((e.externalFileAttributes >>> 16) & 0xf000) === 0xa000) {
      yield { path, data: null }
      continue
    }
    if (e.isEncrypted()) throw broken('it’s protected with a password')
    if (e.uncompressedSize > FILE_LIMIT) throw fileTooLarge(path)
    if ((total += e.uncompressedSize) > PUSH_LIMIT) throw pushTooLarge()
    yield { path, data: await unzip(zip, e) }
  }
}
async function unzip(zip: ZipFile, e: Entry) {
  try {
    // yauzl fails when the content is longer or shorter than the size it declares.
    const parts: Buffer[] = []
    for await (const chunk of await zip.openReadStreamPromise(e)) parts.push(chunk as Buffer)
    return Buffer.concat(parts)
  } catch {
    throw broken('the ZIP is damaged')
  }
}
