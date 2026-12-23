import { z } from 'zod'
import type { User } from '@prisma/client'
import { write, db, type Tx } from '../../database/src/client'
import { capable, event, members, need, path, quota, visible } from './access'
import { check, Fault, name, page, permits, type Capabilities } from './policy'
import { DESKTOP, hash, mcpResource, secret } from '../../auth/src/server'
import { connectedAgents, disconnectAgent } from '../../auth/src/agents'
import { oauthAppCommand, oauthAppOps, oauthApps } from '../../auth/src/apps'
import { command as mountedCommand, linksOf, mountsFor, targetsMount } from './mounts'
import { activity } from './activity'
import { apiKeyCommand, apiKeyOps, createGitToken, gitTokens, revokeKey } from './apiKeys'
import { transferCommand, transferOps } from './crossing'
import { isEditorKind, type EditorKind } from '../../editors/src/model/flags'
import type { CommentInfo, DraftInfo, RevisionInfo } from '../../contracts/src/client'
import { conflict, forbidden, quotaExceeded, staleHead, unavailable } from './errors'
import { checkBody, editorFlags, formatInfo, headFormat, upgradeForRestore } from './formats'
import {
  acceptDraft,
  clearSavedDraft,
  copiedRevision,
  decideSave,
  isTombstone,
  liveDrafts,
  LEGACY_SESSION,
  TOMBSTONE,
} from './drafts'
import { authorizeChange } from './guards'
import { reviewCommand, reviewOps, toCommentInfo } from './review'
import { liveCommand, liveOps, roomSignals } from './live'
import { sitesUrl } from './sitesConfig'
import { duplicateSite, siteStates, siteTitle } from './sites'
const int32 = z.int().min(0).max(2147483647)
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
  /** Separate comment grant for share (edit implies it). */
  comment: z.boolean().optional(),
  /** Editor session (one per tab). Old clients omit it and share the legacy session. */
  session: z
    .string()
    .regex(/^[A-Za-z0-9_.:-]{1,80}$/)
    .default(LEGACY_SESSION),
  /** Monotonic edit sequence within the session; omitted by old clients. */
  sequence: int32.optional(),
  /** Format version the client writes; omitted by old (v1-only) clients. */
  writer: z.int().min(1).max(1000).optional(),
  /** Device or browser label for recovery; kept from earlier writes when omitted. */
  device: z
    .string()
    .optional()
    .transform((s) => s?.slice(0, 120)),
  /** Idempotency key for save, so a retried request never creates a second version. */
  request: z.string().min(1).max(200).optional(),
  label: z.string().max(120).optional(),
  /** Expected current head for restoreVersion. */
  head: int32.optional(),
  /** Message sent with a notify request. */
  note: z.string().max(500).optional(),
})
export async function list(me: User, p: URLSearchParams) {
  return db.$transaction(
    async (tx) => {
      const q = p.get('q')?.toLowerCase(),
        location = p.get('location') || ''
      // Full-text matches cover My Drive and mounted files alike; access is applied below.
      const matches = q
        ? new Set(
            (
              await tx.$queryRaw<
                { item: string }[]
              >`SELECT p.item FROM "Preview" p JOIN "Item" i ON p.item=i.id AND p.head=i.head WHERE to_tsvector('simple',p.content) @@ plainto_tsquery('simple',${q})`
            ).map((t) => t.item),
          )
        : new Set<string>()
      const all = await visible(tx, me.id, q || '', [...matches])
      // Location narrows results to My Drive ("drive") or one mounted folder.
      const rows = location
        ? all.filter((x) => (location === 'drive' ? !x.mount : x.mount === location))
        : all
      const instance = await tx.instance.findFirstOrThrow(),
        usage = await quota(tx, me.id, 0n)
      const sites = sitesUrl()
      const cursor = (await tx.change.findFirst({ orderBy: { id: 'desc' } }))?.id ?? 0n
      const { id, handle, admin, email } = me
      const listed = page(
        q
          ? rows.filter(
              (x) => matches.has(x.id) || [x.name, ...x.tags].join(' ').toLowerCase().includes(q),
            )
          : rows,
        p.get('after') || '',
        250,
      )
      // Site items carry their publishing state, for the Live and Draft badges in Drive.
      const states = sites
        ? await siteStates(
            tx,
            listed.items.filter((x) => x.kind === 'site').map((x) => x.id),
            sites,
          )
        : new Map()
      return {
        ...listed,
        items: listed.items.map((x) => (states.has(x.id) ? { ...x, site: states.get(x.id) } : x)),
        me: { id, handle, admin, email },
        mounts: await mountsFor(tx, me),
        instance,
        usage,
        // Clients offer API keys only where the server has them.
        apiKeys: true,
        cursor,
        // Only servers with a sites address offer Sites; clients hide the section otherwise.
        ...(sites && { sites: { url: sites, enabled: instance.sites, files: true } }),
      }
    },
    { isolationLevel: 'RepeatableRead' },
  )
}
export async function command(me: User, body: unknown) {
  // Review and live operations own their validation; route them before the generic schema and checks.
  const raw = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<
    string,
    unknown
  >
  const named = typeof raw.op === 'string' ? raw.op : ''
  if (reviewOps.has(named)) return write((tx) => reviewCommand(tx, me, named, raw))
  if (liveOps.has(named)) return write((tx) => liveCommand(tx, me, named, raw))
  if (named === 'activity')
    return db.$transaction((tx) => activity(tx, me, z.string().min(1).max(100).parse(raw.id)))
  if (transferOps.has(named)) return transferCommand(me, named, raw)
  if (apiKeyOps.has(named)) return write((tx) => apiKeyCommand(tx, me, named, raw))
  if (oauthAppOps.has(named)) return oauthAppCommand(me, named, raw)
  const result = await mutate(me, body)
  // Permission-affecting changes: live rooms recheck subscribers now, after the transaction commits.
  // Grants and moves on folders affect every descendant, so recheck all open rooms (few per host).
  if (['share', 'unshare', 'move', 'trash'].includes(named)) roomSignals().revoke()
  return result
}

