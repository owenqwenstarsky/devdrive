// Edge and error paths of the low-level interop helpers: ZIP reader/writer, XML parser and
// serializer, OPC helpers, colors, limits and report merging.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Budget, ConversionError, limitsWith } from './limits'
import { ReportBuilder } from './report'
import {
  adjustColor,
  attr,
  corePropsXml,
  kids,
  numAttr,
  OpcPackage,
  parseRels,
  parseXml,
  relsXml,
  textEl,
  themeColors,
  themeFonts,
} from './xml'
import { writeZip, ZipReader } from './zip'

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
const messageOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return (e as Error).message
  }
  return undefined
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)
const eocdOf = (b: Uint8Array) => b.length - 22
const centralOf = (b: Uint8Array) => view(b).getUint32(eocdOf(b) + 16, true)

async function stored(name = 'a.xml', data = 'abcdef') {
  return writeZip([{ name, data }], { compress: false })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ZipReader.open rejects malformed directories', () => {
  test('missing end-of-directory record', async () => {
    const zip = await stored()
    const bad = zip.slice()
    view(bad).setUint32(eocdOf(bad), 0, true)
    expect(codeOf(() => ZipReader.open(bad))).toBe('corrupt-archive')
    expect(messageOf(() => ZipReader.open(bad))).toContain('missing directory')
  })

  test('split (multi-disk) archives', async () => {
    const zip = await stored()
    view(zip).setUint16(eocdOf(zip) + 4, 1, true)
    expect(messageOf(() => ZipReader.open(zip))).toBe('Split archives are not supported.')
    const zip2 = await stored()
    view(zip2).setUint16(eocdOf(zip2) + 6, 1, true)
    expect(codeOf(() => ZipReader.open(zip2))).toBe('unsupported-archive')
  })

  test('ZIP64 markers in the end record', async () => {
    for (const [off, value, size] of [
      [10, 0xffff, 16],
      [16, 0xffffffff, 32],
      [12, 0xffffffff, 32],
    ] as const) {
      const zip = await stored()
      if (size === 16) view(zip).setUint16(eocdOf(zip) + off, value, true)
      else view(zip).setUint32(eocdOf(zip) + off, value, true)
      expect(messageOf(() => ZipReader.open(zip))).toBe('ZIP64 archives are not supported.')
    }
  })

  test('ZIP64 markers in a directory entry (compressed size and offset)', async () => {
    for (const off of [20, 42]) {
      const zip = await stored()
      view(zip).setUint32(centralOf(zip) + off, 0xffffffff, true)
      expect(messageOf(() => ZipReader.open(zip))).toBe('ZIP64 archives are not supported.')
    }
  })

  test('directory that does not fit before the end record', async () => {
    const zip = await stored()
    view(zip).setUint32(eocdOf(zip) + 12, 10_000, true)
    expect(messageOf(() => ZipReader.open(zip))).toContain('directory out of range')
  })

  test('a bad directory signature or an entry count beyond the directory', async () => {
    const zip = await stored()
    view(zip).setUint32(centralOf(zip), 0x12345678, true)
    expect(messageOf(() => ZipReader.open(zip))).toContain('bad directory entry')
    const zip2 = await stored()
    view(zip2).setUint16(eocdOf(zip2) + 10, 2, true)
    expect(messageOf(() => ZipReader.open(zip2))).toContain('bad directory entry')
  })

  test('a name that runs past the directory', async () => {
    const zip = await stored()
    view(zip).setUint16(centralOf(zip) + 28, 5000, true)
    expect(messageOf(() => ZipReader.open(zip))).toContain('bad name')
  })

  test('a local header offset outside the file', async () => {
    const zip = await stored()
    view(zip).setUint32(centralOf(zip) + 42, zip.length, true)
    expect(messageOf(() => ZipReader.open(zip))).toContain('entry out of range')
  })

  test('directory entries (names ending in /) are skipped', async () => {
    const zip = await writeZip([
      { name: 'dir/', data: '' },
      { name: 'dir/a.xml', data: '<a/>' },
    ])
    const r = ZipReader.open(zip)
    expect(r.names()).toEqual(['dir/a.xml'])
    expect(r.has('dir/')).toBe(false)
    expect(r.has('/dir/a.xml')).toBe(true)
  })
})

