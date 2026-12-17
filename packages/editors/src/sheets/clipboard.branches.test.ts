import { describe, expect, test } from 'vitest'
import { FRAGMENT_MIME, type CellBlock } from '../interop/fragments'
import { applyOps } from '../model/ops'
import { createEngine } from './calc/graph'
import { keyOf, sheetFrom } from './calc/testkit'
import {
  blockFromHTML,
  blockFromText,
  blockToHTML,
  blockToTSV,
  copyBlock,
  literalize,
  pasteOps,
  readClipboard,
} from './clipboard'

const cell = (display: string, extra: Partial<CellBlock['rows'][number][number]> = {}) => ({
  display,
  ...extra,
})

describe('copyBlock', () => {
  test('unknown tab gives an empty block; rects are clipped to the tab', () => {
    const f = sheetFrom({ S: { A1: '1', B1: '', C1: '=A1*2' } }, { rows: 2, cols: 3 })
    f.styles.push({ id: 'b', bold: true })
    f.tabs[0].cells[keyOf(f.tabs[0], 'A2')] = { s: 'b' }
    const e = createEngine(f)
    expect(copyBlock(f, e, 'nope', { r0: 0, c0: 0, r1: 0, c1: 0 })).toEqual({ rows: [] })
    const b = copyBlock(f, e, 't0', { r0: 0, c0: 0, r1: 9, c1: 9 })
    expect(b.origin).toEqual({ tab: 't0', row: 0, col: 0 })
    expect(b.rows).toEqual([
      [{ display: '1', v: '1' }, { display: '' }, { display: '2', v: '=A1*2' }],
      [{ display: '', style: { bold: true } }, { display: '' }, { display: '' }],
    ])
  })
})

describe('text and HTML serialisation', () => {
  test('TSV quotes fields with tabs, newlines and quotes', () => {
    const block = {
      rows: [
        [cell('a\tb'), cell('say "hi"')],
        [cell('x\ny'), cell('plain')],
      ],
    }
    expect(blockToTSV(block)).toBe('"a\tb"\t"say ""hi"""\n"x\ny"\tplain')
  })
  test('HTML escapes text, converts newlines and writes inline styles', () => {
    const html = blockToHTML({
      rows: [
        [
          cell('<a & "b">', { style: { bold: true, italic: true, underline: true, strike: true } }),
          cell('x\ny', { style: { color: '#ff0000', fill: '#00ff00', align: 'center' } }),
          cell('u', { style: { underline: true } }),
          cell('s', { style: { strike: true } }),
          cell('none', { style: { wrap: 'wrap' } }),
        ],
      ],
    })
    expect(html).toBe(
      '<table><tbody><tr>' +
        '<td style="font-weight:bold;font-style:italic;text-decoration:underline line-through">&lt;a &amp; &quot;b&quot;&gt;</td>' +
        '<td style="color:#ff0000;background-color:#00ff00;text-align:center">x<br>y</td>' +
        '<td style="text-decoration:underline">u</td>' +
        '<td style="text-decoration:line-through">s</td>' +
        '<td>none</td>' +
        '</tr></tbody></table>',
    )
  })
})

describe('blockFromText', () => {
  test('CRLF, trailing newline, ragged rows', () => {
    expect(blockFromText('a\tb\r\nc\r\n').rows).toEqual([
      [cell('a', { v: 'a' }), cell('b', { v: 'b' })],
      [cell('c', { v: 'c' }), cell('', { v: '' })],
    ])
    expect(blockFromText('one\n').rows).toEqual([[cell('one', { v: 'one' })]])
    expect(blockFromText('').rows).toEqual([[cell('', { v: '' })]])
  })
})

