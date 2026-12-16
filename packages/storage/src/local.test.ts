import { vi, test, beforeEach, expect } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { begin, transfer, download } from './local'
const fs = vi.hoisted(() => new Map<string, Buffer>())
const memory = vi.hoisted(() => ({
  uploads: new Map<string, any>(),
  items: new Map<string, any>(),
  versions: [] as any[],
  limit: 10n,
  write: Promise.resolve() as Promise<unknown>,
}))
vi.mock('node:fs', () => ({
  createReadStream: (key: string, opt?: { start: number; end: number }) =>
    Readable.from([opt ? fs.get(key)!.subarray(opt.start, opt.end + 1) : fs.get(key)!]),
}))
vi.mock('node:fs/promises', () => ({
  mkdir: async () => {},
  open: async (key: string, mode: string) => {
    if (mode === 'w' || !fs.has(key)) fs.set(key, Buffer.alloc(0))
    return {
      write: async (data: Buffer, from: number, length: number, start: number) => {
        fs.set(key, Buffer.concat([fs.get(key)!.subarray(0, start), data.subarray(from, from + length)]))
        return { bytesWritten: length }
      },
      sync: async () => {},
      close: async () => {},
      truncate: async (n: number) => fs.set(key, fs.get(key)!.subarray(0, n)),
    }
  },
  link: async (key: string, to: string) => fs.set(to, fs.get(key)!),
  unlink: async (key: string) => fs.delete(key),
}))
vi.mock('../../database/src/client', () => {
  const db = {
    user: { findUniqueOrThrow: async () => ({ quota: memory.limit }) },
    upload: {
      create: async ({ data }: any) => {
        const row = { ...data, size: BigInt(data.size), offset: 0n, id: randomUUID() }
        memory.uploads.set(row.id, row)
        return row
      },
      findFirst: async ({ where }: any) => {
        const row = memory.uploads.get(where.id)
        return row?.user === where.user ? row : null
      },
      aggregate: async ({ where }: any) => ({
        _sum: {
          size: [...memory.uploads.values()]
            .filter((x) => !x.result && x.id !== where.id.not)
            .reduce((n, u) => n + u.size, 0n),
        },
      }),
      update: async ({ where, data }: any) => {
        const row = memory.uploads.get(where.id)
        Object.assign(row, data)
        row.offset = BigInt(row.offset)
        return row
      },
    },
    item: {
      create: async ({ data }: any) => {
        const row = { ...data, id: randomUUID(), head: 0, grants: [] }
        memory.items.set(row.id, row)
        return row
      },
      findUnique: async ({ where }: any) => memory.items.get(where.id),
      update: async ({ where, data }: any) => Object.assign(memory.items.get(where.id), data),
    },
    revision: {
      aggregate: async () => ({ _sum: { size: memory.versions.reduce((n, r) => n + r.size, 0n) } }),
      create: async ({ data }: any) => memory.versions.push(data),
      findUnique: async ({ where }: any) =>
        memory.versions.find(
          (v) => v.item === where.item_number.item && v.number === where.item_number.number,
        ),
    },
    job: { create: async () => {} },
    change: { create: async () => {} },
  }
  return {
    db,
    write: (fn: (tx: typeof db) => Promise<unknown>) => {
      const pending = memory.write.then(() => fn(db))
      memory.write = pending.catch(() => {})
      return pending
    },
  }
})
beforeEach(() => {
  fs.clear()
  memory.uploads.clear()
  memory.items.clear()
  memory.versions = []
  memory.limit = 10n
})
const req = (body?: string) => new Request('https://test.invalid/', { method: 'POST', body })
test('resumable upload, duplicate completion, range read and revoked access', async () => {
  const { id } = await begin('u', { name: 'a.txt', size: 6 })
  await transfer('u', id, 'PATCH', 0, req('foo'))
  await expect(transfer('u', id, 'POST', 0, req())).rejects.toThrow('Incomplete')
  expect(((await transfer('u', id, 'GET', 0, req())) as any).offset).toEqual(3n)
  await transfer('u', id, 'PATCH', 3, req('bar'))
  const first = await transfer('u', id, 'POST', 0, req())
  expect(await transfer('u', id, 'POST', 0, req())).toEqual(first)
  expect(memory.versions).toHaveLength(1)
  const v = memory.versions[0]
  expect(v.digest).toEqual(createHash('sha256').update('foobar').digest('hex'))
  const r = new Request('https://test.invalid/', { headers: { range: 'bytes=2-4' } })
  expect(await (await download('u', v.item, r)).text()).toEqual('oba')
  await expect(download('other', v.item, r)).rejects.toThrow()
  memory.items.get(v.item).trashed = true
  await expect(download('u', v.item, r)).rejects.toThrow()
})
test('concurrent quota reservations serialize', async () => {
  const result = await Promise.allSettled(['a', 'b'].map((name) => begin('u', { name, size: 6 })))
  expect(result.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
})
test('digest mismatch does not publish content', async () => {
  const { id } = await begin('u', { name: 'a', size: 1 })
  await transfer('u', id, 'PATCH', 0, req('x'))
  const request = req()
  request.headers.set('x-sha256', 'incorrect')
  await expect(transfer('u', id, 'POST', 0, request)).rejects.toThrow()
  expect(memory.versions).toHaveLength(0)
})
test('files download sandboxed, except PDFs shown inline in the preview', async () => {
  memory.limit = 1000n
  const upload = async (name: string) => {
    const { id } = await begin('u', { name, size: 3 })
    await transfer('u', id, 'PATCH', 0, req('abc'))
    await transfer('u', id, 'POST', 0, req())
    return memory.versions.at(-1).item as string
  }
  const csp = async (item: string, query = '') =>
    (await download('u', item, new Request('https://test.invalid/' + query))).headers
  const pdf = await upload('a.pdf')
  const inline = await csp(pdf)
  expect(inline.get('content-security-policy')).toBeNull()
  expect(inline.get('x-content-type-options')).toBe('nosniff')
  expect(inline.get('content-disposition')).toMatch(/^inline/)
  expect((await csp(pdf, '?save')).get('content-security-policy')).toBe("sandbox; default-src 'none'")
  for (const name of ['b.png', 'c.html', 'd.txt'])
    expect((await csp(await upload(name))).get('content-security-policy')).toBe(
      "sandbox; default-src 'none'",
    )
})
