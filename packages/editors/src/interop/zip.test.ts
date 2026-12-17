import { describe, expect, test } from 'vitest'
import { Budget, ConversionError, isSafeEntryName, limitsWith } from './limits'
import { crc32, writeZip, ZipReader } from './zip'

const enc = new TextEncoder()

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (e) {
    if (e instanceof ConversionError) return e.code
    throw e
  }
  return undefined
}

/** Replace every occurrence of `from` with `to` (same length) in a copy of `bytes`. */
function patch(bytes: Uint8Array, from: string, to: string) {
  const a = enc.encode(from),
    b = enc.encode(to)
  expect(a.length).toBe(b.length)
  const out = bytes.slice()
  let hits = 0
  for (let i = 0; i + a.length <= out.length; i++)
    if (a.every((x, k) => out[i + k] === x)) {
      out.set(b, i)
      hits++
    }
  expect(hits).toBeGreaterThan(0)
  return out
}

/** Offset of the first central directory header. */
const centralOffset = (bytes: Uint8Array) => {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return v.getUint32(bytes.length - 22 + 16, true)
}

describe('crc32', () => {
  test('matches the standard check value', () => {
    expect(crc32(enc.encode('123456789'))).toBe(0xcbf43926)
    expect(crc32(new Uint8Array())).toBe(0)
  })
})

describe('zip round trip', () => {
  test('stored and deflated entries read back exactly', async () => {
    const big = 'hello world '.repeat(500)
    const bin = new Uint8Array(300).map((_, i) => (i * 37) & 255)
    for (const compress of [true, false]) {
      const zip = await writeZip(
        [
          { name: 'a.txt', data: 'short' },
          { name: 'dir/big.xml', data: big },
          { name: 'dir/ünïcode.bin', data: bin },
        ],
        { compress },
      )
      const r = ZipReader.open(zip)
      expect(r.names()).toEqual(['a.txt', 'dir/big.xml', 'dir/ünïcode.bin'])
      expect(await r.text('a.txt')).toBe('short')
      expect(await r.text('DIR/BIG.XML')).toBe(big)
      expect(await r.read('dir/ünïcode.bin')).toEqual(bin)
      expect(await r.read('missing')).toBeNull()
      expect(r.entry('dir/big.xml')!.method).toBe(compress ? 8 : 0)
      expect(r.bytesRead).toBe(5 + big.length + 300)
    }
  })

  test('output is deterministic', async () => {
    const files = [{ name: 'x.xml', data: '<a>' + 'b'.repeat(1000) + '</a>' }]
    expect(await writeZip(files)).toEqual(await writeZip(files))
  })

  test('strips a UTF-8 byte order mark and decodes UTF-16', async () => {
    const utf16 = new Uint8Array([0xff, 0xfe, 0x68, 0, 0x69, 0])
    const zip = await writeZip([
      { name: 'bom.xml', data: new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('<a/>')]) },
      { name: 'u16.xml', data: utf16 },
    ])
    const r = ZipReader.open(zip)
    expect(await r.text('bom.xml')).toBe('<a/>')
    expect(await r.text('u16.xml')).toBe('hi')
  })

  test('reading never modifies the input bytes', async () => {
    const zip = await writeZip([{ name: 'a.xml', data: 'x'.repeat(5000) }])
    const copy = zip.slice()
    const r = ZipReader.open(zip)
    await r.read('a.xml')
    expect(zip).toEqual(copy)
  })

  test('writer refuses unsafe and duplicate names', async () => {
    await expect(writeZip([{ name: '../evil', data: '' }])).rejects.toThrow()
    await expect(
      writeZip([
        { name: 'a.xml', data: '' },
        { name: 'A.xml', data: '' },
      ]),
    ).rejects.toThrow()
  })
})

