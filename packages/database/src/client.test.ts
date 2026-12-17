// The shared Prisma client: one instance per process (kept on globalThis across module copies) and the
// serialized write transaction. @prisma/client is replaced by a fake; no database connection.
import { afterAll, expect, test, vi } from 'vitest'

const fake = vi.hoisted(() => ({ created: 0, calls: [] as string[] }))
vi.mock('@prisma/client', () => ({
  Prisma: {},
  PrismaClient: class {
    constructor() {
      fake.created++
    }
    async $transaction(run: (tx: unknown) => Promise<unknown>, options: unknown) {
      fake.calls.push('transaction ' + JSON.stringify(options))
      const tx = {
        $executeRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
          fake.calls.push('raw ' + sql.join('?') + ' ' + values.length)
        },
      }
      return run(tx)
    }
  },
}))

const holder = globalThis as typeof globalThis & { drive?: unknown }
afterAll(() => {
  delete holder.drive
})

test('one client per process, shared by every copy of the module', async () => {
  delete holder.drive
  const first = await import('./client')
  expect(fake.created).toBe(1)
  expect(holder.drive).toBe(first.db)
  vi.resetModules()
  const second = await import('./client')
  expect(second).not.toBe(first)
  expect(second.db).toBe(first.db)
  expect(fake.created).toBe(1)
})

test('write takes the advisory lock inside a 30s transaction before running', async () => {
  const { write } = await import('./client')
  fake.calls = []
  const result = await write(async (tx) => {
    fake.calls.push('run')
    expect(tx).toHaveProperty('$executeRaw')
    return 42
  })
  expect(result).toBe(42)
  expect(fake.calls).toEqual([
    'transaction {"timeout":30000}',
    'raw SELECT pg_advisory_xact_lock(712493) 0',
    'run',
  ])
})

test('errors from the callback reject the write', async () => {
  const { write } = await import('./client')
  await expect(
    write(async () => {
      throw new Error('boom')
    }),
  ).rejects.toThrow('boom')
})
