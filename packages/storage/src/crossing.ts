// Cross-storage copy and move between My Drive and mounted folders, or between mounts. A transfer
// runs in the worker in bounded slices so other jobs keep running:
//
//   planning  → lists source folders into TransferEntry rows (parents before children)
//   copying   → copies each file through a staging file, verifies its SHA-256 against the
//               source, then places it without overwriting anything
//   finishing → for a move, sends the originals to trash, only after every copy is verified
//
// A failed or canceled transfer removes the copies it made. Items replaced at the destination
// stay in trash, so nothing is lost.
import { createHash } from 'node:crypto'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import type { Item, Mount, Transfer, TransferEntry } from '@prisma/client'
import { db, write, type Tx } from '../../database/src/client'
import { keyActsAs, keyOfVia } from '../../auth/src/keys'
import { event, holdsPublished, need, quota } from '../../domain/src/access'
import { actingVia, stamp } from '../../domain/src/attribution'
import {
  check,
  Fault,
  isNativeKind,
  mountedKind,
  nativeExtension,
  nativeName,
  name as validName,
} from '../../domain/src/policy'
import { BODY_LIMIT, inspect } from '../../editors/src/schema'
import { fs, fsFault } from './fs'
import { file } from './local'
import * as mounted from './mounted'
import { keepBoth, joinRel, RESERVED, segment, under } from './paths'
import * as bin from './trash'

/** Work per slice before yielding to other jobs. */
const BUDGET_MS = 15000
const BUDGET_ENTRIES = 200
const PLAN_FOLDERS = 25
const CHUNK = 4 * 1024 * 1024
/**
 * Kinds that can't be stored as host files: copies leave them out and moves are refused. Docs,
 * Sheets and Slides travel as native files.
 */
export const NATIVE = new Set(['repo', 'site'])
const active = ['planning', 'copying', 'finishing', 'canceling']
export const isActive = (state: string) => active.includes(state)

type Mounted = { m: Mount; base: string }
/** Connections are opened once per slice. */
class Mounts {
  private cache = new Map<string, Mounted>()
  async get(id: string): Promise<Mounted> {
    const hit = this.cache.get(id)
    if (hit) return hit
    const m = await db.mount.findUniqueOrThrow({ where: { id } })
    check(!m.disabled, 'A mounted folder in this transfer was disabled', 409)
    const value = { m, base: await mounted.connect(m) }
    this.cache.set(id, value)
    return value
  }
}

/** Runs one slice of a transfer. Returns true while more work remains. */
export async function runTransfer(id: string): Promise<boolean> {
  const t = await db.transfer.findUnique({ where: { id } })
  if (!t || !isActive(t.state)) return false
  // A transfer an agent started is recorded as made through that agent, like its other changes.
  return t.via ? actingVia(t.via, () => slice(t)) : slice(t)
}

async function slice(t: Transfer): Promise<boolean> {
  const mounts = new Mounts()
  try {
    if (t.state === 'canceling') {
      await rollback(t, mounts)
      await finish(t.id, 'canceled', null)
      return false
    }
    // Once every copy is verified, finishing only trashes originals and never rolls back.
    if (t.state === 'finishing') {
      await trashSources(t, mounts)
      return false
    }
    await authorize(t)
    if (t.state === 'planning') return await plan(t, mounts)
    if (t.state === 'copying') return await copySlice(t, mounts)
  } catch (e) {
    await rollback(t, mounts).catch(() => {})
    await finish(t.id, 'failed', describe(e))
  }
  return false
}
/** A user-safe reason for a failed transfer. Filesystem errors keep their plain meaning. */
function describe(e: unknown) {
  if (e instanceof Fault) return e.message
  if ((e as { code?: string })?.code)
    try {
      fsFault(e)
    } catch (f) {
      return (f as Error).message
    }
  return 'The transfer stopped unexpectedly. Nothing was moved.'
}
async function finish(id: string, state: string, error: string | null) {
  await write(async (tx) => {
    await tx.transfer.update({ where: { id }, data: { state, error: error?.slice(0, 500) ?? null } })
  })
}

/**
 * Current access is required for every slice, and so is a working key when one started the transfer, so
 * revoking either stops it.
 */
