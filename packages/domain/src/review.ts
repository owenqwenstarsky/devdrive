// Review threads, mentions, assignment and notifications.
//
// Writing (comment, reply, edit, delete, resolve, assign, attach) needs the comment capability:
// commenters and editors, never view-only people. Reading follows view access. Mentions and
// assignees must be people who can view the file, so nobody is notified about a file they cannot
// open. Comments only reference content the author selected (the target's quote); a target made
// against content that was not saved as a version must come from a live (shared) session, so
// private draft text never appears in a shared comment.
//
// Git repository discussions use 'comment' with an anchor such as 'queue/<id>' and no target; that
// path is unchanged.
import { Prisma, type User, type Comment } from '@prisma/client'
import { z } from 'zod'
import type { Tx } from '../../database/src/client'
import type { CommentInfo, CommentTarget } from '../../contracts/src/client'
import { ID_PATTERN } from '../../editors/src/model/ids'
import { accessList, capable, event } from './access'
import { Fault, type Capabilities } from './policy'
import { forbidden, invalid, staleHead } from './errors'
import { roomSignals } from './live'

/* ───────────────────────── Targets ───────────────────────── */

const id = z.string().regex(ID_PATTERN)
const relPos = z.object({ block: id, offset: z.int().min(0).max(1_000_000) })
/** Versioned review target. Unknown versions are rejected rather than stored half-understood. */
export const commentTarget = z.discriminatedUnion('kind', [
  z.object({
    v: z.literal(1),
    kind: z.literal('doc'),
    tab: id,
    from: relPos,
    to: relPos,
    quote: z.string().min(1).max(5000),
    prefix: z.string().max(32),
    suffix: z.string().max(32),
  }),
  z.object({
    v: z.literal(1),
    kind: z.literal('sheet'),
    tab: id,
    range: z.object({ r0: id, c0: id, r1: id, c1: id }),
  }),
  z.object({
    v: z.literal(1),
    kind: z.literal('slides'),
    slide: id,
    object: id.optional(),
    quote: z.string().max(5000).optional(),
  }),
])

/** Validate a target for an item kind. Throws a Fault. */
export function parseTarget(value: unknown, kind: string): CommentTarget {
  const r = commentTarget.safeParse(value)
  if (!r.success)
    throw invalid(
      r.error.issues.map((i) => i.path.join('.') + ': ' + i.message),
      'Invalid comment target',
    )
  if (r.data.kind !== kind) throw invalid(['Target is for a ' + r.data.kind + ', not a ' + kind])
  return r.data as CommentTarget
}

/** Legacy anchor text shown by older clients for a target. */
export function anchorFor(target: CommentTarget | undefined, anchor: string) {
  if (anchor) return anchor.slice(0, 256)
  if (!target) return 'Document'
  if (target.kind === 'doc') return target.quote.slice(0, 256)
  if (target.kind === 'slides') return (target.quote || 'Slide').slice(0, 256)
  return 'Range'
}

/* ───────────────────────── Pure rules ───────────────────────── */

export type Preference = 'all' | 'mentions' | 'none'
export type NotificationKind = 'mention' | 'reply' | 'assign' | 'share'
export const preferences: Preference[] = ['all', 'mentions', 'none']

/** Whether a notification of `kind` reaches someone with preference `pref`. */
export function wants(pref: Preference | undefined, kind: NotificationKind) {
  const p = pref ?? 'mentions'
  if (p === 'none') return false
  if (p === 'all') return true
  return kind === 'mention' || kind === 'assign' || kind === 'share'
}

/** Keep mentioned user IDs that can view the file, excluding the author. Order kept, duplicates removed. */
export function filterMentions(
  mentions: readonly string[],
  members: ReadonlySet<string>,
  author: string,
) {
  return [...new Set(mentions)].filter((m) => m !== author && members.has(m)).slice(0, 50)
}

/** Who may change a comment: edit text only as its author; delete as author or editor. */
export function mayEdit(
  c: { authorId: string | null; author: string },
  me: { id: string; handle: string },
) {
  return c.authorId ? c.authorId === me.id : c.author === me.handle
}
export const mayDelete = (
  c: { authorId: string | null; author: string },
  me: { id: string; handle: string },
  caps: Capabilities,
) => caps.edit || mayEdit(c, me)

