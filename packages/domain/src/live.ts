// Live editing rooms: opt-in per file, Save version checkpoints and restore generations.
//
// Turning live editing on seeds a room once from the current head (a v1 head is migrated in memory
// and validated). While live, the room is the one authoritative state: whole-body drafts and saves
// are refused, Save version creates a revision from the room at its durable sequence, and restoring a
// version starts a new room generation so updates made against the old content are rejected.
// Turning live editing off requires that the latest room state was saved as a version.
import type { User } from '@prisma/client'
import { z } from 'zod'
import type { Tx } from '../../database/src/client'
import { capable, event, quota } from './access'
import { Fault } from './policy'
import { conflict, forbidden, invalid, quotaExceeded, tooLarge, unavailable } from './errors'
import { editorFlags } from './formats'
import { isEditorKind, type EditorKind } from '../../editors/src/model/flags'
import { openBody } from '../../editors/src/schema'
import { inspect, utf8, BODY_LIMIT } from '../../editors/src/model/validate'
import type { NativeFile } from '../../editors/src/model/v2'
import { replay } from '../../editors/src/collab/rebase'
import { docSchema } from '../../editors/src/collab/text'
import type { UpdatePayload } from '../../editors/src/collab/transport'

/* ───────────────────────── Signals to the room server ───────────────────────── */

/**
 * Notifications from domain transactions to in-memory rooms (registered by apps/collab). Handlers wait
 * for the metadata lock before acting, so calling them inside a write() transaction is safe.
 */
export type RoomSignals = {
  /** Live editing toggled, restored or otherwise changed in storage: reload the room. */
  reload: (item: string) => void
  /** Permissions changed for this item (or anything, when omitted): recheck subscribers now. */
  revoke: (item?: string) => void
  /** Review threads changed. */
  review: (item: string) => void
  /** A version was saved from the room. */
  checkpoint: (item: string, head: number, seq: number) => void
}
const noop: RoomSignals = { reload() {}, revoke() {}, review() {}, checkpoint() {} }
const KEY = Symbol.for('devdrive.roomSignals')
type Holder = { [KEY]?: RoomSignals }

export function registerRoomSignals(s: RoomSignals | null) {
  ;(globalThis as Holder)[KEY] = s ?? undefined
}
export const roomSignals = (): RoomSignals => (globalThis as Holder)[KEY] ?? noop

/* ───────────────────────── Pure helpers ───────────────────────── */

/** The native body a room starts from: the head migrated to v2 and validated. Throws a Fault. */
export function seedBody(
  body: string | null | undefined,
  kind: EditorKind,
  ctx: { file: string; revision: number },
) {
  const opened = openBody(body, kind, ctx)
  if (opened.status === 'future')
    throw invalid(
      ['Format version ' + opened.version + ' needs a newer server'],
      'Cannot start live editing',
    )
  if (opened.status === 'invalid') throw invalid(opened.issues, 'Cannot start live editing')
  return checkedBody(opened.file, kind)
}

/** Serialize and validate a native file for storage. Throws a Fault. */
export function checkedBody(file: NativeFile, kind: EditorKind) {
  const body = JSON.stringify(file)
  const bytes = utf8(body)
  if (bytes > BODY_LIMIT) throw tooLarge(bytes, BODY_LIMIT)
  const r = inspect(body, kind)
  if (r.status !== 'ok' || r.version !== 2)
    throw invalid(
      r.status === 'invalid' ? r.issues : ['Unsupported format'],
      'Live content failed validation',
    )
  return { body, bytes, file }
}

export type StoredRoom = { generation: number; seq: number; snapshot: string; snapshotSeq: number }

/** Materialize a room at its durable sequence from its snapshot and stored updates. Throws a Fault. */
export function materializeRoom(
  room: StoredRoom,
  kind: EditorKind,
  updates: readonly { seq: number; ops: string }[],
  schema = docSchema(),
) {
  const opened = inspect(room.snapshot, kind)
  if (opened.status !== 'ok' || opened.version !== 2) throw invalid(['Room snapshot cannot be read'])
  const list = updates.map((u) => ({ seq: u.seq, payload: JSON.parse(u.ops) as UpdatePayload }))
  if (
    list.some((u, i) => u.seq !== room.snapshotSeq + 1 + i) ||
    (list.at(-1)?.seq ?? room.snapshotSeq) !== room.seq
  )
    throw unavailable('Live updates are incomplete. Try again.')
  let file: NativeFile
  try {
    file = replay(opened.file, list, schema, room.snapshotSeq)
  } catch (e) {
    throw invalid([(e as Error).message], 'Live content cannot be replayed')
  }
  return checkedBody(file, kind)
}

