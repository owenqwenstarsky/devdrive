// Per-slide image export: render a scene to a standalone SVG (text laid out with the same estimator
// that sizes text boxes), then rasterize to PNG through a canvas when the platform allows it.
import { downloadBlob } from '../../../ui/src/platform'
import { cropLayout } from './geometry'
import { measureParagraphs, type Scene, type SceneObject } from './scene'
import { chartSvg, escapeXml as esc, shapePath } from './shapes'
import { layoutText } from './text'
import { visibleIn, type Frame } from './timeline'

const n = (v: number) => String(Math.round(v * 100) / 100)

function textSvg(o: SceneObject): string {
  const t = o.text
  if (!t || t.empty) return ''
  const inner = Math.max(1, o.w - t.padding * 2)
  const lay = layoutText(measureParagraphs(t.paragraphs), inner, t.scale)
  const free = o.h - t.padding * 2 - lay.height
  const top = t.padding + (t.valign === 'middle' ? free / 2 : t.valign === 'bottom' ? free : 0)
  const out: string[] = []
  const markerDone = new Set<number>()
  for (const line of lay.lines) {
    const p = t.paragraphs[line.paragraph]
    if (p.marker && !markerDone.has(line.paragraph)) {
      markerDone.add(line.paragraph)
      out.push(
        `<text x="${n(o.x + t.padding + p.markerX * t.scale)}" y="${n(o.y + top + line.baseline)}" font-family="${esc(p.font)}" font-size="${n(p.size * t.scale)}" fill="${p.color}">${esc(p.marker)}</text>`,
      )
    }
    for (const seg of line.segments) {
      const r = p.runs[seg.run]
      if (!r || !seg.text) continue
      const deco = [r.underline ? 'underline' : '', r.strike ? 'line-through' : '']
        .filter(Boolean)
        .join(' ')
      if (r.highlight)
        out.push(
          `<rect x="${n(o.x + t.padding + seg.x)}" y="${n(o.y + top + line.y)}" width="${n(seg.width)}" height="${n(line.height)}" fill="${r.highlight}"/>`,
        )
      out.push(
        `<text x="${n(o.x + t.padding + seg.x)}" y="${n(o.y + top + line.baseline)}" font-family="${esc(r.font)}" font-size="${n(r.size * t.scale)}" fill="${r.color}"${r.bold ? ' font-weight="700"' : ''}${r.italic ? ' font-style="italic"' : ''}${deco ? ` text-decoration="${deco}"` : ''} xml:space="preserve">${esc(seg.text)}</text>`,
      )
    }
  }
  return out.join('')
}

