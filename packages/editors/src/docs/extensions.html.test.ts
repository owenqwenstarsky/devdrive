// @vitest-environment jsdom
// Schema value helpers, HTML parsing/rendering of the custom marks and nodes, and Markdown rendering.
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import type { RichNode } from '../model/richtext'
import { docExtensions, knownFont, luminance, toHex, toPoints } from './extensions'

const editors: Editor[] = []
afterEach(() => {
  while (editors.length) editors.pop()!.destroy()
})

/** A real editor loaded from HTML (runs every parseHTML rule). */
function fromHtml(html: string) {
  const e = new Editor({
    element: document.createElement('div'),
    extensions: docExtensions(),
    content: html,
  })
  editors.push(e)
  return e
}
function fromJson(content: RichNode) {
  const e = new Editor({ element: document.createElement('div'), extensions: docExtensions(), content })
  editors.push(e)
  return e
}
const json = (e: Editor) => e.getJSON() as RichNode
const first = (e: Editor) => json(e).content![0]
const marksOf = (e: Editor) => first(e).content?.[0]?.marks ?? []

describe('toHex', () => {
  it('normalizes hex, rgb(a) and named colors and rejects anything else', () => {
    expect(toHex('#ABC')).toBe('#aabbcc')
    expect(toHex(' #A1B2C3 ')).toBe('#a1b2c3')
    expect(toHex('#a1b2c3ff')).toBe('#a1b2c3')
    expect(toHex('#a1b2c300')).toBeNull() // fully transparent
    expect(toHex('rgb(255, 0, 16)')).toBe('#ff0010')
    expect(toHex('rgb(300 0 0)')).toBe('#ff0000') // clamped
    expect(toHex('rgba(1, 2, 3, 0.5)')).toBe('#010203')
    expect(toHex('rgba(1, 2, 3, 0)')).toBeNull()
    expect(toHex('rgb(1 2 3 / 0%)')).toBeNull()
    expect(toHex('Grey')).toBe('#808080')
    expect(toHex('teal')).toBeNull()
    expect(toHex('red; background: url(x)')).toBeNull()
    expect(toHex(42)).toBeNull()
    expect(toHex(null)).toBeNull()
  })
})

describe('luminance, knownFont and toPoints', () => {
  it('computes relative luminance', () => {
    expect(luminance('#000000')).toBe(0)
    expect(luminance('#ffffff')).toBeCloseTo(1)
    expect(luminance('#010101')).toBeGreaterThan(0) // low channel branch
    expect(luminance('#ff0000')).toBeCloseTo(0.2126)
  })

  it('accepts only supported font families (first of a CSS list, quotes stripped)', () => {
    expect(knownFont('"Times New Roman", serif')).toBe('Times New Roman')
    expect(knownFont("'arial'")).toBe('Arial')
    expect(knownFont('Comic Sans MS')).toBeNull()
    expect(knownFont('')).toBeNull()
    expect(knownFont(12)).toBeNull()
  })

  it('reads point sizes from numbers and pt/px strings within 1..400', () => {
    expect(toPoints(12)).toBe(12)
    expect(toPoints(0)).toBeNull()
    expect(toPoints(401)).toBeNull()
    expect(toPoints('11pt')).toBe(11)
    expect(toPoints('16px')).toBe(12)
    expect(toPoints('15px')).toBe(11.5) // rounded to half points
    expect(toPoints(' 14 ')).toBe(14)
    expect(toPoints('0.5pt')).toBeNull()
    expect(toPoints('2em')).toBeNull()
    expect(toPoints(undefined)).toBeNull()
  })
})

