// Editing and version history for mounted folders. Drafts stay private in the database, exactly as in
// My Drive. Save version, Restore and version deletion change the host through the mounted version
// store (packages/storage/src/versions.ts), which keeps the replaced content as a version. A file that
// changed on the host since it was opened is never overwritten silently: saving answers host_changed,
// and the person chooses to save a copy, reload the latest version, or replace it.
import { createHash } from 'node:crypto'
import type { Item, Mount, User } from '@prisma/client'
import { db, write } from '../../database/src/client'
import type { CommentInfo, DraftInfo, RevisionInfo } from '../../contracts/src/client'
import { BODY_LIMIT, inspect } from '../../editors/src/schema'
import { capable, members as people } from './access'
import {
  acceptDraft,
  clearSavedDraft,
  isTombstone,
  LEGACY_SESSION,
  liveDrafts,
  TOMBSTONE,
} from './drafts'
import { conflict, forbidden, hostChanged, invalid, staleHead, unavailable } from './errors'
import { checkBody, editorFlags, formatInfo, upgradeForRestore } from './formats'
import { authorizeChange } from './guards'
import { check, Fault, isNativeKind, type Capabilities, type NativeKind } from './policy'
import { toCommentInfo } from './review'
import * as mounted from '../../storage/src/mounted'
import * as versions from '../../storage/src/versions'

export const editingOps = new Set([
  'draft',
  'discardDraft',
  'save',
  'label',
  'restoreVersion',
  'deleteVersion',
])
export type EditCommand = {
  op: string
  id: string
  value: string
  base: number
  session?: string
  sequence?: number
  writer?: number
  device?: string
  request?: string
  label?: string
  head?: number
}

const utf8 = (s: string) => Buffer.byteLength(s, 'utf8')
/** Same digest the version store records for a staged body. */
const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')
const tooLargeToEdit =
  'This file is larger than DevDrive can edit (' + BODY_LIMIT / 1e6 + ' MB). Download it instead.'

/** Format version of a body read from the host: 0 for empty or unreadable content. */
function bodyFormat(body: string | undefined, kind: string) {
  if (!body) return 0
  const r = inspect(body, kind)
  return r.status === 'ok' ? r.version : 0
}
function nativeOf(x: Item): NativeKind {
  check(isNativeKind(x.kind), 'Not an editable file', 400, 'invalid')
  return x.kind
}
/** Reads a native body from an absolute host path, or reports why it can't be edited. */
async function readBody(abs: string) {
  const { data } = await versions.readBounded(abs, BODY_LIMIT)
  if (!data) return { body: undefined, unreadable: tooLargeToEdit }
  const body = data.toString('utf8')
  if (body.includes('\uFFFD') && !Buffer.from(body, 'utf8').equals(data))
    return { body: undefined, unreadable: 'This file isn’t valid UTF-8 text. Download it instead.' }
  // A byte-order mark written by another editor is not part of the JSON.
  return { body: body.replace(/^\uFEFF/, '') || undefined, unreadable: undefined }
}
/** Reads the live body. A file that changed on the host is recorded first, so the head is current. */
async function liveBody(m: Mount, base: string, x: Item) {
  let state = await versions.live(base, x)
  if (!state.same) {
    await versions.noteHostChange(m, base, x, state.st)
    x = await db.item.findUniqueOrThrow({ where: { id: x.id } })
    const entry = await db.mountedEntry.findUnique({ where: { item: x.id } })
    check(entry && !entry.missing, 'This file was replaced or removed on the host. Refresh.', 404)
    state = await versions.live(base, x)
  }
  check(state.st?.kind === 'file', 'This file was removed on the host. Refresh.', 404)
  return { x, ...(await readBody(state.loc.abs)) }
}

// Detail --------------------------------------------------------------------------------------------

/**
 * History for a mounted file: the current version on the host, then stored rows, newest first. Runs
 * of versions the host replaced before DevDrive could keep them are shown as one not-kept entry.
 */
async function history(x: Item, base: string | null) {
  const rows = await db.revision.findMany({ where: { item: x.id }, orderBy: { number: 'desc' } })
  const authors = new Map(
    (
      await db.user.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.author).filter(Boolean))] } },
        select: { id: true, handle: true },
      })
    ).map((u) => [u.id, u.handle]),
  )
  const author = (id: string) => (id ? (authors.get(id) ?? id) : undefined)
  const current = rows.find((r) => r.number === x.head)
  const out: RevisionInfo[] = [
    {
      number: x.head,
      created: (current?.created ?? x.updated).toISOString(),
      size: Number(x.size),
      digest: current?.digest ?? null,
      author: current ? author(current.author) : undefined,
      label: current?.label ?? null,
      format: current?.format ?? null,
    },
  ]
  let newer = x.head
  for (const r of rows) {
    if (r.number >= x.head) continue
    if (newer - r.number > 1)
      out.push({
        number: newer - 1,
        created: r.created.toISOString(),
        size: 0,
        available: false,
        host: true,
        count: newer - r.number - 1,
      })
    const file = r.path && base ? await versions.versionFile(base, r) : null
    out.push({
      number: r.number,
      created: r.created.toISOString(),
      size: Number(r.size),
      digest: r.digest,
      author: author(r.author),
      label: r.label,
      format: r.format,
      // Without a connection the file can't be checked; it is assumed present until it is opened.
      available: r.path ? (base ? !!file : true) : false,
      ...(r.path ? {} : { host: true }),
    })
    newer = r.number
  }
  return out
}

