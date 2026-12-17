// Requests for cross-storage copy and move. Everything that can be checked up front is checked
// here, under the caller's current access, before a Transfer is queued for the worker:
// destination permissions, read-only and offline mounts, cycles, unsupported item kinds and
// same-storage requests that have their own operations.
import { z } from 'zod'
import type { Item, User } from '@prisma/client'
import { db, write, type Tx } from '../../database/src/client'
import type { TransferInfo } from '../../contracts/src/client'
import { event, need, path } from './access'
import { stamp } from './attribution'
import { check, Fault, isNativeKind } from './policy'

export const transferOps = new Set(['copyTo', 'moveTo', 'transfers', 'transferCancel'])
const NATIVE = new Set(['repo'])
const start = z.object({
  ids: z.array(z.string().min(1).max(100)).min(1).max(200),
  parent: z.string().min(1).max(100).nullish(),
  value: z.enum(['keep', 'replace', 'skip']).default('keep'),
})

export function info(t: {
  id: string
  kind: string
  state: string
  files: number
  folders: number
  bytes: bigint
  doneFiles: number
  doneBytes: bigint
  skipped: number
  error: string | null
  destination: string | null
  created: Date
  updated: Date
}): TransferInfo {
  return {
    id: t.id,
    kind: t.kind as TransferInfo['kind'],
    state: t.state as TransferInfo['state'],
    files: t.files,
    folders: t.folders,
    bytes: Number(t.bytes),
    doneFiles: t.doneFiles,
    doneBytes: Number(t.doneBytes),
    skipped: t.skipped,
    error: t.error,
    destination: t.destination,
    created: t.created.toISOString(),
    updated: t.updated.toISOString(),
  }
}

export async function transferCommand(me: User, op: string, raw: Record<string, unknown>) {
  const user = me.id
  if (op === 'transfers') {
    const since = new Date(Date.now() - 86400000)
    const rows = await db.transfer.findMany({
      where: {
        actor: user,
        OR: [
          { state: { in: ['planning', 'copying', 'finishing', 'canceling'] } },
          { updated: { gt: since } },
        ],
      },
      orderBy: { created: 'desc' },
      take: 20,
    })
    return rows.map(info)
  }
  if (op === 'transferCancel') {
    const id = z.string().min(1).max(100).parse(raw.id)
    return write(async (tx) => {
      const t = await tx.transfer.findUnique({ where: { id } })
      check(t && t.actor === user, 'Transfer unavailable', 404)
      check(['planning', 'copying'].includes(t.state), 'This transfer can no longer be canceled', 409)
      return info(await tx.transfer.update({ where: { id }, data: { state: 'canceling' } }))
    })
  }
  const b = start.parse(raw)
  const kind = op === 'moveTo' ? 'move' : 'copy'
  const ids = [...new Set(b.ids)]
  // Destination: a folder the caller can add to, or their My Drive root.
  const target = b.parent ? await need(db, user, b.parent, 1) : null
  check(!target || (target.kind === 'folder' && !target.trashed), 'Choose a folder', 400)
  if (target?.mount) {
    const m = await db.mount.findUniqueOrThrow({ where: { id: target.mount } })
    check(m.writable, 'This mounted folder is read-only', 409)
    check(m.available, 'This mounted folder is unavailable. Try again later.', 503)
  }
  if (target)
    await need(db, user, target.id, 2).catch(() => {
      throw new Fault('You can’t add items to this folder', 403)
    })
  const chain = target ? await path(db, target.id) : []
  const sources: Item[] = []
  for (const id of ids) {
    const x = await db.item.findUnique({ where: { id } })
    check(x, 'Item unavailable', 404)
    // Moving needs the right to remove the original: Editor in a mount, owner in My Drive.
    await need(db, user, id, kind === 'move' ? (x.mount ? 2 : 3) : 1)
    check(!x.trashed, 'Item unavailable', 404)
    check(!target?.mount || !NATIVE.has(x.kind), 'Repositories can’t be stored in mounted folders', 400)
    check(
      x.kind === 'file' || x.kind === 'folder' || isNativeKind(x.kind),
      'Only files, folders, documents, spreadsheets and presentations can be copied here',
      400,
    )
    if (x.mount) {
      const m = await db.mount.findUniqueOrThrow({ where: { id: x.mount } })
      check(m.available, 'A mounted folder in this selection is unavailable. Try again later.', 503)
      const entry = await db.mountedEntry.findUnique({ where: { item: x.id } })
      check(entry?.repo !== 'bare', 'Clone repositories instead of copying them', 400)
      if (kind === 'move') {
        check(x.id !== m.item, 'Move the mount itself in Administration', 400)
        check(m.writable, 'Items in a read-only mounted folder can only be copied', 409)
      }
    }
    check(!chain.some((n) => n.id === id), 'A folder can’t be copied into itself', 400)
    sources.push(x)
  }
  const sameStorage = sources.every((x) => (x.mount ?? null) === (target?.mount ?? null))
  if (sameStorage && !target?.mount) throw new Fault('Use Move or Duplicate within My Drive', 400)
  if (sameStorage && kind === 'move')
    throw new Fault('Use Move to move items within a mounted folder', 400)
  const created = await write(async (tx) => {
    const t = await tx.transfer.create({
      data: stamp({
        actor: user,
        kind,
        sources: ids,
        destination: target?.id ?? null,
        conflict: b.value,
      }),
    })
    let files = 0,
      folders = 0,
      bytes = 0n
    for (const [seq, x] of sources.entries()) {
      const m = x.mount ? await tx.mount.findUniqueOrThrow({ where: { id: x.mount } }) : null
      const rel = m ? await relative(tx, x.id, m.item) : null
      const entry = m ? await tx.mountedEntry.findUnique({ where: { item: x.id } }) : null
      await tx.transferEntry.create({
        data: {
          transfer: t.id,
          seq,
          kind: x.kind,
          name: x.name,
          item: x.id,
          mount: m?.id ?? null,
          path: rel,
          device: entry?.device ?? null,
          inode: entry?.inode ?? null,
          size: x.kind === 'folder' ? 0n : x.size,
        },
      })
      if (x.kind === 'folder') folders++
      else {
        files++
        bytes += x.size
      }
      await event(tx, user, 'transfer', x.id, x.mount ?? undefined)
    }
    await tx.job.create({ data: { type: 'transfer', key: t.id } })
    return tx.transfer.update({ where: { id: t.id }, data: { files, folders, bytes } })
  })
  return info(created)
}
/** Path of a mounted item relative to its mount directory, from its chain of names. */
async function relative(tx: Tx, id: string, root: string) {
  const names: string[] = []
  for (const n of await path(tx, id)) {
    if (n.id === root) break
    names.unshift(n.name)
  }
  return names.join('/')
}