describe('zip safety limits', () => {
  test('rejects files that are not ZIP archives', () => {
    expect(codeOf(() => ZipReader.open(enc.encode('PK? no, just text and more text here')))).toBe(
      'unsupported-archive',
    )
  })

  test('rejects oversized input before reading it', async () => {
    const zip = await writeZip([{ name: 'a.xml', data: 'x'.repeat(2000) }], { compress: false })
    expect(codeOf(() => ZipReader.open(zip, new Budget(limitsWith({ inputBytes: 1000 }))))).toBe(
      'input-too-large',
    )
  })

  test('rejects a compression-ratio bomb from its declared sizes', async () => {
    // 4 MB of zeros deflates to a few KB: a ratio far above any real document part.
    const zip = await writeZip([{ name: 'bomb.xml', data: new Uint8Array(4 * 1024 * 1024) }])
    expect(zip.length).toBeLessThan(64 * 1024)
    expect(codeOf(() => ZipReader.open(zip))).toBe('compression-ratio')
  })

  test('a lying size header cannot expand beyond its declared size', async () => {
    const zip = await writeZip([{ name: 'a.xml', data: new Uint8Array(100_000) }])
    const v = new DataView(zip.buffer)
    const cd = centralOffset(zip)
    v.setUint32(cd + 24, 1000, true) // claim 1000 bytes uncompressed
    const r = ZipReader.open(zip)
    await expect(r.read('a.xml')).rejects.toMatchObject({ code: 'compression-ratio' })
  })

  test('rejects entries over the per-entry limit', async () => {
    const zip = await writeZip([{ name: 'a.xml', data: 'x'.repeat(5000) }])
    expect(codeOf(() => ZipReader.open(zip, new Budget(limitsWith({ entryBytes: 4000 }))))).toBe(
      'entry-too-large',
    )
  })

  test('stops when the total expanded size passes the budget', async () => {
    const files = [1, 2, 3].map((i) => ({ name: i + '.xml', data: 'y'.repeat(3000) }))
    const r = ZipReader.open(await writeZip(files), new Budget(limitsWith({ totalBytes: 7000 })))
    await r.read('1.xml')
    await r.read('2.xml')
    await expect(r.read('3.xml')).rejects.toMatchObject({ code: 'archive-too-large' })
  })

  test('rejects archives with too many entries', async () => {
    const files = Array.from({ length: 12 }, (_, i) => ({ name: 'p' + i + '.xml', data: '<a/>' }))
    const zip = await writeZip(files)
    expect(codeOf(() => ZipReader.open(zip, new Budget(limitsWith({ entries: 10 }))))).toBe(
      'too-many-entries',
    )
    expect(ZipReader.open(zip).names()).toHaveLength(12)
  })

  test.each([
    ['../x.xml', 'aa/x.xml'],
    ['/abs.xml', 'xabs.xml'],
    ['C:/w.xml', 'CC/w.xml'],
    ['a\\b.xml', 'aa/b.xml'],
    ['a/./b.xml', 'a/xx/b.xml'],
  ])('rejects the path traversal name %s', async (evil, safe) => {
    const zip = await writeZip([{ name: safe, data: 'z' }], { compress: false })
    const bad = patch(zip, safe, evil.length === safe.length ? evil : evil.padEnd(safe.length, '_'))
    expect(codeOf(() => ZipReader.open(bad))).toBe('unsafe-path')
  })

  test('rejects duplicate names (case-insensitive)', async () => {
    const zip = await writeZip(
      [
        { name: 'a.xml', data: '1' },
        { name: 'b.xml', data: '2' },
      ],
      { compress: false },
    )
    expect(codeOf(() => ZipReader.open(patch(zip, 'b.xml', 'A.xml')))).toBe('duplicate-entry')
  })

  test('rejects encrypted entries', async () => {
    const zip = await writeZip([{ name: 'a.xml', data: 'secret' }], { compress: false })
    new DataView(zip.buffer).setUint16(centralOffset(zip) + 8, 0x0801, true)
    expect(codeOf(() => ZipReader.open(zip))).toBe('encrypted')
  })

  test('detects corrupted data with CRC-32', async () => {
    const zip = await writeZip([{ name: 'a.xml', data: 'abcdef' }], { compress: false })
    const bad = patch(zip, 'abcdef', 'abcdeg')
    await expect(ZipReader.open(bad).read('a.xml')).rejects.toMatchObject({ code: 'corrupt-archive' })
  })

  test('rejects ZIP64 markers', async () => {
    const zip = await writeZip([{ name: 'a.xml', data: 'q' }], { compress: false })
    new DataView(zip.buffer).setUint32(centralOffset(zip) + 24, 0xffffffff, true)
    expect(codeOf(() => ZipReader.open(zip))).toBe('unsupported-archive')
  })

  test('stops on the time budget and on cancellation', async () => {
    const zip = await writeZip([{ name: 'a.xml', data: '<a/>' }])
    let t = 0
    const budget = new Budget(limitsWith({ timeMs: 1000 }), undefined, () => t)
    const r = ZipReader.open(zip, budget)
    t = 5000
    await expect(r.read('a.xml')).rejects.toMatchObject({ code: 'time' })
    const ac = new AbortController()
    const r2 = ZipReader.open(zip, new Budget(undefined, ac.signal))
    ac.abort()
    await expect(r2.read('a.xml')).rejects.toMatchObject({ code: 'aborted' })
  })
})

describe('isSafeEntryName', () => {
  test('accepts normal OPC names and rejects unsafe ones', () => {
    for (const ok of ['word/document.xml', '[Content_Types].xml', '_rels/.rels', 'a b/c.xml'])
      expect(isSafeEntryName(ok)).toBe(true)
    for (const bad of ['', '../a', 'a/../b', '/a', 'C:a', 'a\\b', 'a\u0000b', './a', 'x'.repeat(2000)])
      expect(isSafeEntryName(bad)).toBe(false)
  })
})
