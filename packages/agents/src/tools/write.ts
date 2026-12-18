// Write tools (drive.write): files, folders, Docs and Sheets, organizing, version history and review.
// Every change goes through the same domain commands and upload steps as the app, so access checks,
// quotas, version history and activity are identical; nothing here deletes permanently.
import { randomUUID } from 'node:crypto'
import type { Item, User } from '@prisma/client'
import { z } from 'zod'
import { db } from '../../../database/src/client'
import { command } from '../../../domain/src/items'
import { conflict, forbidden, invalid, staleHead, tooLarge } from '../../../domain/src/errors'
import { Fault, isNativeKind, nativeName } from '../../../domain/src/policy'
import { readBytes, UPLOAD_PART, writeBytes } from '../../../storage/src/backend'
import type { CommentInfo, TransferInfo } from '../../../contracts/src/client'
import { blankDoc, blankSlides } from '../../../editors/src/model/defaults'
import {
  FORMAT_VERSION,
  type DocFile,
  type NativeFile,
  type SheetFile,
} from '../../../editors/src/model/v2'
import { BODY_LIMIT, inspect } from '../../../editors/src/schema'
import {
  blockIds,
  markdownImportLosses,
  markdownToDoc,
  replacementLosses,
} from '../../../editors/src/docs/markdownCore'
import { applyEdits, decodeText, unifiedDiff } from '../content'
import { describe, itemRef, resolve, ROOTS, UUID } from '../paths'
import { nativeFile } from '../native'
import { readSheet, sheetFromCsv, writeSheet } from '../sheets'
import { json, type Tools } from './define'

const ref = z
  .string()
  .min(1)
  .max(4096)
  .describe('An item id, or a path such as "/My Drive/Reports/q3.md"')
const newPath = z
  .string()
  .min(1)
  .max(4096)
  .describe(
    'Where the new item goes: a path such as "/My Drive/Reports/q3.md", or a folder id followed by the name ("<folder id>/q3.md")',
  )
const expectedHead = z
  .int()
  .min(0)
  .optional()
  .describe(
    'The version you read (the item’s "version"). The write fails with stale_head if the item changed since.',
  )
const parents = z
  .boolean()
  .default(false)
  .describe('Create missing folders along the path (in My Drive or a mounted folder)')
/** Exact replacements, as edit_file and update_site take them. */
export const textEdits = z
  .array(
    z.object({
      old: z.string().min(1).describe('Text to find, exactly as it appears'),
      new: z.string().describe('Text to put in its place'),
      replace_all: z.boolean().default(false).describe('Replace every occurrence'),
    }),
  )
  .min(1)
  .max(50)
const cellValue = z.union([z.string().max(50_000), z.number(), z.boolean(), z.null()])

/** Text writes and decoded binary writes, per call. */
export const WRITE_LIMIT = UPLOAD_PART
/** Text of the edit's result returned as a diff, at most. */
export const DIFF_LIMIT = 20_000
const BOM = Buffer.from([0xef, 0xbb, 0xbf])

const LIVE =
  'This file is open for live editing in DevDrive, so agents can’t change its content. Leave a comment instead.'

/* ───────────── Places ───────────── */

/** The folder part and the last name of a path. A bare name goes in My Drive. */
export function splitPath(ref: string) {
  const text = ref.trim().replace(/\/+$/, '')
  const cut = text.lastIndexOf('/')
  const folder = cut < 0 ? '' : text.slice(0, cut)
  const name = text.slice(cut + 1)
  if (!name) throw new Fault('End the path with the new item’s name', 400, 'invalid')
  // "/Mounts" names a top-level folder, not a new item in My Drive.
  if (cut === 0 && Object.values(ROOTS).some((r) => r.toLowerCase() === name.toLowerCase()))
    throw new Fault('Name a new item inside a folder, such as /My Drive/' + name, 400, 'invalid')
  return { folder: folder || '/' + ROOTS.drive, name }
}

const notFound = (e: unknown) => e instanceof Fault && e.status === 404