/**
 * Notifications for a new comment: mentions, then replies to people who took part in the thread.
 * Only members (people who can view) are notified, each at most once, never the author.
 */
export function recipients(input: {
  author: string
  mentions: readonly string[]
  participants: readonly string[]
  members: ReadonlySet<string>
}): { user: string; kind: NotificationKind }[] {
  const out = new Map<string, NotificationKind>()
  for (const m of input.mentions) if (m !== input.author && input.members.has(m)) out.set(m, 'mention')
  for (const p of input.participants)
    if (p !== input.author && input.members.has(p) && !out.has(p)) out.set(p, 'reply')
  return [...out].map(([user, kind]) => ({ user, kind }))
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null)

/** Client view of a comment. Deleted comments keep their place in the thread but not their text. */
export function toCommentInfo(c: Comment): CommentInfo {
  return {
    id: c.id,
    author: c.author,
    authorId: c.authorId,
    text: c.deleted ? '' : c.text,
    anchor: c.anchor,
    created: c.created.toISOString(),
    updated: iso(c.updated),
    thread: c.thread,
    resolved: iso(c.resolved),
    resolvedBy: c.resolvedBy,
    assignee: c.assignee,
    mentions: c.deleted ? [] : c.mentions,
    target: (c.target as CommentTarget | null) ?? null,
    base: c.base,
    deleted: iso(c.deleted),
  }
}

/* ───────────────────────── Commands ───────────────────────── */

/** Operations handled by reviewCommand instead of the generic item switch. */
export const reviewOps = new Set<string>([
  'comment',
  'comments',
  'commentEdit',
  'commentDelete',
  'commentAttach',
  'resolve',
  'assign',
  'notifications',
  'notificationsRead',
  'preference',
])

const text = z.string().trim().min(1, 'Write a comment').max(5000)
const uuid = z.string().min(1).max(100)
const specs = {
  comment: z.object({
    id: uuid,
    value: text,
    anchor: z.string().max(256).default(''),
    thread: uuid.optional(),
    target: z.unknown().optional(),
    base: z.int().min(0).optional(),
    mentions: z.array(z.string().max(100)).max(100).default([]),
  }),
  comments: z.object({ id: uuid }),
  commentEdit: z.object({
    id: uuid,
    comment: uuid,
    value: text,
    mentions: z.array(z.string().max(100)).max(100).optional(),
  }),
  commentDelete: z.object({ id: uuid, comment: uuid }),
  commentAttach: z.object({
    id: uuid,
    comment: uuid,
    target: z.unknown(),
    base: z.int().min(0).optional(),
  }),
  resolve: z.object({ id: uuid, comment: uuid, edit: z.boolean() }),
  assign: z.object({ id: uuid, comment: uuid, value: z.string().max(100) }),
  notificationsRead: z.object({ value: z.union([z.array(uuid).max(500), z.literal('all')]) }),
  preference: z.object({ value: z.enum(['all', 'mentions', 'none']).optional() }),
}

async function load(tx: Tx, me: User, item: string) {
  const { item: x, caps, path } = await capable(tx, me.id, item)
  const access = await accessList(tx, path)
  return { x, caps, path, access, members: new Set(access.map((m) => m.id)) }
}

function needComment(caps: Capabilities) {
  if (!caps.comment) throw forbidden('You can view this file but not comment on it')
}

async function commentOf(tx: Tx, item: string, comment: string) {
  const c = await tx.comment.findUnique({ where: { id: comment } })
  if (!c || c.item !== item) throw new Fault('Comment unavailable', 404, 'unavailable')
  return c
}

async function rootOf(tx: Tx, item: string, comment: string) {
  const c = await commentOf(tx, item, comment)
  return c.thread ? commentOf(tx, item, c.thread) : c
}

/** Reject anchoring against unsaved content unless the file is live (shared). */
function checkBase(x: { head: number; live: boolean }, base: number | undefined) {
  if (x.live) return
  if (base !== x.head) throw staleHead(x.head, base ?? -1)
}

