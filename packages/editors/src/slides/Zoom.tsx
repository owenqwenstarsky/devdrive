// Zoom levels for the stage: fit to the work area or fixed percentages.
import { Minus, Plus } from 'lucide-react'

export type ZoomSetting = 'fit' | number
export const zoomSteps = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3]

/** The next fixed step in a direction from the effective zoom. */
export function stepZoom(current: number, dir: 1 | -1): number {
  if (dir > 0) return zoomSteps.find((z) => z > current + 1e-6) ?? zoomSteps[zoomSteps.length - 1]
  return [...zoomSteps].reverse().find((z) => z < current - 1e-6) ?? zoomSteps[0]
}

export const zoomLabel = (setting: ZoomSetting, effective: number) =>
  setting === 'fit' ? 'Fit · ' + Math.round(effective * 100) + '%' : Math.round(effective * 100) + '%'

export function ZoomControl({
  setting,
  effective,
  onChange,
}: {
  setting: ZoomSetting
  effective: number
  onChange: (z: ZoomSetting) => void
}) {
  return (
    <span className="sl-zoom" role="group" aria-label="Zoom">
      <button
        type="button"
        className="flat icon"
        aria-label="Zoom out"
        onClick={() => onChange(stepZoom(effective, -1))}
      >
        <Minus size={14} />
      </button>
      <select
        aria-label="Zoom level"
        value={setting === 'fit' ? 'fit' : String(setting)}
        onChange={(e) => onChange(e.target.value === 'fit' ? 'fit' : Number(e.target.value))}
      >
        <option value="fit">Fit</option>
        {zoomSteps.map((z) => (
          <option key={z} value={String(z)}>
            {Math.round(z * 100)}%
          </option>
        ))}
        {setting !== 'fit' && !zoomSteps.includes(setting) && (
          <option value={String(setting)}>{Math.round(setting * 100)}%</option>
        )}
      </select>
      <button
        type="button"
        className="flat icon"
        aria-label="Zoom in"
        onClick={() => onChange(stepZoom(effective, 1))}
      >
        <Plus size={14} />
      </button>
    </span>
  )
}
