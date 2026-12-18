// @vitest-environment node
// Repository plumbing around git: the sandboxed git environment, bare repository setup, pack
// processes, browsing (branches, tree listings, blobs, README, log), commit diffs, reviews and squash
// merges. git is a scripted fake; nothing runs.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

type Call = { exe: string; argv: string[]; options: any; input?: string }
const h = vi.hoisted(() => ({
  calls: [] as Call[],
  answers: {} as Record<string, string | Error>,
  dirs: [] as unknown[],
  spawned: [] as unknown[],
}))
vi.mock('node:fs/promises', () => ({ mkdir: async (...args: unknown[]) => void h.dirs.push(args) }))
vi.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => {
    h.spawned.push(args)
    return { pid: 1 }
  },
  execFile: (
    exe: string,
    argv: string[],
    options: unknown,
    done: (e: Error | null, out: string) => void,
  ) => {
    const call: Call = { exe, argv, options }
    h.calls.push(call)
    const key = argv.slice(2).join(' ')
    const answer = Object.entries(h.answers).find(([prefix]) => key.startsWith(prefix))?.[1] ?? ''
    queueMicrotask(() => (answer instanceof Error ? done(answer, '') : done(null, answer + '\n')))
    return {
      stdin: {
        on() {},
        end(input?: string) {
          call.input = input
        },
      },
    }
  },
}))

const { run, repository, pack, execute } = await import('./repository')
const ID = randomUUID()
const git = () => h.calls.map((c) => c.argv.slice(2).join(' '))
const base = {
  id: ID,
  op: 'browse',
  source: '',
  target: 'main',
  path: '',
  operation: randomUUID(),
  title: 'Merge feature',
  a: '',
  b: '',
  strategy: 'merge',
}

beforeEach(() => {
  h.calls = []
  h.answers = {}
  h.dirs = []
  h.spawned = []
})
afterEach(() => {
  delete process.env.REPO_ROOT
})

describe('git process', () => {
  test('runs git without hooks, system config or the server environment', async () => {
    process.env.SOME_SECRET = 'leak'
    h.answers = { status: 'clean  ' }
    expect(await run('/repo', ['status'], 'input')).toBe('clean')
    const [call] = h.calls
    expect(call.exe).toBe('git')
    expect(call.argv).toEqual(['-c', 'core.hooksPath=/dev/null', 'status'])
    expect(call.input).toBe('input')
    expect(call.options).toMatchObject({ cwd: '/repo', timeout: 30000, maxBuffer: 4000000 })
    expect(call.options.env).toMatchObject({
      HOME: '/nonexistent',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_COMMITTER_NAME: 'DevDrive',
      GIT_COMMITTER_EMAIL: 'merge@devdrive.local',
    })
    expect(call.options.env.SOME_SECRET).toBeUndefined()
    delete process.env.SOME_SECRET
  })

  test('git failures reject', async () => {
    h.answers = { fsck: Error('corrupt') }
    await expect(run('/repo', ['fsck'])).rejects.toThrow('corrupt')
  })

  test('pack runs upload-pack or receive-pack in the repository', () => {
    pack('/repo', false, ['--stateless-rpc'])
    pack('/repo', true, [])
    expect(h.spawned).toEqual([
      [
        'git',
        ['-c', 'core.hooksPath=/dev/null', 'upload-pack', '--stateless-rpc', '.'],
        { cwd: '/repo', env: expect.objectContaining({ HOME: '/nonexistent' }) },
      ],
      ['git', ['-c', 'core.hooksPath=/dev/null', 'receive-pack', '.'], expect.anything()],
    ])
  })
})

describe('repository', () => {
  test('creates a bare repository named by its UUID under the repository root', async () => {
    expect(await repository(ID)).toBe('/data/git/' + ID)
    expect(h.dirs).toEqual([['/data/git/' + ID, { recursive: true }]])
    expect(git()).toEqual([
      'init --bare --initial-branch=main .',
      'config transfer.hideRefs refs/devdrive/',
    ])
    process.env.REPO_ROOT = '/srv/repos'
    expect(await repository(ID)).toBe('/srv/repos/' + ID)
  })

  test('anything but a UUID is refused before touching the disk', async () => {
    for (const id of ['../etc', ID + '/..', '', 'main']) await expect(repository(id)).rejects.toThrow()
    expect(h.dirs).toEqual([])
    expect(h.calls).toEqual([])
  })
})

