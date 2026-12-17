// @vitest-environment jsdom
// The repository screen: browsing files on a branch, the merge queue with review, discussion and merge,
// commits, branches, releases, protection settings, and copying the clone URL.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { COPY_FAILED } from '../../../ui/src/platform'
import { fakeApi, item, mount, polyfillDialog, state } from '../dom.test-utils'
import { Repository } from './Repository'

type Entry = {
  id: number
  number: number
  title: string
  description: string
  source: string
  target: string
  merged: string | null
}
const entries: Entry[] = [
  {
    id: 11,
    number: 1,
    title: 'Add login',
    description: 'Adds a login page',
    source: 'feature',
    target: 'main',
    merged: null,
  },
  { id: 12, number: 2, title: 'Docs', description: '', source: 'docs', target: 'main', merged: null },
  {
    id: 13,
    number: 3,
    title: 'Old work',
    description: '',
    source: 'old',
    target: 'main',
    merged: '2026-01-01',
  },
]
const DIFF = [
  'diff --git a/x b/x',
  'index 1..2',
  '--- a/x',
  '+++ b/x',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  ' same',
  '',
].join('\n')
const base = () => ({
  repo: { remote: 'me/app.git', protected: false },
  current: 'main',
  commits: ['abc123 Ada • Fix the bug', 'def456 Initial import', ''],
  branches: ['main', 'feature'],
  tags: ['v1.0.0'],
  readme: '# App\n\nHello <b>raw</b> ![logo](logo.png)',
  files: [
    { name: 'src', folder: true },
    { name: 'README.md', folder: false },
  ],
  queue: entries,
  releases: [
    { tag: 'v1.0.0', notes: 'First release' },
    { tag: 'v0.9.0', notes: '' },
  ],
})
let info: ReturnType<typeof base> & { content?: string }
let diff: (entry: number) => unknown
let comments: { author: string; text: string; anchor: string }[]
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

beforeEach(() => {
  ui = mount()
  restoreDialog = polyfillDialog()
  failures.length = 0
  info = base()
  diff = () => ({ diff: DIFF, conflict: false, a: 'a1', b: 'b1' })
  comments = [
    { author: 'ada', text: 'Looks good', anchor: 'queue/11' },
    { author: 'bob', text: 'Elsewhere', anchor: 'queue/12' },
  ]
  api = fakeApi((call) => {
    if (call.url === '/api/v1/items' && call.body.op === 'detail')
      return { head: 1, comments, grants: [], revisions: [] }
    if (call.url === '/api/v1/items') return {}
    const op = call.body.op
    if (op === 'browse') return info
    if (op === 'review') return diff(call.body.entry)
    if (op === 'queue') return { ...entries[0], number: 9 }
    if (op === 'merge') return Response.json({ error: 'Merge failed' }, { status: 409 })
    return {}
  })
})
afterEach(async () => {
  await ui.unmount()
  restoreDialog()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.useRealTimers()
})

async function open(parts: string[] = [], level = 3) {
  await ui.render(
    <Repository
      x={{ ...repo, level }}
      s={state([repo])}
      go={go}
      refresh={vi.fn()}
      run={run}
      share={share}
      parts={['repositories', 'r', ...parts]}
    />,
  )
}

it('shows a loading state until the repository answers', async () => {
  let answer!: (v: unknown) => void
  api = fakeApi(() => new Promise((r) => (answer = r)))
  await open()
  expect(ui.$('[role=status]')!.textContent).toBe('Opening repository…')
  await act(async () => answer(info))
  expect(ui.$('h1')!.textContent).toBe('app')
})

