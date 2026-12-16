// Placement of the fixed Docs popovers (format bar, link popover, image toolbar, table handles and
// bar) relative to the document's scroll area. They use viewport coordinates and sit above the
// shell chrome (z-index 25/30), so they hide while their anchor is scrolled out of the scroll area
// and are clamped inside it, never over the toolbar above it.
import { useMemo, useRef, useSyncExternalStore } from 'react'
import type { Editor } from '@tiptap/react'

export type Box = { top: number; bottom: number; left: number; right: number }

/** Gap kept between a clamped popover and the edge of the scroll area. */
export const EDGE = 4

/** The document's scroll container (`.doc-scroll`) around the editor, if any. */
export function scrollerOf(editor: Editor): HTMLElement | null {
  if (editor.isDestroyed) return null
  try {
    return (editor.view.dom as HTMLElement).closest<HTMLElement>('.doc-scroll')
  } catch {
    return null
  }
}

/** The visible scroll area in viewport coordinates; null when unknown (no container or no layout). */
export function areaOf(scroller: Element | null): Box | null {
  if (!scroller) return null
  const r = scroller.getBoundingClientRect()
  if (!r.width && !r.height) return null
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
}

/** True when `anchor` is at least partly inside the area (always true when the area is unknown). */
export function anchorVisible(anchor: Box, area: Box | null): boolean {
  if (!area) return true
  return (
    anchor.bottom > area.top &&
    anchor.top < area.bottom &&
    anchor.right > area.left &&
    anchor.left < area.right
  )
}

/** Keep a popover's top inside the area: never above it (over the toolbar), nor below its end. */
export function clampTop(top: number, area: Box | null, height = 0): number {
  if (!area) return top
  return Math.max(area.top + EDGE, Math.min(top, area.bottom - height - EDGE))
}

/**
 * The scroll area of the editor's document. Components using it re-render, and so reposition (and
 * hide or show) their popover, on every scroll of the scroll container, on window resizes and when
 * the container changes size. Pass `active` false while the popover is not shown.
 */
export function useScrollArea(editor: Editor, active = true): Box | null {
  const moves = useRef(0)
  const subscribe = useMemo(
    () => (fn: () => void) => {
      if (!active) return () => {}
      const scroller = scrollerOf(editor)
      const moved = () => {
        moves.current++
        fn()
      }
      scroller?.addEventListener('scroll', moved, { passive: true })
      window.addEventListener('resize', moved)
      const observer =
        scroller && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(moved) : null
      if (scroller) observer?.observe(scroller)
      return () => {
        scroller?.removeEventListener('scroll', moved)
        window.removeEventListener('resize', moved)
        observer?.disconnect()
      }
    },
    [editor, active],
  )
  const cache = useRef<{ key: string; area: Box | null }>({ key: '', area: null })
  const read = () => {
    const area = active ? areaOf(scrollerOf(editor)) : null
    const key =
      moves.current +
      ':' +
      (area ? [area.top, area.bottom, area.left, area.right].map(Math.round).join() : '')
    // A new object after each scroll, so React re-renders the popover with fresh anchor rects.
    if (key !== cache.current.key) cache.current = { key, area: area && { ...area } }
    return cache.current.area
  }
  return useSyncExternalStore(subscribe, read, () => null)
}
