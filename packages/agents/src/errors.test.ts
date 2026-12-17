import { expect, test } from 'vitest'
import { z } from 'zod'
import { Fault } from '../../domain/src/policy'
import { failure, toolError } from './errors'

test('faults keep their message, code and details, with a hint for the code', () => {
  expect(failure(new Fault('Revision changed', 409, 'stale_head', { head: 3, base: 2 }))).toEqual({
    error: 'Revision changed',
    code: 'stale_head',
    details: { head: 3, base: 2 },
    hint: expect.stringContaining('Read it again'),
  })
  expect(failure(new Fault('Odd', 418))).toEqual({ error: 'Odd' })
})
test('rate limits and invalid input are named', () => {
  expect(failure(new Fault('Try again later', 429))).toMatchObject({ code: 'rate_limited' })
  const zod = (() => {
    try {
      z.object({ a: z.string() }).parse({})
    } catch (e) {
      return e
    }
  })()
  expect(failure(zod)).toMatchObject({
    code: 'invalid',
    details: { issues: [expect.stringContaining('a:')] },
  })
})
test('tool errors carry the failure as JSON text', () => {
  expect(toolError(new Fault('Item unavailable', 404))).toEqual({
    isError: true,
    content: [{ type: 'text', text: expect.stringContaining('"code":"unavailable"') }],
  })
})
