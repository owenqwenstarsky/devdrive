// liveCommand against an in-memory stand-in for the Prisma transaction: no database, fixed IDs.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { User } from '@prisma/client'
import type { Tx } from '../../database/src/client'
import { fixtures, future } from '../../editors/src/fixtures'
import { set } from '../../editors/src/model/ops'
import type { SheetFile } from '../../editors/src/model/v2'
import type { NodeInfo } from './policy'
import {
  liveCommand,
  materializeRoom,
  registerRoomSignals,
  roomSignals,
  seedBody,
  type StoredRoom,
} from './live'

type Row = Record<string, any>
type File = NodeInfo & { kind: string; head: number; live: boolean; name: string }
const world = vi.hoisted(() => ({ files: new Map<string, unknown>(), quota: true }))
vi.mock('./access', async (orig) => {
  const real = await orig<typeof import('./access')>()
  const { capabilities, Fault } = await import('./policy')
  return {
    ...real,
    capable: async (_tx: unknown, user: string, id: string) => {
      const f = world.files.get(id) as File | undefined
      const caps = f ? capabilities([f], user) : null
      if (!f || !caps!.view) throw new Fault('Item unavailable', 404)
      return { item: { ...f }, caps, path: [f] }
    },
    quota: async () => ({ allowed: world.quota }),
    event: async () => {},
  }
})

const users = {
  owner: 'u-owner',
  editor: 'u-editor',
  commenter: 'u-commenter',
  viewer: 'u-viewer',
  none: 'u-none',
}
type Role = keyof typeof users
const me = (role: Role) => ({ id: users[role], handle: role }) as User
const ID = 'f1'

let tables: Record<string, Row[]>
let signals: string[]
const key = (where: Row) => {
  if (where.item_number) return { item: where.item_number.item, number: where.item_number.number }
  if (where.type_key) return where.type_key
  return where
}
function matches(row: Row, where: Row = {}) {
  return Object.entries(key(where)).every(([k, v]) => {
    if (v && typeof v === 'object') {
      const o = v as Row
      if ('lt' in o && !(row[k] < o.lt)) return false
      if ('lte' in o && !(row[k] <= o.lte)) return false
      if ('gt' in o && !(row[k] > o.gt)) return false
      return true
    }
    return row[k] === v
  })
}
function table(name: string) {
  const t = () => (tables[name] ??= [])
  return {
    create: async ({ data }: Row) => void t().push({ ...data }),
    findUnique: async ({ where }: Row) => {
      const r = t().find((x) => matches(x, where))
      return r ? { ...r } : null
    },
    findMany: async ({ where }: Row) =>
      t()
        .filter((x) => matches(x, where))
        .sort((a, b) => a.seq - b.seq)
        .map((x) => ({ ...x })),
    update: async ({ where, data }: Row) => {
      const r = t().find((x) => matches(x, where))
      if (!r) throw new Error('No ' + name)
      Object.assign(r, data)
      if (name === 'item') Object.assign(world.files.get(r.id) as object, data)
      return { ...r }
    },
    upsert: async ({ where, create, update }: Row) => {
      const r = t().find((x) => matches(x, where))
      if (r) Object.assign(r, update)
      else t().push({ ...create })
    },
    deleteMany: async ({ where }: Row) => {
      const keep = t().filter((x) => !matches(x, where))
      const count = t().length - keep.length
      tables[name] = keep
      return { count }
    },
  }
}
const tx = new Proxy({}, { get: (_t, name: string) => table(name) }) as unknown as Tx
const run = (role: Role, op: string, body: Row) => liveCommand(tx, me(role), op, { id: ID, ...body })

function file(over: Partial<File> = {}): File {
  return {
    id: ID,
    parent: null,
    owner: users.owner,
    trashed: null,
    kind: 'sheet',
    head: 1,
    live: false,
    name: 'Budget',
    grants: [
      { user: users.editor, edit: true },
      { user: users.commenter, edit: false, comment: true },
      { user: users.viewer, edit: false },
    ],
    ...over,
  }
}

