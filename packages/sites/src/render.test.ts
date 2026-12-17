// @vitest-environment node
import { describe, expect, test } from 'vitest'
import { renderMarkdown, renderSite, safeUrl, THEME } from './render'
import { SANDBOX, SITE_CSP, siteHeaders } from './headers'
import { bytesOf, formatOf, siteAddress, slugify, slugPattern } from './rules'

describe('renderSite', () => {
  test('HTML passes through byte for byte', () => {
    const html = '<!doctype html><title>x</title><script>alert(1)</script>\n'
    expect(renderSite({ format: 'html', source: html, title: 'Ignored' })).toBe(html)
  })
  test('Markdown becomes a complete themed document with an escaped title', () => {
    const page = renderSite({ format: 'markdown', source: '# Hi', title: 'A <b> & "c"' })
    expect(page.startsWith('<!doctype html>')).toBe(true)
    expect(page).toContain('<meta charset="utf-8">')
    expect(page).toContain('<meta name="viewport"')
    expect(page).toContain('<title>A &lt;b&gt; &amp; &quot;c&quot;</title>')
    expect(page).toContain('<style>' + THEME + '</style>')
    expect(page).toContain('<main><h1>Hi</h1></main>')
    expect(page).toContain('prefers-color-scheme:dark')
  })
})

describe('renderMarkdown', () => {
  test('GitHub-flavoured tables, task lists, strikethrough, autolinks and footnotes', () => {
    const html = renderMarkdown(
      '| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n- [ ] todo\n\n~~gone~~ https://example.com\n\nNote[^1]\n\n[^1]: foot\n',
    )
    expect(html).toContain('<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>')
    expect(html).toContain('<input type="checkbox" checked disabled> done')
    expect(html).toContain('<input type="checkbox" disabled> todo')
    expect(html).toContain('<del>gone</del>')
    expect(html).toContain('<a href="https://example.com">https://example.com</a>')
    expect(html).toContain('<section data-footnotes class="footnotes">')
  })
  test('raw HTML is shown as text and unsafe links are dropped', () => {
    const html = renderMarkdown(
      '<script>alert(1)</script>\n\nhi <img src=x onerror=alert(1)> [bad](javascript:alert(1)) [ok](https://a.b/)',
    )
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).toContain('&#x3C;script>alert(1)&#x3C;/script>')
    expect(html).toContain('<a href="">bad</a>')
    expect(html).toContain('<a href="https://a.b/">ok</a>')
    expect(renderMarkdown('![x](javascript:alert(1)) ![y](/pic.png)')).toBe(
      '<p><img src="" alt="x"> <img src="/pic.png" alt="y"></p>',
    )
  })
  test('safe URLs keep relative paths and allowed protocols', () => {
    for (const ok of ['/a', 'a/b:c', '?q=a:b', '#x:y', 'https://a', 'MAILTO:x@y', 'irc://h'])
      expect(safeUrl(ok)).toBe(ok)
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:x', ' javascript:x'])
      expect(safeUrl(bad)).toBe('')
  })
  test('fenced code with a known language is highlighted', () => {
    const html = renderMarkdown('```ts\nconst a = 1\n```')
    expect(html).toContain('<code class="hljs language-ts">')
    expect(html).toContain('<span class="hljs-keyword">const</span>')
  })
  test('unknown languages, plain fences and inline code stay plain', () => {
    expect(renderMarkdown('```nonsense\n<x>\n```')).toContain(
      '<code class="language-nonsense">&#x3C;x>\n</code>',
    )
    expect(renderMarkdown('```\nplain\n```')).toContain('<pre><code>plain\n</code></pre>')
    expect(renderMarkdown('use `x`')).toContain('<code>x</code>')
    expect(renderMarkdown('```ts\n```')).toBe('<pre><code class="hljs language-ts"></code></pre>')
  })
})

describe('headers', () => {
  test('pages are sandboxed without same-origin access', () => {
    expect(SANDBOX).toContain('allow-scripts')
    expect(SANDBOX).not.toContain('allow-same-origin')
    expect(SITE_CSP).toBe('sandbox ' + SANDBOX.join(' '))
    expect(siteHeaders({ etag: '"x"' })).toEqual({
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': SITE_CSP,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-cache',
      etag: '"x"',
    })
    expect(siteHeaders()['content-type']).toBe('text/html; charset=utf-8')
  })
})

describe('rules', () => {
  test('slugs', () => {
    for (const ok of ['a', '0', 'team-notes', 'x'.repeat(63)]) expect(slugPattern.test(ok)).toBe(true)
    for (const bad of ['', '-a', 'A', 'a_b', 'a/b', 'x'.repeat(64), '_health'])
      expect(slugPattern.test(bad)).toBe(false)
    expect(slugify('Team Notes 2027!')).toBe('team-notes-2027')
    expect(slugify('  Café — déjà vu  ')).toBe('cafe-deja-vu')
    expect(slugify('!!!')).toBe('site')
    const long = slugify('a'.repeat(62) + ' b')
    expect(long).toBe('a'.repeat(62))
    expect(slugPattern.test(long)).toBe(true)
  })
  test('formats from file names', () => {
    expect(formatOf('a.md')).toBe('markdown')
    expect(formatOf('A.MARKDOWN')).toBe('markdown')
    expect(formatOf('index.html')).toBe('html')
    expect(formatOf('x.htm')).toBe('html')
    expect(formatOf('x.txt')).toBeNull()
    expect(formatOf('md')).toBe('markdown')
  })
  test('sizes and addresses', () => {
    expect(bytesOf('é')).toBe(2)
    expect(siteAddress('https://sites.example.ts.net/', 'owen', 'notes')).toBe(
      'https://sites.example.ts.net/owen/notes',
    )
  })
})