function objectSvg(
  o: SceneObject,
  i: number,
  defs: string[],
  src: (item: string) => string | undefined,
): string {
  const cx = o.x + o.w / 2,
    cy = o.y + o.h / 2
  const attrs: string[] = []
  if (o.rotation && !o.line) attrs.push(`transform="rotate(${n(o.rotation)} ${n(cx)} ${n(cy)})"`)
  if (o.opacity < 1) attrs.push(`opacity="${n(o.opacity)}"`)
  if (o.shadow) {
    defs.push(
      `<filter id="sh${i}" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="${n(o.shadow.x)}" dy="${n(o.shadow.y)}" stdDeviation="${n(o.shadow.blur / 2)}" flood-color="${o.shadow.color}"/></filter>`,
    )
    attrs.push(`filter="url(#sh${i})"`)
  }
  const body: string[] = []
  const stroke = o.stroke
    ? ` stroke="${o.stroke.color}" stroke-width="${n(o.stroke.width)}"${o.stroke.dash ? ` stroke-dasharray="${n(o.stroke.width * 3)} ${n(o.stroke.width * 2)}"` : ''}`
    : ''
  if (o.type === 'shape' || ((o.type === 'text' || o.type === 'table') && (o.fill || o.stroke))) {
    const d = shapePath(o.type === 'shape' ? o.shape : undefined, o.w, o.h, o.radius)
    body.push(
      `<path d="${d}" transform="translate(${n(o.x)} ${n(o.y)})" fill="${o.fill ?? 'none'}"${stroke}/>`,
    )
  }
  if (o.image) {
    const url = o.image.src ?? src(o.image.item)
    const full = cropLayout(o.w, o.h, o.image.crop)
    const clip =
      o.image.mask === 'circle'
        ? `<ellipse cx="${n(cx)}" cy="${n(cy)}" rx="${n(o.w / 2)}" ry="${n(o.h / 2)}"/>`
        : `<rect x="${n(o.x)}" y="${n(o.y)}" width="${n(o.w)}" height="${n(o.h)}"${o.image.mask === 'rounded' ? ` rx="${n(Math.min(o.w, o.h) * 0.12)}"` : o.radius ? ` rx="${n(o.radius)}"` : ''}/>`
    defs.push(`<clipPath id="cl${i}">${clip}</clipPath>`)
    // data-box is the visible frame, where inlineImages draws a placeholder if the image can't load.
    body.push(
      url
        ? `<image href="${esc(url)}" x="${n(o.x + full.x)}" y="${n(o.y + full.y)}" width="${n(full.w)}" height="${n(full.h)}" preserveAspectRatio="none" clip-path="url(#cl${i})" data-box="${n(o.x)} ${n(o.y)} ${n(o.w)} ${n(o.h)}"${o.alt ? ` aria-label="${esc(o.alt)}"` : ''}/>`
        : `<rect x="${n(o.x)}" y="${n(o.y)}" width="${n(o.w)}" height="${n(o.h)}" fill="#e5e5e5"/>`,
    )
    if (stroke)
      body.push(
        `<rect x="${n(o.x)}" y="${n(o.y)}" width="${n(o.w)}" height="${n(o.h)}" fill="none"${stroke}/>`,
      )
  }
  if (o.line) {
    const l = o.line
    const marker = (kind: string, id: string) =>
      kind === 'arrow'
        ? `<marker id="${id}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" fill="${l.color}"/></marker>`
        : `<marker id="${id}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="3" markerHeight="3"><circle cx="5" cy="5" r="5" fill="${l.color}"/></marker>`
    if (l.start !== 'none') defs.push(marker(l.start, 'ms' + i))
    if (l.end !== 'none') defs.push(marker(l.end, 'me' + i))
    body.push(
      `<line x1="${n(l.a.x)}" y1="${n(l.a.y)}" x2="${n(l.b.x)}" y2="${n(l.b.y)}" stroke="${l.color}" stroke-width="${n(l.width)}" stroke-linecap="round"${l.dash ? ` stroke-dasharray="${n(l.width * 3)} ${n(l.width * 2)}"` : ''}${l.start !== 'none' ? ` marker-start="url(#ms${i})"` : ''}${l.end !== 'none' ? ` marker-end="url(#me${i})"` : ''}/>`,
    )
  }
  if (o.table) {
    const t = o.table
    let y = o.y
    t.rows.forEach((row, r) => {
      let x = o.x
      const head = r === 0 && t.header
      row.forEach((cell, c) => {
        const w = t.colWidths[c] ?? 0
        body.push(
          `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(t.rowHeight)}" fill="${head ? t.headerFill : (t.fill ?? 'none')}" stroke="${t.border}" stroke-width="1.5"/>`,
          `<text x="${n(x + 10)}" y="${n(y + t.rowHeight / 2 + t.size * 0.35)}" font-family="${esc(t.font)}" font-size="${n(t.size)}" fill="${head ? t.headerColor : t.color}"${head ? ' font-weight="700"' : ''}>${esc(cell)}</text>`,
        )
        x += w
      })
      y += t.rowHeight
    })
  }
  if (o.chart)
    body.push(chartSvg(o.chart, o.w, o.h, o.chart).replace('<svg ', `<svg x="${n(o.x)}" y="${n(o.y)}" `))
  body.push(textSvg(o))
  return `<g${attrs.length ? ' ' + attrs.join(' ') : ''}>${body.join('')}</g>`
}

/**
 * A standalone SVG for a scene. `frame` hides objects not visible in that animation frame (export
 * and print use the final frame). Empty placeholders are never drawn.
 */
export function sceneToSvg(
  scene: Scene,
  opts: { frame?: Frame; src?: (item: string) => string | undefined } = {},
): string {
  const defs: string[] = []
  const src = opts.src ?? (() => undefined)
  const body = scene.objects
    .filter((o) => !o.empty && visibleIn(opts.frame, o.id))
    .map((o, i) => objectSvg(o, i, defs, src))
    .join('')
  const bg = `<rect width="${n(scene.width)}" height="${n(scene.height)}" fill="${scene.background}"/>${
    scene.backgroundImage
      ? `<image href="${esc(scene.backgroundImage)}" width="${n(scene.width)}" height="${n(scene.height)}" preserveAspectRatio="xMidYMid slice"/>`
      : ''
  }`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(scene.width)} ${n(scene.height)}" width="${n(scene.width)}" height="${n(scene.height)}">${defs.length ? '<defs>' + defs.join('') + '</defs>' : ''}${bg}${body}</svg>`
}

/** An image that couldn't be embedded in a raster export: its alt text or position, or the background. */
export type MissingImage = { label: string; background: boolean }

const unesc = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) =>
    e === 'amp' ? '&' : e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : "'",
  )
