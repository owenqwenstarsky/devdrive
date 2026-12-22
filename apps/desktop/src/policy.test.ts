import { describe, expect, test } from 'vitest'
import {
  ALLOWED_PERMISSIONS,
  allowPermission,
  appUrl,
  attachmentName,
  contextMenuItems,
  destination,
  downloadAction,
  proxyFailure,
  proxyPath,
  proxyRequestHeaders,
  proxyResponseHeaders,
  windowOpen,
  type ContextParams,
} from './policy'

const main = { appWindow: true, isMainFrame: true, url: 'drive://app/repositories/abc' }

describe('permissions', () => {
  test('clipboard writes, clipboard reads and fullscreen are allowed for the app main frame', () => {
    for (const p of ['clipboard-sanitized-write', 'clipboard-read', 'fullscreen'])
      expect(allowPermission(p, main)).toBe(true)
    expect(allowPermission('clipboard-read', { ...main, url: undefined, origin: 'drive://app' })).toBe(
      true,
    )
  })

  test('every other permission is denied', () => {
    for (const p of [
      'notifications',
      'media',
      'display-capture',
      'pointerLock',
      'keyboardLock',
      'window-management',
      'openExternal',
      'geolocation',
      'deprecated-sync-clipboard-read',
      'automatic-fullscreen',
      'unknown',
    ])
      expect(allowPermission(p, main)).toBe(false)
    expect([...ALLOWED_PERMISSIONS].sort()).toEqual([
      'clipboard-read',
      'clipboard-sanitized-write',
      'fullscreen',
    ])
  })

  test('other windows, subframes and origins are denied', () => {
    const p = 'clipboard-sanitized-write'
    expect(allowPermission(p, { ...main, appWindow: false })).toBe(false)
    expect(allowPermission(p, { ...main, isMainFrame: false })).toBe(false)
    expect(allowPermission(p, { ...main, embeddingOrigin: 'drive://app' })).toBe(false)
    expect(allowPermission(p, { ...main, url: 'https://example.com/' })).toBe(false)
    expect(allowPermission(p, { ...main, url: 'drive://evil/' })).toBe(false)
    expect(allowPermission(p, { ...main, url: 'about:blank' })).toBe(false)
    expect(allowPermission(p, { ...main, origin: 'https://example.com' })).toBe(false)
    expect(allowPermission(p, { ...main, origin: 'null' })).toBe(false)
    expect(allowPermission(p, { appWindow: true, isMainFrame: true })).toBe(false)
  })
})