/** A folder new items can go in: My Drive's top level (id null) or a folder the person can edit. */
export async function folderAt(
  me: User,
  ref: string,
  make: boolean,
): Promise<{ id: string | null; mount: string | null }> {
  let place
  try {
    place = await resolve(me, ref)
  } catch (e) {
    // Only folders named by path are created; an id that doesn't resolve stays an error.
    if (!make || !notFound(e) || UUID.test(ref.trim())) throw e
    // Create the missing folder inside its own parent, which may be missing too.
    const { folder, name } = splitPath(ref)
    const parent = await folderAt(me, folder, true)
    const created = (await command(me, {
      op: 'create',
      kind: 'folder',
      name,
      parent: parent.id,
    })) as Item
    return { id: created.id, mount: created.mount }
  }
  if ('root' in place) {
    if (place.root === 'drive') return { id: null, mount: null }
    throw new Fault(
      'Create items in My Drive, or in a folder inside Shared with me or Mounts',
      400,
      'invalid',
    )
  }
  const d = await describe(me, place.id)
  if (d.item.kind !== 'folder') throw new Fault(d.path + ' is not a folder', 400, 'invalid')
  if (d.item.trashed) throw new Fault(d.path + ' is in the trash', 409, 'conflict')
  if (!d.caps.edit) throw forbidden('You can’t add items to ' + d.path)
  return { id: d.item.id, mount: d.item.mount }
}

/** The item already at a path, if any. A mounted Doc, Sheet or Slides file also matches with its extension. */
async function existing(me: User, path: string, kind?: string) {
  if (UUID.test(path.trim())) return describe(me, await itemRef(me, path))
  const { folder, name } = splitPath(path)
  const names = [name]
  if (kind && nativeName(name, kind) !== name) names.push(nativeName(name, kind))
  for (const n of names)
    try {
      const place = await resolve(me, folder + '/' + n)
      if ('id' in place) return describe(me, place.id)
    } catch (e) {
      if (!notFound(e)) throw e
    }
  return null
}

function checkHead(x: { head: number }, expected: number | undefined) {
  if (expected !== undefined && expected !== x.head) throw staleHead(x.head, expected)
}

/* ───────────── Native files ───────────── */

/** A native body ready to store, checked the way a save checks it, before anything is created. */
function bodyOf(file: NativeFile) {
  const body = JSON.stringify(file)
  const bytes = Buffer.byteLength(body)
  if (bytes > BODY_LIMIT) throw tooLarge(bytes, BODY_LIMIT)
  const r = inspect(body, file.kind)
  if (r.status !== 'ok')
    throw invalid(r.status === 'invalid' ? r.issues : [], 'This content can’t be saved')
  return body
}

/** Saves a new version of a Doc, Sheet or Slides file on top of version `base`. Returns its number. */
async function saveNative(me: User, id: string, base: number, file: NativeFile) {
  const saved = (await command(me, {
    op: 'save',
    id,
    base,
    value: bodyOf(file),
    writer: FORMAT_VERSION,
    request: randomUUID(),
  })) as { revision: number }
  return saved.revision
}

/** The current content of a Doc or Sheet the person may change, with the version it was read at. */
async function editableNative(me: User, ref: string, kind: 'doc' | 'sheet', expected?: number) {
  const d = await describe(me, await itemRef(me, ref))
  const x = d.item
  if (x.kind !== kind)
    throw new Fault(
      d.path + ' is a ' + x.kind + ', not a ' + (kind === 'doc' ? 'Doc' : 'Sheet'),
      400,
      'invalid',
    )
  if (x.trashed) throw new Fault(d.path + ' is in the trash. Restore it first.', 409, 'conflict')
  if (!d.caps.edit) throw forbidden('You can view this file but not edit it')
  if (x.live) throw conflict(LIVE)
  checkHead(x, expected)
  const { file, version } = await nativeFile(me, x)
  return { d, file, version }
}

