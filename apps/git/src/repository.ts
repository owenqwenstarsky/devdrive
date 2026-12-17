import { execFile, spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { branch, READ_ONLY, reviewed, type MountedRepo } from '../../../packages/domain/src/git'
import { check } from '../../../packages/domain/src/policy'
import { fs } from '../../../packages/storage/src/fs'
import { inside, root, under } from '../../../packages/storage/src/paths'
const env = {
  PATH: process.env.PATH,
  HOME: '/nonexistent',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'DevDrive',
  GIT_AUTHOR_EMAIL: 'merge@devdrive.local',
  GIT_COMMITTER_NAME: 'DevDrive',
  GIT_COMMITTER_EMAIL: 'merge@devdrive.local',
}
export function run(cwd: string, args: string[], input?: string) {
  return new Promise<string>((resolve, reject) => {
    const proc = execFile(
      'git',
      ['-c', 'core.hooksPath=/dev/null', ...args],
      { cwd, env, timeout: 30000, maxBuffer: 4000000 },
      (err, out) => (err ? reject(err) : resolve(out.trimEnd())),
    )
    proc.stdin?.on('error', () => {})
    proc.stdin?.end(input)
  })
}
/**
 * Repositories found in mounted folders belong to whoever controls the host, so their own config
 * is not trusted. Global and system config are ignored, and these command-line settings, which
 * take precedence over the repository's config, turn off everything that could run a program or
 * expose objects beyond the advertised refs.
 */
export const HARDENED = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['safe.directory', '*'],
  ['log.showSignature', 'false'],
  ['uploadpack.allowAnySHA1InWant', 'false'],
  ['uploadpack.allowReachableSHA1InWant', 'false'],
  ['uploadpack.allowTipSHA1InWant', 'false'],
  ['uploadpack.allowRefInWant', 'false'],
  ['uploadpack.allowFilter', 'false'],
].flatMap(([k, v]) => ['-c', k + '=' + v])
export const hardenedEnv = {
  ...env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
}
/** Runs a read-only command against a mounted repository's Git directory. */
export function hardened(dir: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      'git',
      [...HARDENED, '--git-dir=' + dir, ...args],
      { cwd: dir, env: hardenedEnv, timeout: 30000, maxBuffer: 4000000 },
      (err, out) => (err ? reject(err) : resolve(out.trimEnd())),
    ).stdin?.end()
  })
}
/** Serves a clone or fetch of a mounted repository. Pushes are never accepted. */
export function packMounted(dir: string, args: string[]) {
  return spawn('git', [...HARDENED, 'upload-pack', '--strict', ...args, dir], {
    cwd: dir,
    env: hardenedEnv,
  })
}
/**
 * Resolves a repository in a mounted folder without creating or changing anything. The folder
 * must stay inside its storage root and be the same directory DevDrive indexed, and its Git
 * directory must be a real directory that borrows nothing from outside.
 */
export async function mountedRepository(repo: MountedRepo) {
  const r = root(repo.root)
  check(r, 'Missing repository', 404)
  const abs = under(r.path, repo.path)
  const st = await fs().lstat(abs)
  check(
    st.kind === 'dir' && st.dev === repo.device && st.ino === repo.inode,
    'This repository changed on the host. Refresh and try again.',
    409,
  )
  check(inside(await fs().realpath(r.path), await fs().realpath(abs)), 'Missing repository', 404)
  const dir = repo.bare ? abs : join(abs, '.git')
  check((await fs().lstat(dir)).kind === 'dir', 'Missing repository', 404)
  for (const borrowed of [join(dir, 'objects', 'info', 'alternates'), join(dir, 'commondir')])
    check(
      !(await fs()
        .lstat(borrowed)
        .then(() => true)
        .catch(() => false)),
      'Unsupported repository',
      409,
    )
  return dir
}
export async function repository(id: string) {
  const dir = join(process.env.REPO_ROOT || '/data/git', z.uuid().parse(id))
  await mkdir(dir, { recursive: true })
  await run(dir, ['init', '--bare', '--initial-branch=main', '.'])
  await run(dir, ['config', 'transfer.hideRefs', 'refs/devdrive/'])
  return dir
}
export function pack(dir: string, push: boolean, args: string[]) {
  return spawn(
    'git',
    ['-c', 'core.hooksPath=/dev/null', push ? 'receive-pack' : 'upload-pack', ...args, '.'],
    { cwd: dir, env },
  )
}
type Input = {
  id: string
  op: string
  source: string
  target: string
  path: string
  operation: string
  title: string
  a: string
  b: string
  strategy: string
  commit?: string
  mount?: MountedRepo
}
type Git = (...args: string[]) => Promise<string>
/**
 * Branches, tags, a directory listing or file, the README and recent commits. A mounted
 * repository opens on its own HEAD branch and reads the README raw, without conversion filters.
 */