/* ───────────────────────── Commands ───────────────────────── */

/** Operations handled by liveCommand instead of the generic item switch. */
export const liveOps = new Set<string>(['live', 'checkpoint', 'liveRestore', 'liveState'])

const ids = z.object({ id: z.string().min(1).max(100) })
const toggle = ids.extend({ edit: z.boolean() })
const label = ids.extend({ label: z.string().trim().max(200).optional() })
const restoreSpec = ids.extend({ base: z.int().min(1) })

export type LiveState = {
  live: boolean
  generation?: number
  seq?: number
  checkpoint?: number
  base?: number
}

async function editable(tx: Tx, me: User, id: string) {
  const { item, caps } = await capable(tx, me.id, id)
  if (!caps.edit) throw forbidden('You can view this file but not edit it')
  if (!isEditorKind(item.kind))
    throw invalid(['Live editing is only for documents, spreadsheets and presentations'])
  // Mounted files save versions to the host; a live room would bypass host-change checks.
  if (item.mount) throw conflict('Live editing isn’t available for files in mounted folders')
  return { item, kind: item.kind as EditorKind }
}

async function room(tx: Tx, item: string) {
  const r = await tx.editorRoom.findUnique({ where: { item } })
  if (!r) throw conflict('Live editing is not on for this file')
  return r
}

/** Save the room's durable state as a new head revision. */
async function saveRoom(
  tx: Tx,
  me: User,
  x: { id: string; owner: string; head: number },
  kind: EditorKind,
  r: { generation: number; seq: number; snapshot: string; snapshotSeq: number; checkpoint: number },
  text: string | undefined,
) {
  const updates = await tx.editorUpdate.findMany({
    where: { item: x.id, generation: r.generation, seq: { gt: r.snapshotSeq, lte: r.seq } },
    orderBy: { seq: 'asc' },
    select: { seq: true, ops: true },
  })
  const { body, bytes } = materializeRoom(r, kind, updates)
  if (!(await quota(tx, x.owner, BigInt(bytes))).allowed) throw quotaExceeded()
  const number = x.head + 1
  await tx.revision.create({
    data: {
      item: x.id,
      number,
      author: me.id,
      size: BigInt(bytes),
      body,
      label: text || null,
      format: 2,
    },
  })
  await tx.job.upsert({
    where: { type_key: { type: 'index', key: x.id + ':' + number } },
    create: { type: 'index', key: x.id + ':' + number },
    update: {},
  })
  await tx.item.update({ where: { id: x.id }, data: { head: number, size: BigInt(bytes) } })
  await tx.editorRoom.update({ where: { item: x.id }, data: { checkpoint: r.seq } })
  return number
}

