// Where an archived video goes. A folder chosen for the video or its source is used as it is. Without
// one, videos go to "<library folder>/<channel or playlist title>", created on first use and then
// remembered by id (on the source, or on the copy for one-off videos), so renaming or moving the
// folder is fine. The library folder is the person's choice, or "My Drive/YouTube" when they haven't
// chosen one. A chosen folder that is gone, in trash or no longer editable fails the download rather
// than quietly saving somewhere else.
import type { Item, User, YoutubeCopy, YoutubeSource, YoutubeVideo } from '@prisma/client'
import { db, write } from '../../../../packages/database/src/client'
import { need } from '../../../../packages/domain/src/access'
import { command } from '../../../../packages/domain/src/items'
import { browse } from '../../../../packages/domain/src/mounts'
import { settingsOf } from '../../../../packages/domain/src/youtube'
import { messages } from '../../../../packages/youtube/src/errors'
import { folderName } from '../../../../packages/youtube/src/rules'
import { YtError } from './tools'

const LIBRARY = 'YouTube'
const folderGone = () => new YtError('folder', messages.folder)

/** A folder the owner can archive into now, or null. */
export async function usable(owner: User, id: string): Promise<Item | null> {
  const x = await need(db, owner.id, id, 2).catch(() => null)
  if (!x || x.kind !== 'folder' || x.trashed) return null
  if (x.mount) {
    const m = await db.mount.findUnique({ where: { id: x.mount } })
    if (!m?.writable || m.disabled) return null
  }
  return db.item.findUnique({ where: { id } })
}
async function create(owner: User, parent: string | null, name: string) {
  const x = (await command(owner, { op: 'create', kind: 'folder', parent, name })) as { id: string }
  return x.id
}
/** A subfolder by name, created when missing. Mounted folders are listed first so they're indexed. */
async function child(owner: User, parent: Item, name: string) {
  if (parent.mount) await browse(owner, parent.id, new URLSearchParams()).catch(() => {})
  const found = await db.item.findFirst({
    where: { parent: parent.id, name, kind: 'folder', trashed: null },
  })
  return found?.id ?? create(owner, parent.id, name)
}
async function library(owner: User) {
  const settings = await settingsOf(db, owner.id)
  if (settings.folder) {
    const x = await usable(owner, settings.folder)
    if (!x) throw folderGone()
    return x
  }
  const found = await db.item.findFirst({
    where: { owner: owner.id, parent: null, mount: null, name: LIBRARY, kind: 'folder', trashed: null },
  })
  const id = found?.id ?? (await create(owner, null, LIBRARY))
  await write((tx) =>
    tx.youtubeSettings.upsert({
      where: { user: owner.id },
      create: { user: owner.id, folder: id },
      update: { folder: id },
    }),
  )
  return (await usable(owner, id)) ?? Promise.reject(folderGone())
}
/** The folder a copy is saved to, resolving and remembering the default one. */
export async function destination(
  owner: User,
  copy: YoutubeCopy,
  source: YoutubeSource | null,
  video: YoutubeVideo,
): Promise<Item> {
  const chosen = copy.folder ?? source?.folder
  if (chosen) return (await usable(owner, chosen)) ?? Promise.reject(folderGone())
  const root = await library(owner)
  const id = await child(owner, root, folderName(source?.title || video.channelName))
  await write((tx) =>
    source
      ? tx.youtubeSource.updateMany({ where: { id: source.id, folder: null }, data: { folder: id } })
      : tx.youtubeCopy.updateMany({ where: { id: copy.id }, data: { folder: id } }),
  )
  return (await usable(owner, id)) ?? Promise.reject(folderGone())
}
