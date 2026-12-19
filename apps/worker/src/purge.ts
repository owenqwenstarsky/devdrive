import type { Tx } from '../../../packages/database/src/client'

/**
 * Delete everything that belongs to a purged item. Revisions, grants and live-editing rows cascade
 * from Item, but rows without a foreign key (drafts of every session, comments, notifications,
 * previews) must go explicitly; live rows are removed explicitly too so purge never depends on it.
 */
export async function purgeItem(tx: Tx, item: string, enqueue: (key: string) => Promise<void>) {
  for (const r of await tx.revision.findMany({ where: { item }, select: { key: true } }))
    if (r.key) await enqueue(r.key)
  await tx.notification.deleteMany({ where: { item } })
  await tx.comment.deleteMany({ where: { item } })
  await tx.favorite.deleteMany({ where: { item } })
  await tx.draft.deleteMany({ where: { item } })
  await tx.editorUpdate.deleteMany({ where: { item } })
  await tx.editorRoom.deleteMany({ where: { item } })
  await tx.preview.deleteMany({ where: { item } })
  await tx.shareLink.deleteMany({ where: { item } })
  // An archived YouTube video whose file is purged is no longer archived, and isn't downloaded again.
  await tx.youtubeCopy.updateMany({
    where: { item },
    data: { state: 'deleted', item: null, mount: null },
  })
  await tx.item.delete({ where: { id: item } })
  await tx.change.create({ data: { action: 'purge', actor: 'worker', item } })
}
