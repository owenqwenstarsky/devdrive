// Minimal ZIP reader and writer for Office packages. Uses the platform's raw-deflate streams
// (CompressionStream/DecompressionStream, available in browsers, Electron and Node 18+), falls back to
// stored entries when compression is unavailable, and computes CRC-32 itself.
//
// The reader is defensive: it rejects unsafe names, duplicate names, encrypted entries, ZIP64 and
// spanned archives, checks declared sizes and ratios against the limits before inflating anything,
// enforces the declared size while inflating (a lying header cannot expand further), verifies CRC-32
// and counts every byte read against a total budget. Input bytes are never modified.
import { Budget, ConversionError, isSafeEntryName } from './limits'

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

/** CRC-32 (IEEE 802.3) of `data`. */
export function crc32(data: Uint8Array, seed = 0): number {
  let c = ~seed >>> 0
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  return ~c >>> 0
}

export type ZipEntry = {
  name: string
  method: number
  flags: number
  crc: number
  compressedSize: number
  size: number
  /** Offset of the local file header. */
  offset: number
}

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8')

const corrupt = (why: string) =>
  new ConversionError('corrupt-archive', 'The file is damaged (' + why + ').')

export class ZipReader {
  private readonly view: DataView
  private read_ = 0
  private constructor(
    private readonly bytes: Uint8Array,
    readonly entries: Map<string, ZipEntry>,
    private readonly budget: Budget,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }

  /** Parse the central directory and check declared sizes against the limits. Reads no entry data. */
  static open(bytes: Uint8Array, budget = new Budget()): ZipReader {
    const limits = budget.limits
    if (bytes.byteLength > limits.inputBytes)
      throw new ConversionError(
        'input-too-large',
        'The file is larger than ' + Math.round(limits.inputBytes / 1048576) + ' MB.',
      )
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (bytes.byteLength < 22 || view.getUint32(0, true) !== 0x04034b50)
      throw new ConversionError('unsupported-archive', 'This is not an Office Open XML (ZIP) file.')
    // End of central directory: search backwards past an optional comment (max 65535 bytes).
    let eocd = -1
    for (let i = bytes.byteLength - 22; i >= Math.max(0, bytes.byteLength - 65557); i--)
      if (view.getUint32(i, true) === 0x06054b50) {
        eocd = i
        break
      }
    if (eocd < 0) throw corrupt('missing directory')
    const disk = view.getUint16(eocd + 4, true),
      cdDisk = view.getUint16(eocd + 6, true),
      count = view.getUint16(eocd + 10, true),
      cdSize = view.getUint32(eocd + 12, true),
      cdOffset = view.getUint32(eocd + 16, true)
    if (disk !== 0 || cdDisk !== 0)
      throw new ConversionError('unsupported-archive', 'Split archives are not supported.')
    if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff)
      throw new ConversionError('unsupported-archive', 'ZIP64 archives are not supported.')
    if (count > limits.entries)
      throw new ConversionError(
        'too-many-entries',
        'The file contains more than ' + limits.entries + ' parts.',
      )
    if (cdOffset + cdSize > eocd) throw corrupt('directory out of range')
    const entries = new Map<string, ZipEntry>()
    let p = cdOffset
    for (let i = 0; i < count; i++) {
      budget.check()
      if (p + 46 > eocd || view.getUint32(p, true) !== 0x02014b50) throw corrupt('bad directory entry')
      const flags = view.getUint16(p + 8, true),
        method = view.getUint16(p + 10, true),
        crc = view.getUint32(p + 16, true),
        compressedSize = view.getUint32(p + 20, true),
        size = view.getUint32(p + 24, true),
        nameLen = view.getUint16(p + 28, true),
        extraLen = view.getUint16(p + 30, true),
        commentLen = view.getUint16(p + 32, true),
        offset = view.getUint32(p + 42, true)
      if (p + 46 + nameLen > eocd) throw corrupt('bad name')
      const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen))
      p += 46 + nameLen + extraLen + commentLen
      if (compressedSize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff)
        throw new ConversionError('unsupported-archive', 'ZIP64 archives are not supported.')
      if (!isSafeEntryName(name))
        throw new ConversionError(
          'unsafe-path',
          'The file contains an unsafe part name and was rejected.',
        )
      if (name.endsWith('/')) continue
      const key = name.toLowerCase()
      if (entries.has(key))
        throw new ConversionError(
          'duplicate-entry',
          'The file contains duplicate parts and was rejected.',
        )
      if (flags & 1)
        throw new ConversionError('encrypted', 'Password-protected files cannot be converted.')
      if (size > limits.entryBytes)
        throw new ConversionError(
          'entry-too-large',
          'A part of the file expands beyond ' + Math.round(limits.entryBytes / 1048576) + ' MB.',
        )
      if (size > limits.ratioFloor && size / Math.max(1, compressedSize) > limits.ratio)
        throw new ConversionError(
          'compression-ratio',
          'The file expands far more than a normal document (possible archive bomb) and was rejected.',
        )
      if (offset + 30 > bytes.byteLength) throw corrupt('entry out of range')
      entries.set(key, { name, method, flags, crc, compressedSize, size, offset })
    }
    return new ZipReader(bytes, entries, budget)
  }

  /** Entry names as stored (original case). */
  names() {
    return [...this.entries.values()].map((e) => e.name)
  }
  /** Case-insensitive lookup (OPC part names are case-insensitive). */
  entry(name: string) {
    return this.entries.get(name.replace(/^\//, '').toLowerCase())
  }
  has(name: string) {
    return !!this.entry(name)
  }
  /** Bytes inflated so far. */
  get bytesRead() {
    return this.read_
  }

  /** Read and verify one entry, or null when absent. */
  async read(name: string): Promise<Uint8Array | null> {
    const e = this.entry(name)
    if (!e) return null
    const limits = this.budget.limits
    this.budget.checkNow()
    if (this.read_ + e.size > limits.totalBytes)
      throw new ConversionError(
        'archive-too-large',
        'The file expands beyond ' + Math.round(limits.totalBytes / 1048576) + ' MB.',
      )
    const v = this.view
    if (v.getUint32(e.offset, true) !== 0x04034b50) throw corrupt('bad local header')
    const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true)
    const end = start + e.compressedSize
    if (end > this.bytes.byteLength) throw corrupt('entry truncated')
    const raw = this.bytes.subarray(start, end)
    let out: Uint8Array
    if (e.method === 0) {
      if (e.compressedSize !== e.size) throw corrupt('size mismatch')
      out = raw.slice()
    } else if (e.method === 8) out = await inflate(raw, e.size, this.budget)
    else
      throw new ConversionError(
        'unsupported-archive',
        'The file uses an unsupported compression method.',
      )
    if (crc32(out) !== e.crc) throw corrupt('checksum mismatch in ' + e.name)
    this.read_ += out.byteLength
    return out
  }

  async text(name: string): Promise<string | null> {
    const b = await this.read(name)
    if (!b) return null
    // Strip a UTF-8 byte order mark. UTF-16 parts are rare in OOXML; decode them when marked.
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2))
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2))
    return decoder.decode(b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? b.subarray(3) : b)
  }
}

