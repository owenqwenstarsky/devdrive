// @vitest-environment jsdom
// The repository screen: files and README on a branch, file views and downloads, the file finder,
// commits and single commits, the merge queue with review, discussion, merge, close and reopen,
// branches, releases and tags, settings, cloning, and read-only repositories in mounted folders.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Browse, LogEntry, QueueState } from '../../../contracts/src/git'
import { fakeApi, item, mount, polyfillDialog, state } from '../dom.test-utils'
import { Repository, sshUrl } from './Repository'

const entries: QueueState[] = [
  {
    id: 11,
    number: 1,
    title: 'Add login',
    description: 'Adds a login page',
    source: 'feature',
    target: 'main',
    merged: null,
    closed: null,
    created: '2026-12-01T10:00:00Z',
    authorName: 'ada',
  },
  {
    id: 12,
    number: 2,
    title: 'Docs',
    description: '',
    source: 'docs',
    target: 'main',
    merged: null,
  },
  {
    id: 13,
    number: 3,
    title: 'Old work',
    description: '',
    source: 'old',
    target: 'main',
    merged: 'c'.repeat(40),
  },
  {
    id: 14,
    number: 4,
    title: 'Abandoned',
    description: '',
    source: 'spike',
    target: 'main',
    merged: null,
    closed: '2026-12-02T10:00:00Z',
  },
]
const DIFF = [
  'diff --git a/x.ts b/x.ts',
  'index 1..2',
  '--- a/x.ts',
  '+++ b/x.ts',
  '@@ -1,2 +1,2 @@',
  '-old',
  '+new',
  ' same',
  'diff --git a/y.ts b/y.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/y.ts',
  '@@ -0,0 +1 @@',
  '+hello',
].join('\n')
const commit = (n: number, date = '2026-12-1' + n + 'T10:00:00Z'): LogEntry => ({
  sha: String(n).repeat(40).slice(0, 40),
  hash: 'h' + n,
  author: 'Ada',
  email: 'ada@x',
  date,
  subject: 'Commit ' + n,
})
const base = (): Browse => ({
  repo: { remote: 'me/app.git', protected: false },
  current: 'main',
  head: 'main',
  commits: ['h1 Ada • Commit 1'],
  log: [commit(1), commit(2)],
  last: commit(1),
  branches: ['feature', 'main', 'docs', 'old'],
  tags: ['v1.0.0', 'v0.9.0'],
  readme: '# App\n\nHello <b>raw</b> ![logo](logo.png) [setup](docs/setup.md) [site](https://x.org)',
  readmeName: 'README.md',
  files: [
    { name: 'src', folder: true, type: 'tree' },
    { name: 'README.md', folder: false, type: 'blob', size: 2048 },
    { name: 'vendor', folder: false, type: 'module' },
  ],
  content: null,
  ssh: false,
  queue: entries.map((e) => ({ ...e })),
  releases: [{ tag: 'v1.0.0', notes: 'First **release**', created: '2026-12-01T10:00:00Z' }],
})
let info: Browse
let answers: Record<string, (body: any) => unknown>
let comments: { id: string; author: string; text: string; anchor: string; created: string }[]
let api: ReturnType<typeof fakeApi>
let ui: ReturnType<typeof mount>
let restoreDialog: () => void
const go = vi.fn()
const share = vi.fn()
const failures: string[] = []
const run = vi.fn(async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch (e) {
    failures.push((e as Error).message)
  }
})
const repo = item({ id: 'r', name: 'app', kind: 'repo' })
const git = () => api.calls.filter((c) => c.url === '/api/v1/git').map((c) => c.body)
const ops = () => git().map((b) => b.op)
const refs = () => ({
  head: 'main',
  branches: [
    {
      name: 'feature',
      sha: 'f'.repeat(40),
      date: '2026-12-10T10:00:00Z',
      author: 'Ada',
      subject: 'Login',
      ahead: 3,
      behind: 1,
    },
    { name: 'main', sha: 'm'.repeat(40), date: '2026-12-09T10:00:00Z', author: 'Bob', subject: 'Base' },
    {
      name: 'docs',
      sha: 'd'.repeat(40),
      date: '2026-12-08T10:00:00Z',
      author: 'Cy',
      subject: 'Docs',
      ahead: 1,
      behind: 0,
    },
    { name: 'old', sha: 'o'.repeat(40), date: '2026-01-08T10:00:00Z', author: 'Cy', subject: 'Old' },
  ],
  tags: [
    { name: 'v1.0.0', sha: 't'.repeat(40), date: '2026-12-01T10:00:00Z', subject: 'Release one' },
    { name: 'v0.9.0', sha: 'u'.repeat(40), date: '2026-11-01T10:00:00Z', subject: 'Beta' },
  ],
})

