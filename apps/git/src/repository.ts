import { execFile, spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { BranchInfo, LogEntry, TagInfo, TreeEntry } from '../../../packages/contracts/src/git'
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
  // Paths from the screen are names, never pathspec magic such as ":(exclude)".
  GIT_LITERAL_PATHSPECS: '1',
}
/** Output limit for ordinary commands. Diffs and raw files get more room. */
const MAX_OUTPUT = 4000000
const MAX_DIFF = 16000000
/** Text files up to this size are shown; larger ones are offered as a download. */
export const MAX_TEXT = 2 * 1024 * 1024
/** Largest file a download returns through the RPC. */
export const MAX_RAW = 10 * 1024 * 1024
/** READMEs larger than this are not rendered. */
const MAX_README = 512 * 1024
/** Most paths the file finder lists. */
export const MAX_FILES = 20000
/** Commits per history page. */
export const PAGE = 50
export function run(cwd: string, args: string[], input?: string, max = MAX_OUTPUT) {
  return new Promise<string>((resolve, reject) => {
    const proc = execFile(
      'git',
      ['-c', 'core.hooksPath=/dev/null', ...args],
      { cwd, env, timeout: 30000, maxBuffer: max },
      (err, out) => (err ? reject(err) : resolve(out.trimEnd())),
    )
    proc.stdin?.on('error', () => {})
    proc.stdin?.end(input)
  })
}
/** Runs git and returns its output as bytes, for file downloads. */
function bytes(cwd: string, argv: string[], environment: object) {
  return new Promise<Buffer>((resolve, reject) => {
    execFile(
      'git',
      argv,
      {
        cwd,
        env: environment as NodeJS.ProcessEnv,
        timeout: 30000,
        maxBuffer: MAX_RAW + 1024,
        encoding: 'buffer',
      },
      (err, out) => (err ? reject(err) : resolve(Buffer.from(out))),
    ).stdin?.end()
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
export function hardened(dir: string, args: string[], max = MAX_OUTPUT) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      'git',
      [...HARDENED, '--git-dir=' + dir, ...args],
      { cwd: dir, env: hardenedEnv, timeout: 30000, maxBuffer: max },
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
  skip?: number
  mount?: MountedRepo
}
type Git = (...args: string[]) => Promise<string>
/** How the operations reach one repository: text output, larger diff output, and raw bytes. */
type Repo = { git: Git; big: Git; raw: (...args: string[]) => Promise<Buffer> }

const SEP = '\x1f'
/** Full hash, short hash, author, email, author date and subject, one commit per line. */
const LOG = '--format=' + ['%H', '%h', '%an', '%ae', '%aI', '%s'].join('%x1f')
export function parseLog(out: string): LogEntry[] {
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha = '', hash = '', author = '', email = '', date = '', ...subject] = line.split(SEP)
      return { sha, hash, author, email, date, subject: subject.join(SEP) }
    })
}
/** Diffs never run external diff programs or text conversion filters a repository asks for. */
const DIFF = ['--no-ext-diff', '--no-textconv', '--find-renames']
/** READMEs in the order they are preferred when a folder has several. */
const README = /^readme(\.(md|markdown|mdown|mkd|txt|rst))?$/i
const readmeRank = (name: string) =>
  /\.(md|markdown|mdown|mkd)$/i.test(name) ? 0 : /\.[a-z]+$/i.test(name) ? 2 : 1
/** A path inside the repository: no leading or trailing slashes, and no "." or ".." parts. */
export function cleanPath(path: string) {
  const p = path.replace(/^\/+|\/+$/g, '')
  if (!p) return p
  check(!p.split('/').some((part) => part === '.' || part === '..' || part === ''), 'Invalid path', 400)
  return p
}
/** A commit named by full or abbreviated hash. */
const commitName = z.string().regex(/^[0-9a-f]{4,40}$/)
/** The branch clones check out: HEAD when it names a branch, else main, master or the first. */
async function defaultBranch(git: Git, branches: string[]) {
  const head = await git('symbolic-ref', '--short', '-q', 'HEAD').catch(() => '')
  if (branches.includes(head)) return head
  return ['main', 'master'].find((b) => branches.includes(b)) ?? branches[0]
}
async function refNames(git: Git, prefix: string) {
  return (await git('for-each-ref', '--format=%(refname:short)', prefix)).split('\n').filter(Boolean)
}
/** One folder's entries, folders first, with sizes and kinds. */
async function listing(git: Git, spec: string): Promise<TreeEntry[]> {
  const entries = (await git('ls-tree', '-z', '-l', spec))
    .split('\0')
    .filter(Boolean)
    .map((line): TreeEntry => {
      const tab = line.indexOf('\t')
      const [mode, kind, , size] = line.slice(0, tab).split(/ +/)
      const type =
        kind === 'tree' ? 'tree' : kind === 'commit' ? 'module' : mode === '120000' ? 'link' : 'blob'
      const bytes = Number(size)
      return {
        name: line.slice(tab + 1),
        folder: type === 'tree',
        type,
        ...(Number.isFinite(bytes) && size !== '-' && { size: bytes }),
      }
    })
  return [...entries.filter((e) => e.folder), ...entries.filter((e) => !e.folder)]
}
/** The diff a commit introduced: against its first parent, or everything for a root commit. */
async function commitDiff(repo: Repo, sha: string, parent?: string) {
  return parent ? repo.big('diff', ...DIFF, parent, sha) : repo.big('show', ...DIFF, '--format=', sha)
}
/**
 * Branches, tags, a directory listing or file, the folder's README and recent commits. A path the
 * branch lacks is reported as missing rather than failing, so switching branches keeps working.
 */
