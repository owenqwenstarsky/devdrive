// Desktop platform policy: pure decisions the main process applies to the renderer at drive://app.
// Kept free of Electron imports so it can be unit tested in memory.

/** The private origin the renderer runs at. */
export const APP_ORIGIN = 'drive://app'
/** window.open target name the Slides presenter view uses (packages/editors/src/slides/Presenter.tsx). */
export const PRESENTER_WINDOW = 'devdrive-presenter'

/** Parse a drive://app URL; null for anything else (other hosts, credentials or ports included). */
export function appUrl(value: unknown): URL | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'drive:' || url.host !== 'app' || url.username || url.password) return null
    return url
  } catch {
    return null
  }
}

/* ───────────────────────── Permissions ───────────────────────── */

/**
 * Permissions the first-party renderer may use, only from the main frame of the main window at
 * drive://app. Every other permission, frame, window and origin is denied:
 *
 * - clipboard-sanitized-write: allowed. navigator.clipboard.writeText/write (copy clone URLs, share
 *   links, links in documents). Only sanitized formats are written.
 * - clipboard-read: allowed. navigator.clipboard.read() for menu and command-palette paste in
 *   Sheets. Keyboard paste uses the paste event and needs no permission.
 * - fullscreen: allowed. Slides presenting (element.requestFullscreen) and the fullscreen button of
 *   video previews. Both follow a click.
 * - deprecated-sync-clipboard-read: denied. execCommand('paste') is not used.
 * - automatic-fullscreen: denied. Fullscreen without a user gesture is not needed.
 * - notifications: denied. Sync notifications come from the main process, not the renderer.
 * - media, display-capture, speaker-selection: denied. No camera, microphone or screen capture.
 *   Playing audio and video needs no permission.
 * - pointerLock, keyboardLock: denied. Not used.
 * - window-management: denied. The presenter view opens a normal popup and does not place windows.
 * - openExternal: denied. External links are validated and opened by the main process instead.
 * - geolocation, midi, hid, serial, usb, bluetooth, sensors, idle-detection, storage-access,
 *   local-fonts, fileSystem, web-printing, wake locks and anything unknown: denied. Not used.
 *   (window.print() needs no permission.)
 */
export const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set([
  'clipboard-sanitized-write',
  'clipboard-read',
  'fullscreen',
])

export type PermissionContext = {
  /** The request comes from the main window's web contents (not the presenter popup or a guest). */
  appWindow: boolean
  isMainFrame: boolean
  /** Origin of the requesting frame, when Electron provides it (permission checks). */
  origin?: string
  /** URL the requesting frame last loaded. */
  url?: string
  /** Set by Electron only for cross-origin subframes. */
  embeddingOrigin?: string
}

/** Decide a permission request or check. */
export function allowPermission(permission: string, context: PermissionContext): boolean {
  if (!ALLOWED_PERMISSIONS.has(permission)) return false
  if (!context.appWindow || !context.isMainFrame || context.embeddingOrigin) return false
  if (context.origin === undefined && context.url === undefined) return false
  if (context.origin !== undefined && context.origin.replace(/\/$/, '') !== APP_ORIGIN) return false
  if (context.url !== undefined && !appUrl(context.url)) return false
  return true
}

/* ───────────────────────── Navigation, new windows and downloads ───────────────────────── */

const EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:'])
const DOWNLOAD_PATH = /^\/api\/v1\/download\/[^/]+$/

export type Destination =
  /** Open in the system browser or mail app (validated). */
  | { kind: 'external'; url: string }
  /** File content from the API: save it through the authenticated proxy with a save dialog. */
  | { kind: 'download'; path: string }
  /** A page of the app itself (not an API route). */
  | { kind: 'app'; url: string }
  | { kind: 'deny' }

/**
 * Classify a URL the renderer tries to navigate to or open. External links are limited to the
 * schemes the editors offer (interop/links.ts: http, https, mailto, tel), without credentials.
 */
export function destination(raw: unknown): Destination {
  if (typeof raw !== 'string' || !raw || raw.length > 2048) return { kind: 'deny' }
  const app = appUrl(raw)
  if (app) {
    if (DOWNLOAD_PATH.test(app.pathname)) return { kind: 'download', path: app.pathname + app.search }
    if (app.pathname === '/api' || app.pathname.startsWith('/api/')) return { kind: 'deny' }
    return { kind: 'app', url: app.href }
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { kind: 'deny' }
  }
  if (!EXTERNAL_SCHEMES.has(url.protocol) || url.username || url.password) return { kind: 'deny' }
  if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.hostname) return { kind: 'deny' }
  if ((url.protocol === 'mailto:' || url.protocol === 'tel:') && !url.pathname) return { kind: 'deny' }
  return { kind: 'external', url: url.href }
}

export type WindowOpen = { kind: 'presenter' } | Destination

/**
 * window.open and target=_blank links. Only the Slides presenter view may open an in-app window:
 * a blank, same-origin popup the opener renders into. Everything else is routed by destination().
 */
export function windowOpen(
  details: { url: string; frameName: string },
  fromAppWindow: boolean,
): WindowOpen {
  if (
    fromAppWindow &&
    details.frameName === PRESENTER_WINDOW &&
    (details.url === 'about:blank' || details.url === '')
  )
    return { kind: 'presenter' }
  return destination(details.url)
}

/**
 * Downloads that reach the session download manager. Blob downloads (exports the renderer builds)
 * use the normal save dialog; API file downloads go through the authenticated proxy instead (the
 * download manager does not carry the account's token); anything else is cancelled.
 */
export function downloadAction(url: string): 'allow' | 'proxy' | 'deny' {
  if (url.startsWith('blob:' + APP_ORIGIN + '/')) return 'allow'
  return destination(url).kind === 'download' ? 'proxy' : 'deny'
}