describe('paragraph formatting attributes', () => {
  it('parses alignment, line height and left indent from pasted HTML', () => {
    const e = fromHtml(
      '<p style="text-align: center; line-height: 1.5; margin-left: 48px">A</p>' +
        '<p style="text-align: left; line-height: 20px; margin-left: 0">B</p>' +
        '<p style="line-height: 9">C</p>',
    )
    const [a, b, c] = json(e).content!
    expect(a.attrs).toMatchObject({ textAlign: 'center', lineHeight: 1.5, indent: 36 })
    expect(b.attrs).toMatchObject({ textAlign: null, lineHeight: null, indent: null })
    expect(c.attrs?.lineHeight).toBe(5) // clamped
  })

  it('renders every paragraph attribute as inline style or data attributes', () => {
    const e = fromJson({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: {
            textAlign: 'right',
            lineHeight: 2,
            spaceBefore: 6,
            spaceAfter: 900,
            indent: 36,
            indentRight: 18,
            firstLineIndent: -18,
            tabStops: [72, 144],
          },
          content: [{ type: 'text', text: 'x' }],
        },
        {
          type: 'paragraph',
          attrs: { spaceBefore: 0, tabStops: [] },
          content: [{ type: 'text', text: 'y' }],
        },
      ],
    })
    const html = e.getHTML()
    expect(html).toContain('text-align: right')
    expect(html).toContain('line-height: 2')
    expect(html).toContain('padding-top: 6pt')
    expect(html).toContain('padding-bottom: 500pt')
    expect(html).toContain('margin-left: 36pt')
    expect(html).toContain('margin-right: 18pt')
    expect(html).toContain('text-indent: -18pt')
    expect(html).toContain('data-tabs="72 144"')
    // A zero space before still renders (null means "inherit the style").
    expect(html).toContain('padding-top: 0pt')
    expect(html.match(/data-tabs/g)?.length).toBe(1)
  })
})

describe('text style, highlight, sub/superscript marks', () => {
  it('parses span styles and <font color> and drops unknown values', () => {
    let e = fromHtml(
      '<p><span style="color: rgb(255, 0, 0); font-family: Georgia; font-size: 16px">x</span></p>',
    )
    expect(marksOf(e)).toEqual([
      { type: 'textStyle', attrs: { color: '#ff0000', fontFamily: 'Georgia', fontSize: '12pt' } },
    ])
    e = fromHtml('<p><font color="blue">x</font></p>')
    expect(marksOf(e)).toEqual([
      { type: 'textStyle', attrs: { color: '#0000ff', fontFamily: null, fontSize: null } },
    ])
    // A plain span with nothing supported is not a text style.
    e = fromHtml('<p><span style="font-family: Wingdings">x</span></p>')
    expect(marksOf(e)).toEqual([])
  })

  it('renders only safe text style values', () => {
    const e = fromJson({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'a',
              marks: [
                {
                  type: 'textStyle',
                  attrs: { color: '#123456', fontFamily: 'Verdana', fontSize: '18pt' },
                },
              ],
            },
            {
              type: 'text',
              text: 'b',
              marks: [
                { type: 'textStyle', attrs: { color: 'evil()', fontFamily: 'Evil', fontSize: 'big' } },
              ],
            },
          ],
        },
      ],
    })
    const html = e.getHTML()
    // (jsdom normalizes the serialized colour to rgb())
    expect(html).toContain('color: rgb(18, 52, 86)')
    expect(html).toContain('font-family: Verdana')
    expect(html).toContain('font-size: 18pt')
    expect(html).not.toContain('evil')
    expect(html).not.toContain('Evil')
  })

  it('parses highlights from mark, data-color and background-color, ignoring white', () => {
    let e = fromHtml('<p><mark data-color="#00ff00">x</mark></p>')
    expect(marksOf(e)).toEqual([{ type: 'highlight', attrs: { color: '#00ff00' } }])
    e = fromHtml('<p><mark>x</mark></p>')
    expect(marksOf(e)).toEqual([{ type: 'highlight', attrs: { color: '#fff3a3' } }])
    e = fromHtml('<p><span style="background-color: #ff0000">x</span></p>')
    expect(marksOf(e)).toEqual([{ type: 'highlight', attrs: { color: '#ff0000' } }])
    e = fromHtml('<p><span style="background-color: white">x</span></p>')
    expect(marksOf(e)).toEqual([])
    e = fromJson({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'x', marks: [{ type: 'highlight', attrs: { color: 'bad' } }] },
          ],
        },
      ],
    })
    expect(e.getHTML()).toContain(
      '<mark data-color="#fff3a3" style="background-color: rgb(255, 243, 163);">x</mark>',
    )
  })

  it('parses sub/superscript from tags and vertical-align and keeps them exclusive', () => {
    let e = fromHtml(
      '<p><sub>a</sub><sup>b</sup><span style="vertical-align: sub">c</span><span style="vertical-align: super">d</span><span style="vertical-align: middle">e</span></p>',
    )
    const names = first(e).content!.map((n) => n.marks?.map((m) => m.type) ?? [])
    expect(names).toEqual([['subscript'], ['superscript'], ['subscript'], ['superscript'], []])
    expect(e.getHTML()).toContain('<sub>a</sub><sup>b</sup>')
    // A footnote reference <sup> is not superscript text.
    e = fromHtml('<p>x<sup class="footnote-ref" data-id="f1" data-note="See"></sup></p>')
    expect(first(e).content![1]).toMatchObject({
      type: 'footnoteReference',
      attrs: { id: 'f1', note: 'See' },
    })
  })
})