/** Inflate raw deflate data, never producing more than `expected` bytes. */
async function inflate(data: Uint8Array, expected: number, budget: Budget): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined')
    throw new ConversionError('unsupported-archive', 'This environment cannot decompress files.')
  const ds = new DecompressionStream('deflate-raw')
  const writer = ds.writable.getWriter()
  writer.write(data.slice()).catch(() => {})
  writer.close().catch(() => {})
  const reader = ds.readable.getReader()
  const out = new Uint8Array(expected)
  let n = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (n + value.byteLength > expected) {
        reader.cancel().catch(() => {})
        throw new ConversionError(
          'compression-ratio',
          'A part expands beyond its declared size (possible archive bomb) and was rejected.',
        )
      }
      out.set(value, n)
      n += value.byteLength
      budget.check()
    }
  } catch (e) {
    if (e instanceof ConversionError) throw e
    throw corrupt('invalid compressed data')
  }
  if (n !== expected) throw corrupt('size mismatch')
  return out
}

/* ───────────────────────── Writer ───────────────────────── */

export type ZipInput = { name: string; data: Uint8Array | string }

async function deflate(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null
  try {
    const cs = new CompressionStream('deflate-raw')
    const writer = cs.writable.getWriter()
    writer.write(data.slice()).catch(() => {})
    writer.close().catch(() => {})
    const chunks: Uint8Array[] = []
    let total = 0
    const reader = cs.readable.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      total += value.byteLength
    }
    const out = new Uint8Array(total)
    let o = 0
    for (const c of chunks) {
      out.set(c, o)
      o += c.byteLength
    }
    return out
  } catch {
    return null
  }
}

/**
 * Build a ZIP archive. Entries are deflated when the platform supports it and compression helps,
 * otherwise stored. Timestamps are fixed (1980-01-01) so output is deterministic.
 */
export async function writeZip(
  files: ZipInput[],
  options: { compress?: boolean } = {},
): Promise<Uint8Array> {
  const compress = options.compress !== false
  if (files.length > 0xfffe) throw new Error('Too many entries')
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  const seen = new Set<string>()
  for (const f of files) {
    if (!isSafeEntryName(f.name) || seen.has(f.name.toLowerCase()))
      throw new Error('Invalid or duplicate entry name: ' + f.name)
    seen.add(f.name.toLowerCase())
    const name = encoder.encode(f.name)
    const data = typeof f.data === 'string' ? encoder.encode(f.data) : f.data
    const crc = crc32(data)
    let body = data,
      method = 0
    if (compress && data.byteLength > 64) {
      const d = await deflate(data)
      if (d && d.byteLength < data.byteLength) {
        body = d
        method = 8
      }
    }
    if (body.byteLength >= 0xffffffff || offset >= 0xffffffff) throw new Error('Archive too large')
    const local = new Uint8Array(30 + name.byteLength)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true) // UTF-8 names
    lv.setUint16(8, method, true)
    lv.setUint16(10, 0, true)
    lv.setUint16(12, 33, true) // 1980-01-01
    lv.setUint32(14, crc, true)
    lv.setUint32(18, body.byteLength, true)
    lv.setUint32(22, data.byteLength, true)
    lv.setUint16(26, name.byteLength, true)
    lv.setUint16(28, 0, true)
    local.set(name, 30)
    const cd = new Uint8Array(46 + name.byteLength)
    const cv = new DataView(cd.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, method, true)
    cv.setUint16(12, 0, true)
    cv.setUint16(14, 33, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, body.byteLength, true)
    cv.setUint32(24, data.byteLength, true)
    cv.setUint16(28, name.byteLength, true)
    cv.setUint32(42, offset, true)
    cd.set(name, 46)
    parts.push(local, body)
    central.push(cd)
    offset += local.byteLength + body.byteLength
  }
  const cdSize = central.reduce((n, c) => n + c.byteLength, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, files.length, true)
  ev.setUint16(10, files.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)
  const out = new Uint8Array(offset + cdSize + 22)
  let o = 0
  for (const c of [...parts, ...central, end]) {
    out.set(c, o)
    o += c.byteLength
  }
  return out
}