/** File name from a Content-Disposition header, safe to offer in a save dialog. */
export function attachmentName(
  disposition: string | null | undefined,
  fallback = 'download',
  platform: string = process.platform,
) {
  let name = ''
  const star = disposition?.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/)
  if (star)
    try {
      name = decodeURIComponent(star[1].trim())
    } catch {
      name = ''
    }
  if (!name) {
    const plain = disposition?.match(/filename\s*=\s*(?:"([^"]*)"|([^;]+))/)
    name = (plain?.[1] ?? plain?.[2] ?? '').trim()
  }
  // Windows allows fewer characters, and its save dialog refuses a suggested name with others.
  const unsafe = platform === 'win32' ? /[\u0000-\u001f\u007f/\\:<>"|?*]/g : /[\u0000-\u001f\u007f/\\:]/g
  const safe = name
    .replace(unsafe, '_')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 200)
  return safe || fallback
}

/* ───────────────────────── API proxy ───────────────────────── */

/** API routes the drive:// protocol forwards to the signed-in instance (see oauth.ts authorized). */
export function proxyPath(url: URL): string | null {
  if (url.pathname.startsWith('/api/v1/') || url.pathname.startsWith('/api/collab/'))
    return url.pathname + url.search
  return null
}

/**
 * Request headers forwarded to the instance: byte ranges (previews, media seeking) and the body and
 * response types (JSON posts, Server-Sent Events). Authorization and X-DevDrive are added by
 * authorized(); cookies, origin and anything else from the renderer are dropped.
 */
export const FORWARD_REQUEST_HEADERS = ['range', 'content-type', 'accept'] as const

export function proxyRequestHeaders(source: Headers): Headers {
  const headers = new Headers()
  for (const k of FORWARD_REQUEST_HEADERS) {
    const v = source.get(k)
    if (v) headers.set(k, v)
  }
  return headers
}

/** Response headers passed back to the renderer. */
export const FORWARD_RESPONSE_HEADERS = [
  'content-type',
  'cache-control',
  'content-range',
  'accept-ranges',
  'content-length',
  'content-disposition',
] as const

/**
 * Response headers for the renderer. API responses are sandboxed documents if anything ever renders
 * them as a page. Inline PDFs are the exception: the preview shows them in an iframe and the PDF
 * viewer does not run in a sandboxed document; nosniff keeps the declared type.
 */
export function proxyResponseHeaders(source: Headers): Headers {
  const h = new Headers()
  for (const k of FORWARD_RESPONSE_HEADERS) {
    const v = source.get(k)
    if (v) h.set(k, v)
  }
  // fetch() in the main process decodes compressed bodies, so an encoded length would be wrong.
  if (source.get('content-encoding')) h.delete('content-length')
  h.set('x-content-type-options', 'nosniff')
  const pdf =
    /^application\/pdf\s*(;|$)/i.test(h.get('content-type') ?? '') &&
    !/^\s*attachment/i.test(h.get('content-disposition') ?? '')
  if (!pdf) h.set('content-security-policy', "sandbox; default-src 'none'")
  return h
}

/**
 * How a failed proxied request reaches the renderer. Network failures (offline, instance down,
 * timeouts) become network errors, as fetch() reports them on the web, so editors keep changes and
 * retry. Only missing or rejected credentials become 401 "sign in" responses.
 */
export function proxyFailure(e: unknown): 'network' | 'auth' {
  const name = (e as { name?: unknown } | null)?.name
  if (e instanceof TypeError || name === 'AbortError' || name === 'TimeoutError') return 'network'
  return 'auth'
}

/* ───────────────────────── Context menu ───────────────────────── */

export type ContextParams = {
  isEditable: boolean
  selectionText: string
  misspelledWord: string
  dictionarySuggestions: string[]
  linkURL: string
  editFlags: {
    canCut: boolean
    canCopy: boolean
    canPaste: boolean
    canSelectAll: boolean
  }
}

export type ContextItem =
  | { type: 'separator' }
  | { type: 'role'; role: 'cut' | 'copy' | 'paste' | 'selectAll'; enabled: boolean }
  | { type: 'spelling'; word: string }
  | { type: 'learn'; word: string }
  | { type: 'copyLink'; url: string }

/**
 * Native context menu for text the renderer does not handle itself (the editors call preventDefault
 * on their own context menus, so Electron never shows this there): spelling suggestions and the
 * standard edit commands in text fields, Copy for selected text, Copy Link for external links.
 * No Undo or Redo (as in Chrome): the editors keep their own history, which native undo bypasses.
 */
export function contextMenuItems(p: ContextParams): ContextItem[] {
  const items: ContextItem[] = []
  if (p.isEditable && p.misspelledWord) {
    for (const word of p.dictionarySuggestions.slice(0, 5)) items.push({ type: 'spelling', word })
    items.push({ type: 'learn', word: p.misspelledWord }, { type: 'separator' })
  }
  if (p.isEditable)
    items.push(
      { type: 'role', role: 'cut', enabled: p.editFlags.canCut },
      { type: 'role', role: 'copy', enabled: p.editFlags.canCopy },
      { type: 'role', role: 'paste', enabled: p.editFlags.canPaste },
      { type: 'role', role: 'selectAll', enabled: p.editFlags.canSelectAll },
    )
  else if (p.selectionText.trim())
    items.push({ type: 'role', role: 'copy', enabled: p.editFlags.canCopy })
  const link = destination(p.linkURL)
  if (link.kind === 'external') {
    if (items.length) items.push({ type: 'separator' })
    items.push({ type: 'copyLink', url: link.url })
  }
  return items
}