async function authorize(t: Transfer) {
  const user = t.actor
  const key = t.via && keyOfVia(t.via)
  if (key)
    check(await keyActsAs(key, user), 'The API key that started this transfer no longer works', 403)
  for (const source of t.sources) {
    const x = await db.item.findUnique({ where: { id: source } })
    check(x && !x.trashed, 'An item in this transfer was moved to trash', 409)
    await need(db, user, source, t.kind === 'move' ? (x.mount ? 2 : 3) : 1).catch(() => {
      throw new Fault('You no longer have access to an item in this transfer', 403)
    })
  }
  if (t.destination)
    await need(db, user, t.destination, 2).catch(() => {
      throw new Fault('You can no longer add items to the destination folder', 403)
    })
}

// Planning ------------------------------------------------------------------------------------

async function plan(t: Transfer, mounts: Mounts) {
  const folders = await db.transferEntry.findMany({
    where: { transfer: t.id, kind: 'folder', expanded: false, state: 'pending' },
    orderBy: { seq: 'asc' },
    take: PLAN_FOLDERS,
  })
  if (!folders.length) return startCopy(t, mounts)
  let seq =
    ((await db.transferEntry.findFirst({ where: { transfer: t.id }, orderBy: { seq: 'desc' } }))?.seq ??
      -1) + 1
  for (const f of folders) {
    const { children, git } = await childrenOf(f, mounts)
    // Git internals are never listed, so a copy takes a work tree's files without its history. A
    // move would trash the original, history included, so it is refused; a bare repository is
    // nothing but internals, so it is cloned instead.
    check(git !== 'bare', 'Clone repositories instead of copying them', 409)
    check(!git || t.kind === 'copy', GIT_MOVE, 409)
    await write(async (tx) => {
      let files = 0,
        dirs = 0,
        bytes = 0n,
        skipped = 0
      for (const c of children) {
        if (c.kind === 'native') {
          check(
            t.kind === 'copy',
            f.mount ? GIT_MOVE : 'Repositories and sites can’t be moved to mounted folders',
            409,
          )
          skipped++
          continue
        }
        await tx.transferEntry.create({ data: { transfer: t.id, seq: seq++, parent: f.seq, ...c } })
        if (c.kind === 'folder') dirs++
        else {
          files++
          bytes += c.size
        }
      }
      await tx.transferEntry.update({
        where: { transfer_seq: { transfer: t.id, seq: f.seq } },
        data: { expanded: true },
      })
      await tx.transfer.update({
        where: { id: t.id },
        data: {
          files: { increment: files },
          folders: { increment: dirs },
          bytes: { increment: bytes },
          skipped: { increment: skipped },
        },
      })
    })
  }
  return true
}
type Child = {
  kind: string
  name: string
  item?: string | null
  mount?: string | null
  path?: string | null
  device?: string | null
  inode?: string | null
  size: bigint
}
const GIT_MOVE = 'Git repositories can’t be moved to other storage. Copy them, or clone them instead.'
/**
 * A folder's children, and for a mounted folder what Git content it holds itself: 'bare', 'work'
 * for a `.git` of any kind, or null.
 */
