// Resumable uploads into mounted folders. Chunks are staged in .devdrive/uploads on the same
// filesystem, verified, then placed with a no-replace link or checked rename. A new version of an
// existing file keeps the replaced content as a version (versions.ts). Replacing a different file
// on a name conflict moves that file to trash first, so it stays recoverable.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { Upload } from '@prisma/client'
import { db, write } from '../../database/src/client'
import { need } from '../../domain/src/access'
import { stamp } from '../../domain/src/attribution'
import { check, fresh, mountOwner, nextOffset } from '../../domain/src/policy'
import { fs, fsFault } from './fs'
import {
  connect,
  exists,
  freeName,
  index,
  locate,
  mountOf,
  place,
  queueIndex,
  refreshEntry,
  reconcile,
  safe,
} from './mounted'
import { conflictMode, joinRel, RESERVED, segment } from './paths'
import { record, settle } from './operations'
import { trash } from './trash'
import { replace } from './versions'

/** Where an upload into a mounted folder is staged before it's placed. */
export const staging = (base: string, id: string) => {
  check(/^[a-f0-9-]{36}$/.test(id), 'Invalid upload', 400)
  return join(base, RESERVED, 'uploads', id + '.part')
}
export const uploadMount = (u: { owner: string }) =>
  u.owner.startsWith('mount:') ? u.owner.slice('mount:'.length) : null