async function browse(git: Git, s: Input, mounted: boolean) {
  const refs = async (prefix: string) =>
    (await git('for-each-ref', '--format=%(refname:short)', prefix)).split('\n').filter(Boolean)
  const branches = await refs('refs/heads'),
    tags = await refs('refs/tags')
  if (!branches.length) return { branches, tags, files: [], commits: [], readme: '' }
  const head = mounted ? await git('symbolic-ref', '--short', '-q', 'HEAD').catch(() => '') : ''
  const current = branches.includes(s.target) ? s.target : branches.includes(head) ? head : branches[0]
  const tree = branch(current),
    spec = tree + ':' + s.path
  const blob = s.path && (await git('cat-file', '-t', spec)) === 'blob'
  const files = blob
    ? []
    : (await git('ls-tree', '-z', spec))
        .split('\0')
        .filter(Boolean)
        .map((line) => ({ name: line.slice(line.indexOf('\t') + 1), folder: line.includes(' tree ') }))
  return {
    current,
    branches,
    tags,
    files,
    content: blob ? await git('cat-file', 'blob', spec) : null,
    readme: await (
      mounted ? git('cat-file', 'blob', tree + ':README.md') : git('show', tree + ':README.md')
    ).catch(() => ''),
    commits: (await git('log', '-60', '--format=%h %an • %s', tree)).split('\n'),
  }
}
export async function execute(s: Input) {
  if (s.mount) {
    check(s.op === 'browse', READ_ONLY)
    const dir = await mountedRepository(s.mount)
    return browse((...args) => hardened(dir, args), s, true)
  }
  const dir = await repository(s.id),
    git = (...args: string[]) => run(dir, args)
  const ref = () => 'refs/devdrive/merged/' + z.uuid().parse(s.operation)
  if (s.op === 'recover') return { commit: await git('rev-parse', '--verify', ref()).catch(() => null) }
  if (s.op === 'browse') return browse(git, s, false)
  if (s.commit) {
    const commit = z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .parse(s.commit)
    return { diff: await git('show', '--format=', commit) }
  }
  const src = branch(s.source),
    dst = branch(s.target)
  const a = await git('rev-parse', '--verify', src),
    b = await git('rev-parse', '--verify', dst)
  const tree = await git('merge-tree', '--write-tree', b, a).catch(() => null)
  if (s.op === 'review')
    return {
      a,
      b,
      conflict: !tree,
      subject: await git('log', '-1', '--format=%s', a),
      diff: await git('diff', b + '...' + a),
    }
  check(s.op === 'merge' && tree && a !== b)
  reviewed(a, b, s.a, s.b)
  const commit = await git(
    'commit-tree',
    tree,
    '-p',
    b,
    ...(s.strategy === 'squash' ? [] : ['-p', a]),
    '-m',
    s.title,
  )
  await run(
    dir,
    ['update-ref', '--stdin'],
    [
      'start',
      'verify ' + src + ' ' + a,
      'update ' + dst + ' ' + commit + ' ' + b,
      'create ' + ref() + ' ' + commit,
      'prepare',
      'commit',
      '',
    ].join('\n'),
  )
  return { commit }
}