async function childrenOf(
  f: TransferEntry,
  mounts: Mounts,
): Promise<{ children: Child[]; git: 'bare' | 'work' | null }> {
  if (f.mount) {
    const { m, base } = await mounts.get(f.mount)
    const abs = under(base, f.path || '')
    await mounted.safe(base, abs)
    const dir = await mounted.read(m, abs)
    const seen = await mounted.inspect(abs, dir.names)
    const out: Child[] = []
    for (const { name, st } of seen)
      out.push({
        // Bare repositories are Git internals: skipped by copies and refused by moves, like repositories.
        kind:
          st.kind === 'dir' && (await mounted.bare(join(abs, name)))
            ? 'native'
            : mountedKind(name, st.kind === 'dir'),
        name,
        mount: m.id,
        path: joinRel(f.path || '', name),
        device: st.dev,
        inode: st.ino,
        size: BigInt(st.kind === 'file' ? st.size : 0),
      })
    return { children: out, git: dir.repo === 'bare' ? 'bare' : dir.git ? 'work' : null }
  }
  const rows = await db.item.findMany({ where: { parent: f.item!, trashed: null } })
  const children = rows.flatMap((x): Child[] =>
    NATIVE.has(x.kind)
      ? [{ kind: 'native', name: x.name, size: 0n }]
      : x.kind === 'folder'
        ? [{ kind: 'folder', name: x.name, item: x.id, size: 0n }]
        : isNativeKind(x.kind)
          ? [{ kind: x.kind, name: x.name, item: x.id, size: x.size }]
          : x.head > 0
            ? [{ kind: 'file', name: x.name, item: x.id, size: x.size }]
            : [],
  )
  return { children, git: null }
}
/** Checks room at the destination once the whole tree is known, then starts copying. */
async function startCopy(t: Transfer, mounts: Mounts) {
  const fresh = await db.transfer.findUniqueOrThrow({ where: { id: t.id } })
  const target = t.destination ? await db.item.findUniqueOrThrow({ where: { id: t.destination } }) : null
  if (target?.mount) {
    const { base } = await mounts.get(target.mount)
    const space = await fs()
      .statfs(base)
      .catch(() => null)
    check(!space || space.free >= Number(fresh.bytes), 'Not enough free space in the destination', 507)
  } else {
    const owner = target?.owner ?? t.actor
    check(
      (await quota(db, owner, fresh.bytes)).allowed,
      'Not enough storage quota for this transfer',
      409,
    )
  }
  await write((tx) => tx.transfer.update({ where: { id: t.id }, data: { state: 'copying' } }))
  return true
}

// Copying -------------------------------------------------------------------------------------

