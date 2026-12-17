// In-memory implementation of the mounted-folder filesystem interface for code-level tests.
// It models devices, inodes, hard links, symbolic links, special files, read-only devices,
// watcher events and injected failures. It cannot establish real host filesystem behavior.
import { posix } from 'node:path'
import { Readable } from 'node:stream'
import type { Entry, Fs, Kind, Stat } from './fs'

type Node = {
  kind: Kind
  ino: number
  dev: string
  mode: number
  mtimeMs: number
  data: Buffer
  children: Map<string, Node>
  target: string
}
const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code })
}
export class MemoryFs implements Fs {
  private ino = 1
  private clock = 1_700_000_000_000
  readonly devices = new Map<string, { readonly: boolean; total: number; free: number }>()
  readonly failures: { op: string; path?: string; code: string }[] = []
  readonly watchers = new Set<{
    base: string
    change: (rel: string | null) => void
    fail: (e: Error) => void
  }>()
  root: Node
  constructor() {
    this.devices.set('1', { readonly: false, total: 1e12, free: 5e11 })
    this.root = this.node('dir', '1')
  }
  private node(kind: Kind, dev: string, mode = kind === 'dir' ? 0o755 : 0o644): Node {
    return {
      kind,
      dev,
      mode,
      ino: this.ino++,
      mtimeMs: (this.clock += 1000),
      data: Buffer.alloc(0),
      children: new Map(),
      target: '',
    }
  }
  private tick(n: Node) {
    n.mtimeMs = this.clock += 1000
  }
  /** Fails the next matching operation with an errno code. */
  failNext(op: string, code: string, path?: string) {
    this.failures.push({ op, code, path })
  }
  private inject(op: string, path: string) {
    const i = this.failures.findIndex((f) => f.op === op && (!f.path || f.path === path))
    if (i >= 0) fail(this.failures.splice(i, 1)[0].code)
  }
  private parts(p: string) {
    if (!p.startsWith('/')) fail('EINVAL')
    return posix.normalize(p).split('/').filter(Boolean)
  }
  /** Resolves a path, following links in parents and optionally in the final component. */
  private find(p: string, follow = false, depth = 0): { node: Node; real: string } | null {
    if (depth > 20) fail('ELOOP')
    const parts = this.parts(p)
    let node = this.root,
      real = '/'
    for (let i = 0; i < parts.length; i++) {
      if (node.kind !== 'dir') fail('ENOTDIR')
      const next = node.children.get(parts[i])
      if (!next) return null
      const path = posix.join(real, parts[i])
      if (next.kind === 'link' && (i < parts.length - 1 || follow)) {
        const resolved = this.find(posix.resolve(real, next.target), true, depth + 1)
        if (!resolved) return null
        node = resolved.node
        real = resolved.real
      } else {
        node = next
        real = path
      }
    }
    return { node, real }
  }
  private get(p: string, follow = false) {
    return this.find(p, follow)?.node ?? fail('ENOENT')
  }
  private parent(p: string) {
    const dir = this.get(posix.dirname(posix.normalize(p)), true)
    if (dir.kind !== 'dir') fail('ENOTDIR')
    return { dir, name: posix.basename(posix.normalize(p)) }
  }
  private guard(n: Node) {
    if (this.devices.get(n.dev)?.readonly) fail('EROFS')
    if (!(n.mode & 0o200)) fail('EACCES')
  }
  // Test helpers -------------------------------------------------------------
  dir(p: string, opts: { dev?: string; readonly?: boolean; mode?: number } = {}) {
    let cur = this.root
    for (const part of this.parts(p)) {
      let next = cur.children.get(part)
      if (!next) {
        next = this.node('dir', cur.dev)
        cur.children.set(part, next)
      }
      cur = next
    }
    if (opts.dev) {
      this.devices.set(opts.dev, { readonly: !!opts.readonly, total: 1e12, free: 4e11 })
      const fresh = this.node('dir', opts.dev)
      fresh.children = cur.children
      const { dir, name } = this.parent(p)
      dir.children.set(name, fresh)
      cur = fresh
    }
    if (opts.mode !== undefined) cur.mode = opts.mode
    return cur
  }
  file(p: string, content: string | Buffer = '', mode?: number) {
    const { dir, name } = this.parent(p)
    const n = this.node('file', dir.dev, mode)
    n.data = Buffer.from(content)
    dir.children.set(name, n)
    return n
  }
  /** Rewrites a file in place, keeping its inode, like an editor saving on the host. */
  edit(p: string, content: string | Buffer) {
    const n = this.get(p)
    n.data = Buffer.from(content)
    this.tick(n)
    return n
  }
  symlink(p: string, target: string) {
    const { dir, name } = this.parent(p)
    const n = this.node('link', dir.dev)
    n.target = target
    dir.children.set(name, n)
  }
  special(p: string) {
    const { dir, name } = this.parent(p)
    dir.children.set(name, this.node('other', dir.dev))
  }
  /** Replaces a directory with an empty one on another device, like an unmounted disk. */
  unplug(p: string, dev = 'empty') {
    this.devices.set(dev, { readonly: false, total: 1e12, free: 9e11 })
    const { dir, name } = this.parent(p)
    dir.children.set(name, this.node('dir', dev))
  }
  remove(p: string) {
    const { dir, name } = this.parent(p)
    dir.children.delete(name)
  }
  text(p: string) {
    return this.get(p).data.toString()
  }
  exists(p: string) {
    return !!this.find(p)
  }
  names(p: string) {
    return [...this.get(p, true).children.keys()].sort()
  }
  emit(path: string | null, base?: string) {
    for (const w of this.watchers)
      if (!base || w.base === base) w.change(path === null ? null : posix.relative(w.base, path))
  }
  breakWatchers(error = 'ENOSPC') {
    for (const w of this.watchers) w.fail(Object.assign(new Error(error), { code: error }))
  }
  // Fs interface ---------------------------------------------------------------
  async lstat(p: string): Promise<Stat> {
    this.inject('lstat', p)
    const n = this.get(p)
    return {
      kind: n.kind,
      dev: n.dev,
      ino: String(n.ino),
      size: n.kind === 'file' ? n.data.length : 0,
      mtimeMs: n.mtimeMs,
      mode: n.mode,
    }
  }
  async readdir(p: string): Promise<Entry[]> {
    this.inject('readdir', p)
    const n = this.get(p, true)
    if (n.kind !== 'dir') fail('ENOTDIR')
    return [...n.children].map(([name, c]) => ({ name, kind: c.kind }))
  }
  async realpath(p: string) {
    return this.find(p, true)?.real ?? fail('ENOENT')
  }
  async mkdir(p: string, recursive = false) {
    this.inject('mkdir', p)
    if (recursive) {
      let path = '/'
      for (const part of this.parts(p)) {
        path = posix.join(path, part)
        const found = this.find(path, true)
        if (found) {
          if (found.node.kind !== 'dir') fail('ENOTDIR')
          continue
        }
        await this.mkdir(path)
      }
      return
    }
    const { dir, name } = this.parent(p)
    if (dir.children.has(name)) fail('EEXIST')
    this.guard(dir)
    dir.children.set(name, this.node('dir', dir.dev))
    this.tick(dir)
  }
  async rename(from: string, to: string) {
    this.inject('rename', from)
    const a = this.parent(from),
      b = this.parent(to)
    const n = a.dir.children.get(a.name) ?? fail('ENOENT')
    this.guard(a.dir)
    this.guard(b.dir)
    if (a.dir.dev !== b.dir.dev) fail('EXDEV')
    const real = (await this.realpath(posix.dirname(to))) + '/'
    if (n.kind === 'dir' && real.startsWith((await this.realpath(from)) + '/')) fail('EINVAL')
    const existing = b.dir.children.get(b.name)
    if (existing && existing !== n) {
      if (existing.kind === 'dir' && (n.kind !== 'dir' || existing.children.size)) fail('ENOTEMPTY')
      if (existing.kind !== 'dir' && n.kind === 'dir') fail('ENOTDIR')
    }
    a.dir.children.delete(a.name)
    b.dir.children.set(b.name, n)
    this.tick(a.dir)
    this.tick(b.dir)
  }
  async link(from: string, to: string) {
    this.inject('link', from)
    const n = this.get(from)
    const b = this.parent(to)
    if (n.kind !== 'file') fail('EPERM')
    if (b.dir.children.has(b.name)) fail('EEXIST')
    this.guard(b.dir)
    if (b.dir.dev !== n.dev) fail('EXDEV')
    b.dir.children.set(b.name, n)
  }
  async unlink(p: string) {
    this.inject('unlink', p)
    const { dir, name } = this.parent(p)
    const n = dir.children.get(name) ?? fail('ENOENT')
    if (n.kind === 'dir') fail('EISDIR')
    this.guard(dir)
    dir.children.delete(name)
  }
  async rmdir(p: string) {
    const { dir, name } = this.parent(p)
    const n = dir.children.get(name) ?? fail('ENOENT')
    if (n.kind !== 'dir') fail('ENOTDIR')
    if (n.children.size) fail('ENOTEMPTY')
    this.guard(dir)
    dir.children.delete(name)
  }
  async rm(p: string) {
    this.inject('rm', p)
    const { dir, name } = this.parent(p)
    if (!dir.children.has(name)) return
    this.guard(dir)
    dir.children.delete(name)
  }
  async copyFile(from: string, to: string) {
    this.inject('copyFile', from)
    const n = this.get(from, true)
    const b = this.parent(to)
    if (b.dir.children.has(b.name)) fail('EEXIST')
    this.guard(b.dir)
    const c = this.node('file', b.dir.dev, n.mode)
    c.data = Buffer.from(n.data)
    b.dir.children.set(b.name, c)
  }
  async chmod(p: string, mode: number) {
    this.get(p, true).mode = mode
  }
  async writable(p: string) {
    try {
      this.guard(this.get(p, true))
      return true
    } catch {
      return false
    }
  }
  async statfs(p: string) {
    const d = this.devices.get(this.get(p, true).dev)!
    return { total: d.total, free: d.free }
  }
  async readFile(p: string) {
    return Buffer.from(this.get(p, true).data)
  }
  async writeFile(p: string, data: string | Buffer) {
    this.inject('writeFile', p)
    const { dir, name } = this.parent(p)
    this.guard(dir)
    const n = dir.children.get(name) ?? this.node('file', dir.dev)
    n.data = Buffer.from(data)
    this.tick(n)
    dir.children.set(name, n)
  }
  async writeAt(p: string, data: Buffer, position: number) {
    this.inject('writeAt', p)
    const { dir, name } = this.parent(p)
    this.guard(dir)
    let n = dir.children.get(name)
    if (!n || !position) {
      n = this.node('file', dir.dev, 0o600)
      dir.children.set(name, n)
    }
    n.data = Buffer.concat([n.data.subarray(0, position), data])
    this.tick(n)
  }
  read(p: string, start = 0, end?: number) {
    const n = this.get(p, true)
    return Readable.from([n.data.subarray(start, end === undefined ? undefined : end + 1)])
  }
  watch(p: string, change: (rel: string | null) => void, failure: (e: Error) => void) {
    const w = { base: p, change, fail: failure }
    this.watchers.add(w)
    return { close: () => this.watchers.delete(w) }
  }
}