describe('suggestion marks', () => {
  it('parse from HTML and render with an author title', () => {
    // (<del data-suggestion> is not asserted: StarterKit's strike rule shadows it, reported as a bug.)
    const e = fromHtml(
      '<p><ins data-suggestion="s1">a</ins><span class="suggest-format" data-suggestion="s3">c</span></p>',
    )
    expect(first(e).content!.map((n) => n.marks![0].type)).toEqual(['insertion', 'formatChange'])
    const json = fromJson({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'a',
              marks: [{ type: 'insertion', attrs: { id: 's1', authorName: 'Ann' } }],
            },
            {
              type: 'text',
              text: 'b',
              marks: [{ type: 'deletion', attrs: { id: 's2', author: 'u2' } }],
            },
            { type: 'text', text: 'c', marks: [{ type: 'formatChange', attrs: { id: 's3' } }] },
          ],
        },
      ],
    })
    const html = json.getHTML()
    expect(html).toContain(
      '<ins class="suggest-ins" data-suggestion="s1" title="Ann suggested this">a</ins>',
    )
    expect(html).toContain(
      '<del class="suggest-del" data-suggestion="s2" title="u2 suggested this">b</del>',
    )
    expect(html).toContain('class="suggest-format" data-suggestion="s3" title="Someone suggested this"')
  })

  it('renders block suggestion attributes', () => {
    const e = fromJson({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { suggestion: { type: 'insertion', id: 's9' } },
          content: [{ type: 'text', text: 'x' }],
        },
        {
          type: 'paragraph',
          attrs: { suggestion: { type: 'deletion' } },
          content: [{ type: 'text', text: 'y' }],
        },
        {
          type: 'paragraph',
          attrs: { suggestion: { id: 'no-type' } },
          content: [{ type: 'text', text: 'z' }],
        },
      ],
    })
    const html = e.getHTML()
    expect(html).toContain('data-suggested="insertion" data-suggestion="s9"')
    expect(html).toContain('data-suggested="deletion" data-suggestion=""')
    expect(html.match(/data-suggested/g)?.length).toBe(2)
  })
})

