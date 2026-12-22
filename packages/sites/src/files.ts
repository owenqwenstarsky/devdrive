// Rules for files sites (format 'files'): which paths a push may hold, the content types they're served
// with, which file answers an address, and what to tell people about a build that won't work. Pure and
// shared by the domain, the sites service, the agent tools and the UI.
import { PATH_MAX } from './rules'

/**
 * A pushed path in its stored form ("assets/app.js"), or null when it isn't allowed: absolute, with
 * "..", backslashes or control characters, or too long. "./" segments are dropped.
 */
export function cleanPath(raw: string): string | null {
  const path = raw.normalize('NFC')
  if (/[\\\x00-\x1f\x7f]/.test(path) || path.startsWith('/') || /^[a-z]:/i.test(path)) return null
  const parts = path.split('/').filter((p) => p !== '' && p !== '.')
  if (!parts.length || parts.some((p) => p === '..' || p.length > 255)) return null
  const out = parts.join('/')
  return out.length <= PATH_MAX ? out : null
}

/** Operating system clutter, dropped from every push without a word. */
export const clutter = (path: string) =>
  path
    .split('/')
    .some((p) => p === '__MACOSX' || p === '.DS_Store' || p === 'Thumbs.db' || p.startsWith('._'))
/**
 * Files left out of every push because they'd publish something private: .env files, Git data, and
 * dependencies at the top level. Everyone who can open a site can read all of its files. People are
 * told what was left out.
 */
export function ignored(path: string) {
  const parts = path.split('/')
  return (
    parts[0] === 'node_modules' ||
    parts.some((p) => p === '.git' || p === '.env' || p.startsWith('.env.'))
  )
}

/**
 * The folder every path is in when an archive wraps the build ("out/index.html", …), so it can be
 * removed. Only when the wrapped folder has an index.html and there is none at the top.
 */
export function wrapper(paths: Iterable<string>): string {
  let folder: string | null = null
  let index = false
  for (const path of paths) {
    const cut = path.indexOf('/')
    if (cut < 0) return ''
    const top = path.slice(0, cut + 1)
    if (folder !== null && folder !== top) return ''
    folder = top
    if (path === top + 'index.html') index = true
  }
  return index ? folder! : ''
}

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  svg: 'image/svg+xml; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  pdf: 'application/pdf',
  wasm: 'application/wasm',
}
export const extensionOf = (path: string) => {
  const file = path.slice(path.lastIndexOf('/') + 1)
  const dot = file.lastIndexOf('.')
  return dot > 0 ? file.slice(dot + 1).toLowerCase() : ''
}
/** The content type a file is served with. Unknown kinds are downloads. */
export const contentType = (path: string) => TYPES[extensionOf(path)] ?? 'application/octet-stream'
export const isHtml = (path: string) => contentType(path).startsWith('text/html')

/** What an address inside a files site resolves to. `rest` is the decoded path after the slug. */
export type Resolved = { path: string; status: 200 | 404 } | { redirect: 'slash' | 'bare' } | null

/** Every stored path that can answer `rest`, so the service can look them up in one query. */
export function candidates(rest: string): string[] {
  const path = rest.replace(/^\//, '')
  const own =
    path === ''
      ? []
      : path.endsWith('/')
        ? [path + 'index.html', path.slice(0, -1) + '.html']
        : [path, path + '.html', path + '/index.html']
  return [...new Set([...own, 'index.html', '404.html'])]
}
/**
 * Picks the file for an address, as static hosts do: the file itself, then "about" → about.html, then a
 * folder's index.html, with one form of each address so relative links work. Anything else gets the
 * site's 404.html. A site without one is taken for a single-page app: its index.html answers page
 * addresses, but not ones that look like files.
 */
export function resolve(rest: string, has: (path: string) => boolean): Resolved {
  const path = rest.replace(/^\//, '')
  if (path === '') return has('index.html') ? { path: 'index.html', status: 200 } : fallback(path, has)
  if (path.endsWith('/')) {
    if (has(path + 'index.html')) return { path: path + 'index.html', status: 200 }
    if (has(path.slice(0, -1) + '.html')) return { redirect: 'bare' }
  } else {
    if (has(path)) return { path, status: 200 }
    if (has(path + '.html')) return { path: path + '.html', status: 200 }
    if (has(path + '/index.html')) return { redirect: 'slash' }
  }
  return fallback(path, has)
}
function fallback(path: string, has: (path: string) => boolean): Resolved {
  if (has('404.html')) return { path: '404.html', status: 404 }
  const last = path.replace(/\/$/, '').split('/').pop()!
  return !last.includes('.') && has('index.html') ? { path: 'index.html', status: 200 } : null
}

/** The path part of a site's address, "/ann/app": what a build has to use as its base path. */
export const basePath = (address: string) => new URL(address).pathname

/** Addresses in a page's src and href that point at the host's root instead of the site's folder. */
export function strayPaths(html: string, base: string) {
  const out = new Set<string>()
  for (const m of html.matchAll(
    /<(?:script|link|img|source)\b[^>]*?\s(?:src|href)\s*=\s*["']?([^"'\s>]+)/gi,
  )) {
    const url = m[1]
    if (!url.startsWith('/') || url.startsWith('//')) continue
    if (url === base || url.startsWith(base + '/')) continue
    out.add(url)
  }
  return [...out]
}

/** Problems with a pushed build, in words an agent or a person can act on. Empty when it looks fine. */
export function buildNotes(build: {
  paths: readonly string[]
  /** The top-level index.html, when there is one. */
  index: string | null
  base: string
  skipped?: readonly string[]
}) {
  const { paths, index, base, skipped = [] } = build
  const has = new Set(paths)
  const notes: string[] = []
  if (index === null) {
    if (
      has.has('BUILD_ID') ||
      has.has('build-manifest.json') ||
      paths.some((p) => p.startsWith('.next/'))
    )
      notes.push(
        `This is a Next.js server build, which sites can’t run. Set output: 'export' and basePath: '${base}' in next.config, run the build again and push the out folder.`,
      )
    else if (has.has('package.json'))
      notes.push(
        'This looks like a project’s source, not its build. Run the build and push the folder it makes (out, dist or build).',
      )
    notes.push('There is no index.html at the top level, so this version can’t be published.')
  } else {
    const stray = strayPaths(index, base)
    if (stray.length) {
      const next = stray.some((u) => u.startsWith('/_next/'))
      notes.push(
        `index.html loads ${stray[0]}${stray.length > 1 ? ` and ${stray.length - 1} more` : ''} from outside ${base}/, where the site is served, so ${stray.length > 1 ? 'they' : 'it'} won’t load. ` +
          (next
            ? `Set basePath: '${base}' in next.config and build again.`
            : `Build again with the base path ${base}/ (Vite: --base=${base}/).`),
      )
    }
  }
  if (skipped.length)
    notes.push(
      `Left out ${skipped.length} file${skipped.length === 1 ? '' : 's'} that sites don’t store, such as ${skipped[0]} (.env files, Git data, node_modules and links).`,
    )
  return notes
}