describe('browse', () => {
  const LOG = 'log -60 --format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s'
  const line = (...f: string[]) => f.join('\x1f')
  test('an empty repository has no branches, files or commits', async () => {
    expect(await execute(base)).toEqual({
      branches: [],
      tags: [],
      files: [],
      commits: [],
      log: [],
      readme: '',
      ssh: false,
    })
  })

  test('lists the folder of the default branch, folders first, with README and recent commits', async () => {
    process.env.SSH_HOST_KEY = '/k'
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'dev\nmain',
      'for-each-ref --format=%(refname:short) refs/tags': 'v1',
      'symbolic-ref': Error('none'),
      'ls-tree': [
        '100644 blob bbb     120\tREADME.md',
        '040000 tree aaa       -\tsrc',
        '100644 blob ccc       5\tmy file.txt',
        '120000 blob ddd      11\tlink',
        '160000 commit eee     -\tvendor',
        '',
      ].join('\x00'),
      'cat-file blob refs/heads/main:README.md': '# Hello',
      [LOG]: [
        line('a'.repeat(40), 'abc1234', 'Ada', 'ada@x', '2026-12-01T10:00:00Z', 'first • really'),
        line('b'.repeat(40), 'def5678', 'Bob', 'bob@x', '2026-11-01T10:00:00Z', 'second'),
      ].join('\n'),
    }
    const result = await execute({ ...base, target: '' })
    delete process.env.SSH_HOST_KEY
    expect(result).toMatchObject({
      current: 'main',
      head: 'main',
      branches: ['dev', 'main'],
      tags: ['v1'],
      ssh: true,
      files: [
        { name: 'src', folder: true, type: 'tree' },
        { name: 'README.md', folder: false, type: 'blob', size: 120 },
        { name: 'my file.txt', folder: false, type: 'blob', size: 5 },
        { name: 'link', folder: false, type: 'link', size: 11 },
        { name: 'vendor', folder: false, type: 'module' },
      ],
      content: null,
      readme: '# Hello',
      readmeName: 'README.md',
      commits: ['abc1234 Ada • first • really', 'def5678 Bob • second'],
      log: [
        {
          sha: 'a'.repeat(40),
          hash: 'abc1234',
          author: 'Ada',
          email: 'ada@x',
          date: '2026-12-01T10:00:00Z',
          subject: 'first • really',
        },
        expect.objectContaining({ hash: 'def5678' }),
      ],
      last: expect.objectContaining({ hash: 'abc1234' }),
    })
    expect(git()).toContain('ls-tree -z -l refs/heads/main:')
  })

  test('the default branch is HEAD, then main, then master, then the first branch', async () => {
    const current = async (heads: string, head: string | Error) => {
      h.answers = {
        'for-each-ref --format=%(refname:short) refs/heads': heads,
        'symbolic-ref': head,
      }
      return ((await execute({ ...base, target: '' })) as { head?: string }).head
    }
    expect(await current('a\nmain\ntrunk', 'trunk')).toBe('trunk')
    expect(await current('a\nmain', Error('dangling'))).toBe('main')
    expect(await current('a\nmaster', 'gone')).toBe('master')
    expect(await current('b\na', '')).toBe('b')
  })

  test('prefers a Markdown README in the folder shown, and skips huge ones', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'main',
      'cat-file -t': 'tree',
      'ls-tree': ['100644 blob a 10\treadme.txt', '100644 blob b 10\tReadme.markdown', ''].join('\x00'),
      'cat-file blob refs/heads/main:docs/Readme.markdown': 'Docs',
    }
    expect(await execute({ ...base, path: 'docs' })).toMatchObject({
      readme: 'Docs',
      readmeName: 'Readme.markdown',
    })
    h.answers['ls-tree'] = '100644 blob a 9999999\tREADME.md\x00'
    expect(await execute({ ...base, path: 'docs' })).toMatchObject({ readme: '' })
  })

  test('shows a text file at a path, on a branch that falls back to the default', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'dev',
      'cat-file -t': 'blob',
      'cat-file -s': '9',
      'cat-file blob refs/heads/dev:src/index.ts': 'export {}',
      'log -1': line('c'.repeat(40), 'ccc', 'Cy', 'c@x', '2026-01-01T00:00:00Z', 'Edit index'),
    }
    const result = await execute({ ...base, target: 'missing', path: '/src/index.ts/' })
    expect(result).toMatchObject({
      current: 'dev',
      files: [],
      content: 'export {}',
      size: 9,
      binary: false,
      large: false,
      readme: '',
      last: { hash: 'ccc', subject: 'Edit index' },
    })
    expect(git()).toContain(
      'log -1 --format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s refs/heads/dev -- src/index.ts',
    )
  })

  test('binary and large files have no content', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'main',
      'cat-file -t': 'blob',
      'cat-file -s': '4',
      'cat-file blob': 'PNG\0',
    }
    expect(await execute({ ...base, path: 'logo.png' })).toMatchObject({ content: null, binary: true })
    h.answers['cat-file -s'] = String(3 * 1024 * 1024)
    expect(await execute({ ...base, path: 'big.txt' })).toMatchObject({
      content: null,
      large: true,
      binary: false,
    })
    expect(git().filter((c) => c.startsWith('cat-file blob'))).toHaveLength(1)
  })

  test('a path the branch lacks is reported as missing', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'main',
      'cat-file -t': Error('not found'),
    }
    expect(await execute({ ...base, path: 'gone.ts' })).toMatchObject({
      current: 'main',
      missing: true,
      files: [],
      content: null,
    })
  })

  test('paths with empty, "." or ".." parts are refused', async () => {
    h.answers = { 'for-each-ref --format=%(refname:short) refs/heads': 'main' }
    for (const path of ['a/../b', './a', 'a//b', '..'])
      await expect(execute({ ...base, path })).rejects.toThrow('Invalid path')
  })

  test('a folder path lists that folder', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'main',
      'cat-file -t': 'tree',
      'ls-tree': '100644 blob a 3\tindex.ts\x00',
    }
    const result = await execute({ ...base, path: 'src' })
    expect(result).toMatchObject({
      files: [{ name: 'index.ts', folder: false, size: 3 }],
      content: null,
    })
    expect(git()).toContain('ls-tree -z -l refs/heads/main:src')
  })
})

