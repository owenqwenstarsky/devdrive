// Shared in-memory setup for mounted-folder tests. Requires the database client to be mocked
// with memoryClient() by the calling test file.
import { memory } from '../../database/src/memory'
import { useFs } from './fs'
import { MemoryFs } from './memory'

export const users = {
  admin: { id: 'admin', admin: true, email: 'admin@example.com', handle: 'admin', name: 'Ada Admin' },
  editor: { id: 'editor', admin: false, email: 'ed@example.com', handle: 'ed', name: 'Ed Itor' },
  viewer: { id: 'viewer', admin: false, email: 'vi@example.com', handle: 'vi', name: 'Vi Ewer' },
  stranger: { id: 'stranger', admin: false, email: 'st@example.com', handle: 'st', name: 'Stan' },
} as const
export type Who = keyof typeof users
/** Fresh database rows, host filesystem and root configuration for each test. */
export function setup() {
  memory.reset()
  const fs = new MemoryFs()
  useFs(fs)
  fs.dir('/mounts/media')
  fs.dir('/mounts/storage')
  fs.dir('/data/files')
  fs.dir('/data/git')
  process.env.MOUNT_ROOTS = 'media=/mounts/media,storage=/mounts/storage'
  process.env.BLOB_ROOT = '/data/files'
  process.env.REPO_ROOT = '/data/git'
  for (const u of Object.values(users))
    memory.tables.user.push({ ...u, quota: null, emailVerified: true })
  memory.tables.instance.push({
    id: 1,
    name: 'DevDrive',
    quota: 0n,
    retention: 30,
    banner: '',
    sites: true,
    youtube: true,
  })
  return fs
}
export const user = (who: Who) => ({ ...users[who], quota: null, emailVerified: true }) as never
