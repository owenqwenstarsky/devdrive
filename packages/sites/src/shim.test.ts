// @vitest-environment node
// The script the sites service adds to a files site's pages: where it goes, and what it does in a page
// whose origin is opaque (a small stand-in for the browser objects it touches).
import { runInNewContext } from 'node:vm'
import { describe, expect, test, vi } from 'vitest'
import { SHIM, withShim } from './shim'

const put = (html: string) => withShim(Buffer.from(html)).toString()

describe('placement', () => {
  test.each([
    ['<!doctype html><html lang="en"><head>', '<meta charset="utf-8"></head><body></body></html>'],
    ['<!DOCTYPE html>\n<!-- built -->\n<html data-x="a>b">\n<head class="h">', '<script>1</script>'],
    ['<!doctype html>', '<meta charset=utf-8><title>No head tag</title>'],
    ['', '<p>Bare fragment</p>'],
    ['\uFEFF<!doctype html><html><head>', '<title>é</title>'],
    ['', '<header>Not a head tag</header>'],
  ])('after %j', (before, after) => {
    expect(put(before + after)).toBe(before + SHIM + after)
  })
  test('keeps bytes that aren’t UTF-8', () => {
    const page = Buffer.concat([Buffer.from('<!doctype html><p>'), Buffer.from([0xe9, 0xff])])
    const out = withShim(page)
    expect(out.length).toBe(page.length + Buffer.byteLength(SHIM))
    expect(out.subarray(-2)).toEqual(Buffer.from([0xe9, 0xff]))
  })
  test('an unclosed comment doesn’t hang or move it', () => {
    const page = '<!--'.repeat(4000)
    expect(put(page)).toBe(SHIM + page)
  })
})

describe('in the page', () => {
  function page(origin = 'null') {
    const refuse = (): never => {
      throw Object.assign(new Error('denied'), { name: 'SecurityError' })
    }
    const location = { origin: 'https://sites.test', assign: vi.fn() }
    const here = 'https://sites.test/ann/app/'
    // Chrome's rule for opaque origins: only the query and fragment may change.
    const change = vi.fn((_state: unknown, _title: string, url?: string) => {
      if (url != null && new URL(url, here).pathname !== '/ann/app/') refuse()
    })
    const history = { pushState: change, replaceState: change }
    const remove = vi.fn()
    const document = { currentScript: { remove }, baseURI: here } as Record<string, unknown>
    Object.defineProperty(document, 'cookie', { get: refuse, set: refuse, configurable: true })
    const window = { origin, location, history, document } as Record<string, any>
    for (const n of ['localStorage', 'sessionStorage'])
      Object.defineProperty(window, n, { get: refuse, configurable: true })
    runInNewContext(SHIM.replace(/^<script>|<\/script>$/g, ''), { window, document, URL, Map })
    return { window, document, location, history, change, remove }
  }
  test('storage works for as long as the page is open', () => {
    const { window, document, remove } = page()
    const s = window.localStorage
    s.setItem('a', 1)
    s.setItem('b', 'two')
    expect([s.getItem('a'), s.getItem('none'), s.length, s.key(1), s.key(9)]).toEqual([
      '1',
      null,
      2,
      'b',
      null,
    ])
    s.removeItem('a')
    expect(s.length).toBe(1)
    s.clear()
    expect(s.length).toBe(0)
    window.sessionStorage.setItem('x', 'y')
    expect(s.getItem('x')).toBeNull()
    document.cookie = 'a=b'
    expect(document.cookie).toBe('')
    expect(remove).toHaveBeenCalled()
  })
  test('a refused pushState loads the address; a refused replaceState stays', () => {
    const { history, location, change } = page()
    history.pushState({ n: 1 }, '', '?tab=2')
    expect(location.assign).not.toHaveBeenCalled()
    history.pushState({ n: 2 }, '', '/ann/app/about')
    expect(location.assign).toHaveBeenCalledExactlyOnceWith('https://sites.test/ann/app/about')
    history.replaceState({ n: 3 }, '', '/ann/app/login')
    expect(location.assign).toHaveBeenCalledTimes(1)
    expect(change).toHaveBeenLastCalledWith({ n: 3 }, '')
    // Another host was never allowed, and still isn't.
    expect(() => history.pushState(null, '', 'https://evil.test/')).toThrow('denied')
    expect(location.assign).toHaveBeenCalledTimes(1)
  })
  test('other failures pass through', () => {
    const { history, change } = page()
    change.mockImplementation(() => {
      throw new Error('could not be cloned')
    })
    expect(() => history.pushState(null, '', '/ann/app/x')).toThrow('could not be cloned')
  })
  test('outside the sandbox nothing is changed', () => {
    const { window, history, change } = page('https://sites.test')
    expect(() => window.localStorage).toThrow('denied')
    expect(history.pushState).toBe(change)
  })
})
