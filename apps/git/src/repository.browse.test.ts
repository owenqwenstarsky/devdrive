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
  test('an empty repository has no branches, files or commits', async () => {
    expect(await execute(base)).toEqual({ branches: [], tags: [], files: [], commits: [], readme: '' })
  })

  test('lists the folder of the selected branch with README and recent commits', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'dev\nmain',
      'for-each-ref --format=%(refname:short) refs/tags': 'v1',
      'ls-tree': [
        '040000 tree aaa\tsrc',
        '100644 blob bbb\tREADME.md',
        '100644 blob ccc\tmy file.txt',
        '',
      ].join('\x00'),
      'show refs/heads/main:README.md': '# Hello',
      log: 'abc1234 Ada • first\ndef5678 Bob • second',
    }
    const result = await execute(base)
    expect(result).toEqual({
      current: 'main',
      branches: ['dev', 'main'],
      tags: ['v1'],
      files: [
        { name: 'src', folder: true },
        { name: 'README.md', folder: false },
        { name: 'my file.txt', folder: false },
      ],
      content: null,
      readme: '# Hello',
      commits: ['abc1234 Ada • first', 'def5678 Bob • second'],
    })
    expect(git()).toContain('ls-tree -z refs/heads/main:')
    expect(git()).toContain('log -60 --format=%h %an • %s refs/heads/main')
  })

  test('falls back to the first branch and shows a file at a path', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'dev',
      'cat-file -t': 'blob',
      'cat-file blob refs/heads/dev:src/index.ts': 'export {}',
      'show ': Error('no README'),
    }
    const result = await execute({ ...base, target: 'missing', path: 'src/index.ts' })
    expect(result).toMatchObject({ current: 'dev', files: [], content: 'export {}', readme: '' })
    expect(git()).not.toContain('ls-tree -z refs/heads/dev:src/index.ts')
  })

  test('a folder path lists that folder', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'main',
      'cat-file -t': 'tree',
      'ls-tree': '100644 blob a\tindex.ts\x00',
    }
    const result = await execute({ ...base, path: 'src' })
    expect(result).toMatchObject({ files: [{ name: 'index.ts', folder: false }], content: null })
    expect(git()).toContain('ls-tree -z refs/heads/main:src')
  })
})

describe('commits, reviews and merges', () => {
  test('shows the diff of a full commit hash only', async () => {
    const commit = 'a'.repeat(40)
    h.answers = { 'show --format=': 'diff --git a/x b/x' }
    expect(await execute({ ...base, op: 'diff', commit })).toEqual({ diff: 'diff --git a/x b/x' })
    expect(git()).toContain('show --format= ' + commit)
    for (const bad of ['abc', 'A'.repeat(40), '--output=/tmp/x' + 'a'.repeat(24)])
      await expect(execute({ ...base, op: 'diff', commit: bad })).rejects.toThrow()
  })

  test('a review reports both heads, the subject and the diff', async () => {
    h.answers = {
      'rev-parse --verify refs/heads/feature': 'aaa',
      'rev-parse --verify refs/heads/main': 'bbb',
      'merge-tree': 'tree',
      'log -1': 'Add feature',
      diff: '+line',
    }
    expect(await execute({ ...base, op: 'review', source: 'feature' })).toEqual({
      a: 'aaa',
      b: 'bbb',
      conflict: false,
      subject: 'Add feature',
      diff: '+line',
    })
    expect(git()).toContain('diff bbb...aaa')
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
    ).rejects.toThrow()
    await expect(execute({ ...base, op: 'merge', source: '../x' })).rejects.toThrow('Invalid branch')
    expect(git().some((c) => c.startsWith('commit-tree') || c.startsWith('update-ref'))).toBe(false)
  })
})