export async function detail(me: User, x: Item, m: Mount, version: number) {
  const user = me.id
  const { caps, path: chain } = await capable(db, user, x.id)
  let body: string | undefined,
    unreadable: string | undefined,
    connected: string | null = null
  if (isNativeKind(x.kind)) {
    // Opening a document needs its content, so an offline mount is reported as unavailable.
    connected = await mounted.connect(m)
    if (version && version !== x.head) {
      const row = await db.revision.findUnique({
        where: { item_number: { item: x.id, number: version } },
      })
      const abs = row && (await versions.versionFile(connected, row))
      if (!abs) throw unavailable('This version wasn’t kept')
      ;({ body, unreadable } = await readBody(abs))
    } else ({ x, body, unreadable } = await liveBody(m, connected, x))
  } else connected = await mounted.connect(m).catch(() => null)
  const drafts: DraftInfo[] = liveDrafts(await db.draft.findMany({ where: { item: x.id, user } })).map(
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
    await db.comment.findMany({ where: { item: x.id }, orderBy: { created: 'asc' } })
  ).map(toCommentInfo)
  return {
    x,
    caps,
    chain,
    detail: {
      revisions: await history(x, connected),
      head: x.head,
      body,
      unreadable,
      drafts,
      draft: drafts[0],
      comments,
      grants: [],
      // Live editing isn't available for mounted files: they save versions to the host.
      format: isNativeKind(x.kind)
        ? { ...formatInfo(editorFlags()[x.kind], bodyFormat(body, x.kind)), collab: false }
        : undefined,
      caps,
      live: false,
      members: await people(db, chain, me.admin),
      deleteVersions: caps.level >= 3,
    },
  }
}

// Commands ------------------------------------------------------------------------------------------

/** Item operations that edit a mounted file or its versions. Access was checked for viewing. */
export async function edit(me: User, command: EditCommand, x: Item, m: Mount) {
  const b = { ...command, session: command.session ?? LEGACY_SESSION }
  const user = me.id
  const { caps } = await capable(db, user, x.id)
  const needEdit = () => {
    if (!caps.edit)
      throw forbidden(
        m.writable ? 'You can view this file but not edit it' : 'This mounted folder is read-only',
      )
  }
  switch (b.op) {
    case 'draft': {
      needEdit()
      const kind = nativeOf(x)
      check(b.base >= 0 && b.base <= x.head, 'Unknown base version', 400, 'invalid')
      const key = { item_user_session: { item: x.id, user, session: b.session } }
      const stored = await db.draft.findUnique({ where: key })
      const d = acceptDraft(stored, { sequence: b.sequence, body: b.value, base: b.base })
      if (d.action === 'duplicate' && stored)
        return { session: b.session, sequence: d.sequence, updated: stored.updated.toISOString() }
      // Drafts never touch the host, so they keep working while a mount is offline.
      const checked = checkBody(b.value, kind, { writer: b.writer, head: 0, flags: editorFlags() })
      const data = { base: b.base, body: b.value, sequence: d.sequence, format: checked.version }
      const row = await write((tx) =>
        tx.draft.upsert({
          where: key,
          create: { item: x.id, user, session: b.session, ...data, device: b.device ?? '' },
          update: { ...data, ...(b.device !== undefined && { device: b.device }) },
        }),
      )
      return { session: b.session, sequence: row.sequence, updated: row.updated.toISOString() }
    }
    case 'discardDraft': {
      const key = { item_user_session: { item: x.id, user, session: b.session } }
      return write(async (tx) => {
        const stored = await tx.draft.findUnique({ where: key })
        if (stored && !isTombstone(stored))
          await tx.draft.update({ where: key, data: { body: TOMBSTONE } })
        return { session: b.session, discarded: !!stored && !isTombstone(stored) }
      })
    }
    case 'save':
      return save(me, b, x, m, caps)
    case 'label': {
      needEdit()
      const label = b.value.trim().slice(0, 120)
      const row = await db.revision.findUnique({
        where: { item_number: { item: x.id, number: b.base } },
      })
      check(row || b.base === x.head, 'Version unavailable', 404, 'unavailable')
      await write(async (tx) => {
        // The current version gets a row the first time it is named.
        if (row)
          await tx.revision.update({
            where: { item_number: { item: x.id, number: b.base } },
            data: { label: label || null },
          })
        else
          await tx.revision.create({
            data: {
              item: x.id,
              number: x.head,
              mount: m.id,
              size: x.size,
              author: '',
              created: x.updated,
              label: label || null,
            },
          })
      })
      return { number: b.base, label: label || null }
    }
    case 'restoreVersion': {
      needEdit()
      check(m.writable, 'This mounted folder is read-only', 409)
      check(b.head !== undefined, 'Reload version history and try again', 400, 'invalid')
      if (b.head !== x.head) throw staleHead(x.head, b.head)
      check(b.base !== x.head, 'This is already the current version', 400)
      const base = await mounted.connect(m)
      await versions.assertUnchanged(m, base, x)
      const row = await db.revision.findUnique({
        where: { item_number: { item: x.id, number: b.base } },
      })
      const abs = row && (await versions.versionFile(base, row))
      if (!row || !abs) throw unavailable('This version wasn’t kept')
      let staged
      let format = row.format
      if (isNativeKind(x.kind)) {
        // Restoring an older-format snapshot must not move the file back to that format.
        const read = await readBody(abs)
        const current = await liveBody(m, base, x)
        const upgraded =
          read.body &&
          upgradeForRestore(
            { number: row.number, body: read.body, format: bodyFormat(read.body, x.kind) },
            x.kind,
            x.id,
            bodyFormat(current.body, x.kind),
          )
        if (upgraded) {
          staged = await versions.stage(base, upgraded.body)
          format = upgraded.format
        }
      }
      staged ??= await versions.stageCopy(base, abs)
      const r = await versions.replace(user, m, base, x, {
        kind: 'restore-version',
        staged,
        head: x.head,
        revision: { format },
        action: 'restoreVersion',
      })
      return { ...r.item, size: Number(r.item.size), revision: r.item.head, kept: r.kept }
    }
    case 'deleteVersion': {
      check(caps.level >= 3, 'Only administrators can delete individual versions', 403)
      const base = await mounted.connect(m)
      return versions.removeVersion(user, m, x, base, b.base)
    }
  }
  throw new Fault('Unknown operation')
}