async function copySlice(t: Transfer, mounts: Mounts) {
  const started = Date.now()
  for (let n = 0; n < BUDGET_ENTRIES && Date.now() - started < BUDGET_MS; n++) {
    // Cancellation is checked between entries.
    const now = await db.transfer.findUniqueOrThrow({ where: { id: t.id } })
    if (now.state !== 'copying') return true
    const e = await db.transferEntry.findFirst({
      where: { transfer: t.id, state: 'pending' },
      orderBy: { seq: 'asc' },
    })
    if (!e) {
      await write((tx) =>
        tx.transfer.update({
          where: { id: t.id },
          data: { state: t.kind === 'move' ? 'finishing' : 'done' },
        }),
      )
      return t.kind === 'move'
    }
    await copyEntry(t, e, mounts)
  }
  return true
}
type Place = { item: Item | null; mount: Mounted | null }
async function destinationOf(t: Transfer, e: TransferEntry, mounts: Mounts): Promise<Place | null> {
  let id = t.destination
  if (e.parent !== null) {
    const parent = await db.transferEntry.findUniqueOrThrow({
      where: { transfer_seq: { transfer: t.id, seq: e.parent } },
    })
    if (parent.state === 'skipped') return null
    id = parent.result
    check(id, 'Destination folder missing', 409)
  }
  if (!id) return { item: null, mount: null }
  const item = await db.item.findUniqueOrThrow({ where: { id } })
  return { item, mount: item.mount ? await mounts.get(item.mount) : null }
}
async function skip(t: Transfer, e: TransferEntry) {
  await write(async (tx) => {
    await tx.transferEntry.update({
      where: { transfer_seq: { transfer: t.id, seq: e.seq } },
      data: { state: 'skipped' },
    })
    await tx.transfer.update({ where: { id: t.id }, data: { skipped: { increment: 1 } } })
  })
}
async function copyEntry(t: Transfer, e: TransferEntry, mounts: Mounts) {
  const to = await destinationOf(t, e, mounts)
  if (!to) return skip(t, e)
  // Docs, Sheets and Slides are .devdoc, .devsheet and .devslides files on the host.
  let name = segment(isNativeKind(e.kind) ? hostName(e.name, e.kind, !!to.mount) : e.name)
  // Top-level conflicts follow the chosen policy; nested entries go into new folders.
  if (e.parent === null) {
    const clash = await existing(t, to, name)
    if (clash.taken && t.conflict === 'skip') return skip(t, e)
    // An entry DevDrive doesn't list (for example a hidden file) is kept; the copy gets a new name.
    if (clash.item && t.conflict === 'replace') await replace(t, to, clash.item)
  }
  name = await freeName(t, to, name)
  const owner = to.item?.owner ?? t.actor
  if (e.kind === 'folder') {
    let created: Item
    if (to.mount) {
      created = await mounted.mkdir(t.actor, to.mount.m, to.mount.base, to.item!, name)
    } else {
      created = await write(async (tx) => {
        const x = await tx.item.create({
          data: { kind: 'folder', owner, parent: to.item?.id ?? null, name: validName(name) },
        })
        await event(tx, t.actor, 'transfer', x.id)
        return x
      })
    }
    await done(t, e, created.id, 0n)
    return
  }
  // An interrupted attempt at this entry may have left a staging file or an unrecorded blob.
  if (e.staging) await discard(t, e, mounts)
  const source = await openSource(e, mounts)
  // The staging id is recorded before any bytes are written. In My Drive it also names the blob.
  const id = randomUUID()
  await db.transferEntry.update({
    where: { transfer_seq: { transfer: t.id, seq: e.seq } },
    data: { staging: (to.mount?.m.id ?? '') + ':' + id },
  })
  const staging = to.mount ? join(to.mount.base, RESERVED, 'uploads', id + '.part') : file(id + '.part')
  let recorded = false
  try {
    if (to.mount) await fs().mkdir(dirname(staging), true)
    const digest = await stream(source.read(), staging)
    check(
      digest === (await hashOf(staging)) && (!source.digest || source.digest === digest),
      'Verification failed for “' + e.name + '”. Nothing was moved.',
      409,
    )
    await source.verify()
    const size = BigInt(source.size)
    if (to.mount) {
      const dir = (await mounted.locate(db, to.mount.base, to.item!)).abs
      const placed = await mounted.place(staging, dir, name)
      await fs()
        .chmod(join(dir, placed), source.mode ?? 0o644)
        .catch(() => {})
      const st = (await mounted.exists(join(dir, placed)))!
      const m = to.mount.m
      await write(async (tx) => {
        const x = await mounted.index(tx, m, to.item!.id, placed, st)
        await tx.change.create({
          data: stamp({ actor: t.actor, action: 'transfer', item: x.id, mount: m.id }),
        })
        await mounted.queueIndex(tx, [x])
        await record(tx, t, e, x.id, size)
      })
      recorded = true
    } else if (isNativeKind(e.kind)) {
      // A native file from a mount becomes a My Drive document with that body as version 1.
      const body = await nativeBody(staging, e.name)
      await write(async (tx) => {
        check((await quota(tx, owner, size)).allowed, 'Storage quota exceeded', 409, 'quota')
        const x = await tx.item.create({
          data: {
            kind: e.kind,
            owner,
            parent: to.item?.id ?? null,
            name: validName(name),
            head: body.text ? 1 : 0,
            size: body.text ? size : 0n,
          },
        })
        if (body.text) {
          await tx.revision.create({
            data: {
              item: x.id,
              number: 1,
              author: t.actor,
              size,
              body: body.text,
              format: body.format,
            },
          })
          await tx.job.create({ data: { type: 'index', key: x.id + ':1' } })
        }
        await event(tx, t.actor, 'transfer', x.id)
        await record(tx, t, e, x.id, size)
      })
      recorded = true
    } else {
      const key = id
      await fs().link(staging, file(key))
      await fs()
        .unlink(staging)
        .catch(() => {})
      await write(async (tx) => {
        check((await quota(tx, owner, size)).allowed, 'Storage quota exceeded', 409, 'quota')
        const x = await tx.item.create({
          data: {
            kind: 'file',
            owner,
            parent: to.item?.id ?? null,
            name: validName(name),
            head: 1,
            size,
          },
        })
        await tx.revision.create({
          data: { item: x.id, number: 1, author: t.actor, size, key, digest },
        })
        await tx.job.create({ data: { type: 'index', key: x.id + ':1' } })
        await event(tx, t.actor, 'transfer', x.id)
        await record(tx, t, e, x.id, size)
      })
      recorded = true
    }
  } finally {
    await fs()
      .unlink(staging)
      .catch(() => {})
    // A blob that never became a revision (for example over quota) is removed with its staging.
    if (!to.mount && !recorded)
      await fs()
        .unlink(file(id))
        .catch(() => {})
  }
}
/** Removes what an interrupted copy of this entry left behind and clears its staging record. */
async function discard(t: Transfer, e: TransferEntry, mounts: Mounts) {
  if (!e.staging || e.state === 'done') return
  const [mount, id] = e.staging.split(':')
  if (!/^[a-f0-9-]{36}$/.test(id ?? '')) return
  try {
    if (mount) {
      const { base } = await mounts.get(mount)
      await fs()
        .unlink(join(base, RESERVED, 'uploads', id + '.part'))
        .catch(() => {})
    } else
      for (const key of [id + '.part', id])
        await fs()
          .unlink(file(key))
          .catch(() => {})
  } catch {
    // An unreachable mount keeps its staging file; stale uploads are cleared by the operator.
    return
  }
  await db.transferEntry.update({
    where: { transfer_seq: { transfer: t.id, seq: e.seq } },
    data: { staging: null },
  })
  e.staging = null
}
async function record(tx: Tx, t: Transfer, e: TransferEntry, result: string, size: bigint) {
  await tx.transferEntry.update({
    where: { transfer_seq: { transfer: t.id, seq: e.seq } },
    data: { state: 'done', result, staging: null },
  })
  await tx.transfer.update({
    where: { id: t.id },
    data: { doneFiles: { increment: 1 }, doneBytes: { increment: size } },
  })
}
async function done(t: Transfer, e: TransferEntry, result: string, size: bigint) {
  await write(async (tx) => {
    await tx.transferEntry.update({
      where: { transfer_seq: { transfer: t.id, seq: e.seq } },
      data: { state: 'done', result },
    })
    if (size) await tx.transfer.update({ where: { id: t.id }, data: { doneBytes: { increment: size } } })
  })
}

