import { describe, expect, test } from 'vitest'
import { Budget, ConversionError, limitsWith } from './limits'
import { ReportBuilder } from './report'
import {
  adjustColor,
  child,
  decodeEntities,
  descendants,
  el,
  esc,
  hexColor,
  kids,
  NS_URI,
  OpcPackage,
  parseRels,
  parseXml,
  path,
  relsPath,
  relsXml,
  resolvePart,
  scanPackage,
  textEl,
  textOf,
  themeColors,
} from './xml'
import { writeZip, ZipReader } from './zip'

const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    if (e instanceof ConversionError) return e.code
    throw e
  }
}

describe('parseXml', () => {
  test('parses elements, attributes, text, CDATA and comments', () => {
    const root = parseXml(
      '<?xml version="1.0"?>\n<!-- c --><r a="1" b=\'two\'><x>hi &amp; bye</x><y/><z><![CDATA[<raw>]]></z></r>',
    )
    expect(root.name).toBe('r')
    expect(root.attrs).toEqual({ a: '1', b: 'two' })
    expect(textOf(child(root, 'x'))).toBe('hi & bye')
    expect(child(root, 'y')).toEqual({ name: 'y', attrs: {}, children: [] })
    expect(textOf(child(root, 'z'))).toBe('<raw>')
  })

  test('decodes only predefined entities and numeric references', () => {
    expect(decodeEntities('&lt;&gt;&amp;&quot;&apos;&#65;&#x42;')).toBe('<>&"\'AB')
    expect(decodeEntities('&#0;')).toBe('�')
    expect(codeOf(() => decodeEntities('&nbsp;'))).toBe('xml-syntax')
    expect(codeOf(() => parseXml('<a>&custom;</a>'))).toBe('xml-syntax')
  })

  test.each([
    '<!DOCTYPE r [<!ENTITY x "boom">]><r>&x;</r>',
    '<?xml version="1.0"?><!DOCTYPE r SYSTEM "http://example.invalid/r.dtd"><r/>',
    '<!ENTITY lol "lol"><r/>',
    '<r><!ELEMENT r ANY></r>',
  ])('rejects DTD and entity declarations: %s', (xml) => {
    expect(codeOf(() => parseXml(xml))).toBe('xml-dtd')
  })

  test('rejects a billion-laughs payload without expanding it', () => {
    const lol =
      '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;">]><lolz>&lol2;</lolz>'
    expect(codeOf(() => parseXml(lol))).toBe('xml-dtd')
  })

  test('enforces depth, node and attribute limits', () => {
    const deep = '<a>'.repeat(300) + '</a>'.repeat(300)
    expect(codeOf(() => parseXml(deep))).toBe('xml-depth')
    const budget = new Budget(limitsWith({ xmlNodes: 50 }))
    expect(codeOf(() => parseXml('<r>' + '<x/>'.repeat(60) + '</r>', { budget }))).toBe('xml-nodes')
    const attrs = Array.from({ length: 600 }, (_, i) => `a${i}="1"`).join(' ')
    expect(codeOf(() => parseXml(`<r ${attrs}/>`))).toBe('xml-nodes')
  })

  test.each([
    ['<a><b></a>', 'mismatched'],
    ['<a>', 'unclosed'],
    ['<a/><b/>', 'two roots'],
    ['<a x=1/>', 'unquoted'],
    ['<a x="1" x="2"/>', 'duplicate attribute'],
    ['text<a/>', 'text outside'],
    ['', 'empty'],
  ])('rejects malformed XML %s (%s)', (xml) => {
    expect(codeOf(() => parseXml(xml))).toBe('xml-syntax')
  })

  test('canonicalizes namespace prefixes', () => {
    const root = parseXml(
      `<doc:document xmlns:doc="${NS_URI.w}" xmlns:rel="${NS_URI.r}"><doc:body><doc:p rel:id="rId1"/></doc:body></doc:document>`,
    )
    expect(root.name).toBe('w:document')
    const p = path(root, 'w:body', 'w:p')!
    expect(p.attrs['r:id']).toBe('rId1')
    // Strict namespace and default namespace for SpreadsheetML.
    const sheet = parseXml(
      '<s:worksheet xmlns:s="http://purl.oclc.org/ooxml/spreadsheetml/main"><s:sheetData/></s:worksheet>',
    )
    expect(sheet.name).toBe('worksheet')
    expect(kids(sheet)[0].name).toBe('sheetData')
    const unknown = parseXml('<q:x xmlns:q="urn:other"/>')
    expect(unknown.name).toBe('q:x')
  })

  test('keeps significant whitespace only in text elements', () => {
    const root = parseXml(`<w:r xmlns:w="${NS_URI.w}">  <w:t> </w:t>  </w:r>`)
    expect(root.children).toHaveLength(1)
    expect(textOf(root)).toBe(' ')
  })

  test('resolves markup compatibility to the fallback branch', () => {
    const root = parseXml(
      `<r xmlns:mc="${NS_URI.mc}"><mc:AlternateContent><mc:Choice Requires="x"><new/></mc:Choice><mc:Fallback><old/></mc:Fallback></mc:AlternateContent><plain/></r>`,
    )
    expect(kids(root).map((k) => k.name)).toEqual(['old', 'plain'])
    const noFallback = parseXml(
      `<r xmlns:mc="${NS_URI.mc}"><mc:AlternateContent><mc:Choice Requires="x"><only/></mc:Choice></mc:AlternateContent></r>`,
    )
    expect(kids(noFallback).map((k) => k.name)).toEqual(['only'])
    expect(descendants(root, 'new')).toHaveLength(0)
  })
})