/** Unresolved comments placed in a Doc tab, which lose their place when the tab is replaced. */
async function anchoredIn(item: string, tab: string) {
  const rows = await db.comment.findMany({
    where: { item, thread: null, deleted: null, resolved: null },
    select: { target: true },
  })
  return rows.filter((c) => (c.target as { tab?: string } | null)?.tab === tab).length
}

/** What changes when Markdown is imported here: the app's own notes, with images as the server reads them. */
function importLosses(markdown: string) {
  const out = markdownImportLosses(markdown).filter((l) => !l.startsWith('Images'))
  if (/!\[[^\]]*\]\([^)]*\)/.test(markdown))
    out.push('Images can’t be added from Markdown; their descriptions are kept as text')
  return out
}

function parseDoc(markdown: string, taken: Iterable<string> = []) {
  const doc = markdownToDoc(markdown, taken)
  if (!doc) throw invalid(['The text couldn’t be read as Markdown'], 'Cannot convert')
  return doc
}

/* ───────────── Plain files ───────────── */

function contentOf(args: { text?: string; base64?: string }) {
  if ((args.text === undefined) === (args.base64 === undefined))
    throw new Fault('Give either text or base64', 400, 'invalid')
  let data: Buffer
  if (args.text !== undefined) data = Buffer.from(args.text, 'utf8')
  else {
    const b64 = args.base64!.replace(/\s+/g, '')
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 === 1)
      throw new Fault('base64 isn’t valid', 400, 'invalid')
    data = Buffer.from(b64, 'base64')
  }
  if (data.length > WRITE_LIMIT) throw tooLarge(data.length, WRITE_LIMIT)
  return data
}

/** A file's entry after a change, read again so its version and size are current. */
const fresh = async (me: User, id: string) => (await describe(me, id)).entry

/* ───────────── Moving and copying ───────────── */

/** Where an item is moved or copied to: My Drive's top level or a folder, and the storage it's on. */
async function destination(me: User, ref: string) {
  const place = await resolve(me, ref)
  if ('root' in place) {
    if (place.root === 'drive') return { id: null, mount: null, path: '/' + ROOTS.drive }
    throw new Fault('Choose My Drive or a folder', 400, 'invalid')
  }
  const d = await describe(me, place.id)
  if (d.item.kind !== 'folder') throw new Fault(d.path + ' is not a folder', 400, 'invalid')
  return { id: d.item.id, mount: d.item.mount, path: d.path }
}

const conflictMode = z
  .enum(['keep', 'replace', 'skip'])
  .default('keep')
  .describe(
    'When an item with the same name is already there: keep both (the new one gets a free name), replace it (the old one goes to trash), or skip',
  )

/**
 * Refuses to trash or restore a published site, or a folder holding one: trash takes a site offline
 * and restoring puts it back, and only the person decides what's live. Sites are never in mounted
 * folders, so those aren't searched.
 */
async function keepSitesLive(id: string, op: 'trash' | 'restore') {
  const x = await db.item.findUnique({ where: { id }, select: { kind: true, mount: true } })
  if (!x || x.mount) return
  const sites: string[] = x.kind === 'site' ? [id] : []
  let frontier = x.kind === 'folder' ? [id] : []
  // Trashing marks only the folder, so its contents go offline and come back with it. Items
  // trashed on their own stay in trash either way.
  while (frontier.length) {
    const children = await db.item.findMany({
      where: { parent: { in: frontier }, trashed: null },
      select: { id: true, kind: true },
    })
    sites.push(...children.filter((c) => c.kind === 'site').map((c) => c.id))
    frontier = children.filter((c) => c.kind === 'folder').map((c) => c.id)
  }
  if (!sites.length) return
  const live = await db.site.count({ where: { id: { in: sites }, live: { not: null } } })
  if (live)
    throw forbidden(
      (x.kind === 'site' ? 'This site is published' : 'This folder holds a published site') +
        (op === 'trash'
          ? ', and moving it to trash takes it offline. Ask the person to unpublish it or move it to trash in DevDrive.'
          : ', and restoring it puts it back online. Ask the person to restore it in DevDrive.'),
    )
}

