// Snapping guides: alignment lines and equal-gap markers, in logical slide coordinates.
import type { Guide } from './transforms'

export function Guides({ guides, zoom }: { guides: Guide[]; zoom: number }) {
  if (!guides.length) return null
  const w = 1 / zoom,
    tick = 8 / zoom
  return (
    <svg className="sl-guides" aria-hidden="true" width="1" height="1">
      {guides.map((g, i) =>
        g.kind === 'line' ? (
          g.axis === 'x' ? (
            <line key={i} x1={g.at} x2={g.at} y1={g.from} y2={g.to} strokeWidth={w} />
          ) : (
            <line key={i} y1={g.at} y2={g.at} x1={g.from} x2={g.to} strokeWidth={w} />
          )
        ) : (
          <g key={i} className="sl-gap">
            {g.segments.map(([a, b], j) =>
              g.axis === 'x' ? (
                <g key={j}>
                  <line x1={a} x2={b} y1={g.cross} y2={g.cross} strokeWidth={w} />
                  <line x1={a} x2={a} y1={g.cross - tick} y2={g.cross + tick} strokeWidth={w} />
                  <line x1={b} x2={b} y1={g.cross - tick} y2={g.cross + tick} strokeWidth={w} />
                </g>
              ) : (
                <g key={j}>
                  <line y1={a} y2={b} x1={g.cross} x2={g.cross} strokeWidth={w} />
                  <line y1={a} y2={a} x1={g.cross - tick} x2={g.cross + tick} strokeWidth={w} />
                  <line y1={b} y2={b} x1={g.cross - tick} x2={g.cross + tick} strokeWidth={w} />
                </g>
              ),
            )}
          </g>
        ),
      )}
    </svg>
  )
}