type Source = {
  read: () => AsyncIterable<Buffer | string>
  size: number
  digest: string | null
  mode: number | null
  /** Confirms the source didn't change while it was read. */
  verify: () => Promise<void>
}
async function openSource(e: TransferEntry, mounts: Mounts): Promise<Source> {
  if (e.mount) {
    const { base } = await mounts.get(e.mount)
    const abs = under(base, e.path || '')
    const st = await mounted.safe(base, abs)
    const changed = () => new Fault('“' + e.name + '” changed while copying. Nothing was moved.', 409)
    if (!st || st.kind !== 'file' || (e.inode && (st.ino !== e.inode || st.dev !== e.device)))
      throw changed()
    return {
      read: () => fs().read(abs),
      size: st.size,
      digest: null,
      // Copies between mounted folders keep permissions (never special bits); others use 0644.
      mode: st.mode ? st.mode & 0o777 : null,
      verify: async () => {
        const after = await mounted.safe(base, abs, true)
        if (!after || after.ino !== st.ino || after.size !== st.size || after.mtimeMs !== st.mtimeMs)
          throw changed()
      },
    }
  }
  const x = await db.item.findUniqueOrThrow({ where: { id: e.item! } })
  const rev = x.head
    ? await db.revision.findUnique({ where: { item_number: { item: x.id, number: x.head } } })
    : null
  if (isNativeKind(x.kind)) {
    // A document's current version is its body; a never-saved document is an empty file.
    const text = Buffer.from(rev?.body ?? '', 'utf8')
    return {
      read: async function* () {
        yield text
      },
      size: text.length,
      digest: null,
      mode: null,
      verify: async () => {
        const now = await db.item.findUnique({ where: { id: x.id } })
        if (now?.head !== x.head)
          throw new Fault('“' + e.name + '” changed while copying. Nothing was moved.', 409)
      },
    }
  }
  check(rev?.key, '“' + e.name + '” has no stored content', 409)
  const key = rev.key
  return {
    read: () => fs().read(file(key)),
    size: Number(rev.size),
    digest: rev.digest,
    mode: null,
    verify: async () => {
      const now = await db.item.findUnique({ where: { id: x.id } })
      if (now?.head !== x.head)
        throw new Fault('“' + e.name + '” changed while copying. Nothing was moved.', 409)
    },
  }
}
/** Destination name of a native file: with its extension in a mount, without it in My Drive. */
function hostName(name: string, kind: string, toMount: boolean) {
  if (toMount) return nativeName(name, kind)
  const ext = nativeExtension(kind)!
  return name.toLowerCase().endsWith(ext) && name.length > ext.length ? name.slice(0, -ext.length) : name
}
/** Reads and validates a staged native file before it becomes a My Drive document. */
async function nativeBody(staging: string, label: string) {
  const st = await fs().lstat(staging)
  check(st.size <= BODY_LIMIT, '“' + label + '” is too large to open as a document', 409)
  const text = (await fs().readFile(staging)).toString('utf8').replace(/^\uFEFF/, '')
  await fs()
    .unlink(staging)
    .catch(() => {})
  if (!text) return { text: '', format: null }
  const kind = mountedKind(label, false)
  const r = inspect(text, kind)
  check(
    r.status === 'ok',
    '“' +
      label +
      '” isn’t a valid ' +
      (kind === 'doc' ? 'document' : kind === 'sheet' ? 'spreadsheet' : 'presentation'),
    409,
  )
  return { text, format: r.version }
}
/** Writes a source stream to a staging file in bounded chunks and returns its SHA-256. */
async function stream(source: AsyncIterable<Buffer | string>, to: string) {
  const hash = createHash('sha256')
  let pending: Buffer[] = [],
    size = 0,
    offset = 0
  const flush = async () => {
    const data = Buffer.concat(pending)
    await fs().writeAt(to, data, offset)
    offset += data.length
    pending = []
    size = 0
  }
  await fs().writeAt(to, Buffer.alloc(0), 0)
  for await (const part of source) {
    const b = Buffer.from(part)
    hash.update(b)
    pending.push(b)
    size += b.length
    if (size >= CHUNK) await flush()
  }
  if (size) await flush()
  return hash.digest('hex')
}
async function hashOf(path: string) {
  const hash = createHash('sha256')
  for await (const part of fs().read(path)) hash.update(Buffer.from(part))
  return hash.digest('hex')
}

