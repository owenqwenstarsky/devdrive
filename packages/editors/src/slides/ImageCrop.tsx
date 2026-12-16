// Image properties: replace from Drive, crop (numeric, or on the slide with edge handles), masks and
// restoring the original proportions.
import { Crop, ImageUp, RotateCcw } from 'lucide-react'
import { set, type Op } from '../model/ops'
import type { SlideObject } from '../model/v2'
import type { Target } from './edits'
import { setGeometry } from './edits'
import { NumberField, Row, Section } from './controls'
import { boxOf, fromLocal, naturalHeight, type Size } from './geometry'

type Img = NonNullable<SlideObject['image']>

/** Ops to set crop fractions while keeping the visible content's scale (the box resizes). */
export function setCropOps(t: Target, o: SlideObject, crop: Img['crop']): Op[] {
  if (!o.image) return []
  const old = o.image.crop
  const fullW = o.w / Math.max(0.01, 1 - old.l - old.r)
  const fullH = o.h / Math.max(0.01, 1 - old.t - old.b)
  const w = fullW * (1 - crop.l - crop.r),
    h = fullH * (1 - crop.t - crop.b)
  // Shift in the image's own frame so rotated images crop in place.
  const c = fromLocal(boxOf(o), {
    x: (crop.l - old.l) * fullW + w / 2,
    y: (crop.t - old.t) * fullH + h / 2,
  })
  return [
    ...setGeometry(t, { [o.id]: { x: c.x - w / 2, y: c.y - h / 2, w, h } }),
    set([...t.path, o.id, 'image', 'crop'], crop),
    ...(o.image.natural ? [set([...t.path, o.id, 'image', 'natural'], false)] : []),
  ]
}

export function ImageSection({
  target,
  object,
  readOnly,
  natural,
  commit,
  onReplace,
  onCropOnSlide,
  cropping,
}: {
  target: Target
  object: SlideObject
  readOnly: boolean
  natural?: Size
  commit: (ops: Op[], label: string) => void
  onReplace: () => void
  onCropOnSlide: () => void
  cropping: boolean
}) {
  const img = object.image!
  const crop = img.crop
  const pct = (v: number) => Math.round(v * 1000) / 10
  const edge = (k: keyof Img['crop'], label: string) => (
    <Row label={label}>
      <NumberField
        label={'Crop ' + label.toLowerCase() + ' percent'}
        value={pct(crop[k])}
        min={0}
        max={95}
        step={1}
        suffix="%"
        disabled={readOnly}
        onCommit={(v) => {
          const next = { ...crop, [k]: v / 100 }
          const opposite = k === 'l' ? 'r' : k === 'r' ? 'l' : k === 't' ? 'b' : 't'
          if (next[k] + next[opposite] > 0.95) next[k] = 0.95 - next[opposite]
          commit(setCropOps(target, object, next), 'Crop image')
        }}
      />
    </Row>
  )
  return (
    <Section title="Image">
      <div className="sl-actions">
        <button type="button" className="small" disabled={readOnly} onClick={onReplace}>
          <ImageUp size={14} /> Replace…
        </button>
        <button
          type="button"
          className="small"
          disabled={readOnly}
          aria-pressed={cropping}
          onClick={onCropOnSlide}
        >
          <Crop size={14} /> {cropping ? 'Done cropping' : 'Crop on slide'}
        </button>
      </div>
      {edge('l', 'Left')}
      {edge('r', 'Right')}
      {edge('t', 'Top')}
      {edge('b', 'Bottom')}
      <Row label="Mask">
        <select
          value={img.mask}
          disabled={readOnly}
          onChange={(e) =>
            commit([set([...target.path, object.id, 'image', 'mask'], e.target.value)], 'Image mask')
          }
        >
          <option value="none">None</option>
          <option value="rounded">Rounded</option>
          <option value="circle">Circle</option>
        </select>
      </Row>
      <div className="sl-actions">
        <button
          type="button"
          className="small"
          disabled={readOnly || (!crop.l && !crop.t && !crop.r && !crop.b)}
          onClick={() => commit(setCropOps(target, object, { l: 0, t: 0, r: 0, b: 0 }), 'Reset crop')}
        >
          <RotateCcw size={14} /> Reset crop
        </button>
        <button
          type="button"
          className="small"
          disabled={readOnly || !natural}
          title={
            natural
              ? 'Height follows the picture’s proportions'
              : 'Proportions are known once the image loads'
          }
          onClick={() =>
            natural &&
            commit(
              setGeometry(
                target,
                { [object.id]: { h: naturalHeight(object.w, natural, crop) } },
                { resized: true },
              ),
              'Original proportions',
            )
          }
        >
          Original proportions
        </button>
      </div>
    </Section>
  )
}
