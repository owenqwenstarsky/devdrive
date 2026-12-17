// @vitest-environment jsdom
// Slide export: scene → standalone SVG (shapes, text runs and markers, tables, images with crops and
// masks, lines with markers, charts, animation frames), inlining images as data URLs with
// placeholders for blocked ones, the note about them, and PNG rasterizing through a canvas.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import type { Paragraph, Slide, SlideObject, SlidesFile } from '../model/v2'
import { downloadBlob, inlineImages, missingImagesNote, sceneToSvg, svgToPng } from './export'
import { buildScene, type Scene } from './scene'
import { frameAt } from './timeline'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const ITEM = '00000000-0000-4000-8000-000000000001'
const base = (id: string, extra: Partial<SlideObject>): SlideObject => ({
  id,
  type: 'shape',
  x: 10,
  y: 20,
  w: 200,
  h: 100,
  rotation: 0,
  ...extra,
})
const body = (paragraphs: Paragraph[], extra: Partial<NonNullable<SlideObject['text']>> = {}) => ({
  paragraphs,
  autoHeight: false,
  valign: 'top' as const,
  ...extra,
})
function sceneWith(objects: SlideObject[], slide: Partial<Slide> = {}, env = {}): Scene {
  const f: SlidesFile = {
    ...blankSlides(),
    slides: [{ id: 's1', objects, notes: '', animations: [], ...slide }],
  }
  return buildScene(f, f.slides[0], 'export', env)
}
const parse = (svg: string) => new DOMParser().parseFromString(svg, 'image/svg+xml')