// Names and conflicts -------------------------------------------------------------------------

const fold = (n: string) => n.normalize('NFC').toLowerCase()
/** Items in a destination folder; the My Drive root holds only the actor's own items. */
async function siblings(t: Transfer, to: Place) {
  return db.item.findMany({
    where: { parent: to.item?.id ?? null, trashed: null, ...(to.item ? {} : { owner: t.actor }) },
  })
}
/** Whether a name is in use at the destination, and the item using it when DevDrive lists it. */
async function existing(t: Transfer, to: Place, name: string) {
  const key = fold(name)
  if (to.mount) {
    const dir = (await mounted.locate(db, to.mount.base, to.item!)).abs
    if (!(await mounted.taken(dir)).has(key)) return { taken: false, item: null }
    // Index the entry on disk first so Replace trashes exactly what is there now.
    const seen = await mounted.inspect(dir, [name])
    if (seen.length)
      await write((tx) => mounted.reconcile(tx, to.mount!.m, to.item!, seen, null, to.mount!.base))
    const item = (await siblings(t, to)).find((x) => fold(x.name) === key) ?? null
    return { taken: true, item }
  }
  const item = (await siblings(t, to)).find((x) => fold(x.name) === key) ?? null
  return { taken: !!item, item }
}
/** Replace sends the existing item to trash first, so it can be restored. */
/**
 * Trashing a published site, or a folder holding one, takes it offline. Agents never do that, and an API
 * key needs sites.publish. In the app, the person decides.
 */
