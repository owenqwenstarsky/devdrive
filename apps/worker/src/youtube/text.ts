// Search text for archived videos. A video file's Preview row holds what's known about the video
// instead of its bytes: title, channel, tags, description, chapter titles and the transcript, so Drive
// search and Videos search find videos by what is said in them.
import { db, write } from '../../../../packages/database/src/client'
import { readAsset } from '../../../../packages/storage/src/youtubeAssets'
import { parseVtt, transcriptText } from '../../../../packages/youtube/src/vtt'

const LIMIT = 65536

/** The search text of a Drive file that is an archived video, or null when it isn't one. */
export async function videoText(item: string): Promise<string | null> {
  const copy = await db.youtubeCopy.findFirst({ where: { item, state: 'done' } })
  if (!copy) return null
  const v = await db.youtubeVideo.findUnique({ where: { id: copy.video }, include: { subtitles: true } })
  if (!v) return null
  const chapters = Array.isArray(v.chapters)
    ? (v.chapters as { title?: unknown }[]).map((c) => (typeof c?.title === 'string' ? c.title : ''))
    : []
  // One transcript is enough: written subtitles first, then automatic ones.
  const track = [...v.subtitles].sort((a, b) => Number(a.auto) - Number(b.auto))[0]
  const transcript = track
    ? transcriptText(
        parseVtt((await readAsset(track.clean).catch(() => Buffer.alloc(0))).toString('utf8')),
      )
    : ''
  return [v.title, v.channelName, v.tags.join(' '), v.description, chapters.join('\n'), transcript]
    .filter(Boolean)
    .join('\n')
    .slice(0, LIMIT)
    .replaceAll('\0', ' ')
}
/** Writes an archived video's search text for its file's current version. */
export async function indexVideo(item: string) {
  const content = await videoText(item)
  if (content === null) return false
  await write(async (tx) => {
    const x = await tx.item.findUnique({ where: { id: item } })
    if (x)
      await tx.preview.upsert({
        where: { item },
        create: { item, head: x.head, content },
        update: { head: x.head, content },
      })
  })
  return true
}
