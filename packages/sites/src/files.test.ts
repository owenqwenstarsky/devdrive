// Rules for files sites: stored paths, what a push leaves out, which file answers an address, and the
// notes about builds that won't work.
import { describe, expect, test } from 'vitest'
import {
  basePath,
  buildNotes,
  candidates,
  cleanPath,
  clutter,
  contentType,
  ignored,
  isHtml,
  resolve,
  strayPaths,
  wrapper,
} from './files'

describe('paths', () => {
  test('are stored relative and without dots', () => {
    expect(cleanPath('./assets//app.js')).toBe('assets/app.js')
    expect(cleanPath('a/./b.txt')).toBe('a/b.txt')
    expect(cleanPath('[slug]/page (1).html')).toBe('[slug]/page (1).html')
    expect(cleanPath('cafe\u0301.html')).toBe('caf\u00e9.html')
  })
  test('that leave the site or can’t be stored are refused', () => {
    for (const bad of [
      '/etc/passwd',
      '../up',
      'a/../../b',
      'a\\b',
      'C:/x',
      'nul\0',
      'line\nbreak',
      '',
      './',
      'x'.repeat(256),
      ('y'.repeat(200) + '/').repeat(3) + 'z',
    ])
      expect(cleanPath(bad), JSON.stringify(bad)).toBeNull()
  })
  test('secrets, Git data and top-level dependencies are left out; clutter too', () => {
    for (const p of ['.env', 'app/.env.local', '.git/config', 'sub/.git/HEAD', 'node_modules/x/i.js'])
      expect(ignored(p), p).toBe(true)
    // Expo and others put needed assets in a nested node_modules.
    for (const p of ['assets/node_modules/font.ttf', 'env.js', '.well-known/x', '.nojekyll'])
      expect(ignored(p), p).toBe(false)
    for (const p of ['.DS_Store', 'a/._b', '__MACOSX/a', 'Thumbs.db']) expect(clutter(p), p).toBe(true)
    expect(clutter('_next/static/a.js')).toBe(false)
  })
  test('a folder wrapped around the build is found only when it holds the site', () => {
    expect(wrapper(['out/index.html', 'out/a/b.js'])).toBe('out/')
    expect(wrapper(['index.html', 'out/index.html'])).toBe('')
    expect(wrapper(['out/index.html', 'other/a.js'])).toBe('')
    expect(wrapper(['out/page.html'])).toBe('')
    expect(wrapper([])).toBe('')
  })
})

test('content types come from the extension; unknown ones are downloads', () => {
  expect(contentType('a/INDEX.HTML')).toBe('text/html; charset=utf-8')
  expect(contentType('chunk.a1b2.js')).toBe('text/javascript; charset=utf-8')
  expect(contentType('f.woff2')).toBe('font/woff2')
  for (const p of ['LICENSE', '.htaccess', 'a.exe', 'dir.html/file'])
    expect(contentType(p), p).toBe('application/octet-stream')
  expect(isHtml('a.htm')).toBe(true)
  expect(isHtml('a.txt')).toBe(false)
})

describe('resolving addresses', () => {
  const site = (...paths: string[]) => {
    const all = new Set(paths)
    // The service looks up only the candidates, so resolving may not need any other path.
    return (rest: string) => resolve(rest, (p) => candidates(rest).includes(p) && all.has(p))
  }
  test('a Next.js export: clean addresses, folders and its own 404 page', () => {
    const at = site('index.html', '404.html', 'about.html', 'docs/index.html', '_next/static/a.js')
    expect(at('/')).toEqual({ path: 'index.html', status: 200 })
    expect(at('/_next/static/a.js')).toEqual({ path: '_next/static/a.js', status: 200 })
    expect(at('/about')).toEqual({ path: 'about.html', status: 200 })
    expect(at('/about.html')).toEqual({ path: 'about.html', status: 200 })
    expect(at('/about/')).toEqual({ redirect: 'bare' })
    expect(at('/docs')).toEqual({ redirect: 'slash' })
    expect(at('/docs/')).toEqual({ path: 'docs/index.html', status: 200 })
    expect(at('/missing')).toEqual({ path: '404.html', status: 404 })
    expect(at('/_next/static/gone.js')).toEqual({ path: '404.html', status: 404 })
  })
  test('without a 404 page, index.html answers page addresses but not files', () => {
    const at = site('index.html', 'assets/app.js')
    expect(at('/users/7')).toEqual({ path: 'index.html', status: 200 })
    expect(at('/users/')).toEqual({ path: 'index.html', status: 200 })
    expect(at('/assets/gone.js')).toBeNull()
  })
  test('a site without index.html has nothing at its root', () => {
    expect(site('a.txt')('/')).toBeNull()
    expect(site('a.txt', '404.html')('/')).toEqual({ path: '404.html', status: 404 })
  })
})

describe('notes about a build', () => {
  const base = basePath('https://sites.test/ann/app')
  test('a page that loads from the host’s root says how to build it', () => {
    expect(base).toBe('/ann/app')
    const html =
      '<link rel="stylesheet" href="/_next/static/a.css"><script src=/_next/static/b.js></script>' +
      '<img alt="x" src="/ann/app/ok.png"><script src="//cdn.test/x.js"></script><img src="rel.png">' +
      '<a href="/elsewhere">link</a>'
    expect(strayPaths(html, base)).toEqual(['/_next/static/a.css', '/_next/static/b.js'])
    expect(strayPaths('<script src="/ann/application.js"></script>', base)).toHaveLength(1)
    const [next] = buildNotes({ paths: ['index.html'], index: html, base })
    expect(next).toContain("basePath: '/ann/app'")
    expect(next).toContain('and 1 more')
    const [vite] = buildNotes({
      paths: ['index.html'],
      index: '<script type="module" src="/assets/i.js"></script>',
      base,
    })
    expect(vite).toContain('--base=/ann/app/')
  })
  test('a good build has none', () => {
    const index = '<script src="/ann/app/_next/a.js"></script><script src="./b.js"></script>'
    expect(buildNotes({ paths: ['index.html'], index, base })).toEqual([])
  })
  test('server builds and source folders are recognised', () => {
    const notes = (paths: string[]) => buildNotes({ paths, index: null, base }).join('\n')
    expect(notes(['BUILD_ID', 'server/app.js'])).toContain("output: 'export'")
    expect(notes(['package.json', 'src/a.ts'])).toContain('project’s source')
    expect(notes(['a.txt'])).toBe(
      'There is no index.html at the top level, so this version can’t be published.',
    )
  })
  test('left-out files are named', () => {
    const [note] = buildNotes({ paths: ['index.html'], index: '', base, skipped: ['.env', '.git/HEAD'] })
    expect(note).toContain('Left out 2 files')
    expect(note).toContain('.env')
  })
})
