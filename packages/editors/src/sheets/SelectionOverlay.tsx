// Rectangles drawn over the cells in content coordinates: selection ranges, the active cell, the fill
// handle, colored formula references, the copy marker, find matches, fill preview and comment marks.
// Rendered once per pane (frozen/scrolling); each pane clips what lies outside it.
import { memo } from 'react'
import type { Rect } from './addresses'
import type { AxisLayout } from './viewport'

export type Mark =
  | { kind: 'range'; rect: Rect }
  | { kind: 'active'; rect: Rect }
  | { kind: 'ref'; rect: Rect; color: string }
  | { kind: 'copy'; rect: Rect; cut: boolean }
  | { kind: 'find'; rect: Rect }
  | { kind: 'fill'; rect: Rect }
  | { kind: 'comment'; rect: Rect; active: boolean }
  | { kind: 'audit'; rect: Rect }

function box(rows: AxisLayout, cols: AxisLayout, x: Rect) {
  const left = cols.start(x.c0),
    top = rows.start(x.r0)
  return {
    left,
    top,
    width: Math.max(0, cols.end(x.c1) - left),
    height: Math.max(0, rows.end(x.r1) - top),
  }
}

export const SelectionOverlay = memo(function SelectionOverlay({
  marks,
  rows,
  cols,
  handle,
}: {
  marks: Mark[]
  rows: AxisLayout
  cols: AxisLayout
  /** Fill handle at the bottom-right of this rectangle (editable single range only). */
  handle: Rect | null
}) {
  return (
    <div className="sg-overlay" aria-hidden>
      {marks.map((m, i) => {
        const b = box(rows, cols, m.rect)
        if (!b.width || !b.height) return null
        const style: React.CSSProperties = { ...b }
        if (m.kind === 'ref') {
          style.borderColor = m.color
          style.background = m.color + '1f'
        }
        return (
          <div
            key={m.kind + i}
            className={
              'sg-mark sg-mark-' +
              m.kind +
              (m.kind === 'copy' && m.cut ? ' cut' : '') +
              (m.kind === 'comment' && m.active ? ' current' : '')
            }
            style={style}
          />
        )
      })}
      {handle && (
        <div
          className="sg-fill-handle"
          data-fill-handle
          title="Drag to fill. Double-click to fill down to the end of the adjacent data."
          style={{ left: cols.end(handle.c1) - 4, top: rows.end(handle.r1) - 4 }}
        />
      )}
    </div>
  )
})