async function browse({ git }: Repo, s: Input) {
  const branches = await refNames(git, 'refs/heads'),
    tags = await refNames(git, 'refs/tags'),
    ssh = !!process.env.SSH_HOST_KEY
  if (!branches.length) return { branches, tags, files: [], commits: [], log: [], readme: '', ssh }
  const head = await defaultBranch(git, branches)
  const current = branches.includes(s.target) ? s.target : head
  const tree = branch(current),
    path = cleanPath(s.path),
    spec = tree + ':' + path
  const log = parseLog(await git('log', '-60', LOG, tree))
  const common = {
    current,
    head,
    branches,
    tags,
    ssh,
    log,
    commits: log.map((c) => c.hash + ' ' + c.author + ' • ' + c.subject),
  }
  const type = path ? await git('cat-file', '-t', spec).catch(() => '') : 'tree'
  if (type !== 'tree' && type !== 'blob')
    return { ...common, files: [], content: null, readme: '', missing: true, last: null }
  const last = path ? (parseLog(await git('log', '-1', LOG, tree, '--', path))[0] ?? null) : log[0]
  if (type === 'blob') {
    const size = Number(await git('cat-file', '-s', spec))
    const large = size > MAX_TEXT
    const text = large ? null : await git('cat-file', 'blob', spec)
    // NUL bytes near the start mean a binary file, as Git itself decides.
    const binary = text != null && text.slice(0, 8000).includes('\0')
    return {
      ...common,
      files: [],
      content: binary ? null : text,
      size,
      binary,
      large,
      readme: '',
      last,
    }
  }
  const files = await listing(git, spec)
  const readme = files
    .filter((f) => !f.folder && f.type === 'blob' && README.test(f.name) && (f.size ?? 0) <= MAX_README)
    .sort((x, y) => readmeRank(x.name) - readmeRank(y.name))[0]
  return {
    ...common,
    files,
    content: null,
    // READMEs are read raw, without the conversion filters a repository could configure.
    readme: readme
      ? await git('cat-file', 'blob', spec + (path ? '/' : '') + readme.name).catch(() => '')
      : '',
    ...(readme && { readmeName: readme.name }),
    last,
  }
}
/** One page of the branch's history, optionally only commits that changed a path. */
async function history({ git }: Repo, s: Input) {
  const branches = await refNames(git, 'refs/heads')
  if (!branches.length) return { log: [], more: false }
  const current = branches.includes(s.target) ? s.target : await defaultBranch(git, branches)
  const path = cleanPath(s.path),
    skip = z
      .int()
      .min(0)
      .max(1000000)
      .parse(s.skip ?? 0)
  const log = parseLog(
    await git(
      'log',
      '-' + (PAGE + 1),
      '--skip=' + skip,
      LOG,
      branch(current),
      ...(path ? ['--', path] : []),
    ),
  )
  return { log: log.slice(0, PAGE), more: log.length > PAGE }
}
/** A commit's message, author, parents and diff. */
async function commit(repo: Repo, name: string) {
  const sha = await repo.git('rev-parse', '--verify', commitName.parse(name) + '^{commit}')
  const out = await repo.git(
    'show',
    '-s',
    '--format=' + ['%H', '%h', '%an', '%ae', '%aI', '%P', '%s', '%b'].join('%x1f'),
    sha,
  )
  const [
    full = sha,
    hash = '',
    author = '',
    email = '',
    date = '',
    parents = '',
    subject = '',
    ...body
  ] = out.split(SEP)
  const parentList = parents.split(' ').filter(Boolean)
  return {
    sha: full,
    hash,
    author,
    email,
    date,
    subject,
    body: body.join(SEP).trim(),
    parents: parentList,
    diff: await commitDiff(repo, full, parentList[0]),
  }
}
/** Every file path on the branch, for the file finder. */
async function allFiles({ git }: Repo, s: Input) {
  const branches = await refNames(git, 'refs/heads')
  if (!branches.length) return { files: [], truncated: false }
  const current = branches.includes(s.target) ? s.target : await defaultBranch(git, branches)
  const files = (await git('ls-tree', '-r', '-z', '--name-only', branch(current)))
    .split('\0')
    .filter(Boolean)
  return { files: files.slice(0, MAX_FILES), truncated: files.length > MAX_FILES }
}
/** A file's bytes, base64 encoded, for downloading and previewing images. */
async function rawFile(repo: Repo, s: Input) {
  const branches = await refNames(repo.git, 'refs/heads')
  const path = cleanPath(s.path)
  check(branches.length && path, 'Missing file', 404)
  const current = branches.includes(s.target) ? s.target : await defaultBranch(repo.git, branches)
  const spec = branch(current) + ':' + path
  check((await repo.git('cat-file', '-t', spec).catch(() => '')) === 'blob', 'Missing file', 404)
  const size = Number(await repo.git('cat-file', '-s', spec))
  check(size <= MAX_RAW, 'This file is too large to download here. Clone the repository instead.', 413)
  const data = await repo.raw('cat-file', 'blob', spec)
  return { name: path.split('/').pop()!, size, data: data.toString('base64') }
}
/** Branches newest first with their latest commit and how far each is from the default branch. */
async function refs({ git }: Repo) {
  const branches = (
    await git(
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname:short)%1f%(objectname)%1f%(committerdate:iso-strict)%1f%(authorname)%1f%(subject)',
      'refs/heads',
    )
  )
    .split('\n')
    .filter(Boolean)
    .map((line): BranchInfo => {
      const [name = '', sha = '', date = '', author = '', ...subject] = line.split(SEP)
      return { name, sha, date, author, subject: subject.join(SEP) }
    })
  const head = branches.length
    ? await defaultBranch(
        git,
        branches.map((b) => b.name),
      )
    : ''
  // Counting is one command per branch, so only the most recently changed are compared.
  for (const b of branches.slice(0, 50)) {
    if (b.name === head) continue
    const counts = await git(
      'rev-list',
      '--left-right',
      '--count',
      branch(head) + '...' + branch(b.name),
    ).catch(() => '')
    const [behind, ahead] = counts.split(/\s+/).map(Number)
    if (Number.isFinite(behind) && Number.isFinite(ahead)) Object.assign(b, { ahead, behind })
  }
  const tags = (
    await git(
      'for-each-ref',
      '--sort=-creatordate',
      '--format=%(refname:short)%1f%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)%1f%(creatordate:iso-strict)%1f%(subject)',
      'refs/tags',
    )
  )
    .split('\n')
    .filter(Boolean)
    .map((line): TagInfo => {
      const [name = '', sha = '', date = '', ...subject] = line.split(SEP)
      return { name, sha, date, subject: subject.join(SEP) }
    })
  return { head, branches, tags }
}
/** Operations that only read, and so are also allowed on repositories in mounted folders. */
export const READS = ['browse', 'log', 'commit', 'files', 'raw', 'refs']
async function read(repo: Repo, s: Input) {
  if (s.op === 'browse') return browse(repo, s)
  if (s.op === 'log') return history(repo, s)
  if (s.op === 'commit') return commit(repo, s.commit ?? '')
  if (s.op === 'files') return allFiles(repo, s)
  if (s.op === 'raw') return rawFile(repo, s)
  return refs(repo)
}
export async function execute(s: Input) {
  if (s.mount) {
    check(READS.includes(s.op), READ_ONLY)
    const dir = await mountedRepository(s.mount)
    return read(
      {
        git: (...args) => hardened(dir, args),
        big: (...args) => hardened(dir, args, MAX_DIFF),
        raw: (...args) => bytes(dir, [...HARDENED, '--git-dir=' + dir, ...args], hardenedEnv),
      },
      s,
    )
  }
  const dir = await repository(s.id),
    git = (...args: string[]) => run(dir, args)
  const repo: Repo = {
    git,
    big: (...args) => run(dir, args, undefined, MAX_DIFF),
    raw: (...args) => bytes(dir, ['-c', 'core.hooksPath=/dev/null', ...args], env),
  }
  const ref = () => 'refs/devdrive/merged/' + z.uuid().parse(s.operation)
  if (s.op === 'recover') return { commit: await git('rev-parse', '--verify', ref()).catch(() => null) }
  if (READS.includes(s.op)) return read(repo, s)
  if (s.op === 'default') {
    const name = branch(s.target)
    await git('rev-parse', '--verify', name)
    await git('symbolic-ref', 'HEAD', name)
    return { head: s.target }
  }
  if (s.op === 'delete-branch') {
    const name = branch(s.source),
      sha = await git('rev-parse', '--verify', name)
    check(
      s.source !== (await defaultBranch(git, await refNames(git, 'refs/heads'))),
      'The default branch can’t be deleted',
      400,
    )
    // Deleting only the commit that was shown means a branch someone just pushed to is kept.
    check(!s.a || s.a === sha, 'This branch changed. Refresh and try again.', 409)
    await git('update-ref', '-d', name, sha)
    return { deleted: s.source }
  }
  if (s.commit) {
    // A merged queue entry shows what its merge commit changed on the target branch.
    const commit = z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .parse(s.commit)
    const parent = (await git('rev-parse', '--verify', '-q', commit + '^1').catch(() => '')) || undefined
    return { diff: await commitDiff(repo, commit, parent) }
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
      diff: await repo.big('diff', ...DIFF, b + '...' + a),
      commits: parseLog(await git('log', '-100', LOG, b + '..' + a)),
    }
  check(s.op === 'merge', 'Unknown operation', 400)
  check(tree, 'These branches conflict. Resolve the conflicts locally and push.', 409)
  check(a !== b, 'Nothing to merge: both branches are at the same commit.', 409)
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
