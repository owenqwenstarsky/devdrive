import { z } from 'zod'
import { check, Fault } from './policy'
import { db, write } from '../../database/src/client'
import { need, event, path } from './access'
import { findKey, recordUse, requireScope, subject } from '../../auth/src/keys'
import { hash } from '../../auth/src/server'
import { joinRel } from '../../storage/src/paths'
import { connect } from '../../storage/src/mounted'
export function branch(s: string) {
  check(
    /^[a-zA-Z0-9_][\w./-]{0,180}$/.test(s) &&
      !s.includes('..') &&
      !s.includes('//') &&
      !s.endsWith('.lock'),
    'Invalid branch',
    400,
  )
  return 'refs/heads/' + s
}
export function reviewed(a: string, b: string, c: string, d: string) {
  check(a === c && b === d, 'Branch changed. Refresh review.', 409)
}
/**
 * Where the Git service finds a repository that already exists in a mounted folder: a storage
 * root name, the path below it, and the folder's identity so a replaced folder is refused.
 */
export type MountedRepo = { root: string; path: string; bare: boolean; device: string; inode: string }
/** A repository to serve: a DevDrive repository by item id, or one found in a mounted folder. */
export type GitTarget = { id: string; mount?: MountedRepo }
/** Mounted repositories are addressed by item id. Handles can't start with "_", so this never clashes. */
const MOUNTED_REMOTE = /^_mount\/([0-9a-f-]{36})\.git$/
export const mountedRemote = (id: string) => '_mount/' + id + '.git'
export const READ_ONLY = 'Repositories in mounted folders are read-only'
/** The id of the person an SSH key belongs to. */
async function sshUser(key: string, push: boolean) {
  const credential = await db.credential.findFirst({ where: { id: hash(key), kind: 'ssh' } })
  check(credential && (!push || credential.write), 'Invalid Git credential', 401)
  return credential.user
}
/**
 * The id of the person an API key acts as over HTTPS. Git asks for a username along with the key: an
 * instance key acts as the person it names, and a personal key ignores it, so any username works.
 */
async function keyUser(value: string, push: boolean, username: string) {
  const found = await findKey(value)
  requireScope(found.key, push ? 'git.write' : 'git.read')
  const user = await subject(found, found.key.instance ? username : null)
  await recordUse(found.key.id, user.id)
  return user.id
}
/** Checks a clone, fetch or push: `key` is an API key, or for `ssh` the client's public key. */
export async function transport(
  remote: string,
  key: string,
  kind: 'key' | 'ssh',
  push: boolean,
  username = '',
): Promise<GitTarget> {
  const user = kind === 'ssh' ? await sshUser(key, push) : await keyUser(key, push, username)
  const local = MOUNTED_REMOTE.exec(remote)
  if (local) {
    check(!push, READ_ONLY, 403)
    await need(db, user, local[1], 1)
    return { id: local[1], mount: await mountedRepo(local[1]) }
  }
  const repo = await db.repository.findUnique({ where: { remote } })
  check(repo, 'Missing repository', 404)
  await need(db, user, repo.item, push ? 2 : 1)
  check(!push || !repo.protected, 'Direct pushes disabled')
  return { id: repo.item }
}
/**
 * Describes a repository found in a mounted folder for the Git service. The mount must be
 * enabled and reachable, and the folder must still be a repository as last listed.
 */
