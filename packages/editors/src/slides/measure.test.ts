// @vitest-environment jsdom
// useClientSize: measures the element's client box, follows resizes through the element's own
// window's ResizeObserver (or the global one), and falls back to window resize events without one.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { useClientSize, type ClientSize } from './measure'
import { FakeResizeObserver } from './testkit'

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

let root: Root | null = null
let restore: (() => void) | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  restore?.()
  restore = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

function mount(doc: Document = document) {
  const sizes: (ClientSize | null)[] = []
  function Probe() {
    const [ref, size] = useClientSize<HTMLDivElement>()
    sizes.push(size)
    return createElement('div', { ref, className: 'probe' })
  }
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(createElement(Probe)))
  return { el: host.querySelector<HTMLElement>('.probe')!, sizes }
}
const setClient = (el: HTMLElement, w: number, h: number) => {
  Object.defineProperty(el, 'clientWidth', { value: w, configurable: true })
  Object.defineProperty(el, 'clientHeight', { value: h, configurable: true })
}

describe('useClientSize', () => {
  test('measures on mount and follows ResizeObserver callbacks; an unchanged size keeps its object', () => {
    restore = FakeResizeObserver.install()
    const { el, sizes } = mount()
    expect(sizes.at(-1)).toEqual({ width: 0, height: 0 })
    act(() => FakeResizeObserver.resize(el, 300, 200))
    const measured = sizes.at(-1)
    expect(measured).toEqual({ width: 300, height: 200 })
    // The same size keeps the same object, so dependents don't recompute.
    act(() => FakeResizeObserver.resize(el, 300, 200))
    expect(sizes.at(-1)).toBe(measured)
    act(() => FakeResizeObserver.resize(el, 300, 201))
    expect(sizes.at(-1)).toEqual({ width: 300, height: 201 })
    // Unmounting disconnects the observer.
    act(() => root!.unmount())
    root = null
    expect(FakeResizeObserver.live.size).toBe(0)
  })

  test('elements in a window-less document use the global ResizeObserver', () => {
    restore = FakeResizeObserver.install()
    const doc = document.implementation.createHTMLDocument('detached')
    expect(doc.defaultView).toBeNull()
    const { el, sizes } = mount(doc)
    act(() => FakeResizeObserver.resize(el, 50, 40))
    expect(sizes.at(-1)).toEqual({ width: 50, height: 40 })
  })

  test('a window-less document without ResizeObserver measures once', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    const doc = document.implementation.createHTMLDocument('detached')
    const { sizes } = mount(doc)
    expect(sizes.at(-1)).toEqual({ width: 0, height: 0 })
    act(() => root!.unmount())
    root = null
  })

  test('without ResizeObserver, window resize events re-measure until unmount', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    const remove = vi.spyOn(window, 'removeEventListener')
    const { el, sizes } = mount()
    setClient(el, 120, 80)
    act(() => void window.dispatchEvent(new Event('resize')))
    expect(sizes.at(-1)).toEqual({ width: 120, height: 80 })
    act(() => root!.unmount())
    root = null
    expect(remove).toHaveBeenCalledWith('resize', expect.any(Function))
  })
})
