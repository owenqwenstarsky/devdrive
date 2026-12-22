// File replacement that copes with Windows, where a file another program has open can't be replaced.
import { rename } from 'node:fs/promises'

/**
 * Whether an error means another program is using the file. Windows reports that as one of these;
 * elsewhere open files can be replaced, and the same codes mean something else.
 */
export const inUse = (e: unknown) =>
  process.platform === 'win32' &&
  ['EBUSY', 'EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException)?.code ?? '')

/**
 * Renames a file over another. Virus scanners and the search indexer open new files for a moment on
 * Windows, so a file in use is tried again for about a second and a half before giving up.
 */
export async function replace(from: string, to: string) {
  for (let wait = 50; ; wait *= 2)
    try {
      return await rename(from, to)
    } catch (e) {
      if (!inUse(e) || wait > 800) throw e
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
}

/**
 * Refuses a file that can't be replaced now, before anything is downloaded or copied for it.
 * Renaming a file to itself changes nothing but needs the same access as replacing it.
 */
export async function checkReplaceable(path: string) {
  if (process.platform === 'win32') await rename(path, path)
}