describe('destinations', () => {
  test('external links open only for http, https, mailto and tel', () => {
    expect(destination('https://example.com/a?b#c')).toEqual({
      kind: 'external',
      url: 'https://example.com/a?b#c',
    })
    expect(destination('http://example.com')).toEqual({ kind: 'external', url: 'http://example.com/' })
    expect(destination('mailto:a@example.com').kind).toBe('external')
    expect(destination('tel:+15551234').kind).toBe('external')
    for (const bad of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,hi',
      'smb://host/share',
      'https://user:pass@example.com/',
      'mailto:',
      'about:blank',
      'not a url',
      '',
      'https://example.com/' + 'a'.repeat(2100),
    ])
      expect(destination(bad)).toEqual({ kind: 'deny' })
    expect(destination(undefined)).toEqual({ kind: 'deny' })
  })

  test('API file downloads are proxied, other API routes refused, app pages recognised', () => {
    expect(destination('drive://app/api/v1/download/abc?v=3&save')).toEqual({
      kind: 'download',
      path: '/api/v1/download/abc?v=3&save',
    })
    expect(destination('drive://app/api/v1/download/abc/../../items')).toEqual({ kind: 'deny' })
    expect(destination('drive://app/api/v1/items')).toEqual({ kind: 'deny' })
    expect(destination('drive://app/api/collab/rooms/x/events')).toEqual({ kind: 'deny' })
    expect(destination('drive://app/api')).toEqual({ kind: 'deny' })
    expect(destination('drive://app/files/abc')).toEqual({
      kind: 'app',
      url: 'drive://app/files/abc',
    })
    expect(destination('drive://other/files')).toEqual({ kind: 'deny' })
    expect(appUrl('drive://u:p@app/')).toBeNull()
  })

  test('only the presenter popup opens an in-app window', () => {
    expect(windowOpen({ url: 'about:blank', frameName: 'devdrive-presenter' }, true)).toEqual({
      kind: 'presenter',
    })
    expect(windowOpen({ url: 'about:blank', frameName: 'devdrive-presenter' }, false)).toEqual({
      kind: 'deny',
    })
    expect(windowOpen({ url: 'about:blank', frameName: 'other' }, true)).toEqual({ kind: 'deny' })
    expect(windowOpen({ url: 'https://example.com/', frameName: 'devdrive-presenter' }, true)).toEqual({
      kind: 'external',
      url: 'https://example.com/',
    })
    expect(windowOpen({ url: 'drive://app/files/x', frameName: '' }, true).kind).toBe('app')
  })

  test('session downloads', () => {
    expect(downloadAction('blob:drive://app/1b4e28ba-2fa1-11d2-883f-0016d3cca427')).toBe('allow')
    expect(downloadAction('drive://app/api/v1/download/abc?v=1')).toBe('proxy')
    expect(downloadAction('blob:https://example.com/x')).toBe('deny')
    expect(downloadAction('https://example.com/file.zip')).toBe('deny')
    expect(downloadAction('data:text/plain,hi')).toBe('deny')
  })

  test('download file names are taken from Content-Disposition and made safe', () => {
    expect(attachmentName("attachment; filename*=UTF-8''Q3%20report.pdf")).toBe('Q3 report.pdf')
    expect(attachmentName('inline; filename="notes.txt"')).toBe('notes.txt')
    expect(attachmentName("attachment; filename*=UTF-8''..%2F..%2Fetc%2Fpasswd")).toBe('_.._etc_passwd')
    expect(attachmentName("attachment; filename*=UTF-8''%E0%A4%A")).toBe('download')
    expect(attachmentName("attachment; filename*=UTF-8''.hidden")).toBe('hidden')
    expect(attachmentName(null, 'file')).toBe('file')
  })
  test('download names leave out what Windows can’t store, on Windows', () => {
    const header = "attachment; filename*=UTF-8''" + encodeURIComponent('a<b>"c"|d?*.txt')
    expect(attachmentName(header, 'file', 'win32')).toBe('a_b__c__d__.txt')
    expect(attachmentName(header, 'file', 'darwin')).toBe('a<b>"c"|d?*.txt')
  })
})

