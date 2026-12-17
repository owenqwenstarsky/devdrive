// The backup manifest command line: `node manifest.mjs write|verify <dir>`. File access is faked; the
// module is re-imported with process.argv pointing at it, which is how Node runs it as a script.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const fake = vi.hoisted(() => ({ files: new Map(), writes: [] }))
vi.mock('node:fs', () => ({
  createReadStream: (path) => Readable.from([fake.files.get(path)]),
}))
vi.mock('node:fs/promises', () => ({
  writeFile: async (...args) => {
    fake.writes.push(args)
  },
  readFile: async (path) => fake.files.get(path),
}))

const script = fileURLToPath(new URL('./manifest.mjs', import.meta.url))
const dir = '/backups/today'
const argv = process.argv
const run = (...args) => {
  process.argv = [argv[0], script, ...args]
  vi.resetModules()
  return import('./manifest.mjs')
}

beforeEach(() => {
  fake.files.clear()
  fake.writes = []
  for (const file of ['db.dump', 'files.tar', 'git.tar', 'images.txt', 'schema.prisma'])
    fake.files.set(join(dir, file), Buffer.from('content of ' + file))
})
afterEach(() => {
  process.argv = argv
})

test('write stores SHA256SUMS next to the backup, never overwriting and owner-only', async () => {
  const { manifest } = await run('write', dir)
  expect(fake.writes).toHaveLength(1)
  const [target, report, options] = fake.writes[0]
  expect(target).toBe(join(dir, 'SHA256SUMS'))
  expect(options).toEqual({ flag: 'wx', mode: 0o600 })
  expect(report).toBe(await manifest((file) => [fake.files.get(join(dir, file))]))
})

test('verify accepts a matching manifest and rejects a changed backup', async () => {
  const { manifest } = await run('write', dir)
  fake.files.set(join(dir, 'SHA256SUMS'), await manifest((file) => [fake.files.get(join(dir, file))]))
  await expect(run('verify', dir)).resolves.toBeDefined()
  fake.files.set(join(dir, 'git.tar'), Buffer.from('tampered'))
  await expect(run('verify', dir)).rejects.toThrow('Invalid or incomplete backup')
  expect(fake.writes).toHaveLength(1)
})

test('an unknown mode is refused without writing', async () => {
  await expect(run('delete', dir)).rejects.toThrow('Choose write or verify')
  expect(fake.writes).toEqual([])
})

test('importing as a library runs nothing', async () => {
  process.argv = [argv[0]]
  vi.resetModules()
  await import('./manifest.mjs')
  expect(fake.writes).toEqual([])
})
