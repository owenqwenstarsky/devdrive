// Browser platform helpers shared by the web app and the desktop renderer.
//
// The same UI runs on https origins, on plain-HTTP LAN origins (no secure context: no async clipboard
// and no crypto.randomUUID) and in Electron at drive://app (strict CSP, a permission handler, and
// an origin that is not the instance's public URL). These helpers never throw and report failure so
// callers can show a friendly message instead of an error dialog.

/* ───────────────────────── Clipboard ───────────────────────── */

/**
 * Copy plain text with the legacy copy command, through a hidden textarea. Synchronous, so call it
 * from the user's gesture. The textarea goes inside an open modal dialog when there is one, because
 * everything outside a modal dialog is inert and cannot be selected.
 */
export function copyTextFallback(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false
  const active = document.activeElement as HTMLElement | null
  const selection = document.getSelection?.()
  const ranges: Range[] = []
  for (let i = 0; selection && i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i))
  const host =
    active?.closest?.('dialog[open]') ??
    Array.from(document.querySelectorAll('dialog[open]')).pop() ??
    document.body
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.setAttribute('aria-hidden', 'true')
  area.tabIndex = -1
  // Off-screen but selectable; 12pt keeps iOS from zooming.
  area.style.cssText =
    'position:fixed;top:0;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;font-size:12pt'
  host.appendChild(area)
  let ok = false
  try {
    area.focus({ preventScroll: true })
    area.select()
    area.setSelectionRange(0, text.length)
    ok = typeof document.execCommand === 'function' && document.execCommand('copy')
  } catch {
    ok = false
  } finally {
    area.remove()
    try {
      active?.focus?.({ preventScroll: true })
      if (selection && ranges.length) {
        selection.removeAllRanges()
        for (const r of ranges) selection.addRange(r)
      }
    } catch {
      // Restoring focus or selection is best effort.
    }
  }
  return ok
}

/**
 * Copy text to the system clipboard. Uses the async clipboard API where it exists and falls back to
 * the copy command when it is missing (insecure origins) or refuses (permission denied, document
 * not focused). Resolves to whether the text was copied; never rejects.
 *
 * Call it synchronously from the click or key handler, before any `await`: browsers only allow
 * clipboard writes during a user gesture.
 */
export async function copyText(text: string): Promise<boolean> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
  if (!clipboard?.writeText) return copyTextFallback(text)
  try {
    await clipboard.writeText(text)
    return true
  } catch {
    return copyTextFallback(text)
  }
}

/** Select an element's text so a person can copy it by hand after a failed copy. */
export function selectText(el: Element | null | undefined) {
  if (!el || typeof document === 'undefined') return
  try {
    const range = document.createRange()
    range.selectNodeContents(el)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  } catch {
    // Selection is a convenience only.
  }
}

export const COPY_FAILED = 'Couldn’t copy. Select the text and copy it manually.'

/* ───────────────────────── Downloads ───────────────────────── */

/** How long a download's object URL stays valid; revoking during the click can cancel it. */
export const DOWNLOAD_URL_LIFETIME = 60_000

/**
 * Save a blob as a file. The anchor is attached to the document for the click (Firefox ignores
 * clicks on detached anchors) and the object URL is revoked only after the download has started.
 */
export function downloadBlob(blob: Blob, filename: string): boolean {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return false
  let url: string
  try {
    url = URL.createObjectURL(blob)
  } catch {
    return false
  }
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.appendChild(a)
  try {
    a.click()
    return true
  } catch {
    return false
  } finally {
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME)
  }
}

/* ───────────────────────── Storage ───────────────────────── */

type StorageKind = 'local' | 'session'

/**
 * localStorage or sessionStorage, or null where the browser refuses access (storage disabled,
 * some private modes and sandboxed frames throw on the property access itself).
 */
export function webStorage(kind: StorageKind = 'local'): Storage | null {
  try {
    const s = kind === 'local' ? globalThis.localStorage : globalThis.sessionStorage
    return s ?? null
  } catch {
    return null
  }
}

/** Read a stored string; null when missing or when storage is unavailable. */
export function readStored(key: string, kind: StorageKind = 'local'): string | null {
  try {
    return webStorage(kind)?.getItem(key) ?? null
  } catch {
    return null
  }
}

/** Store a string; false when storage is unavailable or full. */
export function writeStored(key: string, value: string, kind: StorageKind = 'local'): boolean {
  try {
    const s = webStorage(kind)
    if (!s) return false
    s.setItem(key, value)
    return true
  } catch {
    return false
  }
}

/** Remove a stored string; ignores unavailable storage. */
export function removeStored(key: string, kind: StorageKind = 'local') {
  try {
    webStorage(kind)?.removeItem(key)
  } catch {
    // Nothing to remove.
  }
}

/* ───────────────────────── Instance origin ───────────────────────── */

const pageOrigin = () => (typeof location === 'undefined' ? '' : location.origin)

/**
 * Public origin of this DevDrive instance, for links people share or paste elsewhere (clone URLs,
 * download links). In the desktop app the page origin is drive://app, so the connected instance's
 * URL is used instead.
 */
export async function instanceOrigin(): Promise<string> {
  const desktop = typeof window === 'undefined' ? undefined : window.desktop
  if (desktop) {
    try {
      const url = await desktop.instance()
      if (url) return url.replace(/\/+$/, '')
    } catch {
      // Fall back to the page origin below.
    }
  }
  return pageOrigin()
}

/** The instance origin known synchronously: the page origin, or '' in the desktop app. */
export function initialInstanceOrigin() {
  return typeof window !== 'undefined' && window.desktop ? '' : pageOrigin()
}
