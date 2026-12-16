import { execFile, spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { branch, reviewed } from '../../../packages/domain/src/git'
import { check } from '../../../packages/domain/src/policy'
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
}
export async function execute(s: Input) {
  const dir = await repository(s.id),
    git = (...args: string[]) => run(dir, args)
  const ref = () => 'refs/devdrive/merged/' + z.uuid().parse(s.operation)
  if (s.op === 'recover') return { commit: await git('rev-parse', '--verify', ref()).catch(() => null) }
  if (s.op === 'browse') {
    const refs = async (prefix: string) =>
      (await git('for-each-ref', '--format=%(refname:short)', prefix)).split('\n').filter(Boolean)
    const branches = await refs('refs/heads'),
      tags = await refs('refs/tags')
    if (!branches.length) return { branches, tags, files: [], commits: [], readme: '' }
    const current = branches.includes(s.target) ? s.target : branches[0]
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
      readme: await git('show', tree + ':README.md').catch(() => ''),
      commits: (await git('log', '-60', '--format=%h %an • %s', tree)).split('\n'),
    }
  }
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