async function mutate(me: User, body: unknown) {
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
          // Optional so older admin screens that don't send it leave the setting alone.
          agents: z.boolean().optional(),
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
        // SSH keys. Git-only API keys are added for desktop apps from before API keys.
        keys: [
          ...(await tx.credential.findMany({ where: { user, kind: 'ssh' } })),
          ...(await gitTokens(tx, user)),
        ],
        sessions: await tx.session.findMany({
          where: { userId: user },
          select: { id: true, userAgent: true, expiresAt: true },
        }),
        // Desktop apps only: agents (other OAuth clients) are listed and disconnected separately.
        devices: await tx.oauthRefreshToken.findMany({
          where: { userId: user, clientId: DESKTOP, revoked: null, expiresAt: { gt: new Date() } },
          select: { id: true, createdAt: true },
        }),
      }
    if (op === 'revoke') {
      await tx.credential.deleteMany({ where: { user, id } })
      await revokeKey(tx, me, id)
      await tx.session.deleteMany({ where: { id, userId: user } })
      const device = await tx.oauthRefreshToken.findFirst({
        where: { id, userId: user, clientId: DESKTOP },
      })
      if (device) {
        await tx.oauthRefreshToken.updateMany({
          where: { userId: user, clientId: DESKTOP },
          data: { revoked: new Date() },
        })
        await tx.oauthAccessToken.updateMany({
          where: { userId: user, clientId: DESKTOP },
          data: { revoked: new Date() },
        })
      }
      return { ok: true }
    }
    if (op === 'agents') {
      const instance = await tx.instance.findFirstOrThrow({ select: { agents: true } })
      return {
        enabled: instance.agents,
        url: mcpResource(),
        agents: await connectedAgents(tx, user),
        apps: await oauthApps(tx, user),
      }
    }
    if (op === 'disconnectAgent') {
      const result = await disconnectAgent(tx, user, value)
      await event(tx, user, op)
      return result
    }
    // Desktop apps from before API keys make Git access tokens with this. They get a Git-only key.
    if (op === 'token') return { code: await createGitToken(tx, me, b.name, b.edit) }
    if (op === 'ssh') {
      check(
        /^ssh-ed25519 [A-Za-z0-9+/]{68}(?: .*)?$/.test(value.trim()),
        'Use an Ed25519 public key',
        400,
      )
      await tx.credential.create({
        data: {
          user,
          id: hash(value.trim().split(/\s+/)[1]),
          label: name(b.name),
          kind: op,
          write: b.edit,
        },
      })
      return { code: '' }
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
    const { item: x, caps, path: rows } = await capable(tx, user, id, op === 'restore')
    if (!permits(op, caps))
      throw forbidden(
        caps.edit || op === 'comment' ? undefined : 'You can view this file but not edit it',
      )
    const where = { id },
      item = id
    if (op === 'detail') return detail(tx, me, x, caps, rows, b.base)
    if (op === 'links') return linksOf(tx, x.id)
    if (op === 'asset')
      return {
        id: x.id,
        name: x.name,
        kind: x.kind,
        head: x.head,
        size: Number(x.size),
        updated: x.updated.toISOString(),
      }
    await event(tx, user, op, item)
    switch (op) {
      case 'link': {
        check(x.kind === 'file' && x.head)
        const code = secret()
        await tx.shareLink.create({
          data: {
            id: hash(code),
            item,
            version: x.head,
            expires: new Date(Date.now() + 86400000),
            creator: user,
          },
        })
        return { code }
      }
      case 'unlink':
        // A link id revokes one link; without one, every link to the item is revoked.
        return tx.shareLink.deleteMany({ where: { item, ...(value ? { id: value } : {}) } })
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
        // A site's name is its page title, which has a shorter limit.
        return tx.item.update({
          where,
          data: { name: x.kind === 'site' ? siteTitle.parse(name(b.name)) : name(b.name) },
        })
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
        check(
          recipient,
          'No account uses that email. Ask an administrator to invite them to DevDrive first.',
          400,
        )
        check(recipient.id !== user, 'You already have full access as the owner.', 400)
        const pair = { item, user: recipient.id },
          // Edit implies comment; a separate comment grant adds commenting to view access.
          rights = { edit: b.edit, comment: b.edit || !!b.comment }
        return op === 'share'
          ? tx.grant.upsert({
              where: { item_user: pair },
              create: { ...pair, ...rights },
              update: rights,
            })
          : tx.grant.deleteMany({ where: pair })
      }
      case 'comment':
        return tx.comment.create({
          data: {
            author: me.handle,
            authorId: user,
            item,
            anchor,
            base: x.head || null,
            text: z.string().trim().min(1).max(5000).parse(value),
          },
        })
      case 'draft': {
        const kind = editable(x)
        check(b.base >= 0 && b.base <= x.head, 'Unknown base version', 400, 'invalid')
        const key = { item_user_session: { item, user, session: b.session } }
        const stored = await tx.draft.findUnique({ where: key })
        const d = acceptDraft(stored, { sequence: b.sequence, body: value, base: b.base })
        if (d.action === 'duplicate' && stored)
          return { session: b.session, sequence: d.sequence, updated: stored.updated.toISOString() }
        const checked = checkBody(value, kind, {
          writer: b.writer,
          head: headFormat(await headRevision(tx, item, x.head)),
          flags: editorFlags(),
        })
        await authorize(tx, x, caps, user, b.base, value)
        const data = { base: b.base, body: value, sequence: d.sequence, format: checked.version }
        const row = await tx.draft.upsert({
          where: key,
          create: { item, user, session: b.session, ...data, device: b.device ?? '' },
          update: { ...data, ...(b.device !== undefined && { device: b.device }) },
        })
        return { session: b.session, sequence: row.sequence, updated: row.updated.toISOString() }
      }
      case 'discardDraft': {
        const key = { item_user_session: { item, user, session: b.session } }
        const stored = await tx.draft.findUnique({ where: key, select: { body: true } })
        // Keep the row (and its sequence) so a delayed write from the discarded session stays stale.
        if (stored && !isTombstone(stored))
          await tx.draft.update({ where: key, data: { body: TOMBSTONE } })
        return { session: b.session, discarded: !!stored && !isTombstone(stored) }
      }
      case 'save': {
        const kind = editable(x)
        const existing = b.request
          ? await tx.revision.findUnique({
              where: { item_request: { item, request: b.request } },
              select: { number: true, body: true },
            })
          : null
        // A retried save is answered from the revision it created, before any check that its own
        // success (a moved head, used quota) would now fail.
        const checked = existing
          ? null
          : checkBody(value, kind, {
              writer: b.writer,
              head: headFormat(await headRevision(tx, item, x.head)),
              flags: editorFlags(),
            })
        const decision = decideSave({ head: x.head, base: b.base, body: value, existing })
        if (decision.action === 'create' && checked) {
          await authorize(tx, x, caps, user, x.head, value)
          if (!(await quota(tx, x.owner, BigInt(checked.bytes))).allowed) throw quotaExceeded()
          await tx.revision.create({
            data: {
              item,
              number: decision.revision,
              author: user,
              size: checked.bytes,
              body: value,
              format: checked.version,
              request: b.request ?? null,
              label: b.label?.trim() || null,
            },
          })
          await tx.job.create({ data: { type: 'index', key: item + ':' + decision.revision } })
          await tx.item.update({ where, data: { head: decision.revision, size: checked.bytes } })
        }
        await clearSavedDraft(tx, item, user, b, decision.revision, checked?.version)
        const saved = await tx.item.findUniqueOrThrow({ where })
        return {
          ...saved,
          revision: decision.revision,
          session: b.session,
          sequence: b.sequence ?? null,
        }
      }
      case 'label': {
        const label = z.string().trim().max(120).parse(value)
        const rev = await tx.revision.findUnique({
          where: { item_number: { item, number: b.base } },
          select: { number: true },
        })
        if (!rev) throw unavailable('Version unavailable')
        await tx.revision.update({
          where: { item_number: { item, number: b.base } },
          data: { label: label || null },
        })
        return { number: b.base, label: label || null }
      }
      case 'restoreVersion':
      case 'copy': {
        // Duplicating a site makes a new, unpublished site with a copy of the draft.
        if (op === 'copy' && x.kind === 'site') return duplicateSite(tx, x, name(b.name))
        if (op === 'restoreVersion') {
          // Native files must name the head they expect so restore never races an unseen save.
          // Plain files keep accepting the older request shape; the old head stays a revision anyway.
          check(
            b.head !== undefined || !isEditorKind(x.kind),
            'Reload version history and try again',
            400,
            'invalid',
          )
          if (x.live) throw conflict('Live file: restore from the live version history')
          if (b.head !== undefined && b.head !== x.head) throw staleHead(x.head, b.head)
        }
        const rev = await tx.revision.findUnique({
          where: { item_number: { item, number: b.base || x.head } },
        })
        if (!rev) throw unavailable('Version unavailable')
        const fields = copiedRevision(rev)
        if (op === 'restoreVersion' && isEditorKind(x.kind)) {
          // Restoring an older-format snapshot must not move the head back to that format.
          const upgraded = upgradeForRestore(
            rev,
            x.kind,
            item,
            headFormat(await headRevision(tx, item, x.head)),
          )
          if (upgraded)
            Object.assign(fields, {
              body: upgraded.body,
              format: upgraded.format,
              size: BigInt(upgraded.bytes),
              digest: null,
            })
        }
        if (!(await quota(tx, x.owner, fields.size)).allowed) throw quotaExceeded()
        const target =
          op === 'copy'
            ? await tx.item.create({
                data: { kind: x.kind, owner: x.owner, name: name(b.name), parent: x.parent },
              })
            : x
        const number = target.head + 1
        // The current head stays a revision and drafts are untouched, so no work is lost.
        await tx.revision.create({ data: { ...fields, author: user, item: target.id, number } })
        await tx.job.create({ data: { type: 'index', key: target.id + ':' + number } })
        const updated = await tx.item.update({
          where: { id: target.id },
          data: { head: number, size: fields.size },
        })
        return { ...updated, revision: number }
      }
      default:
        throw new Fault('Unknown operation')
    }
  })
}

