// Selection frame and handles, drawn in logical slide coordinates inside the scaled stage. Handle
// sizes are divided by zoom so they stay the same size on screen. Pointer handling lives in Canvas.
import type { Box, Crop, Point } from './geometry'
import { cropLayout, normAngle } from './geometry'
import { handles, type Handle } from './transforms'

const cursors = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize']
const handleAngle: Record<Handle, number> = {
  n: 0,
  ne: 45,
  e: 90,
  se: 135,
  s: 180,
  sw: 225,
  w: 270,
  nw: 315,
}
/** Resize cursor for a handle on a rotated box. */
export const cursorFor = (h: Handle, rotation: number) =>
  cursors[Math.round(normAngle(handleAngle[h] + rotation) / 45) % 4]

export type FrameKind = 'box' | 'multi' | 'line' | 'crop' | 'locked'

export function Handles({
  frame,
  zoom,
  kind,
  line,
  crop,
  rotate = true,
  hideEdges = false,
}: {
  frame: Box
  zoom: number
  kind: FrameKind
  line?: { a: Point; b: Point }
  crop?: Crop
  rotate?: boolean
  /** Only horizontal handles (automatic-height text resizes width). */
  hideEdges?: boolean
}) {
  const s = 10 / zoom,
    stroke = 1.5 / zoom
  if (kind === 'line' && line)
    return (
      <div className="sl-handles" aria-hidden="true">
        <svg className="sl-line-frame" style={{ left: 0, top: 0 }} width="1" height="1">
          <line x1={line.a.x} y1={line.a.y} x2={line.b.x} y2={line.b.y} strokeWidth={stroke} />
        </svg>
        {(['a', 'b'] as const).map((end) => (
          <div
            key={end}
            className="sl-handle sl-handle-end"
            data-handle={'end-' + end}
            style={{
              left: line[end].x - s / 2,
              top: line[end].y - s / 2,
              width: s,
              height: s,
              borderWidth: stroke,
            }}
          />
        ))}
      </div>
    )
  const style = {
    left: frame.x,
    top: frame.y,
    width: frame.w,
    height: frame.h,
    transform: frame.rotation ? `rotate(${frame.rotation}deg)` : undefined,
    outlineWidth: stroke,
  }
  if (kind === 'crop' && crop) {
    const full = cropLayout(frame.w, frame.h, crop)
    const bar = (edge: 'l' | 't' | 'r' | 'b') => {
      const horizontal = edge === 't' || edge === 'b'
      const len = 28 / zoom,
        thick = 6 / zoom
      return (
        <div
          key={edge}
          className="sl-crop-bar"
          data-handle={'crop-' + edge}
          style={{
            width: horizontal ? len : thick,
            height: horizontal ? thick : len,
            left: edge === 'l' ? -thick / 2 : edge === 'r' ? frame.w - thick / 2 : frame.w / 2 - len / 2,
            top: edge === 't' ? -thick / 2 : edge === 'b' ? frame.h - thick / 2 : frame.h / 2 - len / 2,
            cursor: horizontal ? 'ns-resize' : 'ew-resize',
          }}
        />
      )
    }
    return (
      <div className="sl-handles" aria-hidden="true">
        <div className="sl-frame sl-frame-crop" style={style}>
          <div
            className="sl-crop-ghost"
            style={{ left: full.x, top: full.y, width: full.w, height: full.h, borderWidth: stroke }}
          />
          {(['l', 't', 'r', 'b'] as const).map(bar)}
        </div>
      </div>
    )
  }
  const list = kind === 'locked' ? [] : hideEdges ? (['e', 'w'] as Handle[]) : handles
  return (
    <div className="sl-handles" aria-hidden="true">
      <div
        className={
          'sl-frame' +
          (kind === 'locked' ? ' sl-frame-locked' : '') +
          (kind === 'multi' ? ' sl-frame-multi' : '')
        }
        style={style}
      >
        {list.map((h) => {
          const x = h.includes('w') ? 0 : h.includes('e') ? frame.w : frame.w / 2
          const y = h.includes('n') ? 0 : h.includes('s') ? frame.h : frame.h / 2
          return (
            <div
              key={h}
              className="sl-handle"
              data-handle={h}
              style={{
                left: x - s / 2,
                top: y - s / 2,
                width: s,
                height: s,
                borderWidth: stroke,
                cursor: cursorFor(h, frame.rotation),
              }}
            />
          )
        })}
        {rotate && kind !== 'locked' && (
          <>
            <div
              className="sl-rotate-stem"
              style={{
                left: frame.w / 2 - stroke / 2,
                top: -24 / zoom,
                width: stroke,
                height: 24 / zoom,
              }}
            />
            <div
              className="sl-handle sl-handle-rotate"
              data-handle="rotate"
              style={{
                left: frame.w / 2 - s * 0.6,
                top: -24 / zoom - s * 1.2,
                width: s * 1.2,
                height: s * 1.2,
                borderWidth: stroke,
              }}
            />
          </>
        )}
      </div>
    </div>
  )
}