beforeEach(() => {
  ui = mount()
  restoreDialog = polyfillDialog()
  failures.length = 0
  info = base()
  comments = [
    { id: 'c1', author: 'ada', text: 'Looks good', anchor: 'queue/11', created: '2026-12-01T11:00:00Z' },
    { id: 'c2', author: 'bob', text: 'Elsewhere', anchor: 'queue/12', created: '2026-12-01T11:00:00Z' },
  ]
  answers = {
    browse: () => info,
    review: (b) =>
      b.entry === 13
        ? { diff: DIFF, conflict: false, a: '', b: '' }
        : { diff: DIFF, conflict: false, a: 'a1', b: 'b1', commits: [commit(5)] },
    log: (b) => ({ log: b.skip ? [commit(3)] : [commit(1), commit(2)], more: !b.skip }),
    commit: () => ({
      ...commit(7),
      body: 'Longer\n\nexplanation',
      parents: ['p'.repeat(40)],
      diff: DIFF,
    }),
    files: () => ({ files: ['src/app.ts', 'src/util/helpers.ts', 'README.md'], truncated: false }),
    raw: () => ({ name: 'logo.png', size: 3, data: btoa('PNG') }),
    refs,
    queue: () => ({ ...entries[0], number: 9 }),
    merge: () => Response.json({ error: 'Merge failed' }, { status: 409 }),
  }
  api = fakeApi((call) => {
    if (call.url === '/api/v1/items' && call.body.op === 'detail')
      return { head: 1, comments, grants: [], revisions: [] }
    if (call.url === '/api/v1/items') return {}
    return (answers[call.body.op] ?? (() => ({})))(call.body)
  })
})
afterEach(async () => {
  await ui.unmount()
  restoreDialog()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.useRealTimers()
  localStorage.clear()
})

async function open(parts: string[] = [], level = 3, x = repo) {
  await ui.render(
    <Repository
      x={{ ...x, level }}
      s={state([x])}
      go={go}
      refresh={vi.fn()}
      run={run}
      share={share}
      parts={['repositories', x.id, ...parts]}
    />,
  )
  await ui.flush()
}
const tab = (name: string) => ui.byText(name, '.repo-tabs button')!

it('shows a loading state until the repository answers', async () => {
  let answer!: (v: unknown) => void
  api = fakeApi(() => new Promise((r) => (answer = r)))
  await open()
  expect(ui.$('[role=status]')!.textContent).toBe('Opening repository…')
  await act(async () => answer(info))
  expect(ui.$('h1')!.textContent).toBe('app')
})