describe('sceneToSvg', () => {
  test('document, background color and background image', () => {
    const svg = sceneToSvg(
      sceneWith(
        [],
        { background: { color: '#123456', image: ITEM } },
        { src: () => 'https://bg/x?a=1&b=2' },
      ),
    )
    expect(svg).toMatch(
      /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 1920 1080" width="1920" height="1080">/,
    )
    expect(svg).not.toContain('<defs>')
    expect(svg).toContain('<rect width="1920" height="1080" fill="#123456"/>')
    expect(svg).toContain(
      '<image href="https://bg/x?a=1&amp;b=2" width="1920" height="1080" preserveAspectRatio="xMidYMid slice"/>',
    )
    expect(sceneToSvg(sceneWith([]))).not.toContain('<image')
  })

  test('shapes: rotation, opacity, shadow filter, fill and dashed stroke', () => {
    const svg = sceneToSvg(
      sceneWith([
        base('s', {
          shape: 'ellipse',
          rotation: 30,
          opacity: 0.5,
          fill: '#00ff00',
          shadow: { x: 2, y: 3, blur: 8, color: '#000000' },
          stroke: { color: '#ff0000', width: 2, dash: true },
        }),
      ]),
    )
    expect(svg).toContain('<g transform="rotate(30 110 70)" opacity="0.5" filter="url(#sh0)">')
    expect(svg).toContain(
      '<filter id="sh0" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="2" dy="3" stdDeviation="4" flood-color="#000000"/></filter>',
    )
    expect(svg).toMatch(
      /<path d="M0 50 A100 50 [^"]*" transform="translate\(10 20\)" fill="#00ff00" stroke="#ff0000" stroke-width="2" stroke-dasharray="6 4"\/>/,
    )
  })

  test('text boxes draw a frame only with a fill or stroke; runs carry their styling', () => {
    const svg = sceneToSvg(
      sceneWith([
        base('plain', { type: 'text', text: body([{ runs: [{ text: 'Plain' }] }]) }),
        base('framed', {
          type: 'text',
          stroke: { color: '#000000', width: 1 },
          text: body(
            [
              {
                runs: [
                  { text: 'B', bold: true },
                  { text: 'I', italic: true },
                  { text: 'U', underline: true, strike: true },
                  { text: 'H', highlight: '#ffff00' },
                  { text: '<&>' },
                ],
              },
            ],
            { valign: 'middle' },
          ),
        }),
      ]),
    )
    const doc = parse(svg)
    const groups = doc.querySelectorAll('svg > g')
    expect(groups[0].querySelector('path')).toBeNull()
    expect(groups[1].querySelector('path')!.getAttribute('fill')).toBe('none')
    const texts = [...groups[1].querySelectorAll('text')]
    expect(texts.map((t) => t.textContent)).toEqual(['B', 'I', 'U', 'H', '<&>'])
    expect(texts[0].getAttribute('font-weight')).toBe('700')
    expect(texts[1].getAttribute('font-style')).toBe('italic')
    expect(texts[2].getAttribute('text-decoration')).toBe('underline line-through')
    expect(texts[3].hasAttribute('text-decoration')).toBe(false)
    expect(groups[1].querySelector('rect[fill="#ffff00"]')).toBeTruthy()
    // Middle alignment pushes the baseline below the top padding.
    expect(Number(texts[0].getAttribute('y'))).toBeGreaterThan(
      Number(doc.querySelectorAll('svg > g')[0].querySelector('text')!.getAttribute('y')),
    )
  })

  test('bullet markers are drawn once per paragraph; bottom alignment; empty placeholders are skipped', () => {
    const svg = sceneToSvg(
      sceneWith([
        base('t', {
          type: 'text',
          w: 120,
          text: body(
            [
              { runs: [{ text: 'one two three four five six' }], bullet: 'disc' },
              { runs: [{ text: 'x' }], bullet: 'number' },
            ],
            {
              valign: 'bottom',
            },
          ),
        }),
        base('ph', { type: 'text', placeholder: 'title', text: body([{ runs: [] }]) }),
      ]),
    )
    const doc = parse(svg)
    const texts = [...doc.querySelectorAll('text')].map((t) => t.textContent)
    expect(texts.filter((t) => t === '•')).toHaveLength(1)
    expect(texts).toContain('1.')
    expect(doc.querySelectorAll('svg > g')).toHaveLength(1)
  })

  test('tables: header fill and bold header cells, body fill, borders and escaped text', () => {
    const svg = sceneToSvg(
      sceneWith([
        base('tb', {
          type: 'table',
          fill: '#eeeeee',
          table: {
            rows: [
              ['H<1>', 'H2'],
              ['a', 'b'],
            ],
            header: true,
          },
        }),
        base('plain', { type: 'table', table: { rows: [['x', 'y', 'z'], ['only']], header: false } }),
      ]),
    )
    const doc = parse(svg)
    const [g1, g2] = doc.querySelectorAll('svg > g')
    const rects = [...g1.querySelectorAll('rect')]
    expect(rects.map((r) => r.getAttribute('fill'))).toEqual([
      '#ff6729',
      '#ff6729',
      '#eeeeee',
      '#eeeeee',
    ])
    expect(g1.querySelector('text')!.textContent).toBe('H<1>')
    expect(g1.querySelector('text')!.getAttribute('font-weight')).toBe('700')
    expect(g1.querySelector('path')!.getAttribute('fill')).toBe('#eeeeee')
    expect([...g2.querySelectorAll('rect')].map((r) => r.getAttribute('fill'))).toEqual([
      'none',
      'none',
      'none',
      'none',
    ])
    expect(g2.querySelector('text')!.hasAttribute('font-weight')).toBe(false)
  })

  test('images: crop placement, masks, sources, alt text, border and missing sources', () => {
    const img = (
      id: string,
      extra: Partial<NonNullable<SlideObject['image']>>,
      more: Partial<SlideObject> = {},
    ) =>
      base(id, {
        type: 'image',
        image: { item: ITEM, crop: { l: 0.5, t: 0, r: 0, b: 0 }, mask: 'none', ...extra },
        ...more,
      })
    const scene = sceneWith(
      [
        img('circle', { mask: 'circle' }, { alt: 'A "cat"' }),
        img('rounded', { mask: 'rounded' }),
        img('radius', {}, { radius: 7, stroke: { color: '#000000', width: 3 } }),
        img('square', {}),
      ],
      {},
      { src: () => 'https://img/a.png' },
    )
    const svg = sceneToSvg(scene)
    const doc = parse(svg)
    const clips = [...doc.querySelectorAll('clipPath')]
    expect(svg).toContain('<clipPath id="cl0"><ellipse cx="110" cy="70" rx="100" ry="50"/></clipPath>')
    expect(clips[0].querySelector('ellipse')).toBeTruthy()
    expect(clips[1].querySelector('rect')!.getAttribute('rx')).toBe('12')
    expect(clips[2].querySelector('rect')!.getAttribute('rx')).toBe('7')
    expect(clips[3].querySelector('rect')!.hasAttribute('rx')).toBe(false)
    const images = [...doc.querySelectorAll('image')]
    // The full image is twice as wide, shifted left by the crop.
    expect(images[0].getAttribute('x')).toBe('-190')
    expect(images[0].getAttribute('width')).toBe('400')
    expect(images[0].getAttribute('data-box')).toBe('10 20 200 100')
    expect(images[0].getAttribute('aria-label')).toBe('A "cat"')
    expect(images[1].hasAttribute('aria-label')).toBe(false)
    // A border on an image is drawn over it.
    expect(doc.querySelectorAll('svg > g')[2].querySelectorAll('rect[stroke="#000000"]')).toHaveLength(1)
    // Without a scene source, the export's resolver is used; with neither, a gray box.
    const bare = sceneWith([img('x', {})])
    expect(sceneToSvg(bare, { src: () => 'https://other/b.png' })).toContain(
      'href="https://other/b.png"',
    )
    expect(sceneToSvg(bare)).toContain('fill="#e5e5e5"')
  })

  test('lines: arrow and dot markers, dashes and no rotation transform', () => {
    const svg = sceneToSvg(
      sceneWith([
        base('l', {
          type: 'line',
          rotation: 45,
          line: { start: 'dot', end: 'arrow' },
          stroke: { color: '#ff0000', width: 4, dash: true },
        }),
        base('m', { type: 'line', line: { start: 'none', end: 'none' } }),
      ]),
    )
    expect(svg).toContain(
      '<marker id="ms0" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="3" markerHeight="3"><circle',
    )
    expect(svg).toContain(
      '<marker id="me0" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">',
    )
    expect(svg).toContain(
      '<line x1="10" y1="20" x2="210" y2="120" stroke="#ff0000" stroke-width="4" stroke-linecap="round" stroke-dasharray="12 8" marker-start="url(#ms0)" marker-end="url(#me0)"/>',
    )
    expect(svg).not.toContain('rotate(45')
    expect(svg).toContain(
      '<line x1="10" y1="20" x2="210" y2="120" stroke="#1f1f1f" stroke-width="4" stroke-linecap="round"/>',
    )
  })

  test('charts are nested SVGs positioned at the object', () => {
    const svg = sceneToSvg(
      sceneWith([
        base('c', {
          type: 'chart',
          chart: { type: 'column', title: 'Rev', labels: ['a'], series: [{ name: 's', values: [1] }] },
        }),
      ]),
    )
    expect(svg).toContain('<svg x="10" y="20" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"')
    expect(svg).toContain('>Rev</text>')
  })

  test('an animation frame hides objects that are not visible yet', () => {
    const objects = [base('a', {}), base('b', {})]
    const slide: Slide = {
      id: 's1',
      objects,
      notes: '',
      animations: [
        {
          id: 'x',
          object: 'b',
          kind: 'entrance',
          effect: 'fade',
          trigger: 'click',
          delay: 0,
          duration: 1,
        },
      ],
    }
    const scene = sceneWith(objects, slide)
    expect(
      parse(sceneToSvg(scene, { frame: frameAt(slide, 0) })).querySelectorAll('svg > g'),
    ).toHaveLength(1)
    expect(
      parse(sceneToSvg(scene, { frame: frameAt(slide, 1) })).querySelectorAll('svg > g'),
    ).toHaveLength(2)
  })
})

