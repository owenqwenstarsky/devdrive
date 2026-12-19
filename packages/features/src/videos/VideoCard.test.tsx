// @vitest-environment jsdom
// Video cards: the thumbnail, actions by state, the card menu and buttons, shelves and the paged grid.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VideoCard } from '../../../contracts/src/videos'
import { mount } from '../dom.test-utils'
import {
  actionsOf,
  downloadUrl,
  Shelf,
  Thumb,
  VIRTUAL_AFTER,
  VideoCardView,
  VideoGrid,
  watchPath,
} from './VideoCard'

const card = (over: Partial<VideoCard> = {}): VideoCard => ({
  id: 'dQw4w9WgXcQ',
  title: 'Never gonna',
  channel: 'UCuAXFkgsw1L7xaCfnd5JJOw',
  channelName: 'Rick',
  published: '2026-12-01T00:00:00Z',
  approximate: false,
  duration: 213,
  kind: 'video',
  views: 1500,
  thumb: 'th1',
  gone: null,
  state: 'done',
  item: 'f1',
  mine: true,
  audio: false,
  progress: null,
  download: null,
  error: null,
  ...over,
})

let ui: ReturnType<typeof mount>
const go = vi.fn()
const actFn = vi.fn()

/** jsdom can't follow links; keep clicks on them from trying. */
const stayPut = (e: MouseEvent) => {
  if ((e.target as Element).closest('a')) e.preventDefault()
}

