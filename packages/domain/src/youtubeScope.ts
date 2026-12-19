// Who can see which archived videos. Access always comes from Drive: an archived video is visible to
// whoever can open its Drive file, so sharing a folder shares the videos in it and revoking access
// hides them again. Copies that aren't archived yet (listed, queued, failed) are visible to their
// owner only.
import type { YoutubeCopy } from '@prisma/client'
import type { Tx } from '../../database/src/client'
import { need, path, visible } from './access'
import { mountLevel } from './policy'

/** Largest IN list sent in one query. */
const CHUNK = 5000
export async function chunked<T>(ids: string[], run: (part: string[]) => Promise<T[]>) {
  const unique = [...new Set(ids)]
  const out: T[] = []
  for (let i = 0; i < unique.length; i += CHUNK) out.push(...(await run(unique.slice(i, i + CHUNK))))
  return out
}

export type Scope = {
  user: string
  /** True when the user can open the copy's Drive file now (not in trash, access not revoked). */
  sees(copy: Pick<YoutubeCopy, 'item' | 'mount'>): Promise<boolean>
  /** True when the copy's Drive file still exists but it, or a folder above it, is in trash. */
  inTrash(copy: Pick<YoutubeCopy, 'item' | 'mount'>): Promise<boolean>
  /** Copies that might be visible: the user's own, and archived copies of people who shared with them. */
  candidates(where?: Record<string, unknown>): Promise<YoutubeCopy[]>
}
export async function scope(tx: Tx, user: string): Promise<Scope> {
  const managed = new Set(
    (await visible(tx, user)).filter((x) => !x.mount && !x.trashed).map((x) => x.id),
  )
  const me = await tx.user.findUnique({ where: { id: user } })
  const grants = await tx.mountGrant.findMany({ where: { user } })
  const mounts = (await tx.mount.findMany({ where: { disabled: false } }))
    .filter(
      (m) =>
        mountLevel(
          m,
          grants.find((g) => g.mount === m.id),
          !!me?.admin,
        ) > 0,
    )
    .map((m) => m.id)
  const shared = await tx.grant.findMany({ where: { user } })
  const sharers = [
    ...new Set(
      (await tx.item.findMany({ where: { id: { in: shared.map((g) => g.item) } } }))
        .map((x) => x.owner)
        .filter((o) => o !== user),
    ),
  ]
  const memo = new Map<string, boolean>()
  return {
    user,
    async sees(copy) {
      if (!copy.item) return false
      if (!copy.mount) return managed.has(copy.item)
      if (!mounts.includes(copy.mount)) return false
      const known = memo.get(copy.item)
      if (known !== undefined) return known
      const ok = await need(tx, user, copy.item, 1)
        .then((x) => !x.trashed)
        .catch(() => false)
      memo.set(copy.item, ok)
      return ok
    },
    async inTrash(copy) {
      if (!copy.item) return false
      // Items in trash need the trash flag to be found at all; then trash anywhere on the path counts.
      if (copy.mount)
        return need(tx, user, copy.item, 1, true)
          .then(() => path(tx, copy.item!))
          .then((rows) => rows.some((r) => !!r.trashed))
          .catch(() => false)
      if (managed.has(copy.item)) return false
      // Walk up from the file: trash on it or any folder above it hides it.
      let id: string | null = copy.item
      for (let depth = 0; id && depth < 256; depth++) {
        const x: { trashed: Date | null; parent: string | null } | null = await tx.item.findUnique({
          where: { id },
        })
        if (!x) return false
        if (x.trashed) return true
        id = x.parent
      }
      return false
    },
    candidates(where = {}) {
      return tx.youtubeCopy.findMany({
        where: {
          ...where,
          OR: [
            { owner: user },
            { owner: { in: sharers }, state: 'done' },
            { mount: { in: mounts }, state: 'done' },
          ],
        },
      })
    },
  }
}

/** Video ids of archived files among Drive items, for the Videos badge and opening the player. */
export async function videoMarkers(tx: Tx, items: string[]) {
  if (!items.length) return new Map<string, string>()
  const copies = await chunked(items, (part) =>
    tx.youtubeCopy.findMany({ where: { item: { in: part }, state: 'done' } }),
  )
  return new Map(copies.map((c) => [c.item!, c.video]))
}