export async function mountedRepo(id: string): Promise<MountedRepo> {
  const x = await db.item.findUnique({ where: { id } })
  check(x?.mount && x.kind === 'folder' && !x.trashed, 'Missing repository', 404)
  const entry = await db.mountedEntry.findUnique({ where: { item: id } })
  check(entry?.repo && !entry.missing, 'Missing repository', 404)
  const m = await db.mount.findUnique({ where: { id: x.mount } })
  check(m, 'Missing repository', 404)
  await connect(m)
  const names = (await path(db, id))
    .reverse()
    .slice(1)
    .map((n) => n.name)
  return {
    root: m.root,
    path: joinRel(m.path, ...names),
    bare: entry.repo === 'bare',
    device: entry.device,
    inode: entry.inode,
  }
}
export const gitUrl = () => process.env.GIT_URL || 'http://127.0.0.1:4100'
export function gitSecret() {
  const s = process.env.GIT_SECRET
  check(s && s.length >= 24, 'Configure Git secret', 503)
  return s
}
export async function rpc(id: string, op: string, args: object = {}) {
  const r = await fetch(gitUrl() + '/rpc', {
    method: 'POST',
    headers: { authorization: gitSecret() },
    body: JSON.stringify({ ...args, id, op }),
    cache: 'no-store',
  })
  if (!r.ok) {
    // The Git service explains its own refusals (a missing file, a changed branch); Git's own
    // failures arrive without a message.
    const said = (await r.json().catch(() => null)) as { error?: unknown } | null
    if (typeof said?.error === 'string' && said.error)
      throw new Fault(said.error, r.status >= 400 && r.status < 500 ? r.status : 409)
    throw new Fault('Git operation failed. Check branches and conflicts.', 409)
  }
  return r.json()
}
/** Operations that only read the repository. Viewers may run them, also on mounted repositories. */
export const READS = ['browse', 'log', 'commit', 'files', 'raw', 'refs']
/** Operations that change only DevDrive's records or the repository, for editors. */
export const WRITES = [
  'queue',
  'raise',
  'merge',
  'release',
  'unrelease',
  'close',
  'reopen',
  'delete-branch',
]
/** Settings, for people who can share the repository. */
export const SETTINGS = ['protect', 'default']
const schema = z.object({
  id: z.uuid(),
  op: z.enum(['review', ...READS, ...WRITES, ...SETTINGS] as [string, ...string[]]),
  source: z.string().max(200).default(''),
  // Empty means the repository's default branch.
  target: z.string().max(200).default(''),
  title: z.string().max(180).default(''),
  description: z.string().max(8000).default(''),
  entry: z.int().default(0),
  a: z.string().max(64).default(''),
  b: z.string().max(64).default(''),
  path: z.string().max(2048).default(''),
  commit: z.string().max(64).default(''),
  skip: z.int().min(0).max(1000000).default(0),
  strategy: z.enum(['merge', 'squash']).default('merge'),
})
export async function complete(entry: number, operation: string, result: string) {
  return write(async (tx) => {
    await tx.mergeAttempt.update({ where: { id: operation }, data: { result } })
    if (result !== 'failed')
      await tx.queueEntry.update({ where: { id: entry }, data: { merged: result } })
    await tx.job.deleteMany({ where: { type: 'merge', key: operation } })
  })
}
/** Arguments the Git service needs for a read operation. */
const readArgs = (s: z.infer<typeof schema>) => ({
  target: s.target,
  path: s.path,
  commit: s.commit,
  skip: s.skip,
})
type Entry = {
  id: number
  author: string
  merged: string | null
  closed?: Date | null
  created?: Date | null
}
/** Queue entries as the screen shows them: dates as text and the author's handle. */
async function queueView(item: string) {
  const queue = (await db.queueEntry.findMany({
    where: { item },
    orderBy: { priority: 'asc' },
  })) as Entry[]
  const ids = [...new Set(queue.map((q) => q.author))]
  const handles = new Map(
    ids.length
      ? (await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, handle: true } })).map(
          (u) => [u.id, u.handle],
        )
      : [],
  )
  return queue.map((q) => ({
    ...q,
    closed: q.closed ? q.closed.toISOString() : null,
    created: q.created ? q.created.toISOString() : null,
    authorName: handles.get(q.author) ?? '',
  }))
}
export async function gitAction(user: string, input: unknown) {
  const s = schema.parse(input),
    { id: item, op, entry, source, target, title, description, strategy } = s
  const level = READS.includes(op) || op === 'review' ? 1 : SETTINGS.includes(op) ? 3 : 2
  const x = await need(db, user, item, level)
  // Repositories found in mounted folders can be browsed and cloned, never changed.
  if (x.mount) {
    check(READS.includes(op), READ_ONLY, 400)
    const mount = await mountedRepo(item)
    const result = await rpc(item, op, { ...readArgs(s), mount })
    return op === 'browse'
      ? {
          ...result,
          repo: { item, remote: mountedRemote(item), protected: false, readOnly: true },
          queue: [],
          releases: [],
        }
      : result
  }
  check(x.kind === 'repo')
  const repo = await db.repository.findUniqueOrThrow({ where: { item } })
  if (op === 'browse')
    return {
      ...(await rpc(item, 'browse', readArgs(s))),
      repo,
      queue: await queueView(item),
      releases: (
        (await db.release.findMany({ where: { item }, orderBy: { created: 'desc' } })) as {
          tag: string
          notes: string
          created?: Date
        }[]
      ).map((r) => ({ tag: r.tag, notes: r.notes, created: r.created?.toISOString() })),
    }
  if (READS.includes(op)) return rpc(item, op, readArgs(s))
  if (op === 'protect')
    return db.repository.update({ where: { item }, data: { protected: !repo.protected } })
  if (op === 'default') {
    branch(target)
    return rpc(item, 'default', { target })
  }
  if (op === 'delete-branch') {
    branch(source)
    // Branch protection means changes go through the queue; only people who manage the
    // repository may then remove branches.
    if (repo.protected) await need(db, user, item, 3)
    const open = await db.queueEntry.findFirst({
      where: { item, merged: null, closed: null, source },
    })
    check(!open, 'This branch is queued to merge (#' + open?.number + '). Close that first.', 409)
    const result = await rpc(item, 'delete-branch', { source, a: s.a })
    await event(db, user, 'delete-branch', item)
    return result
  }
  if (op === 'release') {
    check(
      (await rpc(item, 'browse', { target: '', path: '' })).tags.includes(title),
      'Select an existing tag',
      400,
    )
    // Publishing a tag again updates its notes.
    return db.release.upsert({
      where: { item_tag: { item, tag: title } },
      create: { item, tag: title, notes: description },
      update: { notes: description },
    })
  }
  if (op === 'unrelease') {
    await db.release.deleteMany({ where: { item, tag: title } })
    return { ok: true }
  }
  if (op === 'queue') {
    branch(source)
    branch(target)
    check(source !== target, 'Choose two different branches', 400)
    const queued = await db.queueEntry.findFirst({
      where: { item, merged: null, closed: null, source, target },
    })
    check(!queued, source + ' is already queued into ' + target + ' (#' + queued?.number + ')', 409)
    const diff = await rpc(item, 'review', { source, target })
    return write(async (tx) => {
      await need(tx, user, item, 2)
      const number = 1 + (await tx.queueEntry.count({ where: { item } }))
      return tx.queueEntry.create({
        data: {
          author: user,
          item,
          number,
          priority: number,
          source,
          target,
          title: title || diff.subject || source,
          description,
        },
      })
    })
  }
  const q = await db.queueEntry.findFirstOrThrow({ where: { item, id: entry } })
  if (op === 'review')
    return rpc(item, 'review', q.merged ? { commit: q.merged } : { source: q.source, target: q.target })
  check(!q.merged, 'Already merged', 409)
  if (op === 'close' || op === 'reopen') {
    // People close their own entries; others need to manage the repository.
    if (q.author !== user) await need(db, user, item, 3)
    if (op === 'reopen') {
      const queued = await db.queueEntry.findFirst({
        where: { item, merged: null, closed: null, source: q.source, target: q.target },
      })
      check(
        !queued,
        q.source + ' is already queued into ' + q.target + ' (#' + queued?.number + ')',
        409,
      )
    }
    return db.queueEntry.update({
      where: { id: entry },
      data: { closed: op === 'close' ? new Date() : null },
    })
  }
  check(!q.closed, 'This entry is closed. Reopen it first.', 409)
  if (op === 'raise')
    return write(async (tx) => {
      const prev = await tx.queueEntry.findFirst({
        where: { item, merged: null, closed: null, priority: { lt: q.priority } },
        orderBy: { priority: 'desc' },
      })
      if (prev) {
        await tx.queueEntry.update({ where: { id: prev.id }, data: { priority: q.priority } })
        await tx.queueEntry.update({ where: { id: entry }, data: { priority: prev.priority } })
      }
      return { ok: true }
    })
  check(op === 'merge')
  const attempt = await write(async (tx) => {
    await need(tx, user, item, 2)
    const current = await tx.queueEntry.findUniqueOrThrow({ where: { id: entry } })
    check(!current.merged)
    const a = await tx.mergeAttempt.create({ data: { entry, source: s.a, target: s.b, strategy } })
    await tx.job.create({ data: { type: 'merge', key: a.id, due: new Date(Date.now() + 120000) } })
    await event(tx, user, 'merge', item)
    return a
  })
  const result = await rpc(item, 'merge', {
    source: q.source,
    target: q.target,
    a: s.a,
    b: s.b,
    title: q.title,
    strategy,
    operation: attempt.id,
  })
  await complete(entry, attempt.id, result.commit)
  return result
}