describe('ZipReader.read rejects damaged entries', () => {
  test('a local header with the wrong signature', async () => {
    const zip = await stored()
    // Point the entry at a second, fake local header with a bad signature.
    const v = view(zip)
    v.setUint32(centralOf(zip) + 42, 4, true)
    await expect(ZipReader.open(zip).read('a.xml')).rejects.toThrow('bad local header')
  })

  test('an entry whose data runs past the end of the file', async () => {
    const zip = await stored()
    const v = view(zip)
    v.setUint32(centralOf(zip) + 20, 100_000, true)
    v.setUint32(centralOf(zip) + 24, 100_000, true)
    await expect(ZipReader.open(zip).read('a.xml')).rejects.toThrow('entry truncated')
  })

  test('a stored entry whose sizes disagree', async () => {
    const zip = await stored()
    view(zip).setUint32(centralOf(zip) + 24, 5, true)
    await expect(ZipReader.open(zip).read('a.xml')).rejects.toThrow('size mismatch')
  })

  test('an unsupported compression method', async () => {
    const zip = await stored()
    view(zip).setUint16(centralOf(zip) + 10, 12, true) // bzip2
    await expect(ZipReader.open(zip).read('a.xml')).rejects.toMatchObject({
      code: 'unsupported-archive',
      message: 'The file uses an unsupported compression method.',
    })
  })

  test('invalid deflate data', async () => {
    const zip = await stored()
    view(zip).setUint16(centralOf(zip) + 10, 8, true) // claim deflate over stored bytes
    // Raw "abcdef" is not a valid deflate stream: 'a' = 0x61 → BTYPE 0b00 stored block with a bad
    // LEN/NLEN pair, or reserved type depending on the bits; either way it fails to inflate.
    const local = zip.subarray(30 + 5, 30 + 5 + 6)
    local.set([0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    await expect(ZipReader.open(zip).read('a.xml')).rejects.toThrow('invalid compressed data')
  })

  test('deflate data that ends before the declared size', async () => {
    const data = 'hello '.repeat(100)
    const zip = await writeZip([{ name: 'a.xml', data }])
    expect(ZipReader.open(zip).entry('a.xml')!.method).toBe(8)
    view(zip).setUint32(centralOf(zip) + 24, data.length + 50, true)
    await expect(ZipReader.open(zip).read('a.xml')).rejects.toThrow('size mismatch')
  })

  test('environments without DecompressionStream cannot read deflated entries', async () => {
    const zip = await writeZip([{ name: 'a.xml', data: 'x'.repeat(500) }])
    vi.stubGlobal('DecompressionStream', undefined)
    await expect(ZipReader.open(zip).read('a.xml')).rejects.toMatchObject({
      code: 'unsupported-archive',
      message: 'This environment cannot decompress files.',
    })
  })

  test('decodes UTF-16 big-endian parts', async () => {
    const zip = await writeZip([{ name: 'u.xml', data: new Uint8Array([0xfe, 0xff, 0, 0x6f, 0, 0x6b]) }])
    expect(await ZipReader.open(zip).text('u.xml')).toBe('ok')
    expect(await ZipReader.open(zip).text('missing.xml')).toBeNull()
  })
})

describe('writeZip fallbacks and limits', () => {
  test('stores entries when CompressionStream is unavailable', async () => {
    vi.stubGlobal('CompressionStream', undefined)
    const zip = await writeZip([{ name: 'a.xml', data: 'x'.repeat(500) }])
    const r = ZipReader.open(zip)
    expect(r.entry('a.xml')!.method).toBe(0)
    expect(await r.text('a.xml')).toBe('x'.repeat(500))
  })

  test('stores entries when compression fails', async () => {
    vi.stubGlobal(
      'CompressionStream',
      class {
        constructor() {
          throw new Error('no codec')
        }
      },
    )
    const zip = await writeZip([{ name: 'a.xml', data: 'y'.repeat(500) }])
    expect(ZipReader.open(zip).entry('a.xml')!.method).toBe(0)
  })

  test('keeps data stored when deflating does not shrink it', async () => {
    const noise = new Uint8Array(200).map((_, i) => (i * 7919 + 13) % 251)
    const zip = await writeZip([{ name: 'n.bin', data: noise }])
    const r = ZipReader.open(zip)
    expect(await r.read('n.bin')).toEqual(noise)
  })

  test('refuses more entries than a classic ZIP can hold', async () => {
    const files = new Array(0xffff).fill({ name: 'a', data: '' })
    await expect(writeZip(files)).rejects.toThrow('Too many entries')
  })
})

describe('Budget', () => {
  test('elapsed uses the injected clock', () => {
    let t = 100
    const b = new Budget(limitsWith(), undefined, () => t)
    t = 175
    expect(b.elapsed()).toBe(75)
  })
})

describe('ReportBuilder', () => {
  test('a repeated feature keeps its first note and adopts a later one when it had none', () => {
    const r = new ReportBuilder()
      .approximated('Fonts', 1)
      .approximated('Fonts', 1, 'Substituted')
      .approximated('Fonts', 1, 'Ignored second note')
      .build()
    expect(r.items).toEqual([
      { feature: 'Fonts', status: 'approximated', count: 3, note: 'Substituted' },
    ])
  })
})

describe('parseXml syntax errors', () => {
  test.each([
    ['<?xml version="1.0"', 'unterminated declaration'],
    ['<r><!-- open', 'unterminated comment'],
    ['<r><![CDATA[x', 'unterminated CDATA'],
    ['<![CDATA[x]]><r/>', 'CDATA outside the root element'],
    ['<r></r', 'unterminated end tag'],
    ['<r>< x/></r>', 'empty tag name'],
    ['<r a="1"', 'unterminated tag'],
    ['<r ="1"/>', 'bad attribute'],
    ['<r a/>', 'attribute without value'],
    ['<r a="1/>', 'unterminated attribute'],
    ['<r a="<"/>', '"<" in attribute'],
  ])('%s → %s', (xml, why) => {
    expect(messageOf(() => parseXml(xml))).toBe('The file contains malformed XML (' + why + ').')
  })

  test('allows whitespace around "=" in attributes and text at the end of input', () => {
    const r = parseXml('<r a = "1" b\n=\n\'2\'><t>x</t></r>   ')
    expect(r.attrs).toEqual({ a: '1', b: '2' })
  })

  test('maps namespaces: default without a known prefix, xml namespace and unknown prefixes', () => {
    const r = parseXml(
      '<root xmlns="urn:unknown" xmlns:q="http://www.w3.org/XML/1998/namespace" xmlns:z="urn:z">' +
        '<child q:lang="en" z:k="v" u:x="1"/></root>',
    )
    expect(r.name).toBe('root')
    const c = kids(r)[0]
    expect(c.name).toBe('child')
    expect(c.attrs).toMatchObject({ 'xml:lang': 'en', 'z:k': 'v', 'u:x': '1' })
  })

  test('a default namespace with a canonical prefix gets that prefix', () => {
    const r = parseXml(
      '<theme xmlns="http://schemas.openxmlformats.org/drawingml/2006/main"><t/></theme>',
    )
    expect(r.name).toBe('a:theme')
    expect(kids(r)[0].name).toBe('a:t')
  })

  test('decodes high-plane and private-use numeric references', () => {
    const r = parseXml('<r>&#xE000;&#x1F600;&#xFFFE;</r>')
    expect(r.children[0]).toBe('\ue000\u{1f600}\ufffd')
  })
})

describe('xml helpers', () => {
  test('kids filters a markup-compatibility Choice branch by name', () => {
    const r = parseXml(
      `<r xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:AlternateContent><mc:Choice><a/><b/></mc:Choice></mc:AlternateContent></r>`,
    )
    expect(kids(r, 'b').map((k) => k.name)).toEqual(['b'])
    expect(kids(r).map((k) => k.name)).toEqual(['a', 'b'])
  })

  test('attr and numAttr', () => {
    const r = parseXml('<r a="x" n="12" bad="abc" e=""/>')
    expect(attr(r, 'a')).toBe('x')
    expect(attr(undefined, 'a')).toBeUndefined()
    expect(numAttr(r, 'n')).toBe(12)
    expect(numAttr(r, 'bad')).toBeUndefined()
    expect(numAttr(r, 'e')).toBeUndefined()
  })

  test('textEl writes empty text as a self-closing element', () => {
    expect(textEl('w:t', '')).toBe('<w:t/>')
    expect(textEl('w:t', ' a')).toBe('<w:t xml:space="preserve"> a</w:t>')
  })

  test('corePropsXml with and without a title', () => {
    expect(corePropsXml('Plan & <b>')).toContain('<dc:title>Plan &amp; &lt;b&gt;</dc:title>')
    expect(corePropsXml()).not.toContain('dc:title')
  })

  test('parseRels skips relationships without an id and fills in missing type and target', () => {
    const rels = parseRels(
      '<Relationships><Relationship Type="t" Target="x.xml"/><Relationship Id="r2"/></Relationships>',
      'word/document.xml',
    )
    expect([...rels.keys()]).toEqual(['r2'])
    expect(rels.get('r2')).toMatchObject({ type: '', external: false })
  })

  test('themeFonts falls back to undefined for empty typefaces', () => {
    const theme = parseXml(
      `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme><a:majorFont><a:latin typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`,
    )
    expect(themeFonts(theme)).toEqual({ major: undefined, minor: 'Calibri' })
    expect(themeFonts(null)).toEqual({ major: undefined, minor: undefined })
  })

  test('themeColors skips entries without a usable color', () => {
    const theme = parseXml(
      `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme><a:dk1><a:sysClr val="windowText"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1></a:clrScheme></a:themeElements></a:theme>`,
    )
    expect(themeColors(theme)).toEqual({ lt1: '#ffffff' })
  })

  test('OpcPackage.main skips non-document and external relationships', async () => {
    const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
    const zip = await writeZip([
      {
        name: '_rels/.rels',
        data: relsXml([
          { id: 'r0', type: REL + 'extended-properties', target: 'docProps/app.xml' },
          { id: 'r1', type: REL + 'officeDocument', target: 'https://x.example/doc', external: true },
          { id: 'r2', type: REL + 'officeDocument', target: 'word/document.xml' },
        ]),
      },
    ])
    const pkg = new OpcPackage(ZipReader.open(zip), new Budget())
    expect(await pkg.main()).toBe('word/document.xml')
    expect(await pkg.related('', 'missing-kind')).toBeUndefined()
  })

  test('OpcPackage.has, xml of missing parts and empty part names', async () => {
    const zip = await writeZip([{ name: 'a.xml', data: '<a/>' }])
    const pkg = new OpcPackage(ZipReader.open(zip), new Budget())
    expect(pkg.has('a.xml')).toBe(true)
    expect(pkg.has('b.xml')).toBe(false)
    expect(await pkg.xml('b.xml')).toBeNull()
    expect(await pkg.xml(null)).toBeNull()
    expect((await pkg.xml('a.xml'))!.name).toBe('a')
  })
})

describe('adjustColor', () => {
  test('greens and blues as the dominant channel', () => {
    expect(adjustColor('#00ff00', {})).toBe('#00ff00')
    expect(adjustColor('#0000ff', {})).toBe('#0000ff')
    expect(adjustColor('#ff0080', {})).toBe('#ff0080')
  })

  test('light colors (l > 0.5) round-trip', () => {
    expect(adjustColor('#ff8080', {})).toBe('#ff8080')
    expect(adjustColor('#80ff80', {})).toBe('#80ff80')
  })

  test('lumOff, Excel tints and shades', () => {
    expect(adjustColor('#808080', { lumOff: 0.2 })).toBe('#b3b3b3')
    expect(adjustColor('#808080', { xlTint: 0.5 })).toBe('#c0c0c0')
    expect(adjustColor('#808080', { xlTint: -0.5 })).toBe('#404040')
    expect(adjustColor('#808080', { shade: 0.5 })).toBe('#404040')
    expect(adjustColor('#ff0000', { lumMod: 0.5, lumOff: 0.1 })).toBe('#b30000')
  })
})
