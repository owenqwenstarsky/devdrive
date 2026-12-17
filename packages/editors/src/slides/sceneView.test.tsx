// @vitest-environment jsdom
// The shared scene renderer: lines with markers and dashes, tables with header rows, images (crop
// layout, masks, outlines, load and error), charts, text runs and hints, empty placeholders, animation
// frames (hidden, exiting, playing effects) and the scaled scene box.
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import { applyOps } from '../model/ops'
import { actEnvironment, fire, mount, unmountAll } from './dom.test-utils'
import { instantiateLayout, setParagraphs, slideTarget } from './edits'
import { buildScene, type Scene, type SceneObject } from './scene'
import { Paragraphs, SceneView } from './SceneView'
import { deterministicIds } from './testkit'
import type { Frame } from './timeline'

beforeAll(() => actEnvironment())
let restoreIds: () => void
beforeEach(() => {
  restoreIds = deterministicIds()
})
afterEach(() => {
  unmountAll()
  restoreIds()
})

const base = (id: string, over: Partial<SceneObject>): SceneObject => ({
  id,
  type: 'shape',
  x: 10,
  y: 20,
  w: 100,
  h: 50,
  rotation: 0,
  opacity: 1,
  locked: false,
  alt: '',
  radius: 0,
  ...over,
})
const scene = (objects: SceneObject[], over: Partial<Scene> = {}): Scene => ({
  slide: 's1',
  width: 1920,
  height: 1080,
  background: '#ffffff',
  objects,
  fonts: { heading: 'Inter', body: 'Inter' } as Scene['fonts'],
  ...over,
})
const lineObj = (id: string, over: Partial<NonNullable<SceneObject['line']>>) =>
  base(id, {
    type: 'line',
    rotation: 30,
    line: {
      a: { x: 10, y: 20 },
      b: { x: 110, y: 70 },
      start: 'none',
      end: 'none',
      color: '#123456',
      width: 4,
      dash: false,
      ...over,
    },
  })
const objEl = (host: HTMLElement, id: string) =>
  host.querySelector<HTMLElement>(`[data-object="${id}"]`)!