it('opens on the default branch with folders first, sizes, the latest commit and the README', async () => {
  await open()
  expect(git()[0]).toEqual({ id: 'r', op: 'browse', target: '', path: '' })
  expect(ui.$$('.file-row .name').map((b) => b.textContent)).toEqual(['src', 'README.md', 'vendor'])
  expect(ui.$$('.file-row .size').map((b) => b.textContent)).toEqual(['', '2 KB', 'submodule'])
  // A submodule can't be opened.
  expect(ui.$$('.file-row')[2].tagName).toBe('DIV')
  expect(ui.$('.commit-bar')!.textContent).toContain('AdaCommit 1')
  expect(ui.$('.readme-label')!.textContent).toBe(' README.md')
  expect(ui.$('.markdown h1')!.textContent).toBe('App')
  expect(ui.$('.markdown b')).toBeNull()
  expect(ui.$('.markdown img')).toBeNull()
  expect(ui.$('.repo-about')!.textContent).toContain('Default branch')
  expect(ui.$('.repo-about')!.textContent).toContain('v1.0.0')
  expect(ui.$('.copy-field code')!.textContent).toBe(location.origin + '/git/me/app.git')
  // The queue tab counts open entries; branches and releases count theirs.
  expect(tab('Merge queue').querySelector('.count')!.textContent).toBe('2')
  expect(tab('Branches').querySelector('.count')!.textContent).toBe('4')
  expect(tab('Code').getAttribute('aria-current')).toBe('page')

  await ui.click(ui.byText('src', '.file-row'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/main/src')
  await ui.click(ui.byText('Commit 1', '.commit-bar button'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commit/' + commit(1).sha)
  await ui.click(ui.byText('History', '.commit-bar button'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commits')
  await ui.click(tab('Commits'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commits')
  await ui.click(ui.byText('Share'))
  expect(share).toHaveBeenCalledWith(expect.objectContaining({ id: 'r' }))
})

it('README links to other files open them here; outside links open outside', async () => {
  await open()
  const inside = ui.byText('setup', '.markdown a') as unknown as HTMLAnchorElement
  expect(inside.getAttribute('href')).toBe('/repositories/r/tree/main/docs/setup.md')
  await ui.click(inside)
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/main/docs/setup.md')
  const outside = ui.byText('site', '.markdown a') as unknown as HTMLAnchorElement
  expect(outside.target).toBe('_blank')
  expect(outside.rel).toBe('noreferrer noopener')
})

it('a plain-text README is shown as text', async () => {
  info.readme = '# not a heading'
  info.readmeName = 'README.txt'
  await open()
  expect(ui.$('.readme-text')!.textContent).toBe('# not a heading')
  expect(ui.$('.markdown')).toBeNull()
})

it('browses a folder on a branch with a breadcrumb and a way up', async () => {
  info.current = 'feature'
  info.files = [{ name: 'a b.ts', folder: false, size: 10 }]
  await open(['tree', 'feature', 'src', 'lib'], 2)
  expect(git()[0]).toMatchObject({ op: 'browse', target: 'feature', path: 'src/lib' })
  const crumbs = ui.$$('.path button')
  expect(crumbs.map((b) => b.textContent)).toEqual(['app', 'src', 'lib'])
  expect(crumbs[2].getAttribute('aria-current')).toBe('location')
  await ui.click(crumbs[1])
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/feature/src')
  await ui.click(crumbs[0])
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/feature')
  await ui.click(ui.$('.file-row.up'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/feature/src')
  await ui.click(ui.byText('a b.ts', '.file-row'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/feature/src/lib/a%20b.ts')
  expect(ui.byText('Share')).toBeUndefined()
  // Switching branches keeps the folder.
  await ui.change(ui.$<HTMLSelectElement>('.branch-select select'), 'docs')
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/docs/src/lib')
})

it('choosing the default branch at the top returns to the plain address', async () => {
  await open(['tree', 'feature'])
  await ui.change(ui.$<HTMLSelectElement>('.branch-select select'), 'main')
  expect(go).toHaveBeenLastCalledWith('/repositories/r')
})

it('says when a branch in the address doesn’t exist, or a path isn’t on the branch', async () => {
  info.missing = true
  await open(['tree', 'gone', 'src', 'x.ts'])
  expect(ui.$('.repo-note')!.textContent).toBe('The branch gone doesn’t exist. Showing main.')
  expect(ui.$('.empty h2')!.textContent).toBe('Not on this branch')
  expect(ui.$('.empty')!.textContent).toContain('src/x.ts doesn’t exist on main')
  await ui.click(ui.byText('Go to the top of main'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/gone')
})

it('shows a text file with its size, line count, copy, download and history', async () => {
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
  const created = vi.fn(() => 'blob:x')
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }))
  info = {
    ...info,
    files: [],
    content: 'const a = 1\nconst b = 2\n',
    size: 24,
    binary: false,
    large: false,
  }
  await open(['tree', 'main', 'src', 'my%20file.ts'])
  expect(git()[0]).toMatchObject({ op: 'browse', target: 'main', path: 'src/my file.ts' })
  expect(ui.$('.file-name')!.textContent).toBe('my file.ts')
  expect(ui.$('.file-head small')!.textContent).toBe('2 lines · 24 B')
  expect(ui.$('.code')!.textContent).toContain('const a = 1')
  expect(ui.$('.readme')).toBeNull()
  await ui.click(ui.byText('Copy', '.file-head button'))
  expect(writeText).toHaveBeenCalledWith('const a = 1\nconst b = 2\n')
  expect(ui.byText('Copied', '.file-head button')).toBeDefined()
  await ui.click(ui.byText('Download', '.file-head button'))
  expect(git().at(-1)).toEqual({ id: 'r', op: 'raw', target: 'main', path: 'src/my file.ts' })
  expect(created).toHaveBeenCalled()
  await ui.click(ui.byText('History', '.file-head button'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commits/main/src/my%20file.ts')
})

it('Markdown files show a preview, with the source a click away', async () => {
  info = { ...info, files: [], content: '# Guide\n', size: 8, readme: '' }
  await open(['tree', 'main', 'docs', 'guide.md'])
  expect(ui.$('.file-view .markdown h1')!.textContent).toBe('Guide')
  await ui.click(ui.byText('Code', '.file-head button'))
  expect(ui.$('.file-view .code')).not.toBeNull()
  await ui.click(ui.byText('Preview', '.file-head button'))
  expect(ui.$('.file-view .markdown')).not.toBeNull()
})

it('empty files, binary files and large files say why they aren’t shown', async () => {
  info = { ...info, files: [], content: '', size: 0 }
  await open(['tree', 'main', 'empty.txt'])
  expect(ui.$('.file-message')!.textContent).toBe('This file is empty.')
  info = { ...info, files: [], content: null, binary: true, size: 2048 }
  await open(['tree', 'main', 'app.bin'])
  expect(ui.$('.file-message p')!.textContent).toBe('This is a binary file, so it isn’t shown.')
  expect(ui.byText('Download (2 KB)')).toBeDefined()
  info = { ...info, files: [], content: null, binary: false, large: true, size: 3 * 1024 * 1024 }
  await open(['tree', 'main', 'huge.png'])
  expect(ui.$('.file-message p')!.textContent).toBe('This file is too large to show here.')
})

it('images are previewed from the file’s bytes, or say why they can’t be', async () => {
  info = { ...info, files: [], content: null, binary: true, size: 3 }
  await open(['tree', 'main', 'logo.png'])
  expect(ui.$<HTMLImageElement>('.image-preview img')!.src).toBe('data:image/png;base64,' + btoa('PNG'))
  answers.raw = () => Response.json({ error: 'Too large' }, { status: 413 })
  await open(['tree', 'main', 'other.png'])
  expect(ui.$('.file-message')!.textContent).toBe('Too large')
})

it('the file finder opens with T, filters every path and opens the chosen file', async () => {
  await open()
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }))
  })
  await ui.flush()
  expect(git().at(-1)).toEqual({ id: 'r', op: 'files', target: 'main' })
  const input = document.querySelector<HTMLInputElement>('dialog.finder input')!
  await ui.type(input, 'help')
  const names = () =>
    [...document.querySelectorAll('.finder-results li')].map(
      (li) => li.querySelector('.name')!.textContent,
    )
  expect(names()).toEqual(['helpers.ts'])
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/main/src/util/helpers.ts')
  expect(document.querySelector('dialog.finder')).toBeNull()
})

it('the finder moves with the arrow keys and says when nothing matches', async () => {
  await open()
  await ui.click(ui.byText('Go to file'))
  await ui.flush()
  const input = document.querySelector<HTMLInputElement>('dialog.finder input')!
  await ui.type(input, 'ts')
  const key = (k: string) =>
    act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
    })
  const selected = () => document.querySelector('[aria-selected=true] .name')!.textContent
  expect(selected()).toBe('app.ts')
  await key('ArrowDown')
  expect(selected()).toBe('helpers.ts')
  await key('ArrowDown')
  await key('ArrowUp')
  await key('ArrowUp')
  expect(selected()).toBe('app.ts')
  await ui.click(document.querySelectorAll<HTMLButtonElement>('.finder-results button')[1])
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/main/src/util/helpers.ts')
  await ui.click(ui.byText('Go to file'))
  await ui.flush()
  await ui.type(document.querySelector<HTMLInputElement>('dialog.finder input'), 'zzz')
  expect(document.querySelector('dialog.finder')!.textContent).toContain('No matching files.')
})

it('T does nothing while typing, with modifier keys, or in an empty repository', async () => {
  await open()
  const press = (target: EventTarget, init: KeyboardEventInit = {}) =>
    act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true, ...init }))
    })
  const field = document.createElement('input')
  document.body.append(field)
  await press(field)
  await press(document.body, { metaKey: true })
  expect(document.querySelector('dialog.finder')).toBeNull()
  field.remove()
  info = { ...base(), branches: [], files: [], log: [], commits: [] }
  await open(['tree', 'x'])
  await press(document.body)
  expect(document.querySelector('dialog.finder')).toBeNull()
})

it('the finder reports a failed or truncated file list', async () => {
  answers.files = () => ({ files: ['a.ts'], truncated: true })
  await open()
  await ui.click(ui.byText('Go to file'))
  await ui.flush()
  expect(document.querySelector('dialog.finder')!.textContent).toContain(
    'Only the first 1 files are searched.',
  )
  await ui.click(document.querySelector<HTMLButtonElement>('dialog.finder [aria-label=Close]'))
  answers.files = () => Response.json({ error: 'Git unavailable' }, { status: 503 })
  await ui.click(ui.byText('Go to file'))
  await ui.flush()
  expect(document.querySelector('dialog.finder')!.textContent).toContain('Git unavailable')
})

it('the Clone menu offers HTTPS and, when the server has it, SSH', async () => {
  info.ssh = true
  await open()
  await ui.click(ui.byText('Clone', '.repo-heading button'))
  const menu = () => ui.$('.clone-menu')!
  expect(menu().querySelector('.copy-field code')!.textContent).toBe(location.origin + '/git/me/app.git')
  await ui.click(ui.byText('SSH', '.clone-menu button'))
  expect(menu().querySelector('.copy-field code')!.textContent).toBe(
    'ssh://git@' + location.hostname + ':2222/me/app.git',
  )
  await ui.click(ui.byText('Add an SSH key', '.clone-menu button'))
  expect(go).toHaveBeenLastCalledWith('/settings/security')
  expect(sshUrl('not a url', 'x')).toBeUndefined()
})

it('explains how to push the first commit to an empty repository', async () => {
  info = {
    ...base(),
    branches: [],
    commits: [],
    log: [],
    tags: [],
    readme: '',
    files: [],
    queue: [],
    releases: [],
    ssh: true,
  }
  await open()
  expect(ui.$('h3')!.textContent).toBe('Push your first commit')
  expect(ui.$('pre')!.textContent).toContain(
    'git remote add origin ' + location.origin + '/git/me/app.git',
  )
  await ui.click(ui.byText('SSH', '.first-push button'))
  expect(ui.$('pre')!.textContent).toContain('ssh://git@')
  await ui.click(ui.byText('Add an SSH key', '.first-push button'))
  expect(go).toHaveBeenLastCalledWith('/settings/security')
  await ui.click(ui.byText('HTTPS', '.first-push button'))
  await ui.click(ui.byText('Create an API key', '.first-push button'))
  expect(go).toHaveBeenLastCalledWith('/settings/keys')
  expect(ui.$('.repo-tabs .count')).toBeNull()
  // Other tabs say there is nothing yet.
  await open(['commits'])
  expect(ui.$('.empty h2')!.textContent).toBe('No commits yet')
  await open(['branches'])
  expect(ui.$('.empty h2')!.textContent).toBe('No branches yet')
})

it('lists commits by day, opens one, and loads older commits', async () => {
  await open(['commits'])
  expect(git().at(-1)).toEqual({ id: 'r', op: 'log', target: '', path: '' })
  expect(ui.$$('.commit-day').length).toBe(2)
  expect(ui.$$('.commit-groups .row-link').map((b) => b.textContent)).toEqual(['Commit 1', 'Commit 2'])
  await ui.click(ui.byText('Commit 2', '.row-link'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commit/' + commit(2).sha)
  await ui.click(ui.byText('Show older commits'))
  expect(git().at(-1)).toMatchObject({ op: 'log', skip: 2 })
  expect(ui.$$('.commit-groups .row-link')).toHaveLength(3)
  expect(ui.byText('Show older commits')).toBeUndefined()
  await ui.change(ui.$<HTMLSelectElement>('.branch-select select'), 'docs')
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commits/docs')
})

it('shows one path’s history and clears the filter', async () => {
  answers.log = () => ({ log: [], more: false })
  await open(['commits', 'main', 'src', 'a.ts'])
  expect(git().at(-1)).toMatchObject({ op: 'log', target: 'main', path: 'src/a.ts' })
  expect(ui.$('.path-filter')!.textContent).toContain('History of src/a.ts')
  expect(ui.$('.empty')!.textContent).toContain('Nothing on this branch changed this path.')
  await ui.click(ui.$('[aria-label="Show all commits"]'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commits/main')
})

it('shows a commit with its message, parents and diff', async () => {
  await open(['commit', 'abc1234'])
  expect(git().at(-1)).toEqual({ id: 'r', op: 'commit', commit: 'abc1234' })
  expect(ui.$('.commit-head h2')!.textContent).toBe('Commit 7')
  expect(ui.$('.commit-body')!.textContent).toBe('Longer\n\nexplanation')
  expect(tab('Commits').getAttribute('aria-current')).toBe('page')
  expect(ui.$('.diff-summary')!.textContent).toContain('2 files changed')
  await ui.click(ui.byText('pppppp', '.parents button'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commit/' + 'p'.repeat(40))
  await ui.click(ui.byText('All commits'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commits')
  answers.commit = () => Response.json({ error: 'Missing commit' }, { status: 404 })
  await open(['commit', 'ffff'])
  expect(ui.$('.empty h2')!.textContent).toBe('Commit not found')
  expect(ui.$('.empty')!.textContent).toContain('Missing commit')
})

it('reviews the first open entry: diff by file, commits and discussion', async () => {
  await open(['queue'])
  expect(git()).toContainEqual(expect.objectContaining({ op: 'review', entry: 11 }))
  expect(ui.$('.entry-head h2')!.textContent).toBe('Add login #1')
  expect(ui.$('.branch-flow')!.textContent).toContain('Queued by ada')
  expect(ui.$('.entry-description')!.textContent).toBe('Adds a login page')
  expect(ui.$('.merge-box')!.textContent).toContain('No conflicts. Ready to merge.')
  expect(ui.$$('.queue aside > button').map((b) => b.textContent)).toEqual([
    '1Add login #1feature → main',
    '2Docs #2docs → main',
  ])
  // Files changed, with line numbers, as unified or split.
  expect(ui.byText('Files changed', '.review-tabs button')!.textContent).toContain('2')
  expect(ui.$$('.diff-file')).toHaveLength(2)
  expect(ui.$$('.diff-file')[0].querySelectorAll('tr.diff-add')).toHaveLength(1)
  await ui.click(ui.byText('Split', '.diff-summary button'))
  expect(ui.$('.split-table')).not.toBeNull()
  expect(localStorage.getItem('diff-layout')).toBe('split')
  await ui.click(ui.byText('View file', '.diff-file button'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/feature/x.ts')
  // Commits to be merged.
  await ui.click(ui.byText('Commits', '.review-tabs button'))
  expect(ui.$('.commit-groups')!.textContent).toContain('Commit 5')
  // Discussion for this entry only.
  await ui.click(ui.byText('Discussion', '.review-tabs button'))
  await ui.flush()
  expect(ui.$$('.comment p').map((p) => p.textContent)).toEqual(['Looks good'])
  await ui.type(ui.$<HTMLTextAreaElement>('textarea[name=text]'), 'Ship it')
  await ui.submit(ui.$<HTMLFormElement>('.comments form'))
  expect(api.posts()).toContainEqual({ op: 'comment', id: 'r', anchor: 'queue/11', value: 'Ship it' })
})

it('⌘↩ sends a comment and blank comments are not sent', async () => {
  await open(['queue', '1'])
  await ui.click(ui.byText('Discussion', '.review-tabs button'))
  await ui.flush()
  const area = ui.$<HTMLTextAreaElement>('textarea[name=text]')!
  await ui.type(area, '   ')
  await ui.submit(ui.$<HTMLFormElement>('.comments form'))
  expect(api.posts().filter((p) => p.op === 'comment')).toHaveLength(0)
  await ui.type(area, 'Quick')
  await act(async () => {
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
  })
  expect(api.posts()).toContainEqual(expect.objectContaining({ op: 'comment', value: 'Quick' }))
})

it('merges with the chosen strategy, keeping the entry in view', async () => {
  await open(['queue'])
  await ui.change(ui.$<HTMLSelectElement>('[aria-label="Merge strategy"]'), 'squash')
  await ui.click(ui.byText('Merge', '.merge-box button'))
  expect(go).toHaveBeenCalledWith('/repositories/r/queue/1')
  expect(git()).toContainEqual({ id: 'r', op: 'merge', entry: 11, a: 'a1', b: 'b1', strategy: 'squash' })
  expect(failures).toEqual(['Merge failed'])
  expect(ops().at(-1)).toBe('browse')
})

it('moves an entry up, closes it, and reopens closed entries', async () => {
  await open(['queue', '2'], 2)
  expect(ui.$('.entry-head h2')!.textContent).toBe('Docs #2')
  await ui.click(ui.byText('Move up'))
  expect(git()).toContainEqual({ id: 'r', op: 'raise', entry: 12 })
  await ui.click(ui.byText('Close', '.entry-head button'))
  expect(git()).toContainEqual({ id: 'r', op: 'close', entry: 12 })
  // The first entry can't move up.
  await open(['queue', '1'], 2)
  expect(ui.byText('Move up')).toBeUndefined()
  await open(['queue', '4'], 2)
  expect(ui.$('.merge-box')!.textContent).toContain('Closed without merging')
  expect(ui.$('.queue [aria-pressed=true]')!.textContent).toContain('Closed')
  await ui.click(ui.byText('Reopen'))
  expect(git()).toContainEqual({ id: 'r', op: 'reopen', entry: 14 })
})

it('a merged entry links its merge commit and offers to delete the branch', async () => {
  await open(['queue', '3'])
  expect(git()).toContainEqual(expect.objectContaining({ op: 'review', entry: 13 }))
  expect(ui.$('.merge-box')!.textContent).toContain('Merged into main')
  expect(ui.$('[aria-label="Merge strategy"]')).toBeNull()
  expect(ui.byText('Commits', '.review-tabs button')).toBeUndefined()
  expect(ui.byText('View file', '.diff-file button')).toBeUndefined()
  await ui.click(ui.byText('cccccc', '.merge-box button'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commit/' + 'c'.repeat(40))
  await ui.click(ui.byText('Delete branch old'))
  await ui.click(ui.byText('Delete branch', 'dialog button.danger'))
  expect(git()).toContainEqual({ id: 'r', op: 'delete-branch', source: 'old', a: '' })
})

it('filters the queue and says when a list is empty', async () => {
  info.queue = [entries[0]]
  await open(['queue'])
  await ui.click(ui.byText('Merged', '.queue .segmented button'))
  expect(ui.$('.queue .hint')!.textContent).toBe('No merged changes yet.')
  expect(ui.$('.queue main .empty h2')!.textContent).toBe('No merged changes')
  await ui.click(ui.byText('Closed', '.queue .segmented button'))
  expect(ui.$('.queue .hint')!.textContent).toBe('Nothing was closed.')
  info.queue = []
  await open([])
  await open(['queue'])
  expect(ui.$('.queue main .empty h2')!.textContent).toBe('Nothing queued')
  await ui.click(ui.byText('Queue changes', '.empty button'))
  expect(document.querySelector('dialog')!.getAttribute('aria-label')).toBe('Queue changes')
})

it('shows conflicts with how to resolve them, and review failures', async () => {
  answers.review = () => ({ diff: '', conflict: true, a: 'a', b: 'b', commits: [] })
  await open(['queue'])
  expect(ui.$('.merge-box')!.textContent).toContain('Conflicts must be resolved locally')
  expect(ui.$('.conflict-help')!.textContent).toContain('git merge origin/main')
  expect(ui.byText('Merge', '.merge-box button')!.disabled).toBe(true)
  await ui.click(ui.byText('Commits', '.review-tabs button'))
  expect(ui.$('.queue main')!.textContent).toContain('No commits to merge.')
  answers.review = () => ({ diff: '', conflict: false, a: 'same', b: 'same' })
  await open(['queue', '2'])
  expect(ui.$('.merge-box')!.textContent).toContain('Up to date')
  expect(ui.$('.diff-none')!.textContent).toBe('Nothing to merge: the branches have the same files.')
  answers.review = () => Response.json({ error: 'Missing branch' }, { status: 409 })
  await open(['queue', '1'])
  expect(ui.$('.merge-box')!.textContent).toContain('Missing branch')
})

it('readers see the queue without changing it', async () => {
  await open(['queue'], 1)
  expect(ui.byText('Queue', '.queue-head button')).toBeUndefined()
  expect(ui.$('[aria-label="Merge strategy"]')).toBeNull()
  expect(ui.byText('Close', '.entry-head button')).toBeUndefined()
  await ui.click(ui.byText('Discussion', '.review-tabs button'))
  await ui.flush()
  expect(ui.$('.comments form')).toBeNull()
})

it('queues changes from a dialog that refuses the same branch twice', async () => {
  await open(['queue'])
  await ui.click(ui.byText('Queue', '.queue-head button'))
  const dialog = () => document.querySelector('dialog')!
  const source = dialog().querySelector<HTMLSelectElement>('[name=source]')!
  expect(source.value).toBe('feature')
  expect(dialog().querySelector<HTMLSelectElement>('[name=target]')!.value).toBe('main')
  await ui.change(source, 'main')
  expect(dialog().querySelector('[role=alert]')!.textContent).toBe('Choose two different branches.')
  expect(dialog().querySelector<HTMLButtonElement>('button.primary')!.disabled).toBe(true)
  await ui.change(source, 'docs')
  await ui.type(dialog().querySelector<HTMLInputElement>('[name=title]'), 'Docs')
  await ui.submit(dialog().querySelector('form'))
  expect(git()).toContainEqual({
    id: 'r',
    op: 'queue',
    source: 'docs',
    target: 'main',
    title: 'Docs',
    description: '',
  })
  expect(go).toHaveBeenLastCalledWith('/repositories/r/queue/9')
  expect(document.querySelector('dialog')).toBeNull()
})

it('lists branches newest first with ahead and behind counts, and acts on them', async () => {
  await open(['branches'])
  expect(git().at(-1)).toEqual({ id: 'r', op: 'refs' })
  const rows = () => ui.$$('.branch-rows > div')
  expect(rows().map((r) => r.querySelector('.row-link')!.textContent)).toEqual([
    'feature',
    'main',
    'docs',
    'old',
  ])
  expect(rows()[0].querySelector('.ahead-behind')!.textContent).toBe('1 behind3 ahead')
  expect(rows()[1].textContent).toContain('Default')
  // Queued branches link their entry instead of offering to queue again.
  expect(rows()[0].querySelector('button.badge')!.textContent).toBe(' #1')
  await ui.click(rows()[0].querySelector<HTMLElement>('button.badge'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/queue/1')
  await ui.click(rows()[0].querySelector<HTMLElement>('.row-link'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/feature')
  await ui.click(rows()[1].querySelector<HTMLElement>('.row-link'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r')
  await ui.click(rows()[3].querySelector<HTMLElement>('[aria-label="Commits on old"]'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commits/old')
  await ui.click(ui.byText('Queue', '.branch-rows > div:nth-child(4) button'))
  expect(document.querySelector<HTMLSelectElement>('dialog [name=source]')!.value).toBe('old')
  await ui.click(document.querySelector<HTMLButtonElement>('dialog [aria-label=Close]'))
  await ui.click(ui.$('[aria-label="Delete old"]'))
  await ui.click(ui.byText('Delete branch', 'dialog button.danger'))
  expect(git()).toContainEqual({ id: 'r', op: 'delete-branch', source: 'old', a: 'o'.repeat(40) })
  expect(ops().slice(-2)).toEqual(['browse', 'refs'])
  await ui.type(ui.$<HTMLInputElement>('[aria-label="Filter branches"]'), 'doc')
  expect(rows().map((r) => r.querySelector('.row-link')!.textContent)).toEqual(['docs'])
  await ui.type(ui.$<HTMLInputElement>('[aria-label="Filter branches"]'), 'zzz')
  expect(ui.$('.muted')!.textContent).toBe('No branches match “zzz”.')
})

it('readers can’t queue or delete branches', async () => {
  await open(['branches'], 1)
  expect(ui.$('[aria-label="Delete old"]')).toBeNull()
  expect(ui.byText('Queue', '.branch-rows button')).toBeUndefined()
})

it('lists releases with Markdown notes and publishes, edits and deletes them', async () => {
  await open(['releases'])
  const card = ui.$('article.release')!
  expect(card.querySelector('h3')!.textContent).toContain('Latest')
  expect(card.querySelector('.markdown strong')!.textContent).toBe('release')
  await ui.click(card.querySelector<HTMLButtonElement>('.card-head > button'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commit/' + 't'.repeat(40))
  // The form starts on the tag that has no release yet.
  expect(ui.$<HTMLSelectElement>('select[name=title]')!.value).toBe('v0.9.0')
  await ui.type(ui.$<HTMLTextAreaElement>('textarea[name=description]'), 'Beta notes')
  await ui.submit(ui.$<HTMLFormElement>('#release-form'))
  expect(git()).toContainEqual({ id: 'r', op: 'release', title: 'v0.9.0', description: 'Beta notes' })
  // Editing fills in the existing notes.
  await ui.click(ui.$('[aria-label="Edit v1.0.0"]'))
  expect(ui.$('#release-form h3')!.textContent).toBe('Edit release v1.0.0')
  expect(ui.$<HTMLTextAreaElement>('textarea[name=description]')!.value).toBe('First **release**')
  await ui.click(ui.byText('Cancel', '#release-form button'))
  expect(ui.$('#release-form h3')!.textContent).toBe('Publish a release')
  await ui.click(ui.$('[aria-label="Delete release v1.0.0"]'))
  await ui.click(ui.byText('Delete release', 'dialog button.danger'))
  expect(git()).toContainEqual({ id: 'r', op: 'unrelease', title: 'v1.0.0' })
  // Every tag, with its commit.
  const tags = ui.$$('.releases > section:last-of-type .rows > div')
  expect(tags.map((t) => t.querySelector('strong')!.textContent)).toEqual(['v1.0.0', 'v0.9.0'])
  expect(tags[0].textContent).toContain('Released')
  await ui.click(tags[1].querySelector('button'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commit/' + 'u'.repeat(40))
})

it('asks for a tag before a release can be published, and hides publishing from readers', async () => {
  info = { ...base(), tags: [], releases: [] }
  await open(['releases'])
  expect(ui.$('.empty h2')!.textContent).toBe('No releases yet')
  expect(ui.$('#release-form')!.textContent).toContain('Push a tag first')
  expect(ui.$$('.empty h2').map((h) => h.textContent)).toContain('No tags yet')
  await open(['releases'], 1)
  expect(ui.$('#release-form')).toBeNull()
})

it('settings: cloning, the default branch and branch protection for managers only', async () => {
  await open(['settings'])
  expect(ui.$('.card .copy-field code')!.textContent).toBe(location.origin + '/git/me/app.git')
  const head = ui.$<HTMLSelectElement>('[aria-label="Default branch"]')!
  expect(ui.byText('Save', '.card button')!.disabled).toBe(true)
  await ui.change(head, 'docs')
  await ui.click(ui.byText('Save', '.card button'))
  expect(git()).toContainEqual({ id: 'r', op: 'default', target: 'docs' })
  expect(ui.$$('.card .badge').at(-1)!.textContent).toBe('Off')
  info = { ...base(), repo: { remote: 'me/app.git', protected: true } }
  await ui.click(ui.byText('Block all direct pushes'))
  expect(ops().slice(-2)).toEqual(['protect', 'browse'])
  expect(ui.$$('.card .badge').at(-1)!.textContent).toBe('On')
  expect(ui.$('.repo-heading .badge.accent')!.textContent).toBe('Protected')
  await open(['settings'], 2)
  expect(ui.byText('Allow direct pushes')).toBeUndefined()
  expect(ui.$('[aria-label="Default branch"]')).toBeNull()
})

it('repositories in mounted folders are read-only: no queue, releases or settings', async () => {
  info = {
    ...base(),
    repo: { remote: '_mount/r.git', protected: false, readOnly: true },
    queue: [],
    releases: [],
  }
  await open(['queue'])
  expect(ui.$('.repo-heading .badge')!.textContent).toBe(' Read-only')
  expect(ui.$$('.repo-tabs button').map((b) => b.textContent!.replace(/\d+$/, ''))).toEqual([
    'Code',
    'Commits',
    'Branches',
    'Tags',
  ])
  // The queue address shows the code.
  expect(ui.$('.file-list')).not.toBeNull()
  expect(ui.$('.repo-about')!.textContent).not.toContain('Open in queue')
  await open(['releases'])
  expect(ui.$$('.section-title').map((h) => h.textContent)).toEqual(['Tags'])
  info = { ...info, branches: [], files: [], log: [], commits: [] }
  await open([])
  expect(ui.$('.empty')!.textContent).toContain('Commit to it on the host')
})

it('large file diffs wait for a click, and files collapse', async () => {
  const lines = Array.from({ length: 450 }, (_, i) => '+line ' + i)
  answers.commit = () => ({
    ...commit(7),
    body: '',
    parents: [],
    diff: [
      'diff --git a/big b/big',
      '@@ -0,0 +1,450 @@',
      ...lines,
      'diff --git a/bin b/bin',
      'Binary files a/bin and b/bin differ',
      'diff --git a/a b/c',
      'rename from a',
      'rename to c',
    ].join('\n'),
  })
  await open(['commit', 'abcd'])
  expect(ui.$('.diff-file .diff-message')!.textContent).toContain('Large diff: 450 changed lines.')
  await ui.click(ui.byText('Load diff'))
  expect(ui.$$('.diff-file')[0].querySelectorAll('tr.diff-add')).toHaveLength(450)
  expect(ui.$$('.diff-file')[1].textContent).toContain('Binary file not shown.')
  expect(ui.$$('.diff-file')[2].textContent).toContain('a → c')
  expect(ui.$$('.diff-file')[2].textContent).toContain('Renamed without changes.')
  await ui.click(ui.byText('Collapse all'))
  expect(ui.$$('.diff-file .diff-body')).toHaveLength(0)
  await ui.click(ui.$('[aria-label="Show big"]'))
  expect(ui.$$('.diff-file .diff-body')).toHaveLength(1)
  await ui.click(ui.byText('Collapse all'))
  await ui.click(ui.byText('Expand all'))
  expect(ui.$$('.diff-file .diff-body')).toHaveLength(1)
  await ui.click(ui.$('[aria-label="Hide big"]'))
  expect(ui.$$('.diff-file .diff-body')).toHaveLength(0)
  // The index opens a file and jumps to it.
  await ui.click(ui.byText('big', '.diff-index button'))
  expect(ui.$$('.diff-file .diff-body')).toHaveLength(1)
  expect(ui.byText('Expand all')).toBeUndefined()
})

it('commit hashes copy the full hash, and README anchors stay on the page', async () => {
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
  info.readme = '[Jump](#usage)'
  await open()
  expect(ui.byText('Jump', '.markdown a')!.getAttribute('href')).toBe('#usage')
  expect(ui.byText('Jump', '.markdown a')!.getAttribute('target')).toBeNull()
  vi.useFakeTimers()
  await ui.click(ui.$('.commit-bar .hash'))
  expect(writeText).toHaveBeenCalledWith(commit(1).sha)
  expect(ui.$('.commit-bar .hash')!.getAttribute('title')).toBe('Copied')
  await act(async () => vi.advanceTimersByTime(2000))
  expect(ui.$('.commit-bar .hash')!.getAttribute('title')).toBe('Copy the full commit hash')
})

it('older servers without structured commits still show the latest commit', async () => {
  info = {
    ...base(),
    log: undefined,
    last: undefined,
    head: undefined,
    commits: ['abc Ada • Old style'],
  }
  await open()
  expect(ui.$('.commit-bar')!.textContent).toContain('AdaOld style')
  expect(ui.$('.about-list code')!.textContent).toBe('main')
})
