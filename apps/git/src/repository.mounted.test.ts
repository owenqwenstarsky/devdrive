// @vitest-environment node
// Read-only repositories in mounted folders: resolving the Git directory safely, the hardened git
// command line and environment, upload-pack for clones, and browsing on the repository's own HEAD.
// The host filesystem is in memory and git is a scripted fake; nothing runs.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { useFs } from '../../../packages/storage/src/fs'
import { MemoryFs } from '../../../packages/storage/src/memory'

type Call = { exe: string; argv: string[]; options: any }
const h = vi.hoisted(() => ({
  calls: [] as Call[],
  answers: {} as Record<string, string | Error>,
  spawned: [] as unknown[],
}))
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
    h.calls.push({ exe, argv, options })
    const key = argv.slice(argv.findIndex((a) => a.startsWith('--git-dir=')) + 1).join(' ')
    const answer = Object.entries(h.answers).find(([prefix]) => key.startsWith(prefix))?.[1] ?? ''
    queueMicrotask(() => (answer instanceof Error ? done(answer, '') : done(null, answer + '\n')))
    return { stdin: { on() {}, end() {} } }
  },
}))

const { HARDENED, hardened, hardenedEnv, packMounted, mountedRepository, execute } =
  await import('./repository')

let fs: MemoryFs
const at = (p: string) => fs.lstat(p).then((s) => ({ device: s.dev, inode: s.ino }))
const work = async () => ({
  root: 'media',
  path: 'code/app',
  bare: false,
  ...(await at('/mounts/media/code/app')),
})
const commands = () => h.calls.map((c) => c.argv.slice(HARDENED.length + 1).join(' '))
const input = {
  id: 'mounted',
  op: 'browse',
  source: '',
  target: '',
  path: '',
  operation: '',
  title: '',
  a: '',
  b: '',
  strategy: '',
}

beforeEach(() => {
  h.calls = []
  h.answers = {}
  h.spawned = []
  fs = new MemoryFs()
  useFs(fs)
  fs.dir('/mounts/media/code/app/.git/objects')
  fs.file('/mounts/media/code/app/.git/HEAD', 'ref: refs/heads/trunk\n')
  fs.dir('/mounts/media/code/lib.git/objects')
  fs.file('/mounts/media/code/lib.git/HEAD', 'ref: refs/heads/main\n')
  fs.dir('/mounts/media/outside')
  process.env.MOUNT_ROOTS = 'media=/mounts/media'
})

describe('hardened git', () => {
  test('repository config cannot run programs or widen what upload-pack serves', () => {
    const settings = HARDENED.filter((_, i) => i % 2 === 1)
    expect(HARDENED.filter((_, i) => i % 2 === 0).every((f) => f === '-c')).toBe(true)
    expect(settings).toEqual(
      expect.arrayContaining([
        'core.hooksPath=/dev/null',
        'core.fsmonitor=false',
        'uploadpack.allowAnySHA1InWant=false',
        'uploadpack.allowReachableSHA1InWant=false',
        'uploadpack.allowTipSHA1InWant=false',
        'uploadpack.allowFilter=false',
      ]),
    )
    expect(hardenedEnv).toMatchObject({
      HOME: '/nonexistent',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0',
    })
  })

  test('commands name the Git directory explicitly and use the hardened environment', async () => {
    process.env.SOME_SECRET = 'leak'
    h.answers = { 'rev-parse HEAD': 'abc  ' }
    expect(await hardened('/repo/.git', ['rev-parse', 'HEAD'])).toBe('abc')
    const [call] = h.calls
    expect(call.exe).toBe('git')
    expect(call.argv).toEqual([...HARDENED, '--git-dir=/repo/.git', 'rev-parse', 'HEAD'])
    expect(call.options).toMatchObject({ cwd: '/repo/.git', timeout: 30000, maxBuffer: 4000000 })
    expect(call.options.env).toBe(hardenedEnv)
    expect(call.options.env.SOME_SECRET).toBeUndefined()
    delete process.env.SOME_SECRET
    h.answers = { fsck: Error('corrupt') }
    await expect(hardened('/repo/.git', ['fsck'])).rejects.toThrow('corrupt')
  })

  test('clones use strict upload-pack, never receive-pack', () => {
    packMounted('/repo/.git', ['--stateless-rpc'])
    expect(h.spawned).toEqual([
      [
        'git',
        [...HARDENED, 'upload-pack', '--strict', '--stateless-rpc', '/repo/.git'],
        { cwd: '/repo/.git', env: hardenedEnv },
      ],
    ])
  })
})

