// The one scene renderer used by the stage, thumbnails, audience, presenter previews and print.
// Renders logical slide pixels inside a box scaled with a CSS transform, so every surface shows the
// same geometry at any size.
import { memo, useState, type CSSProperties, type ReactNode } from 'react'
import { classifyHref } from '../interop/links'
import { cropLayout } from './geometry'
import type { Scene, SceneObject, SceneParagraph } from './scene'
import { chartSvg, shapePath } from './shapes'
import type { Frame, ObjectFrame } from './timeline'

/**
 * The one link policy in Slides (stage, audience, presenter, print and the inline text editor): a
 * link gets an href only for http(s), mailto and tel, the schemes the editors offer and the desktop
 * app opens (classifyHref's external links, judged without an origin). Files can carry any string
 * (imported or edited elsewhere), so other schemes (javascript:, data:, file:, app-relative paths
 * that would resolve against drive://app in the desktop app) render as inert text.
 */
export function openableLink(link: string | undefined): string | undefined {
  const v = link?.trim()
  return v && classifyHref(v) === 'external' ? v : undefined
}

export type SceneViewProps = {
  scene: Scene
  /** Rendered width = scene.width × scale. */
  scale: number
  /** Animation frame: hides objects not yet entered (or already exited) and plays current effects. */
  frame?: Frame
  /** Play entrance/exit/emphasis effects of the current step (false for reduced motion). */
  animate?: boolean
  /** Editing stage: object whose text is hidden under the inline editor, and placeholder hints. */
  hideText?: string | null
  hints?: boolean
  /** Report natural image sizes (for legacy natural-height images). */
  onImage?: (item: string, size: { width: number; height: number }) => void
  className?: string
  /** Extra content drawn in logical coordinates above the objects (handles, guides, badges). */
  children?: ReactNode
  label?: string
}

function runStyle(r: SceneParagraph['runs'][number], scale: number): CSSProperties {
  const deco = [r.underline ? 'underline' : '', r.strike ? 'line-through' : ''].filter(Boolean).join(' ')
  return {
    fontWeight: r.bold ? 700 : 400,
    fontStyle: r.italic ? 'italic' : undefined,
    textDecoration: deco || undefined,
    color: r.color,
    fontSize: r.size * scale * (r.baseline ? 0.7 : 1),
    fontFamily: r.font,
    background: r.highlight,
    verticalAlign: r.baseline === 'super' ? 'super' : r.baseline === 'sub' ? 'sub' : undefined,
  }
}

export function Paragraphs({ paragraphs, scale }: { paragraphs: SceneParagraph[]; scale: number }) {
  return (
    <>
      {paragraphs.map((p, i) => (
        <p
          key={i}
          className="sl-p"
          style={{
            textAlign: p.align,
            paddingLeft: p.indent * scale,
            lineHeight: p.lineHeight,
            marginBottom: i < paragraphs.length - 1 ? p.spaceAfter * scale : 0,
            fontSize: p.size * scale,
            fontFamily: p.font,
            color: p.color,
            fontWeight: p.bold ? 700 : 400,
          }}
        >
          {p.marker && (
            <span className="sl-marker" style={{ left: p.markerX * scale }} aria-hidden="true">
              {p.marker}
            </span>
          )}
          {p.runs.some((r) => r.text) ? (
            p.runs.map((r, j) =>
              r.link ? (
                <a
                  key={j}
                  href={openableLink(r.link)}
                  target="_blank"
                  rel="noreferrer noopener"
                  style={runStyle(r, scale)}
                >
                  {r.text}
                </a>
              ) : (
                <span key={j} style={runStyle(r, scale)}>
                  {r.text}
                </span>
              ),
            )
          ) : (
            <br />
          )}
        </p>
      ))}
    </>
  )
}

function TextBody({ o, hidden, hints }: { o: SceneObject; hidden?: boolean; hints?: boolean }) {
  const t = o.text
  if (!t) return null
  const justify = t.valign === 'middle' ? 'center' : t.valign === 'bottom' ? 'flex-end' : 'flex-start'
  const first = t.paragraphs[0]
  return (
    <div
      className="sl-text"
      style={{ padding: t.padding, justifyContent: justify, visibility: hidden ? 'hidden' : undefined }}
    >
      {t.empty ? (
        hints && t.hint ? (
          <p
            className="sl-p sl-hint"
            style={{
              textAlign: first.align,
              fontSize: first.size,
              fontFamily: first.font,
              lineHeight: first.lineHeight,
              fontWeight: first.bold ? 700 : 400,
              color: first.color,
            }}
          >
            {t.hint}
          </p>
        ) : null
      ) : (
        <div className="sl-flow">
          <Paragraphs paragraphs={t.paragraphs} scale={t.scale} />
        </div>
      )}
    </div>
  )
}