export async function begin(
  user: string,
  b: { parent?: string | null; id?: string; base: number; name: string; size: number },
) {
  const target = b.id ?? b.parent
  check(target, 'Choose a folder', 400)
  const anchor = await need(db, user, target, 2)
  const m = await mountOf(db, anchor)
  const base = await connect(m)
  const { free } = await fs()
    .statfs(base)
    .catch(() => ({ free: Infinity }))
  check(b.size <= free, 'Not enough free space in this folder', 507)
  return write(async (tx) => {
    const node = b.id ? await need(tx, user, b.id, 2) : null
    if (node) {
      check(node.kind === 'file')
      fresh(b.base, node.head)
    }
    const parent = node ? node.parent : b.parent || null
    const folder = !node && parent ? await need(tx, user, parent, 2) : null
    check(!folder || folder.kind === 'folder')
    return tx.upload.create({
      data: {
        user,
        owner: mountOwner(m.id),
        parent,
        item: node?.id,
        name: segment(node?.name ?? b.name),
        size: b.size,
        base: b.base,
      },
    })
  })
}
export async function transfer(
  upload: Upload,
  verb: string,
  start: number,
  data: Buffer | null,
  r: Request,
) {
  const where = { id: upload.id, user: upload.user }
  if (verb === 'GET' || upload.result) return upload
  const m = await db.mount.findUnique({ where: { id: uploadMount(upload)! } })
  if (verb === 'DELETE') {
    await write(async (tx) => {
      await tx.upload.deleteMany({ where: { ...where, result: null } })
    })
    if (m?.available) {
      const base = await connect(m).catch(() => null)
      if (base)
        await fs()
          .unlink(staging(base, upload.id))
          .catch(() => {})
    }
    return { ok: true }
  }
  check(m, 'Item unavailable', 404)
  // Recheck access on every chunk so revocation stops an upload in progress.
  await need(db, upload.user, upload.item ?? upload.parent!, 2)
  const base = await connect(m)
  const temp = staging(base, upload.id)
  if (data) {
    await fs()
      .mkdir(join(base, RESERVED, 'uploads'), true)
      .catch((e) => fsFault(e))
    return write(async (tx) => {
      const u = await tx.upload.findFirst({ where })
      check(u && !u.result)
      const offset = nextOffset(Number(u.offset), start, data.length, Number(u.size))
      await fs()
        .writeAt(temp, data, start)
        .catch((e) => fsFault(e))
      return tx.upload.update({ where: { id: upload.id }, data: { offset } })
    })
  }
  check(verb === 'POST' && upload.size === upload.offset, 'Incomplete upload', 409)
  if (!upload.size) {
    await fs()
      .mkdir(join(base, RESERVED, 'uploads'), true)
      .catch((e) => fsFault(e))
    await fs()
      .writeAt(temp, Buffer.alloc(0), 0)
      .catch((e) => fsFault(e))
  }
  const hash = createHash('sha256')
  let length = 0n
  for await (const part of fs().read(temp)) {
    hash.update(part as Buffer)
    length += BigInt((part as Buffer).length)
  }
  const digest = hash.digest('hex'),
    expected = r.headers.get('x-sha256')
  check(length === upload.size && (!expected || expected === digest), 'Checksum mismatch', 400)
  return finish(upload, base, temp, conflictMode(new URL(r.url).searchParams.get('conflict')))
}
async function finish(
  upload: Upload,
  base: string,
  temp: string,
  conflict: ReturnType<typeof conflictMode>,
) {
  const user = upload.user
  const m = await db.mount.findUniqueOrThrow({ where: { id: uploadMount(upload)! } })
  const node = upload.item ? await need(db, user, upload.item, 2) : null
  if (node) fresh(upload.base, node.head)
  const folder = await need(db, user, node ? node.parent! : upload.parent!, 2)
  const dir = await locate(db, base, folder)
  check(!dir.trashed, 'Item unavailable', 404)
  await safe(base, dir.abs)
  if (node) {
    // Upload new version: the replaced content is kept as a version of this item (or goes to trash
    // when versions are off or full), and the item keeps its identity.
    const done = await replace(user, m, base, node, {
      kind: 'upload',
      staged: {
        abs: temp,
        rel: joinRel(RESERVED, 'uploads', upload.id + '.part'),
        size: Number(upload.size),
      },
      head: upload.base,
      action: 'upload',
      after: async (tx) => {
        const u = await tx.upload.findFirst({ where: { id: upload.id } })
        check(u && !u.result, 'Upload already finished', 409)
        await tx.upload.update({ where: { id: upload.id }, data: { result: node.id } })
      },
    })
    return db.upload.findUniqueOrThrow({ where: { id: upload.id } }).then((u) => ({
      ...u,
      kept: done.kept,
    }))
  }
  let name = upload.name,
    mode: number | undefined
  {
    const clash = await exists(join(dir.abs, name))
    if (clash && conflict === 'skip') {
      await fs()
        .unlink(temp)
        .catch(() => {})
      return write((tx) => tx.upload.update({ where: { id: upload.id }, data: { result: 'skipped' } }))
    }
    if (clash && conflict === 'replace') {
      const [existing] = await write((tx) => reconcile(tx, m, folder, [{ name, st: clash }], null, base))
      mode = clash.mode
      await trash(user, m, base, existing)
    } else if (clash) name = await freeName(dir.abs, name)
  }
  const op = await record({
    mount: m.id,
    kind: 'upload',
    actor: user,
    source: joinRel(RESERVED, 'uploads', upload.id + '.part'),
    target: joinRel(dir.rel, name),
  })
  try {
    name = await place(temp, dir.abs, name)
    await fs().chmod(join(dir.abs, name), mode ?? 0o644)
  } catch (e) {
    await settle(op.id, 'failed', String((e as Error).message))
    fsFault(e)
  }
  const st = (await exists(join(dir.abs, name)))!
  return write(async (tx) => {
    const u = await tx.upload.findFirst({ where: { id: upload.id } })
    check(u && !u.result, 'Upload already finished', 409)
    const item = await index(tx, m, folder.id, name, st)
    await settle(op.id, 'done', undefined, tx)
    await tx.change.create({
      data: stamp({ actor: user, action: 'upload', item: item.id, mount: m.id }),
    })
    await queueIndex(tx, [item])
    return tx.upload.update({ where: { id: upload.id }, data: { result: item.id } })
  })
}
/** Removes an abandoned staging file. Used by the worker after reservations expire. */
export async function discard(mount: string, upload: string) {
  const m = await db.mount.findUnique({ where: { id: mount } })
  if (!m || !m.available) return
  const base = await connect(m)
  await fs()
    .unlink(staging(base, upload))
    .catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
}
