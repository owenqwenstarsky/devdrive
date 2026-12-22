// @vitest-environment node
// Replacing files on Windows, where another program may have them open. The disk is a fake.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({ rename: vi.fn(async (_from: string, _to: string) => {}) }))
vi.mock('node:fs/promises', () => ({ rename: h.rename }))
const { checkReplaceable, inUse, replace } = await import('./files')

const failure = (code: string) => Object.assign(Error(code), { code })
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const on = (value: string) => Object.defineProperty(process, 'platform', { ...platform, value })
beforeEach(() => {
  h.rename.mockReset()
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', platform)
})

test('only Windows reports files in use, with these codes', () => {
  on('win32')
  expect(['EBUSY', 'EPERM', 'EACCES'].every((c) => inUse(failure(c)))).toBe(true)
  expect(inUse(failure('ENOENT'))).toBe(false)
  expect(inUse(undefined)).toBe(false)
  on('darwin')
  expect(inUse(failure('EPERM'))).toBe(false)
})

describe('replace', () => {
  test('tries a file in use again on Windows', async () => {
    on('win32')
    h.rename.mockRejectedValueOnce(failure('EPERM')).mockRejectedValueOnce(failure('EBUSY'))
    const done = replace('/a.tmp', '/a')
    await vi.runAllTimersAsync()
    await done
    expect(h.rename.mock.calls).toEqual(Array(3).fill(['/a.tmp', '/a']))
  })
  test('gives up after a while, and at once on other errors', async () => {
    on('win32')
    h.rename.mockRejectedValue(failure('EBUSY'))
    const done = expect(replace('/a.tmp', '/a')).rejects.toThrow('EBUSY')
    await vi.runAllTimersAsync()
    await done
    expect(h.rename.mock.calls.length).toBeGreaterThan(3)
    h.rename.mockReset().mockRejectedValue(failure('ENOSPC'))
    await expect(replace('/a.tmp', '/a')).rejects.toThrow('ENOSPC')
    expect(h.rename).toHaveBeenCalledTimes(1)
  })
  test('never retries elsewhere', async () => {
    on('darwin')
    h.rename.mockRejectedValue(failure('EPERM'))
    await expect(replace('/a.tmp', '/a')).rejects.toThrow('EPERM')
    expect(h.rename).toHaveBeenCalledTimes(1)
  })
})

test('a file is checked by renaming it to itself, on Windows only', async () => {
  on('darwin')
  await checkReplaceable('/a')
  expect(h.rename).not.toHaveBeenCalled()
  on('win32')
  h.rename.mockRejectedValue(failure('EBUSY'))
  await expect(checkReplaceable('/a')).rejects.toThrow('EBUSY')
  expect(h.rename).toHaveBeenCalledWith('/a', '/a')
})