async function keepSitesLive(tx: Tx, t: Transfer, x: Item) {
  if (!t.via || !(await holdsPublished(tx, x.id))) return
  const id = keyOfVia(t.via)
  const key = id && (await tx.apiKey.findUnique({ where: { id }, select: { scopes: true } }))
  check(
    key && key.scopes.includes('sites.publish'),
    'Moving “' + x.name + '” to trash would take a published site offline',
    403,
  )
}
async function replace(t: Transfer, to: Place, x: Item) {
  if (to.mount) {
    await need(db, t.actor, x.id, 2)
    await bin.trash(t.actor, to.mount.m, to.mount.base, x)
    return
  }
  await need(db, t.actor, x.id, 3).catch(() => {
    throw new Fault('You can’t replace “' + x.name + '” in this folder', 403)
  })
  check(x.kind !== 'repo', 'Repositories can’t be replaced', 409)
  await write(async (tx) => {
    await keepSitesLive(tx, t, x)
    await tx.shareLink.deleteMany({ where: { item: x.id } })
    await tx.item.update({ where: { id: x.id }, data: { trashed: new Date() } })
    await event(tx, t.actor, 'trash', x.id)
  })
}
async function freeName(t: Transfer, to: Place, name: string) {
  if (to.mount) return mounted.freeName((await mounted.locate(db, to.mount.base, to.item!)).abs, name)
  const used = new Set((await siblings(t, to)).map((x) => fold(x.name)))
  return keepBoth(name, (n) => used.has(fold(n)))
}

// Finishing and rollback ----------------------------------------------------------------------

/** For a move, sends each copied original to trash. Items skipped by a conflict stay put. */
async function trashSources(t: Transfer, mounts: Mounts) {
  const top = await db.transferEntry.findMany({
    where: { transfer: t.id, parent: null, state: 'done' },
    orderBy: { seq: 'asc' },
  })
  const failed: string[] = []
  for (const e of top) {
    const x = await db.item.findUnique({ where: { id: e.item! } })
    if (!x || x.trashed) continue
    try {
      if (x.mount) {
        const { m, base } = await mounts.get(x.mount)
        await bin.trash(t.actor, m, base, x)
      } else
        await write(async (tx) => {
          await keepSitesLive(tx, t, x)
          await tx.shareLink.deleteMany({ where: { item: x.id } })
          await tx.item.update({ where: { id: x.id }, data: { trashed: new Date() } })
          await event(tx, t.actor, 'trash', x.id)
        })
    } catch {
      failed.push(x.name)
    }
  }
  await finish(
    t.id,
    'done',
    failed.length
      ? 'Copied and verified, but these originals couldn’t be moved to trash: ' + failed.join(', ')
      : null,
  )
}
/** Removes everything this transfer created, newest first. Best effort while storage is offline. */
async function rollback(t: Transfer, mounts: Mounts) {
  for (const e of await db.transferEntry.findMany({
    where: { transfer: t.id, staging: { not: null } },
  }))
    await discard(t, e, mounts)
  const made = await db.transferEntry.findMany({
    where: { transfer: t.id, result: { not: null } },
    orderBy: { seq: 'desc' },
  })
  for (const e of made) {
    const x = await db.item.findUnique({ where: { id: e.result! } })
    if (!x) continue
    try {
      if (x.mount) {
        const { base } = await mounts.get(x.mount)
        const loc = await mounted.locate(db, base, x)
        const st = await mounted.exists(loc.abs)
        const entry = await db.mountedEntry.findUnique({ where: { item: x.id } })
        // Only remove what is still exactly the copy this transfer made.
        if (st && entry && st.ino === entry.inode && st.dev === entry.device) {
          if (st.kind === 'dir') await fs().rmdir(loc.abs)
          else await fs().unlink(loc.abs)
        }
        if (!(await mounted.exists(loc.abs))) await write((tx) => bin.forget(tx, [x.id]))
      } else
        await write(async (tx) => {
          if (await tx.item.count({ where: { parent: x.id } })) return
          for (const r of await tx.revision.findMany({ where: { item: x.id } }))
            if (r.key)
              await tx.job.upsert({
                where: { type_key: { type: 'unlink', key: r.key } },
                create: { type: 'unlink', key: r.key },
                update: {},
              })
          await tx.preview.deleteMany({ where: { item: x.id } })
          await tx.job.deleteMany({ where: { type: 'index', key: { startsWith: x.id + ':' } } })
          await tx.item.delete({ where: { id: x.id } })
        })
    } catch {
      // Leave anything that can't be removed safely; it stays visible to the user.
    }
  }
}
