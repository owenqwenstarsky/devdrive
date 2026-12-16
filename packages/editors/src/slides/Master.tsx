// Master editing: the layouts (file.layouts) and their placeholders. The stage edits a layout's
// objects through the same canvas; this panel sets each placeholder's default text style, which every
// slide using the layout inherits unless the slide overrides it.
import { Check, Plus } from 'lucide-react'
import { set, type Op } from '../model/ops'
import { placeholderSize } from '../model/defaults'
import type { Layout, SlideObject, SlidesFile } from '../model/v2'
import { insertObjects, layoutTarget, setTemplateStyle } from './edits'
import { NumberField, Row, Section, Toggle } from './controls'
import { newId } from '../model/ids'
import { LayoutPreview } from './Layouts'
import { hints, templateStyle, type Role, type SceneEnv } from './scene'
import { fontChoices } from './Theme'

const roles: Role[] = ['title', 'subtitle', 'body', 'body2', 'image', 'chart', 'footer']
const roleLabel: Record<Role, string> = {
  title: 'Title',
  subtitle: 'Subtitle',
  body: 'Body',
  body2: 'Second body',
  image: 'Image',
  chart: 'Chart',
  footer: 'Footer',
}

export function MasterRail({
  file,
  env,
  active,
  onSelect,
  onDone,
}: {
  file: SlidesFile
  env: SceneEnv
  active: string
  onSelect: (id: string) => void
  onDone: () => void
}) {
  return (
    <div
      role="navigation"
      className="sl-filmstrip sl-master-rail"
      aria-label="Layouts"
      data-scope="panel"
    >
      <div className="sl-master-head">
        <strong>Layouts</strong>
        <button type="button" className="small primary" onClick={onDone}>
          <Check size={14} /> Done
        </button>
      </div>
      <ul role="listbox" aria-label="Layouts">
        {file.layouts.map((l) => (
          <li key={l.id} role="option" aria-selected={l.id === active}>
            <button
              type="button"
              className={l.id === active ? 'is-active' : ''}
              onClick={() => onSelect(l.id)}
            >
              <LayoutPreview file={file} layout={l} env={env} width={150} />
              <span>
                {l.name}
                <small>{file.slides.filter((s) => s.layout === l.id).length} slides</small>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function MasterPanel({
  file,
  layout,
  selection,
  readOnly,
  commit,
}: {
  file: SlidesFile
  layout: Layout
  selection: string[]
  readOnly: boolean
  commit: (ops: Op[], label: string, selection?: string[]) => void
}) {
  const t = layoutTarget(layout)
  const o = layout.objects.find((x) => selection.includes(x.id))
  const style = templateStyle(o)
  const role = o?.placeholder
  const heading = role === 'title' || role === 'subtitle'
  const para = o?.text?.paragraphs[0]
  const setPara = (patch: Record<string, unknown>) => {
    if (!o?.text) return
    const [first, ...rest] = o.text.paragraphs.length ? o.text.paragraphs : [{ runs: [] }]
    commit(
      [set([...t.path, o.id, 'text', 'paragraphs'], [{ ...first, ...patch }, ...rest])],
      'Placeholder style',
    )
  }
  const missing = roles.filter((r) => !layout.objects.some((x) => x.placeholder === r))
  const addPlaceholder = (r: Role) => {
    const obj: SlideObject = {
      id: newId('ph'),
      type: 'text',
      placeholder: r,
      name: r,
      x: 160,
      y: 160,
      w: file.size.width - 320,
      h: r === 'title' ? 160 : 300,
      rotation: 0,
      text: { paragraphs: [{ runs: [] }], autoHeight: false, valign: 'top', fit: 'shrink' },
    }
    commit(insertObjects(t, [obj]), 'Add placeholder', [obj.id])
  }
  return (
    <div className="sl-panel">
      <Section title={'Layout · ' + layout.name}>
        <Row label="Name">
          <input
            type="text"
            defaultValue={layout.name}
            key={layout.id}
            disabled={readOnly}
            onBlur={(e) => {
              const v = e.target.value.trim().slice(0, 200)
              if (v && v !== layout.name)
                commit([set(['layouts', layout.id, 'name'], v)], 'Rename layout')
            }}
          />
        </Row>
        <small>
          {file.slides.filter((s) => s.layout === layout.id).length} slides use this layout. Changes
          apply to every one of them.
        </small>
        {!readOnly && missing.length > 0 && (
          <div className="sl-actions">
            <select
              aria-label="Add placeholder"
              value=""
              onChange={(e) => e.target.value && addPlaceholder(e.target.value as Role)}
            >
              <option value="">Add placeholder…</option>
              {missing.map((r) => (
                <option key={r} value={r}>
                  {roleLabel[r]}
                </option>
              ))}
            </select>
            <Plus size={14} aria-hidden="true" />
          </div>
        )}
      </Section>
      {o && role ? (
        <Section title={roleLabel[role] + ' placeholder'}>
          <small>Prompt: “{hints[role]}”</small>
          <Row label="Font">
            <select
              value={style.font ?? ''}
              disabled={readOnly}
              onChange={(e) =>
                commit(
                  setTemplateStyle(layout, o.id, { font: e.target.value || undefined }),
                  'Placeholder font',
                )
              }
            >
              <option value="">Theme {heading ? 'heading' : 'body'} font</option>
              {fontChoices.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </Row>
          <Row label="Size">
            <NumberField
              label="Font size"
              value={style.size ?? placeholderSize[role]}
              min={6}
              max={400}
              suffix="px"
              disabled={readOnly}
              onCommit={(v) => commit(setTemplateStyle(layout, o.id, { size: v }), 'Placeholder size')}
            />
          </Row>
          <Row label="Color">
            <span className="sl-color">
              <input
                type="color"
                aria-label="Text color"
                value={(
                  style.color ??
                  (role === 'title'
                    ? file.theme.colors.heading
                    : role === 'subtitle'
                      ? file.theme.colors.muted
                      : file.theme.colors.text)
                ).slice(0, 7)}
                disabled={readOnly}
                onChange={(e) =>
                  commit(setTemplateStyle(layout, o.id, { color: e.target.value }), 'Placeholder color')
                }
              />
              <button
                type="button"
                className="small flat"
                disabled={readOnly || !style.color}
                onClick={() =>
                  commit(setTemplateStyle(layout, o.id, { color: undefined }), 'Placeholder color')
                }
              >
                Theme
              </button>
            </span>
          </Row>
          <Toggle
            label="Bold"
            checked={style.bold ?? role === 'title'}
            disabled={readOnly}
            onChange={(v) => commit(setTemplateStyle(layout, o.id, { bold: v }), 'Placeholder bold')}
          />
          <Toggle
            label="Italic"
            checked={!!style.italic}
            disabled={readOnly}
            onChange={(v) =>
              commit(setTemplateStyle(layout, o.id, { italic: v || undefined }), 'Placeholder italic')
            }
          />
          <Row label="Align">
            <select
              value={para?.align ?? 'left'}
              disabled={readOnly}
              onChange={(e) => setPara({ align: e.target.value })}
            >
              {['left', 'center', 'right', 'justify'].map((a) => (
                <option key={a} value={a}>
                  {a[0].toUpperCase() + a.slice(1)}
                </option>
              ))}
            </select>
          </Row>
          <Row label="Bullets">
            <select
              value={para?.bullet ?? 'none'}
              disabled={readOnly}
              onChange={(e) =>
                setPara({ bullet: e.target.value === 'none' ? undefined : e.target.value })
              }
            >
              <option value="none">None</option>
              <option value="disc">Bullets</option>
              <option value="number">Numbers</option>
              <option value="dash">Dashes</option>
            </select>
          </Row>
          <Row label="Vertical">
            <select
              value={o.text?.valign ?? 'top'}
              disabled={readOnly || !o.text}
              onChange={(e) =>
                o.text &&
                commit(
                  [set([...t.path, o.id, 'text', 'valign'], e.target.value)],
                  'Placeholder alignment',
                )
              }
            >
              <option value="top">Top</option>
              <option value="middle">Middle</option>
              <option value="bottom">Bottom</option>
            </select>
          </Row>
        </Section>
      ) : (
        <Section title="Placeholders">
          <p className="sl-empty-note">
            Select a placeholder on the layout to set its default text style. Drag placeholders to change
            where they sit on every slide using this layout.
          </p>
        </Section>
      )}
    </div>
  )
}
