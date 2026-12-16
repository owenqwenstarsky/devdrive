// @vitest-environment jsdom
// Slides editor in a DOM: one undo step per drag, audience rendering without notes or edit controls,
// inline text parsing, and the Slides journey through the real editor, its commands and panels.
import { act, createRef, useEffect, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Item } from '../../../contracts/src/client'
import { focusInfo } from '../commands/focus'
import { CommandRegistry, RegistryContext } from '../commands/registry'
import { findShortcut } from '../commands/shortcuts'
import { blankSlides } from '../model/defaults'
import { applyOps, set } from '../model/ops'
import type { Paragraph, Slide, SlidesFile } from '../model/v2'
import type { AnchorAdapter, EditorHost } from '../session/types'
import { SlotsContext, type FindAdapter, type PanelSpec, type ShellSlots } from '../shell/slots'
import { Canvas } from './Canvas'
import { FRAGMENT_MIME } from './clipboard'
import { insertObjects, insertSlide, setParagraphs, slideTarget } from './edits'
import { SlidesEditor } from './Editor'
import { inlineImages, missingImagesNote, sceneToSvg } from './export'
import { boxOf } from './geometry'
import { domToParagraphs, InlineText, paragraphsToHtml, type InlineTextHandle } from './InlineText'
import { makeImage, makeShape } from './Insert'
import { LayoutsPanel } from './Layouts'
import { MasterRail } from './Master'
import { AudienceSurface } from './Presenter'
import { PresenterView, previewWidth } from './PresenterView'
import { audienceFrame } from './present'
import { buildScene } from './scene'
import { SceneView } from './SceneView'
import { deterministicIds, FakeResizeObserver, mockSession, type MockSession } from './testkit'

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // Images "load" immediately with a 4:3 natural size.
  class FakeImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    naturalWidth = 1600
    naturalHeight = 1200
    set src(_: string) {
      queueMicrotask(() => this.onload?.())
    }
  }
  vi.stubGlobal('Image', FakeImage)
})

let restoreIds: () => void
let roots: Root[] = []
beforeEach(() => {
  restoreIds = deterministicIds()
})
afterEach(() => {
  act(() => roots.forEach((r) => r.unmount()))
  roots = []
  document.body.innerHTML = ''
  restoreIds()
})

function mount(node: ReactNode) {
  const host = document.createElement('div')
  host.className = 'editor-root'
  host.dataset.kind = 'slides'
  host.setAttribute('data-editor-root', '')
  document.body.appendChild(host)
  const root = createRoot(host)
  roots.push(root)
  act(() => root.render(node))
  return host
}

function pointer(el: Element, type: string, x: number, y: number, extra: Record<string, unknown> = {}) {
  const Ctor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent
  act(() => {
    el.dispatchEvent(
      new Ctor(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...extra }),
    )
  })
}
function drag(el: Element, stage: Element, from: [number, number], to: [number, number], steps = 4) {
  pointer(el, 'pointerdown', ...from)
  for (let i = 1; i <= steps; i++)
    pointer(
      stage,
      'pointermove',
      from[0] + ((to[0] - from[0]) * i) / steps,
      from[1] + ((to[1] - from[1]) * i) / steps,
    )
  pointer(stage, 'pointerup', ...to)
}
function key(el: Element | Window, k: string, opts: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts }))
  })
}
/** Re-render when the mock session changes (the shell does this for real sessions). */
function useSessionVersion(session: MockSession) {
  const [, setV] = useState(0)
  useEffect(() => {
    const l = () => setV((v) => v + 1)
    session.listeners.add(l)
    return () => void session.listeners.delete(l)
  }, [session])
}

/* ───────────────────────── Canvas: one undo step per gesture ───────────────────────── */

function deckWithShape() {
  const f = blankSlides()
  const shape = { ...makeShape('rect', f.size), x: 100, y: 100, w: 200, h: 100 }
  const slide: Slide = { ...f.slides[0], layout: 'layout-blank', objects: [shape] }
  return { file: { ...f, slides: [slide] } as SlidesFile, shape }
}

function CanvasHarness({
  session,
  initial = [] as string[],
}: {
  session: MockSession
  initial?: string[]
}) {
  useSessionVersion(session)
  const [selection, setSelection] = useState<string[]>(initial)
  const slide = session.model.slides[0]
  return (
    <Canvas
      file={session.model}
      target={slideTarget(slide)}
      env={{}}
      zoom={0.5}
      selection={selection}
      onSelect={setSelection}
      editing={null}
      onEdit={() => {}}
      cropping={null}
      onCrop={() => {}}
      readOnly={session.readOnly}
      snapping={false}
      commit={(ops, label, sel) => {
        const loc = { slide: slide.id, selection: { objects: sel ?? selection } }
        session.apply({ ops, label, before: loc, after: loc })
      }}
      onTextChange={() => {}}
      onTableChange={() => {}}
      label="Slide 1"
    />
  )
}

