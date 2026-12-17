// Recoverable trash for mounted folders. Entries move to .devdrive/trash/<entry>/<name> on the
// same filesystem, so trashing is a rename and the original is preserved if that fails.
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Item, Mount, MountTrashEntry } from '@prisma/client'
import { db, write, type Tx } from '../../database/src/client'
import { check, Fault } from '../../domain/src/policy'
import { stamp } from '../../domain/src/attribution'
import { fs, fsFault } from './fs'
import { exists, folders, freeName, locate, safe, trashDir } from './mounted'
import { joinRel, parentRel, RESERVED, segment } from './paths'
import { record, settle } from './operations'

const day = 86400000
/**
 * Moves an item to the mount's trash. With `detach`, the trashed content receives a new item
 * so the original item can keep its identity for replacement content (Replace on upload).
 */
export async function trash(actor: string, m: Mount, base: string, x: Item, detach = false) {
  check(x.id !== m.item, 'Change the mount itself in Administration', 400)
  const loc = await locate(db, base, x)
  check(!loc.trashed, 'Item unavailable', 404)
  await safe(base, loc.abs)
  const id = randomUUID(),
    dir = trashDir(base, id)
  const op = await record({
    mount: m.id,
    kind: 'trash',
    item: x.id,
    actor,
    source: loc.rel,
    target: joinRel(RESERVED, 'trash', id, x.name),
  })
  try {
    await fs().mkdir(join(base, RESERVED, 'trash'), true)
    await fs().mkdir(dir)
    await fs().rename(loc.abs, join(dir, segment(x.name)))
  } catch (e) {
    await fs()
      .rmdir(dir)
      .catch(() => {})
    await settle(op.id, 'failed', String((e as Error).message))
    try {
      fsFault(e)
    } catch (f) {
      throw new Fault(
        'Couldn’t move to trash. The original is unchanged. ' + (f as Error).message,
        (f as Fault).status,
      )
    }
  }
  return write((tx) => finishTrash(tx, actor, m, x, id, loc.rel, op.id, detach))
}
/** Records the trash metadata for a completed move. Also used by interrupted-operation recovery. */
export async function finishTrash(
  tx: Tx,
  actor: string,
  m: Mount,
  x: Item,
  entry: string,
  original: string,
  op: string,
  detach = false,
) {
  const when = new Date()
  let target = x
  if (detach) {
    target = await tx.item.create({
      data: {
        name: x.name,
        kind: x.kind,
        owner: x.owner,
        mount: m.id,
        parent: x.parent,
        size: x.size,
        head: x.head,
        updated: x.updated,
        trashed: when,
      },
    })
    const e = await tx.mountedEntry.findUnique({ where: { item: x.id } })
    if (e) await tx.mountedEntry.create({ data: { ...e, item: target.id } })
  } else target = await tx.item.update({ where: { id: x.id }, data: { trashed: when } })
  await tx.mountTrashEntry.create({
    data: {
      id: entry,
      mount: m.id,
      item: target.id,
      parent: x.parent,
      path: original,
      name: x.name,
      kind: x.kind,
      size: x.size,
      actor,
      deleted: when,
      expires: new Date(when.getTime() + m.retention * day),
    },
  })
  await settle(op, 'done', undefined, tx)
  // Public links end when a file goes to trash, as in My Drive.
  await tx.shareLink.deleteMany({ where: { item: x.id } })
  await tx.change.create({ data: stamp({ actor, action: 'trash', item: target.id, mount: m.id }) })
  await tx.job.upsert({
    where: { type_key: { type: 'mount-usage', key: m.id } },
    create: { type: 'mount-usage', key: m.id },
    update: {},
  })
  return target
}
/**
 * Restores a trashed entry to its original folder, recreating missing parents, or to an
 * explicitly chosen folder in the same mount. Name conflicts keep both by default.
 */
