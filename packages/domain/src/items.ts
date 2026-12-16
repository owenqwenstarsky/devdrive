import { documentContent } from '../../editors/src/schema'
import { z } from 'zod'
import type { User } from '@prisma/client'
import { write, db } from '../../database/src/client'
import { event, need, path, quota, visible } from './access'
import { check, Fault, fresh, name, page } from './policy'
import { hash, secret } from '../../auth/src/server'
import { command as mountedCommand, mountsFor, targetsMount } from './mounts'
const spec = z.object({
  op: z.string(),
  id: z.string().default(''),
  parent: z.string().nullish(),
  kind: z.enum(['folder', 'doc', 'sheet', 'slides', 'repo']).default('folder'),
  name: z.string().default(''),
  value: z.string().default(''),
  base: z.int().default(0),
  edit: z.boolean().default(false),
  anchor: z.string().max(256).default(''),
})
export async function list(me: User, p: URLSearchParams) {
  return db.$transaction(
    async (tx) => {
      const q = p.get('q')?.toLowerCase(),
        rows = await visible(tx, me.id, q || '')
      const instance = await tx.instance.findFirstOrThrow(),
        usage = await quota(tx, me.id, 0n)
      const matches = q
        ? new Set(
            (
              await tx.$queryRaw<
                { item: string }[]
              >`SELECT p.item FROM "Preview" p JOIN "Item" i ON p.item=i.id AND p.head=i.head WHERE to_tsvector('simple',p.content) @@ plainto_tsquery('simple',${q})`
            ).map((t) => t.item),
          )
        : new Set<string>()
      const cursor = (await tx.change.findFirst({ orderBy: { id: 'desc' } }))?.id ?? 0n
      const { id, handle, admin, email } = me
      return {
        ...page(
          q
            ? rows.filter(
                (x) => matches.has(x.id) || [x.name, ...x.tags].join(' ').toLowerCase().includes(q),
              )
            : rows,
          p.get('after') || '',
          250,
        ),
        me: { id, handle, admin, email },
        mounts: await mountsFor(tx, me),
        instance,
        usage,
        cursor,
      }
    },
    { isolationLevel: 'RepeatableRead' },
  )
}
export async function command(me: User, body: unknown) {
  const b = spec.parse(body),
    { op, id, value, anchor } = b,
    user = me.id,
    parent = b.parent || null
  // Mounted targets use mount roles and the host filesystem adapter.
  if (await targetsMount(b)) return mountedCommand(me, { ...b, parent })
  return write(async (tx) => {
    if (op === 'invite') {
      check(me.admin)
      const code = secret()
      await tx.invitation.create({
        data: {
          id: hash(code),
          email: z.email().parse(value).toLowerCase(),
          expires: new Date(Date.now() + 86400000),
        },
      })
      await event(tx, user, op)
      return { code }
    }
    if (op === 'config') {
      check(me.admin)
      const data = z
        .object({
          name: z.string().min(1).max(60),
          quota: z.int().nonnegative(),
          retention: z.int().min(1).max(3650),
          banner: z
            .string()
            .max(2000000)
            .regex(/^(data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+)?$/),
        })
        .parse(body)
      await event(tx, user, op)
      return tx.instance.update({ where: { id: 1 }, data })
    }
    if (op === 'quota') {
      check(me.admin)
      const limit = value === '' ? null : z.coerce.number().int().nonnegative().parse(value)
      await tx.user.update({ where: { id }, data: { quota: limit } })
      await event(tx, user, op, id)
      return { ok: true }
    }
    if (op === 'admin') {
      check(me.admin)
      return {
        users: await tx.user.findMany({
          select: { id: true, email: true, quota: true, handle: true, admin: true },
        }),
        events: await tx.change.findMany({ take: 100, orderBy: { id: 'desc' } }),
        jobs: await tx.job.findMany({ where: { failed: true } }),
        storage: await tx.revision.aggregate({ _sum: { size: true } }),
      }
    }
    if (op === 'security')
      return {
        keys: await tx.credential.findMany({ where: { user } }),
        sessions: await tx.session.findMany({
          where: { userId: user },
          select: { id: true, userAgent: true, expiresAt: true },
        }),
        devices: await tx.oauthRefreshToken.findMany({
          where: { userId: user, revoked: null, expiresAt: { gt: new Date() } },
          select: { id: true, createdAt: true },
        }),
      }
    if (op === 'revoke') {
      await tx.credential.deleteMany({ where: { user, id } })
      await tx.session.deleteMany({ where: { id, userId: user } })
      const device = await tx.oauthRefreshToken.findFirst({ where: { id, userId: user } })
      if (device) {
        await tx.oauthRefreshToken.updateMany({
          where: { userId: user, clientId: 'desktop' },
          data: { revoked: new Date() },
        })
        await tx.oauthAccessToken.updateMany({
          where: { userId: user, clientId: 'desktop' },
          data: { revoked: new Date() },
        })
      }
      return { ok: true }
    }
    if (op === 'token' || op === 'ssh') {
      if (op === 'ssh')
        check(
          /^ssh-ed25519 [A-Za-z0-9+/]{68}(?: .*)?$/.test(value.trim()),
          'Use an Ed25519 public key',
          400,
        )
      const code = op === 'ssh' ? value.trim().split(/\s+/)[1] : secret()
      check(code && code.length >= 32)
      await tx.credential.create({
        data: { user, id: hash(code), label: name(b.name), kind: op, write: b.edit },
      })
      return { code: op === 'token' ? code : '' }
    }
    if (op === 'create') {
      const folder = parent ? await need(tx, user, parent, 2) : null
      check(!folder || folder.kind === 'folder')
      const owner = folder?.owner ?? user
      const item = await tx.item.create({ data: { name: name(b.name), parent, owner, kind: b.kind } })
      if (b.kind === 'repo') {
        check(
          owner === user && /^[a-z0-9][a-z0-9._-]{0,80}$/.test(item.name),
          'Use lowercase repository slugs in your drive',
          400,
        )
        await tx.repository.create({
          data: { item: item.id, remote: me.handle + '/' + item.name + '.git' },
        })
      }
      await event(tx, user, op, item.id)
      return item
    }
    const x = await need(
      tx,
      user,
      id,
      ['detail', 'star'].includes(op)
        ? 1
        : ['save', 'draft', 'comment', 'tag', 'rename', 'restoreVersion'].includes(op)
          ? 2
          : 3,
      op === 'restore',
    )
    const where = { id },
      item = id
    if (op === 'detail') {
      const revisions = await tx.revision.findMany({
        where: { item },
        orderBy: { number: 'desc' },
        select: { author: true, number: true, created: true, digest: true, size: true },
      })
      const content = await tx.revision.findFirst({
        where: { item, number: b.base || x.head },
        select: { body: true },
      })
      return {
        revisions,
        head: x.head,
        body: content?.body,
        draft: await tx.draft.findUnique({ where: { item_user: { item, user } } }),
        comments: await tx.comment.findMany({ where: { item }, orderBy: { created: 'asc' } }),
        grants:
          x.owner === user
            ? await Promise.all(
                x.grants.map(async (g) => ({
                  ...g,
                  email: (await tx.user.findUnique({ where: { id: g.user } }))?.email,
                })),
              )
            : [],
      }
    }
    await event(tx, user, op, item)
    switch (op) {
      case 'link': {
        check(x.kind === 'file' && x.head)
        const code = secret()
        await tx.shareLink.create({
          data: { id: hash(code), item, version: x.head, expires: new Date(Date.now() + 86400000) },
        })
        return { code }
      }
      case 'unlink':
        return tx.shareLink.deleteMany({ where: { item } })
      case 'star':
        return b.edit
          ? tx.favorite.upsert({
              where: { user_item: { user, item } },
              create: { user, item },
              update: {},
            })
          : tx.favorite.deleteMany({ where: { user, item } })
      case 'tag':
        return tx.item.update({
          where,
          data: {
            tags: value
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean)
              .slice(0, 20),
          },
        })
      case 'rename':
        return tx.item.update({ where, data: { name: name(b.name) } })
      case 'trash':
      case 'restore': {
        if (op === 'restore' && x.parent) await need(tx, user, x.parent, 3)
        if (op === 'trash') await tx.shareLink.deleteMany({ where: { item } })
        return tx.item.update({ where, data: { trashed: op === 'trash' ? new Date() : null } })
      }
      case 'move': {
        if (parent) {
          const folder = await need(tx, user, parent, 3)
          check(
            folder.kind === 'folder' && !(await path(tx, parent)).some((n) => n.id === item),
            'Invalid destination',
            400,
          )
        }
        check(b.edit, 'Confirm inherited access changes', 409)
        return tx.item.update({ where, data: { parent } })
      }
      case 'share':
      case 'unshare': {
        const recipient = await tx.user.findUnique({ where: { email: value.toLowerCase() } })
        check(recipient && recipient.id !== user, 'Choose another registered account', 400)
        const pair = { item, user: recipient.id }
        return op === 'share'
          ? tx.grant.upsert({
              where: { item_user: pair },
              create: { ...pair, edit: b.edit },
              update: { edit: b.edit },
            })
          : tx.grant.deleteMany({ where: pair })
      }
      case 'comment':
        return tx.comment.create({
          data: {
            author: me.handle,
            item,
            anchor,
            text: z.string().trim().min(1).max(5000).parse(value),
          },
        })
      case 'draft':
      case 'save': {
        check(['doc', 'sheet', 'slides'].includes(x.kind))
        const size = Buffer.byteLength(value)
        check(size <= 4000000, 'Document too large', 413)
        const content = documentContent(value, x.kind)
        check(content.version === 1 && content.kind === x.kind, 'Invalid document', 400)
        if (op === 'draft')
          return tx.draft.upsert({
            where: { item_user: { item, user } },
            create: { item, user, base: b.base, body: value },
            update: { base: b.base, body: value },
          })
        fresh(b.base, x.head)
        check((await quota(tx, x.owner, BigInt(size))).allowed, 'Quota exceeded', 409)
        await tx.revision.create({ data: { item, number: x.head + 1, author: user, size, body: value } })
        await tx.job.create({ data: { type: 'index', key: item + ':' + (x.head + 1) } })
        await tx.draft.deleteMany({ where: { item, user, body: value } })
        return tx.item.update({ where, data: { head: x.head + 1, size } })
      }
      case 'restoreVersion':
      case 'copy': {
        const rev = await tx.revision.findUnique({
          where: { item_number: { item, number: b.base || x.head } },
        })
        check(rev, 'No revision', 400)
        check((await quota(tx, x.owner, rev.size)).allowed, 'Quota exceeded', 409)
        const target =
          op === 'copy'
            ? await tx.item.create({
                data: { kind: x.kind, owner: x.owner, name: name(b.name), parent: x.parent },
              })
            : x
        const number = target.head + 1
        await tx.revision.create({
          data: { ...rev, created: new Date(), author: user, item: target.id, number },
        })
        await tx.job.create({ data: { type: 'index', key: target.id + ':' + number } })
        return tx.item.update({ where: { id: target.id }, data: { head: number, size: rev.size } })
      }
      default:
        throw new Fault('Unknown operation')
    }
  })
}
