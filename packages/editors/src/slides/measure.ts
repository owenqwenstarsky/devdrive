// Measure an element's client box (content plus padding, without borders or scrollbars) and follow its
// resizes. Shared by surfaces that size slides from the space they get: the audience presentation,
// the presenter window's previews and layout thumbnails.
import { useLayoutEffect, useState } from 'react'

export type ClientSize = { width: number; height: number }

/**
 * Returns a callback ref and the element's client size (null until measured). The observer comes from
 * the element's own window, so elements portaled into another window (the presenter view) are
 * observed by that window's rendering. Without ResizeObserver, window resizes trigger a re-measure.
 */
export function useClientSize<T extends HTMLElement>(): [(el: T | null) => void, ClientSize | null] {
  const [el, setEl] = useState<T | null>(null)
  const [size, setSize] = useState<ClientSize | null>(null)
  useLayoutEffect(() => {
    if (!el) return
    const measure = () => {
      const width = el.clientWidth,
        height = el.clientHeight
      setSize((s) => (s && s.width === width && s.height === height ? s : { width, height }))
    }
    measure()
    const view = el.ownerDocument.defaultView
    const RO =
      view?.ResizeObserver ?? (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined)
    if (RO) {
      const ro = new RO(measure)
      ro.observe(el)
      return () => ro.disconnect()
    }
    view?.addEventListener('resize', measure)
    return () => view?.removeEventListener('resize', measure)
  }, [el])
  return [setEl, size]
}