describe('SceneView', () => {
  test('the scene box scales logical pixels and carries the background, label and class', () => {
    const host = mount(
      <SceneView
        scene={scene([], { backgroundImage: 'https://cdn.example.com/bg.jpg' })}
        scale={0.25}
        className="thumb"
        label="Slide 1"
      >
        <i className="child" />
      </SceneView>,
    )
    const box = host.querySelector<HTMLElement>('.sl-scene-box')!
    expect(box.className).toBe('sl-scene-box thumb')
    expect(box.getAttribute('role')).toBe('img')
    expect(box.getAttribute('aria-label')).toBe('Slide 1')
    expect([box.style.width, box.style.height]).toEqual(['480px', '270px'])
    const inner = host.querySelector<HTMLElement>('.sl-scene')!
    expect(inner.style.transform).toBe('scale(0.25)')
    expect(inner.style.backgroundImage).toContain('bg.jpg')
    expect(host.querySelector('.child')).toBeTruthy()
    unmountAll()
    const plain = mount(<SceneView scene={scene([])} scale={1} />)
    expect(plain.querySelector('.sl-scene-box')!.getAttribute('role')).toBeNull()
    expect(plain.querySelector<HTMLElement>('.sl-scene')!.style.backgroundImage).toBe('')
  })

  test('lines draw arrow and dot markers, dashes, and ignore the object rotation', () => {
    const host = mount(
      <SceneView
        scene={scene([lineObj('l1', { start: 'dot', end: 'arrow', dash: true }), lineObj('l2', {})])}
        scale={1}
      />,
    )
    const l1 = objEl(host, 'l1')
    expect(l1.style.transform).toBe('')
    expect(l1.querySelectorAll('marker')).toHaveLength(2)
    expect(l1.querySelector('marker#m-l1s circle')).toBeTruthy()
    expect(l1.querySelector('marker#m-l1e path')).toBeTruthy()
    const line = l1.querySelector('line')!
    expect(line.getAttribute('stroke-dasharray')).toBe('12 8')
    expect(line.getAttribute('marker-start')).toBe('url(#m-l1s)')
    expect(line.getAttribute('marker-end')).toBe('url(#m-l1e)')
    // Padding grows with the stroke so markers are not clipped.
    const svg = l1.querySelector<SVGElement>('svg.sl-line')!
    expect(svg.getAttribute('viewBox')).toBe('-14 -4 148 98')
    const l2 = objEl(host, 'l2').querySelector('line')!
    expect(l2.getAttribute('stroke-dasharray')).toBeNull()
    expect(l2.getAttribute('marker-start')).toBeNull()
    expect(objEl(host, 'l2').querySelectorAll('marker')).toHaveLength(0)
  })

  test('tables render a header row of column headers when the table has one', () => {
    const table = (header: boolean): SceneObject['table'] => ({
      rows: [
        ['Name', 'Score'],
        ['Ann', '3'],
      ],
      header,
      colWidths: [60, 40],
      rowHeight: 25,
      size: 18,
      font: 'Inter',
      color: '#111111',
      headerFill: '#000000',
      headerColor: '#ffffff',
      border: '#cccccc',
      fill: '#fafafa',
    })
    const host = mount(
      <SceneView
        scene={scene([
          base('t1', { type: 'table', table: table(true) }),
          base('t2', { type: 'table', table: table(false) }),
        ])}
        scale={1}
      />,
    )
    const t1 = objEl(host, 't1')
    expect([...t1.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['Name', 'Score'])
    expect(t1.querySelector('th')!.getAttribute('scope')).toBe('col')
    expect(t1.querySelector<HTMLElement>('th')!.style.fontWeight).toBe('700')
    expect(t1.querySelectorAll('td')).toHaveLength(2)
    expect(t1.querySelectorAll('col')).toHaveLength(2)
    expect(t1.querySelector<HTMLElement>('tr')!.style.height).toBe('25px')
    const t2 = objEl(host, 't2')
    expect(t2.querySelectorAll('th')).toHaveLength(0)
    expect(t2.querySelectorAll('td')).toHaveLength(4)
  })

  test('images lay out their crop, apply masks and outlines, report natural sizes and fall back when they fail', () => {
    const onImage = vi.fn()
    const img = (
      id: string,
      over: Partial<SceneObject> = {},
      mask: 'none' | 'circle' | 'rounded' = 'none',
      src?: string,
    ) =>
      base(id, {
        type: 'image',
        w: 200,
        h: 100,
        image: { item: 'item-' + id, crop: { l: 0.5, t: 0, r: 0, b: 0 }, mask, src },
        ...over,
      })
    const host = mount(
      <SceneView
        scene={scene([
          img(
            'i1',
            { alt: 'Photo', stroke: { color: '#ff0000', width: 4, dash: true } },
            'none',
            'https://x/a.png',
          ),
          img('i2', {}, 'circle', 'https://x/b.png'),
          img('i3', {}, 'rounded', 'https://x/c.png'),
          img(
            'i4',
            { radius: 8, stroke: { color: '#00ff00', width: 2, dash: false } },
            'none',
            'https://x/d.png',
          ),
          img('i5', { alt: '' }),
        ])}
        scale={1}
        hints
        onImage={onImage}
      />,
    )
    const i1 = objEl(host, 'i1')
    const pic = i1.querySelector<HTMLImageElement>('img')!
    // Half of the source is cropped from the left: the full image is twice as wide and shifted left.
    expect([pic.style.left, pic.style.width]).toEqual(['-200px', '400px'])
    expect(pic.getAttribute('alt')).toBe('Photo')
    expect(pic.draggable).toBe(false)
    expect(i1.querySelector<HTMLElement>('.sl-img')!.style.outline).toMatch(/^4px dashed /)
    expect(objEl(host, 'i2').querySelector<HTMLElement>('.sl-img')!.style.borderRadius).toBe('50%')
    expect(objEl(host, 'i3').querySelector<HTMLElement>('.sl-img')!.style.borderRadius).toBe('12px')
    const i4 = objEl(host, 'i4').querySelector<HTMLElement>('.sl-img')!
    expect(i4.style.borderRadius).toBe('8px')
    expect(i4.style.outline).toMatch(/^2px solid /)
    // An image without a source is a labelled placeholder with an editing hint.
    const missing = objEl(host, 'i5').querySelector('.sl-missing')!
    expect(missing.getAttribute('aria-label')).toBe('Missing image')
    expect(missing.textContent).toContain('Replace it in Format options')

    // Natural size is reported once loaded (only when known).
    Object.defineProperty(pic, 'naturalWidth', { value: 0, configurable: true })
    fire(pic, 'load', {})
    expect(onImage).not.toHaveBeenCalled()
    Object.defineProperty(pic, 'naturalWidth', { value: 800, configurable: true })
    Object.defineProperty(pic, 'naturalHeight', { value: 600, configurable: true })
    fire(pic, 'load', {})
    expect(onImage).toHaveBeenCalledWith('item-i1', { width: 800, height: 600 })
    // A failed load turns into the placeholder (named by its alt text).
    fire(pic, 'error', {})
    const failed = objEl(host, 'i1').querySelector('.sl-missing')!
    expect(failed.getAttribute('aria-label')).toBe('Photo')
    expect(objEl(host, 'i1').querySelector('img')).toBeNull()
  })

  test('audience surfaces show a plain missing-image label', () => {
    const host = mount(
      <SceneView
        scene={scene([
          base('i', {
            type: 'image',
            image: { item: 'x', crop: { l: 0, t: 0, r: 0, b: 0 }, mask: 'none' },
          }),
        ])}
        scale={1}
      />,
    )
    expect(host.querySelector('.sl-missing')!.textContent).toBe('Image unavailable')
  })

  test('shapes, boxed text and charts get a shape outline; opacity, shadow and rotation are styled', () => {
    const chart = {
      type: 'column' as const,
      title: 'Revenue',
      labels: ['Q1'],
      series: [{ name: 'A', values: [1] }],
      font: 'Inter',
      color: '#000000',
      muted: '#999999',
      palette: ['#ff0000'],
    }
    const host = mount(
      <SceneView
        scene={scene([
          base('s', {
            shape: 'ellipse',
            fill: '#ff0000',
            stroke: { color: '#000000', width: 2, dash: true },
            opacity: 0.5,
            rotation: 45,
            shadow: { x: 2, y: 3, blur: 8, color: '#000000' },
          }),
          base('c', { type: 'chart', chart, fill: '#eeeeee' }),
          base('c2', { type: 'chart', chart: { ...chart, title: '' } }),
          base('z', { type: 'shape', w: 0, h: 0 }),
        ])}
        scale={1}
      />,
    )
    const s = objEl(host, 's')
    expect(s.style.opacity).toBe('0.5')
    expect(s.style.transform).toBe('rotate(45deg)')
    expect(s.style.filter).toContain('2px 3px 4px')
    const path = s.querySelector('svg.sl-shape path')!
    expect(path.getAttribute('fill')).toBe('#ff0000')
    expect(path.getAttribute('stroke-dasharray')).toBe('6 4')
    const c = objEl(host, 'c')
    expect(c.querySelector('svg.sl-shape')).toBeTruthy()
    expect(c.querySelector('.sl-chart')!.getAttribute('aria-label')).toBe('Revenue')
    expect(c.querySelector('.sl-chart svg')).toBeTruthy()
    expect(objEl(host, 'c2').querySelector('svg.sl-shape')).toBeNull()
    expect(objEl(host, 'c2').querySelector('.sl-chart')!.getAttribute('aria-label')).toBe('Chart')
    expect(objEl(host, 'z').querySelector('svg.sl-shape')!.getAttribute('viewBox')).toBe('0 0 1 1')
  })

  test('text renders runs with marks and markers; the edited object hides its text; hints show for empties', () => {
    let f = blankSlides()
    const s = f.slides[0]
    const title = s.objects.find((o) => o.placeholder === 'title')!
    f = applyOps(
      f,
      setParagraphs(slideTarget(s), title.id, [
        {
          runs: [
            { text: 'Up', baseline: 'super', underline: true, strike: true },
            { text: 'Down', baseline: 'sub', italic: true, highlight: '#ffff00' },
          ],
          bullet: 'disc',
        },
        { runs: [] },
      ]),
    ).root
    const sc = buildScene(f, f.slides[0], 'edit')
    const sub = sc.objects.find((o) => o.placeholder === 'subtitle')!
    const host = mount(<SceneView scene={sc} scale={1} hideText={title.id} hints />)
    const t = objEl(host, title.id)
    expect(t.querySelector<HTMLElement>('.sl-text')!.style.visibility).toBe('hidden')
    const [up, down] = [...t.querySelectorAll<HTMLElement>('.sl-p span:not(.sl-marker)')]
    expect(up.style.verticalAlign).toBe('super')
    expect(up.style.textDecoration).toBe('underline line-through')
    expect(down.style.verticalAlign).toBe('sub')
    expect(down.style.fontStyle).toBe('italic')
    expect(t.querySelector('.sl-marker')!.textContent).toBe('•')
    // The trailing empty paragraph keeps its line with a break.
    expect(t.querySelectorAll('.sl-p')[1].querySelector('br')).toBeTruthy()
    expect(objEl(host, sub.id).querySelector('.sl-hint')!.textContent).toMatch(/Click to add/)
    unmountAll()
    // Without hints the empty placeholder is not drawn at all.
    const audience = mount(<SceneView scene={sc} scale={1} />)
    expect(audience.querySelector(`[data-object="${sub.id}"]`)).toBeNull()
  })

  test('bodiless empty placeholders show their role as a hint; empty text without a hint shows nothing', () => {
    const f = blankSlides()
    const slide = instantiateLayout(f.layouts.find((l) => l.id === 'layout-image'))
    const sc = buildScene({ ...f, slides: [slide] }, slide, 'edit')
    const host = mount(
      <SceneView
        scene={scene([base('h', { type: 'text', placeholder: 'image', empty: true })])}
        scale={1}
        hints
      />,
    )
    const el = objEl(host, 'h')
    expect(el.className).toContain('sl-empty')
    expect(el.querySelector('.sl-hint-only')!.textContent).toBe('image')
    unmountAll()
    const title = sc.objects.find((o) => o.placeholder === 'title')!
    const noHint = { ...title, text: { ...title.text!, hint: undefined } }
    const h2 = mount(<SceneView scene={scene([noHint])} scale={1} hints />)
    expect(objEl(h2, title.id).querySelector('.sl-text')!.children).toHaveLength(0)
  })

  test('valign maps to flex justification', () => {
    const f = blankSlides()
    const sc = buildScene(f, f.slides[0], 'edit')
    const title = sc.objects.find((o) => o.placeholder === 'title')!
    const objs = (['top', 'middle', 'bottom'] as const).map(
      (v, i) => ({ ...title, id: 'v' + i, text: { ...title.text!, valign: v } }) as SceneObject,
    )
    const host = mount(<SceneView scene={scene(objs)} scale={1} hints />)
    expect(
      objs.map((o) => objEl(host, o.id).querySelector<HTMLElement>('.sl-text')!.style.justifyContent),
    ).toEqual(['flex-start', 'center', 'flex-end'])
  })

  test('animation frames hide pending and finished objects and play current effects', () => {
    const ids = ['hidden', 'gone', 'exit', 'enter', 'em', 'still', 'free']
    const objects = ids.map((id) => base(id, {}))
    const frame: Frame = {
      step: 1,
      steps: 2,
      length: 500,
      objects: {
        hidden: { state: 'hidden' },
        gone: { state: 'gone' },
        exit: { state: 'exiting', effect: 'fade', start: 0, duration: 300 },
        enter: { state: 'entering', effect: 'fly', direction: 'left', start: 100, duration: 400 },
        em: { state: 'emphasis', effect: 'pulse', start: 0, duration: 0 },
        still: { state: 'visible' },
      } as Frame['objects'],
    }
    const host = mount(<SceneView scene={scene(objects)} scale={1} frame={frame} animate />)
    expect(objEl(host, 'hidden').style.visibility).toBe('hidden')
    expect(objEl(host, 'gone').style.visibility).toBe('hidden')
    expect(objEl(host, 'exit').className).toContain('sl-anim sl-out-fade')
    const enter = objEl(host, 'enter')
    expect(enter.className).toContain('sl-in-fly sl-dir-left')
    expect([enter.style.animationDelay, enter.style.animationDuration]).toEqual(['100ms', '400ms'])
    expect(objEl(host, 'em').className).toContain('sl-em-pulse')
    expect(objEl(host, 'em').style.animationDuration).toBe('1ms')
    expect(objEl(host, 'still').className).not.toContain('sl-anim')
    expect(objEl(host, 'free').style.visibility).toBe('')
    unmountAll()
    // Reduced motion: exiting objects are already gone, entering ones simply appear.
    const still = mount(<SceneView scene={scene(objects)} scale={1} frame={frame} />)
    expect(objEl(still, 'exit').style.visibility).toBe('hidden')
    expect(objEl(still, 'enter').className).not.toContain('sl-anim')
    expect(objEl(still, 'enter').style.visibility).toBe('')
  })

  test('Paragraphs scales sizes, indents and spacing except after the last paragraph', () => {
    const f = blankSlides()
    let file = f
    const title = f.slides[0].objects.find((o) => o.placeholder === 'title')!
    file = applyOps(
      f,
      setParagraphs(slideTarget(f.slides[0]), title.id, [
        {
          runs: [{ text: 'a', link: 'https://example.com' }],
          spaceAfter: 10,
          level: 1,
          bullet: 'number',
        },
        { runs: [{ text: 'b' }], spaceAfter: 10 },
      ]),
    ).root
    const paras = buildScene(file, file.slides[0], 'edit').objects.find((o) => o.id === title.id)!.text!
      .paragraphs
    const host = mount(<Paragraphs paragraphs={paras} scale={2} />)
    const ps = host.querySelectorAll<HTMLElement>('p')
    expect(ps[0].style.marginBottom).toBe('20px')
    expect(ps[1].style.marginBottom).toBe('0px')
    expect(parseFloat(ps[0].style.paddingLeft)).toBeGreaterThan(0)
    expect(host.querySelector('a')!.getAttribute('rel')).toBe('noreferrer noopener')
    act(() => {})
  })
})