describe('inlineImages', () => {
  const reply = (ok: boolean, status = ok ? 200 : 500) =>
    Promise.resolve({ ok, status, blob: () => Promise.resolve(new Blob(['x'], { type: 'image/png' })) })
  const svgWith = (...images: string[]) => `<svg>${images.join('')}</svg>`

  test('data URLs are left alone and nothing is fetched', async () => {
    const fetcher = vi.fn()
    const svg = svgWith(
      '<image href="data:image/png;base64,AA" data-box="0 0 1 1"/>',
      '<image width="1"/>',
    )
    const r = await inlineImages(svg, fetcher as unknown as typeof fetch)
    expect(fetcher).not.toHaveBeenCalled()
    expect(r).toEqual({ svg, missing: [] })
  })

  test('each URL is fetched once and every use is inlined', async () => {
    const fetcher = vi.fn(() => reply(true))
    const img = '<image href="https://a/x.png?a=1&amp;b=2" data-box="0 0 10 10"/>'
    const r = await inlineImages(svgWith(img, img), fetcher as unknown as typeof fetch)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith('https://a/x.png?a=1&b=2')
    expect(r.svg.match(/href="data:image\/png;base64,/g)).toHaveLength(2)
    expect(r.missing).toEqual([])
  })

  test('long alt text is shortened in the report and in the placeholder; small frames drop the label', async () => {
    const alt = 'A'.repeat(70)
    const svg = svgWith(
      `<image href="https://a/1.png" data-box="0 0 800 600" aria-label="${alt}" clip-path="url(#cl0)"/>`,
      '<image href="https://a/2.png" data-box="0 0 40 20" aria-label="tiny"/>',
    )
    const r = await inlineImages(svg, (() => reply(false, 404)) as unknown as typeof fetch)
    expect(r.missing).toEqual([
      { label: '“' + 'A'.repeat(39) + '…”', background: false },
      { label: '“tiny”', background: false },
    ])
    const doc = parse(r.svg)
    const ph = doc.querySelectorAll('[data-missing-image]')
    expect(ph[0].getAttribute('clip-path')).toBe('url(#cl0)')
    expect(ph[0].querySelector('text')!.textContent).toBe('A'.repeat(59) + '…')
    expect(ph[1].hasAttribute('clip-path')).toBe(false)
    expect(ph[1].querySelector('text')).toBeNull()
  })

  test('a blocked background image is dropped and reported; escaped alt text is shown unescaped', async () => {
    const svg = svgWith(
      '<image href="https://bg/x.png" width="1920" height="1080"/>',
      '<image href="https://a/p.png" data-box="0 0 800 600" aria-label="&lt;Tom &amp; &quot;Jerry&quot;&#39;s&gt;"/>',
    )
    const r = await inlineImages(svg, (() =>
      Promise.reject(new TypeError('blocked'))) as unknown as typeof fetch)
    expect(r.missing).toEqual([
      { label: 'the background image', background: true },
      { label: '“<Tom & "Jerry"\'s>”', background: false },
    ])
    expect(r.svg).not.toContain('https://bg')
    expect(parse(r.svg).querySelector('[data-missing-image] text')!.textContent).toBe(
      '<Tom & "Jerry"\'s>',
    )
  })

  test('a reader failure counts as missing; a missing href is kept as is', async () => {
    class BrokenReader {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      error = new Error('read failed')
      result = null
      readAsDataURL() {
        queueMicrotask(() => this.onerror?.())
      }
    }
    vi.stubGlobal('FileReader', BrokenReader)
    const r = await inlineImages(
      svgWith('<image href="https://a/1.png" data-box="0 0 10 10"/>', '<image data-box="0 0 1 1"/>'),
      (() => reply(true)) as unknown as typeof fetch,
    )
    expect(r.missing).toEqual([{ label: 'image 1', background: false }])
    expect(r.svg).toContain('<image data-box="0 0 1 1"/>')
  })
})

describe('missingImagesNote', () => {
  test('lists up to three names, then a count', () => {
    const m = (label: string, background = false) => ({ label, background })
    expect(missingImagesNote([m('a')])).toBe(
      '1 image couldn’t be included in the PNG: a. Images from other sites are often blocked from export. Placeholders mark where they go. Download as SVG to keep them as links.',
    )
    expect(missingImagesNote([m('a'), m('b'), m('c'), m('d'), m('e')])).toContain(
      ': a, b, c and 2 more.',
    )
    expect(missingImagesNote([m('a'), m('b'), m('c')])).toContain(': a, b and c.')
    expect(missingImagesNote([])).toBeUndefined()
    // Only a background image: nothing is drawn in its place.
    expect(missingImagesNote([m('the background image', true)])).not.toContain('Placeholders')
  })
})

describe('svgToPng', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>'

  test('null where Image is unavailable or the canvas has no 2D context', async () => {
    vi.stubGlobal('Image', undefined)
    expect(await svgToPng(svg, 10, 10)).toBeNull()
    vi.unstubAllGlobals()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    expect(await svgToPng(svg, 10, 10)).toBeNull()
  })

  function fakeCanvas(loads: boolean) {
    const drawImage = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as RenderingContext)
    const blob = new Blob(['png'], { type: 'image/png' })
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((cb: BlobCallback) => cb(blob))
    const srcs: string[] = []
    class FakeImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(v: string) {
        srcs.push(v)
        queueMicrotask(() => (loads ? this.onload?.() : this.onerror?.()))
      }
    }
    vi.stubGlobal('Image', FakeImage)
    return { drawImage, toBlob, blob, srcs }
  }

  test('draws the SVG as a data URL onto a scaled canvas and returns the PNG blob', async () => {
    const c = fakeCanvas(true)
    const out = await svgToPng(svg, 100, 50, 2)
    expect(out).toBe(c.blob)
    expect(c.srcs[0]).toBe('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg))
    expect(c.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 200, 100)
    expect(c.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png')
  })

  test('an image that fails to load gives null', async () => {
    const c = fakeCanvas(false)
    expect(await svgToPng(svg, 100, 50)).toBeNull()
    expect(c.drawImage).not.toHaveBeenCalled()
  })

  test('downloadBlob is re-exported for the editor', () => {
    expect(typeof downloadBlob).toBe('function')
  })
})