describe('canvas gestures', () => {
  test('a drag with many pointer moves commits one transaction (one undo step)', () => {
    const { file, shape } = deckWithShape()
    const session = mockSession(file)
    const host = mount(<CanvasHarness session={session} />)
    const stage = host.querySelector('.sl-stage')!
    // Zoom 0.5: screen (100, 75) is slide (200, 150), inside the shape.
    drag(stage, stage, [100, 75], [200, 120], 12)
    expect(session.transactions).toHaveLength(1)
    expect(session.steps()).toBe(1)
    expect(session.transactions[0].label).toBe('Move')
    const moved = session.model.slides[0].objects[0]
    expect([moved.x, moved.y]).toEqual([shape.x + 200, shape.y + 90])
    session.undo()
    expect(session.model.slides[0].objects[0]).toEqual(shape)
  })

  test('resizing from a handle is one step; Escape cancels a drag without committing', () => {
    const { file, shape } = deckWithShape()
    const session = mockSession(file)
    const host = mount(<CanvasHarness session={session} initial={[shape.id]} />)
    const stage = host.querySelector('.sl-stage')!
    const se = host.querySelector('[data-handle="se"]')!
    expect(se).toBeTruthy()
    // se corner is slide (300, 200) = screen (150, 100); drag to slide (400, 260).
    drag(se, stage, [150, 100], [200, 130], 6)
    expect(session.transactions).toHaveLength(1)
    expect(session.transactions[0].label).toMatch(/Resize/)
    const o = session.model.slides[0].objects[0]
    expect([o.x, o.y, o.w, o.h]).toEqual([100, 100, 300, 160])

    pointer(stage, 'pointerdown', 120, 90)
    pointer(stage, 'pointermove', 180, 120)
    key(stage, 'Escape')
    pointer(stage, 'pointerup', 180, 120)
    expect(session.transactions).toHaveLength(1)
  })

  test('read-only canvas selects but never edits', () => {
    const { file } = deckWithShape()
    const session = mockSession(file, { readOnly: true })
    const host = mount(<CanvasHarness session={session} />)
    const stage = host.querySelector('.sl-stage')!
    drag(stage, stage, [100, 75], [200, 120])
    expect(session.transactions).toHaveLength(0)
    expect(host.querySelector('.sl-frame-locked')).toBeTruthy()
    expect(host.querySelector('[data-handle]')).toBeNull()
  })
})

/* ───────────────────────── Audience rendering ───────────────────────── */

describe('audience surface', () => {
  test('renders slide content without notes, hints, handles or editors', () => {
    let f = blankSlides()
    const s = f.slides[0]
    const title = s.objects.find((o) => o.placeholder === 'title')!
    f = applyOps(f, [
      ...setParagraphs(slideTarget(s), title.id, [{ runs: [{ text: 'Welcome' }] }]),
      set(['slides', s.id, 'notes'], 'PRIVATE NOTE'),
    ]).root
    const frame = audienceFrame(f, s.id, 0)!
    const host = mount(<AudienceSurface frame={frame} scale={0.5} reduce />)
    expect(host.textContent).toContain('Welcome')
    expect(host.textContent).not.toContain('PRIVATE NOTE')
    expect(host.textContent).not.toMatch(/Click to add/)
    expect(host.querySelector('[data-handle], [contenteditable], textarea, input, .sl-frame')).toBeNull()
    // The empty subtitle placeholder is not drawn for the audience.
    const sub = s.objects.find((o) => o.placeholder === 'subtitle')!
    expect(host.querySelector(`[data-object="${sub.id}"]`)).toBeNull()
  })

  test('the presenter laser maps the pointer through the slide, not the frame that centers it', () => {
    const f = blankSlides()
    const frame = audienceFrame(f, f.slides[0].id, 0)!
    const pointAt = vi.fn()
    const host = mount(
      <PresenterView
        current={frame}
        next={null}
        notes=""
        position={1}
        total={1}
        elapsed={0}
        slideElapsed={0}
        paused={false}
        onPause={() => {}}
        onReset={() => {}}
        controls={{
          nav: () => {},
          blank: null,
          setBlank: () => {},
          laser: true,
          setLaser: () => {},
          pointAt,
          exit: () => {},
        }}
        laserAt={null}
        ended={false}
      />,
    )
    const rect = (left: number, top: number) => () =>
      ({ left, top, right: left, bottom: top, width: 0, height: 0, x: left, y: top }) as DOMRect
    // The frame fills its column; the 720px slide sits centered inside it.
    const frameEl = host.querySelector<HTMLElement>('.sl-presenter-frame')!
    frameEl.getBoundingClientRect = rect(0, 0)
    frameEl.querySelector<HTMLElement>('.sl-scene-box')!.getBoundingClientRect = rect(40, 110)
    const scale = 720 / f.size.width
    pointer(frameEl, 'pointermove', 40 + 960 * scale, 110 + 540 * scale)
    const p = pointAt.mock.calls.at(-1)![0]
    expect(p.x).toBeCloseTo(960, 6)
    expect(p.y).toBeCloseTo(540, 6)
  })
})

/* ───────────────────────── Inline text parsing ───────────────────────── */

