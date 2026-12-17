// Narrow host filesystem interface used by mounted folders. Tests substitute an in-memory
// implementation (memory.ts) so no host directory is touched.
import * as nodeFs from 'node:fs'
import * as fsp from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { Fault } from '../../domain/src/policy'

export type Kind = 'file' | 'dir' | 'link' | 'other'
export type Stat = { kind: Kind; dev: string; ino: string; size: number; mtimeMs: number; mode: number }
export type Entry = { name: string; kind: Kind }
export type Watcher = { close(): void }
export interface Fs {
  lstat(p: string): Promise<Stat>
  readdir(p: string): Promise<Entry[]>
  realpath(p: string): Promise<string>
  mkdir(p: string, recursive?: boolean): Promise<void>
  rename(from: string, to: string): Promise<void>
  /** Creates a hard link. Fails with EEXIST rather than replacing the destination. */
  link(from: string, to: string): Promise<void>
  unlink(p: string): Promise<void>
  rmdir(p: string): Promise<void>
  /** Recursively removes a directory tree without following links. */
  rm(p: string): Promise<void>
  /** Copies a file. Fails with EEXIST rather than replacing the destination. */
  copyFile(from: string, to: string): Promise<void>
  chmod(p: string, mode: number): Promise<void>
  writable(p: string): Promise<boolean>
  statfs(p: string): Promise<{ total: number; free: number }>
  readFile(p: string): Promise<Buffer>
  writeFile(p: string, data: string | Buffer): Promise<void>
  /** Writes a chunk at an offset, truncates to the end of it and flushes to disk. */
  writeAt(p: string, data: Buffer, position: number): Promise<void>
  read(p: string, start?: number, end?: number): Readable
  watch(p: string, change: (rel: string | null) => void, fail: (e: Error) => void): Watcher
}
const kind = (s: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): Kind =>
  s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other'
export const hostFs: Fs = {
  async lstat(p) {
    const s = await fsp.lstat(p, { bigint: true })
    return {
      kind: kind(s),
      dev: String(s.dev),
      ino: String(s.ino),
      size: Number(s.size),
      mtimeMs: Number(s.mtimeMs),
      mode: Number(s.mode) & 0o7777,
    }
  },
  async readdir(p) {
    return (await fsp.readdir(p, { withFileTypes: true })).map((d) => ({ name: d.name, kind: kind(d) }))
  },
  realpath: (p) => fsp.realpath(p),
  mkdir: async (p, recursive) => {
    await fsp.mkdir(p, { recursive })
  },
  rename: (a, b) => fsp.rename(a, b),
  link: (a, b) => fsp.link(a, b),
  unlink: (p) => fsp.unlink(p),
  rmdir: (p) => fsp.rmdir(p),
  rm: (p) => fsp.rm(p, { recursive: true, force: true }),
  copyFile: (a, b) => fsp.copyFile(a, b, nodeFs.constants.COPYFILE_EXCL),
  chmod: (p, mode) => fsp.chmod(p, mode),
  writable: (p) =>
    fsp.access(p, nodeFs.constants.W_OK).then(
      () => true,
      () => false,
    ),
  async statfs(p) {
    const s = await fsp.statfs(p)
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize }
  },
  readFile: (p) => fsp.readFile(p),
  writeFile: (p, data) => fsp.writeFile(p, data, { mode: 0o644 }),
  async writeAt(p, data, position) {
    const h = await fsp.open(p, position ? 'r+' : 'w', 0o600)
    try {
      let i = 0
      while (i < data.length) i += (await h.write(data, i, data.length - i, position + i)).bytesWritten
      await h.truncate(position + data.length)
      await h.sync()
    } finally {
      await h.close()
    }
  },
  read: (p, start, end) => nodeFs.createReadStream(p, { start, end }),
  watch(p, change, fail) {
    const w = nodeFs.watch(p, { recursive: true, persistent: false }, (_, file) =>
      change(file ? String(file) : null),
    )
    w.on('error', fail)
    return w
  },
}
let current: Fs = hostFs
/** The filesystem used for mounted folders. Tests replace it with an in-memory implementation. */
export const fs = () => current
export function useFs(next: Fs) {
  current = next
}
/** Maps host filesystem errors to user-safe responses without exposing absolute paths. */
export function fsFault(e: unknown): never {
  if (e instanceof Fault) throw e
  const code = (e as { code?: string }).code
  const known: Record<string, [string, number]> = {
    ENOENT: ['This item no longer exists. Refresh and try again.', 404],
    EEXIST: ['An item with this name already exists', 409],
    ENOTEMPTY: ['An item with this name already exists', 409],
    EACCES: ['The host filesystem denied permission', 403],
    EPERM: ['The host filesystem denied permission', 403],
    EROFS: ['This folder is read-only on the host', 409],
    ENOSPC: ['Not enough free space in this folder', 507],
    EDQUOT: ['Not enough free space in this folder', 507],
    EXDEV: ['Moving between filesystems isn’t available yet', 409],
    ENOTDIR: ['The destination is not a folder', 409],
    EISDIR: ['The destination is a folder', 409],
    ENAMETOOLONG: ['This name is too long for the host filesystem', 400],
  }
  const [message, status] = known[code || ''] || ['The host filesystem could not complete this', 500]
  throw new Fault(message, status)
}
