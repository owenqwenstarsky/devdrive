// Share tools (drive.share): access for people by email, and public links. Ownership rules are the
// app's own: only someone with full access can share, and mounted folders are shared by their
// administrators, not per item.
import { z } from 'zod'
import { origin } from '../../../auth/src/server'
import { command } from '../../../domain/src/items'
import { describe, itemRef } from '../paths'
import { json, type Tools } from './define'

const ref = z
  .string()
  .min(1)
  .max(4096)
  .describe('An item id, or a path such as "/My Drive/Reports/q3.md"')
const email = z.email().max(320).describe('The person’s DevDrive account email')
/** How long a public link works, as in the app. */
const LINK_HOURS = 24

export const shareTools: Tools = (t, { me }) => {
  const share = { scope: 'drive.share' as const, writes: { destructive: false, idempotent: true } }

  t('share_item', {
    title: 'Share',
    description:
      'Gives a person view, comment or edit access to an item you own, by the email of their DevDrive account. Sharing a folder shares everything in it. Sharing again changes their access.',
    input: z.object({ item: ref, email, role: z.enum(['view', 'comment', 'edit']) }),
    ...share,
    async run({ item, email, role }) {
      const id = await itemRef(me, item)
      await command(me, {
        op: 'share',
        id,
        value: email,
        edit: role === 'edit',
        comment: role !== 'view',
      })
      return json({ item: (await describe(me, id)).entry, email: email.toLowerCase(), role })
    },
  })

  t('unshare_item', {
    title: 'Stop sharing',
    description:
      'Removes a person’s direct access to an item you own. Access they have through a shared folder above it stays.',
    input: z.object({ item: ref, email }),
    scope: 'drive.share',
    writes: { destructive: true, idempotent: true },
    async run({ item, email }) {
      const id = await itemRef(me, item)
      await command(me, { op: 'unshare', id, value: email })
      return json({ item: (await describe(me, id)).entry, email: email.toLowerCase() })
    },
  })

  t('create_link', {
    title: 'Create public link',
    description: `Creates a link anyone can use to download the current version of a file, for ${LINK_HOURS} hours. Docs, Sheets and Slides can’t have public links.`,
    input: z.object({ item: ref }),
    scope: 'drive.share',
    writes: { destructive: false, idempotent: false },
    async run({ item }) {
      const d = await describe(me, await itemRef(me, item))
      const { code } = (await command(me, { op: 'link', id: d.item.id })) as { code: string }
      return json({
        url: origin() + '/api/v1/public/' + code,
        version: d.item.head,
        expires: new Date(Date.now() + LINK_HOURS * 3600000).toISOString(),
      })
    },
  })

  t('remove_link', {
    title: 'Remove public links',
    description: 'Stops every public link to a file from working.',
    input: z.object({ item: ref }),
    scope: 'drive.share',
    writes: { destructive: true, idempotent: true },
    async run({ item }) {
      const id = await itemRef(me, item)
      await command(me, { op: 'unlink', id })
      return json({ item: (await describe(me, id)).entry, removed: true })
    },
  })
}