describe('inline text', () => {
  test('HTML round trip keeps runs, marks, links, line breaks and paragraph settings', () => {
    const paragraphs: Paragraph[] = [
      {
        runs: [
          { text: 'Bold', bold: true },
          { text: ' and ' },
          { text: 'red', color: '#ff0000', italic: true },
        ],
        align: 'center',
      },
      { runs: [{ text: 'Line one\nLine two' }], bullet: 'disc', level: 1 },
      {
        runs: [
          { text: 'Docs', link: 'https://example.com/a' },
          { text: ' tail', underline: true },
        ],
      },
      { runs: [] },
    ]
    const el = document.createElement('div')
    el.innerHTML = paragraphsToHtml(paragraphs)
    const back = domToParagraphs(el)
    expect(back).toHaveLength(4)
    expect(back[0].align).toBe('center')
    expect(back[0].runs).toEqual([
      { text: 'Bold', bold: true },
      { text: ' and ' },
      { text: 'red', color: '#ff0000', italic: true },
    ])
    expect(back[1]).toMatchObject({ bullet: 'disc', level: 1 })
    expect(back[1].runs.map((r) => r.text).join('')).toBe('Line one\nLine two')
    expect(back[2].runs[0]).toMatchObject({ text: 'Docs', link: 'https://example.com/a' })
    expect(back[2].runs[1]).toMatchObject({ text: ' tail', underline: true })
    expect(back[3].runs.filter((r) => r.text)).toEqual([])
  })

  const linkRuns = (): Paragraph[] => [
    {
      runs: [
        { text: 'web', link: 'https://example.com/a' },
        { text: ' mail', link: 'mailto:a@example.com' },
        { text: ' call', link: 'tel:+15551234' },
        { text: ' js', link: 'javascript:alert(1)' },
        { text: ' data', link: 'data:text/html,<b>x</b>' },
        { text: ' app', link: '/files/a' },
      ],
    },
  ]

  test('only http(s), mailto and tel links get an href in the editable HTML; unsafe ones keep their text', () => {
    const el = document.createElement('div')
    el.innerHTML = paragraphsToHtml(linkRuns())
    expect([...el.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'))).toEqual([
      'https://example.com/a',
      'mailto:a@example.com',
      'tel:+15551234',
    ])
    expect(el.innerHTML).not.toMatch(/href="(javascript|data|\/)/)
    expect(el.textContent).toBe('web mail call js data app')
    // Editing elsewhere in the box keeps the stored (inert) values as they were.
    expect(domToParagraphs(el)[0].runs.map((r) => r.link)).toEqual(linkRuns()[0].runs.map((r) => r.link))
  })

  test('parsing ignores unsafe hrefs that reach the editable region', () => {
    const el = document.createElement('div')
    el.innerHTML =
      '<div class="sl-p"><a href="javascript:alert(1)">bad</a> <a href=" tel:123 ">ok</a></div>'
    expect(domToParagraphs(el)[0].runs).toEqual([{ text: 'bad ' }, { text: 'ok', link: 'tel:123' }])
  })

  test('the inline link command applies only openable links', () => {
    const f = blankSlides()
    const scene = buildScene(f, f.slides[0], 'edit')
    const title = scene.objects.find((o) => o.placeholder === 'title')!
    const handle = createRef<InlineTextHandle>()
    mount(
      <InlineText
        object={title}
        paragraphs={[{ runs: [{ text: 'Hello' }] }]}
        onChange={() => {}}
        onExit={() => {}}
        handle={handle}
      />,
    )
    const execCommand = vi.fn((..._args: unknown[]) => true)
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true })
    try {
      act(() => handle.current!.exec('link', 'javascript:alert(1)'))
      act(() => handle.current!.exec('link', 'data:text/html,x'))
      expect(execCommand.mock.calls.filter((c) => c[0] === 'createLink' || c[0] === 'unlink')).toEqual(
        [],
      )
      act(() => handle.current!.exec('link', ' tel:+15551234 '))
      act(() => handle.current!.exec('link', ''))
      expect(execCommand.mock.calls.filter((c) => c[0] === 'createLink' || c[0] === 'unlink')).toEqual([
        ['createLink', false, 'tel:+15551234'],
        ['unlink', false, undefined],
      ])
    } finally {
      delete (document as Partial<Document>).execCommand
    }
  })

  test('rendered slides make the same links clickable as the editor', () => {
    let f = blankSlides()
    const s = f.slides[0]
    const title = s.objects.find((o) => o.placeholder === 'title')!
    f = applyOps(f, setParagraphs(slideTarget(s), title.id, linkRuns())).root
    const host = mount(<SceneView scene={buildScene(f, f.slides[0], 'present')} scale={0.5} />)
    expect([...host.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'))).toEqual([
      'https://example.com/a',
      'mailto:a@example.com',
      'tel:+15551234',
    ])
    expect(host.querySelectorAll('a')).toHaveLength(6)
    expect(host.textContent).toBe('web mail call js data app')
  })
})

/* ───────────────────────── Sizing from measured space ───────────────────────── */

