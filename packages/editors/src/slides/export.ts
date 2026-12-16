// Per-slide image export: render a scene to a standalone SVG (text laid out with the same estimator
// that sizes text boxes), then rasterize to PNG through a canvas when the platform allows it.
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
    body.push(
      url
        ? `<image href="${esc(url)}" x="${n(o.x + full.x)}" y="${n(o.y + full.y)}" width="${n(full.w)}" height="${n(full.h)}" preserveAspectRatio="none" clip-path="url(#cl${i})"/>`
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

/** Replace image URLs with data URLs so the SVG renders standalone (and on a canvas). */
export async function inlineImages(svg: string, fetcher: typeof fetch = fetch): Promise<string> {
  const urls = [
    ...new Set(
      [...svg.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).filter((u) => !u.startsWith('data:')),
    ),
  ]
  let out = svg
  for (const raw of urls) {
    const url = raw.replace(/&amp;/g, '&')
    try {
      const blob = await (await fetcher(url)).blob()
      const data = await new Promise<string>((resolve, reject) => {
        const r = new FileReader()
        r.onload = () => resolve(String(r.result))
        r.onerror = () => reject(r.error)
        r.readAsDataURL(blob)
      })
      out = out.split('href="' + raw + '"').join('href="' + data + '"')
    } catch {
      // Leave the reference; the image is simply missing from the raster.
    }
  }
  return out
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
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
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
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function downloadBlob(blob: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
