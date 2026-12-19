import { open } from 'node:fs/promises'
import { db, write } from '../../../packages/database/src/client'
import { archive, entries, file } from '../../../packages/storage/src/local'
import { extractText } from '../../../packages/editors/src/model/extractText'
import { indexable, isNativeKind } from '../../../packages/domain/src/policy'
import { BODY_LIMIT } from '../../../packages/editors/src/schema'
import { markOffline, probe, locate, safe } from '../../../packages/storage/src/mounted'
import { fs } from '../../../packages/storage/src/fs'
import { videoText } from './youtube/text'
const LIMIT = 65536
export async function indexRevision(key: string) {
  const [item, version] = key.split(':')
  const head = Number(version)
  const rev = await db.revision.findUnique({
    where: { item_number: { item, number: head } },
    include: { target: true },
  })
  if (!rev || rev.target.head !== head) return
  // An archived YouTube video indexes what's known about it instead of its bytes.
  const video = rev.key ? await videoText(item) : null
  let content = video ?? ''
  // Native bodies (v1 and v2) use bounded, format-aware extraction; it never throws.
  if (rev.body) content = extractText(rev.body)
  else if (rev.key && video === null) {
    if (/\.zip$/i.test(rev.target.name)) content = (await entries(rev.key)).join('\n')
    else if (indexable(rev.target.name)) {
      const h = await open(file(rev.key), 'r')
      try {
        const data = Buffer.alloc(65536)
        const n = await h.read(data)
        content = data.subarray(0, n.bytesRead).toString()
      } finally {
        await h.close()
      }
    }
  }
  content = content.slice(0, 65536).replaceAll('\0', ' ')
  await write(async (tx) => {
    if (await tx.item.findFirst({ where: { id: item, head } }))
      await tx.preview.upsert({
        where: { item },
        create: { item, head, content },
        update: { head, content },
      })
  })
}
/**
 * Indexes a mounted file at the version it was queued for. Content is read from the host, so the
 * file must still be the same filesystem object with the size and time recorded for that version;
 * anything else means a newer change is pending and reconciliation will queue it again.
 */
export async function indexMounted(mount: string, rest: string) {
  const [item, version] = rest.split(':')
  const head = Number(version)
  const x = await db.item.findUnique({ where: { id: item } })
  if (!x || x.mount !== mount || x.head !== head || x.trashed) return
  // An archived YouTube video indexes what's known about it, so the host file isn't read.
  const video = x.kind === 'file' ? await videoText(item) : null
  if (video !== null) return preview(item, head, video.replaceAll('\0', ' '))
  const native = isNativeKind(x.kind)
  if (!native && (x.kind !== 'file' || !indexable(x.name))) return
  const m = await db.mount.findUnique({ where: { id: mount } })
  if (!m || m.disabled) return
  const p = await probe(m)
  // An unavailable mount is retried by reconciliation after it reconnects.
  if (!p.ok) return markOffline(m, p.error)
  const loc = await locate(db, p.base, x)
  if (loc.trashed) return
  const st = await safe(p.base, loc.abs, true)
  const entry = await db.mountedEntry.findUnique({ where: { item } })
  if (
    !st ||
    st.kind !== 'file' ||
    !entry ||
    entry.missing ||
    entry.device !== st.dev ||
    entry.inode !== st.ino ||
    entry.size !== BigInt(st.size) ||
    entry.mtime.getTime() !== Math.floor(st.mtimeMs)
  )
    return
  let content = ''
  if (native) {
    // Docs, Sheets and Slides on the host index their text, like My Drive. Invalid files index empty.
    if (st.size <= BODY_LIMIT)
      content = extractText(
        (
          await fs()
            .readFile(loc.abs)
            .catch(() => Buffer.alloc(0))
        )
          .toString('utf8')
          .replace(/^\uFEFF/, ''),
      )
  } else if (/\.zip$/i.test(x.name)) content = (await archive(loc.abs).catch(() => [])).join('\n')
  else {
    const chunks: Buffer[] = []
    let size = 0
    for await (const part of fs().read(loc.abs, 0, LIMIT - 1)) {
      chunks.push(Buffer.from(part))
      size += part.length
      if (size >= LIMIT) break
    }
    const data = Buffer.concat(chunks).subarray(0, LIMIT)
    // Binary files are recorded as indexed with no text, so they aren't queued again.
    content = data.includes(0) ? '' : data.toString()
  }
  await preview(item, head, content.slice(0, LIMIT).replaceAll('\0', ' '))
}
async function preview(item: string, head: number, content: string) {
  await write(async (tx) => {
    if (await tx.item.findFirst({ where: { id: item, head, trashed: null } }))
      await tx.preview.upsert({
        where: { item },
        create: { item, head, content },
        update: { head, content },
      })
  })
}