/** Append a room update the way apps/collab persistence does. */
function append(cellValue: string) {
  const room = tables.editorRoom[0]
  const snap = JSON.parse(room.snapshot) as SheetFile
  const tab = snap.tabs[0]
  const seq = room.seq + 1
  tables.editorUpdate.push({
    item: ID,
    generation: room.generation,
    seq,
    ops: JSON.stringify({
      ops: [set(['tabs', tab.id, 'cells', tab.rows[0] + ':' + tab.cols[0]], { v: cellValue })],
    }),
  })
  room.seq = seq
}
const cell = (body: string) => {
  const f = JSON.parse(body) as SheetFile
  return f.tabs[0].cells[f.tabs[0].rows[0] + ':' + f.tabs[0].cols[0]]?.v
}

beforeEach(() => {
  tables = {
    item: [file()],
    revision: [{ item: ID, number: 1, body: JSON.stringify(fixtures.sheet.existing), format: 1 }],
    editorRoom: [],
    editorUpdate: [],
    job: [],
  }
  world.files.clear()
  world.files.set(ID, file())
  world.quota = true
  signals = []
  delete process.env.DEVDRIVE_EDITOR_FLAGS
  registerRoomSignals({
    reload: (i) => void signals.push('reload:' + i),
    revoke: () => {},
    review: () => {},
    checkpoint: (i, head, seq) => void signals.push(`checkpoint:${i}:${head}:${seq}`),
  })
})

describe('live editing commands', () => {
  test.each([
    ['owner', 'ok'],
    ['editor', 'ok'],
    ['commenter', 403],
    ['viewer', 403],
    ['none', 404],
  ] as const)('turning live editing on as %s', async (role, expected) => {
    const r = await run(role, 'live', { edit: true }).then(
      () => 'ok',
      (e) => e.status,
    )
    expect(r).toBe(expected)
    expect(tables.editorRoom).toHaveLength(expected === 'ok' ? 1 : 0)
  })

  test('the room is seeded once from the migrated head', async () => {
    expect(await run('editor', 'live', { edit: true })).toEqual({
      live: true,
      generation: 1,
      seq: 0,
      checkpoint: 0,
      base: 1,
    })
    const room = tables.editorRoom[0]
    expect(JSON.parse(room.snapshot)).toMatchObject({ version: 2, kind: 'sheet' })
    expect(world.files.get(ID)).toMatchObject({ live: true })
    expect(signals).toEqual(['reload:' + ID])
    // Turning it on again returns the running room instead of reseeding.
    append('changed')
    expect(await run('owner', 'live', { edit: true })).toMatchObject({ generation: 1, seq: 1 })
    expect(await run('viewer', 'liveState', {})).toEqual({
      live: true,
      generation: 1,
      seq: 1,
      checkpoint: 0,
      base: 1,
    })
  })

  test('the collab flag and file kind are respected', async () => {
    process.env.DEVDRIVE_EDITOR_FLAGS = 'sheet:collab=0'
    await expect(run('owner', 'live', { edit: true })).rejects.toMatchObject({
      status: 409,
      code: 'unavailable',
    })
    world.files.set(ID, file({ kind: 'file' }))
    await expect(run('owner', 'live', { edit: true })).rejects.toMatchObject({ status: 400 })
  })

  test('turning live editing off requires the latest state saved as a version', async () => {
    await run('owner', 'live', { edit: true })
    append('A')
    await expect(run('owner', 'live', { edit: false })).rejects.toMatchObject({
      status: 409,
      details: { seq: 1, checkpoint: 0 },
    })
    expect(tables.editorRoom).toHaveLength(1)
    expect(await run('editor', 'checkpoint', { label: 'Week 1' })).toEqual({
      number: 2,
      seq: 1,
      generation: 1,
    })
    const rev = tables.revision.find((r) => r.number === 2)!
    expect(rev).toMatchObject({ format: 2, label: 'Week 1', author: users.editor })
    expect(cell(rev.body)).toBe('A')
    expect(tables.job).toEqual([{ type: 'index', key: ID + ':2' }])
    expect(signals).toContain(`checkpoint:${ID}:2:1`)
    // Nothing new: saving again keeps the head.
    expect(await run('editor', 'checkpoint', {})).toEqual({ number: 2, seq: 1, generation: 1 })
    expect(await run('owner', 'live', { edit: false })).toEqual({ live: false })
    expect(tables.editorRoom).toEqual([])
    expect(tables.editorUpdate).toEqual([])
    expect(world.files.get(ID)).toMatchObject({ live: false, head: 2 })
  })

  test('checkpoints respect quota and need edit access', async () => {
    await run('owner', 'live', { edit: true })
    append('A')
    await expect(run('commenter', 'checkpoint', {})).rejects.toMatchObject({ status: 403 })
    world.quota = false
    await expect(run('owner', 'checkpoint', {})).rejects.toMatchObject({ status: 409, code: 'quota' })
    expect(tables.revision).toHaveLength(1)
  })

  test('restoring saves the current state, then starts a new generation', async () => {
    await run('owner', 'live', { edit: true })
    append('A')
    expect(await run('owner', 'liveRestore', { base: 1 })).toEqual({ number: 3, generation: 2, seq: 0 })
    const [, before, restored] = tables.revision
    expect(before).toMatchObject({ number: 2, label: 'Before restoring version 1' })
    expect(cell(before.body)).toBe('A')
    expect(restored).toMatchObject({ number: 3, label: 'Restored version 1', format: 2 })
    expect(tables.editorRoom[0]).toMatchObject({ generation: 2, seq: 0, base: 3, checkpoint: 0 })
    // The previous generation's updates are kept for recovery.
    expect(tables.editorUpdate.map((u) => u.generation)).toEqual([1])
    expect(signals.at(-1)).toBe('reload:' + ID)
    await expect(run('owner', 'liveRestore', { base: 9 })).rejects.toMatchObject({ status: 400 })
  })

  test('commands for a file that is not live are refused', async () => {
    await expect(run('owner', 'checkpoint', {})).rejects.toMatchObject({ status: 409 })
    await expect(run('owner', 'liveRestore', { base: 1 })).rejects.toMatchObject({ status: 409 })
    expect(await run('owner', 'live', { edit: false })).toEqual({ live: false })
    expect(await run('viewer', 'liveState', {})).toEqual({ live: false })
  })
})

