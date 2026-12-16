// Shared in-memory fixtures for live room tests: deterministic files, a server over memory
// persistence, and clients that mirror what a session does with a provider.
import { applyOps, type Op } from '../../../packages/editors/src/model/ops'
import { defaultPage, defaultStyles, defaultTheme } from '../../../packages/editors/src/model/defaults'
import type { DocFile, NativeFile, SheetFile, SlidesFile } from '../../../packages/editors/src/model/v2'
import type { EditorKind } from '../../../packages/editors/src/model/flags'
import type { LiveSession } from '../../../packages/editors/src/session/types'
import {
  connectLive,
  type ConnectOptions,
  type LiveProvider,
} from '../../../packages/editors/src/collab/provider'
import { MemoryNetwork, memoryTransport } from '../../../packages/editors/src/collab/transport'
import { CollabServer } from './server'
import { MemoryPersistence } from './persistence'
import type { Limits } from './rooms'

export const ITEM = '00000000-0000-4000-8000-000000000001'

export function sheetFile(): SheetFile {
  return {
    version: 2,
    kind: 'sheet',
    tabs: [
      {
        id: 's1',
        name: 'Sheet1',
        rows: ['r1', 'r2', 'r3'],
        cols: ['c1', 'c2', 'c3'],
        rowProps: {},
        colProps: {},
        cells: { 'r1:c1': { v: '1' }, 'r2:c1': { v: '2' } },
        frozen: { rows: 0, cols: 0 },
        merges: [],
        filterViews: [],
        validations: [],
        conditional: [],
        protected: [],
        charts: [],
        pivots: [],
      },
    ],
    names: [],
    styles: [],
    settings: { locale: 'en-US', iterative: false },
  }
}

export function slidesFile(): SlidesFile {
  const box = (id: string, x: number, group?: string) => ({
    id,
    type: 'shape' as const,
    shape: 'rect' as const,
    x,
    y: 100,
    w: 200,
    h: 100,
    rotation: 0,
    ...(group && { group }),
  })
  return {
    version: 2,
    kind: 'slides',
    size: { width: 1920, height: 1080 },
    theme: defaultTheme(),
    layouts: [],
    slides: [
      {
        id: 'p1',
        objects: [box('o1', 100, 'g1'), box('o2', 400, 'g1'), box('o3', 800)],
        notes: '',
        animations: [],
      },
      { id: 'p2', objects: [box('o4', 100)], notes: '', animations: [] },
    ],
  }
}

export function docFile(text = 'Hello world'): DocFile {
  return {
    version: 2,
    kind: 'doc',
    tabs: [
      {
        id: 't1',
        title: 'Tab 1',
        doc: {
          type: 'doc',
          content: [{ type: 'paragraph', attrs: { id: 'b1' }, content: [{ type: 'text', text }] }],
        },
      },
    ],
    page: defaultPage('paged'),
    styles: defaultStyles(),
  }
}

export function room(file: NativeFile, limits: Partial<Limits> = {}) {
  const store = new MemoryPersistence()
  store.seed({
    item: ITEM,
    kind: file.kind as EditorKind,
    owner: 'alice',
    generation: 1,
    base: 1,
    snapshot: JSON.stringify(file),
  })
  store.grant('alice', ITEM, { edit: true, owner: true, handle: 'alice' })
  store.grant('bob', ITEM, { edit: true, handle: 'bob' })
  store.grant('carol', ITEM, { edit: true, handle: 'carol' })
  store.grant('vic', ITEM, { edit: false, handle: 'vic' })
  const server = new CollabServer({ persistence: store, limits, accessTtl: 0 })
  return { store, server }
}

export type Client = {
  model: NativeFile
  state: LiveSession | null
  provider: LiveProvider
  net: MemoryNetwork
  resets: number
  recovered: NativeFile[]
  access: boolean[]
  reviews: number
  /** Apply a local edit the way a session does: to its model, then to the room. */
  edit: (ops: Op[]) => void
}

let counter = 0
export function client(
  server: CollabServer,
  user: string,
  base: NativeFile,
  extra: Partial<ConnectOptions> & { net?: MemoryNetwork; id?: string } = {},
): Client {
  const net = extra.net ?? new MemoryNetwork()
  const c = {
    model: base,
    state: null,
    resets: 0,
    recovered: [],
    access: [],
    reviews: 0,
    net,
  } as unknown as Client
  c.provider = connectLive({
    item: ITEM,
    kind: base.kind as EditorKind,
    client: extra.id ?? user + '-' + ++counter,
    user: { id: user, handle: user },
    base,
    head: 1,
    transport: memoryTransport(server, user, net),
    onRemote: (ops) => (c.model = applyOps(c.model, ops).root),
    onState: (s) => (c.state = s),
    onReset: (file) => {
      c.model = file
      c.resets++
    },
    onRecovery: (m) => c.recovered.push(m),
    onAccess: (edit) => c.access.push(edit),
    onReview: () => c.reviews++,
    backoff: { base: 1, max: 5 },
    timing: { gap: 20, watchdog: 60_000 },
    random: () => 0.5,
    ...extra,
  })
  c.edit = (ops) => {
    c.model = applyOps(c.model, ops).root
    c.provider.send(ops)
  }
  return c
}

/** Let microtasks and short timers run until the system is quiet. */
export async function settle(rounds = 40) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 1))
}