describe('history, commits, files and refs', () => {
  const entry = (n: number) =>
    [n.toString(16).padStart(40, '0'), 'h' + n, 'Ada', 'a@x', '2026-01-01T00:00:00Z', 'c' + n].join(
      '\x1f',
    )
  test('history pages 50 commits at a time, optionally for one path', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'main',
      log: Array.from({ length: 51 }, (_, i) => entry(i)).join('\n'),
    }
    const page = (await execute({ ...base, op: 'log', skip: 50, path: 'src/a.ts' })) as {
      log: unknown[]
      more: boolean
    }
    expect(page.log).toHaveLength(50)
    expect(page.more).toBe(true)
    expect(git()).toContain(
      'log -51 --skip=50 --format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s refs/heads/main -- src/a.ts',
    )
    h.answers.log = entry(1)
    expect(await execute({ ...base, op: 'log' })).toMatchObject({ more: false, log: [{ hash: 'h1' }] })
    await expect(execute({ ...base, op: 'log', skip: -1 })).rejects.toThrow()
  })

  test('history, the file list and downloads of an empty repository', async () => {
    expect(await execute({ ...base, op: 'log' })).toEqual({ log: [], more: false })
    expect(await execute({ ...base, op: 'files' })).toEqual({ files: [], truncated: false })
    await expect(execute({ ...base, op: 'raw', path: 'a' })).rejects.toThrow('Missing file')
  })

  test('a commit shows its message, parents and the diff against its first parent', async () => {
    const sha = 'f'.repeat(40)
    h.answers = {
      'rev-parse --verify abc1^{commit}': sha,
      'show -s': [
        sha,
        'fff',
        'Ada',
        'a@x',
        '2026-01-01T00:00:00Z',
        'p1 p2',
        'Subject',
        'Body\n\nMore\n',
      ].join('\x1f'),
      ['diff --no-ext-diff --no-textconv --find-renames p1 ' + sha]: '+x',
    }
    expect(await execute({ ...base, op: 'commit', commit: 'abc1' })).toEqual({
      sha,
      hash: 'fff',
      author: 'Ada',
      email: 'a@x',
      date: '2026-01-01T00:00:00Z',
      subject: 'Subject',
      body: 'Body\n\nMore',
      parents: ['p1', 'p2'],
      diff: '+x',
    })
    const call = h.calls.find((c) => c.argv.includes('diff'))!
    expect(call.options.maxBuffer).toBe(16000000)
  })

  test('a root commit shows everything it added', async () => {
    const sha = 'e'.repeat(40)
    h.answers = {
      'rev-parse': sha,
      'show -s': [sha, 'eee', 'Ada', 'a@x', 'd', '', 'Initial', ''].join('\x1f'),
      ['show --no-ext-diff --no-textconv --find-renames --format= ' + sha]: '+all',
    }
    expect(await execute({ ...base, op: 'commit', commit: sha })).toMatchObject({
      parents: [],
      body: '',
      diff: '+all',
    })
  })

  test('commit names must be hexadecimal hashes', async () => {
    for (const commit of ['', 'abc', 'HEAD', '--all', 'A'.repeat(40), 'a'.repeat(41)])
      await expect(execute({ ...base, op: 'commit', commit })).rejects.toThrow()
    expect(git().filter((c) => !c.startsWith('init') && !c.startsWith('config'))).toEqual([])
  })

  test('the file finder lists every path on the branch, up to a limit', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'main',
      'ls-tree -r': 'a.ts\0src/b.ts\0',
    }
    expect(await execute({ ...base, op: 'files' })).toEqual({
      files: ['a.ts', 'src/b.ts'],
      truncated: false,
    })
    h.answers['ls-tree -r'] = Array.from({ length: 20001 }, (_, i) => 'f' + i).join('\0')
    const many = (await execute({ ...base, op: 'files' })) as { files: string[]; truncated: boolean }
    expect(many.files).toHaveLength(20000)
    expect(many.truncated).toBe(true)
  })

  test('downloads return a file’s bytes, refusing folders and very large files', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'main',
      'cat-file -t': 'blob',
      'cat-file -s': '3',
      'cat-file blob': 'abc',
    }
    expect(await execute({ ...base, op: 'raw', path: 'docs/a.bin' })).toEqual({
      name: 'a.bin',
      size: 3,
      data: Buffer.from('abc\n').toString('base64'),
    })
    const call = h.calls.find((c) => c.argv.includes('blob'))!
    expect(call.options).toMatchObject({ encoding: 'buffer' })
    h.answers['cat-file -s'] = String(11 * 1024 * 1024)
    await expect(execute({ ...base, op: 'raw', path: 'big' })).rejects.toMatchObject({ status: 413 })
    h.answers['cat-file -t'] = 'tree'
    await expect(execute({ ...base, op: 'raw', path: 'src' })).rejects.toThrow('Missing file')
    await expect(execute({ ...base, op: 'raw', path: '' })).rejects.toThrow('Missing file')
  })

  test('refs list branches newest first with ahead and behind counts, and tags', async () => {
    h.answers = {
      'for-each-ref --sort=-committerdate': [
        ['feature', 's1', '2026-02-01T00:00:00Z', 'Ada', 'Work'].join('\x1f'),
        ['main', 's2', '2026-01-01T00:00:00Z', 'Bob', 'Base'].join('\x1f'),
        ['broken', 's3', '2025-01-01T00:00:00Z', 'Cy', 'Old'].join('\x1f'),
      ].join('\n'),
      'rev-list --left-right --count refs/heads/main...refs/heads/feature': '1\t3',
      'rev-list --left-right --count refs/heads/main...refs/heads/broken': Error('x'),
      'for-each-ref --sort=-creatordate': ['v1', 't1', '2026-01-02T00:00:00Z', 'Release'].join('\x1f'),
    }
    expect(await execute({ ...base, op: 'refs' })).toEqual({
      head: 'main',
      branches: [
        {
          name: 'feature',
          sha: 's1',
          date: '2026-02-01T00:00:00Z',
          author: 'Ada',
          subject: 'Work',
          ahead: 3,
          behind: 1,
        },
        { name: 'main', sha: 's2', date: '2026-01-01T00:00:00Z', author: 'Bob', subject: 'Base' },
        { name: 'broken', sha: 's3', date: '2025-01-01T00:00:00Z', author: 'Cy', subject: 'Old' },
      ],
      tags: [{ name: 'v1', sha: 't1', date: '2026-01-02T00:00:00Z', subject: 'Release' }],
    })
  })

  test('an empty repository has no refs', async () => {
    expect(await execute({ ...base, op: 'refs' })).toEqual({ head: '', branches: [], tags: [] })
  })

  test('the default branch can be changed to an existing branch', async () => {
    expect(await execute({ ...base, op: 'default', target: 'trunk' })).toEqual({ head: 'trunk' })
    expect(git()).toContain('symbolic-ref HEAD refs/heads/trunk')
    h.answers = { 'rev-parse': Error('missing') }
    await expect(execute({ ...base, op: 'default', target: 'gone' })).rejects.toThrow('missing')
  })

  test('deleting a branch removes only the commit shown, never the default branch', async () => {
    h.answers = {
      'rev-parse --verify refs/heads/old': 'abc',
      'for-each-ref --format=%(refname:short) refs/heads': 'main\nold',
    }
    expect(await execute({ ...base, op: 'delete-branch', source: 'old', a: 'abc' })).toEqual({
      deleted: 'old',
    })
    expect(git()).toContain('update-ref -d refs/heads/old abc')
    await expect(
      execute({ ...base, op: 'delete-branch', source: 'old', a: 'newer' }),
    ).rejects.toMatchObject({ status: 409 })
    await expect(execute({ ...base, op: 'delete-branch', source: 'main' })).rejects.toThrow(
      'The default branch can’t be deleted',
    )
  })
})