export async function liveCommand(
  tx: Tx,
  me: User,
  op: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  switch (op) {
    case 'liveState': {
      const { id } = ids.parse(body)
      const { item } = await capable(tx, me.id, id)
      const r = item.live ? await tx.editorRoom.findUnique({ where: { item: id } }) : null
      return {
        live: item.live,
        ...(r && { generation: r.generation, seq: r.seq, checkpoint: r.checkpoint, base: r.base }),
      } satisfies LiveState
    }
    case 'live': {
      const { id, edit } = toggle.parse(body)
      const { item: x, kind } = await editable(tx, me, id)
      if (edit) {
        if (x.live) {
          const r = await room(tx, id)
          return {
            live: true,
            generation: r.generation,
            seq: r.seq,
            checkpoint: r.checkpoint,
            base: r.base,
          }
        }
        if (!editorFlags()[kind].collab)
          throw new Fault('Live editing is not enabled for this kind of file', 409, 'unavailable')
        const rev = x.head
          ? await tx.revision.findUnique({ where: { item_number: { item: id, number: x.head } } })
          : null
        if (rev && rev.body === null) throw invalid(['The current version is not a native file'])
        const { body: snapshot } = seedBody(rev?.body, kind, { file: id, revision: x.head })
        const prev = await tx.editorRoom.findUnique({ where: { item: id } })
        const generation = (prev?.generation ?? 0) + 1
        const data = { generation, seq: 0, base: x.head, snapshot, snapshotSeq: 0, checkpoint: 0 }
        await tx.editorRoom.upsert({ where: { item: id }, create: { item: id, ...data }, update: data })
        await tx.editorUpdate.deleteMany({ where: { item: id, generation: { lt: generation } } })
        await tx.item.update({ where: { id }, data: { live: true } })
        await event(tx, me.id, 'live', id)
        roomSignals().reload(id)
        return { live: true, generation, seq: 0, checkpoint: 0, base: x.head } satisfies LiveState
      }
      if (!x.live) return { live: false } satisfies LiveState
      const r = await tx.editorRoom.findUnique({ where: { item: id } })
      // Preserve a final checkpoint before the transition: nothing shared may exist only in the room.
      if (r && r.checkpoint < r.seq)
        throw conflict('Save a version before turning off live editing', {
          seq: r.seq,
          checkpoint: r.checkpoint,
        })
      await tx.item.update({ where: { id }, data: { live: false } })
      await tx.editorUpdate.deleteMany({ where: { item: id } })
      await tx.editorRoom.deleteMany({ where: { item: id } })
      await event(tx, me.id, 'unlive', id)
      roomSignals().reload(id)
      return { live: false } satisfies LiveState
    }
    case 'checkpoint': {
      const { id, label: text } = label.parse(body)
      const { item: x, kind } = await editable(tx, me, id)
      if (!x.live) throw conflict('Live editing is not on for this file')
      const r = await room(tx, id)
      // Nothing new since the last version: keep the head (a label still names it below).
      if (r.checkpoint === r.seq && x.head && !text)
        return { number: x.head, seq: r.seq, generation: r.generation }
      const number = await saveRoom(tx, me, x, kind, r, text)
      await event(tx, me.id, 'checkpoint', id)
      roomSignals().checkpoint(id, number, r.seq)
      return { number, seq: r.seq, generation: r.generation }
    }
    case 'liveRestore': {
      const { id, base } = restoreSpec.parse(body)
      const { item: x, kind } = await editable(tx, me, id)
      if (!x.live) throw conflict('Live editing is not on for this file')
      const r = await room(tx, id)
      const rev = await tx.revision.findUnique({ where: { item_number: { item: id, number: base } } })
      if (!rev) throw invalid(['No such version'], 'Cannot restore')
      // Keep the current shared state as a version before replacing it.
      let head = x.head
      if (r.checkpoint < r.seq)
        head = await saveRoom(tx, me, x, kind, r, 'Before restoring version ' + base)
      const seeded = seedBody(rev.body, kind, { file: id, revision: rev.number })
      if (!(await quota(tx, x.owner, BigInt(seeded.bytes))).allowed) throw quotaExceeded()
      const number = head + 1
      await tx.revision.create({
        data: {
          item: id,
          number,
          author: me.id,
          size: BigInt(seeded.bytes),
          body: seeded.body,
          label: 'Restored version ' + base,
          format: 2,
        },
      })
      await tx.job.upsert({
        where: { type_key: { type: 'index', key: id + ':' + number } },
        create: { type: 'index', key: id + ':' + number },
        update: {},
      })
      await tx.item.update({ where: { id }, data: { head: number, size: BigInt(seeded.bytes) } })
      const generation = r.generation + 1
      await tx.editorRoom.update({
        where: { item: id },
        data: { generation, seq: 0, base: number, snapshot: seeded.body, snapshotSeq: 0, checkpoint: 0 },
      })
      // Keep the previous generation's updates for recovery; drop older ones.
      await tx.editorUpdate.deleteMany({ where: { item: id, generation: { lt: r.generation } } })
      await event(tx, me.id, 'liveRestore', id)
      roomSignals().reload(id)
      return { number, generation, seq: 0 }
    }
    default:
      throw new Fault('Unknown operation ' + op)
  }
}