describe('resolving a mounted repository', () => {
  test('a working tree resolves to its .git directory and a bare repository to itself', async () => {
    expect(await mountedRepository(await work())).toBe('/mounts/media/code/app/.git')
    const lib = await at('/mounts/media/code/lib.git')
    expect(await mountedRepository({ root: 'media', path: 'code/lib.git', bare: true, ...lib })).toBe(
      '/mounts/media/code/lib.git',
    )
    expect(h.calls).toEqual([])
  })

  test('an unknown root or a path that leaves it is refused', async () => {
    await expect(mountedRepository({ ...(await work()), root: 'storage' })).rejects.toThrow(
      'Missing repository',
    )
    await expect(mountedRepository({ ...(await work()), path: '../outside' })).rejects.toThrow()
    await expect(mountedRepository({ ...(await work()), path: '/etc' })).rejects.toThrow()
  })

  test('a folder replaced on the host since it was indexed is refused', async () => {
    const before = await work()
    fs.remove('/mounts/media/code/app')
    fs.dir('/mounts/media/code/app/.git')
    await expect(mountedRepository(before)).rejects.toMatchObject({ status: 409 })
    await expect(mountedRepository({ ...before, device: 'other' })).rejects.toMatchObject({
      status: 409,
    })
  })

  test('a symbolic link in place of the folder is refused', async () => {
    fs.symlink('/mounts/media/code/linked', '/mounts/media/code/app')
    const linked = {
      root: 'media',
      path: 'code/linked',
      bare: false,
      ...(await at('/mounts/media/code/linked')),
    }
    await expect(mountedRepository(linked)).rejects.toMatchObject({ status: 409 })
  })

  test('a folder whose path resolves outside the root is refused', async () => {
    fs.dir('/elsewhere/app/.git')
    fs.symlink('/mounts/media/escape', '/elsewhere')
    const escaped = { root: 'media', path: 'escape/app', bare: false, ...(await at('/elsewhere/app')) }
    await expect(mountedRepository(escaped)).rejects.toThrow()
  })

  test('a missing .git directory, or a .git file or link, is refused', async () => {
    const tree = await work()
    fs.remove('/mounts/media/code/app/.git')
    await expect(mountedRepository(tree)).rejects.toThrow()
    fs.file('/mounts/media/code/app/.git', 'gitdir: /elsewhere\n')
    await expect(mountedRepository(tree)).rejects.toThrow('Missing repository')
    fs.remove('/mounts/media/code/app/.git')
    fs.dir('/mounts/media/real')
    fs.symlink('/mounts/media/code/app/.git', '/mounts/media/real')
    await expect(mountedRepository(tree)).rejects.toThrow('Missing repository')
  })

  test('repositories that borrow objects or a common directory are refused', async () => {
    fs.dir('/mounts/media/code/app/.git/objects/info')
    fs.file('/mounts/media/code/app/.git/objects/info/alternates', '/elsewhere/objects\n')
    await expect(mountedRepository(await work())).rejects.toThrow('Unsupported repository')
    fs.remove('/mounts/media/code/app/.git/objects/info/alternates')
    fs.file('/mounts/media/code/app/.git/commondir', '../..\n')
    await expect(mountedRepository(await work())).rejects.toThrow('Unsupported repository')
  })
})

describe('browsing a mounted repository', () => {
  test('opens on the HEAD branch and reads the README raw', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'main\ntrunk',
      'for-each-ref --format=%(refname:short) refs/tags': 'v1',
      'symbolic-ref --short -q HEAD': 'trunk',
      'ls-tree -z -l refs/heads/trunk:': '100644 blob a 5\tREADME.md\u0000040000 tree b -\tsrc\u0000',
      'cat-file blob refs/heads/trunk:README.md': '# App',
      'log -60': ['a'.repeat(40), 'abc', 'Ada', 'a@x', 'd', 'Start'].join('\x1f'),
    }
    expect(await execute({ ...input, mount: await work() })).toMatchObject({
      current: 'trunk',
      head: 'trunk',
      branches: ['main', 'trunk'],
      tags: ['v1'],
      files: [
        { name: 'src', folder: true },
        { name: 'README.md', folder: false, size: 5 },
      ],
      content: null,
      readme: '# App',
      commits: ['abc Ada • Start'],
    })
    expect(h.calls.every((c) => c.argv.includes('--git-dir=/mounts/media/code/app/.git'))).toBe(true)
    expect(commands()).not.toContain('show refs/heads/trunk:README.md')
  })

  test('a chosen branch wins, and a detached HEAD falls back to the first branch', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'main\ntrunk',
      'symbolic-ref': Error('detached'),
    }
    const current = async (target: string) =>
      ((await execute({ ...input, target, mount: await work() })) as { current?: string }).current
    expect(await current('')).toBe('main')
    expect(await current('trunk')).toBe('trunk')
  })

  test('diffs of a mounted repository never run its diff programs or filters', async () => {
    const sha = 'f'.repeat(40)
    h.answers = {
      'rev-parse': sha,
      'show -s': [sha, 'fff', 'Ada', 'a@x', 'd', 'p1', 'S', ''].join('\x1f'),
      diff: '+x',
    }
    expect(await execute({ ...input, op: 'commit', commit: 'ffff', mount: await work() })).toMatchObject(
      { diff: '+x' },
    )
    const diff = h.calls.find((c) => c.argv.includes('diff'))!
    expect(diff.argv).toEqual(expect.arrayContaining(['--no-ext-diff', '--no-textconv']))
    expect(diff.argv).toContain('--git-dir=/mounts/media/code/app/.git')
    expect(diff.options.env).toMatchObject({ GIT_CONFIG_GLOBAL: '/dev/null' })
  })

  test('downloads from a mounted repository use the hardened settings', async () => {
    h.answers = {
      'for-each-ref --format=%(refname:short) refs/heads': 'main',
      'cat-file -t': 'blob',
      'cat-file -s': '2',
      'cat-file blob': 'hi',
    }
    expect(await execute({ ...input, op: 'raw', path: 'a.txt', mount: await work() })).toMatchObject({
      name: 'a.txt',
    })
    const blob = h.calls.find((c) => c.argv.includes('blob'))!
    expect(blob.argv).toEqual(
      expect.arrayContaining(['core.fsmonitor=false', '--git-dir=/mounts/media/code/app/.git']),
    )
    expect(blob.options).toMatchObject({ encoding: 'buffer', env: { GIT_CONFIG_GLOBAL: '/dev/null' } })
  })

  test('every other operation is refused before the repository is touched', async () => {
    for (const op of ['merge', 'review', 'recover', 'default', 'delete-branch'])
      await expect(execute({ ...input, op, mount: await work() })).rejects.toThrow(
        'Repositories in mounted folders are read-only',
      )
    expect(h.calls).toEqual([])
  })
})
