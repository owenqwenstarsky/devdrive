import { test, expect, vi, beforeEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { execute } from './repository'
const fake = vi.hoisted(() => ({ writes: [] as string[], conflict: false, ref: '' }))
vi.mock('node:fs/promises', () => ({ mkdir: async () => {} }))
vi.mock('node:child_process', () => ({
  execFile: (
    _exe: string,
    argv: string[],
    _options: unknown,
    done: (e: Error | null, s: string) => void,
  ) => {
    const [command, ...args] = argv.slice(2)
    const answer =
      command === 'rev-parse'
        ? args[1].startsWith('refs/devdrive')
          ? fake.ref
          : args[1].endsWith('/main')
            ? 'b'
            : 'a'
        : command === 'merge-tree'
          ? 'tree'
          : command === 'commit-tree'
            ? 'new'
            : ''
    done(fake.conflict && command === 'merge-tree' ? Error('conflict') : null, answer)
    return {
      stdin: {
        on() {},
        end(input: string) {
          if (command === 'update-ref') fake.writes.push(input)
        },
      },
    }
  },
}))
const request = {
  id: randomUUID(),
  op: 'merge',
  source: 'feature',
  target: 'main',
  path: '',
  operation: randomUUID(),
  title: 'test',
  a: 'a',
  b: 'b',
  strategy: 'merge',
}
beforeEach(() => {
  fake.writes = []
  fake.conflict = false
})
test('merge verifies both branches and records recovery ref in one transaction', async () => {
  await execute(request)
  expect(fake.writes).toEqual([
    [
      'start',
      'verify refs/heads/feature a',
      'update refs/heads/main new b',
      'create refs/devdrive/merged/' + request.operation + ' new',
      'prepare',
      'commit',
      '',
    ].join('\n'),
  ])
})
test('stale review leaves refs alone', async () => {
  await expect(execute({ ...request, a: 'old' })).rejects.toThrow()
  expect(fake.writes).toEqual([])
})
test('conflict blocks merge', async () => {
  fake.conflict = true
  expect(await execute({ ...request, op: 'review' })).toMatchObject({ conflict: true })
  await expect(execute(request)).rejects.toThrow()
  expect(fake.writes).toEqual([])
})
test('recover previously merged operation', async () => {
  fake.ref = 'merged'
  expect(await execute({ ...request, op: 'recover' })).toEqual({ commit: 'merged' })
  expect(fake.writes).toEqual([])
})