it('browses the default branch with files, README, latest commit and counts', async () => {
  await open()
  expect(git()[0]).toEqual({ id: 'r', op: 'browse', target: 'main', path: '' })
  expect(ui.$('.commit-bar')!.textContent).toBe('AdaFix the bugabc123')
  expect(ui.$$('.panel > button').map((b) => b.textContent)).toEqual(['src', 'README.md'])
  expect(ui.$('.repo-toolbar small')!.textContent).toBe('2 branches · 1 tag')
  // README markdown is rendered without raw HTML or images.
  expect(ui.$('.markdown h1')!.textContent).toBe('App')
  expect(ui.$('.markdown b')).toBeNull()
  expect(ui.$('.markdown img')).toBeNull()
  expect(ui.$('.chips')!.textContent).toContain('v1.0.0')
  expect(ui.$('.copy-field code')!.textContent).toBe(location.origin + '/git/me/app.git')
  expect(ui.$('.badge.accent')).toBeNull()
  // Code tab is current; the queue tab counts open entries.
  const tabs = ui.$$('.repo-tabs button')
  expect(tabs[0].getAttribute('aria-current')).toBe('page')
  expect(tabs[1].querySelector('.count')!.textContent).toBe('2')

  await ui.click(ui.byText('src', '.panel > button'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/src')
  await ui.click(tabs[2])
  expect(go).toHaveBeenLastCalledWith('/repositories/r/commits')
  await ui.click(ui.byText('Share'))
  expect(share).toHaveBeenCalledWith(expect.objectContaining({ id: 'r' }))

  // Choosing a branch browses it.
  await ui.change(ui.$<HTMLSelectElement>('[aria-label=Branch]'), 'feature')
  expect(git().at(-1)).toMatchObject({ op: 'browse', target: 'feature' })
})

it('shows a file inside a folder with a breadcrumb back up', async () => {
  info = {
    ...base(),
    repo: { remote: 'me/app.git', protected: true },
    tags: [],
    content: 'const a = 1\n',
  }
  info.branches = ['main']
  await open(['tree', 'src', 'my%20file.ts'], 2)
  expect(git()[0]).toMatchObject({ op: 'browse', path: 'src/my file.ts' })
  expect(ui.$('.badge.accent')!.textContent).toBe('Protected')
  expect(ui.$('.repo-toolbar small')!.textContent).toBe('1 branch · 0 tags')
  expect(ui.$('.code')!.textContent).toContain('const a = 1')
  // No README inside a folder, and no tags yet.
  expect(ui.$('.markdown')).toBeNull()
  expect(ui.$('aside')!.textContent).toContain('No tags yet')
  expect(ui.byText('Share')).toBeUndefined()
  const crumbs = ui.$$('.path button')
  expect(crumbs.map((b) => b.textContent)).toEqual(['app', 'src', 'my file.ts'])
  expect(crumbs[2].getAttribute('aria-current')).toBe('location')
  expect(crumbs[0].getAttribute('aria-current')).toBeNull()
  await ui.click(crumbs[1])
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/src')
  await ui.click(crumbs[0])
  expect(go).toHaveBeenLastCalledWith('/repositories/r')
})

it('links into nested folders from a folder listing', async () => {
  info.files = [{ name: 'a b', folder: false }]
  info.commits = ['abc123 no separator here']
  await open(['tree', 'src'])
  expect(ui.$('.commit-bar strong')).toBeNull()
  expect(ui.$('.commit-bar span')!.textContent).toBe('no separator here')
  await ui.click(ui.byText('a b', '.panel > button'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/tree/src/a%20b')
})

it('explains how to push the first commit to an empty repository', async () => {
  info = { ...base(), branches: [], commits: [], tags: [], readme: '', files: [], queue: [] }
  await open()
  expect(ui.$('h3')!.textContent).toBe('Push your first commit')
  expect(ui.$('pre')!.textContent).toContain(
    'git remote add origin ' + location.origin + '/git/me/app.git',
  )
  expect(ui.$('.repo-tabs .count')).toBeNull()
  await ui.click(ui.byText('Create an access token'))
  expect(go).toHaveBeenCalledWith('/settings/security')
})

it('lists branches and browses one', async () => {
  await open(['branches'])
  const rows = ui.$$('.rows > div')
  expect(rows.map((r) => r.querySelector('strong')!.textContent)).toEqual(['main', 'feature'])
  expect(rows[0].textContent).toContain('Current')
  expect(rows[1].textContent).not.toContain('Current')
  await ui.click(rows[1].querySelector('button'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r')
  expect(git().at(-1)).toMatchObject({ op: 'browse', target: 'feature' })
})

it('says when there are no branches', async () => {
  info.branches = []
  await open(['branches'])
  expect(ui.$('.empty h2')!.textContent).toBe('No branches yet')
})

it('lists commits with author and hash, or says there are none', async () => {
  await open(['commits'])
  expect(ui.$('.repo-toolbar small')!.textContent).toBe('Showing the latest 2 commits')
  const rows = ui.$$('.rows > div')
  expect(rows[0].textContent).toBe('Fix the bugAdaabc123')
  expect(rows[1].querySelector('small')).toBeNull()
  expect(rows[1].textContent).toBe('Initial importdef456')
  info.commits = ['']
  await open(['branches'])
  await open(['commits'])
  expect(ui.$('.empty h2')!.textContent).toBe('No commits yet')
})

it('turns branch protection on and off for owners only', async () => {
  await open(['settings'])
  expect(ui.$('.card .badge')!.textContent).toBe('Off')
  expect(ui.$('.stack')!.textContent).toContain('Anyone with write access')
  info = { ...base(), repo: { remote: 'me/app.git', protected: true } }
  await ui.click(ui.byText('Block all direct pushes'))
  expect(
    git()
      .slice(-2)
      .map((b) => b.op),
  ).toEqual(['protect', 'browse'])
  expect(ui.$$('.card .badge').at(-1)!.textContent).toBe('On')
  expect(ui.byText('Allow direct pushes')).toBeDefined()
  await open(['settings'], 2)
  expect(ui.byText('Allow direct pushes')).toBeUndefined()
})

it('lists releases and publishes notes for a tag', async () => {
  await open(['releases'])
  const cards = ui.$$('article.card')
  expect(cards.map((c) => c.querySelector('p')!.textContent)).toEqual([
    'First release',
    'No release notes.',
  ])
  await ui.type(ui.$<HTMLTextAreaElement>('textarea[name=description]'), 'Fixes')
  await ui.submit(ui.$<HTMLFormElement>('form.card'))
  expect(git().at(-2)).toEqual({
    id: 'r',
    op: 'release',
    target: 'main',
    path: '',
    title: 'v1.0.0',
    description: 'Fixes',
  })
  expect(git().at(-1)!.op).toBe('browse')
})

it('asks for a tag before a release can be published, and hides publishing from readers', async () => {
  info = { ...base(), tags: [], releases: [] }
  await open(['releases'])
  expect(ui.$('.empty h2')!.textContent).toBe('No releases yet')
  expect(ui.$('form.card')!.textContent).toContain('Push a tag first')
  expect(ui.byText('Publish release')).toBeUndefined()
  await open(['releases'], 1)
  expect(ui.$('form.card')).toBeNull()
})

it('reviews the first queued change as a unified or split diff', async () => {
  await open(['queue'])
  expect(git()).toContainEqual(expect.objectContaining({ op: 'review', entry: 11 }))
  expect(ui.$('.entry-head h2')!.textContent).toBe('Add login #1')
  expect(ui.$('.entry-description')!.textContent).toBe('Adds a login page')
  expect(ui.$('.branch-flow')!.textContent).toBe('featuremain')
  expect(ui.$('.merge-box .badge')!.textContent).toBe(' No conflicts')
  const lines = ui.$$('.diff pre div')
  expect(lines.map((l) => l.className)).toEqual([
    'muted',
    'muted',
    'muted',
    'muted',
    'hunk',
    'removed',
    'added',
    '',
    '',
  ])
  expect(lines.at(-1)!.textContent).toBe(' ')
  // Discussion counts only this entry's comments.
  expect(ui.byText('Discussion')!.querySelector('.count')!.textContent).toBe('1')

  await ui.click(ui.byText('Split'))
  const [left, right] = ui.$$('.diff pre')
  expect([...left.children].map((l) => l.textContent)).toEqual([
    'diff --git a/x b/x',
    'index 1..2',
    '--- a/x',
    ' ',
    '@@ -1 +1 @@',
    '-old',
    ' ',
    ' same',
    ' ',
  ])
  expect(right.children[5].textContent).toBe(' ')
  expect(right.children[6].className).toBe('added')
  await ui.click(ui.byText('Unified'))
  expect(ui.$$('.diff pre')).toHaveLength(1)

  // Picking another entry navigates to it.
  await ui.click(ui.byText('Docs', 'aside button'))
  expect(go).toHaveBeenLastCalledWith('/repositories/r/queue/2')
  await ui.click(ui.byText('Move up'))
  const ops = git().map((b) => b.op)
  expect(git().find((b) => b.op === 'raise')).toMatchObject({ entry: 11 })
  // The queue reloads after moving the entry.
  expect(ops.slice(ops.indexOf('raise'), ops.indexOf('raise') + 2)).toEqual(['raise', 'browse'])
})

it('merges with the chosen strategy and reloads even when the merge fails', async () => {
  await open(['queue', '1'])
  await ui.change(ui.$<HTMLSelectElement>('[aria-label="Merge strategy"]'), 'squash')
  await ui.click(ui.byText('Merge', '.merge-box button'))
  const ops = git()
  const at = ops.findIndex((b) => b.op === 'merge')
  expect(ops[at]).toEqual({
    id: 'r',
    op: 'merge',
    target: 'main',
    path: '',
    entry: 11,
    a: 'a1',
    b: 'b1',
    strategy: 'squash',
  })
  expect(ops[at + 1].op).toBe('browse')
  expect(failures).toEqual(['Merge failed'])
})

it('blocks merging conflicting or up-to-date changes', async () => {
  diff = (entry) => ({ diff: '', conflict: entry === 12, a: 'same', b: entry === 12 ? 'other' : 'same' })
  await open(['queue', '2'])
  expect(ui.$('.entry-head h2')!.textContent).toBe('Docs #2')
  expect(ui.$('.entry-description')).toBeNull()
  expect(ui.$('.merge-box .badge')!.textContent).toBe(' Conflicts must be resolved locally')
  expect(ui.byText('Merge', '.merge-box button')!.disabled).toBe(true)
  await open(['queue', '1'])
  expect(ui.$('.merge-box .badge')!.textContent).toBe('Up to date')
  expect(ui.byText('Merge', '.merge-box button')!.disabled).toBe(true)
})

it('discusses a queued change', async () => {
  await open(['queue'])
  await ui.click(ui.byText('Discussion'))
  expect(ui.$('[aria-label="Diff layout"]')).toBeNull()
  expect(ui.$$('.comment').map((c) => c.textContent)).toEqual(['adadaLooks good'])
  comments = [...comments, { author: 'me', text: 'Ship it', anchor: 'queue/11' }]
  const text = ui.$<HTMLTextAreaElement>('textarea[name=text]')!
  await ui.type(text, 'Ship it')
  await ui.submit(ui.$<HTMLFormElement>('.comments form'))
  expect(api.posts()).toContainEqual({ op: 'comment', id: 'r', anchor: 'queue/11', value: 'Ship it' })
  expect(ui.$$('.comment')).toHaveLength(2)
  expect(text.value).toBe('')
  await ui.click(ui.byText('Files changed'))
  expect(ui.$('.diff')).not.toBeNull()
})

it('shows an empty discussion, and readers can neither comment, merge nor queue', async () => {
  comments = []
  await open(['queue'], 1)
  expect(ui.byText('Move up')).toBeUndefined()
  expect(ui.$('[aria-label="Merge strategy"]')).toBeNull()
  expect(ui.byText('Queue', '.queue-head button')).toBeUndefined()
  await ui.click(ui.byText('Discussion'))
  expect(ui.$('.comments')!.textContent).toContain('No comments yet')
  expect(ui.$('.comments form')).toBeNull()
})

it('shows merged history separately from the active queue', async () => {
  await open(['queue'])
  await ui.click(ui.byText('History'))
  expect(ui.$$('aside > button').map((b) => b.textContent)).toEqual(['Old work #3old → main'])
  expect(git().at(-1)).toMatchObject({ op: 'review', entry: 13 })
  expect(ui.$('.merge-box .badge')!.textContent).toBe(' Merged')
  expect(ui.byText('Move up')).toBeUndefined()
  await ui.click(ui.byText('Active'))
  expect(ui.$$('aside > button')).toHaveLength(2)
})

it('queues a branch from an empty queue and opens the new entry', async () => {
  info.queue = []
  await open(['queue'])
  expect(ui.$('aside .hint')!.textContent).toBe('Nothing is queued.')
  expect(ui.$('main main .empty h2')!.textContent).toBe('Nothing queued')
  await ui.click(ui.byText('Queue changes'))
  const dialog = ui.$('dialog[aria-label="Queue changes"]')!
  expect(dialog.querySelector<HTMLSelectElement>('select[name=target]')!.value).toBe('main')
  await ui.click(ui.byText('Cancel', 'dialog button'))
  expect(ui.$('dialog')).toBeNull()
  await ui.click(ui.byText('Queue changes'))
  await ui.click(ui.$('dialog [aria-label=Close]'))
  expect(ui.$('dialog')).toBeNull()

  await ui.click(ui.byText('Queue', '.queue-head button'))
  await ui.change(ui.$<HTMLSelectElement>('dialog select[name=source]'), 'feature')
  await ui.type(ui.$<HTMLInputElement>('dialog input[name=title]'), 'Login')
  await ui.submit(ui.$<HTMLFormElement>('dialog form'))
  expect(git().find((b) => b.op === 'queue')).toEqual({
    id: 'r',
    op: 'queue',
    target: 'main',
    path: '',
    source: 'feature',
    title: 'Login',
    description: '',
  })
  expect(go).toHaveBeenLastCalledWith('/repositories/r/queue/9')
  expect(ui.$('dialog')).toBeNull()
})

it('says when nothing has been merged yet', async () => {
  info.queue = [entries[0]]
  await open(['queue'])
  await ui.click(ui.byText('History'))
  expect(ui.$('aside .hint')!.textContent).toBe('No merged changes yet.')
  expect(ui.$('main main .empty h2')!.textContent).toBe('No merged changes')
  expect(ui.byText('Queue changes', '.empty button')).toBeUndefined()
})

it('ignores a review that arrives after another entry was chosen', async () => {
  const pending: ((v: unknown) => void)[] = []
  diff = (entry) =>
    entry === 11
      ? new Promise((r) => pending.push(r))
      : { diff: '+docs', conflict: false, a: 'x', b: 'y' }
  await open(['queue', '1'])
  expect(ui.$('[role=status]')!.textContent).toBe('Loading changes…')
  await open(['queue', '2'])
  expect(ui.$('.diff')!.textContent).toBe('+docs')
  await act(async () => pending[0]({ diff: '+login', conflict: false, a: 'a', b: 'b' }))
  expect(ui.$('.diff')!.textContent).toBe('+docs')
  expect(ui.$('.entry-head h2')!.textContent).toBe('Docs #2')
})

it('copies the clone URL and resets the button after a moment', async () => {
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await open()
  const button = ui.byText('Copy clone URL')!
  expect(button.title).toBe(location.origin + '/git/me/app.git')
  await ui.click(button)
  expect(writeText).toHaveBeenCalledWith(location.origin + '/git/me/app.git')
  expect(button.textContent).toContain('Copied')
  await act(async () => vi.advanceTimersByTime(1600))
  expect(button.textContent).toContain('Copy clone URL')
})

it('explains a refused clipboard on the copy button', async () => {
  vi.stubGlobal('navigator', {
    clipboard: { writeText: vi.fn(async () => Promise.reject(Error('no'))) },
  })
  document.execCommand = vi.fn(() => false)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await open()
  const button = ui.byText('Copy clone URL')!
  await ui.click(button)
  expect(button.textContent).toContain('Couldn’t copy')
  expect(button.title).toBe(COPY_FAILED)
  await act(async () => vi.advanceTimersByTime(6000))
  expect(button.textContent).toContain('Copy clone URL')
  Reflect.deleteProperty(document, 'execCommand')
})

it('browses a repository in a mounted folder read-only, without a queue, releases or settings', async () => {
  info = {
    ...base(),
    repo: { remote: '_mount/r.git', protected: false, readOnly: true },
    queue: [],
    releases: [],
  } as never
  await open(['queue'])
  expect(ui.$('.repo-heading .badge')!.textContent).toContain('Read-only')
  expect(ui.$$('.repo-tabs button').map((b) => b.textContent)).toEqual(['Code', 'Commits', 'Branches'])
  // A link to a hidden tab shows the code instead.
  expect(ui.$$('.panel > button').map((b) => b.textContent)).toEqual(['src', 'README.md'])
  expect(git().map((c) => c.op)).toEqual(['browse'])
  expect(ui.$('aside h3:nth-of-type(2)')!.textContent).toBe('Tags')
  expect(ui.$('.copy-field code')!.textContent).toBe(location.origin + '/git/_mount/r.git')
})

it('explains an empty read-only repository instead of offering a first push', async () => {
  info = {
    ...base(),
    repo: { remote: '_mount/r.git', protected: false, readOnly: true },
    branches: [],
    queue: [],
    releases: [],
  } as never
  await open()
  expect(ui.$('main')!.textContent).toContain('Commit to it on the host')
  expect(ui.$('main')!.textContent).not.toContain('Push your first commit')
  await ui.unmount()
  ui = mount()
  await open(['branches'])
  expect(ui.$('main')!.textContent).toContain('This repository has no commits yet.')
})
