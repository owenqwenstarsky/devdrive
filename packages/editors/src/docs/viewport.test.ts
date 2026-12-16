// @vitest-environment jsdom
// Placement helpers for the fixed Docs popovers and in-app link activation.
import { describe, expect, it, vi } from 'vitest'
import { activateLink, appPath } from './LinkPopover'
import { anchorVisible, areaOf, clampTop, EDGE } from './viewport'

const area = { top: 120, bottom: 700, left: 0, right: 1000 }
const box = (top: number, bottom: number, left = 100, right = 200) => ({ top, bottom, left, right })

describe('popover placement', () => {
  it('treats an anchor as visible only while it overlaps the scroll area', () => {
    expect(anchorVisible(box(300, 320), area)).toBe(true)
    expect(anchorVisible(box(110, 130), area)).toBe(true) // partly visible at the top
    expect(anchorVisible(box(60, 118), area)).toBe(false) // scrolled up under the toolbar
    expect(anchorVisible(box(700, 720), area)).toBe(false) // scrolled below the end
    expect(anchorVisible(box(300, 320, -80, -10), area)).toBe(false) // scrolled sideways
    // Unknown area (no scroll container or no layout): never hidden.
    expect(anchorVisible(box(-500, -480), null)).toBe(true)
  })

  it('clamps a popover inside the scroll area, never over the toolbar above it', () => {
    expect(clampTop(80, area)).toBe(area.top + EDGE)
    expect(clampTop(300, area)).toBe(300)
    expect(clampTop(690, area, 40)).toBe(area.bottom - 40 - EDGE)
    expect(clampTop(-20, null)).toBe(-20)
  })

  it('reads the area from the scroll container, or null without layout', () => {
    const el = document.createElement('div')
    expect(areaOf(null)).toBeNull()
    expect(areaOf(el)).toBeNull() // no layout: zero rectangle
    el.getBoundingClientRect = () => new DOMRect(10, 120, 800, 580)
    expect(areaOf(el)).toEqual({ top: 120, bottom: 700, left: 10, right: 810 })
  })
})

describe('link activation', () => {
  const origin = 'https://drive.example.com'

  it('maps internal links to in-app paths', () => {
    expect(appPath('/files/abc', origin)).toBe('/files/abc')
    expect(appPath('https://drive.example.com/docs/1?x=2#h', origin)).toBe('/docs/1?x=2#h')
    expect(appPath('https://example.org/docs/1', origin)).toBeNull()
    expect(appPath('//evil.example/x', origin)).toBeNull()
    expect(appPath('#heading', origin)).toBeNull()
    expect(appPath('devdrive:item/1', origin)).toBeNull() // not an item ID
    expect(appPath('devdrive:3f2a9c1e-0b7d-4e5a-9c1f-2d3e4f5a6b7c', origin)).toBe(
      '/files/3f2a9c1e-0b7d-4e5a-9c1f-2d3e4f5a6b7c',
    )
  })

  it('navigates internal links with the host and asks before external ones', () => {
    const go = vi.fn()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    expect(activateLink('/files/abc', go, origin)).toBeNull()
    expect(go).toHaveBeenLastCalledWith('/files/abc')
    expect(activateLink('https://drive.example.com/sheets/9', go, origin)).toBeNull()
    expect(go).toHaveBeenLastCalledWith('/sheets/9')
    go.mockClear()
    expect(activateLink('https://example.org/', go, origin)).toBe('https://example.org/')
    expect(activateLink('javascript:alert(1)', go, origin)).toBe('javascript:alert(1)')
    expect(go).not.toHaveBeenCalled()
    // Nothing opens a window or reloads for internal links.
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
  })
})