/**
 * Save version: checks the base and that the host file is still the one that was opened, then
 * stages the new body and replaces the live file, keeping the replaced content as a version.
 */
async function save(
  me: User,
  b: EditCommand & { session: string },
  x: Item,
  m: Mount,
  caps: Capabilities,
) {
  const user = me.id
  if (!caps.edit)
    throw forbidden(
      m.writable ? 'You can view this file but not edit it' : 'This mounted folder is read-only',
    )
  const kind = nativeOf(x)
  const answer = async (revision: number, format?: number) => {
    await write((tx) => clearSavedDraft(tx, x.id, user, b, revision, format))
    const saved = await db.item.findUniqueOrThrow({ where: { id: x.id } })
    return {
      ...saved,
      size: Number(saved.size),
      revision,
      session: b.session,
      sequence: b.sequence ?? null,
    }
  }
  // A retried save is answered from the version it created.
  const existing = b.request
    ? await db.revision.findUnique({ where: { item_request: { item: x.id, request: b.request } } })
    : null
  if (existing) {
    if (existing.digest && existing.digest !== sha256(b.value))
      throw conflict('This save request was already used for different content', {
        revision: existing.number,
      })
    return answer(existing.number, existing.format ?? undefined)
  }
  if (b.base !== x.head) throw staleHead(x.head, b.base)
  check(m.writable, 'This mounted folder is read-only', 409)
  const checked = checkBody(b.value, kind, { writer: b.writer, head: 0, flags: editorFlags() })
  const base = await mounted.connect(m)
  const state = await versions.live(base, x)
  if (!state.same) {
    await versions.noteHostChange(m, base, x, state.st)
    const now = await db.item.findUnique({ where: { id: x.id } })
    const entry = await db.mountedEntry.findUnique({ where: { item: x.id } })
    throw hostChanged(now?.head ?? x.head, !entry || !!entry.missing)
  }
  // Never write content older than what is on the host.
  const current = await readBody(state.loc.abs)
  const head = bodyFormat(current.body, kind)
  if (checked.version < head)
    throw invalid(['This file was saved by a newer editor'], 'Reload to keep editing')
  // Protected sheet ranges bind Editors; administrators manage them, like an owner in My Drive.
  if (kind === 'sheet' && caps.level < 3 && current.body)
    authorizeChange({
      kind,
      item: x.id,
      user,
      caps: { ...caps, owner: false },
      baseBody: current.body,
      baseNumber: x.head,
      nextBody: b.value,
    })
  const staged = await versions.stage(base, b.value)
  check(staged.size === utf8(b.value), 'The host filesystem didn’t store the whole file', 500)
  const r = await versions.replace(user, m, base, x, {
    kind: 'save',
    staged,
    head: x.head,
    revision: {
      format: checked.version,
      request: b.request ?? null,
      label: b.label ?? null,
      digest: staged.digest,
    },
    action: 'save',
  })
  const result = await answer(r.item.head, checked.version)
  return { ...result, kept: r.kept }
}