beforeEach(() => {
  ui = mount()
  document.addEventListener('click', stayPut)
})
afterEach(async () => {
  document.removeEventListener('click', stayPut)
  await ui.unmount()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('paths', () => {
  it('builds watch and download addresses', () => {
    expect(watchPath('abc')).toBe('/videos/watch/abc')
    expect(watchPath('abc', 'PL1')).toBe('/videos/watch/abc/PL1')
    expect(downloadUrl('f1')).toBe('/api/v1/download/f1?save')
  })
})

describe('Thumb', () => {
  it('shows the stored thumbnail, length and no state for an archived video', async () => {
    await ui.render(<Thumb v={card()} />)
    expect(ui.$<HTMLImageElement>('img')!.getAttribute('src')).toBe('/api/v1/video-assets/th1')
    const length = ui.$('.thumb-length')!
    expect(length.textContent).toBe('3:33')
    expect(length.getAttribute('aria-label')).toBe('3 minutes 33 seconds')
    expect(ui.$('.thumb-state')).toBeNull()
    expect(ui.$('.thumb-watched')).toBeNull()
    expect(ui.$('.thumb')!.className).toBe('thumb')
  })

  it('shows a blank without a thumbnail and hides missing lengths', async () => {
    await ui.render(<Thumb v={card({ thumb: null, duration: null })} />)
    expect(ui.$('img')).toBeNull()
    expect(ui.$('.thumb-blank')).not.toBeNull()
    expect(ui.$('.thumb-length')).toBeNull()
    await ui.render(<Thumb v={card({ duration: 0 })} />)
    expect(ui.$('.thumb-length')).toBeNull()
  })

  it('uses the tall shape for Shorts unless wide', async () => {
    await ui.render(<Thumb v={card({ kind: 'short' })} />)
    expect(ui.$('.thumb')!.className).toBe('thumb short')
    await ui.render(<Thumb v={card({ kind: 'short' })} wide />)
    expect(ui.$('.thumb')!.className).toBe('thumb')
  })

  it('shows download progress with a spinner and failures in red', async () => {
    await ui.render(
      <Thumb
        v={card({
          state: 'downloading',
          download: { phase: 'video', progress: 0.5, speed: null, eta: null },
        })}
      />,
    )
    expect(ui.$('.thumb-state')!.textContent).toBe('Downloading 50%')
    expect(ui.$('.thumb-state .spin')).not.toBeNull()
    await ui.render(<Thumb v={card({ state: 'failed' })} />)
    expect(ui.$('.thumb-state')!.className).toBe('thumb-state bad')
    expect(ui.$('.thumb-state .spin')).toBeNull()
  })

  it('shows how much was watched', async () => {
    await ui.render(<Thumb v={card({ progress: { position: 50, duration: 200, watched: false } })} />)
    expect(ui.$<HTMLElement>('.thumb-watched > span')!.style.width).toBe('25%')
  })
})

describe('actionsOf', () => {
  it('offers actions by state', () => {
    expect(actionsOf(card({ state: 'listed', item: null }))).toEqual(['archive', 'ignore'])
    expect(actionsOf(card({ state: 'failed', item: null }))).toEqual(['retry', 'ignore'])
    expect(actionsOf(card({ state: 'deleted', item: null }))).toEqual(['retry'])
    expect(actionsOf(card({ state: 'queued' }))).toEqual(['cancel'])
    expect(actionsOf(card({ state: 'downloading' }))).toEqual(['cancel'])
    expect(actionsOf(card({ state: 'ignored' }))).toEqual(['unignore'])
    expect(actionsOf(card({ state: 'done' }))).toEqual(['remove'])
    expect(actionsOf(card({ state: null }))).toEqual([])
  })
  it('offers Restore for the owner’s file in trash', () => {
    expect(actionsOf(card({ item: null, trashed: true }))).toEqual(['restore'])
    expect(actionsOf(card({ item: null, trashed: true, mine: false }))).toEqual([])
  })
  it('only lets owners remove archived files', () => {
    expect(actionsOf(card({ state: 'done', mine: false }))).toEqual([])
    expect(actionsOf(card({ state: 'done', item: null }))).toEqual([])
  })
})

describe('VideoCardView', () => {
  const view = (v: VideoCard, extra: Partial<Parameters<typeof VideoCardView>[0]> = {}) =>
    ui.render(<VideoCardView v={v} go={go} act={actFn} {...extra} />)
  const openMenu = () => ui.click(ui.$('button[aria-label^="More actions"]'))
  const menuButton = (text: string) => ui.byText(text, '.video-menu button, .video-menu a')

  it('opens the video from the thumbnail and title, following a playlist', async () => {
    await view(card(), { playlist: 'PL1' })
    await ui.click(ui.$('button[aria-label="Watch Never gonna"]'))
    expect(go).toHaveBeenLastCalledWith('/videos/watch/dQw4w9WgXcQ/PL1')
    go.mockClear()
    await ui.click(ui.$('.video-title'))
    expect(go).toHaveBeenLastCalledWith('/videos/watch/dQw4w9WgXcQ/PL1')
  })

  it('shows the channel, views, upload time and the unwatched dot', async () => {
    await view(card({ approximate: true }))
    expect(ui.$('.unwatched')).not.toBeNull()
    await ui.click(ui.$('.channel-link'))
    expect(go).toHaveBeenCalledWith('/videos/channel/UCuAXFkgsw1L7xaCfnd5JJOw')
    const meta = ui.$$('.video-text small')[1]!
    expect(meta.textContent).toMatch(/^1\.5K views · ~/)
    expect(meta.title).toContain('2026')
  })

  it('shows the channel name as text without a channel id, and hides it on request', async () => {
    await view(card({ channel: null }))
    expect(ui.$('.channel-link')).toBeNull()
    expect(ui.$('.video-text small')!.textContent).toBe('Rick')
    await view(card(), { hideChannel: true })
    expect(ui.$('.channel-link')).toBeNull()
    expect(ui.host.textContent).not.toContain('Rick')
    await view(card({ channelName: '' }))
    expect(ui.$('.channel-link')).toBeNull()
  })

  it('leaves out unknown views and dates, and shows gone videos and errors', async () => {
    await view(
      card({
        views: null,
        published: null,
        gone: { since: '2026-01-01', availability: 'private' },
        state: 'failed',
        item: null,
        error: 'Video unavailable',
      }),
    )
    expect(ui.$('.badge.warn')!.textContent).toBe('No longer on YouTube')
    expect(ui.$('.video-error')!.textContent).toBe('Video unavailable')
    expect(ui.$('.unwatched')).toBeNull()
  })

  it('hides the unwatched dot once watching started', async () => {
    await view(card({ progress: { position: 10, duration: 213, watched: false } }))
    expect(ui.$('.unwatched')).toBeNull()
    await view(card({ progress: { position: 0, duration: 213, watched: true } }))
    expect(ui.$('.unwatched')).toBeNull()
  })

  it('selects with a checkbox when selection is on', async () => {
    const select = vi.fn()
    await view(card(), { select, selected: false })
    const box = ui.$<HTMLInputElement>('input[type=checkbox]')!
    expect(box.getAttribute('aria-label')).toBe('Select Never gonna')
    await ui.click(box)
    expect(select).toHaveBeenCalledWith('dQw4w9WgXcQ', true)
    await view(card(), { select, selected: true })
    expect(ui.$('.video-card')!.className).toBe('video-card selected')
    await ui.click(ui.$('input[type=checkbox]'))
    expect(select).toHaveBeenLastCalledWith('dQw4w9WgXcQ', false)
  })

  it('has no checkbox without selection', async () => {
    await view(card())
    expect(ui.$('input[type=checkbox]')).toBeNull()
  })

  it('offers Archive, Retry and Archive again buttons for videos without a file', async () => {
    await view(card({ state: 'listed', item: null }))
    await ui.click(ui.$('.video-cta'))
    expect(actFn).toHaveBeenLastCalledWith('archive', ['dQw4w9WgXcQ'])
    expect(ui.$('.video-cta')!.textContent).toBe('Archive')
    await view(card({ state: 'failed', item: null }))
    expect(ui.$('.video-cta')!.textContent).toBe('Retry')
    await ui.click(ui.$('.video-cta'))
    expect(actFn).toHaveBeenLastCalledWith('retry', ['dQw4w9WgXcQ'])
    await view(card({ state: 'deleted', item: null }))
    expect(ui.$('.video-cta')!.textContent).toBe('Archive again')
    await view(card({ state: 'queued', item: null }))
    expect(ui.$('.video-cta')).toBeNull()
    await view(card({ state: 'failed' }))
    expect(ui.$('.video-cta')).toBeNull()
  })

  it('toggles the menu and closes it on Escape', async () => {
    await view(card())
    const more = ui.$('button[aria-label^="More actions"]')!
    expect(more.getAttribute('aria-expanded')).toBe('false')
    await openMenu()
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(ui.$('[role=dialog]')!.getAttribute('aria-label')).toBe('Actions for Never gonna')
    await openMenu()
    expect(ui.$('.video-menu')).toBeNull()
    await openMenu()
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(ui.$('.video-menu')).toBeNull()
  })

  it('offers the archived file actions and removal for owners', async () => {
    await view(card())
    await openMenu()
    expect(menuButton('Download file')!.getAttribute('href')).toBe('/api/v1/download/f1?save')
    expect(menuButton('Open on YouTube')!.getAttribute('href')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    )
    await ui.click(menuButton('Mark as watched'))
    expect(actFn).toHaveBeenLastCalledWith('watched', ['dQw4w9WgXcQ'], { value: true })
    expect(ui.$('.video-menu')).toBeNull()

    await openMenu()
    await ui.click(menuButton('Open in Drive'))
    expect(go).toHaveBeenCalledWith('/preview/f1')
    expect(ui.$('.video-menu')).toBeNull()

    await openMenu()
    await ui.click(menuButton('Download file'))
    expect(ui.$('.video-menu')).toBeNull()

    await openMenu()
    await ui.click(menuButton('Open on YouTube'))
    expect(ui.$('.video-menu')).toBeNull()

    await openMenu()
    expect(ui.$('.video-menu hr')).not.toBeNull()
    await ui.click(menuButton('Remove from archive'))
    expect(actFn).toHaveBeenLastCalledWith('remove', ['dQw4w9WgXcQ'], undefined)
  })

  it('offers Mark as unwatched for watched videos', async () => {
    await view(card({ progress: { position: 0, duration: 213, watched: true } }))
    await openMenu()
    await ui.click(menuButton('Mark as unwatched'))
    expect(actFn).toHaveBeenLastCalledWith('watched', ['dQw4w9WgXcQ'], { value: false })
  })

  it('offers archive and skip for listed videos', async () => {
    await view(card({ state: 'listed', item: null }))
    await openMenu()
    expect(menuButton('Open in Drive')).toBeUndefined()
    expect(menuButton('Remove from archive')).toBeUndefined()
    await ui.click(menuButton('Archive'))
    expect(actFn).toHaveBeenLastCalledWith('archive', ['dQw4w9WgXcQ'], undefined)
    await openMenu()
    await ui.click(menuButton('Don’t archive'))
    expect(actFn).toHaveBeenLastCalledWith('ignore', ['dQw4w9WgXcQ'], { value: true })
  })

  it('shows a file in trash with Restore on the card and in the menu', async () => {
    await view(card({ item: null, trashed: true }))
    expect(ui.$('.thumb-state')!.textContent).toBe('In trash')
    await ui.click(ui.byText('Restore', '.video-cta'))
    expect(actFn).toHaveBeenLastCalledWith('restore', ['dQw4w9WgXcQ'])
    await openMenu()
    // The file can't be opened or downloaded while it's in trash.
    expect(menuButton('Open in Drive')).toBeUndefined()
    await ui.click(menuButton('Restore from trash'))
    expect(actFn).toHaveBeenLastCalledWith('restore', ['dQw4w9WgXcQ'], undefined)
    expect(ui.$('.video-menu')).toBeNull()
    // Someone else's file in trash isn't theirs to restore.
    await view(card({ item: null, trashed: true, mine: false }))
    expect(ui.$('.video-cta')).toBeNull()
  })

  it('offers retry, archive again, cancel and allow archiving by state', async () => {
    await view(card({ state: 'failed', item: null }))
    await openMenu()
    await ui.click(menuButton('Retry'))
    expect(actFn).toHaveBeenLastCalledWith('retry', ['dQw4w9WgXcQ'], undefined)

    await view(card({ state: 'deleted', item: null }))
    await openMenu()
    await ui.click(menuButton('Archive again'))
    expect(actFn).toHaveBeenLastCalledWith('retry', ['dQw4w9WgXcQ'], undefined)

    await view(card({ state: 'downloading', item: null }))
    await openMenu()
    await ui.click(menuButton('Cancel download'))
    expect(actFn).toHaveBeenLastCalledWith('cancel', ['dQw4w9WgXcQ'], undefined)

    await view(card({ state: 'ignored', item: null }))
    await openMenu()
    await ui.click(menuButton('Allow archiving'))
    expect(actFn).toHaveBeenLastCalledWith('ignore', ['dQw4w9WgXcQ'], { value: false })
  })
})

describe('Shelf', () => {
  it('renders nothing without videos', async () => {
    await ui.render(<Shelf title="New" items={[]} go={go} act={actFn} />)
    expect(ui.host.innerHTML).toBe('')
  })
  it('shows a heading, an optional action and the cards', async () => {
    await ui.render(
      <Shelf
        title="New"
        items={[card(), card({ id: 'aaaaaaaaaaa', title: 'Second' })]}
        go={go}
        act={actFn}
        action={<a href="#all">All</a>}
      />,
    )
    expect(ui.$('section')!.getAttribute('aria-label')).toBe('New')
    expect(ui.$('h2')!.textContent).toBe('New')
    expect(ui.$('.end a')!.textContent).toBe('All')
    expect(ui.$$('.video-card')).toHaveLength(2)
    await ui.render(<Shelf title="New" items={[card()]} go={go} act={actFn} />)
    expect(ui.$('.end')).toBeNull()
  })
})

describe('VideoGrid', () => {
  it('shows the empty node when there is nothing at all', async () => {
    await ui.render(
      <VideoGrid items={[]} next={null} more={vi.fn()} go={go} act={actFn} empty={<p>Nothing</p>} />,
    )
    expect(ui.host.textContent).toBe('Nothing')
    expect(ui.$('.video-grid')).toBeNull()
  })

  it('passes playlist, selection and hideChannel to the cards', async () => {
    const select = vi.fn()
    await ui.render(
      <VideoGrid
        items={[card(), card({ id: 'bbbbbbbbbbb', title: 'B' })]}
        next={null}
        more={vi.fn()}
        go={go}
        act={actFn}
        playlist="PL1"
        selection={new Set(['bbbbbbbbbbb'])}
        select={select}
        hideChannel
      />,
    )
    expect(ui.$$('.video-card.selected')).toHaveLength(1)
    expect(ui.$('.channel-link')).toBeNull()
    expect(ui.$('.video-grid-end button')).toBeNull()
    await ui.click(ui.$('.video-title'))
    expect(go).toHaveBeenCalledWith('/videos/watch/dQw4w9WgXcQ/PL1')
  })

  it('loads more with Show more, disabling it while loading', async () => {
    let finish!: () => void
    const more = vi.fn(() => new Promise<void>((r) => (finish = r)))
    await ui.render(<VideoGrid items={[]} next="c1" more={more} go={go} act={actFn} />)
    const button = ui.byText('Show more')!
    await ui.click(button)
    expect(more).toHaveBeenCalledTimes(1)
    expect(button.disabled).toBe(true)
    expect(ui.$('.video-grid-end .spin')).not.toBeNull()
    await ui.click(button)
    expect(more).toHaveBeenCalledTimes(1)
    await act(async () => finish())
    expect(button.disabled).toBe(false)
    expect(ui.$('.video-grid-end .spin')).toBeNull()
  })

  it('loads more when the end scrolls into view and disconnects on unmount', async () => {
    let fire!: (entries: { isIntersecting: boolean }[]) => void
    const observe = vi.fn()
    const disconnect = vi.fn()
    const options: unknown[] = []
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: (entries: { isIntersecting: boolean }[]) => void, o: unknown) {
          fire = cb
          options.push(o)
        }
        observe = observe
        disconnect = disconnect
      },
    )
    const more = vi.fn(async () => {})
    await ui.render(<VideoGrid items={[card()]} next="c1" more={more} go={go} act={actFn} />)
    expect(observe).toHaveBeenCalledWith(ui.$('.video-grid-end'))
    expect(options).toEqual([{ rootMargin: '600px' }])
    await act(async () => fire([{ isIntersecting: false }]))
    expect(more).not.toHaveBeenCalled()
    await act(async () => fire([{ isIntersecting: false }, { isIntersecting: true }]))
    expect(more).toHaveBeenCalledTimes(1)

    // Without a next page, scrolling to the end does nothing.
    await ui.render(<VideoGrid items={[card()]} next={null} more={more} go={go} act={actFn} />)
    await act(async () => fire([{ isIntersecting: true }]))
    expect(more).toHaveBeenCalledTimes(1)

    await ui.unmount()
    expect(disconnect).toHaveBeenCalled()
    ui = mount()
  })

  describe('past ' + VIRTUAL_AFTER + ' cards', () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => card({ id: String(i).padStart(11, 'v'), title: 'Video ' + i }))
    let top = 0
    let resize: (() => void) | undefined
    const observed: Element[] = []
    const disconnect = vi.fn()
    const restore: (() => void)[] = []
    beforeEach(() => {
      top = 0
      observed.length = 0
      const real = window.getComputedStyle.bind(window)
      const style = vi
        .spyOn(window, 'getComputedStyle')
        .mockImplementation((el: Element) =>
          el.classList.contains('video-grid')
            ? ({ gridTemplateColumns: '250px 250px 250px 250px', rowGap: '28px' } as CSSStyleDeclaration)
            : real(el),
        )
      const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300)
      const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: Element,
      ) {
        return { top: this.classList.contains('video-grid') ? top : 0 } as DOMRect
      })
      restore.push(
        () => style.mockRestore(),
        () => height.mockRestore(),
        () => rect.mockRestore(),
      )
      // Runs the frame at once; 0 says no frame is pending afterwards.
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        cb(0)
        return 0
      })
      vi.stubGlobal('cancelAnimationFrame', vi.fn())
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(cb: () => void) {
            resize = cb
          }
          observe = (el: Element) => observed.push(el)
          disconnect = disconnect
        },
      )
    })
    afterEach(() => {
      for (const r of restore.splice(0)) r()
    })
    const grid = () => ui.$('.video-grid')!
    const titles = () => ui.$$('.video-title').map((b) => b.textContent)
    const scrollTo = (y: number) =>
      act(async () => {
        top = -y
        document.dispatchEvent(new Event('scroll'))
      })

    it('renders every card up to the limit', async () => {
      await ui.render(
        <VideoGrid items={many(VIRTUAL_AFTER)} next={null} more={vi.fn()} go={go} act={actFn} />,
      )
      expect(grid().className).toBe('video-grid')
      expect(ui.$$('.video-card')).toHaveLength(VIRTUAL_AFTER)
      expect(observed).toEqual([])
    })

    it('renders only the rows near the viewport and keeps the space of the rest', async () => {
      await ui.render(<VideoGrid items={many(1000)} next="c1" more={vi.fn()} go={go} act={actFn} />)
      expect(grid().className).toBe('video-grid virtual')
      expect(observed).toEqual([grid()])
      // Four columns of 300px cards with 28px gaps: rows are 328px. The viewport (768px) plus 800px
      // either side covers five rows from the top.
      expect(titles()).toHaveLength(20)
      expect(titles()[0]).toBe('Video 0')
      expect(grid().style.paddingTop).toBe('0px')
      expect(grid().style.paddingBottom).toBe((250 - 5) * 328 + 'px')
      expect(grid().style.getPropertyValue('--row')).toBe('300px')
      // Ten rows down: rows 7 to 14 are rendered.
      await scrollTo(3280)
      expect(titles()[0]).toBe('Video 28')
      expect(titles()).toHaveLength(32)
      expect(grid().style.paddingTop).toBe(7 * 328 + 'px')
      expect(grid().style.paddingBottom).toBe((250 - 15) * 328 + 'px')
      // Show more stays at the end.
      expect(ui.byText('Show more')).toBeDefined()
    })

    it('follows resizes and new pages, and stops listening on unmount', async () => {
      const items = many(400)
      await ui.render(<VideoGrid items={items} next={null} more={vi.fn()} go={go} act={actFn} />)
      expect(grid().style.paddingBottom).toBe((100 - 5) * 328 + 'px')
      await ui.render(<VideoGrid items={many(800)} next={null} more={vi.fn()} go={go} act={actFn} />)
      expect(grid().style.paddingBottom).toBe((200 - 5) * 328 + 'px')
      await scrollTo(1640)
      await act(async () => {
        top = 0
        resize!()
      })
      expect(grid().style.paddingTop).toBe('0px')
      await act(async () => {
        top = -1640
        window.dispatchEvent(new Event('resize'))
      })
      expect(grid().style.paddingTop).toBe(2 * 328 + 'px')
      await ui.unmount()
      expect(disconnect).toHaveBeenCalled()
      ui = mount()
    })

    it('guesses a card height until one is measured and works without ResizeObserver', async () => {
      vi.stubGlobal('ResizeObserver', undefined)
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(0)
      await ui.render(<VideoGrid items={many(400)} next={null} more={vi.fn()} go={go} act={actFn} />)
      // 320px guess plus the gap.
      expect(grid().style.getPropertyValue('--row')).toBe('320px')
      expect(grid().style.paddingBottom).toBe((100 - 5) * 348 + 'px')
    })
  })

  it('does not observe when the grid starts empty', async () => {
    const observe = vi.fn()
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe = observe
        disconnect = vi.fn()
      },
    )
    await ui.render(<VideoGrid items={[]} next={null} more={vi.fn()} go={go} act={actFn} />)
    expect(observe).not.toHaveBeenCalled()
  })
})
