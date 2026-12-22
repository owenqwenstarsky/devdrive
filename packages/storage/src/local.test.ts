import { vi, test, beforeEach, expect, describe } from 'vitest'
import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { begin, transfer, download, entries, file, limited, root } from './local'
import { Fault } from '../../domain/src/policy'
const fs = vi.hoisted(() => new Map<string, Buffer>())
const memory = vi.hoisted(() => ({
  uploads: new Map<string, any>(),
  items: new Map<string, any>(),
  versions: [] as any[],
  limit: 10n,
  write: Promise.resolve() as Promise<unknown>,
  linkError: null as null | { code: string },
  zip: { names: [] as string[], openError: false, failAt: -1, closed: 0 },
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
  link: async (key: string, to: string) => {
    if (memory.linkError) throw memory.linkError
    fs.set(to, fs.get(key)!)
  },
  unlink: async (key: string) => fs.delete(key),
}))
vi.mock('yauzl', () => ({
  open: (_path: string, _options: unknown, done: (err: Error | null, z?: EventEmitter) => void) => {
    if (memory.zip.openError) return done(new Error('not a zip'))
    const z = Object.assign(new EventEmitter(), {
      i: 0,
      readEntry() {
        const i = z.i++
        queueMicrotask(() => {
          if (i === memory.zip.failAt) z.emit('error', new Error('corrupt'))
          else if (i < memory.zip.names.length) z.emit('entry', { fileName: memory.zip.names[i] })
          else z.emit('end')
        })
      },
      close() {
        memory.zip.closed++
      },
    })
    done(null, z)
  },
}))
vi.mock('../../database/src/client', () => {
  const db = {
    user: { findUniqueOrThrow: async () => ({ quota: memory.limit }) },
    upload: {
      deleteMany: async ({ where }: any) => {
        const row = memory.uploads.get(where.id)
        if (row?.user === where.user && !row.result) memory.uploads.delete(where.id)
      },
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
    // Quota also counts site drafts, versions and files; these tests have none.
    site: { aggregate: async () => ({ _sum: { draftBytes: null } }) },
    siteVersion: { aggregate: async () => ({ _sum: { bytes: null } }) },
    siteBlob: { aggregate: async () => ({ _sum: { size: null } }) },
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
  memory.linkError = null
  memory.zip = { names: [], openError: false, failAt: -1, closed: 0 }
  vi.unstubAllEnvs()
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

const stored = async (user: string, name: string, body: string) => {
  const { id } = await begin(user, { name, size: body.length })
  if (body) await transfer(user, id, 'PATCH', 0, req(body))
  await transfer(user, id, 'POST', 0, req())
  return memory.versions.at(-1).item as string
}

describe('blob paths', () => {
  test('keys must be upload IDs under the blob root', () => {
    vi.stubEnv('BLOB_ROOT', '/blobs')
    const key = randomUUID()
    expect(root()).toBe('/blobs')
    expect(file(key)).toBe('/blobs/' + key)
    expect(file(key + '.part')).toBe('/blobs/' + key + '.part')
    expect(() => file('../etc/passwd')).toThrow(Fault)
    expect(() => file(key + '.tmp')).toThrow(Fault)
    vi.stubEnv('BLOB_ROOT', '')
    expect(root()).toBe('/data/files')
  })
})

describe('request bodies', () => {
  test('limited reads the whole body up to the limit', async () => {
    expect((await limited(req('hello'), 5)).toString()).toBe('hello')
    expect((await limited(new Request('https://test.invalid/'), 5)).length).toBe(0)
  })
  test('limited stops reading past the limit with 413 too_large', async () => {
    await expect(limited(req('toolong'), 3)).rejects.toMatchObject({ status: 413, code: 'too_large' })
  })
})

describe('uploads', () => {
  test('replacing a file keeps its place and name and needs the current head', async () => {
    memory.limit = 100n
    const item = await stored('u', 'a.txt', 'abc')
    memory.items.get(item).parent = null
    await expect(begin('u', { id: item, base: 0, name: 'x', size: 2 })).rejects.toMatchObject({
      status: 409,
      code: 'stale_head',
    })
    const up = await begin('u', { id: item, base: 1, name: 'renamed.txt', size: 2 })
    expect(up).toMatchObject({ item, name: 'a.txt', base: 1, owner: 'u', parent: null })
    await transfer('u', up.id, 'PATCH', 0, req('de'))
    await transfer('u', up.id, 'POST', 0, req())
    expect(memory.items.get(item)).toMatchObject({ head: 2, size: 2n })
    expect(memory.versions.at(-1)).toMatchObject({ item, number: 2, author: 'u', size: 2n })
  })
  test('only files can be replaced and only folders can hold uploads', async () => {
    memory.limit = 100n
    memory.items.set('fold', { id: 'fold', kind: 'folder', owner: 'u', parent: null, grants: [] })
    memory.items.set('doc', { id: 'doc', kind: 'doc', owner: 'u', parent: null, grants: [] })
    await expect(begin('u', { id: 'doc', name: 'x', size: 1 })).rejects.toMatchObject({ status: 403 })
    await expect(begin('u', { parent: 'doc', name: 'x', size: 1 })).rejects.toMatchObject({
      status: 403,
    })
    await expect(begin('stranger', { parent: 'fold', name: 'x', size: 1 })).rejects.toMatchObject({
      status: 404,
    })
    const up = await begin('u', { parent: 'fold', name: 'in.txt', size: 1 })
    expect(up).toMatchObject({ parent: 'fold', owner: 'u' })
    await transfer('u', up.id, 'PATCH', 0, req('z'))
    const done = (await transfer('u', up.id, 'POST', 0, req())) as { result: string }
    expect(memory.items.get(done.result)).toMatchObject({ parent: 'fold', name: 'in.txt', kind: 'file' })
  })
  test('quota is checked when the upload starts', async () => {
    await expect(begin('u', { name: 'big', size: 11 })).rejects.toMatchObject({
      status: 409,
      code: 'quota',
    })
  })
  test('uploads belong to their creator', async () => {
    const { id } = await begin('u', { name: 'a', size: 1 })
    await expect(transfer('other', id, 'GET', 0, req())).rejects.toMatchObject({
      message: 'Missing upload',
      status: 404,
    })
  })
  test('cancelling deletes the pending upload and its partial file', async () => {
    const { id } = await begin('u', { name: 'a', size: 4 })
    await transfer('u', id, 'PATCH', 0, req('ab'))
    expect([...fs.keys()].some((k) => k.endsWith(id + '.part'))).toBe(true)
    expect(await transfer('u', id, 'DELETE', 0, req())).toEqual({ ok: true })
    expect(memory.uploads.has(id)).toBe(false)
    expect([...fs.keys()].some((k) => k.endsWith(id + '.part'))).toBe(false)
  })
  test('a completed upload cannot be cancelled or written again', async () => {
    const item = await stored('u', 'a', 'x')
    const [up] = [...memory.uploads.values()]
    expect(await transfer('u', up.id, 'DELETE', 0, req())).toMatchObject({ result: item })
    expect(await transfer('u', up.id, 'PATCH', 0, req('y'))).toMatchObject({ result: item })
    expect(memory.versions).toHaveLength(1)
  })
  test('chunks must continue from the stored offset', async () => {
    const { id } = await begin('u', { name: 'a', size: 4 })
    await expect(transfer('u', id, 'PATCH', 2, req('ab'))).rejects.toMatchObject({ status: 409 })
    await expect(transfer('u', id, 'PATCH', 0, req('abcde'))).rejects.toMatchObject({ status: 409 })
  })
  test('other verbs never complete an upload', async () => {
    const { id } = await begin('u', { name: 'a', size: 0 })
    await expect(transfer('u', id, 'PUT', 0, req())).rejects.toThrow('Incomplete upload')
  })
  test('empty files complete without any chunk and download empty', async () => {
    const item = await stored('u', 'empty.txt', '')
    expect(memory.versions.at(-1)).toMatchObject({
      size: 0n,
      digest: createHash('sha256').update('').digest('hex'),
    })
    const res = await download('u', item, new Request('https://test.invalid/'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-length')).toBe('0')
    expect(await res.text()).toBe('')
  })
  test('a matching checksum header is accepted', async () => {
    const { id } = await begin('u', { name: 'a', size: 2 })
    await transfer('u', id, 'PATCH', 0, req('ok'))
    const r = req()
    r.headers.set('x-sha256', createHash('sha256').update('ok').digest('hex'))
    expect(await transfer('u', id, 'POST', 0, r)).toMatchObject({ result: expect.any(String) })
  })
  test('an already linked blob is reused; other link failures abort publishing', async () => {
    memory.linkError = { code: 'EEXIST' }
    await stored('u', 'a', 'x')
    expect(memory.versions).toHaveLength(1)
    memory.linkError = { code: 'ENOSPC' }
    const { id } = await begin('u', { name: 'b', size: 1 })
    await transfer('u', id, 'PATCH', 0, req('y'))
    await expect(transfer('u', id, 'POST', 0, req())).rejects.toEqual({ code: 'ENOSPC' })
    expect(memory.versions).toHaveLength(1)
  })
})

describe('downloads', () => {
  const get = (item: string, query = '', headers: Record<string, string> = {}) =>
    download('u', item, new Request('https://test.invalid/' + query, { headers }))

  test('byte ranges: explicit, open-ended, suffix and unsatisfiable', async () => {
    const item = await stored('u', 'a.bin', 'abcdef')
    const open = await get(item, '', { range: 'bytes=2-' })
    expect([open.status, open.headers.get('content-range'), await open.text()]).toEqual([
      206,
      'bytes 2-5/6',
      'cdef',
    ])
    const suffix = await get(item, '', { range: 'bytes=-2' })
    expect([suffix.headers.get('content-range'), await suffix.text()]).toEqual(['bytes 4-5/6', 'ef'])
    const clamp = await get(item, '', { range: 'bytes=4-99' })
    expect(await clamp.text()).toBe('ef')
    for (const range of ['bytes=5-2', 'items=0-1', 'bytes=9-'])
      expect([
        (await get(item, '', { range })).status,
        (await get(item, '', { range })).headers.get('content-range'),
      ]).toEqual([416, 'bytes */6'])
    const whole = await get(item)
    expect([whole.status, whole.headers.get('content-range'), await whole.text()]).toEqual([
      200,
      null,
      'abcdef',
    ])
  })
  test('older versions by number; missing versions are 404', async () => {
    memory.limit = 100n
    const item = await stored('u', 'a.txt', 'one')
    const { id } = await begin('u', { id: item, base: 1, name: 'a.txt', size: 3 })
    await transfer('u', id, 'PATCH', 0, req('two'))
    await transfer('u', id, 'POST', 0, req())
    expect(await (await get(item)).text()).toBe('two')
    expect(await (await get(item, '?v=1')).text()).toBe('one')
    await expect(get(item, '?v=7')).rejects.toMatchObject({ message: 'Revision missing', status: 404 })
  })
  test('known media types play inline; downloads and unknown types are attachments', async () => {
    memory.limit = 1000n
    const cases: [string, string][] = [
      ['v.MP4', 'video/mp4'],
      ['v.webm', 'video/webm'],
      ['s.mp3', 'audio/mpeg'],
      ['s.wav', 'audio/wav'],
      ['p.jpg', 'image/jpeg'],
      ['p.jpeg', 'image/jpeg'],
      ['p.gif', 'image/gif'],
      ['p.webp', 'image/webp'],
      ['notes', 'application/octet-stream'],
    ]
    for (const [name, type] of cases) {
      const h = (await get(await stored('u', name, 'x'))).headers
      expect([h.get('content-type'), h.get('content-disposition')?.split(';')[0]]).toEqual([
        type,
        type === 'application/octet-stream' ? 'attachment' : 'inline',
      ])
    }
    const named = (await get(await stored('u', 'ä b.png', 'x'), '?save')).headers
    expect(named.get('content-disposition')).toBe("attachment; filename*=UTF-8''%C3%A4%20b.png")
    expect(named.get('cache-control')).toBe('private,no-store')
  })
  test('archive listings are returned as JSON', async () => {
    const item = await stored('u', 'a.zip', 'zip')
    memory.zip.names = ['a.txt', 'dir/b.txt']
    const res = await get(item, '?archive')
    expect(await res.json()).toEqual(['a.txt', 'dir/b.txt'])
  })
})

describe('archive entries', () => {
  const key = randomUUID()
  const invalid = expect.objectContaining({ message: 'Invalid archive' })
  test('lists every entry name', async () => {
    memory.zip.names = ['x', 'y/z']
    expect(await entries(key)).toEqual(['x', 'y/z'])
  })
  test('unreadable or corrupt archives are invalid', async () => {
    memory.zip.openError = true
    await expect(entries(key)).rejects.toEqual(invalid)
    memory.zip = { names: ['a', 'b'], openError: false, failAt: 1, closed: 0 }
    await expect(entries(key)).rejects.toEqual(invalid)
  })
  test.each([['../escape'], ['/abs'], ['c:\\x'], ['a'.repeat(513)]])(
    'unsafe entry %j stops the listing',
    async (bad) => {
      memory.zip.names = ['ok', bad, 'later']
      await expect(entries(key)).rejects.toEqual(
        expect.objectContaining({ message: 'Unsafe or oversized archive' }),
      )
      expect(memory.zip.closed).toBe(1)
    },
  )
  test('more than 2000 entries are refused', async () => {
    memory.zip.names = Array.from({ length: 2001 }, (_, i) => 'f' + i)
    await expect(entries(key)).rejects.toThrow('Unsafe or oversized archive')
    memory.zip.names = memory.zip.names.slice(0, 2000)
    expect(await entries(key)).toHaveLength(2000)
  })
  test('the key must be a stored blob ID', async () => {
    await expect(entries('../x')).rejects.toBeInstanceOf(Fault)
  })
})