describe('blockFromHTML', () => {
  test('no table, or a table without rows', () => {
    expect(blockFromHTML('<p>hi</p>')).toBeNull()
    expect(blockFromHTML('<table></table>')).toBeNull()
  })
  test('styles from markup and inline CSS', () => {
    const b = blockFromHTML(
      '<table><tr>' +
        '<td style="font-weight: 700; font-style: italic; color: #AABBCC; background: #112233">a</td>' +
        '<td><strong>b</strong></td><td><em>c</em></td><td style="background-color:#ABCDEF">d</td>' +
        '<td style="color: red">e</td>' +
        '</tr></table>',
    )!
    expect(b.rows[0].map((c) => c.style)).toEqual([
      { bold: true, italic: true, color: '#aabbcc', fill: '#112233' },
      { bold: true },
      { italic: true },
      { fill: '#abcdef' },
      undefined,
    ])
  })
  test('text: scripts, styles, breaks, paragraphs and entities', () => {
    const b = blockFromHTML(
      '<table><tr><td><script>alert(1)</script><style>td{}</style><p>one</p> <div>two</div><br/>three</td>' +
        '<td>&#65;&#x42;&#X43;&amp;&nbsp;&bogus;&#0;&#x110000;&APOS;</td></tr></table>',
    )!
    expect(b.rows[0][0].v).toBe('one\ntwo\nthree')
    expect(b.rows[0][1].v).toBe("ABC& &bogus;&#0;&#x110000;'")
  })
  test('rowspan and colspan fill placeholder cells; rows are padded to the widest', () => {
    const b = blockFromHTML(
      '<table>' +
        '<tr><td rowspan="2" colspan=2>a</td><td>b</td></tr>' +
        '<tr><td>c</td></tr>' +
        '<tr><th>d</th></tr>' +
        '</table>',
    )!
    expect(b.rows.map((r) => r.map((c) => c.v))).toEqual([
      ['a', '', 'b'],
      ['', '', 'c'],
      ['d', '', ''],
    ])
    expect(b.rows[2][0].style).toEqual({ bold: true })
    // A rowspan reaching past the last cell of a row still adds its placeholder at the end.
    const tail = blockFromHTML(
      '<table><tr><td>x</td><td rowspan="2">y</td></tr><tr><td>z</td></tr></table>',
    )!
    expect(tail.rows.map((r) => r.map((c) => c.v))).toEqual([
      ['x', 'y'],
      ['z', ''],
    ])
  })
})

describe('readClipboard', () => {
  test('falls through broken fragments, throwing getters and empty HTML to text', () => {
    const read = (data: Record<string, string>, throwing = false) =>
      readClipboard((mime) => {
        if (throwing && mime === FRAGMENT_MIME) throw new Error('denied')
        return data[mime]
      })
    expect(read({ [FRAGMENT_MIME]: '{not json', 'text/plain': 'x' })!.source).toBe('text')
    expect(read({ [FRAGMENT_MIME]: '{"v":2}', 'text/plain': 'x' })!.source).toBe('text')
    expect(read({ [FRAGMENT_MIME]: 'null', 'text/plain': 'x' })!.source).toBe('text')
    expect(read({ [FRAGMENT_MIME]: '{"v":1}', 'text/plain': 'x' })!.source).toBe('text')
    expect(read({ 'text/plain': 'x' }, true)!.source).toBe('text')
    expect(read({ 'text/html': '<b>no table</b>', 'text/plain': 'y' })!.block.rows[0][0].v).toBe('y')
    expect(read({})).toBeNull()
    const frag = { v: 1, cells: { rows: [[{ v: '1', display: '1' }]] } }
    expect(read({ [FRAGMENT_MIME]: JSON.stringify(frag) })).toMatchObject({
      trusted: true,
      source: 'fragment',
    })
    // Fragments without a cells block are converted (here: a doc paragraph).
    const doc = {
      v: 1,
      doc: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
    }
    expect(read({ [FRAGMENT_MIME]: JSON.stringify(doc) })!.block.rows[0][0].display).toBe('hello')
  })
})

