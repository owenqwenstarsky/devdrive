// Creates a Drive file from a file already on this server's disk, such as a finished YouTube download.
// It runs the same steps as an upload from the app, so quota, free space, access checks, naming,
// indexing and the change feed behave identically: begin() reserves the upload, the file is placed
// where the upload's chunks would have been staged, and the upload's own commit hashes and records it.
import { dirname } from 'node:path'
import { db, write } from '../../database/src/client'
import { begin, transfer } from './backend'
import { fs } from './fs'
import { file } from './local'
import { connect } from './mounted'
import { staging, uploadMount } from './transfers'

const URL_BASE = 'http://devdrive.internal/'

export type Import = {
  /** Destination folder item, in My Drive or a mounted folder; null for the top of My Drive. */
  parent: string | null
  name: string
  /** Absolute path of the source file. For My Drive it must be on the blob volume (it's moved). */
  path: string
}
/**
 * Imports a file and returns the new item's id. In My Drive the file is moved, so it costs no copy;
 * in a mounted folder it's copied to the mount's staging area and the original stays. When the commit
 * fails, a moved file is moved back, so a retry doesn't need the content again.
 */
export async function importFile(user: string, input: Import): Promise<string> {
  const size = (await fs().lstat(input.path)).size
  const upload = await begin(user, { parent: input.parent, name: input.name, size })
  const mount = uploadMount(upload)
  let moved = ''
  try {
    if (mount) {
      const m = await db.mount.findUniqueOrThrow({ where: { id: mount } })
      const target = staging(await connect(m), upload.id)
      await fs().mkdir(dirname(target), true)
      await fs()
        .unlink(target)
        .catch(() => {})
      await fs().copyFile(input.path, target)
    } else {
      moved = file(upload.id + '.part')
      await fs().rename(input.path, moved)
    }
    await write((tx) => tx.upload.update({ where: { id: upload.id }, data: { offset: BigInt(size) } }))
    const done = (await transfer(
      user,
      upload.id,
      'POST',
      0,
      new Request(URL_BASE + '?conflict=keep', { method: 'POST' }),
    )) as { result: string | null }
    if (!done.result || done.result === 'skipped') throw Error('The file wasn’t saved')
    return done.result
  } catch (e) {
    if (moved)
      await fs()
        .rename(moved, input.path)
        .catch(() => {})
    await transfer(user, upload.id, 'DELETE', 0, new Request(URL_BASE, { method: 'DELETE' })).catch(
      () => {},
    )
    throw e
  }
}
