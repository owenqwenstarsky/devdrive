// @vitest-environment node
// Reading pushed archives: tars DevDrive writes and ones made by other tools, gzip, ZIP, and damaged or
// oversized input. Everything is built in memory.
import { crc32, deflateRawSync, gzipSync } from 'node:zlib'
import { describe, expect, test, vi } from 'vitest'
import { readArchive } from './archive'
import { FILE_LIMIT, PUSH_LIMIT } from './rules'
import { entry, padding, tarBlob, trailer } from './tar'

const text = (s: string) => new Blob([s])
const pack = async (files: Record<string, string>) =>
  Buffer.from(
    await tarBlob(Object.entries(files).map(([path, s]) => ({ path, file: text(s) }))).arrayBuffer(),
  )
/** Delivers bytes in small, uneven pieces, as a network does. */
async function* pieces(data: Uint8Array, size = 333) {
  for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size)
}
async function read(data: Uint8Array, size?: number) {
  const out: Record<string, string | null> = {}
  for await (const f of readArchive(pieces(data, size))) out[f.path] = f.data && f.data.toString()
  return out
}
/** A raw tar header, for entry types DevDrive never writes. */
function raw(path: string, type: string, size = 0, edit?: (h: Buffer) => void) {
  const h = Buffer.from(entry(path, size)[0])
  h.write(type, 156, 'latin1')
  edit?.(h)
  h.write('        ', 148)
  const sum = h.reduce((a, b) => a + b, 0)
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
  return h
}
const block = (data: string) => Buffer.concat([Buffer.from(data), padding(Buffer.byteLength(data))])

/** A minimal ZIP writer. `attributes` is the external attributes field, `flags` the general flags. */
function zip(files: { path: string; data: string; attributes?: number; flags?: number }[]) {
  const local: Buffer[] = []
  const central: Buffer[] = []
  let at = 0
  for (const f of files) {
    const name = Buffer.from(f.path)
    const data = Buffer.from(f.data)
    const packed = deflateRawSync(data)
    const common = Buffer.alloc(26)
    common.writeUInt16LE(20, 0)
    common.writeUInt16LE(0x800 | (f.flags ?? 0), 2)
    common.writeUInt16LE(8, 4)
    common.writeUInt32LE(crc32(data), 10)
    common.writeUInt32LE(packed.length, 14)
    common.writeUInt32LE(data.length, 18)
    common.writeUInt16LE(name.length, 22)
    const head = Buffer.concat([Buffer.from('PK\x03\x04'), common, name, packed])
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(f.attributes ?? 0, 6)
    tail.writeUInt32LE(at, 10)
    central.push(Buffer.concat([Buffer.from('PK\x01\x02'), Buffer.from([20, 3]), common, tail, name]))
    local.push(head)
    at += head.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 0, 'latin1')
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...local, directory, end])
}

const LONG = 'a-folder-with-a-long-name/'.repeat(9) + 'file.js'
const files = {
  'index.html': '<h1>é</h1>',
  'empty.txt': '',
  'exactly.bin': 'x'.repeat(512),
  [LONG]: 'long',
  ['n'.repeat(180) + '.js']: 'no slash to split at',
  ['日本語'.repeat(30) + '/ページ.html']: 'wide',
}