describe('API proxy', () => {
  test('forwards only the API routes the instance serves', () => {
    expect(proxyPath(new URL('drive://app/api/v1/items?after=2'))).toBe('/api/v1/items?after=2')
    expect(proxyPath(new URL('drive://app/api/collab/rooms/x/events?client=a'))).toBe(
      '/api/collab/rooms/x/events?client=a',
    )
    expect(proxyPath(new URL('drive://app/api/auth/sign-out'))).toBeNull()
    expect(proxyPath(new URL('drive://app/api/v1/../auth/x'))).toBeNull()
    expect(proxyPath(new URL('drive://app/files'))).toBeNull()
  })

  test('forwards range, content type and accept; drops credentials and other headers', () => {
    const h = proxyRequestHeaders(
      new Headers({
        range: 'bytes=0-99',
        'content-type': 'application/json',
        accept: 'text/event-stream',
        cookie: 'a=b',
        authorization: 'Bearer x',
        origin: 'drive://app',
        'x-devdrive': '1',
      }),
    )
    expect([...h.entries()].sort()).toEqual([
      ['accept', 'text/event-stream'],
      ['content-type', 'application/json'],
      ['range', 'bytes=0-99'],
    ])
  })

  test('response headers: sandboxed, nosniff, no stale encoded length', () => {
    const json = proxyResponseHeaders(
      new Headers({ 'content-type': 'application/json', 'set-cookie': 'a=b', 'content-length': '9' }),
    )
    expect(json.get('content-security-policy')).toBe("sandbox; default-src 'none'")
    expect(json.get('x-content-type-options')).toBe('nosniff')
    expect(json.get('set-cookie')).toBeNull()
    expect(json.get('content-length')).toBe('9')
    const gzip = proxyResponseHeaders(
      new Headers({ 'content-type': 'text/plain', 'content-encoding': 'gzip', 'content-length': '9' }),
    )
    expect(gzip.get('content-length')).toBeNull()
    expect(gzip.get('content-encoding')).toBeNull()
    const media = proxyResponseHeaders(
      new Headers({
        'content-type': 'video/mp4',
        'content-range': 'bytes 0-9/100',
        'accept-ranges': 'bytes',
      }),
    )
    expect(media.get('content-range')).toBe('bytes 0-9/100')
    expect(media.get('accept-ranges')).toBe('bytes')
  })

  test('inline PDFs are not sandboxed so the preview can show them; PDF downloads are', () => {
    const inline = proxyResponseHeaders(
      new Headers({ 'content-type': 'application/pdf', 'content-disposition': 'inline; filename*=x' }),
    )
    expect(inline.get('content-security-policy')).toBeNull()
    expect(inline.get('x-content-type-options')).toBe('nosniff')
    const saved = proxyResponseHeaders(
      new Headers({ 'content-type': 'application/pdf', 'content-disposition': 'attachment; x' }),
    )
    expect(saved.get('content-security-policy')).toBe("sandbox; default-src 'none'")
    const html = proxyResponseHeaders(new Headers({ 'content-type': 'application/pdfx' }))
    expect(html.get('content-security-policy')).toBe("sandbox; default-src 'none'")
  })

  test('network failures stay network errors; credential failures ask to sign in', () => {
    expect(proxyFailure(new TypeError('fetch failed'))).toBe('network')
    expect(proxyFailure(new DOMException('timed out', 'TimeoutError'))).toBe('network')
    expect(proxyFailure(new DOMException('aborted', 'AbortError'))).toBe('network')
    expect(proxyFailure(new Error('Reconnect your account'))).toBe('auth')
    expect(proxyFailure(new Error('Connection required'))).toBe('auth')
    expect(proxyFailure(null)).toBe('auth')
  })
})

describe('context menu', () => {
  const flags = {
    canCut: true,
    canCopy: true,
    canPaste: true,
    canSelectAll: true,
  }
  const base: ContextParams = {
    isEditable: false,
    selectionText: '',
    misspelledWord: '',
    dictionarySuggestions: [],
    linkURL: '',
    editFlags: flags,
  }

  test('nothing for plain page areas', () => {
    expect(contextMenuItems(base)).toEqual([])
  })

  test('text fields get spelling suggestions and edit commands', () => {
    const items = contextMenuItems({
      ...base,
      isEditable: true,
      misspelledWord: 'teh',
      dictionarySuggestions: ['the', 'ten'],
    })
    expect(items.slice(0, 3)).toEqual([
      { type: 'spelling', word: 'the' },
      { type: 'spelling', word: 'ten' },
      { type: 'learn', word: 'teh' },
    ])
    expect(items.filter((i) => i.type === 'role').map((i) => i.type === 'role' && i.role)).toEqual([
      'cut',
      'copy',
      'paste',
      'selectAll',
    ])
    expect(
      contextMenuItems({ ...base, isEditable: true, editFlags: { ...flags, canPaste: false } }),
    ).toContainEqual({ type: 'role', role: 'paste', enabled: false })
  })

  test('selected text can be copied; only external links can be copied as links', () => {
    expect(contextMenuItems({ ...base, selectionText: 'hello' })).toEqual([
      { type: 'role', role: 'copy', enabled: true },
    ])
    expect(contextMenuItems({ ...base, linkURL: 'https://example.com/' })).toEqual([
      { type: 'copyLink', url: 'https://example.com/' },
    ])
    expect(contextMenuItems({ ...base, linkURL: 'javascript:alert(1)' })).toEqual([])
  })
})