describe('pasteOps', () => {
  const f = () => sheetFrom({ S: { A1: 'old', B1: '5' } }, { rows: 5, cols: 3 })
  test('empty blocks and unknown tabs do nothing', () => {
    expect(
      pasteOps(f(), 'nope', { r: 0, c: 0 }, { rows: [[cell('x')]] }, { mode: 'all', trusted: false })
        .ops,
    ).toEqual([])
    expect(pasteOps(f(), 't0', { r: 1, c: 1 }, { rows: [] }, { mode: 'all', trusted: false })).toEqual({
      ops: [],
      warnings: [],
      rect: { r0: 1, c0: 1, r1: 1, c1: 1 },
    })
    expect(
      pasteOps(f(), 't0', { r: 0, c: 0 }, { rows: [[]] }, { mode: 'all', trusted: false }).ops,
    ).toEqual([])
  })
  test('untrusted cells without raw input paste their display text; one literalized value warns in the singular', () => {
    const file = f()
    const res = pasteOps(
      file,
      't0',
      { r: 0, c: 0 },
      { rows: [[cell('=1+1'), cell('shown')]] },
      { mode: 'all', trusted: false },
    )
    expect(res.warnings).toEqual(['1 pasted value looks like a formula and was kept as text.'])
    const next = applyOps(file, res.ops).root.tabs[0]
    expect(next.cells[keyOf(next, 'A1')]).toEqual({ v: "'=1+1" })
    expect(next.cells[keyOf(next, 'B1')]).toEqual({ v: 'shown' })
  })
  test('trusted cells without raw input clear the target; identical cells are skipped', () => {
    const file = f()
    const res = pasteOps(
      file,
      't0',
      { r: 0, c: 0 },
      { rows: [[cell('ignored'), cell('5', { v: '5' })]] },
      { mode: 'values', trusted: true },
    )
    expect(res.ops).toEqual([
      { t: 'set', p: ['tabs', 't0', 'cells', keyOf(file.tabs[0], 'A1')], v: undefined },
    ])
  })
  test('formats mode keeps values and replaces styles; a fill rect that is not a multiple is ignored', () => {
    const file = f()
    file.styles.push({ id: 'old', italic: true })
    file.tabs[0].cells[keyOf(file.tabs[0], 'A1')].s = 'old'
    const res = pasteOps(
      file,
      't0',
      { r: 0, c: 0 },
      { rows: [[cell('x', { v: 'x', style: { bold: true } }), cell('y', { v: 'y' })]] },
      { mode: 'formats', trusted: true, fillRect: { r0: 0, c0: 0, r1: 0, c1: 2 } },
    )
    expect(res.rect).toEqual({ r0: 0, c0: 0, r1: 0, c1: 1 })
    const next = applyOps(file, res.ops).root
    const t = next.tabs[0]
    expect(t.cells[keyOf(t, 'A1')].v).toBe('old')
    expect(next.styles.find((s) => s.id === t.cells[keyOf(t, 'A1')].s)).toMatchObject({ bold: true })
    expect(t.cells[keyOf(t, 'B1')]).toEqual({ v: '5' })
  })
  test('growing only columns and merges fully inside the paste do not warn about merges', () => {
    const file = f()
    file.tabs[0].merges.push({ id: 'm', r0: 't0r1', c0: 't0c1', r1: 't0r1', c1: 't0c2' })
    file.tabs[0].merges.push({ id: 'x', r0: 'gone', c0: 't0c1', r1: 't0r1', c1: 't0c2' })
    const res = pasteOps(
      file,
      't0',
      { r: 1, c: 1 },
      {
        rows: [
          [cell('a', { v: 'a' }), cell('b', { v: 'b' }), cell('c', { v: 'c' }), cell('d', { v: 'd' })],
        ],
      },
      { mode: 'all', trusted: true },
    )
    expect(res.warnings).toEqual(['Added 2 columns to fit the paste.'])
    const g = applyOps(file, res.ops).root
    expect(g.tabs[0].cols).toHaveLength(5)
  })
})

describe('literalize', () => {
  test('only multi-character input starting with "=" is quoted', () => {
    expect(literalize('=')).toBe('=')
    expect(literalize('=A1')).toBe("'=A1")
    expect(literalize('a=b')).toBe('a=b')
  })
})