describe('commits, reviews and merges', () => {
  test('a merged entry shows what its merge commit changed on the target', async () => {
    const commit = 'a'.repeat(40)
    h.answers = {
      [`rev-parse --verify -q ${commit}^1`]: 'p1',
      'diff --no-ext-diff': 'diff --git a/x b/x',
    }
    expect(await execute({ ...base, op: 'review', commit })).toEqual({ diff: 'diff --git a/x b/x' })
    expect(git()).toContain('diff --no-ext-diff --no-textconv --find-renames p1 ' + commit)
    for (const bad of ['abc', 'A'.repeat(40), '--output=/tmp/x' + 'a'.repeat(24)])
      await expect(execute({ ...base, op: 'review', commit: bad })).rejects.toThrow()
  })

  test('a review reports both heads, the subject and the diff', async () => {
    h.answers = {
      'rev-parse --verify refs/heads/feature': 'aaa',
      'rev-parse --verify refs/heads/main': 'bbb',
      'merge-tree': 'tree',
      // Prefixes match in order, so the longer one comes first.
      'log -100': ['c'.repeat(40), 'ccc', 'Ada', 'a@x', 'd', 'Step'].join('\x1f'),
      'log -1': 'Add feature',
      diff: '+line',
    }
    expect(await execute({ ...base, op: 'review', source: 'feature' })).toEqual({
      a: 'aaa',
      b: 'bbb',
      conflict: false,
      subject: 'Add feature',
      diff: '+line',
      commits: [
        { sha: 'c'.repeat(40), hash: 'ccc', author: 'Ada', email: 'a@x', date: 'd', subject: 'Step' },
      ],
    })
    expect(git()).toContain('diff --no-ext-diff --no-textconv --find-renames bbb...aaa')
    expect(git()).toContain('log -100 --format=%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s bbb..aaa')
  })

  test('squash merges create a single-parent commit', async () => {
    h.answers = {
      'rev-parse --verify refs/heads/feature': 'aaa',
      'rev-parse --verify refs/heads/main': 'bbb',
      'merge-tree': 'tree',
      'commit-tree': 'new',
    }
    const result = await execute({
      ...base,
      op: 'merge',
      source: 'feature',
      a: 'aaa',
      b: 'bbb',
      strategy: 'squash',
    })
    expect(result).toEqual({ commit: 'new' })
    expect(git()).toContain('commit-tree tree -p bbb -m Merge feature')
  })

  test('merging a branch into itself, or with invalid branch names, is refused', async () => {
    h.answers = { 'rev-parse': 'same', 'merge-tree': 'tree' }
    await expect(
      execute({ ...base, op: 'merge', source: 'main', a: 'same', b: 'same' }),
    ).rejects.toThrow('Nothing to merge')
    await expect(execute({ ...base, op: 'merge', source: '../x' })).rejects.toThrow('Invalid branch')
    expect(git().some((c) => c.startsWith('commit-tree') || c.startsWith('update-ref'))).toBe(false)
  })
})