function ImageBody({
  o,
  onImage,
  hints,
}: {
  o: SceneObject
  onImage?: SceneViewProps['onImage']
  hints?: boolean
}) {
  const [failed, setFailed] = useState<string | null>(null)
  const img = o.image!
  const full = cropLayout(o.w, o.h, img.crop)
  const radius =
    img.mask === 'circle'
      ? '50%'
      : img.mask === 'rounded'
        ? Math.min(o.w, o.h) * 0.12
        : o.radius || undefined
  const missing = !img.src || failed === img.src
  return (
    <div
      className="sl-img"
      style={{
        borderRadius: radius,
        outline: o.stroke
          ? `${o.stroke.width}px ${o.stroke.dash ? 'dashed' : 'solid'} ${o.stroke.color}`
          : undefined,
        outlineOffset: o.stroke ? -o.stroke.width / 2 : undefined,
      }}
    >
      {missing ? (
        <div className="sl-missing" role="img" aria-label={o.alt || 'Missing image'}>
          <span>{hints ? 'Image unavailable · Replace it in Format options' : 'Image unavailable'}</span>
        </div>
      ) : (
        <img
          src={img.src}
          alt={o.alt}
          draggable={false}
          style={{ left: full.x, top: full.y, width: full.w, height: full.h }}
          onLoad={(e) => {
            const el = e.currentTarget
            if (el.naturalWidth && el.naturalHeight)
              onImage?.(img.item, { width: el.naturalWidth, height: el.naturalHeight })
          }}
          onError={() => setFailed(img.src ?? null)}
        />
      )}
    </div>
  )
}

function LineBody({ o }: { o: SceneObject }) {
  const l = o.line!
  const pad = l.width * 4 + 8
  const x0 = Math.min(l.a.x, l.b.x) - pad,
    y0 = Math.min(l.a.y, l.b.y) - pad
  const w = Math.abs(l.b.x - l.a.x) + pad * 2,
    h = Math.abs(l.b.y - l.a.y) + pad * 2
  const id = 'm-' + o.id
  const marker = (kind: string, mid: string) =>
    kind === 'arrow' ? (
      <marker
        id={mid}
        viewBox="0 0 10 10"
        refX="8"
        refY="5"
        markerWidth="4"
        markerHeight="4"
        orient="auto-start-reverse"
      >
        <path d="M0 0 L10 5 L0 10 Z" fill={l.color} />
      </marker>
    ) : (
      <marker id={mid} viewBox="0 0 10 10" refX="5" refY="5" markerWidth="3" markerHeight="3">
        <circle cx="5" cy="5" r="5" fill={l.color} />
      </marker>
    )
  return (
    <svg
      className="sl-line"
      style={{ left: x0 - o.x, top: y0 - o.y, width: w, height: h }}
      viewBox={`${x0} ${y0} ${w} ${h}`}
    >
      <defs>
        {l.start !== 'none' && marker(l.start, id + 's')}
        {l.end !== 'none' && marker(l.end, id + 'e')}
      </defs>
      <line
        x1={l.a.x}
        y1={l.a.y}
        x2={l.b.x}
        y2={l.b.y}
        stroke={l.color}
        strokeWidth={l.width}
        strokeLinecap="round"
        strokeDasharray={l.dash ? `${l.width * 3} ${l.width * 2}` : undefined}
        markerStart={l.start !== 'none' ? `url(#${id}s)` : undefined}
        markerEnd={l.end !== 'none' ? `url(#${id}e)` : undefined}
      />
    </svg>
  )
}

