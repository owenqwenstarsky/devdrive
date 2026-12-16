// @vitest-environment jsdom
// Presenting when full screen is refused or unsupported (desktop permission handler, iframes,
// browsers without the API), leaving full screen with the browser's Escape, and slide links.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { blankSlides } from '../model/defaults'
import { applyOps } from '../model/ops'
import type { SlidesFile } from '../model/v2'
import { insertSlide } from './edits'
import { enterFullscreen, leaveFullscreen, Presentation, type PresentResult } from './Presenter'
import { openableLink } from './SceneView'
import { deterministicIds } from './testkit'

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
let restoreIds: () => void
let root: Root | null = null
let unhandled: ReturnType<typeof vi.fn<(reason: unknown) => void>>
beforeEach(() => {
  restoreIds = deterministicIds()
  unhandled = vi.fn<(reason: unknown) => void>()
  process.on('unhandledRejection', unhandled)
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  restoreIds()
  process.off('unhandledRejection', unhandled)
  vi.restoreAllMocks()
  delete (HTMLElement.prototype as Partial<HTMLElement>).requestFullscreen
  delete (document as Partial<Document>).exitFullscreen
  Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
})

function deck(): SlidesFile {
  let f = blankSlides()
  f = applyOps(f, insertSlide(f, f.slides[0].id).ops).root
  return applyOps(f, insertSlide(f, f.slides[1].id).ops).root
}
const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
function present(file: SlidesFile, onExit = vi.fn<(r: PresentResult) => void>()) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  act(() =>
    root!.render(
      <Presentation file={file} env={{}} title="Deck" onExit={onExit} openWindow={() => null} />,
    ),
  )
  // The presentation may render through a portal, so look at the whole document.
  return { el: document.body, onExit }
}
const buttonNamed = (el: HTMLElement, name: string) =>
  Array.from(el.querySelectorAll('button')).find(
    (b) => b.getAttribute('aria-label') === name || b.textContent?.includes(name),
  )

describe('full screen', () => {
  test('presenting continues in the window when full screen is refused', async () => {
    const request = vi.fn(() => Promise.reject(new TypeError('Permissions check failed')))
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
      value: request,
      configurable: true,
    })
    const { el, onExit } = present(deck())
    await settle()
    expect(request).toHaveBeenCalledOnce()
    expect(el.querySelector('.sl-audience')).not.toBeNull()
    expect(el.textContent).toContain('1 / 3')
    // A full-screen button offers to try again from a click.
    expect(buttonNamed(el, 'Full screen')).toBeDefined()
    act(() => buttonNamed(el, 'Next slide')!.click())
    expect(el.textContent).toContain('2 / 3')
    act(() => buttonNamed(el, 'Full screen')!.click())
    await settle()
    expect(request).toHaveBeenCalledTimes(2)
    expect(onExit).not.toHaveBeenCalled()
    expect(unhandled).not.toHaveBeenCalled()
  })

  test('presenting works where the full screen API is missing', async () => {
    const { el } = present(deck())
    await settle()
    expect(el.querySelector('.sl-audience')).not.toBeNull()
    expect(buttonNamed(el, 'Full screen')).toBeDefined()
    expect(unhandled).not.toHaveBeenCalled()
  })

  test('leaving full screen with the browser ends on the current slide', async () => {
    let fullscreen: Element | null = null
    Object.defineProperty(document, 'fullscreenElement', {
      get: () => fullscreen,
      configurable: true,
    })
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
      value(this: HTMLElement) {
        fullscreen = this
        return Promise.resolve()
      },
      configurable: true,
    })
    const file = deck()
    const { el, onExit } = present(file)
    await settle()
    expect(buttonNamed(el, 'Full screen')).toBeUndefined()
    act(() => buttonNamed(el, 'Next slide')!.click())
    act(() => buttonNamed(el, 'Next slide')!.click())
    expect(el.textContent).toContain('3 / 3')
    // Escape in full screen is handled by the browser: the page only sees fullscreenchange.
    fullscreen = null
    act(() => void document.dispatchEvent(new Event('fullscreenchange')))
    expect(onExit).toHaveBeenCalledOnce()
    expect(onExit.mock.calls[0][0].slide).toBe(file.slides[2].id)
  })

  test('helpers never reject or throw', async () => {
    const el = document.createElement('div')
    expect(await enterFullscreen(el)).toBe(false)
    Object.defineProperty(el, 'requestFullscreen', {
      value: () => {
        throw new Error('not allowed')
      },
    })
    expect(await enterFullscreen(el)).toBe(false)
    Object.defineProperty(document, 'fullscreenElement', { value: el, configurable: true })
    Object.defineProperty(document, 'exitFullscreen', {
      value: () => Promise.reject(new TypeError('Not in full screen')),
      configurable: true,
    })
    expect(() => leaveFullscreen()).not.toThrow()
    await settle()
    expect(unhandled).not.toHaveBeenCalled()
  })
})

test('slide links open only http(s) and mailto destinations', () => {
  expect(openableLink('https://example.com/a')).toBe('https://example.com/a')
  expect(openableLink(' mailto:a@example.com ')).toBe('mailto:a@example.com')
  expect(openableLink('javascript:alert(1)')).toBeUndefined()
  expect(openableLink('data:text/html,<p>x</p>')).toBeUndefined()
  expect(openableLink('file:///etc/passwd')).toBeUndefined()
  expect(openableLink('/files/a')).toBeUndefined()
  expect(openableLink(undefined)).toBeUndefined()
})