const attr = (el: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(el)?.[1]

/** A neutral box with an image icon (and the alt text when there is room) in an image's frame. */
function placeholderSvg(box: number[], alt: string, clip: string | undefined): string {
  const [x, y, w, h] = box
  const s = Math.max(1, Math.min(w, h))
  const icon = Math.min(160, Math.max(12, s * 0.3))
  const font = Math.min(36, Math.max(10, s * 0.07))
  const label = alt && h >= icon + font * 3 ? (alt.length > 60 ? alt.slice(0, 59) + '…' : alt) : ''
  const top = y + h / 2 - (label ? icon + font * 1.4 : icon) / 2
  return (
    `<g${clip ? ` clip-path="${clip}"` : ''} data-missing-image="">` +
    `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="#f1f3f5" stroke="#c9ced6" stroke-width="${n(Math.max(1, s * 0.01))}"/>` +
    `<g transform="translate(${n(x + w / 2 - icon / 2)} ${n(top)}) scale(${n(icon / 24)})" fill="none" stroke="#8a929c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></g>` +
    (label
      ? `<text x="${n(x + w / 2)}" y="${n(top + icon + font * 1.2)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="${n(font)}" fill="#5f6670">${esc(label)}</text>`
      : '') +
    '</g>'
  )
}

/**
 * Replace image URLs with data URLs so the SVG renders standalone (and on a canvas). An image that
 * can't be fetched (the desktop app's CSP allows only its own origin; on the web, CORS blocks most
 * other sites) becomes a placeholder in its frame and is listed in `missing`; a background image is
 * left out (the background color stays) and listed too.
 */
export async function inlineImages(
  svg: string,
  fetcher: typeof fetch = fetch,
): Promise<{ svg: string; missing: MissingImage[] }> {
  const hrefs = [...svg.matchAll(/<image\b[^>]*\/>/g)].map((m) => attr(m[0], 'href') ?? '')
  const urls = [...new Set(hrefs.filter((u) => u && !u.startsWith('data:')))]
  const data = new Map<string, string>()
  for (const raw of urls) {
    try {
      const res = await fetcher(unesc(raw))
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const blob = await res.blob()
      data.set(
        raw,
        await new Promise<string>((resolve, reject) => {
          const r = new FileReader()
          r.onload = () => resolve(String(r.result))
          r.onerror = () => reject(r.error)
          r.readAsDataURL(blob)
        }),
      )
    } catch {
      // Not fetchable here: drawn as a placeholder and reported below.
    }
  }
  const missing: MissingImage[] = []
  let count = 0
  const out = svg.replace(/<image\b[^>]*\/>/g, (el) => {
    const raw = attr(el, 'href') ?? ''
    const boxAttr = attr(el, 'data-box')
    if (boxAttr) count++
    if (!raw || raw.startsWith('data:')) return el
    const inlined = data.get(raw)
    if (inlined) return el.replace(`href="${raw}"`, () => `href="${inlined}"`)
    const alt = unesc(attr(el, 'aria-label') ?? '').trim()
    if (!boxAttr) {
      missing.push({ label: 'the background image', background: true })
      return ''
    }
    const short = alt.length > 40 ? alt.slice(0, 39) + '…' : alt
    missing.push({ label: short ? '“' + short + '”' : 'image ' + count, background: false })
    return placeholderSvg(boxAttr.split(' ').map(Number), alt, attr(el, 'clip-path'))
  })
  return { svg: out, missing }
}

/** What to tell the person about images left out of a PNG export (undefined when none were). */
export function missingImagesNote(missing: MissingImage[]): string | undefined {
  if (!missing.length) return undefined
  const labels = missing.map((m) => m.label)
  const list =
    labels.length > 3
      ? labels.slice(0, 3).join(', ') + ' and ' + (labels.length - 3) + ' more'
      : labels.length > 1
        ? labels.slice(0, -1).join(', ') + ' and ' + labels[labels.length - 1]
        : labels[0]
  const shown = missing.some((m) => !m.background) ? ' Placeholders mark where they go.' : ''
  return (
    (missing.length === 1 ? '1 image' : missing.length + ' images') +
    ' couldn’t be included in the PNG: ' +
    list +
    '. Images from other sites are often blocked from export.' +
    shown +
    ' Download as SVG to keep them as links.'
  )
}

/** Rasterize an SVG to PNG at `scale`. Resolves null where canvas rendering is unavailable. */
export async function svgToPng(
  svg: string,
  width: number,
  height: number,
  scale = 1,
): Promise<Blob | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext?.('2d')
  if (!ctx) return null
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  // A data: URL rather than a blob: URL: the desktop renderer's CSP allows `img-src 'self' data:`.
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  try {
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('Could not render the slide'))
      img.src = url
    })
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'))
  } catch {
    return null
  }
}

export { downloadBlob }
