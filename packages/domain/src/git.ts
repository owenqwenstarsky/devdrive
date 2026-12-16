import { z } from 'zod'
import { check, Fault } from './policy'
import { db, write } from '../../database/src/client'
import { need, event } from './access'
import { hash } from '../../auth/src/server'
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
export async function transport(remote: string, key: string, kind: string, push: boolean) {
  const credential = await db.credential.findFirst({ where: { id: hash(key), kind } })
  check(credential && (!push || credential.write), 'Invalid Git credential', 401)
  const repo = await db.repository.findUnique({ where: { remote } })
  check(repo, 'Missing repository', 404)
  await need(db, credential.user, repo.item, push ? 2 : 1)
  check(!push || !repo.protected, 'Direct pushes disabled')
  return repo.item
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
  if (!r.ok) throw new Fault('Git operation failed. Check branches and conflicts.', 409)
  return r.json()
}
const schema = z.object({
  id: z.uuid(),
  op: z.string(),
  source: z.string().default(''),
  target: z.string().default('main'),
  title: z.string().max(180).default(''),
  description: z.string().max(8000).default(''),
  entry: z.int().default(0),
  a: z.string().default(''),
  b: z.string().default(''),
  path: z.string().max(2048).default(''),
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
export async function gitAction(user: string, input: unknown) {
  const s = schema.parse(input),
    { id: item, op, entry, source, target, title, description, strategy } = s
  const x = await need(db, user, item, ['browse', 'review'].includes(op) ? 1 : op === 'protect' ? 3 : 2)
  check(x.kind === 'repo')
  const repo = await db.repository.findUniqueOrThrow({ where: { item } })
  if (op === 'browse') {
    const queue = await db.queueEntry.findMany({ where: { item }, orderBy: { priority: 'asc' } })
    return {
      ...(await rpc(item, 'browse', { target, path: s.path })),
      repo,
      queue,
      releases: await db.release.findMany({ where: { item } }),
    }
  }
  if (op === 'protect')
    return db.repository.update({ where: { item }, data: { protected: !repo.protected } })
  if (op === 'release') {
    check(
      (await rpc(item, 'browse', { target, path: '' })).tags.includes(title),
      'Select an existing tag',
      400,
    )
    return db.release.create({ data: { item, tag: title, notes: description } })
  }
  if (op === 'queue') {
    check(source !== target)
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
  if (op === 'raise')
    return write(async (tx) => {
      const prev = await tx.queueEntry.findFirst({
        where: { item, merged: null, priority: { lt: q.priority } },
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
