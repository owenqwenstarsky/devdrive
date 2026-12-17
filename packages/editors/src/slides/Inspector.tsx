// Format options (properties panel): numeric position, size, rotation and opacity; fill, border,
// shadow and corner radius; text formatting; image crop and masks; lines and connectors; tables;
// chart data; alt text and reading order. With nothing selected it shows the slide's settings.
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AlignJustify,
  ArrowDown,
  ArrowUp,
  Bold,
  Italic,
  Lock,
  TriangleAlert,
  Underline,
  Unlock,
  Unlink,
} from 'lucide-react'
import { set, type Op } from '../model/ops'
import type { Slide, SlideObject, SlidesFile } from '../model/v2'
import { formatParagraphs, reorderOps, setGeometry, setProps, type Target } from './edits'
import { ColorField, NumberField, Row, Section, Toggle, common } from './controls'
import { boundsOf, boxOf, unionRects, type Size } from './geometry'
import { ImageSection } from './ImageCrop'
import type { TextCommand } from './InlineText'
import { objectLabel, type OverflowIssue, type Scene } from './scene'
import { expandSelection } from './selection'
import { fontChoices } from './Theme'

export type InspectorProps = {
  file: SlidesFile
  target: Target
  /** Slides selected in the filmstrip (slide settings apply to all of them). */
  slides: Slide[]
  scene: Scene
  selection: string[]
  readOnly: boolean
  commit: (ops: Op[], label: string, group?: string) => void
  /** Text formatting: applies to the text being edited, or to all text of the selected objects. */
  format: (cmd: TextCommand, value?: string) => void
  run: (command: string) => void
  onReplaceImage: (id: string) => void
  onBackgroundImage: () => void
  cropping: string | null
  onCrop: (id: string | null) => void
  natural: (item: string) => Size | undefined
  overflow: OverflowIssue[]
  onReveal: (issue: OverflowIssue) => void
  layoutName?: string
}

const textTypes = new Set(['text', 'shape'])

