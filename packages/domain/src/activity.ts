// Per-item activity history, read from the Change log. Access is checked on every read with the
// same rules as opening the item, so revoked people see nothing. Entries name people by handle;
// changes made outside DevDrive on a mounted folder's host are reported as filesystem activity.
import type { User } from '@prisma/client'
import type { Tx } from '../../database/src/client'
import type { ActivityEntry } from '../../contracts/src/client'
import { keyOfVia, keyVia } from '../../auth/src/keys'
import { capable } from './access'

/** Actions shown in history. Views, stars and link listings are private or noise, so they're omitted. */
const shown = new Set([
  'create',
  'upload',
  'save',
  'rename',
  'move',
  'copy',
  'trash',
  'restore',
  'purge',
  'comment',
  'share',
  'unshare',
  'link',
  'unlink',
  'notify',
  'external',
  'restoreVersion',
  'deleteVersion',
  'label',
  'transfer',
])

export async function activity(tx: Tx, me: User, id: string): Promise<ActivityEntry[]> {
  const { item } = await capable(tx, me.id, id, true)
  const rows = await tx.change.findMany({
    where: { item: item.id, action: { in: [...shown] } },
    orderBy: { id: 'desc' },
    take: 100,
  })
  const handles = new Map(
    (
      await tx.user.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.actor))] } },
        select: { id: true, handle: true },
      })
    ).map((u) => [u.id, u.handle]),
  )
  const agents = await agentNames(
    tx,
    rows.map((r) => r.via),
  )
  return rows.map((r) => ({
    id: String(r.id),
    action: r.action,
    actor:
      r.actor === 'filesystem'
        ? null
        : (handles.get(r.actor) ?? (r.actor === 'worker' ? 'DevDrive' : 'Former member')),
    host: r.actor === 'filesystem',
    created: r.created.toISOString(),
    via: agentName(agents, r.via),
  }))
}

/** Names of the agents (OAuth clients) and API keys behind `via` values, keyed by the value. */
export async function agentNames(tx: Tx, via: (string | null | undefined)[]) {
  const all = [...new Set(via.filter((v): v is string => !!v))]
  const clients = all.filter((v) => !keyOfVia(v))
  const keys = all.flatMap((v) => keyOfVia(v) ?? [])
  const names = new Map(
    clients.length
      ? (
          await tx.oauthClient.findMany({
            where: { clientId: { in: clients } },
            select: { clientId: true, name: true },
          })
        ).map((c) => [c.clientId, c.name?.trim().slice(0, 60)])
      : [],
  )
  if (keys.length)
    for (const k of await tx.apiKey.findMany({
      where: { id: { in: keys } },
      select: { id: true, name: true },
    }))
      names.set(keyVia(k.id), k.name.slice(0, 60))
  return names
}
/** The name to show for a `via` value. An agent removed since is still shown as an agent. */
export const agentName = (names: Map<string, string | undefined>, via: string | null | undefined) =>
  via ? names.get(via) || 'an agent' : null
