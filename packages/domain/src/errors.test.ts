import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { Fault, check, fresh, reserve } from './policy'
import {
  codeFor,
  conflict,
  diskFull,
  forbidden,
  invalid,
  protectedRange,
  quotaExceeded,
  staleDraft,
  staleHead,
  toResponse,
  tooLarge,
  unavailable,
  writerOutdated,
} from './errors'

const thrown = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return toResponse(e)
  }
  throw new Error('did not throw')
}

describe('typed error mapping', () => {
  test.each([
    [staleHead(4, 3), 409, 'stale_head', { head: 4, base: 3 }],
    [staleDraft(7), 409, 'stale_draft', { sequence: 7 }],
    [writerOutdated(2), 409, 'writer_outdated', { required: 2 }],
    [tooLarge(4_000_002, 4_000_000), 413, 'too_large', { bytes: 4_000_002, limit: 4_000_000 }],
    [quotaExceeded(), 409, 'quota', undefined],
    [unavailable(), 404, 'unavailable', undefined],
    [forbidden(), 403, 'forbidden', undefined],
    [invalid(['a: bad']), 400, 'invalid', { issues: ['a: bad'] }],
    [protectedRange(['Budget!A1']), 403, 'protected', { violations: ['Budget!A1'] }],
    [conflict('Live file'), 409, 'conflict', undefined],
  ] as const)('%# maps to %i %s', (fault, status, code, details) => {
    const r = toResponse(fault)
    expect(r.status).toBe(status)
    expect(r.body.code).toBe(code)
    expect(r.body.details).toEqual(details)
    expect(r.body.error).toBe(fault.message)
  })

  test('policy helpers carry codes', () => {
    expect(thrown(() => fresh(2, 3)).body).toMatchObject({
      code: 'stale_head',
      details: { head: 3, base: 2 },
    })
    expect(thrown(() => reserve(100n, 1n, 100n)).body.code).toBe('quota')
    expect(thrown(() => check(false, 'Nope', 403, 'protected', { violations: [] })).body.code).toBe(
      'protected',
    )
  })

  test('faults without a code get one from their status', () => {
    expect(toResponse(new Fault('Unknown item', 404)).body.code).toBe('unavailable')
    expect(toResponse(new Fault('Access denied', 403)).body.code).toBe('forbidden')
    expect(toResponse(new Fault('Too large', 413)).body.code).toBe('too_large')
    expect(toResponse(new Fault('Bad')).body.code).toBe('invalid')
    expect(toResponse(new Fault('Confirm inherited access changes', 409)).body.code).toBe('conflict')
    expect(toResponse(new Fault('Storage quota exceeded', 409)).body.code).toBe('quota')
    expect(toResponse(new Fault('Sign in', 401)).body).toEqual({ error: 'Sign in' })
    expect(codeFor(418)).toBeUndefined()
  })

  test('validation and JSON failures are 400 invalid with issues', () => {
    const zod = (() => {
      try {
        z.object({ base: z.int() }).parse({ base: 'x' })
      } catch (e) {
        return e
      }
    })()
    const r = toResponse(zod)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('invalid')
    expect((r.body.details?.issues as string[])[0]).toMatch(/^base: /)
    expect(toResponse(new SyntaxError('Unexpected token'))).toEqual({
      status: 400,
      body: { error: 'Check the supplied fields', code: 'invalid' },
    })
  })

  test('disk full is 507 storage_full from the filesystem or PostgreSQL', () => {
    const enospc = Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    expect(toResponse(enospc)).toMatchObject({ status: 507, body: { code: 'storage_full' } })
    expect(diskFull({ code: 'P2010', meta: { code: '53100' } })).toBe(true)
    expect(diskFull(new Error('could not extend file "base/1/2"'))).toBe(true)
    expect(diskFull(new Error('boom'))).toBe(false)
    expect(diskFull(null)).toBe(false)
  })

  test('database conflicts and unknown errors', () => {
    expect(toResponse({ code: 'P2002' })).toMatchObject({ status: 409, body: { code: 'conflict' } })
    expect(toResponse({ code: 'P2025' })).toMatchObject({ status: 404, body: { code: 'unavailable' } })
    // Internal messages never leak.
    expect(toResponse(new Error('password=hunter2'))).toEqual({
      status: 500,
      body: { error: 'Operation unavailable' },
    })
  })
})