export const writeTools: Tools = (t, { me }) => {
  const write = { scope: 'drive.write' as const, writes: { destructive: false, idempotent: false } }
  const idempotent = { scope: 'drive.write' as const, writes: { destructive: false, idempotent: true } }

  t('create_folder', {
    title: 'Create folder',
    description:
      'Creates a folder. With parents, missing folders along the path are created too. An existing folder at the path is returned unchanged.',
    input: z.object({ path: newPath, parents }),
    ...idempotent,
    async run({ path, parents }) {
      const found = await existing(me, path)
      if (found) {
        if (found.item.kind !== 'folder')
          throw conflict(found.path + ' already exists and isn’t a folder', { id: found.item.id })
        return json({ item: found.entry, created: false })
      }
      const { folder, name } = splitPath(path)
      const parent = await folderAt(me, folder, parents)
      const x = (await command(me, { op: 'create', kind: 'folder', name, parent: parent.id })) as Item
      return json({ item: await fresh(me, x.id), created: true })
    },
  })

  t('write_file', {
    title: 'Write file',
    description: `Creates a file, or replaces the content of an existing one, from text (UTF-8) or base64, up to ${WRITE_LIMIT / 1048576} MB. Replacing keeps the previous content in version history. Pass expected_head when replacing a file you read. For Docs and Sheets use update_document and write_sheet.`,
    input: z.object({
      path: newPath.describe('The file: an existing file’s id or path, or the path of a new one'),
      text: z.string().optional().describe('The content as text'),
      base64: z.string().optional().describe('The content as base64, for binary files'),
      if_exists: z
        .enum(['replace', 'fail'])
        .default('replace')
        .describe('What to do when the file already exists'),
      expected_head: expectedHead,
      parents,
    }),
    ...write,
    async run(args) {
      const data = contentOf(args)
      const found = await existing(me, args.path)
      if (found) {
        const x = found.item
        if (args.if_exists === 'fail')
          throw conflict(found.path + ' already exists', { id: x.id, version: x.head })
        if (x.kind === 'folder') throw new Fault(found.path + ' is a folder', 400, 'invalid')
        if (isNativeKind(x.kind))
          throw new Fault(
            found.path + ' is a ' + x.kind + '. Use update_document or write_sheet.',
            400,
            'invalid',
          )
        if (x.kind !== 'file') throw new Fault(found.path + ' is a ' + x.kind, 400, 'invalid')
        if (x.trashed)
          throw new Fault(found.path + ' is in the trash. Restore it first.', 409, 'conflict')
        if (!found.caps.edit) throw forbidden('You can view this file but not edit it')
        checkHead(x, args.expected_head)
        await writeBytes(me.id, { id: x.id, base: x.head, name: x.name, data })
        return json({ item: await fresh(me, x.id), created: false })
      }
      if (args.expected_head) throw new Fault('There is no file at ' + args.path, 404, 'unavailable')
      const { folder, name } = splitPath(args.path)
      const parent = await folderAt(me, folder, args.parents)
      const id = await writeBytes(me.id, { parent: parent.id, name, data })
      return json({ item: await fresh(me, id), created: true })
    },
  })

  t('edit_file', {
    title: 'Edit text file',
    description:
      'Replaces exact text in a text file. Each old string must appear exactly once (or set replace_all). All edits apply together or not at all, in order, each to the result of the one before. Returns a diff of the change.',
    input: z.object({
      item: ref,
      edits: textEdits,
      expected_head: expectedHead,
    }),
    ...write,
    async run({ item, edits, expected_head }) {
      const d = await describe(me, await itemRef(me, item))
      const x = d.item
      if (x.kind !== 'file')
        throw new Fault(
          isNativeKind(x.kind) ? 'Use update_document or write_sheet for a ' + x.kind : 'Not a file',
          400,
          'invalid',
        )
      if (x.trashed) throw new Fault(d.path + ' is in the trash. Restore it first.', 409, 'conflict')
      if (!d.caps.edit) throw forbidden('You can view this file but not edit it')
      checkHead(x, expected_head)
      const read = await readBytes(me.id, x.id, WRITE_LIMIT + 1, x.head)
      if (read.truncated || read.size > WRITE_LIMIT) throw tooLarge(read.size, WRITE_LIMIT)
      const before = decodeText(read.data)
      if (before === null) throw new Fault('This file isn’t text', 400, 'invalid')
      const { text: after, replacements: replaced } = applyEdits(before, edits)
      if (after === before) return json({ item: d.entry, replacements: replaced, changed: false })
      // The decoder drops a byte-order mark; keep the file's own.
      const bom = read.data.subarray(0, 3).equals(BOM) ? BOM : Buffer.alloc(0)
      const data = Buffer.concat([bom, Buffer.from(after, 'utf8')])
      if (data.length > WRITE_LIMIT) throw tooLarge(data.length, WRITE_LIMIT)
      await writeBytes(me.id, { id: x.id, base: x.head, name: x.name, data })
      const diff = unifiedDiff(before, after, 'a/' + x.name, 'b/' + x.name)
      return json({
        item: await fresh(me, x.id),
        replacements: replaced,
        changed: true,
        diff: diff && diff.length <= DIFF_LIMIT ? diff : null,
      })
    },
  })

  t('create_document', {
    title: 'Create Doc, Sheet or Slides',
    description:
      'Creates a DevDrive Doc from Markdown, a Sheet from CSV or TSV, or a blank Slides presentation. Returns what the conversion couldn’t keep.',
    input: z.object({
      path: newPath,
      kind: z.enum(['doc', 'sheet', 'slides']),
      markdown: z.string().max(BODY_LIMIT).optional().describe('Content of a Doc'),
      csv: z
        .string()
        .max(BODY_LIMIT)
        .optional()
        .describe('Content of a Sheet, comma, semicolon or tab separated'),
      tab: z.string().max(100).optional().describe('Name of the first tab'),
      parents,
    }),
    ...write,
    async run(args) {
      if (args.markdown !== undefined && args.kind !== 'doc')
        throw new Fault('markdown is for Docs', 400, 'invalid')
      if (args.csv !== undefined && args.kind !== 'sheet')
        throw new Fault('csv is for Sheets', 400, 'invalid')
      let file: NativeFile
      let notes: string[] = []
      if (args.kind === 'doc') {
        const doc = blankDoc()
        if (args.markdown !== undefined) {
          doc.tabs[0].doc = parseDoc(args.markdown)
          notes = importLosses(args.markdown)
        }
        if (args.tab?.trim()) doc.tabs[0].title = args.tab.trim()
        file = doc
      } else if (args.kind === 'sheet') {
        const r = sheetFromCsv(args.csv ?? '', args.tab)
        file = r.file
        notes = r.warnings
      } else file = blankSlides()
      bodyOf(file)
      const found = await existing(me, args.path, args.kind)
      if (found)
        throw conflict(found.path + ' already exists', { id: found.item.id, kind: found.item.kind })
      const { folder, name } = splitPath(args.path)
      const parent = await folderAt(me, folder, args.parents)
      const x = (await command(me, {
        op: 'create',
        kind: args.kind,
        name,
        parent: parent.id,
      })) as Item
      try {
        // A new file starts empty (or, in a mounted folder, blank on disk); its content is version 1 on top.
        const head = (await db.item.findUniqueOrThrow({ where: { id: x.id } })).head
        await saveNative(me, x.id, head, file)
      } catch (e) {
        await command(me, { op: 'trash', id: x.id }).catch(() => {})
        throw e
      }
      return json({ item: await fresh(me, x.id), losses: notes })
    },
  })

  t('update_document', {
    title: 'Update Doc',
    description:
      'Replaces a Doc tab’s content with Markdown, or appends Markdown to it, as a new version. Formatting Markdown can’t express is lost from replaced content; the result lists what changed. Live files can’t be changed.',
    input: z.object({
      item: ref,
      markdown: z.string().max(BODY_LIMIT),
      mode: z.enum(['replace', 'append']).default('replace'),
      tab: z.string().max(200).optional().describe('Tab id or title. Defaults to the first tab.'),
      expected_head: expectedHead,
    }),
    ...write,
    async run(args) {
      const { d, file, version } = await editableNative(me, args.item, 'doc', args.expected_head)
      const doc = structuredClone(file) as DocFile
      const tab = args.tab
        ? doc.tabs.find((t) => t.id === args.tab || t.title === args.tab)
        : doc.tabs[0]
      if (!tab)
        throw new Fault('No tab matches ' + JSON.stringify(args.tab), 404, 'unavailable', {
          tabs: doc.tabs.map((t) => ({ id: t.id, title: t.title })),
        })
      const taken = doc.tabs.flatMap((t) => blockIds(t.doc))
      const parsed = parseDoc(args.markdown, taken)
      const losses = importLosses(args.markdown)
      if (args.mode === 'replace') {
        losses.push(...replacementLosses(tab.doc, await anchoredIn(d.item.id, tab.id)))
        tab.doc = parsed
      } else {
        const current = tab.doc.content ?? []
        const blank =
          current.length === 1 && current[0].type === 'paragraph' && !current[0].content?.length
        tab.doc = { ...tab.doc, content: [...(blank ? [] : current), ...parsed.content!] }
      }
      await saveNative(me, d.item.id, version, doc)
      return json({ item: await fresh(me, d.item.id), tab: { id: tab.id, title: tab.title }, losses })
    },
  })

  t('write_sheet', {
    title: 'Write Sheet cells',
    description:
      'Writes a block of values into a Sheet as a new version, with its top-left cell at start. Strings starting with "=" are formulas unless literal is set; null clears a cell. add_tab writes to a new tab. Returns the computed values. Live files can’t be changed.',
    input: z.object({
      item: ref,
      values: z.array(z.array(cellValue).max(500)).min(1).max(10_000).describe('Rows of cell values'),
      start: z.string().max(200).default('A1').describe('Top-left cell, such as B2 or Budget!B2'),
      tab: z.string().max(100).optional().describe('Tab name. Defaults to the first visible tab.'),
      add_tab: z.string().max(100).optional().describe('Name of a new tab to add and write to'),
      literal: z.boolean().default(false).describe('Store text starting with "=" as text'),
      expected_head: expectedHead,
    }),
    ...write,
    async run(args) {
      const { d, file, version } = await editableNative(me, args.item, 'sheet', args.expected_head)
      const r = writeSheet(file as SheetFile, {
        tab: args.tab,
        addTab: args.add_tab,
        start: args.start,
        values: args.values,
        literal: args.literal,
      })
      if (r.changed || args.add_tab !== undefined) await saveNative(me, d.item.id, version, r.file)
      const { rows } = readSheet(r.file, { range: r.range, mode: 'values' })
      return json({ item: await fresh(me, d.item.id), range: r.range, changed: r.changed, values: rows })
    },
  })

  t('rename_item', {
    title: 'Rename',
    description: 'Renames an item.',
    input: z.object({ item: ref, name: z.string().min(1).max(180) }),
    ...idempotent,
    async run({ item, name }) {
      const id = await itemRef(me, item)
      await command(me, { op: 'rename', id, name })
      return json({ item: await fresh(me, id) })
    },
  })

  t('move_item', {
    title: 'Move',
    description:
      'Moves an item into a folder (or the top of My Drive). Moving changes who can see it: it takes on the new folder’s sharing. Moves between My Drive and a mounted folder, or between mounted folders, run in the background; the result has a transfer to check with get_transfer.',
    input: z.object({
      item: ref,
      destination: ref.describe('The folder to move into'),
      if_exists: conflictMode,
    }),
    ...write,
    async run({ item, destination: to, if_exists }) {
      const src = await describe(me, await itemRef(me, item))
      const dest = await destination(me, to)
      const x = src.item
      if (!x.mount && !dest.mount) {
        await command(me, { op: 'move', id: x.id, parent: dest.id, edit: true })
        return json({ item: await fresh(me, x.id) })
      }
      if (x.mount && x.mount === dest.mount) {
        const moved = (await command(me, {
          op: 'move',
          id: x.id,
          parent: dest.id,
          value: if_exists,
        })) as Item
        return json({ item: await fresh(me, moved.id) })
      }
      const transfer = (await command(me, {
        op: 'moveTo',
        ids: [x.id],
        parent: dest.id,
        value: if_exists,
      })) as TransferInfo
      return json({ transfer })
    },
  })

  t('copy_item', {
    title: 'Copy',
    description:
      'Copies an item: next to the original (with name), or into another folder. Copies between My Drive and a mounted folder, or into another folder of a mounted folder, run in the background; the result has a transfer to check with get_transfer.',
    input: z.object({
      item: ref,
      destination: ref
        .optional()
        .describe('The folder to copy into. Defaults to the original’s folder.'),
      name: z.string().min(1).max(180).optional().describe('Name of a copy made in the same storage'),
      if_exists: conflictMode,
    }),
    ...write,
    async run(args) {
      const src = await describe(me, await itemRef(me, args.item))
      const x = src.item
      const dest = args.destination
        ? await destination(me, args.destination)
        : { id: x.parent, mount: x.mount, path: '' }
      const here = dest.id === x.parent
      if (!x.mount && !dest.mount) {
        if (x.kind === 'folder')
          throw new Fault('Folders can’t be copied within My Drive yet', 400, 'invalid')
        const copy = (await command(me, {
          op: 'copy',
          id: x.id,
          name: args.name ?? 'Copy of ' + x.name,
        })) as Item
        if (!here)
          await command(me, { op: 'move', id: copy.id, parent: dest.id, edit: true }).catch(
            async (e) => {
              await command(me, { op: 'trash', id: copy.id }).catch(() => {})
              throw e
            },
          )
        return json({ item: await fresh(me, copy.id) })
      }
      if (x.mount && x.mount === dest.mount && here) {
        const copy = (await command(me, { op: 'copy', id: x.id, name: args.name ?? '' })) as Item
        return json({ item: await fresh(me, copy.id) })
      }
      if (args.name)
        throw new Fault('A name can only be given to a copy made in the same folder', 400, 'invalid')
      const transfer = (await command(me, {
        op: 'copyTo',
        ids: [x.id],
        parent: dest.id,
        value: args.if_exists,
      })) as TransferInfo
      return json({ transfer })
    },
  })

  t('get_transfer', {
    title: 'Transfer status',
    description:
      'Progress of a background copy or move started by copy_item or move_item: state (planning, copying, finishing, done, failed, canceled), counts and any error.',
    input: z.object({ id: z.string().min(1).max(100) }),
    async run({ id }) {
      const rows = (await command(me, { op: 'transfers' })) as TransferInfo[]
      const transfer = rows.find((r) => r.id === id)
      if (!transfer) throw new Fault('Transfer unavailable', 404, 'unavailable')
      return json({ transfer })
    },
  })

  t('trash_item', {
    title: 'Move to trash',
    description:
      'Moves an item to the trash. It can be restored with restore_item; agents can’t delete permanently. Public links to it stop working. Published sites, and folders holding one, can only be trashed by the person, because trash takes a site offline.',
    input: z.object({ item: ref }),
    scope: 'drive.write',
    writes: { destructive: true, idempotent: true },
    async run({ item }) {
      const id = await itemRef(me, item)
      await keepSitesLive(id, 'trash')
      await command(me, { op: 'trash', id })
      return json({ item: await fresh(me, id) })
    },
  })

  t('restore_item', {
    title: 'Restore from trash',
    description:
      'Restores an item from the trash to where it was. Published sites in trash can only be restored by the person, because restoring puts them back online.',
    input: z.object({ item: ref }),
    ...idempotent,
    async run({ item }) {
      const id = await itemRef(me, item)
      await keepSitesLive(id, 'restore')
      await command(me, { op: 'restore', id })
      return json({ item: await fresh(me, id) })
    },
  })

  t('star_item', {
    title: 'Star',
    description: 'Stars or unstars an item, for the person only.',
    input: z.object({ item: ref, starred: z.boolean().default(true) }),
    ...idempotent,
    async run({ item, starred }) {
      const id = await itemRef(me, item)
      await command(me, { op: 'star', id, edit: starred })
      return json({ item: await fresh(me, id) })
    },
  })

  t('set_tags', {
    title: 'Set tags',
    description: 'Replaces an item’s tags (up to 20). An empty list removes them all.',
    input: z.object({
      item: ref,
      tags: z
        .array(
          z
            .string()
            .trim()
            .min(1)
            .max(50)
            .regex(/^[^,]+$/, 'Tags can’t contain commas'),
        )
        .max(20),
    }),
    ...idempotent,
    async run({ item, tags }) {
      const id = await itemRef(me, item)
      await command(me, { op: 'tag', id, value: tags.join(',') })
      return json({ item: await fresh(me, id) })
    },
  })

  t('restore_version', {
    title: 'Restore version',
    description:
      'Makes an earlier version the current one, as a new version; the current content stays in history. Live files restore from their own history in DevDrive.',
    input: z.object({
      item: ref,
      version: z.int().min(1).describe('Version number from list_versions'),
      expected_head: expectedHead,
    }),
    ...write,
    async run({ item, version, expected_head }) {
      const d = await describe(me, await itemRef(me, item))
      if (d.item.live) throw conflict(LIVE)
      checkHead(d.item, expected_head)
      if (version === d.item.head) throw new Fault('This is already the current version', 400, 'invalid')
      await command(me, { op: 'restoreVersion', id: d.item.id, base: version, head: d.item.head })
      return json({ item: await fresh(me, d.item.id) })
    },
  })

  t('label_version', {
    title: 'Name version',
    description: 'Names a version, or removes its name with an empty label.',
    input: z.object({
      item: ref,
      version: z.int().min(1),
      label: z.string().max(120),
    }),
    ...idempotent,
    async run({ item, version, label }) {
      const id = await itemRef(me, item)
      const r = (await command(me, { op: 'label', id, base: version, value: label })) as {
        number: number
        label: string | null
      }
      return json({ version: r.number, label: r.label })
    },
  })

  const comment = (c: CommentInfo) => ({
    id: c.id,
    author: c.author,
    text: c.text,
    thread: c.thread,
    resolved: c.resolved,
    created: c.created,
  })

  t('add_comment', {
    title: 'Comment',
    description:
      'Adds a comment to an item, for its people to read in DevDrive. Comments aren’t attached to a place in the content.',
    input: z.object({ item: ref, text: z.string().trim().min(1).max(5000) }),
    ...write,
    async run({ item, text }) {
      const id = await itemRef(me, item)
      const c = (await command(me, { op: 'comment', id, value: text })) as CommentInfo
      return json({ comment: comment(c) })
    },
  })

  t('reply_comment', {
    title: 'Reply to comment',
    description: 'Replies to a comment thread (use a comment id from list_comments).',
    input: z.object({
      item: ref,
      comment: z.string().min(1).max(100),
      text: z.string().trim().min(1).max(5000),
    }),
    ...write,
    async run({ item, comment: thread, text }) {
      const id = await itemRef(me, item)
      const c = (await command(me, { op: 'comment', id, value: text, thread })) as CommentInfo
      return json({ comment: comment(c) })
    },
  })

  t('resolve_comment', {
    title: 'Resolve comment',
    description: 'Resolves a comment thread, or reopens it with resolved false.',
    input: z.object({
      item: ref,
      comment: z.string().min(1).max(100),
      resolved: z.boolean().default(true),
    }),
    ...idempotent,
    async run({ item, comment: id, resolved }) {
      const c = (await command(me, {
        op: 'resolve',
        id: await itemRef(me, item),
        comment: id,
        edit: resolved,
      })) as CommentInfo
      return json({ comment: comment(c) })
    },
  })
}
