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
  test('unsafe links and images written in Markdown are dropped', () => {
    const html = renderMarkdown('[bad](javascript:alert(1)) [ok](https://a.b/)')
    expect(html).toContain('<a href="">bad</a>')
    expect(html).toContain('<a href="https://a.b/">ok</a>')
    expect(renderMarkdown('![x](javascript:alert(1)) ![y](/pic.png)')).toBe(
      '<p><img src="" alt="x"> <img src="/pic.png" alt="y"></p>',
    )
  })
  test('images can be data URLs, but links and other data can’t', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo='
    expect(renderMarkdown(`![x](${png}) ![y][r]\n\n[r]: ${png}`)).toBe(
      `<p><img src="${png}" alt="x"> <img src="${png}" alt="y"></p>`,
    )
    expect(renderMarkdown('![x](DATA:image/svg+xml,%3Csvg/%3E)')).toContain('src="DATA:image/svg+xml')
    expect(renderMarkdown(`[x](${png})`)).toBe('<p><a href="">x</a></p>')
    expect(renderMarkdown('![x](data:text/html,hi)')).toBe('<p><img src="" alt="x"></p>')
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

describe('HTML in Markdown', () => {
  test('styles and scripts are kept as written, blank lines included', () => {
    const css = '<style>\nh1 > a { color: red }\n\n    *_x_* { top: 0 }\n</style>'
    const js = '<script type="module">\nif (1 < 2 && 3) go()\n\nrun()\n</script>'
    expect(renderMarkdown(css + '\n\n# Hi\n\n' + js)).toBe(css + '\n<h1>Hi</h1>\n' + js)
  })
  test('blocks, inline tags and attributes are kept, with Markdown between blank lines', () => {
    expect(renderMarkdown('<div class="card" onclick="go()">\n\n**bold**\n\n</div>')).toBe(
      '<div class="card" onclick="go()">\n<p><strong>bold</strong></p>\n</div>',
    )
    expect(renderMarkdown('Press <kbd>K</kbd> <!-- note -->now')).toBe(
      '<p>Press <kbd>K</kbd> <!-- note -->now</p>',
    )
  })
  test('HTML in code stays text', () => {
    expect(renderMarkdown('`<b>`\n\n```\n<svg>\n```\n\n    <svg>\n')).toBe(
      '<p><code>&#x3C;b></code></p>\n<pre><code>&#x3C;svg>\n</code></pre>\n' +
        '<pre><code>&#x3C;svg>\n</code></pre>',
    )
  })
  test('CSS in the page wins over the theme, and a leading style leaves no gap above the text', () => {
    // Unlayered styles win over a cascade layer, whatever their specificity.
    expect(THEME.trim()).toMatch(/^@layer devdrive\{[^]*\}$/)
    expect(THEME.split('{').length).toBe(THEME.split('}').length)
    expect(THEME).toContain('main>:nth-child(1 of :not(style,')
  })
})

describe('SVG drawings in Markdown', () => {
  const drawing =
    '<svg width="10"\n     viewBox="0 0 1 1">\n  <style>\n    *{fill:red}\n  </style>\n\n' +
    '    <rect/>\n\t<foreignObject>\n  <div>*x*</div>\n\n  </foreignObject>\n</svg>'
  test('a drawing is kept whole: multi-line tags, blank lines, indentation, inner HTML', () => {
    expect(renderMarkdown(drawing)).toBe(drawing)
    expect(renderMarkdown('# A\n\n' + drawing + '\n\nafter *x*')).toBe(
      '<h1>A</h1>\n' + drawing + '\n<p>after <em>x</em></p>',
    )
    // No blank line after it is needed, and Windows line endings work.
    expect(renderMarkdown(drawing + '\n# B')).toBe(drawing + '\n<h1>B</h1>')
    expect(renderMarkdown('<svg>\r\n\r\n    <g/>\r\n</svg>\r\n\r\nafter')).toBe(
      '<svg>\r\n\r\n    <g/>\r\n</svg>\n<p>after</p>',
    )
  })
  test('a multi-line drawing can directly follow a paragraph', () => {
    expect(renderMarkdown('The flow:\n' + drawing)).toBe('<p>The flow:</p>\n' + drawing)
  })
  test('nested and self-closing drawings end at the matching tag', () => {
    const nested = '<svg>\n<svg x="1">\n</svg>\n<svg/>\n\n    <g/>\n</SVG >'
    expect(renderMarkdown(nested + '\n\n*x*')).toBe(nested + '\n<p><em>x</em></p>')
    expect(renderMarkdown('<svg/>\n\n*x*')).toBe('<svg/>\n<p><em>x</em></p>')
    expect(renderMarkdown('<svg><g/></svg>\n*x*')).toBe('<svg><g/></svg>\n<p><em>x</em></p>')
  })
  test('a one-line drawing in a sentence stays inline', () => {
    const icon = '<svg width="1"><g/></svg>'
    expect(renderMarkdown(icon + ' **Tip**')).toBe('<p>' + icon + ' <strong>Tip</strong></p>')
    expect(renderMarkdown('Press\n' + icon + '\nnow')).toBe('<p>Press\n' + icon + '\nnow</p>')
  })
  test('a drawing ends with the quote or list item it is in', () => {
    expect(renderMarkdown('> <svg>\n>\n>     <g/>\n> </svg>\n\nafter')).toBe(
      '<blockquote>\n<svg>\n\n    <g/>\n</svg>\n</blockquote>\n<p>after</p>',
    )
    expect(renderMarkdown('> <svg>\nafter')).toBe('<blockquote>\n<svg>\n</blockquote>\n<p>after</p>')
    expect(renderMarkdown('- <svg>\n\n      <g/>\n  </svg>\n- b')).toContain('<svg>\n\n    <g/>\n</svg>')
  })
  test('an unclosed drawing runs to the end, and other tags are untouched', () => {
    expect(renderMarkdown('<svg>\n\n# A')).toBe('<svg>\n\n# A')
    expect(renderMarkdown('<svgx>\n\n# A')).toBe('<svgx>\n<h1>A</h1>')
    expect(renderMarkdown('<sv')).toBe('<p>&#x3C;sv</p>')
    expect(renderMarkdown('<svg')).toBe('<svg')
  })
  test('many unclosed tags don’t slow rendering down', () => {
    const start = performance.now()
    renderMarkdown('<svg '.repeat(50000))
    renderMarkdown('<svg>\n\n'.repeat(20000))
    expect(performance.now() - start).toBeLessThan(5000)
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
