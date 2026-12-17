// @vitest-environment jsdom
// Clipboard edge cases: system clipboard fallbacks, unreadable transfers, oversized and large
// pastes, HTML without a DOM (server), sanitizer details and TSV corner cases.
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  describePaste,
  FRAGMENT_MIME,
  htmlToText,
  LARGE_PASTE,
  MAX_PASTE,
  parseFragment,
  parseTsv,
  parseTsvAsync,
  PasteTooLarge,
  readTransfer,
  readTransferAsync,
  sanitizeHtml,
  tableRows,
  writeSystem,
} from './clipboard'

afterEach(() => vi.unstubAllGlobals())

const transfer = (data: Record<string, string>) => ({ getData: (t: string) => data[t] ?? '' })

describe('writing to the system clipboard', () => {
  test('without a clipboard nothing is written', async () => {
    expect(await writeSystem({ text: 'x' }, undefined)).toBe(false)
  })

  test('plain text uses writeText; HTML without ClipboardItem falls back to text', async () => {
    const writeText = vi.fn(async () => {})
    const clipboard = { writeText } as unknown as Clipboard
    expect(await writeSystem({ text: 'a' }, clipboard)).toBe(true)
    vi.stubGlobal('ClipboardItem', undefined)
    expect(await writeSystem({ text: 'b', html: '<b>b</b>' }, clipboard)).toBe(true)
    expect(writeText.mock.calls).toEqual([['a'], ['b']])
  })

  test('a refused write reports failure', async () => {
    const clipboard = {
      writeText: async () => Promise.reject(new Error('denied')),
    } as unknown as Clipboard
    expect(await writeSystem({ text: 'a' }, clipboard)).toBe(false)
  })

  test('the default clipboard is the browser one', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    expect(await writeSystem({ text: 'nav' })).toBe(true)
    expect(writeText).toHaveBeenCalledWith('nav')
  })
})

describe('reading', () => {
  test('missing data and throwing getData read as empty', () => {
    expect(readTransfer(null)).toEqual({ kind: 'empty', text: '', notes: [] })
    const throwing = {
      getData: () => {
        throw new Error('denied')
      },
    }
    expect(readTransfer(throwing).kind).toBe('empty')
  })

  test('plain pastes of HTML-only or fragment-only data', () => {
    expect(readTransfer(transfer({ 'text/html': '<p>Hi</p>' }), { plain: true })).toEqual({
      kind: 'text',
      text: 'Hi',
      notes: ['Pasted without formatting'],
    })
    expect(readTransfer(transfer({ [FRAGMENT_MIME]: '{}' }), { plain: true })).toEqual({
      kind: 'empty',
      text: '',
      notes: ['Pasted without formatting'],
    })
  })

  test('fragments must be version 1 with content', () => {
    expect(parseFragment('{"v":2,"doc":{}}')).toBeNull()
    expect(parseFragment('{"v":1}')).toBeNull()
    expect(parseFragment('null')).toBeNull()
    expect(parseFragment('{"v":1,"chart":{}}')).toEqual({ v: 1, chart: {} })
    // HTML carrying an unreadable embedded fragment is pasted as HTML.
    const p = readTransfer(transfer({ 'text/html': '<div data-devdrive-fragment="nope">x</div>' }))
    expect(p.kind).toBe('html')
    expect(p.text).toBe('x')
  })

  test('oversized pastes are refused', async () => {
    const huge = { getData: (t: string) => (t === 'text/plain' ? 'x'.repeat(MAX_PASTE + 1) : '') }
    const e = await readTransferAsync(huge).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(PasteTooLarge)
    expect((e as Error).message).toBe('This paste is too large (20 MB).')
  })

  test('large pastes: tabular text parses in chunks, other content reads directly', async () => {
    const tsv = 'a\tb\n'.repeat(Math.ceil(LARGE_PASTE / 4))
    const progress: number[] = []
    const p = await readTransferAsync(transfer({ 'text/plain': tsv }), {
      onProgress: (f) => progress.push(f),
    })
    expect(p.kind).toBe('tsv')
    expect(p.rows).toHaveLength(Math.ceil(LARGE_PASTE / 4))
    expect(p.notes).toEqual([])
    expect(progress.at(-1)).toBe(1)
    const plain = await readTransferAsync(transfer({ 'text/plain': tsv, 'text/html': '<p>x</p>' }), {
      plain: true,
    })
    expect(plain.notes).toEqual(['Pasted without formatting'])
    const html = await readTransferAsync(transfer({ 'text/plain': tsv, 'text/html': '<p>x</p>' }))
    expect(html.kind).toBe('html')
    const words = await readTransferAsync(transfer({ 'text/plain': 'x'.repeat(LARGE_PASTE) }))
    expect(words.kind).toBe('text')
    expect(await readTransferAsync(null)).toMatchObject({ kind: 'empty' })
  })

  test('describePaste is silent without notes', () => {
    expect(describePaste({ kind: 'text', text: 'x', notes: [] })).toBeNull()
    expect(describePaste({ kind: 'text', text: 'x', notes: ['A', 'B'] })).toBe('A. B.')
  })
})

