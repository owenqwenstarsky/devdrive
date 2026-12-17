// In-memory reads on top of download(): ranges, sizes and archive listings.
import { beforeEach, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({
  download: vi.fn(),
  begin: vi.fn(),
  transfer: vi.fn(),
  item: { mount: null as string | null },
}))
vi.mock('../../database/src/client', () => ({
  db: { upload: { findFirst: async () => ({ id: 'up', owner: 'u' }) } },
  write: vi.fn(),
}))
vi.mock('../../domain/src/access', () => ({ need: async () => h.item }))
vi.mock('./managed', () => ({ download: h.download, begin: h.begin, transfer: h.transfer }))
const { readArchive, readBytes, UPLOAD_PART, writeBytes } = await import('./backend')

beforeEach(() => {
  h.download.mockReset()
  h.begin.mockReset().mockResolvedValue({ id: 'up' })
  h.transfer.mockReset()
})

test('reads the start of a file and reports the whole size', async () => {
  h.download.mockImplementation(async (_u: string, _id: string, r: Request) => {
    expect(r.headers.get('range')).toBe('bytes=0-3')
    expect(new URL(r.url).searchParams.get('v')).toBe('2')
    return new Response('abcd', { status: 206, headers: { 'content-range': 'bytes 0-3/10' } })
  })
  expect(await readBytes('u', 'i', 4, 2)).toEqual({
    data: Buffer.from('abcd'),
    size: 10,
    truncated: true,
  })
})

test('a whole file and an empty file', async () => {
  h.download.mockResolvedValueOnce(
    new Response('ab', { status: 206, headers: { 'content-range': 'bytes 0-1/2' } }),
  )
  expect(await readBytes('u', 'i', 10)).toEqual({ data: Buffer.from('ab'), size: 2, truncated: false })
  h.download.mockResolvedValueOnce(new Response('xyz'))
  expect(await readBytes('u', 'i', 10)).toEqual({ data: Buffer.from('xyz'), size: 3, truncated: false })
  h.download.mockResolvedValueOnce(
    new Response(null, { status: 416, headers: { 'content-range': 'bytes */0' } }),
  )
  expect(await readBytes('u', 'i', 10)).toEqual({ data: Buffer.alloc(0), size: 0, truncated: false })
})

test('archive listings, but not for versions served as files', async () => {
  h.download.mockImplementationOnce(async (_u: string, _id: string, r: Request) => {
    expect(new URL(r.url).searchParams.has('archive')).toBe(true)
    expect(new URL(r.url).searchParams.get('v')).toBe('3')
    return Response.json(['a.txt'])
  })
  expect(await readArchive('u', 'i', 3)).toEqual(['a.txt'])
  h.download.mockResolvedValueOnce(Response.json([]))
  expect(await readArchive('u', 'i')).toEqual([])
  h.download.mockResolvedValueOnce(
    new Response('PK', { headers: { 'content-type': 'application/zip' } }),
  )
  await expect(readArchive('u', 'i', 1)).rejects.toThrow(
    'Entries are only listed for the current version',
  )
})

test('writes bytes in memory as an upload, in parts, and cancels a failed one', async () => {
  const parts: [string, number, number][] = []
  h.transfer.mockImplementation(
    async (_u: string, _id: string, verb: string, start: number, r: Request) => {
      parts.push([verb, start, verb === 'PATCH' ? (await r.arrayBuffer()).byteLength : 0])
      return verb === 'POST' ? { result: 'file' } : {}
    },
  )
  const data = Buffer.alloc(UPLOAD_PART + 5, 1)
  expect(await writeBytes('u', { parent: null, name: 'a.bin', data })).toBe('file')
  expect(h.begin).toHaveBeenCalledWith('u', {
    parent: null,
    name: 'a.bin',
    base: 0,
    size: UPLOAD_PART + 5,
  })
  expect(parts).toEqual([
    ['PATCH', 0, UPLOAD_PART],
    ['PATCH', UPLOAD_PART, 5],
    ['POST', 0, 0],
  ])
  parts.length = 0
  expect(await writeBytes('u', { parent: null, name: 'empty', data: Buffer.alloc(0) })).toBe('file')
  expect(parts).toEqual([['POST', 0, 0]])
  parts.length = 0
  h.transfer.mockImplementation(async (_u: string, _id: string, verb: string) => {
    parts.push([verb, 0, 0])
    if (verb === 'POST') throw new Error('quota')
    if (verb === 'DELETE') throw new Error('already gone')
    return {}
  })
  await expect(writeBytes('u', { parent: null, name: 'a', data: Buffer.from('x') })).rejects.toThrow(
    'quota',
  )
  expect(parts.map((p) => p[0])).toEqual(['PATCH', 'POST', 'DELETE'])
})