describe('serializer', () => {
  test('escapes text and drops invalid characters', () => {
    expect(esc('a<b>&"c"\u0001')).toBe('a&lt;b&gt;&amp;&quot;c&quot;')
    expect(el('x', { a: 'q"', b: undefined, c: true, d: 0 }, esc('t'))).toBe(
      '<x a="q&quot;" c="1" d="0">t</x>',
    )
    expect(el('y')).toBe('<y/>')
    expect(textEl('w:t', ' pad ')).toBe('<w:t xml:space="preserve"> pad </w:t>')
  })

  test('serialized output parses back to the same text', () => {
    const tricky = 'Ü <tag> & "quotes" \'apos\' 😀'
    const root = parseXml(el('r', { v: tricky }, textEl('t', tricky)))
    expect(root.attrs.v).toBe(tricky)
    expect(textOf(root)).toBe(tricky)
  })
})

describe('relationships', () => {
  test('resolves targets relative to the source part', () => {
    expect(relsPath('word/document.xml')).toBe('word/_rels/document.xml.rels')
    expect(relsPath('')).toBe('_rels/.rels')
    expect(resolvePart('ppt/slides/slide1.xml', '../media/image1.png')).toBe('ppt/media/image1.png')
    expect(resolvePart('word/document.xml', '/word/styles.xml')).toBe('word/styles.xml')
    expect(resolvePart('word/document.xml', '../../../etc/passwd')).toBeNull()
  })

  test('parses relationships and keeps external targets unresolved', () => {
    const xml = relsXml([
      { id: 'rId1', type: 'http://x/styles', target: 'styles.xml' },
      { id: 'rId2', type: 'http://x/hyperlink', target: 'https://example.com/a', external: true },
      { id: 'rId3', type: 'http://x/image', target: '../../../../escape.png' },
    ])
    const rels = parseRels(xml, 'word/document.xml')
    expect(rels.get('rId1')).toEqual({
      id: 'rId1',
      type: 'http://x/styles',
      target: 'word/styles.xml',
      external: false,
    })
    expect(rels.get('rId2')!.external).toBe(true)
    expect(rels.get('rId2')!.target).toBe('https://example.com/a')
    expect(rels.has('rId3')).toBe(false)
  })
})

describe('colors', () => {
  test('normalizes and adjusts colors', () => {
    expect(hexColor('FF0000')).toBe('#ff0000')
    expect(hexColor('80FF0000')).toBe('#ff0000')
    expect(hexColor('red')).toBeUndefined()
    expect(adjustColor('#808080', { lumMod: 0 })).toBe('#000000')
    expect(adjustColor('#000000', { tint: 0 })).toBe('#ffffff')
    expect(adjustColor('#ff0000', {})).toBe('#ff0000')
  })

  test('reads theme color schemes', () => {
    const theme = parseXml(
      `<a:theme xmlns:a="${NS_URI.a}"><a:themeElements><a:clrScheme name="x"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:accent1><a:srgbClr val="4472C4"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`,
    )
    expect(themeColors(theme)).toEqual({ dk1: '#000000', accent1: '#4472c4' })
  })
})

describe('scanPackage', () => {
  test('reports macros, active content and external resources without fetching them', async () => {
    const rels = relsXml([
      { id: 'rId1', type: 'http://x/officeDocument', target: 'word/document.xml' },
      {
        id: 'rId2',
        type: 'http://x/attachedTemplate',
        target: 'https://example.invalid/t.dotm',
        external: true,
      },
      { id: 'rId3', type: 'http://x/hyperlink', target: 'https://example.invalid/', external: true },
    ])
    const zip = await writeZip([
      { name: '_rels/.rels', data: rels },
      { name: 'word/vbaProject.bin', data: new Uint8Array([1, 2, 3]) },
      { name: 'word/activeX/activeX1.xml', data: '<x/>' },
      { name: 'word/embeddings/oleObject1.bin', data: new Uint8Array(4) },
      { name: 'word/embeddings/Sheet1.xlsx', data: new Uint8Array(4) },
      { name: '_xmlsignatures/sig1.xml', data: '<s/>' },
      { name: 'customXml/item1.xml', data: '<c/>' },
    ])
    const budget = new Budget()
    const pkg = new OpcPackage(ZipReader.open(zip, budget), budget)
    const report = new ReportBuilder()
    const fetchCalls: unknown[] = []
    const original = globalThis.fetch
    globalThis.fetch = ((...args: unknown[]) => {
      fetchCalls.push(args)
      return Promise.reject(new Error('no network'))
    }) as typeof fetch
    try {
      await scanPackage(pkg, report)
    } finally {
      globalThis.fetch = original
    }
    expect(fetchCalls).toHaveLength(0)
    const items = Object.fromEntries(report.build().items.map((i) => [i.feature, i]))
    expect(items['Macros']).toMatchObject({ status: 'unsupported', count: 1 })
    expect(items['ActiveX controls']).toMatchObject({ status: 'unsupported', count: 1 })
    expect(items['Embedded objects (OLE)']).toMatchObject({ status: 'unsupported', count: 1 })
    expect(items['Digital signatures']).toMatchObject({ count: 1 })
    expect(items['Custom XML data']).toMatchObject({ count: 1 })
    // The hyperlink is handled by the format converters; only the template counts here.
    expect(items['External resources']).toMatchObject({ status: 'unsupported', count: 1 })
    // Nothing macro-related was ever read.
    expect(pkg.zip.bytesRead).toBe(new TextEncoder().encode(rels).length)
  })
})
