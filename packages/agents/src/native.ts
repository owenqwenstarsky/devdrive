// Native Docs, Sheets and Slides as agents read them. Access is checked by the caller (describe).
import type { Item, User } from '@prisma/client'
import { db } from '../../database/src/client'
import { command } from '../../domain/src/items'
import { invalid, unavailable } from '../../domain/src/errors'
import { materializeRoom } from '../../domain/src/live'
import { Fault } from '../../domain/src/policy'
import { openBody } from '../../editors/src/schema'
import type { EditorKind } from '../../editors/src/model/flags'
import type { DocFile, NativeFile, SheetFile, SlidesFile } from '../../editors/src/model/v2'
import { fileToMarkdown } from '../../editors/src/docs/markdownCore'
import { slidesOutline } from './content'
import { sheetSummary } from './sheets'

/** The stored body of a version, or of the current state. A live file's current state is its room. */
async function body(
  me: User,
  x: Item,
  version: number,
): Promise<{ body: string | null; version: number }> {
  if (x.mount) {
    // Mounted files live on the host; the domain reads them (and their kept versions) from there.
    const d = (await command(me, { op: 'detail', id: x.id, base: version })) as {
      body?: string
      unreadable?: string
      head: number
    }
    if (d.unreadable) throw invalid([d.unreadable], 'This file can’t be read as a ' + x.kind)
    return { body: d.body ?? null, version: version || d.head }
  }
  if (x.live && !version) {
    const room = await db.editorRoom.findUnique({ where: { item: x.id } })
    if (room) {
      const updates = await db.editorUpdate.findMany({
        where: {
          item: x.id,
          generation: room.generation,
          seq: { gt: room.snapshotSeq, lte: room.seq },
        },
        orderBy: { seq: 'asc' },
        select: { seq: true, ops: true },
      })
      return { body: materializeRoom(room, x.kind as EditorKind, updates).body, version: x.head }
    }
  }
  const number = version || x.head
  if (!number) return { body: null, version: 0 }
  const rev = await db.revision.findUnique({ where: { item_number: { item: x.id, number } } })
  if (!rev) throw unavailable('Version unavailable')
  return { body: rev.body, version: number }
}

/** A native file at a version (0 for the current state), migrated to the current format in memory. */
export async function nativeFile(me: User, x: Item, version = 0) {
  const read = await body(me, x, version)
  const opened = openBody(read.body, x.kind, { file: x.id, revision: read.version })
  if (opened.status === 'future')
    throw new Fault('This file was saved by a newer version of DevDrive', 409, 'writer_outdated', {
      required: opened.version,
    })
  if (opened.status === 'invalid') throw invalid(opened.issues, 'This file can’t be read')
  return { file: opened.file as NativeFile, version: read.version }
}

/** Text for a native file: Docs as Markdown, Sheets as a summary of their tabs, Slides as an outline. */
export function nativeText(file: NativeFile, tab?: string): { text: string; format: string } {
  if (file.kind === 'doc') {
    if (tab && !file.tabs.some((t) => t.id === tab || t.title === tab))
      throw new Fault('No tab matches ' + JSON.stringify(tab), 404, 'unavailable', {
        tabs: file.tabs.map((t) => ({ id: t.id, title: t.title })),
      })
    const id = tab && file.tabs.find((t) => t.id === tab || t.title === tab)!.id
    return { text: fileToMarkdown(file as DocFile, id), format: 'markdown' }
  }
  if (file.kind === 'sheet') return { text: sheetSummary(file as SheetFile), format: 'sheet-summary' }
  return { text: slidesOutline(file as SlidesFile), format: 'slides-outline' }
}
