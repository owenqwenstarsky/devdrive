// Focus scopes and focus/selection restoration.
//
// Editors mark their regions with `data-scope` ('text', 'grid', 'canvas', 'panel'); the shell's root
// carries `data-editor-root`. Shortcut routing (shortcuts.ts) uses focusInfo() to decide which
// commands may handle a key. Menus and dialogs call rememberFocus() when opening and the returned
// function when closing, so the caret, cell or object selection comes back where it was.
import type { Scope } from './registry'

export type FocusInfo = {
  /** Nearest enclosing editor region, or null outside any region. */
  scope: Scope | null
  /** Text-entry target: input, textarea, select or contenteditable. */
  editable: boolean
  /** Inside the editor shell. */
  inEditor: boolean
  /** Inside an open dialog or popup menu (they own the keyboard). */
  inDialog: boolean
}

const scopes: Scope[] = ['global', 'text', 'grid', 'canvas', 'panel']

/** Attributes for an editor region: `<div {...scopeProps('grid')}>`. */
export const scopeProps = (scope: Scope) => ({ 'data-scope': scope })

const textInputs = new Set([
  'text',
  'search',
  'email',
  'url',
  'tel',
  'password',
  'number',
  'date',
  'time',
  'datetime-local',
  'month',
  'week',
  '',
])

export function isEditable(el: Element | null | undefined): boolean {
  if (!el) return false
  const h = el as HTMLElement
  if (h.isContentEditable || h.getAttribute?.('contenteditable') === 'true') return true
  const tag = el.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') return textInputs.has(((el as HTMLInputElement).type || '').toLowerCase())
  return false
}

/** Where a keyboard event happened. */
export function focusInfo(target: EventTarget | null): FocusInfo {
  const el = target instanceof Element ? target : null
  if (!el) return { scope: null, editable: false, inEditor: false, inDialog: false }
  const region = el.closest('[data-scope]')
  const value = region?.getAttribute('data-scope') as Scope | null
  return {
    scope: value && scopes.includes(value) ? value : null,
    editable: isEditable(el),
    inEditor: !!el.closest('[data-editor-root]'),
    inDialog: !!el.closest('dialog[open], [role="dialog"], [role="menu"], [role="listbox"]'),
  }
}

/**
 * Remember the focused element, its text selection and scroll positions. The returned function
 * restores them (if the element is still in the document), without scrolling the page.
 */
export function rememberFocus(doc: Document = document): () => void {
  const active = doc.activeElement as HTMLElement | null
  const ranges: Range[] = []
  const selection = doc.getSelection?.()
  if (selection && active && (active.isContentEditable || active.contains(selection.anchorNode)))
    for (let i = 0; i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i).cloneRange())
  const input =
    active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')
      ? (active as HTMLInputElement)
      : null
  let start: number | null = null,
    end: number | null = null
  try {
    start = input?.selectionStart ?? null
    end = input?.selectionEnd ?? null
  } catch {
    // Some input types do not expose selection.
  }
  const scrollers: [Element, number, number][] = []
  for (let n = active?.parentElement; n; n = n.parentElement)
    if (n.scrollTop || n.scrollLeft) scrollers.push([n, n.scrollTop, n.scrollLeft])
  return () => {
    if (!active || !active.isConnected || active === doc.body) return
    active.focus({ preventScroll: true })
    for (const [n, top, left] of scrollers) {
      n.scrollTop = top
      n.scrollLeft = left
    }
    if (input && start !== null) {
      try {
        input.setSelectionRange(start, end ?? start)
      } catch {
        // Ignore inputs without selection support.
      }
    } else if (ranges.length && selection) {
      selection.removeAllRanges()
      for (const r of ranges) if (r.startContainer.isConnected) selection.addRange(r)
    }
  }
}

const focusableSelector = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',')

/** Focusable descendants in tab order (hidden and inert elements excluded). */
export function focusables(container: Element): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(focusableSelector)).filter(
    (el) => !el.closest('[inert], [hidden], [aria-hidden="true"]'),
  )
}

/** Focus the first focusable descendant (or the container itself). */
export function focusFirst(container: HTMLElement | null) {
  if (!container) return
  const first = focusables(container)[0]
  ;(first ?? container).focus({ preventScroll: true })
}

/** Keep Tab and Shift+Tab inside a container (for non-native dialogs). */
export function trapTab(
  e: KeyboardEvent | { key: string; shiftKey: boolean; preventDefault(): void },
  container: Element,
) {
  if (e.key !== 'Tab') return
  const list = focusables(container)
  if (!list.length) return
  const first = list[0],
    last = list[list.length - 1]
  const active = container.ownerDocument.activeElement
  if (e.shiftKey && active === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && active === last) {
    e.preventDefault()
    first.focus()
  }
}

/** Move focus among items with arrow keys (roving focus for menus, toolbars and lists). */
export function moveFocus(
  items: HTMLElement[],
  current: Element | null,
  key: string,
  orientation: 'horizontal' | 'vertical' = 'vertical',
): HTMLElement | null {
  if (!items.length) return null
  const i = current ? items.indexOf(current as HTMLElement) : -1
  const next = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight'
  const prev = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft'
  let j = -1
  if (key === next) j = (i + 1) % items.length
  else if (key === prev) j = (i - 1 + items.length) % items.length
  else if (key === 'Home') j = 0
  else if (key === 'End') j = items.length - 1
  if (j < 0) return null
  items[j].focus()
  return items[j]
}
