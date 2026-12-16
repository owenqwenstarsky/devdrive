// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest'
import {
  FRAGMENT_MIME,
  describePaste,
  htmlToText,
  parseTsv,
  parseTsvAsync,
  readTransfer,
  readTransferAsync,
  sanitizeHtml,
  toTsv,
  writeSystem,
  writeTransfer,
} from './clipboard'
import type { Fragment } from './interop/fragments'

function transfer(data: Record<string, string>) {
  return { getData: (t: string) => data[t] ?? '', types: Object.keys(data) }
}

const fragment: Fragment = { v: 1, cells: { rows: [[{ v: '=A1*2', display: '4' }]] } }

describe('clipboard', () => {
  test('prefers native fragments, then HTML, then TSV, then text', () => {
    const all = transfer({
      [FRAGMENT_MIME]: JSON.stringify(fragment),
      'text/html': '<b>4</b>',
      'text/plain': '4',
    })
    expect(readTransfer(all)).toMatchObject({ kind: 'fragment', fragment })
    expect(readTransfer(transfer({ 'text/html': '<p>Hi</p>', 'text/plain': 'Hi' })).kind).toBe('html')
    expect(readTransfer(transfer({ 'text/plain': 'a\tb\n1\t2' }))).toMatchObject({
      kind: 'tsv',
      rows: [
        ['a', 'b'],
        ['1', '2'],
      ],
    })
    expect(readTransfer(transfer({ 'text/plain': 'hello' }))).toMatchObject({
      kind: 'text',
      text: 'hello',
    })
    expect(readTransfer(transfer({})).kind).toBe('empty')
  })

  test('unreadable fragments fall back and are reported', () => {
    const p = readTransfer(transfer({ [FRAGMENT_MIME]: '{broken', 'text/plain': 'x' }))
    expect(p.kind).toBe('text')
    expect(p.notes).toContain('Ignored unreadable DevDrive clipboard data')
  })

  test('paste without formatting uses plain text', () => {
    const p = readTransfer(transfer({ 'text/html': '<h1>Title</h1><p>Body</p>' }), { plain: true })
    expect(p).toMatchObject({ kind: 'text', text: 'Title\nBody' })
    expect(describePaste(p)).toBe('Pasted without formatting.')
  })

  test('sanitizes scripts, styles, handlers and unsafe URLs, keeping simple formatting', () => {
    const dirty =
      '<style>p{color:red}</style><p onclick="steal()" class="x" style="font-weight:700;position:fixed;background:url(x)">Hi ' +
      '<a href="javascript:alert(1)">bad</a> <a href="https://example.com">ok</a></p>' +
      '<script>alert(1)</script><iframe src="https://evil"></iframe><img src="javascript:x"><img src="https://img.test/a.png" alt="A">'
    const r = sanitizeHtml(dirty)
    expect(r.html).not.toMatch(/script|iframe|onclick|javascript|class=|position|url\(/i)
    expect(r.html).toContain('style="font-weight: 700"')
    expect(r.html).toContain('href="https://example.com"')
    expect(r.html).toContain('<img src="https://img.test/a.png" alt="A">')
    expect(r.notes).toEqual(
      expect.arrayContaining([
        'Removed scripts',
        'Removed styles',
        'Removed embedded content',
        'Removed event handlers',
        'Removed unsafe links',
        'Removed images from unsupported sources',
        'Simplified formatting',
      ]),
    )
  })

  test('HTML tables expose rows for grids', () => {
    const p = readTransfer(
      transfer({
        'text/html': '<table><tr><th>Item</th><th>Cost</th></tr><tr><td>Pen</td><td>2</td></tr></table>',
      }),
    )
    expect(p.rows).toEqual([
      ['Item', 'Cost'],
      ['Pen', '2'],
    ])
    expect(htmlToText('<table><tr><td>a</td><td>b</td></tr></table>')).toBe('a\tb')
  })

  test('TSV round-trips quoted tabs, newlines and quotes', () => {
    const rows = [
      ['plain', 'tab\there', 'line\nbreak'],
      ['say "hi"', '', '007'],
    ]
    expect(parseTsv(toTsv(rows))).toEqual(rows)
    expect(parseTsv('a\t\r\nb\tc\r\n')).toEqual([
      ['a', ''],
      ['b', 'c'],
    ])
  })

  test('writes fragment, HTML and text to a DataTransfer', () => {
    const data = new Map<string, string>()
    writeTransfer({ setData: (t, v) => void data.set(t, v) }, { text: '4', html: '<b>4</b>', fragment })
    expect(readTransfer({ getData: (t) => data.get(t) ?? '' }).fragment).toEqual(fragment)
  })

  test('system clipboard embeds the fragment in HTML, which reads back as a fragment', async () => {
    let html = ''
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(public items: Record<string, Blob>) {}
      },
    )
    const clipboard = {
      write: vi.fn(async ([item]: { items: Record<string, Blob> }[]) => {
        html = await item.items['text/html'].text()
      }),
      writeText: vi.fn(),
    } as unknown as Clipboard
    expect(await writeSystem({ text: '4', fragment }, clipboard)).toBe(true)
    expect(readTransfer(transfer({ 'text/html': html, 'text/plain': '4' })).fragment).toEqual(fragment)
    vi.unstubAllGlobals()
  })

  test('large pastes parse in chunks and can be cancelled', async () => {
    const text = Array.from({ length: 5000 }, (_, i) => i + '\tvalue ' + i).join('\n')
    const progress: number[] = []
    const rows = await parseTsvAsync(text, { chunk: 10_000, onProgress: (f) => progress.push(f) })
    expect(rows).toHaveLength(5000)
    expect(rows[4999]).toEqual(['4999', 'value 4999'])
    expect(progress.length).toBeGreaterThan(3)
    expect(progress.at(-1)).toBe(1)
    const abort = new AbortController()
    const pending = parseTsvAsync(text, {
      chunk: 1000,
      signal: abort.signal,
      onProgress: () => abort.abort(),
    })
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    const big = transfer({ 'text/plain': 'x\t'.repeat(600_000) })
    const cancelled = new AbortController()
    cancelled.abort()
    await expect(readTransferAsync(big, { signal: cancelled.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})
