// @vitest-environment jsdom
// Downloading a slide as PNG or SVG and printing from the SlidesEditor: file names, the SVG fallback
// when PNG rendering is unavailable, notes about images left out, and the check for text that doesn't
// fit before downloading or printing. The browser download and rasterizing are faked.
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import { applyOps, set } from '../model/ops'
import type { SlideObject } from '../model/v2'
import {
  actEnvironment,
  buttonNamed,
  click,
  fire,
  setupEditor,
  stubImages,
  unmountAll,
} from './dom.test-utils'
import { deckWith, runNow, stageLabel, textBox } from './editor.test-utils'
import { deterministicIds } from './testkit'

const fx = vi.hoisted(() => ({
  downloadBlob: vi.fn(),
  svgToPng: vi.fn(async (): Promise<Blob | null> => new Blob(['png'], { type: 'image/png' })),
  inlineImages: vi.fn(async (svg: string) => ({
    svg,
    missing: [] as { label: string; background: boolean }[],
  })),
}))
vi.mock('./export', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./export')>()),
  downloadBlob: fx.downloadBlob,
  svgToPng: fx.svgToPng,
  inlineImages: fx.inlineImages,
}))

beforeAll(() => {
  actEnvironment()
  stubImages()
})
let restoreIds: () => void
beforeEach(() => {
  restoreIds = deterministicIds()
  fx.downloadBlob.mockClear()
  fx.svgToPng.mockClear()
  fx.inlineImages.mockClear()
})
afterEach(() => {
  unmountAll()
  restoreIds()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  stubImages()
})

function overflowing(): SlideObject {
  const t = textBox('word '.repeat(60).trim(), { y: 100, h: 60 })
  return { ...t, text: { ...t.text!, autoHeight: false } }
}
const downloaded = () => fx.downloadBlob.mock.calls.map((c) => [(c[0] as Blob).type, c[1]])

describe('download a slide', () => {
  test('SVG downloads directly, named after the file and slide', async () => {
    const j = setupEditor(deckWith([], 2))
    await j.run('slide.next')
    await j.run('file.exportSvg')
    expect(downloaded()).toEqual([['image/svg+xml', 'Pitch - slide 2.svg']])
    expect(fx.svgToPng).not.toHaveBeenCalled()
  })

  test('PNG inlines images first and reports the ones left out', async () => {
    fx.inlineImages.mockImplementationOnce(async (svg: string) => ({
      svg,
      missing: [{ label: '“Team photo”', background: false }],
    }))
    const j = setupEditor(blankSlides(), { host: { item: { name: '', id: 'x', head: 1 } as never } })
    await j.run('file.exportPng')
    expect(fx.inlineImages).toHaveBeenCalledTimes(1)
    expect(fx.svgToPng).toHaveBeenCalledWith(expect.any(String), 1920, 1080, 1)
    // Without a file name the download falls back to "slides".
    expect(downloaded()).toEqual([['image/png', 'slides - slide 1.png']])
    expect(j.notes.at(-1)!.message).toMatch(/couldn’t be included in the PNG/)
  })

  test('PNG with every image included adds no note', async () => {
    const j = setupEditor(blankSlides())
    await j.run('file.exportPng')
    expect(downloaded()).toEqual([['image/png', 'Pitch - slide 1.png']])
    expect(j.notes).toEqual([])
  })

  test('without PNG rendering the slide downloads as SVG with a note', async () => {
    fx.svgToPng.mockResolvedValueOnce(null)
    const j = setupEditor(blankSlides())
    await j.run('file.exportPng')
    expect(downloaded()).toEqual([['image/svg+xml', 'Pitch - slide 1.svg']])
    expect(j.notes.at(-1)!.message).toBe(
      'PNG export isn’t available here, so the slide was downloaded as SVG.',
    )
  })

  test('text that doesn’t fit on the slide asks first: Review goes to it, Download anyway continues', async () => {
    const over = overflowing()
    const f = deckWith([over], 2)
    const j = setupEditor(f)
    await j.run('file.exportSvg')
    const dialog = () => document.querySelector('.sl-dialog')
    expect(dialog()!.getAttribute('aria-label')).toBe('Some text doesn’t fit')
    expect(dialog()!.querySelectorAll('.sl-issues li')).toHaveLength(1)
    expect(fx.downloadBlob).not.toHaveBeenCalled()
    click(buttonNamed(dialog()!, 'Review'))
    expect(dialog()).toBeNull()
    expect(j.anchors()!.capture()).toMatchObject({ object: over.id })
    await j.run('file.exportSvg')
    click(dialog()!.querySelector('.sl-dialog-close'))
    expect(dialog()).toBeNull()
    expect(fx.downloadBlob).not.toHaveBeenCalled()
    await j.run('file.exportSvg')
    click(buttonNamed(dialog()!, 'Download anyway'))
    expect(dialog()).toBeNull()
    expect(downloaded()).toEqual([['image/svg+xml', 'Pitch - slide 1.svg']])
    // Overflow on another slide does not block this slide's download.
    await j.run('slide.next')
    await j.run('file.exportSvg')
    expect(dialog()).toBeNull()
    expect(fx.downloadBlob).toHaveBeenCalledTimes(2)
  })
})

describe('print', () => {
  test('overflow anywhere asks before printing; printing renders pages and finishes after the print dialog', () => {
    vi.useFakeTimers()
    const print = vi.fn()
    vi.stubGlobal('print', print)
    let f = deckWith([], 2)
    f = applyOps(f, [set(['slides', f.slides[1].id, 'objects'], [overflowing()])]).root
    const j = setupEditor(f)
    runNow(j, 'file.print')
    const dialog = () => document.querySelector('.sl-dialog')
    expect(dialog()!.getAttribute('aria-label')).toBe('Some text doesn’t fit')
    click(buttonNamed(dialog()!, 'Print anyway'))
    const form = document.querySelector<HTMLFormElement>('.sl-dialog form')!
    act(() => form.requestSubmit())
    expect(document.querySelectorAll('.sl-print-slide')).toHaveLength(2)
    act(() => void vi.advanceTimersByTime(300))
    expect(print).toHaveBeenCalledTimes(1)
    fire(window, 'afterprint', {})
    expect(document.querySelector('.sl-print-root')).toBeNull()
    // Review from the print check goes to the slide with the problem.
    runNow(j, 'file.print')
    click(buttonNamed(dialog()!, 'Review'))
    expect(stageLabel(j)).toMatch(/^Slide 2 of 2/)
  })

  test('closing the print dialog prints nothing', () => {
    const j = setupEditor(blankSlides())
    runNow(j, 'file.print')
    const dialog = document.querySelector('.sl-dialog')!
    click(dialog.querySelector('.sl-dialog-close'))
    expect(document.querySelector('.sl-dialog')).toBeNull()
    expect(document.querySelector('.sl-print-root')).toBeNull()
  })
})