describe('block nodes from HTML', () => {
  it('parses page and section breaks and block IDs, and renders title/subtitle/breaks', () => {
    // (Title/subtitle and hr.page-break parse rules are shadowed by paragraph/horizontalRule;
    // reported as a bug, so not asserted here.)
    const e = fromHtml(
      '<p data-id="b0000000001">T</p><div data-type="page-break"></div>' +
        '<div data-type="section-break" data-kind="continuous"></div><div data-type="section-break"></div>' +
        '<p data-id="not valid">x</p>',
    )
    const content = json(e).content!
    expect(content.map((n) => n.type)).toEqual([
      'paragraph',
      'pageBreak',
      'sectionBreak',
      'sectionBreak',
      'paragraph',
    ])
    expect(content[0].attrs?.id).toBe('b0000000001')
    expect(content[2].attrs?.kind).toBe('continuous')
    expect(content[3].attrs?.kind).toBe('nextPage')
    // Invalid IDs are not parsed (the block ID plugin assigns fresh ones on the next change).
    expect(content[4].attrs?.id).toBeNull()
    e.commands.setContent({
      type: 'doc',
      content: [
        { type: 'title', content: [{ type: 'text', text: 'T' }] },
        { type: 'subtitle', content: [{ type: 'text', text: 'S' }] },
        { type: 'pageBreak' },
        { type: 'sectionBreak', attrs: { kind: 'continuous' } },
        { type: 'sectionBreak' },
      ],
    })
    const html = e.getHTML()
    expect(html).toContain('role="heading" aria-level="1"')
    expect(html).toContain('class="doc-subtitle"')
    expect(html).toContain('aria-label="Section break (continuous)"')
    expect(html).toContain('aria-label="Section break"')
    expect(html).toContain('aria-label="Page break"')
  })

  it('parses images, rejecting script URLs and keeping only valid asset IDs', () => {
    const id = '0123abcd-0000-4000-8000-000000000001'
    const e = fromHtml(
      `<img src="https://x/a.png" alt="A" title="T" width="120" height="80">` +
        `<img src="ignored" data-item="${id}">` +
        `<img src="x" data-item="nope">` +
        `<img src=" javascript:alert(1)">`,
    )
    const imgs = json(e).content!.filter((n) => n.type === 'image')
    expect(imgs.length).toBe(3)
    expect(imgs[0].attrs).toMatchObject({
      src: 'https://x/a.png',
      alt: 'A',
      title: 'T',
      width: 120,
      height: 80,
    })
    expect(imgs[1].attrs).toMatchObject({ item: id, width: null, height: null })
    expect(imgs[2].attrs).toMatchObject({ item: null })
    const html = fromJson({
      type: 'doc',
      content: [{ type: 'image', attrs: { item: id, alt: 'pic', wrap: 'left', align: 'right' } }],
    }).getHTML()
    expect(html).toContain(`data-item="${id}"`)
    expect(html).toContain('data-wrap="left" data-align="right"')
  })

  it('parses figures, contents, references, citations, bibliography, mentions and embeds', () => {
    const e = fromHtml(
      '<figure><img src="https://x/a.png"><figcaption>Cap</figcaption></figure>' +
        '<nav data-type="toc"></nav>' +
        '<p>a<span class="doc-bookmark" data-id="bk1" aria-label="Bookmark: Here"></span>' +
        '<span class="doc-bookmark" data-id="bk2"></span>' +
        '<cite class="doc-citation" data-key="k1">(X)</cite>' +
        '<cite class="doc-citation">(Y)</cite>' +
        '<span data-type="mention">@bob</span></p>' +
        '<section data-type="bibliography"></section><div data-type="embed"></div>',
    )
    const content = json(e).content!
    expect(content.map((n) => n.type)).toEqual([
      'figure',
      'tableOfContents',
      'paragraph',
      'bibliography',
      'embed',
    ])
    expect(content[0].content!.map((n) => n.type)).toEqual(['image', 'figcaption'])
    const inline = content[2].content!
    expect(inline.map((n) => n.type)).toEqual([
      'text',
      'bookmark',
      'bookmark',
      'citation',
      'citation',
      'mention',
    ])
    expect(inline[1].attrs).toEqual({ id: 'bk1', name: 'Here' })
    expect(inline[2].attrs).toEqual({ id: 'bk2', name: '' })
    expect(inline[3].attrs?.key).toBe('k1')
    expect(inline[4].attrs?.key).toBe('')
  })

  it('renders static HTML and plain text for references, citations, mentions and embeds', () => {
    const e = fromJson({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'See' },
            { type: 'bookmark', attrs: { id: 'bk1', name: 'Spot' } },
            { type: 'crossReference', attrs: { target: 'bk1' } },
            { type: 'crossReference', attrs: {} },
            { type: 'citation', attrs: { key: 'k', author: 'Smith; Jones', year: '2020', page: '4' } },
            { type: 'footnoteReference', attrs: { id: 'f1', note: 'n' } },
            { type: 'mention', attrs: { id: 'u', label: 'bob' } },
            { type: 'mention', attrs: { id: 'u' } },
          ],
        },
        { type: 'embed', attrs: { src: 'x', title: 'Video' } },
        { type: 'embed', attrs: {} },
      ],
    })
    const html = e.getHTML()
    expect(html).toContain('aria-label="Bookmark: Spot"')
    expect(html).toContain('<a class="doc-xref" href="#bk1"></a>')
    expect(html).toContain('<cite class="doc-citation" data-key="k">(Smith, 2020, p. 4)</cite>')
    expect(html).toContain('<sup class="footnote-ref" data-id="f1" data-note="n"></sup>')
    expect(html).toContain('>@bob</span>')
    expect(html).toContain('>@</span>')
    expect(html).toContain('>Video</div>')
    expect(html).toContain('>Embedded content</div>')
    expect(e.getText()).toContain('See[bk1][](Smith, 2020, p. 4)@bob@')
  })
})