describe('previews sized from the space they get', () => {
  let restoreRO: () => void
  beforeEach(() => {
    restoreRO = FakeResizeObserver.install()
  })
  afterEach(() => restoreRO())
  const resize = (el: Element, w: number, h: number) =>
    act(() => FakeResizeObserver.resize(el as HTMLElement, w, h))
  const widthOf = (el: Element) => parseFloat((el as HTMLElement).style.width)
  const heightOf = (el: Element) => parseFloat((el as HTMLElement).style.height)

  test('presenter previews fit a narrow presenter window and the laser follows the fitted scale', () => {
    let f = blankSlides()
    f = applyOps(f, insertSlide(f, f.slides[0].id).ops).root
    const current = audienceFrame(f, f.slides[0].id, 0)!
    const next = audienceFrame(f, f.slides[1].id, 0)!
    const pointAt = vi.fn()
    const host = mount(
      <PresenterView
        current={current}
        next={next}
        notes=""
        position={1}
        total={2}
        elapsed={0}
        slideElapsed={0}
        paused={false}
        onPause={() => {}}
        onReset={() => {}}
        controls={{
          nav: () => {},
          blank: null,
          setBlank: () => {},
          laser: true,
          setLaser: () => {},
          pointAt,
          exit: () => {},
        }}
        laserAt={null}
        ended={false}
      />,
    )
    const frameEl = host.querySelector('.sl-presenter-frame')!
    const nextEl = host.querySelector('.sl-presenter-next-frame')!
    const box = () => host.querySelectorAll<HTMLElement>('.sl-scene-box')
    // Unmeasured (no layout yet): the previous fixed sizes.
    expect(widthOf(box()[0])).toBeCloseTo(720)
    expect(widthOf(box()[1])).toBeCloseTo(300)
    // A ~480px window: ~456px for the current slide, ~170px for the next one.
    resize(frameEl, 456, 400)
    resize(nextEl, 170, 120)
    expect(widthOf(box()[0])).toBeCloseTo(456)
    expect(heightOf(box()[0])).toBeLessThanOrEqual(400)
    expect(widthOf(box()[1])).toBeCloseTo(170)
    // A wide but short frame fits by height.
    resize(frameEl, 900, 270)
    expect(widthOf(box()[0])).toBeCloseTo(480)
    expect(heightOf(box()[0])).toBeLessThanOrEqual(270)
    // The laser maps the pointer through the fitted scale.
    box()[0].getBoundingClientRect = () =>
      ({ left: 10, top: 20, right: 10, bottom: 20, width: 0, height: 0, x: 10, y: 20 }) as DOMRect
    const scale = 480 / f.size.width
    pointer(frameEl, 'pointermove', 10 + 960 * scale, 20 + 540 * scale)
    expect(pointAt.mock.calls.at(-1)![0].x).toBeCloseTo(960, 6)
    expect(pointAt.mock.calls.at(-1)![0].y).toBeCloseTo(540, 6)
  })

  test('previewWidth fits width and height and falls back until measured', () => {
    expect(previewWidth(null, 16 / 9, 720)).toBe(720)
    expect(previewWidth({ width: 0, height: 0 }, 16 / 9, 300)).toBe(300)
    expect(previewWidth({ width: 400, height: 900 }, 16 / 9, 720)).toBe(400)
    expect(previewWidth({ width: 900, height: 180 }, 16 / 9, 720)).toBe(320)
    expect(previewWidth({ width: 900, height: 180 }, 16 / 9, 300, false)).toBe(900)
  })

  test('layout thumbnails shrink to a narrow Layouts panel and layout rail instead of being cut off', () => {
    const f = blankSlides()
    const host = mount(
      <>
        <LayoutsPanel
          file={f}
          slides={[f.slides[0]]}
          env={{}}
          readOnly={false}
          commit={() => {}}
          onNewSlide={() => {}}
          onEditMaster={() => {}}
        />
        <MasterRail file={f} env={{}} active={f.layouts[0].id} onSelect={() => {}} onDone={() => {}} />
      </>,
    )
    const panel = host.querySelector('.sl-layout-list')!
    const rail = host.querySelector('.sl-master-rail')!
    const thumbs = (root: Element) => [...root.querySelectorAll<HTMLElement>('.sl-layout-thumb')]
    expect(thumbs(panel)).toHaveLength(f.layouts.length)
    // At the 220px panel minimum each of the two columns leaves about 78px for the thumbnail.
    for (const t of thumbs(panel)) resize(t, 78, 50)
    for (const t of thumbs(rail)) resize(t, 120, 70)
    for (const t of thumbs(panel)) {
      const sceneBox = t.querySelector('.sl-scene-box')!
      expect(widthOf(sceneBox)).toBeCloseTo(78)
      expect(heightOf(sceneBox)).toBeCloseTo((78 * f.size.height) / f.size.width)
      // The scaled slide is exactly as wide as its box, so nothing is clipped.
      const scene = sceneBox.querySelector<HTMLElement>('.sl-scene')!
      expect(scene.style.transform).toBe(`scale(${78 / f.size.width})`)
    }
    for (const t of thumbs(rail)) expect(widthOf(t.querySelector('.sl-scene-box')!)).toBeCloseTo(120)
    // Wide boxes keep the preferred thumbnail size.
    for (const t of thumbs(panel)) resize(t, 400, 300)
    for (const t of thumbs(rail)) resize(t, 400, 300)
    for (const t of thumbs(panel)) expect(widthOf(t.querySelector('.sl-scene-box')!)).toBeCloseTo(120)
    for (const t of thumbs(rail)) expect(widthOf(t.querySelector('.sl-scene-box')!)).toBeCloseTo(150)
  })
})

/* ───────────────────────── PNG export with images that can't be fetched ───────────────────────── */

