// Layout picker: apply a layout to the selected slides, add a slide with a layout, reset placeholders
// and open master editing.
import { LayoutTemplate, Plus, RotateCcw } from 'lucide-react'
import type { Op } from '../model/ops'
import type { Layout, Slide, SlidesFile } from '../model/v2'
import { applyLayout, resetLayout } from './edits'
import { Section } from './controls'
import { useClientSize } from './measure'
import { buildScene, layoutAsSlide, layoutOf, type SceneEnv } from './scene'
import { SceneView } from './SceneView'

/**
 * A layout thumbnail, `width` pixels wide at most and never wider than the box it sits in: a narrow
 * panel shrinks the whole slide instead of cutting off its right edge.
 */
export function LayoutPreview({
  file,
  layout,
  env,
  width = 120,
}: {
  file: SlidesFile
  layout: Layout
  env: SceneEnv
  width?: number
}) {
  const [measure, box] = useClientSize<HTMLDivElement>()
  const fit = box?.width ? Math.min(width, box.width) : width
  return (
    <div ref={measure} className="sl-layout-thumb">
      <SceneView
        scene={buildScene(file, layoutAsSlide(layout), 'edit', env)}
        scale={fit / file.size.width}
        hints
      />
    </div>
  )
}

export function LayoutsPanel({
  file,
  slides,
  env,
  readOnly,
  commit,
  onNewSlide,
  onEditMaster,
}: {
  file: SlidesFile
  slides: Slide[]
  env: SceneEnv
  readOnly: boolean
  commit: (ops: Op[], label: string) => void
  onNewSlide: (layout: string) => void
  onEditMaster: () => void
}) {
  const current = slides[0] && layoutOf(file, slides[0])
  return (
    <div className="sl-panel">
      <Section title={slides.length > 1 ? `Layout · ${slides.length} slides` : 'Layout'}>
        <ul className="sl-layout-list" role="list">
          {file.layouts.map((l) => (
            <li key={l.id}>
              <button
                type="button"
                aria-pressed={current?.id === l.id}
                disabled={readOnly}
                title={'Apply ' + l.name}
                onClick={() =>
                  commit(
                    slides.flatMap((s) => applyLayout(file, s.id, l.id)),
                    'Apply layout ' + l.name,
                  )
                }
              >
                <LayoutPreview file={file} layout={l} env={env} />
                <span>{l.name}</span>
              </button>
              {!readOnly && (
                <button
                  type="button"
                  className="flat icon sl-layout-add"
                  aria-label={'New slide with ' + l.name}
                  title={'New slide with ' + l.name}
                  onClick={() => onNewSlide(l.id)}
                >
                  <Plus size={14} />
                </button>
              )}
            </li>
          ))}
        </ul>
        <div className="sl-actions">
          <button
            type="button"
            className="small"
            disabled={readOnly || !current}
            onClick={() =>
              commit(
                slides.flatMap((s) => resetLayout(file, s.id)),
                'Reset layout',
              )
            }
            title="Restore placeholder position and styling; text is kept"
          >
            <RotateCcw size={14} /> Reset layout
          </button>
          <button type="button" className="small" disabled={readOnly} onClick={onEditMaster}>
            <LayoutTemplate size={14} /> Edit layouts
          </button>
        </div>
      </Section>
    </div>
  )
}