type Path = Awaited<ReturnType<typeof capable>>['path']

/** Native editor kind of an item; draft and save are refused for live files, which save continuously. */
function editable(x: Path[number]): EditorKind {
  check(isEditorKind(x.kind), 'Not an editable file', 400, 'invalid')
  if (x.live) throw conflict('Live file: changes save automatically; use Save version (checkpoint)')
  return x.kind
}

const headRevision = (tx: Tx, item: string, head: number) =>
  head
    ? tx.revision.findUnique({
        where: { item_number: { item, number: head } },
        select: { format: true },
      })
    : null

/** Content checks for partial writers; loads the base body only when one applies. */
async function authorize(
  tx: Tx,
  x: Path[number],
  caps: Capabilities,
  user: string,
  base: number,
  body: string,
) {
  if (caps.edit && (x.kind !== 'sheet' || caps.owner)) return
  const rev = base
    ? await tx.revision.findUnique({
        where: { item_number: { item: x.id, number: base } },
        select: { body: true },
      })
    : null
  authorizeChange({
    kind: x.kind,
    item: x.id,
    user,
    caps,
    baseBody: rev?.body,
    baseNumber: base,
    nextBody: body,
  })
}

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null

/** Item detail: content, private drafts, history, review threads, format negotiation and access. */
async function detail(tx: Tx, me: User, x: Path[number], caps: Capabilities, rows: Path, base: number) {
  const item = x.id,
    user = me.id
  const revisions = await tx.revision.findMany({
    where: { item },
    orderBy: { number: 'desc' },
    select: {
      author: true,
      number: true,
      created: true,
      digest: true,
      size: true,
      label: true,
      format: true,
    },
  })
  const authors = new Map(
    (
      await tx.user.findMany({
        where: { id: { in: [...new Set(revisions.map((r) => r.author))] } },
        select: { id: true, handle: true },
      })
    ).map((u) => [u.id, u.handle]),
  )
  const content = await tx.revision.findFirst({
    where: { item, number: base || x.head },
    select: { body: true },
  })
  const drafts: DraftInfo[] = liveDrafts(await tx.draft.findMany({ where: { item, user } })).map(
    (d) => ({
      session: d.session,
      base: d.base,
      body: d.body,
      sequence: d.sequence,
      format: d.format,
      device: d.device,
      created: d.created.toISOString(),
      updated: d.updated.toISOString(),
    }),
  )
  const comments: CommentInfo[] = (
    await tx.comment.findMany({ where: { item }, orderBy: { created: 'asc' } })
  ).map(toCommentInfo)
  const headRev = revisions.find((r) => r.number === x.head)
  return {
    revisions: revisions.map((r): RevisionInfo => ({
      number: r.number,
      created: r.created.toISOString(),
      size: Number(r.size),
      digest: r.digest,
      author: authors.get(r.author) ?? r.author,
      label: r.label,
      format: r.format,
    })),
    head: x.head,
    body: content?.body ?? undefined,
    drafts,
    // Older callers read a single draft: the most recent one.
    draft: drafts[0],
    comments,
    grants:
      x.owner === user
        ? await Promise.all(
            x.grants.map(async (g) => ({
              ...g,
              email: (await tx.user.findUnique({ where: { id: g.user } }))?.email,
            })),
          )
        : [],
    format: isEditorKind(x.kind)
      ? formatInfo(editorFlags()[x.kind], headFormat(headRev ? { format: headRev.format } : null))
      : undefined,
    caps,
    live: x.live,
    members: await members(tx, rows, caps.share),
  }
}
