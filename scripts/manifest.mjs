import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
export const files = ['db.dump', 'files.tar', 'git.tar', 'images.txt', 'schema.prisma']
export async function manifest(stream) {
  const lines = []
  for (const file of files) {
    const digest = createHash('sha256')
    let bytes = 0
    for await (const chunk of stream(file)) {
      bytes += chunk.length
      digest.update(chunk)
    }
    if (!bytes) throw Error('Empty backup component ' + file)
    lines.push(digest.digest('hex') + '  ' + file)
  }
  return lines.join('\n') + '\n'
}
export function verify(actual, expected) {
  if (actual !== expected) throw Error('Invalid or incomplete backup')
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, dir] = process.argv.slice(2)
  const report = await manifest((file) => createReadStream(join(dir, file)))
  const target = join(dir, 'SHA256SUMS')
  if (mode === 'write') await writeFile(target, report, { flag: 'wx', mode: 0o600 })
  else if (mode === 'verify') verify(report, await readFile(target, 'utf8'))
  else throw Error('Choose write or verify')
}
