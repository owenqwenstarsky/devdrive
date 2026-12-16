import { open } from 'node:fs/promises'
import { db, write } from '../../../packages/database/src/client'
import { entries, file } from '../../../packages/storage/src/local'
export async function indexRevision(key: string) {
  const [item, version] = key.split(':')
  const head = Number(version)
  const rev = await db.revision.findUnique({
    where: { item_number: { item, number: head } },
    include: { target: true },
  })
  if (!rev || rev.target.head !== head) return
  let content = ''
  if (rev.body) {
    const text: string[] = []
    JSON.parse(rev.body, (key, v) => {
      if (typeof v === 'string' && (key === 'text' || key === 'notes' || /^[A-Z]\d+$/.test(key)))
        text.push(v)
      return v
    })
    content = text.join(' ')
  } else if (rev.key) {
    if (/\.zip$/i.test(rev.target.name)) content = (await entries(rev.key)).join('\n')
    else if (/\.(ts|tsx|rs|json|txt|md|js|css|html|py|go|csv|yaml|toml)$/i.test(rev.target.name)) {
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
