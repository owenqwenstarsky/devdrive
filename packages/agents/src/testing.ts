// Test harness for the agents package (not shipped): MCP requests through the real handler, and
// fixtures in the in-memory database, host filesystem and blob store. Test files mock the database
// client, node:fs and yauzl; managed blobs live in a map shared with those mocks.
import { expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { memory } from '../../database/src/memory'
import { setup, user, type Who } from '../../storage/src/fixture'
import type { MemoryFs } from '../../storage/src/memory'
import { manage, type Summary } from '../../domain/src/mounts'
import { blankDoc, blankSheet, blankSlides } from '../../editors/src/model/defaults'
import type { NativeFile } from '../../editors/src/model/v2'
import type { RichNode } from '../../editors/src/model/richtext'
import { mcpHandler } from './server'

const KEY = Symbol.for('devdrive.test.blobs')
/** My Drive file contents by blob path, shared with the test file's node:fs mock. */
export const blobs: Map<string, Buffer> = ((globalThis as { [KEY]?: Map<string, Buffer> })[KEY] ??=
  new Map())

export let fs: MemoryFs
/** Fresh database, host filesystem, blobs and rate limits. Call in beforeEach. */
export function reset() {
  fs = setup()
  blobs.clear()
  ;(globalThis as { [k: symbol]: Map<string, number[]> | undefined })[
    Symbol.for('devdrive.auth.attempts')
  ]?.clear()
}

/* ───────────── MCP over the handler ───────────── */

export const META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {},
}
export async function rpc(
  who: Who,
  method: string,
  params: object,
  scopes = ['drive.read'],
  name?: string,
  client = 'agent',
) {
  const agent = { user: user(who), clientId: client, scopes, expiresAt: new Date(Date.now() + 3600000) }
  const r = await mcpHandler().fetch(
    new Request('https://drive.test/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': method,
        ...(name && { 'mcp-name': name }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: META } }),
    }),
    {
      authInfo: {
        token: 't',
        clientId: client,
        scopes,
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        extra: { agent },
      },
    },
  )
  const text = await r.text()
  return { status: r.status, headers: r.headers, body: text ? JSON.parse(text) : null }
}
export type Result = {
  content: { type: string; text?: string; data?: string; mimeType?: string; uri?: string }[]
  structuredContent?: any
  isError?: boolean
}
export async function call(
  who: Who,
  tool: string,
  args: object = {},
  scopes = ['drive.read'],
): Promise<Result> {
  const { body } = await rpc(who, 'tools/call', { name: tool, arguments: args }, scopes, tool)
  if (body.error) throw new Error(JSON.stringify(body.error))
  return body.result
}
export async function data(who: Who, tool: string, args: object = {}, scopes?: string[]) {
  const r = await call(who, tool, args, scopes)
  if (r.isError) throw new Error(r.content[0].text)
  return r.structuredContent
}
export async function failure(who: Who, tool: string, args: object = {}, scopes?: string[]) {
  const r = await call(who, tool, args, scopes)
  expect(r.isError).toBe(true)
  return JSON.parse(r.content[0].text!) as { error: string; code?: string; hint?: string; details?: any }
}

/* ───────────── Fixtures ───────────── */

export async function make(owner: Who, name: string, kind = 'file', parent: string | null = null) {
  return memory.db.item.create({ data: { owner, name, kind, parent, live: false } })
}
export async function version(id: string, content: string | Buffer, label?: string) {
  const x = await memory.db.item.findUnique({ where: { id } })
  const key = randomUUID(),
    buf = Buffer.from(content)
  blobs.set('/data/files/' + key, buf)
  await memory.db.revision.create({
    data: {
      item: id,
      number: x.head + 1,
      size: BigInt(buf.length),
      key,
      author: x.owner,
      label: label ?? null,
    },
  })
  return memory.db.item.update({ where: { id }, data: { head: x.head + 1, size: BigInt(buf.length) } })
}
export async function put(
  owner: Who,
  name: string,
  content: string | Buffer,
  parent: string | null = null,
) {
  return version((await make(owner, name, 'file', parent)).id, content)
}
export async function save(id: string, file: NativeFile) {
  const x = await memory.db.item.findUnique({ where: { id } })
  const body = JSON.stringify(file)
  await memory.db.revision.create({
    data: { item: id, number: x.head + 1, size: BigInt(body.length), body, format: 2, author: x.owner },
  })
  return memory.db.item.update({ where: { id }, data: { head: x.head + 1 } })
}
export async function native(owner: Who, name: string, file: NativeFile, parent: string | null = null) {
  return save((await make(owner, name, file.kind, parent)).id, file)
}
export const para = (text: string): RichNode => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
})
export const doc = (...texts: string[]) => {
  const file = blankDoc()
  file.tabs[0].doc = { type: 'doc', content: texts.map(para) }
  return file
}
export const share = (item: string, who: Who, edit = false) =>
  memory.db.grant.create({ data: { item, user: who, edit, comment: false } })
export async function mount(): Promise<Summary> {
  const lib = '/mounts/media/library'
  fs.dir(lib)
  fs.file(lib + '/notes.txt', 'hello\nmounted')
  fs.dir(lib + '/photos')
  fs.file(lib + '/photos/cat.png', 'png')
  return manage(user('admin'), {
    op: 'register',
    root: 'media',
    path: 'library',
    name: 'Library',
    capacityBytes: 1e12,
    writable: true,
    members: [
      { user: 'editor', edit: true },
      { user: 'viewer', edit: false },
    ],
  }) as Promise<Summary>
}
/** Ed's drive: /Reports (notes.md, Plan doc), Budget sheet, Deck slides, a picture and a binary. */
export async function drive() {
  const reports = await make('editor', 'Reports', 'folder')
  const notes = await put('editor', 'notes.md', 'line 1\nline 2\nline 3\nline 4\n', reports.id)
  const plan = await native('editor', 'Plan', doc('Hello plan'), reports.id)
  const sheet = blankSheet()
  sheet.tabs[0].cells[sheet.tabs[0].rows[0] + ':' + sheet.tabs[0].cols[0]] = { v: 'Total' }
  sheet.tabs[0].cells[sheet.tabs[0].rows[0] + ':' + sheet.tabs[0].cols[1]] = { v: '=2+3' }
  const budget = await native('editor', 'Budget', sheet)
  const deck = await native('editor', 'Deck', blankSlides())
  const photo = await put('editor', 'photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  const bin = await put('editor', 'data.bin', Buffer.from([1, 0, 2]))
  return { reports, notes, plan, budget, deck, photo, bin }
}
