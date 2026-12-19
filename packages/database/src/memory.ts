// In-memory stand-in for the Prisma client, for code-level tests only. It implements the
// query subset used by the domain, storage and worker modules. It never touches a database.
import { randomUUID } from 'node:crypto'

type Row = Record<string, any>
type Spec = {
  key: string[]
  unique?: string[][]
  defaults?: () => Row
  updatedAt?: string
}
const models: Record<string, Spec> = {
  user: {
    key: ['id'],
    unique: [['email'], ['handle']],
    defaults: () => ({ admin: false, quota: null, name: '', emailVerified: true }),
  },
  instance: {
    key: ['id'],
    defaults: () => ({
      id: 1,
      name: 'DevDrive',
      quota: 0n,
      retention: 30,
      banner: '',
      agents: true,
      sites: true,
      youtube: true,
    }),
  },
  item: {
    key: ['id'],
    defaults: () => ({
      id: randomUUID(),
      parent: null,
      tags: [],
      size: 0n,
      head: 0,
      trashed: null,
      updated: new Date(),
      mount: null,
    }),
    updatedAt: 'updated',
  },
  grant: { key: ['item', 'user'] },
  // OAuth (better-auth oauth-provider): enough for agent client housekeeping.
  oauthClient: { key: ['id'], unique: [['clientId']], defaults: () => ({ id: randomUUID() }) },
  oauthAccessToken: {
    key: ['id'],
    defaults: () => ({ id: randomUUID(), revoked: null, resources: [], scopes: [] }),
  },
  oauthRefreshToken: {
    key: ['id'],
    defaults: () => ({ id: randomUUID(), revoked: null, resources: [], scopes: [] }),
  },
  oauthConsent: { key: ['id'], defaults: () => ({ id: randomUUID() }) },
  oauthClientResource: { key: ['id'], defaults: () => ({ id: randomUUID() }) },
  favorite: { key: ['user', 'item'] },
  credential: { key: ['id'], defaults: () => ({ write: false }) },
  revision: {
    key: ['item', 'number'],
    unique: [['item', 'request']],
    defaults: () => ({
      created: new Date(),
      key: null,
      body: null,
      digest: null,
      label: null,
      format: null,
      request: null,
      mount: null,
      path: null,
    }),
  },
  draft: {
    key: ['item', 'user', 'session'],
    defaults: () => ({ session: 'legacy', sequence: 0, format: 1, device: '', created: new Date() }),
    updatedAt: 'updated',
  },
  upload: {
    key: ['id'],
    defaults: () => ({ id: randomUUID(), offset: 0n, result: null, item: null, parent: null }),
    updatedAt: 'updated',
  },
  change: {
    key: ['id'],
    defaults: () => ({ created: new Date(), item: null, mount: null, via: null }),
  },
  job: {
    key: ['id'],
    unique: [['type', 'key']],
    defaults: () => ({ id: randomUUID(), attempts: 0, due: new Date(), lease: null, failed: false }),
  },
  shareLink: { key: ['id'], defaults: () => ({ created: new Date(), creator: null }) },
  preview: { key: ['item'] },
  comment: { key: ['id'], defaults: () => ({ id: randomUUID(), created: new Date() }) },
  notification: {
    key: ['id'],
    defaults: () => ({ id: randomUUID(), created: new Date(), read: null, actor: null, note: null }),
  },
  preference: { key: ['user'], defaults: () => ({ notify: 'mentions' }) },
  transfer: {
    key: ['id'],
    defaults: () => ({
      id: randomUUID(),
      destination: null,
      conflict: 'keep',
      state: 'planning',
      files: 0,
      folders: 0,
      bytes: 0n,
      doneFiles: 0,
      doneBytes: 0n,
      skipped: 0,
      error: null,
      via: null,
      created: new Date(),
      updated: new Date(),
    }),
    updatedAt: 'updated',
  },
  transferEntry: {
    key: ['transfer', 'seq'],
    defaults: () => ({
      parent: null,
      item: null,
      mount: null,
      path: null,
      device: null,
      inode: null,
      size: 0n,
      expanded: false,
      state: 'pending',
      result: null,
      staging: null,
    }),
  },
  mount: {
    key: ['id'],
    unique: [['item'], ['root', 'path']],
    defaults: () => ({
      id: randomUUID(),
      writable: false,
      hidden: false,
      watch: true,
      retention: 30,
      disabled: false,
      available: true,
      error: null,
      seen: new Date(),
      checked: new Date(),
      retries: 0,
      scanned: null,
      trashBytes: 0n,
      links: false,
      versions: true,
      versionCount: 30,
      versionDays: 30,
      versionShare: 10,
      versionBytes: 0n,
      sync: true,
      created: new Date(),
    }),
  },
  mountGrant: { key: ['mount', 'user'], defaults: () => ({ edit: false }) },
  // Live editing rooms and Git repositories: enough for reading them.
  editorRoom: {
    key: ['item'],
    defaults: () => ({ generation: 1, seq: 0, snapshotSeq: 0, checkpoint: 0, updated: new Date() }),
    updatedAt: 'updated',
  },
  editorUpdate: { key: ['item', 'generation', 'seq'], defaults: () => ({ created: new Date() }) },
  repository: { key: ['item'], unique: [['remote']], defaults: () => ({ protected: false }) },
  queueEntry: { key: ['id'], defaults: () => ({ merged: null, closed: null, created: new Date() }) },
  release: { key: ['id'], defaults: () => ({ id: randomUUID(), created: new Date() }) },
  site: {
    key: ['id'],
    unique: [['owner', 'slug']],
    defaults: () => ({
      id: randomUUID(),
      draft: '',
      draftBytes: 0,
      digest: '',
      live: null,
      created: new Date(),
    }),
    updatedAt: 'edited',
  },
  siteVersion: { key: ['site', 'number'], defaults: () => ({ via: null, created: new Date() }) },
  mountedEntry: {
    key: ['item'],
    defaults: () => ({
      size: 0n,
      mode: 0,
      scanned: null,
      missing: null,
      repo: null,
      digest: null,
      hashed: null,
    }),
  },
  mountTrashEntry: {
    key: ['id'],
    unique: [['item']],
    defaults: () => ({ size: 0n, deleted: new Date(), parent: null }),
  },
  mountScan: {
    key: ['id'],
    defaults: () => ({
      id: randomUUID(),
      started: new Date(),
      finished: null,
      directories: 0,
      entries: 0,
      error: null,
    }),
  },
  mountOperation: {
    key: ['id'],
    defaults: () => ({
      id: randomUUID(),
      state: 'pending',
      error: null,
      item: null,
      source: null,
      target: null,
      version: null,
      created: new Date(),
      updated: new Date(),
    }),
    updatedAt: 'updated',
  },
  // YouTube archive.
  youtubeConfig: {
    key: ['id'],
    defaults: () => ({
      id: 1,
      concurrency: 2,
      pauseMin: 5,
      pauseMax: 20,
      requestPause: 1,
      rateLimit: null,
      maxBytes: 21474836480n,
      maxSeconds: 43200,
      dailyLimit: 0,
      autoUpdate: true,
      paused: false,
      pausedUntil: null,
      pauseReason: null,
      backoffLevel: 0,
      cookies: null,
      cookiesAt: null,
      cookieCount: 0,
      toolVersion: null,
      toolChecked: null,
      toolError: null,
      ffmpegVersion: null,
      runtime: null,
    }),
  },
  youtubeAsset: { key: ['id'], defaults: () => ({ id: randomUUID(), created: new Date() }) },
  youtubeChannel: {
    key: ['id'],
    defaults: () => ({
      handle: null,
      description: '',
      subscribers: null,
      avatar: null,
      banner: null,
      refreshed: new Date(),
    }),
  },
  youtubeVideo: {
    key: ['id'],
    defaults: () => ({
      channel: null,
      channelName: '',
      description: '',
      published: null,
      approximate: true,
      duration: null,
      kind: 'video',
      liveStatus: null,
      views: null,
      likes: null,
      tags: [],
      chapters: null,
      sponsor: null,
      thumbSmall: null,
      thumb: null,
      info: null,
      comments: null,
      availability: 'public',
      goneSince: null,
      checked: null,
      created: new Date(),
    }),
  },
  youtubeSubtitle: { key: ['video', 'lang', 'auto'] },
  youtubePlaylist: {
    key: ['id'],
    defaults: () => ({ channel: null, description: '', refreshed: new Date() }),
  },
  youtubePlaylistEntry: { key: ['playlist', 'video'], defaults: () => ({ removed: null }) },
  youtubeSource: {
    key: ['id'],
    unique: [['owner', 'kind', 'remote']],
    defaults: () => ({
      id: randomUUID(),
      remote: null,
      title: '',
      folder: null,
      tabs: ['videos', 'streams'],
      backfill: 'none',
      since: null,
      latest: null,
      follow: true,
      preset: 'compatible',
      height: 1080,
      subLangs: [],
      autoSubs: true,
      comments: false,
      sponsor: false,
      include: null,
      exclude: null,
      minSeconds: null,
      maxSeconds: null,
      keepLatest: null,
      keepDays: null,
      watchedDays: null,
      interval: 180,
      paused: false,
      state: 'resolving',
      error: null,
      count: 0,
      checked: null,
      fullChecked: null,
      due: new Date(),
      created: new Date(),
    }),
  },
  youtubeCopy: {
    key: ['id'],
    unique: [['owner', 'video']],
    defaults: () => ({
      id: randomUUID(),
      source: null,
      folder: null,
      item: null,
      mount: null,
      state: 'listed',
      priority: 0,
      preset: 'compatible',
      height: 1080,
      phase: null,
      progress: null,
      speed: null,
      eta: null,
      bytes: null,
      width: null,
      heightPx: null,
      vcodec: null,
      acodec: null,
      error: null,
      reason: null,
      attempts: 0,
      due: new Date(),
      lease: null,
      queued: null,
      finished: null,
      created: new Date(),
    }),
  },
  youtubeProgress: {
    key: ['user', 'video'],
    defaults: () => ({ watched: false }),
    updatedAt: 'updated',
  },
  youtubeSettings: {
    key: ['user'],
    defaults: () => ({
      folder: null,
      preset: 'compatible',
      height: 1080,
      subLangs: ['en'],
      autoSubs: true,
      autoplay: true,
      sponsor: 'off',
      watchedAt: 92,
      paused: false,
    }),
  },
}
// Columns declared BigInt in schema.prisma; Prisma returns them as bigint values.
const bigints: Record<string, string[]> = {
  user: ['quota'],
  instance: ['quota'],
  item: ['size'],
  revision: ['size'],
  upload: ['size', 'offset'],
  mount: ['trashBytes', 'versionBytes'],
  mountedEntry: ['size'],
  mountTrashEntry: ['size'],
  transfer: ['bytes', 'doneBytes'],
  transferEntry: ['size'],
  youtubeConfig: ['maxBytes'],
  youtubeChannel: ['subscribers'],
  youtubeVideo: ['views', 'likes'],
  youtubeCopy: ['bytes'],
}
function coerce(model: string, row: Row) {
  for (const k of bigints[model] || [])
    if (typeof row[k] === 'number' || typeof row[k] === 'string') row[k] = BigInt(row[k])
  return row
}
const relations: Record<string, Record<string, { model: string; field: string }>> = {
  item: { grants: { model: 'grant', field: 'item' } },
  mount: { grants: { model: 'mountGrant', field: 'mount' } },
  youtubeVideo: { subtitles: { model: 'youtubeSubtitle', field: 'video' } },
}
// Many-to-one relations usable in filters, such as revision.target (the Item it belongs to).
const parents: Record<string, Record<string, { model: string; field: string }>> = {
  revision: { target: { model: 'item', field: 'item' } },
  siteVersion: { target: { model: 'site', field: 'site' } },
}
let lookup: (model: string, id: unknown) => Row | undefined = () => undefined
const comparable = (v: unknown) => (v instanceof Date ? v.getTime() : v)
const same = (a: unknown, b: unknown) => {
  if (a === undefined) a = null
  if (b === undefined) b = null
  const x = comparable(a),
    y = comparable(b)
  return typeof x === 'bigint' || typeof y === 'bigint'
    ? x !== null && y !== null && BigInt(x as never) === BigInt(y as never)
    : x === y
}
function test(value: unknown, cond: unknown): boolean {
  if (cond === null || typeof cond !== 'object' || cond instanceof Date) return same(value, cond)
  const c = cond as Row
  const insensitive = c.mode === 'insensitive'
  const text = (s: unknown) => (insensitive ? String(s).toLowerCase() : String(s))
  for (const [op, arg] of Object.entries(c)) {
    if (op === 'mode') continue
    const v = comparable(value),
      a = comparable(arg)
    const ok =
      op === 'equals'
        ? insensitive
          ? value != null && text(value) === text(arg)
          : same(value, arg)
        : op === 'in'
          ? (arg as unknown[]).some((x) => same(value, x))
          : op === 'notIn'
            ? !(arg as unknown[]).some((x) => same(value, x))
            : op === 'not'
              ? !test(value, arg)
              : op === 'lt'
                ? value != null && (v as number) < (a as number)
                : op === 'lte'
                  ? value != null && (v as number) <= (a as number)
                  : op === 'gt'
                    ? value != null && (v as number) > (a as number)
                    : op === 'gte'
                      ? value != null && (v as number) >= (a as number)
                      : op === 'startsWith'
                        ? value != null && text(value).startsWith(text(arg))
                        : op === 'contains'
                          ? value != null && text(value).includes(text(arg))
                          : op === 'has'
                            ? Array.isArray(value) && value.includes(arg)
                            : (() => {
                                throw Error('Unsupported filter ' + op)
                              })()
    if (!ok) return false
  }
  return true
}
function flatten(model: string, where: Row = {}) {
  const out: Row = {}
  const spec = models[model]
  const composites = [spec.key, ...(spec.unique || [])].filter((k) => k.length > 1)
  for (const [k, v] of Object.entries(where)) {
    const composite = composites.find((c) => c.join('_') === k)
    if (composite && v && typeof v === 'object') Object.assign(out, v)
    else out[k] = v
  }
  return out
}
function matches(model: string, row: Row, where: Row = {}): boolean {
  for (const [k, cond] of Object.entries(flatten(model, where))) {
    if (cond === undefined) continue
    if (k === 'AND') {
      if (!(cond as Row[]).every((w) => matches(model, row, w))) return false
    } else if (k === 'OR') {
      if (!(cond as Row[]).some((w) => matches(model, row, w))) return false
    } else if (k === 'NOT') {
      if ([cond].flat().some((w: Row) => matches(model, row, w))) return false
    } else if (parents[model]?.[k]) {
      const rel = parents[model][k]
      const parent = lookup(rel.model, row[rel.field])
      if (!parent || !matches(rel.model, parent, cond as Row)) return false
    } else if (!test(row[k], cond)) return false
  }
  return true
}
function apply(row: Row, data: Row) {
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue
    if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)) {
      if ('increment' in v) row[k] = row[k] + v.increment
      else if ('decrement' in v) row[k] = row[k] - v.decrement
      else if ('set' in v) row[k] = v.set
      else row[k] = v
    } else row[k] = v
  }
  return row
}
export function createMemoryDb() {
  const tables: Record<string, Row[]> = Object.fromEntries(Object.keys(models).map((m) => [m, []]))
  lookup = (model, id) => tables[model].find((r) => r.id === id)
  let sequence = 0n
  const copy = (model: string, row: Row, include?: Row) => {
    const out = { ...row }
    for (const [name, on] of Object.entries(include || {})) {
      const rel = relations[model]?.[name]
      if (!rel || !on) continue
      const where = typeof on === 'object' && on.where ? on.where : {}
      out[name] = tables[rel.model]
        .filter((r) => r[rel.field] === row.id && matches(rel.model, r, where))
        .map((r) => ({ ...r }))
    }
    return out
  }
  const conflict = (model: string, row: Row, except?: Row) => {
    const spec = models[model]
    for (const keys of [spec.key, ...(spec.unique || [])])
      if (
        tables[model].some(
          (r) => r !== except && keys.every((k) => row[k] != null && same(r[k], row[k])),
        )
      )
        throw Object.assign(Error('Unique constraint failed on ' + model + ' ' + keys), {
          code: 'P2002',
        })
  }
  function sorted(model: string, rows: Row[], orderBy?: Row | Row[]) {
    const orders = [orderBy || []].flat() as Row[]
    return rows.slice().sort((a, b) => {
      for (const o of orders)
        for (const [k, dir] of Object.entries(o)) {
          const x = comparable(a[k]) as never,
            y = comparable(b[k]) as never
          if (x === y) continue
          const r = x == null ? -1 : y == null ? 1 : x < y ? -1 : 1
          return dir === 'desc' ? -r : r
        }
      return 0
    })
  }
  function delegate(model: string) {
    const spec = models[model]
    const table = () => tables[model]
    const find = (args: Row = {}) => {
      let rows = sorted(
        model,
        table().filter((r) => matches(model, r, args.where)),
        args.orderBy,
      )
      if (args.skip) rows = rows.slice(args.skip)
      if (args.take !== undefined) rows = rows.slice(0, args.take)
      return rows
    }
    const create = (data: Row) => {
      const row: Row = { ...(spec.defaults?.() || {}), ...data }
      // Like Prisma, @updatedAt is also set when a row is created.
      if (spec.updatedAt && row[spec.updatedAt] === undefined) row[spec.updatedAt] = new Date()
      if (model === 'change') row.id = ++sequence
      coerce(model, row)
      conflict(model, row)
      table().push(row)
      return row
    }
    const one = (where: Row) => {
      const row = table().find((r) => matches(model, r, where))
      if (!row) throw Object.assign(Error('Record to update not found in ' + model), { code: 'P2025' })
      return row
    }
    const update = (row: Row, data: Row) => {
      const next = coerce(model, apply({ ...row }, data))
      if (spec.updatedAt && data[spec.updatedAt] === undefined) next[spec.updatedAt] = new Date()
      conflict(model, next, row)
      Object.assign(row, next)
      return row
    }
    return {
      findUnique: async (args: Row) => {
        const row = table().find((r) => matches(model, r, args.where))
        return row ? copy(model, row, args.include) : null
      },
      findUniqueOrThrow: async (args: Row) => copy(model, one(args.where), args.include),
      findFirst: async (args: Row = {}) => {
        const row = find({ ...args, take: 1 })[0]
        return row ? copy(model, row, args.include) : null
      },
      findFirstOrThrow: async (args: Row = {}) => {
        const row = find({ ...args, take: 1 })[0]
        if (!row) throw Object.assign(Error('No ' + model), { code: 'P2025' })
        return copy(model, row, args.include)
      },
      findMany: async (args: Row = {}) => find(args).map((r) => copy(model, r, args.include)),
      count: async (args: Row = {}) => find({ where: args.where }).length,
      aggregate: async (args: Row) => {
        const rows = find({ where: args.where })
        const sum: Row = {}
        for (const k of Object.keys(args._sum || {}))
          sum[k] = rows.length ? rows.reduce((n, r) => n + BigInt(r[k] ?? 0), 0n) : null
        return { _sum: sum, _count: rows.length }
      },
      create: async (args: Row) => copy(model, create(args.data), args.include),
      createMany: async (args: Row) => {
        for (const d of [args.data].flat()) create(d)
        return { count: [args.data].flat().length }
      },
      update: async (args: Row) => copy(model, update(one(args.where), args.data), args.include),
      updateMany: async (args: Row) => {
        const rows = table().filter((r) => matches(model, r, args.where))
        for (const r of rows) update(r, args.data)
        return { count: rows.length }
      },
      upsert: async (args: Row) => {
        const row = table().find((r) => matches(model, r, args.where))
        return copy(model, row ? update(row, args.update) : create(args.create), args.include)
      },
      delete: async (args: Row) => {
        const row = one(args.where)
        tables[model] = table().filter((r) => r !== row)
        cascade(model, [row])
        return { ...row }
      },
      deleteMany: async (args: Row = {}) => {
        const rows = table().filter((r) => matches(model, r, args.where))
        tables[model] = table().filter((r) => !rows.includes(r))
        cascade(model, rows)
        return { count: rows.length }
      },
    }
  }
  // Mirrors the ON DELETE CASCADE foreign keys declared in SQL migrations.
  function cascade(model: string, rows: Row[]) {
    if (!rows.length) return
    const ids = new Set(rows.map((r) => r.id))
    // Only Grant, Revision and Site reference Item with a foreign key; previews, links, comments and
    // notifications must be deleted explicitly, exactly as in PostgreSQL.
    if (model === 'item') {
      for (const t of ['grant', 'revision']) tables[t] = tables[t].filter((r) => !ids.has(r.item))
      // A site shares its Item's id and goes with it, versions included.
      const sites = tables.site.filter((r) => ids.has(r.id))
      tables.site = tables.site.filter((r) => !ids.has(r.id))
      cascade('site', sites)
    }
    if (model === 'mount') tables.mountGrant = tables.mountGrant.filter((r) => !ids.has(r.mount))
    if (model === 'site') tables.siteVersion = tables.siteVersion.filter((r) => !ids.has(r.site))
    if (model === 'transfer')
      tables.transferEntry = tables.transferEntry.filter((r) => !ids.has(r.transfer))
    if (model === 'youtubeVideo')
      tables.youtubeSubtitle = tables.youtubeSubtitle.filter((r) => !ids.has(r.video))
  }
  const db: Row = Object.fromEntries(Object.keys(models).map((m) => [m, delegate(m)]))
  db.$transaction = async (fn: (tx: Row) => Promise<unknown>) => fn(db)
  db.$executeRaw = async () => 0
  // Supports the Preview full-text query used by search: every word must appear in current content.
  db.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    if (!strings.join('?').includes('"Preview"')) return []
    const words = String(values[0] ?? '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
    return tables.preview
      .filter((p) => tables.item.some((i) => i.id === p.item && i.head === p.head))
      .filter((p) => words.length && words.every((w) => String(p.content).toLowerCase().includes(w)))
      .map((p) => ({ item: p.item }))
  }
  db.$disconnect = async () => {}
  let queue: Promise<unknown> = Promise.resolve()
  // Serializes like the PostgreSQL advisory lock taken by write().
  const write = <T>(run: (tx: any) => Promise<T>): Promise<T> => {
    const pending = queue.then(() => run(db))
    queue = pending.catch(() => {})
    return pending
  }
  const reset = () => {
    for (const k of Object.keys(tables)) tables[k] = []
    sequence = 0n
  }
  return { db: db as any, write, tables: new Proxy(tables, {}) as Record<string, Row[]>, reset }
}
export const memory = createMemoryDb()
export const memoryClient = () => ({ db: memory.db, write: memory.write })