describe('pure helpers', () => {
  test('seedBody migrates v1, starts blank files and refuses future formats', () => {
    const seeded = seedBody(JSON.stringify(fixtures.doc.existing), 'doc', { file: ID, revision: 1 })
    expect(seeded.file).toMatchObject({ version: 2, kind: 'doc' })
    expect(seedBody(null, 'slides', { file: ID, revision: 0 }).file).toMatchObject({
      version: 2,
      kind: 'slides',
    })
    expect(() => seedBody(future('doc'), 'doc', { file: ID, revision: 1 })).toThrow(
      expect.objectContaining({ details: { issues: ['Format version 99 needs a newer server'] } }),
    )
    expect(() => seedBody('{"version":1,', 'doc', { file: ID, revision: 1 })).toThrow(
      /Cannot start live editing/,
    )
  })

  test('materializeRoom replays updates and refuses gaps', () => {
    const { body } = seedBody(JSON.stringify(fixtures.sheet.existing), 'sheet', {
      file: ID,
      revision: 1,
    })
    const f = JSON.parse(body) as SheetFile
    const path = ['tabs', f.tabs[0].id, 'cells', f.tabs[0].rows[0] + ':' + f.tabs[0].cols[0]]
    const u = (seq: number, v: string) => ({ seq, ops: JSON.stringify({ ops: [set(path, { v })] }) })
    const room: StoredRoom = { generation: 1, seq: 2, snapshot: body, snapshotSeq: 0 }
    expect(cell(materializeRoom(room, 'sheet', [u(1, 'a'), u(2, 'b')]).body)).toBe('b')
    expect(() => materializeRoom(room, 'sheet', [u(2, 'b')])).toThrow(/incomplete/)
    expect(() => materializeRoom(room, 'sheet', [u(1, 'a')])).toThrow(/incomplete/)
    const bad = { seq: 1, ops: JSON.stringify({ ops: [set(['tabs', 'missing', 'name'], 'x')] }) }
    expect(() => materializeRoom({ ...room, seq: 1 }, 'sheet', [bad])).toThrow(/cannot be replayed/)
  })

  test('room signals default to no-ops', () => {
    registerRoomSignals(null)
    expect(() => roomSignals().reload('x')).not.toThrow()
  })
})