describe('HTML', () => {
  test('sanitizer drops comments, repeated elements, empty styles and unsafe images', () => {
    const r = sanitizeHtml(
      '<p>x<!-- c --></p><p style="width: 10px; nonsense" data-x="1">a<br></p><iframe></iframe><iframe></iframe>' +
        '<img src="ftp://x"><video src="https://x/v.mp4"></video><a href="https://ok">ok</a>' +
        '<p style="color: url(x)">b</p><p style="color: ' +
        'r'.repeat(120) +
        '">c</p>',
    )
    expect(r.html).not.toContain('<!--')
    expect(r.html).not.toContain('data-x')
    expect(r.html).not.toContain('style')
    expect(r.html).not.toContain('<img')
    expect(r.html).toContain('href="https://ok"')
    expect(r.notes).toEqual([
      'Removed embedded content (2)',
      'Removed media',
      'Removed images from unsupported sources',
      'Simplified formatting',
    ])
    // Non-image sources are removed without counting them as images.
    expect(sanitizeHtml('<audio src="https://x"></audio><source src="https://x">').html).toBe('<source>')
  })

  test('stylesheets in the head are reported', () => {
    const r = sanitizeHtml(
      '<html><head><style>p{}</style><link rel="stylesheet" href="x.css"></head><body><p>x</p></body></html>',
    )
    expect(r.notes).toEqual(['Removed styles (2)'])
  })

  test('text and tables from HTML', () => {
    expect(
      htmlToText('<script>x</script><p>a<br>b</p><table><tr><td>1</td><th>2</th></tr></table>'),
    ).toBe('a\nb\n1\t2')
    expect(tableRows('<p>&lt;table&gt;</p>')).toBeNull()
    expect(tableRows('<p>no tables</p>')).toBeNull()
    expect(tableRows('<tablet>not a table</tablet>')).toBeNull()
  })

  test('without a DOM, HTML becomes escaped text', () => {
    vi.stubGlobal('DOMParser', undefined)
    expect(
      htmlToText(
        '<style>p{}</style><p>a &amp; b</p><div>c<br/>d</div><table><tr><td>1</td><th>2</th></tr></table>&nbsp;&lt;&gt;&quot;&#39;',
      ),
    ).toBe('a & b\nc\nd\n1\t2\t\n <>"\'')
    expect(sanitizeHtml('<b onclick="x">1 &lt; 2</b>')).toEqual({
      html: '1 &lt; 2',
      notes: ['Pasted as plain text'],
    })
    expect(tableRows('<table><tr><td>1</td></tr></table>')).toBeNull()
    // Embedded fragments cannot be read without a DOM either.
    const p = readTransfer(transfer({ 'text/html': '<div data-devdrive-fragment="{}">x</div>' }))
    expect(p.kind).toBe('html')
  })
})

describe('TSV', () => {
  test('text after a closing quote is kept; CRLF separates rows', () => {
    expect(parseTsv('"a"b\tc')).toEqual([['ab', 'c']])
    expect(parseTsv('a\r\nb')).toEqual([['a'], ['b']])
  })

  test('a chunk boundary in the last line parses to the end', async () => {
    expect(await parseTsvAsync('a\tb\nc\td', { chunk: 5 })).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ])
    expect(await parseTsvAsync('')).toEqual([])
  })
})
