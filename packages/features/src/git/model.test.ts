// Repository screen helpers: addresses, older-server commits, relative times, file kinds,
// README links and the file finder's matching.
import { expect, test } from 'vitest'
import {
  ago,
  dayKey,
  find,
  fromBase64,
  fuzzy,
  href,
  imageType,
  isMarkdown,
  lineCount,
  logOf,
  parseRoute,
  plural,
  repoLink,
} from './model'

const root = '/repositories/r'
const parts = (url: string) => url.split('/').filter(Boolean)

test('addresses round-trip for every tab, with branches as one segment', () => {
  const places = [
    { tab: 'code', branch: '', path: '' },
    { tab: 'code', branch: 'feature/x', path: 'src/a b.ts' },
    { tab: 'commits', branch: '', path: '' },
    { tab: 'commits', branch: 'main', path: 'docs' },
    { tab: 'commit', branch: '', path: '', sha: 'abc123' },
    { tab: 'queue', branch: '', path: '', entry: 4 },
    { tab: 'queue', branch: '', path: '', entry: undefined },
    { tab: 'branches', branch: '', path: '' },
    { tab: 'releases', branch: '', path: '' },
    { tab: 'settings', branch: '', path: '' },
  ] as const
  for (const p of places) expect(parseRoute(parts(href(root, p)))).toEqual(p)
  expect(href(root, { tab: 'code', branch: 'feature/x', path: 'src/a b.ts' })).toBe(
    root + '/tree/feature%2Fx/src/a%20b.ts',
  )
})

test('unknown or malformed addresses fall back to the code tab', () => {
  expect(parseRoute(parts(root + '/nope'))).toEqual({ tab: 'code', branch: '', path: '' })
  expect(parseRoute(parts(root + '/tree/%E0%A4'))).toMatchObject({ branch: '%E0%A4' })
  expect(parseRoute(parts(root + '/queue/x'))).toMatchObject({ entry: undefined })
  expect(parseRoute(parts(root + '/commit'))).toMatchObject({ sha: '' })
})

test('commits from older servers are read from their text lines', () => {
  const log = [{ sha: 's', hash: 'h', author: 'A', email: '', date: 'd', subject: 'S' }]
  expect(logOf({ log, commits: [] })).toBe(log)
  expect(logOf({ commits: ['abc Ada • Fix • it', 'def Plain', ''] })).toEqual([
    { sha: 'abc', hash: 'abc', author: 'Ada', email: '', date: '', subject: 'Fix • it' },
    { sha: 'def', hash: 'def', author: '', email: '', date: '', subject: 'Plain' },
  ])
})

test('relative times and calendar days', () => {
  const now = Date.parse('2026-12-18T12:00:00Z')
  expect(ago('2026-12-18T11:59:40Z', now)).toBe('just now')
  expect(ago('2026-12-18T11:55:00Z', now)).toBe('5 minutes ago')
  expect(ago('2026-12-18T09:00:00Z', now)).toBe('3 hours ago')
  expect(ago('2026-12-17T12:00:00Z', now)).toBe('yesterday')
  expect(ago('2026-10-18T12:00:00Z', now)).toBe('2 months ago')
  expect(ago('2024-12-18T12:00:00Z', now)).toBe('2 years ago')
  expect(ago('2026-12-20T12:00:00Z', now)).toBe('in 2 days')
  expect(ago('', now)).toBe('')
  expect(ago(null)).toBe('')
  expect(ago('nonsense')).toBe('')
  expect(dayKey('2026-03-04T12:00:00')).toBe('2026-03-04')
  expect(dayKey('nonsense')).toBe('')
})

test('file kinds, line counts, sizes and base64', () => {
  expect(imageType('Logo.PNG')).toBe('image/png')
  expect(imageType('icon.svg')).toBe('image/svg+xml')
  expect(imageType('README')).toBe('')
  expect(isMarkdown('docs/Guide.md')).toBe(true)
  expect(isMarkdown('a.txt')).toBe(false)
  expect(lineCount('')).toBe(0)
  expect(lineCount('a\nb')).toBe(2)
  expect(lineCount('a\nb\n')).toBe(2)
  expect([...fromBase64(btoa('hi'))]).toEqual([104, 105])
  expect(plural(1, 'file')).toBe('1 file')
  expect(plural(2, 'branch', 'branches')).toBe('2 branches')
})

test('README links resolve inside the repository; others leave it', () => {
  expect(repoLink('docs/setup.md', '')).toBe('docs/setup.md')
  expect(repoLink('./a.md#top', 'docs')).toBe('docs/a.md')
  expect(repoLink('../src/x.ts?raw=1', 'docs')).toBe('src/x.ts')
  expect(repoLink('/LICENSE', 'docs/deep')).toBe('LICENSE')
  expect(repoLink('my%20file.md', '')).toBe('my file.md')
  for (const out of ['https://x.org', 'mailto:a@b', '//cdn', '#anchor', '../../up', undefined, '?q'])
    expect(repoLink(out, 'docs')).toBeNull()
})

test('the finder matches characters in order, preferring file names and word starts', () => {
  expect(fuzzy('src/app.ts', '')).toBe(0)
  expect(fuzzy('src/app.ts', 'xyz')).toBeNull()
  expect(fuzzy('src/app.ts', 'app')!).toBeGreaterThan(fuzzy('apps/other/p.ts', 'app')! - 100)
  const paths = ['docs/apple.md', 'src/app.ts', 'src/components/AppShell.tsx', 'test/zzz.ts']
  expect(find(paths, 'app')).toEqual(['src/app.ts', 'docs/apple.md', 'src/components/AppShell.tsx'])
  expect(find(paths, 'a s', 2)).toHaveLength(2)
  expect(find(paths, '')).toEqual([...paths].sort())
})