describe('PNG export images', () => {
  const PHOTO = '00000000-0000-4000-8000-0000000000c1'
  const LOGO = '00000000-0000-4000-8000-0000000000c2'
  const BG = '00000000-0000-4000-8000-0000000000c3'
  function imageScene() {
    let f = blankSlides()
    const s = f.slides[0]
    const photo = makeImage(
      PHOTO,
      f.size,
      null,
      { x: 100, y: 100, w: 800, h: 450, rotation: 0 },
      'Team photo',
    )
    const logo = makeImage(LOGO, f.size, null, { x: 1000, y: 100, w: 400, h: 400, rotation: 0 })
    f = applyOps(f, [
      ...insertObjects(slideTarget(s), [photo, logo]),
      set(['slides', s.id, 'background'], { image: BG }),
    ]).root
    const src = (id: string) =>
      ({
        [PHOTO]: 'https://cdn.example.com/team.jpg?w=800&h=450',
        [LOGO]: 'https://other.example.org/logo.png',
        [BG]: 'https://cdn.example.com/bg.jpg',
      })[id]
    return buildScene(f, f.slides[0], 'export', { src })
  }
  // Response-like objects: jsdom's FileReader needs jsdom's Blob.
  const reply = (status: number, blob = new Blob(['png'], { type: 'image/png' })) =>
    Promise.resolve({ ok: status < 300, status, blob: () => Promise.resolve(blob) })
  const okBlob = () => reply(200)

  test('images that can’t be fetched become placeholders and are reported', async () => {
    const svg = sceneToSvg(imageScene())
    const fetched: string[] = []
    const fetcher = vi.fn((url: string) => {
      fetched.push(url)
      // The photo is blocked (CSP or CORS), the logo is fetchable, the background is a 403.
      if (url.includes('team')) return Promise.reject(new TypeError('Failed to fetch'))
      if (url.includes('bg')) return reply(403, new Blob(['denied'], { type: 'text/html' }))
      return okBlob()
    }) as unknown as typeof fetch
    const r = await inlineImages(svg, fetcher)
    // The escaped URL is fetched unescaped.
    expect(fetched).toContain('https://cdn.example.com/team.jpg?w=800&h=450')
    expect(r.svg).not.toContain('https://')
    expect(r.svg).toContain('href="data:image/png;base64,')
    // The blocked photo is a neutral box with an icon and its alt text, clipped like the image.
    const doc = new DOMParser().parseFromString(r.svg, 'image/svg+xml')
    const ph = doc.querySelectorAll('[data-missing-image]')
    expect(ph).toHaveLength(1)
    const rect = ph[0].querySelector('rect')!
    expect([
      rect.getAttribute('x'),
      rect.getAttribute('y'),
      rect.getAttribute('width'),
      rect.getAttribute('height'),
    ]).toEqual(['100', '100', '800', '450'])
    expect(ph[0].getAttribute('clip-path')).toMatch(/^url\(#cl\d+\)$/)
    expect(ph[0].textContent).toBe('Team photo')
    expect(doc.querySelectorAll('image')).toHaveLength(1)
    expect(r.missing).toEqual([
      { label: 'the background image', background: true },
      { label: '“Team photo”', background: false },
    ])
    const note = missingImagesNote(r.missing)!
    expect(note).toContain('2 images couldn’t be included in the PNG')
    expect(note).toContain('the background image and “Team photo”')
    expect(note).toContain('Placeholders mark where they go.')
  })

  test('images without alt text are named by position; nothing is reported when all load', async () => {
    const svg = sceneToSvg(imageScene())
    const r = await inlineImages(svg, (() =>
      Promise.reject(new TypeError('blocked by CSP'))) as unknown as typeof fetch)
    expect(r.missing.map((m) => m.label)).toEqual(['the background image', '“Team photo”', 'image 2'])
    expect(missingImagesNote(r.missing)).toMatch(/^3 images couldn’t be included/)
    const all = await inlineImages(svg, okBlob as unknown as typeof fetch)
    expect(all.missing).toEqual([])
    expect(missingImagesNote(all.missing)).toBeUndefined()
    expect(missingImagesNote([{ label: 'the background image', background: true }])).not.toContain(
      'Placeholders',
    )
  })
})

/* ───────────────────────── Journey ───────────────────────── */

const IMAGE_ID = '00000000-0000-4000-8000-0000000000b1'
const item = (over: Partial<Item>): Item =>
  ({
    id: '00000000-0000-4000-8000-0000000000a1',
    name: 'Pitch.slides',
    parent: null,
    kind: 'slides',
    owner: 'u1',
    level: 3,
    head: 1,
    size: 0,
    updated: '2026-12-01',
    trashed: null,
    star: false,
    tags: [],
    ...over,
  }) as Item

function setup(file: SlidesFile) {
  const session = mockSession(file)
  const registry = new CommandRegistry()
  const panels = new Map<string, PanelSpec>()
  const opened: (string | null)[] = []
  const notes: { message: string; action?: { label: string; run: () => void } }[] = []
  let find: FindAdapter | null = null
  let anchors: AnchorAdapter | null = null
  const slots: ShellSlots = {
    setStatus: () => {},
    registerPanel: (p) => {
      panels.set(p.id, p)
      return () => void panels.delete(p.id)
    },
    openPanel: (id) => void opened.push(id),
    activePanel: null,
    setFind: (a) => void (find = a),
    openFind: () => {},
    notify: (message, action) => void notes.push({ message, action }),
    pickAsset: async () => ({ id: IMAGE_ID, name: 'Harbour.jpg', head: 1, kind: 'file' }),
  }
  const host = {
    item: item({}),
    state: { items: [item({ id: IMAGE_ID, name: 'Harbour.jpg', kind: 'file' })] },
    go: () => {},
    run: async () => {},
    refresh: async () => {},
    share: () => {},
  } as unknown as EditorHost
  function App() {
    useSessionVersion(session)
    return (
      <RegistryContext.Provider value={registry}>
        <SlotsContext.Provider value={slots}>
          <SlidesEditor host={host} session={session} setAnchors={(a) => void (anchors = a)} />
        </SlotsContext.Provider>
      </RegistryContext.Provider>
    )
  }
  const el = mount(<App />)
  const run = async (id: string, arg?: string) => {
    let ok = false
    await act(async () => {
      ok = await registry.run(id, arg)
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    return ok
  }
  const stage = () => el.querySelector<HTMLElement>('.sl-stage')!
  return {
    session,
    registry,
    panels,
    opened,
    notes,
    el,
    run,
    stage,
    find: () => find,
    anchors: () => anchors,
  }
}

function paste(target: Element, data: Record<string, string>) {
  const e = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(e, 'clipboardData', {
    value: { getData: (t: string) => data[t] ?? '', setData: () => {}, items: [] },
  })
  act(() => void target.dispatchEvent(e))
}

function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('slides journey', () => {
  test('theme, six slides, paste a chart, crop a photo, align, duplicate and reorder, notes, present from 3 and exit', async () => {
    const j = setup(blankSlides())
    const { session } = j
    // Theme from the Theme panel.
    expect(await j.run('slide.theme')).toBe(true)
    expect(j.opened).toContain('theme')
    const panelHost = mount(<>{j.panels.get('theme')!.render()}</>)
    const midnight = [...panelHost.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Midnight'),
    )!
    act(() => midnight.click())
    expect(session.model.theme.name).toBe('Midnight')

    // Six slides.
    for (let i = 0; i < 5; i++) await j.run('insert.slide')
    expect(session.model.slides).toHaveLength(6)
    expect(j.stage().getAttribute('aria-label')).toMatch(/^Slide 6 of 6/)
    expect(session.model.slides[1].layout).toBe('layout-title-body')

    // Paste a chart copied from Sheets onto slide 6.
    act(() => j.stage().focus())
    const chart = {
      v: 1,
      source: { item: 'sheet-1', kind: 'sheet', name: 'Budget' },
      chart: {
        spec: { type: 'column', title: 'Revenue', colors: [] },
        data: { labels: ['Q1', 'Q2'], series: [{ name: 'Revenue', values: [10, 14] }] },
      },
    }
    paste(j.stage(), { [FRAGMENT_MIME]: JSON.stringify(chart) })
    const slide6 = () => session.model.slides[5]
    const chartObj = slide6().objects.find((o) => o.type === 'chart')
    expect(chartObj?.chart?.labels).toEqual(['Q1', 'Q2'])
    expect(j.notes.some((n) => /chart snapshot/i.test(n.message))).toBe(true)

    // Insert a photo from Drive and crop it from the right edge on the stage.
    await j.run('insert.image')
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    const photo = slide6().objects.find((o) => o.type === 'image')!
    expect(photo.image!.item).toBe(IMAGE_ID)
    expect(photo.w / photo.h).toBeCloseTo(4 / 3, 2)
    await j.run('format.crop')
    const bar = j.el.querySelector('[data-handle="crop-r"]')!
    expect(bar).toBeTruthy()
    const right = ((photo.x + photo.w) / 1) * 0.5,
      mid = (photo.y + photo.h / 2) * 0.5
    drag(bar, j.stage(), [right, mid], [right - 50, mid])
    const cropped = slide6().objects.find((o) => o.id === photo.id)!
    expect(cropped.image!.crop.r).toBeGreaterThan(0)
    expect(cropped.w).toBeCloseTo(photo.w - 100, 0)
    key(j.stage(), 'Escape')

    // Align three objects (chart, photo and a new shape) by their tops: one undo step.
    await j.run('insert.shape.rect')
    await j.run('object.selectAll')
    const before = j.session.steps()
    await j.run('arrange.align.top')
    expect(j.session.steps()).toBe(before + 1)
    const scene6 = buildScene(session.model, slide6(), 'edit')
    const tops = scene6.objects.filter((o) => !o.empty).map((o) => Math.round(o.y))
    expect(tops).toHaveLength(3)
    expect(new Set(tops).size).toBe(1)
    // Undo returns to the slide and selection (the shell announces the location).
    let loc: ReturnType<typeof session.undo>
    act(() => {
      loc = session.undo()
      // What the shell does after undo (LOCATION_EVENT on the editor root).
      j.el.dispatchEvent(new CustomEvent('editor:location', { detail: loc }))
    })
    expect(loc!).toMatchObject({ slide: slide6().id })
    expect(j.stage().getAttribute('aria-label')).toMatch(/^Slide 6 of 6/)
    act(() => void session.redo())

    // Duplicate slide 6 and move the copy up: identities are preserved, the copy has fresh IDs.
    const original = slide6()
    await j.run('slide.duplicate')
    expect(session.model.slides).toHaveLength(7)
    const copy = session.model.slides[6]
    expect(copy.id).not.toBe(original.id)
    expect(copy.objects.map((o) => boxOf(o))).toEqual(original.objects.map((o) => boxOf(o)))
    expect(copy.objects.some((o) => original.objects.some((x) => x.id === o.id))).toBe(false)
    await j.run('slide.moveUp')
    expect(session.model.slides[5].id).toBe(copy.id)
    expect(session.model.slides[6]).toEqual(original)

    // Go to slide 3 and edit its notes: typing is one undo step.
    await j.run('slide.previous')
    await j.run('slide.previous')
    await j.run('slide.previous')
    expect(j.stage().getAttribute('aria-label')).toMatch(/^Slide 3 of 7/)
    const steps = session.steps()
    const notes = j.el.querySelector<HTMLTextAreaElement>('.sl-notes-text')!
    typeInto(notes, 'Remember')
    typeInto(notes, 'Remember the demo')
    expect(session.model.slides[2].notes).toBe('Remember the demo')
    expect(session.steps()).toBe(steps + 1)

    // Present from slide 3, advance once, and exit: notes stay private, editing resumes on slide 3.
    await j.run('slide.present')
    const present = document.querySelector('.sl-present')!
    expect(present).toBeTruthy()
    expect(present.querySelector('.sl-audience')!.getAttribute('aria-label')).toBe('Slide 3')
    expect(present.textContent).not.toContain('Remember the demo')
    key(window, 'ArrowRight')
    expect(document.querySelector('.sl-audience')!.getAttribute('aria-label')).toBe('Slide 4')
    key(window, 'Escape')
    expect(document.querySelector('.sl-present')).toBeNull()
    expect(j.stage().getAttribute('aria-label')).toMatch(/^Slide 3 of 7/)
    expect(
      j.notes.some(
        (n) => n.message.includes('You stopped on slide 4') && n.action?.label === 'Go to slide 4',
      ),
    ).toBe(true)

    // Stage, thumbnail, audience and print geometry agree for the aligned slide.
    const s7 = session.model.slides[6]
    const boxes = (mode: 'edit' | 'thumbnail' | 'present' | 'export') =>
      buildScene(session.model, s7, mode)
        .objects.filter((o) => !o.empty)
        .map((o) => [o.id, boxOf(o)])
    expect(boxes('thumbnail')).toEqual(boxes('edit'))
    expect(boxes('present')).toEqual(boxes('edit'))
    expect(boxes('export')).toEqual(boxes('edit'))
    const audience = audienceFrame(session.model, s7.id, 0)!
    expect(JSON.stringify(audience)).not.toContain('Remember the demo')

    // Print handouts: pages render from the same scenes.
    const print = vi.fn()
    vi.stubGlobal('print', print)
    await j.run('file.print')
    const form = document.querySelector<HTMLFormElement>('.sl-dialog form')
    expect(form).toBeTruthy()
    act(() => void form!.requestSubmit())
    const printed = document.querySelector('.sl-print-root')!
    expect(printed.querySelectorAll('.sl-print-slide').length).toBe(7)
    const shape = s7.objects.find((o) => o.type === 'shape')!
    const el = printed.querySelector<HTMLElement>(`[data-object="${shape.id}"]`)!
    expect([parseFloat(el.style.left), parseFloat(el.style.top), parseFloat(el.style.width)]).toEqual([
      shape.x,
      shape.y,
      shape.w,
    ])
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350))
    })
    expect(print).toHaveBeenCalled()
  })

  test('the filmstrip lists every slide and avoids the global <nav> styles', async () => {
    const j = setup(blankSlides())
    await j.run('insert.slide')
    const strip = j.el.querySelector('.sl-filmstrip')!
    // The app styles every <nav> as a centered row, which collapses the thumbnail list to zero
    // width in a browser. Keep the landmark through the role instead of the element.
    expect(strip.tagName).not.toBe('NAV')
    expect(strip.getAttribute('role')).toBe('navigation')
    expect(strip.getAttribute('aria-label')).toBe('Slides')
    expect(j.el.querySelectorAll('.sl-film-item')).toHaveLength(2)
    expect(j.el.querySelectorAll('.sl-film-thumb .sl-scene-box')).toHaveLength(2)
  })

  test('a transition preview leaves the stage when it ends and does not replay on other slides', async () => {
    let f = blankSlides()
    f = applyOps(f, insertSlide(f, f.slides[0].id).ops).root
    f = applyOps(f, [
      set(['slides', f.slides[0].id, 'transition'], { type: 'push', duration: 400 }),
      set(['slides', f.slides[1].id, 'transition'], { type: 'fade', duration: 400 }),
    ]).root
    const j = setup(f)
    const wrap = () => j.el.querySelector<HTMLElement>('.sl-stage-wrap')!
    expect(wrap().className).not.toMatch(/sl-tr/)
    const panel = mount(<>{j.panels.get('motion')!.render()}</>)
    const preview = [...panel.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Preview'),
    )!
    act(() => preview.click())
    expect(wrap().classList).toContain('sl-tr-push')
    // An animation ending inside the stage (an object's effect) is not the preview ending.
    act(() => {
      j.stage().dispatchEvent(new Event('animationend', { bubbles: true }))
    })
    expect(wrap().classList).toContain('sl-tr-push')
    act(() => {
      for (const type of ['animationend', 'webkitAnimationEnd'])
        wrap().dispatchEvent(new Event(type, { bubbles: true }))
    })
    // The editor's reveal keeps a clip-path at its end that cuts off handles above the slide.
    expect(wrap().className).not.toMatch(/sl-tr/)
    expect(await j.run('slide.next')).toBe(true)
    expect(wrap().className).not.toMatch(/sl-tr/)
  })

  test('read-only viewers can present and navigate but not edit', async () => {
    let f = blankSlides()
    f = applyOps(f, insertSlide(f, f.slides[0].id).ops).root
    f = applyOps(f, insertObjects(slideTarget(f.slides[1]), [makeShape('rect', f.size)])).root
    const j = setup(f)
    j.session.readOnly = true
    j.registry.can = (r) => r !== 'edit'
    expect(await j.run('insert.slide')).toBe(false)
    expect(await j.run('slide.next')).toBe(true)
    expect(j.stage().getAttribute('aria-label')).toMatch(/^Slide 2 of 2/)
    expect(await j.run('slide.present')).toBe(true)
    expect(document.querySelector('.sl-present')).toBeTruthy()
    key(window, 'Escape')
    expect(j.session.transactions).toHaveLength(0)
  })

  test('text fields in panels and notes never trigger slide shortcuts; thumbnails do', async () => {
    const j = setup(blankSlides())
    await j.run('insert.slide')
    // A text field in a side panel (the shell marks panels data-scope="panel").
    const panel = document.createElement('div')
    panel.setAttribute('data-scope', 'panel')
    const input = document.createElement('input')
    panel.appendChild(input)
    j.el.appendChild(panel)
    const notes = j.el.querySelector('.sl-notes-text')!
    const ev = (k: string, ctrl = false, shift = false) =>
      new KeyboardEvent('keydown', {
        key: k,
        ctrlKey: ctrl,
        shiftKey: shift,
        bubbles: true,
        cancelable: true,
      })
    const keys = [
      ev('Backspace'),
      ev('Delete'),
      ev('d', true),
      ev('ArrowUp', true),
      ev('ArrowDown', true, true),
    ]
    for (const e of keys) {
      expect(findShortcut(j.registry.all(), e, focusInfo(input))).toBeNull()
      expect(findShortcut(j.registry.all(), e, focusInfo(notes))).toBeNull()
    }
    // Positive control: the same chord duplicates objects on the slide canvas.
    expect(findShortcut(j.registry.all(), ev('d', true), focusInfo(j.stage()))?.command.id).toBe(
      'object.duplicate',
    )
    // On the active thumbnail, Delete removes the slide as one undo step.
    const thumb = j.el.querySelector('.sl-film-item.is-active')!
    key(thumb, 'Delete')
    expect(j.session.model.slides).toHaveLength(1)
    expect(j.session.steps()).toBe(2)
  })

  test('find and replace runs through the shell adapter as one undo step', async () => {
    let f = blankSlides()
    const s = f.slides[0]
    const title = s.objects.find((o) => o.placeholder === 'title')!
    f = applyOps(
      f,
      setParagraphs(slideTarget(s), title.id, [{ runs: [{ text: 'Plan for Q1 and Q1 review' }] }]),
    ).root
    const j = setup(f)
    const find = j.find()!
    expect(find).toBeTruthy()
    let n = 0
    act(() => void (n = find.search('Q1', { caseSensitive: true, wholeWord: true })))
    expect(n).toBe(2)
    let replaced = 0
    act(() => void (replaced = find.replaceAll!('Q2')))
    expect(replaced).toBe(2)
    expect(j.session.steps()).toBe(1)
    const text = j.session.model.slides[0].objects
      .find((o) => o.id === title.id)!
      .text!.paragraphs[0].runs.map((r) => r.text)
      .join('')
    expect(text).toBe('Plan for Q2 and Q2 review')
  })

  test('comment anchors capture the selection and reveal it', async () => {
    const j = setup(blankSlides())
    await j.run('insert.slide')
    await j.run('insert.textBox')
    const s2 = j.session.model.slides[1]
    const box = s2.objects[s2.objects.length - 1]
    key(j.stage(), 'Escape')
    const a = j.anchors()!
    const target = a.capture()
    expect(target).toMatchObject({ kind: 'slides', slide: s2.id })
    await j.run('slide.previous')
    expect(j.stage().getAttribute('aria-label')).toMatch(/^Slide 1 of 2/)
    act(() => a.reveal({ v: 1, kind: 'slides', slide: s2.id, object: box.id }))
    expect(j.stage().getAttribute('aria-label')).toMatch(/^Slide 2 of 2/)
    act(() =>
      a.highlight?.([
        { id: 't1', target: { v: 1, kind: 'slides', slide: s2.id, object: box.id }, active: true },
      ]),
    )
    expect(j.el.querySelector('.sl-badge.is-active')).toBeTruthy()
  })
})