function TableBody({ o }: { o: SceneObject }) {
  const t = o.table!
  return (
    <table
      className="sl-table"
      style={{ fontFamily: t.font, fontSize: t.size, color: t.color, background: t.fill }}
    >
      <colgroup>
        {t.colWidths.map((w, i) => (
          <col key={i} style={{ width: w }} />
        ))}
      </colgroup>
      <tbody>
        {t.rows.map((row, r) => (
          <tr key={r} style={{ height: t.rowHeight }}>
            {row.map((cell, c) => {
              const head = r === 0 && t.header
              const style = {
                borderColor: t.border,
                ...(head ? { background: t.headerFill, color: t.headerColor, fontWeight: 700 } : {}),
              }
              return head ? (
                <th key={c} style={style} scope="col">
                  {cell}
                </th>
              ) : (
                <td key={c} style={style}>
                  {cell}
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function animStyle(
  f: ObjectFrame | undefined,
  animate: boolean,
): { className: string; style: CSSProperties } {
  if (!f) return { className: '', style: {} }
  if (f.state === 'hidden' || f.state === 'gone')
    return { className: '', style: { visibility: 'hidden' } }
  if (!animate || !f.effect) {
    if (f.state === 'exiting') return { className: '', style: { visibility: 'hidden' } }
    return { className: '', style: {} }
  }
  const kind = f.state === 'entering' ? 'in' : f.state === 'exiting' ? 'out' : 'em'
  return {
    className: ` sl-anim sl-${kind}-${f.effect}${f.direction ? ' sl-dir-' + f.direction : ''}`,
    style: {
      animationDelay: (f.start ?? 0) + 'ms',
      animationDuration: Math.max(1, f.duration ?? 0) + 'ms',
    },
  }
}

const SceneItem = memo(function SceneItem({
  o,
  f,
  animate,
  hideText,
  hints,
  onImage,
}: {
  o: SceneObject
  f?: ObjectFrame
  animate: boolean
  hideText: boolean
  hints?: boolean
  onImage?: SceneViewProps['onImage']
}) {
  const a = animStyle(f, animate)
  const style: CSSProperties = {
    left: o.x,
    top: o.y,
    width: o.w,
    height: o.h,
    transform: o.rotation && !o.line ? `rotate(${o.rotation}deg)` : undefined,
    opacity: o.opacity < 1 ? o.opacity : undefined,
    filter: o.shadow
      ? `drop-shadow(${o.shadow.x}px ${o.shadow.y}px ${o.shadow.blur / 2}px ${o.shadow.color})`
      : undefined,
    ...a.style,
  }
  const boxed = o.type === 'shape' || ((o.type === 'text' || o.type === 'chart') && (o.fill || o.stroke))
  return (
    <div
      className={'sl-obj sl-' + o.type + (o.empty ? ' sl-empty' : '') + a.className}
      style={style}
      data-object={o.id}
    >
      {boxed && (
        <svg
          className="sl-shape"
          width={o.w}
          height={o.h}
          viewBox={`0 0 ${o.w || 1} ${o.h || 1}`}
          aria-hidden="true"
        >
          <path
            d={shapePath(o.type === 'shape' ? o.shape : undefined, o.w, o.h, o.radius)}
            fill={o.fill ?? 'none'}
            stroke={o.stroke?.color}
            strokeWidth={o.stroke?.width}
            strokeDasharray={o.stroke?.dash ? `${o.stroke.width * 3} ${o.stroke.width * 2}` : undefined}
          />
        </svg>
      )}
      {o.image && <ImageBody o={o} onImage={onImage} hints={hints} />}
      {o.line && <LineBody o={o} />}
      {o.table && <TableBody o={o} />}
      {o.chart && (
        <div
          className="sl-chart"
          role="img"
          aria-label={o.alt || o.chart.title || 'Chart'}
          dangerouslySetInnerHTML={{ __html: chartSvg(o.chart, o.w, o.h, o.chart) }}
        />
      )}
      {o.text && <TextBody o={o} hidden={hideText} hints={hints} />}
      {o.empty && !o.text && hints && <div className="sl-text sl-hint-only">{o.placeholder}</div>}
    </div>
  )
})

export function SceneView({
  scene,
  scale,
  frame,
  animate = false,
  hideText,
  hints,
  onImage,
  className,
  children,
  label,
}: SceneViewProps) {
  return (
    <div
      className={'sl-scene-box' + (className ? ' ' + className : '')}
      style={{ width: scene.width * scale, height: scene.height * scale }}
      role={label ? 'img' : undefined}
      aria-label={label}
    >
      <div
        className="sl-scene"
        style={{
          width: scene.width,
          height: scene.height,
          transform: `scale(${scale})`,
          background: scene.background,
          backgroundImage: scene.backgroundImage ? `url("${scene.backgroundImage}")` : undefined,
        }}
      >
        {scene.objects.map((o) =>
          !hints && o.empty ? null : (
            <SceneItem
              key={o.id}
              o={o}
              f={frame?.objects[o.id]}
              animate={animate}
              hideText={hideText === o.id}
              hints={hints}
              onImage={onImage}
            />
          ),
        )}
        {children}
      </div>
    </div>
  )
}