async function notify(
  tx: Tx,
  item: string,
  comment: string,
  list: { user: string; kind: NotificationKind }[],
) {
  if (!list.length) return
  const prefs = new Map(
    (await tx.preference.findMany({ where: { user: { in: list.map((r) => r.user) } } })).map((p) => [
      p.user,
      p.notify as Preference,
    ]),
  )
  const data = list.filter((r) => wants(prefs.get(r.user), r.kind)).map((r) => ({ ...r, item, comment }))
  if (data.length) await tx.notification.createMany({ data })
}

export async function reviewCommand(
  tx: Tx,
  me: User,
  op: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  switch (op) {
    case 'comment': {
      const b = specs.comment.parse(body)
      const { x, caps, members } = await load(tx, me, b.id)
      needComment(caps)
      let root: Comment | null = null
      if (b.thread) {
        root = await rootOf(tx, x.id, b.thread)
        if (root.deleted) throw invalid(['This discussion was deleted'], 'Cannot reply')
      }
      let target: CommentTarget | undefined
      if (b.target !== undefined && b.target !== null && !root) {
        target = parseTarget(b.target, x.kind)
        checkBase(x, b.base)
      }
      const mentions = filterMentions(b.mentions, members, me.id)
      const created = await tx.comment.create({
        data: {
          item: x.id,
          anchor: root ? root.anchor : anchorFor(target, b.anchor),
          author: me.handle,
          authorId: me.id,
          text: b.value,
          thread: root?.id ?? null,
          mentions,
          target: target ? (target as Prisma.InputJsonValue) : Prisma.JsonNull,
          base: target ? x.head : (b.base ?? null),
        },
      })
      const participants = root
        ? [
            ...new Set(
              [
                root.authorId,
                root.assignee,
                ...(
                  await tx.comment.findMany({ where: { thread: root.id }, select: { authorId: true } })
                ).map((c) => c.authorId),
              ].filter((u): u is string => !!u),
            ),
          ]
        : []
      await notify(tx, x.id, created.id, recipients({ author: me.id, mentions, participants, members }))
      await event(tx, me.id, 'comment', x.id)
      roomSignals().review(x.id)
      return toCommentInfo(created)
    }
    case 'comments': {
      const b = specs.comments.parse(body)
      const { x } = await load(tx, me, b.id)
      return (await tx.comment.findMany({ where: { item: x.id }, orderBy: { created: 'asc' } })).map(
        toCommentInfo,
      )
    }
    case 'commentEdit': {
      const b = specs.commentEdit.parse(body)
      const { x, caps, members } = await load(tx, me, b.id)
      needComment(caps)
      const c = await commentOf(tx, x.id, b.comment)
      if (c.deleted) throw invalid(['This comment was deleted'], 'Cannot edit')
      if (!mayEdit(c, me)) throw forbidden('Only the author can edit a comment')
      const mentions = b.mentions ? filterMentions(b.mentions, members, me.id) : c.mentions
      const added = mentions.filter((m) => !c.mentions.includes(m))
      const updated = await tx.comment.update({
        where: { id: c.id },
        data: { text: b.value, updated: new Date(), mentions },
      })
      await notify(
        tx,
        x.id,
        c.id,
        added.map((user) => ({ user, kind: 'mention' as const })),
      )
      roomSignals().review(x.id)
      return toCommentInfo(updated)
    }
    case 'commentDelete': {
      const b = specs.commentDelete.parse(body)
      const { x, caps } = await load(tx, me, b.id)
      needComment(caps)
      const c = await commentOf(tx, x.id, b.comment)
      if (!mayDelete(c, me, caps)) throw forbidden('Only the author or an editor can delete a comment')
      if (c.deleted) return toCommentInfo(c)
      const updated = await tx.comment.update({
        where: { id: c.id },
        data: { deleted: new Date(), text: '', mentions: [] },
      })
      roomSignals().review(x.id)
      return toCommentInfo(updated)
    }
    case 'commentAttach': {
      const b = specs.commentAttach.parse(body)
      const { x, caps } = await load(tx, me, b.id)
      needComment(caps)
      const c = await commentOf(tx, x.id, b.comment)
      if (c.thread) throw invalid(['Attach the first comment of a discussion'], 'Cannot attach a reply')
      if (!mayDelete(c, me, caps)) throw forbidden('Only the author or an editor can place this comment')
      const target = parseTarget(b.target, x.kind)
      checkBase(x, b.base)
      const updated = await tx.comment.update({
        where: { id: c.id },
        data: { target: target as Prisma.InputJsonValue, base: x.head },
      })
      roomSignals().review(x.id)
      return toCommentInfo(updated)
    }
    case 'resolve': {
      const b = specs.resolve.parse(body)
      const { x, caps } = await load(tx, me, b.id)
      needComment(caps)
      const root = await rootOf(tx, x.id, b.comment)
      const updated = await tx.comment.update({
        where: { id: root.id },
        data: b.edit
          ? { resolved: new Date(), resolvedBy: me.id }
          : { resolved: null, resolvedBy: null },
      })
      roomSignals().review(x.id)
      return toCommentInfo(updated)
    }
    case 'assign': {
      const b = specs.assign.parse(body)
      const { x, caps, access } = await load(tx, me, b.id)
      needComment(caps)
      const root = await rootOf(tx, x.id, b.comment)
      const assignee = b.value || null
      if (assignee && !access.some((m) => m.id === assignee && m.comment))
        throw invalid(['Assign this to someone who can comment on the file'], 'Cannot assign')
      const updated = await tx.comment.update({ where: { id: root.id }, data: { assignee } })
      if (assignee && assignee !== me.id && assignee !== root.assignee)
        await notify(tx, x.id, root.id, [{ user: assignee, kind: 'assign' }])
      roomSignals().review(x.id)
      return toCommentInfo(updated)
    }
    case 'notifications': {
      const rows = await tx.notification.findMany({
        where: { user: me.id, read: null },
        orderBy: { created: 'desc' },
        take: 200,
      })
      const out = []
      const visible = new Map<string, { name: string } | null>()
      for (const n of rows) {
        // Never show anything about a file the person can no longer open.
        if (!visible.has(n.item))
          visible.set(
            n.item,
            await capable(tx, me.id, n.item).then(
              ({ item }) => ({ name: item.name }),
              () => null,
            ),
          )
        const file = visible.get(n.item)
        if (!file) continue
        if (n.kind === 'share') {
          // Someone pointed this person to an item they can already open (mounted folders).
          const from = n.actor
            ? await tx.user.findUnique({ where: { id: n.actor }, select: { handle: true } })
            : null
          out.push({
            id: n.id,
            kind: n.kind,
            item: n.item,
            itemName: file.name,
            comment: '',
            reply: null,
            author: from?.handle ?? 'Someone',
            text: (n.note ?? '').slice(0, 280),
            created: n.created.toISOString(),
          })
          if (out.length >= 100) break
          continue
        }
        const c = await tx.comment.findUnique({ where: { id: n.comment } })
        if (!c || c.item !== n.item || c.deleted) continue
        out.push({
          id: n.id,
          kind: n.kind,
          item: n.item,
          itemName: file.name,
          comment: c.thread ?? c.id,
          reply: c.thread ? c.id : null,
          author: c.author,
          text: c.text.slice(0, 280),
          created: n.created.toISOString(),
        })
        if (out.length >= 100) break
      }
      return out
    }
    case 'notificationsRead': {
      const b = specs.notificationsRead.parse(body)
      const r = await tx.notification.updateMany({
        where: { user: me.id, read: null, ...(b.value !== 'all' && { id: { in: b.value } }) },
        data: { read: new Date() },
      })
      return { count: r.count }
    }
    case 'preference': {
      const b = specs.preference.parse(body)
      if (!b.value) {
        const p = await tx.preference.findUnique({ where: { user: me.id } })
        return { value: (p?.notify as Preference | undefined) ?? 'mentions' }
      }
      await tx.preference.upsert({
        where: { user: me.id },
        create: { user: me.id, notify: b.value },
        update: { notify: b.value },
      })
      return { value: b.value }
    }
    default:
      throw new Fault('Unknown operation ' + op)
  }
}

/** Notification entry returned by the 'notifications' operation. */
export type NotificationInfo = {
  id: string
  kind: NotificationKind
  item: string
  itemName: string
  /** Thread root comment ID (for ?comment= deep links). */
  comment: string
  /** Reply comment ID when the notification is about a reply. */
  reply: string | null
  author: string
  text: string
  created: string
}