describe('static HTML of live blocks', () => {
  it('serializes contents and bibliography as their placeholder containers', () => {
    const e = fromJson({
      type: 'doc',
      content: [{ type: 'tableOfContents', attrs: { depth: 2 } }, { type: 'bibliography' }],
    })
    const html = e.getHTML()
    expect(html).toContain('<nav depth="2" data-type="toc" class="doc-toc" aria-label="Contents"></nav>')
    expect(html).toContain('<section data-type="bibliography" class="doc-bibliography"></section>')
  })
})

describe('table formatting attributes', () => {
  it('parses and renders cell background/vertical align and table borders', () => {
    const e = fromHtml(
      '<table data-borders="none" data-border-color="#ff0000"><tbody><tr>' +
        '<td style="background-color: rgb(0, 0, 255); vertical-align: middle"><p>a</p></td>' +
        '<td data-background="#00ff00" style="vertical-align: top"><p>b</p></td>' +
        '<th><p>c</p></th></tr></tbody></table>',
    )
    const table = json(e).content![0]
    expect(table.attrs).toMatchObject({ borders: 'none', borderColor: '#ff0000' })
    const cells = table.content![0].content!
    expect(cells[0].attrs).toMatchObject({ background: '#0000ff', valign: 'middle' })
    expect(cells[1].attrs).toMatchObject({ background: '#00ff00', valign: null })
    expect(cells[2].attrs).toMatchObject({ background: null, valign: null })
    const html = e.getHTML()
    expect(html).toContain('data-borders="none"')
    expect(html).toContain('--cell-border: #ff0000')
    expect(html).toContain('data-background="#0000ff"')
    expect(html).toContain('vertical-align: middle')
  })
})

describe('Markdown rendering of custom nodes', () => {
  it('renders title, image, figure, footnote and citation; drops layout-only nodes', () => {
    const id = '0123abcd-0000-4000-8000-000000000001'
    const e = fromJson({
      type: 'doc',
      content: [
        { type: 'title', content: [{ type: 'text', text: 'Big' }] },
        { type: 'subtitle', content: [{ type: 'text', text: 'Small' }] },
        { type: 'image', attrs: { src: 'https://x/a.png', alt: 'a [b]' } },
        { type: 'image', attrs: { item: id } },
        { type: 'image', attrs: { src: 'blob:local' } },
        { type: 'image', attrs: {} },
        {
          type: 'figure',
          content: [
            { type: 'image', attrs: { src: 'https://x/f.png', alt: 'F' } },
            { type: 'figcaption', content: [{ type: 'text', text: 'Caption' }] },
          ],
        },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Note' },
            { type: 'footnoteReference', attrs: { note: 'source' } },
            { type: 'footnoteReference', attrs: {} },
            { type: 'citation', attrs: { author: 'Lee' } },
            { type: 'bookmark', attrs: { id: 'bk' } },
            { type: 'crossReference', attrs: { target: 'bk' } },
          ],
        },
        { type: 'pageBreak' },
        { type: 'sectionBreak' },
        { type: 'tableOfContents' },
        { type: 'bibliography' },
      ],
    })
    const md = e.markdown!.serialize(e.getJSON() as never)
    expect(md).toContain('# Big')
    expect(md).toContain('Small')
    expect(md).toContain('![a b](https://x/a.png)')
    expect(md).toContain(`![](devdrive:${id})`)
    expect(md).not.toContain('blob:')
    expect(md).toContain('![F](https://x/f.png)')
    expect(md).toContain('*Caption*')
    expect(md).toContain('Note (source)(Lee)')
  })
})