export async function restore(
  actor: string,
  m: Mount,
  base: string,
  x: Item,
  options: { destination?: Item; replace?: boolean } = {},
) {
  const entry = await db.mountTrashEntry.findUnique({ where: { item: x.id } })
  check(entry && x.trashed, 'This item is not in trash', 400)
  let folder = options.destination
  if (!folder && entry.parent) {
    const original = await db.item.findUnique({ where: { id: entry.parent } })
    const e = original && (await db.mountedEntry.findUnique({ where: { item: original.id } }))
    if (original && original.mount === m.id && e && !e.missing) {
      const loc = await locate(db, base, original).catch(() => null)
      if (loc && !loc.trashed && (await exists(loc.abs))?.kind === 'dir') folder = original
    }
  }
  folder ??= (await folders(m, base, parentRel(entry.path), true)) ?? undefined
  check(folder, 'The original folder can’t be recreated. Choose another destination.', 409)
  const to = await locate(db, base, folder)
  check(!to.trashed, 'Choose a folder that isn’t in trash', 409)
  await safe(base, to.abs)
  const from = join(trashDir(base, entry.id), segment(x.name))
  await safe(base, from)
  let name = x.name
  const clash = await exists(join(to.abs, name))
  if (clash && options.replace) {
    const current = await db.item.findFirst({ where: { parent: folder.id, name, trashed: null } })
    check(current, 'Refresh the folder before replacing this item', 409)
    await trash(actor, m, base, current)
  } else if (clash) name = await freeName(to.abs, name)
  const op = await record({
    mount: m.id,
    kind: 'restore',
    item: x.id,
    actor,
    source: joinRel(RESERVED, 'trash', entry.id, x.name),
    target: joinRel(to.rel, name),
  })
  try {
    if (await exists(join(to.abs, name))) throw Object.assign(new Error('exists'), { code: 'EEXIST' })
    await fs().rename(from, join(to.abs, name))
  } catch (e) {
    await settle(op.id, 'failed', String((e as Error).message))
    fsFault(e)
  }
  await fs()
    .rmdir(trashDir(base, entry.id))
    .catch(() => {})
  const destination = folder
  return write(async (tx) => {
    const restored = await tx.item.update({
      where: { id: x.id },
      data: { trashed: null, parent: destination.id, name },
    })
    await tx.mountTrashEntry.delete({ where: { id: entry.id } })
    await settle(op.id, 'done', undefined, tx)
    await tx.change.create({ data: stamp({ actor, action: 'restore', item: x.id, mount: m.id }) })
    return restored
  })
}
/** Permanently deletes a trash entry from the host and removes its metadata subtree. */
export async function purge(actor: string, m: Mount, base: string, entry: MountTrashEntry) {
  const dir = trashDir(base, entry.id)
  const op = await record({
    mount: m.id,
    kind: 'purge',
    item: entry.item,
    actor,
    source: joinRel(RESERVED, 'trash', entry.id),
  })
  try {
    if (await exists(dir)) {
      await safe(base, dir)
      await fs().rm(dir)
    }
  } catch (e) {
    await settle(op.id, 'failed', String((e as Error).message))
    fsFault(e)
  }
  const ids = await descendants(db, [entry.item])
  // Kept versions of everything deleted go with it.
  for (const id of ids)
    if (/^[a-f0-9-]{36}$/.test(id))
      await fs()
        .rm(join(base, RESERVED, 'versions', id))
        .catch(() => {})
  await write(async (tx) => {
    await forget(tx, [entry.item])
    await tx.mountTrashEntry.deleteMany({ where: { id: entry.id } })
    await settle(op.id, 'done', undefined, tx)
    await tx.change.create({ data: stamp({ actor, action: 'purge', item: entry.item, mount: m.id }) })
  })
}
/** Ids of items and all their descendants. */
export async function descendants(tx: Tx, roots: string[]) {
  const ids: string[] = []
  for (let frontier = roots; frontier.length;) {
    ids.push(...frontier)
    const next: string[] = []
    for (let i = 0; i < frontier.length; i += 1000)
      next.push(
        ...(await tx.item.findMany({ where: { parent: { in: frontier.slice(i, i + 1000) } } })).map(
          (x) => x.id,
        ),
      )
    frontier = next
  }
  return ids
}
/**
 * Removes metadata for items and all their descendants, including version rows (by cascade).
 * Never touches host files.
 */
export async function forget(tx: Tx, roots: string[]) {
  const ids = await descendants(tx, roots)
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = { in: ids.slice(i, i + 1000) }
    await tx.mountedEntry.deleteMany({ where: { item: chunk } })
    await tx.favorite.deleteMany({ where: { item: chunk } })
    await tx.draft.deleteMany({ where: { item: chunk } })
    await tx.comment.deleteMany({ where: { item: chunk } })
    // These rows have no foreign key to Item, so they are removed explicitly.
    await tx.notification.deleteMany({ where: { item: chunk } })
    await tx.preview.deleteMany({ where: { item: chunk } })
    await tx.shareLink.deleteMany({ where: { item: chunk } })
    await tx.item.deleteMany({ where: { id: chunk } })
  }
  return ids.length
}
