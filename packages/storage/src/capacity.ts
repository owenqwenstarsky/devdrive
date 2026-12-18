// Mounted folder capacity. A filesystem's reported size isn't always true (Docker Desktop on macOS
// reports the VM's figures), so administrators set a capacity for each mount and DevDrive measures
// usage from its own records instead of asking the disk.
import type { Mount } from '@prisma/client'
import { db } from '../../database/src/client'
import { check, mountOwner, NO_CAPACITY } from '../../domain/src/policy'
import { fs } from './fs'

export type Room = { total: number; used: number; free: number }

/**
 * Bytes a mount uses: indexed files (trashed ones included, since trash stays on the same disk),
 * kept versions and uploads in progress. Files the worker hasn't indexed yet aren't counted.
 */
export async function usage(m: Pick<Mount, 'id' | 'versionBytes'>) {
  const files = await db.mountedEntry.aggregate({
    where: { mount: m.id, missing: null, dir: false },
    _sum: { size: true },
  })
  const pending = await db.upload.aggregate({
    where: { owner: mountOwner(m.id), result: null },
    _sum: { size: true },
  })
  return Number(files._sum.size ?? 0n) + Number(m.versionBytes) + Number(pending._sum.size ?? 0n)
}

/**
 * Capacity, usage and free space of a mount, or null when no capacity is set. Free space never
 * exceeds what the disk reports at `base`, so a disk that really is full still stops writes.
 */
export async function room(m: Mount, base: string | null): Promise<Room | null> {
  if (m.capacityBytes === null) return null
  const total = Number(m.capacityBytes),
    used = await usage(m)
  const disk = base
    ? await fs()
        .statfs(base)
        .catch(() => null)
    : null
  return { total, used, free: Math.max(0, Math.min(total - used, disk?.free ?? Infinity)) }
}

/** Refuses to add `bytes` to a mount without a capacity or without that much room. */
export async function checkRoom(m: Mount, base: string, bytes: number, message: string) {
  const r = await room(m, base)
  check(r, NO_CAPACITY, 409)
  check(bytes <= r.free, message, 507)
}