export function Inspector(p: InspectorProps) {
  const { target, selection, readOnly } = p
  const objs = target.objects.filter((o) => selection.includes(o.id))
  if (!objs.length) return <SlideSettings {...p} />
  const single = objs.length === 1 ? objs[0] : undefined
  const sceneObjs = p.scene.objects.filter((o) => selection.includes(o.id))
  const sceneSingle = single && sceneObjs[0]
  const bounds = unionRects(sceneObjs.map((o) => boundsOf(boxOf(o))))
  const t = target
  const each = (fn: (o: SlideObject) => Op[], label: string, group?: string) =>
    p.commit(objs.flatMap(fn), label, group)
  const geometry = (
    patch: { x?: number; y?: number; w?: number; h?: number; rotation?: number },
    label: string,
  ) => {
    if (single && sceneSingle) {
      const g = { ...patch }
      p.commit(
        setGeometry(t, { [single.id]: g }, { resized: patch.w !== undefined || patch.h !== undefined }),
        label,
      )
    } else if (bounds) {
      const dx = patch.x !== undefined ? patch.x - bounds.x : 0,
        dy = patch.y !== undefined ? patch.y - bounds.y : 0
      const patches: Record<string, { x: number; y: number }> = {}
      for (const o of objs) if (!o.locked) patches[o.id] = { x: o.x + dx, y: o.y + dy }
      p.commit(setGeometry(t, patches), label)
    }
  }
  const locked = common(objs.map((o) => !!o.locked))
  const fill = common(objs.map((o) => o.fill))
  const stroke = common(objs.map((o) => o.stroke ?? null))
  const opacity = common(objs.map((o) => o.opacity ?? 1))
  const shadow = common(objs.map((o) => !!o.shadow))
  const texts = objs.filter((o) => textTypes.has(o.type))
  const runs = texts.flatMap((o) => o.text?.paragraphs.flatMap((q) => q.runs) ?? [])
  const sceneRuns = p.scene.objects
    .filter((o) => texts.some((x) => x.id === o.id))
    .flatMap((o) => o.text?.paragraphs.flatMap((q) => q.runs) ?? [])
  const all = (k: 'bold' | 'italic' | 'underline') =>
    sceneRuns.length > 0 && sceneRuns.every((r) => r[k])
  const size = common(sceneRuns.map((r) => r.size))
  const font = common(runs.map((r) => r.font ?? ''))
  const color = common(runs.map((r) => r.color))
  const order = target.objects.map((o) => o.id)
  const readingIndex = single ? order.indexOf(single.id) : -1
  const moveReading = (delta: -1 | 1) => {
    if (!single) return
    const next = order.slice()
    const i = readingIndex,
      j = i + delta
    if (j < 0 || j >= next.length) return
    ;[next[i], next[j]] = [next[j], next[i]]
    p.commit(reorderOps(t.path, order, next), 'Reading order')
  }
  return (
    <div className="sl-panel">
      <Section
        title={single ? objectLabel(single) : `${objs.length} objects`}
        actions={
          <button
            type="button"
            className="small flat"
            disabled={readOnly}
            aria-pressed={locked === true}
            onClick={() =>
              each(
                (o) => setProps(t, o.id, { locked: locked === true ? undefined : true }),
                locked === true ? 'Unlock' : 'Lock',
              )
            }
          >
            {locked === true ? <Lock size={14} /> : <Unlock size={14} />}{' '}
            {locked === true ? 'Locked' : 'Lock'}
          </button>
        }
      >
        <div className="sl-grid2">
          <Row label="X">
            <NumberField
              label="X position"
              value={single ? single.x : (bounds?.x ?? null)}
              suffix="px"
              disabled={readOnly || locked === true}
              onCommit={(v) => geometry({ x: v }, 'Move')}
            />
          </Row>
          <Row label="Y">
            <NumberField
              label="Y position"
              value={single ? single.y : (bounds?.y ?? null)}
              suffix="px"
              disabled={readOnly || locked === true}
              onCommit={(v) => geometry({ y: v }, 'Move')}
            />
          </Row>
          {single && sceneSingle && (
            <>
              <Row label="W">
                <NumberField
                  label="Width"
                  value={sceneSingle.w}
                  min={1}
                  suffix="px"
                  disabled={readOnly || locked === true}
                  onCommit={(v) => geometry({ w: v }, 'Resize')}
                />
              </Row>
              <Row label="H">
                <NumberField
                  label="Height"
                  value={sceneSingle.h}
                  min={single.type === 'line' ? 0 : 1}
                  suffix="px"
                  disabled={
                    readOnly || locked === true || !!(single.text?.autoHeight && single.type === 'text')
                  }
                  onCommit={(v) => geometry({ h: v }, 'Resize')}
                />
              </Row>
              {single.type !== 'line' && (
                <Row label="Rotate">
                  <NumberField
                    label="Rotation in degrees"
                    value={single.rotation}
                    min={-360}
                    max={360}
                    suffix="°"
                    disabled={readOnly || locked === true}
                    onCommit={(v) => geometry({ rotation: v }, 'Rotate')}
                  />
                </Row>
              )}
            </>
          )}
        </div>
        {single?.text && single.type === 'text' && (
          <Toggle
            label="Resize box to fit text"
            checked={single.text.autoHeight}
            disabled={readOnly}
            onChange={(v) =>
              p.commit(
                setProps(t, single.id, { text: { ...single.text!, autoHeight: v } }),
                'Resize to fit',
              )
            }
          />
        )}
      </Section>

      <Section title="Appearance">
        {objs.some((o) => o.type !== 'line' && o.type !== 'image') && (
          <Row label="Fill">
            <ColorField
              label="Fill color"
              value={fill === null ? '' : fill}
              allowNone
              disabled={readOnly}
              fallback={p.file.theme.colors.accent}
              onChange={(v) => each((o) => setProps(t, o.id, { fill: v }), 'Fill color', 'fill')}
            />
          </Row>
        )}
        <Row label={objs.every((o) => o.type === 'line') ? 'Line' : 'Border'}>
          <span className="sl-inline-fields">
            <input
              type="color"
              aria-label="Border color"
              disabled={readOnly}
              value={(stroke?.color ?? p.file.theme.colors.text).slice(0, 7)}
              onChange={(e) =>
                each(
                  (o) =>
                    setProps(t, o.id, {
                      stroke: {
                        width: o.stroke?.width ?? (o.type === 'line' ? 4 : 2),
                        ...o.stroke,
                        color: e.target.value,
                      },
                    }),
                  'Border color',
                  'stroke',
                )
              }
            />
            <NumberField
              label="Border width"
              value={stroke ? stroke.width : objs.every((o) => !o.stroke) ? 0 : null}
              min={0}
              max={100}
              suffix="px"
              disabled={readOnly}
              onCommit={(v) =>
                each(
                  (o) =>
                    setProps(t, o.id, {
                      stroke:
                        v <= 0 && o.type !== 'line'
                          ? undefined
                          : {
                              color: o.stroke?.color ?? p.file.theme.colors.text,
                              ...o.stroke,
                              width: v,
                            },
                    }),
                  'Border width',
                )
              }
            />
            <label className="sl-check">
              <input
                type="checkbox"
                checked={!!stroke?.dash}
                disabled={readOnly || objs.every((o) => !o.stroke && o.type !== 'line')}
                onChange={(e) =>
                  each(
                    (o) =>
                      o.stroke || o.type === 'line'
                        ? setProps(t, o.id, {
                            stroke: {
                              color: o.stroke?.color ?? p.file.theme.colors.text,
                              width: o.stroke?.width ?? 4,
                              dash: e.target.checked || undefined,
                            },
                          })
                        : [],
                    'Dashed border',
                  )
                }
              />
              Dashed
            </label>
          </span>
        </Row>
        {objs.some((o) => o.type === 'shape' && (o.shape === 'rect' || o.shape === 'roundRect')) ||
        objs.some((o) => o.type === 'image' || o.type === 'text') ? (
          <Row label="Corners">
            <NumberField
              label="Corner radius"
              value={common(objs.map((o) => o.radius ?? 0))}
              min={0}
              max={5000}
              suffix="px"
              disabled={readOnly}
              onCommit={(v) =>
                each((o) => setProps(t, o.id, { radius: v || undefined }), 'Corner radius')
              }
            />
          </Row>
        ) : null}
        <Row label="Opacity">
          <span className="sl-inline-fields">
            <input
              type="range"
              aria-label="Opacity"
              min={0}
              max={100}
              disabled={readOnly}
              value={Math.round((opacity ?? 1) * 100)}
              onChange={(e) =>
                each(
                  (o) =>
                    setProps(t, o.id, {
                      opacity: Number(e.target.value) >= 100 ? undefined : Number(e.target.value) / 100,
                    }),
                  'Opacity',
                  'opacity',
                )
              }
            />
            <NumberField
              label="Opacity percent"
              value={opacity === null ? null : Math.round(opacity * 100)}
              min={0}
              max={100}
              suffix="%"
              disabled={readOnly}
              onCommit={(v) =>
                each((o) => setProps(t, o.id, { opacity: v >= 100 ? undefined : v / 100 }), 'Opacity')
              }
            />
          </span>
        </Row>
        <Toggle
          label="Shadow"
          checked={shadow === null ? 'mixed' : shadow}
          disabled={readOnly}
          onChange={(v) =>
            each(
              (o) =>
                setProps(t, o.id, {
                  shadow: v ? { x: 0, y: 8, blur: 24, color: '#00000059' } : undefined,
                }),
              v ? 'Add shadow' : 'Remove shadow',
            )
          }
        />
        {single?.shadow && (
          <div className="sl-grid2">
            <Row label="Blur">
              <NumberField
                label="Shadow blur"
                value={single.shadow.blur}
                min={0}
                max={500}
                suffix="px"
                disabled={readOnly}
                onCommit={(v) =>
                  p.commit(setProps(t, single.id, { shadow: { ...single.shadow!, blur: v } }), 'Shadow')
                }
              />
            </Row>
            <Row label="Offset">
              <NumberField
                label="Shadow offset"
                value={single.shadow.y}
                min={-500}
                max={500}
                suffix="px"
                disabled={readOnly}
                onCommit={(v) =>
                  p.commit(setProps(t, single.id, { shadow: { ...single.shadow!, y: v } }), 'Shadow')
                }
              />
            </Row>
          </div>
        )}
      </Section>

      {texts.length > 0 && (
        <Section title="Text">
          <div className="sl-toolrow" role="group" aria-label="Text style">
            <button
              type="button"
              className="flat icon"
              aria-label="Bold"
              aria-pressed={all('bold')}
              disabled={readOnly}
              onClick={() => p.format('bold')}
            >
              <Bold size={15} />
            </button>
            <button
              type="button"
              className="flat icon"
              aria-label="Italic"
              aria-pressed={all('italic')}
              disabled={readOnly}
              onClick={() => p.format('italic')}
            >
              <Italic size={15} />
            </button>
            <button
              type="button"
              className="flat icon"
              aria-label="Underline"
              aria-pressed={all('underline')}
              disabled={readOnly}
              onClick={() => p.format('underline')}
            >
              <Underline size={15} />
            </button>
            <span className="sl-sep" />
            {(
              [
                ['left', AlignLeft],
                ['center', AlignCenter],
                ['right', AlignRight],
                ['justify', AlignJustify],
              ] as const
            ).map(([a, Icon]) => (
              <button
                key={a}
                type="button"
                className="flat icon"
                aria-label={'Align ' + a}
                disabled={readOnly}
                onClick={() => p.format('align', a)}
              >
                <Icon size={15} />
              </button>
            ))}
          </div>
          <Row label="Font">
            <select
              value={font ?? ''}
              disabled={readOnly}
              onChange={(e) => p.format('font', e.target.value)}
            >
              <option value="">Theme font</option>
              {font && !fontChoices.some((f) => f.value === font) && (
                <option value={font}>{font.split(',')[0]}</option>
              )}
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
              value={size}
              min={4}
              max={1000}
              suffix="px"
              disabled={readOnly}
              onCommit={(v) => p.format('size', String(v))}
            />
          </Row>
          <Row label="Color">
            <ColorField
              label="Text color"
              value={color === null ? '' : color}
              disabled={readOnly}
              fallback={p.file.theme.colors.text}
              onChange={(v) => p.format('color', v ?? '')}
            />
          </Row>
          <Row label="Lists">
            <select
              value={
                common(texts.flatMap((o) => o.text?.paragraphs.map((q) => q.bullet ?? 'none') ?? [])) ??
                ''
              }
              disabled={readOnly}
              onChange={(e) => p.format('bullet', e.target.value)}
            >
              <option value="" disabled>
                Mixed
              </option>
              <option value="none">None</option>
              <option value="disc">Bullets</option>
              <option value="number">Numbers</option>
              <option value="dash">Dashes</option>
            </select>
          </Row>
          {single?.text && (
            <>
              <Row label="Vertical">
                <select
                  value={single.text.valign}
                  disabled={readOnly}
                  onChange={(e) =>
                    p.commit(
                      setProps(t, single.id, {
                        text: { ...single.text!, valign: e.target.value as 'top' },
                      }),
                      'Vertical alignment',
                    )
                  }
                >
                  <option value="top">Top</option>
                  <option value="middle">Middle</option>
                  <option value="bottom">Bottom</option>
                </select>
              </Row>
              <Row label="Spacing">
                <NumberField
                  label="Line spacing"
                  value={common(single.text.paragraphs.map((q) => q.lineHeight ?? 1.2))}
                  min={0.5}
                  max={5}
                  step={0.1}
                  disabled={readOnly}
                  onCommit={(v) =>
                    p.commit(
                      formatParagraphs(t, [single.id], () => ({ lineHeight: v })),
                      'Line spacing',
                    )
                  }
                />
              </Row>
              {!single.text.autoHeight && (
                <Toggle
                  label="Shrink text to fit"
                  checked={single.text.fit === 'shrink'}
                  disabled={readOnly}
                  onChange={(v) =>
                    p.commit(
                      setProps(t, single.id, { text: { ...single.text!, fit: v ? 'shrink' : 'none' } }),
                      'Shrink to fit',
                    )
                  }
                />
              )}
              {sceneSingle?.text?.overflow && (
                <p className="sl-warn" role="status">
                  <TriangleAlert size={14} /> Text doesn’t fit this box. Make the box larger, reduce the
                  text, or turn on Shrink text to fit.
                </p>
              )}
            </>
          )}
        </Section>
      )}

      {single?.image && (
        <ImageSection
          target={t}
          object={single}
          readOnly={readOnly}
          natural={p.natural(single.image.item)}
          commit={(ops, label) => p.commit(ops, label)}
          onReplace={() => p.onReplaceImage(single.id)}
          onCropOnSlide={() => p.onCrop(p.cropping === single.id ? null : single.id)}
          cropping={p.cropping === single.id}
        />
      )}

      {single?.line && (
        <Section title={single.line.from || single.line.to ? 'Connector' : 'Line'}>
          <Row label="Start">
            <select
              value={single.line.start}
              disabled={readOnly}
              onChange={(e) =>
                p.commit(
                  setProps(t, single.id, { line: { ...single.line!, start: e.target.value as 'none' } }),
                  'Line start',
                )
              }
            >
              <option value="none">None</option>
              <option value="arrow">Arrow</option>
              <option value="dot">Dot</option>
            </select>
          </Row>
          <Row label="End">
            <select
              value={single.line.end}
              disabled={readOnly}
              onChange={(e) =>
                p.commit(
                  setProps(t, single.id, { line: { ...single.line!, end: e.target.value as 'none' } }),
                  'Line end',
                )
              }
            >
              <option value="none">None</option>
              <option value="arrow">Arrow</option>
              <option value="dot">Dot</option>
            </select>
          </Row>
          {(single.line.from || single.line.to) && (
            <div className="sl-actions">
              <button
                type="button"
                className="small"
                disabled={readOnly}
                onClick={() => {
                  const { from: _f, to: _t, ...rest } = single.line!
                  p.commit(setProps(t, single.id, { line: rest }), 'Detach connector')
                }}
              >
                <Unlink size={14} /> Detach from objects
              </button>
            </div>
          )}
        </Section>
      )}

      {single?.table && (
        <Section title="Table">
          <Toggle
            label="Header row"
            checked={single.table.header}
            disabled={readOnly}
            onChange={(v) =>
              p.commit(setProps(t, single.id, { table: { ...single.table!, header: v } }), 'Header row')
            }
          />
          <div className="sl-actions">
            {(
              [
                [
                  'Add row',
                  (r: string[][]) => (r.length < 200 ? [...r, Array(r[0]?.length ?? 1).fill('')] : r),
                ],
                ['Remove row', (r: string[][]) => (r.length > 1 ? r.slice(0, -1) : r)],
                ['Add column', (r: string[][]) => (r[0]?.length < 50 ? r.map((x) => [...x, '']) : r)],
                [
                  'Remove column',
                  (r: string[][]) => (r[0]?.length > 1 ? r.map((x) => x.slice(0, -1)) : r),
                ],
              ] as const
            ).map(([label, fn]) => (
              <button
                key={label}
                type="button"
                className="small"
                disabled={readOnly}
                onClick={() => {
                  const rows = fn(single.table!.rows)
                  if (rows === single.table!.rows) return
                  const { colWidths: _c, ...table } = single.table!
                  p.commit(setProps(t, single.id, { table: { ...table, rows } }), label)
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <small>Double-click the table to edit cells. Tab moves between cells.</small>
        </Section>
      )}

      {single?.chart && (
        <ChartSection object={single} target={t} readOnly={readOnly} commit={p.commit} />
      )}

      <Section title="Accessibility">
        {single ? (
          <>
            <label className="sl-field">
              <span>Alt text</span>
              <textarea
                key={single.id}
                id="sl-alt-text"
                rows={3}
                disabled={readOnly}
                defaultValue={single.alt ?? ''}
                placeholder={
                  single.type === 'image' || single.type === 'chart'
                    ? 'Describe this for people who can’t see it'
                    : 'Optional description'
                }
                onBlur={(e) => {
                  const v = e.target.value.slice(0, 2000)
                  if (v !== (single.alt ?? ''))
                    p.commit(setProps(t, single.id, { alt: v || undefined }), 'Alt text')
                }}
              />
            </label>
            <Row label="Reading order">
              <span className="sl-inline-fields">
                <span>
                  {readingIndex + 1} of {order.length}
                </span>
                <button
                  type="button"
                  className="flat icon"
                  aria-label="Move earlier in reading order"
                  disabled={readOnly || readingIndex <= 0}
                  onClick={() => moveReading(-1)}
                >
                  <ArrowUp size={14} />
                </button>
                <button
                  type="button"
                  className="flat icon"
                  aria-label="Move later in reading order"
                  disabled={readOnly || readingIndex >= order.length - 1}
                  onClick={() => moveReading(1)}
                >
                  <ArrowDown size={14} />
                </button>
              </span>
            </Row>
            <small>
              Screen readers read objects from back to front; reading order is also stacking order.
            </small>
          </>
        ) : (
          <small>Select one object to edit its alt text and reading order.</small>
        )}
      </Section>

      {!readOnly && (
        <Section title="Arrange">
          <div className="sl-actions">
            {(
              [
                ['arrange.align.left', 'Left'],
                ['arrange.align.center', 'Center'],
                ['arrange.align.right', 'Right'],
                ['arrange.align.top', 'Top'],
                ['arrange.align.middle', 'Middle'],
                ['arrange.align.bottom', 'Bottom'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="small"
                onClick={() => p.run(id)}
                title={'Align ' + label.toLowerCase()}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="sl-actions">
            <button
              type="button"
              className="small"
              disabled={expandSelection(target.objects, selection).length < 3}
              onClick={() => p.run('arrange.distribute.horizontal')}
            >
              Distribute horizontally
            </button>
            <button
              type="button"
              className="small"
              disabled={expandSelection(target.objects, selection).length < 3}
              onClick={() => p.run('arrange.distribute.vertical')}
            >
              Distribute vertically
            </button>
          </div>
          <small>{objs.length > 1 ? 'Aligns objects to each other.' : 'Aligns to the slide.'}</small>
        </Section>
      )}
    </div>
  )
}

function ChartSection({
  object,
  target,
  readOnly,
  commit,
}: {
  object: SlideObject
  target: Target
  readOnly: boolean
  commit: InspectorProps['commit']
}) {
  const c = object.chart!
  const csv = [
    ['', ...c.series.map((s) => s.name)].join(','),
    ...c.labels.map((l, i) => [l, ...c.series.map((s) => s.values[i] ?? '')].join(',')),
  ].join('\n')
  const parse = (text: string) => {
    const rows = text
      .split(/\r?\n/)
      .filter((r) => r.trim())
      .map((r) => r.split(/[,\t]/).map((x) => x.trim()))
    if (rows.length < 2) return null
    const names = rows[0].slice(1)
    return {
      labels: rows
        .slice(1)
        .map((r) => r[0] ?? '')
        .slice(0, 10_000),
      series: names.slice(0, 50).map((name, i) => ({
        name: name || 'Series ' + (i + 1),
        values: rows
          .slice(1)
          .map((r) =>
            r[i + 1] === undefined || r[i + 1] === ''
              ? null
              : Number.isFinite(Number(r[i + 1]))
                ? Number(r[i + 1])
                : null,
          ),
        ...(c.series[i]?.color ? { color: c.series[i].color } : {}),
      })),
    }
  }
  return (
    <Section title="Chart">
      <Row label="Type">
        <select
          value={c.type}
          disabled={readOnly}
          onChange={(e) =>
            commit(
              setProps(target, object.id, { chart: { ...c, type: e.target.value as 'bar' } }),
              'Chart type',
            )
          }
        >
          {(['column', 'bar', 'line', 'area', 'pie', 'scatter'] as const).map((x) => (
            <option key={x} value={x}>
              {x[0].toUpperCase() + x.slice(1)}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Title">
        <input
          type="text"
          key={object.id + ':title'}
          defaultValue={c.title}
          disabled={readOnly}
          onBlur={(e) =>
            e.target.value !== c.title &&
            commit(
              setProps(target, object.id, { chart: { ...c, title: e.target.value.slice(0, 500) } }),
              'Chart title',
            )
          }
        />
      </Row>
      <label className="sl-field">
        <span>Data (first row: series names; first column: labels)</span>
        <textarea
          key={object.id + ':data:' + csv.length}
          rows={6}
          className="sl-mono"
          defaultValue={csv}
          disabled={readOnly || !!c.source}
          onBlur={(e) => {
            const next = parse(e.target.value)
            if (next && JSON.stringify(next) !== JSON.stringify({ labels: c.labels, series: c.series }))
              commit(setProps(target, object.id, { chart: { ...c, ...next } }), 'Chart data')
          }}
        />
      </label>
      {c.source ? (
        <div className="sl-note">
          <p>
            Linked to a spreadsheet range · last refreshed {c.source.refreshed || 'unknown'}. People who
            can see this deck can see these values.
          </p>
          <button
            type="button"
            className="small"
            disabled={readOnly}
            onClick={() => {
              const { source: _s, ...snapshot } = c
              commit([set([...target.path, object.id, 'chart'], snapshot)], 'Unlink chart')
            }}
          >
            <Unlink size={14} /> Unlink (keep current values)
          </button>
        </div>
      ) : (
        <small>Snapshot: values don’t change when a source sheet changes.</small>
      )}
    </Section>
  )
}

function SlideSettings(p: InspectorProps) {
  const { file, slides, readOnly } = p
  const s = slides[0]
  if (!s)
    return (
      <div className="sl-panel">
        <Section title="Layout">
          <p className="sl-empty-note">Select a placeholder to edit its default style.</p>
        </Section>
      </div>
    )
  const ids = slides.map((x) => x.id)
  const bg = common(slides.map((x) => x.background?.color))
  return (
    <div className="sl-panel">
      <Section
        title={slides.length > 1 ? `${slides.length} slides` : 'Slide ' + (file.slides.indexOf(s) + 1)}
      >
        <Row label="Layout">
          <span className="sl-inline-fields">
            <span>{p.layoutName ?? 'None'}</span>
            <button type="button" className="small" onClick={() => p.run('slide.layouts')}>
              Change
            </button>
          </span>
        </Row>
        <Row label="Background">
          <ColorField
            label="Background color"
            value={bg === null ? '' : bg}
            disabled={readOnly}
            fallback={file.theme.colors.background}
            onChange={(v) =>
              p.commit(
                slides.map((x) =>
                  set(
                    ['slides', x.id, 'background'],
                    v && v !== 'none'
                      ? { ...x.background, color: v }
                      : x.background?.image
                        ? { image: x.background.image }
                        : undefined,
                  ),
                ),
                'Background',
                'background',
              )
            }
          />
        </Row>
        <Row label="Background image">
          <span className="sl-inline-fields">
            <button type="button" className="small" disabled={readOnly} onClick={p.onBackgroundImage}>
              Choose…
            </button>
            {slides.some((x) => x.background?.image) && (
              <button
                type="button"
                className="small flat"
                disabled={readOnly}
                onClick={() =>
                  p.commit(
                    slides.map((x) =>
                      set(
                        ['slides', x.id, 'background'],
                        x.background?.color ? { color: x.background.color } : undefined,
                      ),
                    ),
                    'Remove background image',
                  )
                }
              >
                Remove
              </button>
            )}
          </span>
        </Row>
        <Toggle
          label="Skip in presentation"
          checked={common(slides.map((x) => !!x.skip)) ?? 'mixed'}
          disabled={readOnly}
          onChange={(v) =>
            p.commit(
              slides.map((x) => set(['slides', x.id, 'skip'], v || undefined)),
              v ? 'Skip slide' : 'Unskip slide',
            )
          }
        />
        <Row label="Section">
          <input
            type="text"
            key={ids.join()}
            defaultValue={common(slides.map((x) => x.section ?? '')) ?? ''}
            placeholder="No section"
            disabled={readOnly}
            onBlur={(e) => {
              const v = e.target.value.trim().slice(0, 200)
              const ops = slides
                .filter((x) => (x.section ?? '') !== v)
                .map((x) => set(['slides', x.id, 'section'], v || undefined))
              if (ops.length) p.commit(ops, 'Section')
            }}
          />
        </Row>
        <div className="sl-actions">
          <button type="button" className="small" onClick={() => p.run('slide.transition')}>
            Transition: {s.transition && s.transition.type !== 'none' ? s.transition.type : 'none'}
          </button>
          <button type="button" className="small" onClick={() => p.run('slide.theme')}>
            Theme: {file.theme.name}
          </button>
        </div>
      </Section>
      {p.overflow.length > 0 && (
        <Section title="Text that doesn’t fit">
          <ul className="sl-issues">
            {p.overflow.slice(0, 20).map((i) => (
              <li key={i.slide + i.object}>
                <button type="button" className="flat" onClick={() => p.onReveal(i)}>
                  <TriangleAlert size={14} /> {i.label}
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  )
}
