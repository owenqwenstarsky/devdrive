// Routes, formatting and small pure helpers for the repository screen.
import type { Browse, LogEntry } from '../../../contracts/src/git'

export type Tab = 'code' | 'commits' | 'commit' | 'queue' | 'branches' | 'releases' | 'settings'
/**
 * Where the repository screen is, read from the address:
 * - `/repositories/<id>` and `/repositories/<id>/tree/<branch>/<path…>` show files,
 * - `/commits/<branch>/<path…>` the history, optionally of one path, `/commit/<hash>` one commit,
 * - `/queue/<number>`, `/branches`, `/releases` and `/settings` the other tabs.
 * The branch is one address segment, so a branch such as `feature/x` is written `feature%2Fx`.
 * An empty branch means the repository's default branch; a path always comes with a branch.
 */
export type Route = { tab: Tab; branch: string; path: string; entry?: number; sha?: string }

const decode = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
export function parseRoute(parts: string[]): Route {
  const [, , tab = '', ...rest] = parts
  const words = rest.map(decode)
  if (tab === 'tree' || tab === 'commits')
    return {
      tab: tab === 'tree' ? 'code' : 'commits',
      branch: words[0] ?? '',
      path: words.slice(1).join('/'),
    }
  if (tab === 'commit') return { tab: 'commit', branch: '', path: '', sha: words[0] ?? '' }
  if (tab === 'queue')
    return { tab: 'queue', branch: '', path: '', entry: Number(words[0]) || undefined }
  if (['branches', 'releases', 'settings'].includes(tab))
    return { tab: tab as Tab, branch: '', path: '' }
  return { tab: 'code', branch: '', path: '' }
}
const segments = (path: string) => path.split('/').filter(Boolean).map(encodeURIComponent)
/** The address of a place in the repository; `root` is `/repositories/<id>`. */
export function href(root: string, r: Partial<Route> & { tab: Tab }) {
  const b = encodeURIComponent(r.branch || '')
  if (r.tab === 'code')
    return r.branch || r.path ? [root, 'tree', b, ...segments(r.path || '')].join('/') : root
  if (r.tab === 'commits')
    return r.branch || r.path
      ? [root, 'commits', b, ...segments(r.path || '')].join('/')
      : root + '/commits'
  if (r.tab === 'commit') return root + '/commit/' + r.sha
  if (r.tab === 'queue') return root + '/queue' + (r.entry ? '/' + r.entry : '')
  return root + '/' + r.tab
}

/** Commits from an older server, which only sends `<hash> <author> • <subject>` lines. */
export function logOf(info: Pick<Browse, 'log' | 'commits'>): LogEntry[] {
  if (info.log) return info.log
  return info.commits.filter(Boolean).map((line) => {
    const [hash = '', ...rest] = line.split(' ')
    const text = rest.join(' ')
    const at = text.indexOf(' • ')
    return {
      sha: hash,
      hash,
      email: '',
      date: '',
      author: at < 0 ? '' : text.slice(0, at),
      subject: at < 0 ? text : text.slice(at + 3),
    }
  })
}

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86400],
  ['month', 30 * 86400],
  ['week', 7 * 86400],
  ['day', 86400],
  ['hour', 3600],
  ['minute', 60],
]
/** "3 hours ago", "yesterday", "in 2 days". Empty for a missing or unreadable date. */
export function ago(value: string | null | undefined, now = Date.now()) {
  if (!value) return ''
  const t = new Date(value).getTime()
  if (Number.isNaN(t)) return ''
  const seconds = (t - now) / 1000
  if (Math.abs(seconds) < 45) return 'just now'
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  for (const [unit, size] of units)
    if (Math.abs(seconds) >= size || unit === 'minute')
      return format.format(Math.round(seconds / size), unit)
  return ''
}

/** Calendar day of a date for grouping commits, in local time, e.g. 2026-12-18. */
export function dayKey(value: string) {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-')
}

const IMAGES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
}
export const extension = (name: string) =>
  name.includes('.') ? name.toLowerCase().split('.').pop()! : ''
/** The image type of a file that can be previewed, or empty. */
export const imageType = (name: string) => IMAGES[extension(name)] ?? ''
export const isMarkdown = (name: string) => ['md', 'markdown', 'mdown', 'mkd'].includes(extension(name))

/** Splits text into lines the way an editor counts them: a final newline adds no line. */
export function lineCount(text: string) {
  if (!text) return 0
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
}

/**
 * Resolves a link in a README or Markdown file against the folder it is in. Returns the
 * repository path, or null for links that leave the repository (other sites, mail, anchors).
 */
export function repoLink(href: string | undefined, folder: string): string | null {
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//') || href.startsWith('#'))
    return null
  const clean = href.split(/[?#]/)[0]
  if (!clean) return null
  const parts = clean.startsWith('/') ? [] : folder.split('/').filter(Boolean)
  for (const part of clean.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(decode(part))
  }
  return parts.join('/')
}

/**
 * Scores a path against what was typed in the file finder: every typed character must appear in
 * order. Matches in the file name, at word starts and in runs score higher. Null when it doesn't match.
 */
export function fuzzy(path: string, query: string): number | null {
  const q = query.toLowerCase().replace(/\s+/g, '')
  if (!q) return 0
  const p = path.toLowerCase()
  const nameStart = p.lastIndexOf('/') + 1
  let score = 0,
    at = -1,
    run = 0
  for (const ch of q) {
    const next = p.indexOf(ch, at + 1)
    if (next < 0) return null
    run = next === at + 1 ? run + 1 : 0
    score += 1 + run * 2
    if (next >= nameStart) score += 2
    if (next === 0 || '/._-'.includes(p[next - 1])) score += 3
    at = next
  }
  // Shorter paths win ties.
  return score - p.length / 100
}
export function find(paths: string[], query: string, limit = 50) {
  const scored: [string, number][] = []
  for (const p of paths) {
    const s = fuzzy(p, query)
    if (s != null) scored.push([p, s])
  }
  return scored
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([p]) => p)
}

/** Base64 file contents as bytes. */
export function fromBase64(data: string) {
  const text = atob(data)
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i)
  return out
}

export const plural = (n: number, one: string, many = one + 's') =>
  n.toLocaleString() + ' ' + (n === 1 ? one : many)
