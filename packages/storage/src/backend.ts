// Storage backend selection. Authorization happens before dispatch: need() applies managed
// ownership and grants or mounted-folder roles depending on the item, then the request goes to
// the managed blob adapter or the mounted host-filesystem adapter.
import { z } from 'zod'
import { db } from '../../database/src/client'
import { need } from '../../domain/src/access'
import { check } from '../../domain/src/policy'
import * as managed from './managed'
import * as mounted from './mounted'
import * as transfers from './transfers'

export const backend = (x: { mount?: string | null }) => (x.mount ? 'mounted' : 'managed')

export async function download(user: string, id: string, r: Request) {
  const x = await need(db, user, id)
  return x.mount ? mounted.download(x, r) : managed.download(user, id, r)
}
export async function begin(user: string, input: unknown) {
  const b = z
    .object({
      parent: z.string().nullish(),
      id: z.string().optional(),
      base: z.int().nonnegative().default(0),
      name: z.string(),
      size: z.int().nonnegative(),
    })
    .parse(input)
  const target = b.id || b.parent
  const anchor = target ? await db.item.findUnique({ where: { id: target } }) : null
  return anchor?.mount ? transfers.begin(user, b) : managed.begin(user, b)
}
export async function transfer(user: string, id: string, verb: string, start: number, r: Request) {
  const upload = await db.upload.findFirst({ where: { id, user } })
  check(upload, 'Missing upload', 404)
  if (!transfers.uploadMount(upload)) return managed.transfer(user, id, verb, start, r)
  const data = verb === 'PATCH' ? await managed.limited(r, 4194304) : null
  return transfers.transfer(upload, verb, start, data, r)
}