describe('tar', () => {
  test('what tarBlob packs comes back, plain and gzipped, however it’s split up', async () => {
    const tar = await pack(files)
    expect(tar.length % 512).toBe(0)
    expect(await read(tar)).toEqual(files)
    expect(await read(tar, 1)).toEqual(files)
    expect(await read(gzipSync(tar), 50)).toEqual(files)
    expect(await read(tar, 1e9)).toEqual(files)
  })
  test('folders are skipped, links are reported without content', async () => {
    const tar = Buffer.concat([
      raw('./', '5'),
      raw('dir/', '0'),
      raw('link', '2'),
      raw('hard', '1'),
      raw('old.txt', '\0', 2),
      block('hi'),
      trailer(),
    ])
    expect(await read(tar)).toEqual({ link: null, hard: null, 'old.txt': 'hi' })
  })
  test('GNU long names, global pax headers and binary sizes are understood', async () => {
    const tar = Buffer.concat([
      raw('pax_global_header', 'g', 9),
      block('9 comment'),
      raw('././@LongLink', 'L', LONG.length + 1),
      block(LONG + '\0'),
      raw('short', '0', 4),
      block('data'),
      raw('binary-size', '0', 0, (h) => {
        h.fill(0, 124, 136)
        h[124] = 0x80
        h[135] = 3
      }),
      block('abc'),
      trailer(),
    ])
    expect(await read(tar)).toEqual({ [LONG]: 'data', 'binary-size': 'abc' })
  })
  test('blocks after the end are read and ignored', async () => {
    expect(await read(Buffer.concat([await pack({ a: '1' }), Buffer.alloc(20480)]))).toEqual({ a: '1' })
  })
  test('damaged and foreign data is refused with a reason', async () => {
    const tar = await pack({ 'a.txt': 'hello' })
    const refuses = (data: Uint8Array, message: RegExp) =>
      expect(read(data)).rejects.toMatchObject({
        status: 400,
        message: expect.stringMatching(message),
      })
    await refuses(new Uint8Array(), /empty/)
    await refuses(Buffer.from('<!doctype html>'.repeat(50)), /isn’t a tar/)
    await refuses(tar.subarray(0, 300), /ends early/)
    await refuses(tar.subarray(0, 514), /ends early/)
    await refuses(Buffer.concat([raw('x', 'x', 5), block('zzzzz')]), /header is damaged/)
    await refuses(raw('x', 'x', 2000000), /too long/)
    const gz = gzipSync(tar)
    await refuses(gz.subarray(0, 40), /gzip data is damaged/)
    gz[20] ^= 0xff
    await refuses(gz, /damaged|tar/)
  })
  test('size limits stop before the content is read', async () => {
    const consumed = vi.fn()
    const big = async function* () {
      yield raw('big.bin', '0', FILE_LIMIT + 1)
      consumed()
      yield Buffer.alloc(1)
    }
    await expect(readArchive(big()).next()).rejects.toMatchObject({ status: 413, code: 'too_large' })
    expect(consumed).not.toHaveBeenCalled()
    // A small gzip that unpacks to more than a site may hold.
    const each = Buffer.concat([raw('zeros', '0', 24000000), Buffer.alloc(24000000)])
    expect(each.length % 512).toBe(0)
    const bomb = gzipSync(Buffer.concat(Array(5).fill(each)), { level: 1 })
    expect(bomb.length).toBeLessThan(PUSH_LIMIT / 10)
    await expect(read(bomb, 65536)).rejects.toMatchObject({
      status: 413,
      message: 'A site can be at most 100 MB',
    })
  })
  test('a failed upload fails the read', async () => {
    const tar = gzipSync(await pack({ a: 'x'.repeat(5000) }))
    const cut = async function* () {
      yield tar.subarray(0, 20)
      throw new Error('connection lost')
    }
    const all = async () => {
      for await (const _ of readArchive(cut()));
    }
    await expect(all()).rejects.toThrow('connection lost')
  })
})

describe('ZIP', () => {
  test('files come back; folders are skipped and links reported', async () => {
    const data = zip([
      { path: 'out/', data: '' },
      { path: 'out/index.html', data: '<p>hi</p>' },
      { path: 'out/é.js', data: 'x'.repeat(5000) },
      { path: 'out/link', data: 'index.html', attributes: (0o120777 << 16) >>> 0 },
    ])
    expect(await read(data)).toEqual({
      'out/index.html': '<p>hi</p>',
      'out/é.js': 'x'.repeat(5000),
      'out/link': null,
    })
  })
  test('unsafe, protected and damaged ZIPs are refused', async () => {
    const refuses = (data: Buffer) => expect(read(data)).rejects.toMatchObject({ status: 400 })
    await refuses(zip([{ path: '../up.txt', data: 'x' }]))
    await refuses(zip([{ path: 'secret.txt', data: 'x', flags: 1 }]))
    await refuses(Buffer.from('PK\x03\x04 and nothing else'))
    const bad = zip([{ path: 'a.txt', data: 'hello hello hello' }])
    bad.fill(0xff, 36, 42)
    await refuses(bad)
  })
})
