// @vitest-environment jsdom
// The video player: controls, keyboard shortcuts, captions, progress saving, SponsorBlock, Media Session, full screen and PiP.
import { act, createRef } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Chapter, SubtitleTrack } from '../../../contracts/src/videos'
import { mount } from '../dom.test-utils'
import { chapterAt, Player, resumeAt, type PlayerHandle, type PlayerProps } from './Player'

// jsdom's media elements don't play, so every element gets a small fake state instead.
type Fake = {
  duration: number
  paused: boolean
  currentTime: number
  buffered: number[]
  readyState: number
  volume: number
  muted: boolean
  playbackRate: number
}
type FakeTrack = { language: string; label: string; mode: string }
const fakes = new WeakMap<HTMLMediaElement, Fake>()
let initial: Partial<Fake> = {}
let tracks: FakeTrack[] = []
const fake = (el: HTMLMediaElement) => {
  let f = fakes.get(el)
  if (!f) {
    f = {
      duration: NaN,
      paused: true,
      currentTime: 0,
      buffered: [],
      readyState: 0,
      volume: 1,
      muted: false,
      playbackRate: 1,
      ...initial,
    }
    fakes.set(el, f)
  }
  return f
}
const play = vi.fn(function (this: HTMLMediaElement) {
  fake(this).paused = false
  this.dispatchEvent(new Event('play'))
  return Promise.resolve()
})
const pause = vi.fn(function (this: HTMLMediaElement) {
  fake(this).paused = true
  this.dispatchEvent(new Event('pause'))
})
const requestFullscreen = vi.fn(() => Promise.resolve())
const exitFullscreen = vi.fn(() => Promise.resolve())
const requestPictureInPicture = vi.fn(() => Promise.resolve())
const exitPictureInPicture = vi.fn(() => Promise.resolve())
let fullscreenElement: Element | null = null
let pictureInPictureElement: Element | null = null

const mediaProto = HTMLMediaElement.prototype
const saved: [object, string, PropertyDescriptor | undefined][] = []
const define = (target: object, key: string, d: PropertyDescriptor) => {
  saved.push([target, key, Object.getOwnPropertyDescriptor(target, key)])
  Object.defineProperty(target, key, { configurable: true, ...d })
}
const field = (key: keyof Fake, writable = true) =>
  define(mediaProto, key, {
    get(this: HTMLMediaElement) {
      return fake(this)[key]
    },
    ...(writable && {
      set(this: HTMLMediaElement, v: never) {
        fake(this)[key] = v
      },
    }),
  })

beforeAll(() => {
  field('duration', false)
  field('paused', false)
  field('readyState', false)
  field('currentTime')
  field('volume')
  field('muted')
  field('playbackRate')
  define(mediaProto, 'buffered', {
    get(this: HTMLMediaElement) {
      const b = fake(this).buffered
      return { length: b.length, start: () => 0, end: (i: number) => b[i] }
    },
  })
  define(mediaProto, 'textTracks', { get: () => tracks })
  define(mediaProto, 'play', { value: play, writable: true })
  define(mediaProto, 'pause', { value: pause, writable: true })
  define(HTMLElement.prototype, 'requestFullscreen', { value: requestFullscreen, writable: true })
  define(HTMLVideoElement.prototype, 'requestPictureInPicture', {
    value: requestPictureInPicture,
    writable: true,
  })
  define(Document.prototype, 'exitFullscreen', { value: exitFullscreen, writable: true })
  define(Document.prototype, 'exitPictureInPicture', { value: exitPictureInPicture, writable: true })
  define(Document.prototype, 'fullscreenElement', { get: () => fullscreenElement })
  define(Document.prototype, 'pictureInPictureElement', { get: () => pictureInPictureElement })
})
afterAll(() => {
  for (const [target, key, d] of saved.reverse()) {
    if (d) Object.defineProperty(target, key, d)
    else Reflect.deleteProperty(target, key)
  }
})

let ui: ReturnType<typeof mount>
beforeEach(() => {
  ui = mount()
  initial = {}
  tracks = []
  fullscreenElement = null
  pictureInPictureElement = null
})
afterEach(async () => {
  await ui.unmount()
  document.querySelectorAll('body > dialog, body > input').forEach((el) => el.remove())
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const chapters: Chapter[] = [
  { start: 0, end: 30, title: 'Intro' },
  { start: 30, end: 100, title: 'Main' },
]
const subtitles: SubtitleTrack[] = [
  { lang: 'en', auto: false, name: 'English', asset: 'sub-en' },
  { lang: 'en', auto: true, name: 'English', asset: 'sub-en-auto' },
]
const base: PlayerProps = {
  src: '/api/v1/download/f1?v=2',
  poster: '/api/v1/video-assets/thumb',
  title: 'A talk',
  channel: 'Channel',
  chapters: [],
  sponsor: [],
  sponsorMode: 'mark',
  subtitles: [],
}
const open = (over: Partial<PlayerProps> = {}, ref?: React.Ref<PlayerHandle>) =>
  ui.render(<Player ref={ref} {...base} {...over} />)
const video = () => ui.$<HTMLVideoElement>('video, audio')!
const box = () => ui.$<HTMLDivElement>('.player')!
const f = () => fake(video())
const fire = (type: string, el: EventTarget = video()) =>
  act(async () => {
    el.dispatchEvent(new Event(type))
  })
const label = (name: string) => ui.$<HTMLElement>(`[aria-label="${name}"]`)
/** Sends a keydown; returns whether the player handled it. */
const press = async (key: string, init: KeyboardEventInit = {}, target: EventTarget = box()) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  await act(async () => {
    target.dispatchEvent(e)
  })
  return e.defaultPrevented
}
/** Loads a 100-second video and starts it. */
const loaded = async (length = 100) => {
  f().duration = length
  await fire('loadedmetadata')
}

describe('chapterAt and resumeAt', () => {
  it('finds the chapter playing at a time', () => {
    expect(chapterAt([], 5)).toBeNull()
    expect(chapterAt(chapters, 0)!.title).toBe('Intro')
    expect(chapterAt(chapters, 29.9)!.title).toBe('Intro')
    expect(chapterAt(chapters, 30)!.title).toBe('Main')
    expect(chapterAt([{ start: 10, end: 20, title: 'Late' }], 5)).toBeNull()
    // The chapters list is not changed.
    expect(chapters[0].title).toBe('Intro')
  })
  it('resumes from the saved position unless it was near the end', () => {
    expect(resumeAt(undefined, 100)).toBe(0)
    expect(resumeAt(0, 100)).toBe(0)
    expect(resumeAt(42, 100)).toBe(42)
    expect(resumeAt(42, null)).toBe(42)
    expect(resumeAt(42, undefined)).toBe(42)
    expect(resumeAt(90, 100)).toBe(90)
    expect(resumeAt(91, 100)).toBe(0)
  })
})

describe('the controls', () => {
  it('renders a video with the poster and the default controls', async () => {
    await open()
    const v = video()
    expect(v.tagName).toBe('VIDEO')
    expect(v.getAttribute('src')).toBe(base.src)
    expect(v.getAttribute('poster')).toBe(base.poster)
    expect(v.getAttribute('preload')).toBe('metadata')
    expect(v.getAttribute('crossorigin')).toBe('use-credentials')
    expect(box().className).toBe('player')
    expect(ui.$('.player-art')).toBeNull()
    expect(label('Play (k)')).not.toBeNull()
    expect(label('Next video (Shift+N)')).toBeNull()
    expect(label('Theater mode (t)')).toBeNull()
    expect(label('Captions')).toBeNull()
    expect(label('Picture in picture (i)')).not.toBeNull()
    expect(label('Full screen (f)')).not.toBeNull()
    expect(ui.$('.player-time')!.textContent).toBe('0:00 / 0:00')
    expect(ui.$('.player-time')!.getAttribute('aria-label')).toBe('0 seconds of 0 seconds')
    expect(ui.$('.seek-played')).toBeNull()
    expect(ui.$<HTMLInputElement>('[aria-label=Seek]')!.max).toBe('0')
  })

  it('toggles play and pause from the button and a click on the video', async () => {
    await open()
    await ui.click(label('Play (k)'))
    expect(play).toHaveBeenCalledTimes(1)
    expect(label('Pause (k)')).not.toBeNull()
    await ui.click(label('Pause (k)'))
    expect(pause).toHaveBeenCalledTimes(1)
    expect(label('Play (k)')).not.toBeNull()
    await ui.click(video())
    expect(play).toHaveBeenCalledTimes(2)
    // A refused play (autoplay rules) is ignored.
    await ui.click(video())
    play.mockImplementationOnce(() => Promise.reject(new Error('NotAllowedError')))
    await ui.click(video())
    expect(play).toHaveBeenCalledTimes(3)
  })

  it('shows the length, time, chapter, buffered range and chapter marks', async () => {
    await open({ chapters })
    await loaded()
    expect(ui.$('.player-time')!.textContent).toBe('0:00 / 1:40')
    expect(ui.$('.player-time')!.getAttribute('aria-label')).toBe('0 seconds of 1 minute 40 seconds')
    expect(ui.$$('.seek-chapter').map((s) => s.style.left)).toEqual(['30%'])
    expect(ui.$('.player-chapter')!.textContent).toBe('· Intro')
    f().currentTime = 35
    f().buffered = [10, 60]
    await fire('timeupdate')
    expect(ui.$('.player-time')!.textContent).toBe('0:35 / 1:40')
    expect(ui.$('.player-chapter')!.textContent).toBe('· Main')
    expect(ui.$('.seek-played')!.style.width).toBe('35%')
    expect(ui.$('.seek-buffered')!.style.width).toBe('60%')
    const seek = ui.$<HTMLInputElement>('[aria-label=Seek]')!
    expect(seek.getAttribute('aria-valuetext')).toBe('0:35 of 1:40, chapter: Main')
    f().buffered = [80]
    await fire('progress')
    expect(ui.$('.seek-buffered')!.style.width).toBe('80%')
    // Nothing buffered: the bar keeps its last width.
    f().buffered = []
    await fire('progress')
    await fire('timeupdate')
    expect(ui.$('.seek-buffered')!.style.width).toBe('80%')
    f().duration = 200
    await fire('durationchange')
    expect(ui.$('.player-time')!.textContent).toBe('0:35 / 3:20')
    f().duration = NaN
    await fire('durationchange')
    expect(ui.$('.player-time')!.textContent).toBe('0:35 / 0:00')
  })

  it('seeks with the seek range', async () => {
    await open()
    await loaded()
    const seek = ui.$<HTMLInputElement>('[aria-label=Seek]')!
    expect(seek.max).toBe('100')
    await ui.change(seek, '42')
    expect(f().currentTime).toBe(42)
    await fire('timeupdate')
    expect(seek.getAttribute('aria-valuetext')).toBe('0:42 of 1:40')
  })

  it('shows the time and chapter under the pointer on the seek bar', async () => {
    await open({ chapters })
    const bar = ui.$<HTMLDivElement>('.seek')!
    bar.getBoundingClientRect = () => ({ left: 100, width: 200 }) as DOMRect
    const move = (clientX: number) =>
      act(async () => {
        bar.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX }))
      })
    // Nothing shows until the length is known.
    await move(200)
    expect(ui.$('.seek-hover')).toBeNull()
    await loaded()
    expect(ui.$('.seek-hover')!.textContent).toBe('Main0:50')
    expect(ui.$('.seek-hover')!.style.left).toBe('50%')
    await move(0)
    expect(ui.$('.seek-hover')!.textContent).toBe('Intro0:00')
    await move(900)
    expect(ui.$('.seek-hover')!.textContent).toBe('Main1:40')
    await act(async () => {
      bar.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
    })
    expect(ui.$('.seek-hover')).toBeNull()
  })

  it('shows the time alone without chapters and copes with a zero-width bar', async () => {
    await open()
    await loaded()
    const bar = ui.$<HTMLDivElement>('.seek')!
    await act(async () => {
      bar.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 0 }))
    })
    expect(ui.$('.seek-hover')!.textContent).toBe('0:00')
  })

  it('changes the volume with the range and the mute button', async () => {
    await open()
    const range = ui.$<HTMLInputElement>('[aria-label=Volume]')!
    expect(range.value).toBe('1')
    expect(range.getAttribute('aria-valuetext')).toBe('100%')
    await ui.change(range, '0.3')
    expect(f().volume).toBe(0.3)
    expect(f().muted).toBe(false)
    await fire('volumechange')
    expect(range.value).toBe('0.3')
    expect(range.getAttribute('aria-valuetext')).toBe('30%')
    expect(ui.$('.volume svg')!.getAttribute('class')).toContain('volume-1')
    await ui.change(range, '0')
    expect(f().volume).toBe(0)
    expect(f().muted).toBe(true)
    await fire('volumechange')
    expect(label('Unmute (m)')).not.toBeNull()
    expect(range.getAttribute('aria-valuetext')).toBe('0%')
    expect(ui.$('.volume svg')!.getAttribute('class')).toContain('volume-x')
    await ui.click(label('Unmute (m)'))
    expect(f().muted).toBe(false)
    f().volume = 0.8
    await fire('volumechange')
    expect(label('Mute (m)')).not.toBeNull()
    expect(ui.$('.volume svg')!.getAttribute('class')).toContain('volume-2')
    await ui.click(label('Mute (m)'))
    expect(f().muted).toBe(true)
    await fire('volumechange')
    expect(range.value).toBe('0')
  })

  it('changes the speed with the select and follows the element’s rate', async () => {
    await open()
    const select = ui.$<HTMLSelectElement>('[aria-label="Playback speed"]')!
    expect([...select.options].map((o) => o.textContent)).toEqual([
      '0.25×',
      '0.5×',
      '0.75×',
      'Normal',
      '1.25×',
      '1.5×',
      '1.75×',
      '2×',
      '2.5×',
      '3×',
    ])
    expect(select.value).toBe('1')
    await ui.change(select, '1.5')
    expect(f().playbackRate).toBe(1.5)
    expect(select.value).toBe('1.5')
    f().playbackRate = 2
    await fire('ratechange')
    expect(select.value).toBe('2')
  })

  it('shows captions from the select and the captions button', async () => {
    tracks = [
      { language: 'en', label: 'English', mode: 'disabled' },
      { language: 'en', label: 'English (auto)', mode: 'disabled' },
    ]
    await open({ subtitles })
    expect(
      ui
        .$$('track')
        .map((t) => [t.getAttribute('srclang'), t.getAttribute('label'), t.getAttribute('src')]),
    ).toEqual([
      ['en', 'English', '/api/v1/video-assets/sub-en'],
      ['en', 'English (auto)', '/api/v1/video-assets/sub-en-auto'],
    ])
    const select = ui.$<HTMLSelectElement>('[aria-label=Captions]')!
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ['', 'Off'],
      ['en', 'English'],
      ['en:auto', 'English (auto)'],
    ])
    expect(tracks.map((t) => t.mode)).toEqual(['disabled', 'disabled'])
    expect(label('Captions off (c)')!.getAttribute('aria-pressed')).toBe('false')
    await ui.change(select, 'en:auto')
    expect(tracks.map((t) => t.mode)).toEqual(['disabled', 'showing'])
    expect(label('Captions on (c)')!.getAttribute('aria-pressed')).toBe('true')
    await ui.change(select, 'en')
    expect(tracks.map((t) => t.mode)).toEqual(['showing', 'disabled'])
    // The button cycles: English → English (auto) → off → English.
    await ui.click(label('Captions on (c)'))
    expect(select.value).toBe('en:auto')
    await ui.click(label('Captions on (c)'))
    expect(select.value).toBe('')
    expect(tracks.map((t) => t.mode)).toEqual(['disabled', 'disabled'])
    await ui.click(label('Captions off (c)'))
    expect(select.value).toBe('en')
  })

  it('shows Next and Theater when given and calls them', async () => {
    const onNext = vi.fn()
    const onTheater = vi.fn()
    await open({ onNext, onTheater, theater: true })
    await ui.click(label('Next video (Shift+N)'))
    expect(onNext).toHaveBeenCalledTimes(1)
    expect(label('Theater mode (t)')!.getAttribute('aria-pressed')).toBe('true')
    await ui.click(label('Theater mode (t)'))
    expect(onTheater).toHaveBeenCalledTimes(1)
    await open({ onNext, onTheater, theater: false })
    expect(label('Theater mode (t)')!.getAttribute('aria-pressed')).toBe('false')
  })

  it('goes full screen and back, and follows fullscreenchange', async () => {
    await open()
    await ui.click(label('Full screen (f)'))
    expect(requestFullscreen).toHaveBeenCalledTimes(1)
    expect(requestFullscreen.mock.contexts[0]).toBe(box())
    fullscreenElement = box()
    await fire('fullscreenchange', document)
    expect(box().classList.contains('full')).toBe(true)
    await ui.click(label('Exit full screen (f)'))
    expect(exitFullscreen).toHaveBeenCalledTimes(1)
    fullscreenElement = null
    await fire('fullscreenchange', document)
    expect(box().classList.contains('full')).toBe(false)
    // A double click on the video toggles too, and refusals are ignored.
    requestFullscreen.mockImplementationOnce(() => Promise.reject(new Error('denied')))
    await act(async () => {
      video().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(requestFullscreen).toHaveBeenCalledTimes(2)
    fullscreenElement = document.body
    exitFullscreen.mockImplementationOnce(() => Promise.reject(new Error('denied')))
    await ui.click(label('Full screen (f)'))
    expect(exitFullscreen).toHaveBeenCalledTimes(2)
    // Another element in full screen isn't this player.
    await fire('fullscreenchange', document)
    expect(box().classList.contains('full')).toBe(false)
  })

  it('opens and closes picture in picture', async () => {
    await open()
    await ui.click(label('Picture in picture (i)'))
    expect(requestPictureInPicture).toHaveBeenCalledTimes(1)
    expect(requestPictureInPicture.mock.contexts[0]).toBe(video())
    pictureInPictureElement = video()
    await ui.click(label('Picture in picture (i)'))
    expect(exitPictureInPicture).toHaveBeenCalledTimes(1)
    exitPictureInPicture.mockImplementationOnce(() => Promise.reject(new Error('no')))
    await ui.click(label('Picture in picture (i)'))
    pictureInPictureElement = null
    requestPictureInPicture.mockImplementationOnce(() => Promise.reject(new Error('no')))
    await ui.click(label('Picture in picture (i)'))
    expect(requestPictureInPicture).toHaveBeenCalledTimes(2)
    expect(exitPictureInPicture).toHaveBeenCalledTimes(2)
  })

  it('fades the controls while playing without the pointer moving', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await open()
    await ui.click(label('Play (k)'))
    expect(box().classList.contains('idle')).toBe(false)
    await act(async () => {
      vi.advanceTimersByTime(2500)
    })
    expect(box().classList.contains('idle')).toBe(true)
    await act(async () => {
      box().dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
    })
    expect(box().classList.contains('idle')).toBe(false)
    await ui.click(label('Pause (k)'))
    await act(async () => {
      vi.advanceTimersByTime(5000)
    })
    expect(box().classList.contains('idle')).toBe(false)
  })

  it('renders the audio variant with artwork and no picture in picture', async () => {
    await open({ audio: true })
    expect(video().tagName).toBe('AUDIO')
    expect(video().getAttribute('poster')).toBeNull()
    expect(ui.$('.player-art')!.getAttribute('src')).toBe(base.poster)
    expect(box().className).toBe('player audio')
    expect(label('Picture in picture (i)')).toBeNull()
    // The i shortcut does nothing for audio.
    expect(await press('i')).toBe(true)
    expect(requestPictureInPicture).not.toHaveBeenCalled()
    await open({ audio: true, poster: undefined })
    expect(ui.$('.player-art')).toBeNull()
  })

  it('renders the short variant without theater mode', async () => {
    await open({ short: true, onTheater: vi.fn() })
    expect(box().className).toBe('player short')
    expect(label('Theater mode (t)')).toBeNull()
  })
})

describe('keyboard shortcuts', () => {
  it('toggles playback with k and space', async () => {
    await open()
    expect(await press('k')).toBe(true)
    expect(play).toHaveBeenCalledTimes(1)
    expect(await press(' ')).toBe(true)
    expect(pause).toHaveBeenCalledTimes(1)
  })

  it('seeks with j, l and the arrow keys, within the video', async () => {
    await open()
    await loaded()
    f().currentTime = 50
    await press('j')
    expect(f().currentTime).toBe(40)
    await press('l')
    expect(f().currentTime).toBe(50)
    await press('ArrowLeft')
    expect(f().currentTime).toBe(45)
    await press('ArrowRight')
    expect(f().currentTime).toBe(50)
    f().currentTime = 3
    await press('j')
    expect(f().currentTime).toBe(0)
    f().currentTime = 97
    await press('l')
    expect(f().currentTime).toBe(100)
  })

  it('seeks forward without a known length', async () => {
    await open()
    f().currentTime = 5
    await press('l')
    expect(f().currentTime).toBe(15)
  })

  it('changes the volume with the up and down arrows and unmutes', async () => {
    await open()
    f().muted = true
    f().volume = 0.5
    await press('ArrowUp')
    expect(f().volume).toBeCloseTo(0.55)
    expect(f().muted).toBe(false)
    await press('ArrowDown')
    await press('ArrowDown')
    expect(f().volume).toBeCloseTo(0.45)
    f().volume = 0.98
    await press('ArrowUp')
    expect(f().volume).toBe(1)
    f().volume = 0.02
    await press('ArrowDown')
    expect(f().volume).toBe(0)
  })

  it('mutes with m, full screen with f, theater with t and PiP with i', async () => {
    const onTheater = vi.fn()
    await open({ onTheater })
    await press('m')
    expect(f().muted).toBe(true)
    await press('m')
    expect(f().muted).toBe(false)
    await press('f')
    expect(requestFullscreen).toHaveBeenCalledTimes(1)
    await press('t')
    expect(onTheater).toHaveBeenCalledTimes(1)
    await press('i')
    expect(requestPictureInPicture).toHaveBeenCalledTimes(1)
  })

  it('handles t without a theater callback', async () => {
    await open()
    expect(await press('t')).toBe(true)
  })

  it('cycles captions with c', async () => {
    tracks = [
      { language: 'en', label: 'English', mode: 'disabled' },
      { language: 'en', label: 'English (auto)', mode: 'disabled' },
    ]
    await open({ subtitles })
    await press('c')
    expect(tracks.map((t) => t.mode)).toEqual(['showing', 'disabled'])
    await press('c')
    expect(tracks.map((t) => t.mode)).toEqual(['disabled', 'showing'])
    await press('c')
    expect(tracks.map((t) => t.mode)).toEqual(['disabled', 'disabled'])
  })

  it('steps through the speeds with < and >, within the list', async () => {
    await open()
    const select = ui.$<HTMLSelectElement>('[aria-label="Playback speed"]')!
    await press('>')
    expect(f().playbackRate).toBe(1.25)
    expect(select.value).toBe('1.25')
    await press('<')
    await press('<')
    expect(f().playbackRate).toBe(0.75)
    f().playbackRate = 3
    await press('>')
    expect(f().playbackRate).toBe(3)
    f().playbackRate = 0.25
    await press('<')
    expect(f().playbackRate).toBe(0.25)
    // A rate that isn't in the list counts as Normal.
    f().playbackRate = 1.1
    await press('>')
    expect(f().playbackRate).toBe(1.25)
  })

  it('jumps to a tenth of the video with the digits once the length is known', async () => {
    await open()
    expect(await press('5')).toBe(false)
    expect(f().currentTime).toBe(0)
    await loaded(200)
    await press('5')
    expect(f().currentTime).toBe(100)
    await press('0')
    expect(f().currentTime).toBe(0)
    await press('9')
    expect(f().currentTime).toBe(180)
  })

  it('steps a frame with , and . only while paused', async () => {
    await open()
    await loaded()
    f().currentTime = 10
    expect(await press('.')).toBe(true)
    expect(f().currentTime).toBeCloseTo(10 + 1 / 30)
    await press(',')
    await press(',')
    expect(f().currentTime).toBeCloseTo(10 - 1 / 30)
    await press('k')
    expect(await press('.')).toBe(false)
    expect(f().currentTime).toBeCloseTo(10 - 1 / 30)
  })

  it('plays the next video with Shift+N', async () => {
    const onNext = vi.fn()
    await open({ onNext })
    expect(await press('N', { shiftKey: false })).toBe(false)
    expect(onNext).not.toHaveBeenCalled()
    expect(await press('N', { shiftKey: true })).toBe(true)
    expect(onNext).toHaveBeenCalledTimes(1)
    await open()
    expect(await press('N', { shiftKey: true })).toBe(true)
  })

  it('leaves other keys and modified keys alone', async () => {
    await open()
    expect(await press('x')).toBe(false)
    expect(await press('k', { metaKey: true })).toBe(false)
    expect(await press('k', { ctrlKey: true })).toBe(false)
    expect(await press('k', { altKey: true })).toBe(false)
    expect(play).not.toHaveBeenCalled()
  })

  it('ignores keys while typing, but not on the seek and volume ranges', async () => {
    await open()
    expect(await press('k', {}, ui.$('[aria-label="Playback speed"]')!)).toBe(false)
    expect(play).not.toHaveBeenCalled()
    expect(await press('k', {}, ui.$('[aria-label=Volume]')!)).toBe(true)
    expect(play).toHaveBeenCalledTimes(1)
  })

  it('ignores keys while a dialog is open', async () => {
    await open()
    const dialog = document.createElement('dialog')
    dialog.setAttribute('open', '')
    document.body.append(dialog)
    expect(await press('k')).toBe(false)
    dialog.removeAttribute('open')
    expect(await press('k')).toBe(true)
  })

  it('listens only on the player unless the keys are global', async () => {
    await open()
    expect(await press('k', {}, document.body)).toBe(false)
    await open({ globalKeys: true })
    expect(await press('k', {}, document.body)).toBe(true)
    expect(play).toHaveBeenCalledTimes(1)
    // Typing in a field elsewhere on the page doesn't control the player.
    const input = document.createElement('input')
    document.body.append(input)
    expect(await press('k', {}, input)).toBe(false)
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    ui.host.append(editable)
    expect(await press('k', {}, editable)).toBe(false)
    expect(play).toHaveBeenCalledTimes(1)
    await open({ globalKeys: false })
    expect(await press('k', {}, document.body)).toBe(false)
  })
})

describe('position and progress', () => {
  it('starts at the given position once the metadata loads', async () => {
    await open({ start: 42 })
    expect(f().currentTime).toBe(0)
    await fire('loadedmetadata')
    expect(f().currentTime).toBe(42)
    // Only once.
    f().currentTime = 5
    await fire('loadedmetadata')
    expect(f().currentTime).toBe(5)
  })

  it('starts straight away when the metadata is already loaded', async () => {
    initial = { readyState: 1 }
    await open({ start: 30 })
    expect(f().currentTime).toBe(30)
  })

  it('stays at the beginning without a start position', async () => {
    await open({ start: 0 })
    f().currentTime = 7
    await fire('loadedmetadata')
    expect(f().currentTime).toBe(7)
  })

  it('applies the start position again for a new source', async () => {
    await open({ start: 12 })
    await fire('loadedmetadata')
    await open({ src: '/other', start: 20 })
    await fire('loadedmetadata')
    expect(f().currentTime).toBe(20)
  })

  it('saves progress every 10 seconds while playing', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(1_000_000)
    const onProgress = vi.fn()
    const onTime = vi.fn()
    await open({ onProgress, onTime })
    // No length yet: nothing to save.
    await ui.click(label('Play (k)'))
    f().currentTime = 1
    await fire('timeupdate')
    expect(onTime).toHaveBeenCalledWith(1)
    expect(onProgress).not.toHaveBeenCalled()
    await loaded()
    f().currentTime = 2
    await fire('timeupdate')
    expect(onProgress).toHaveBeenLastCalledWith(2, 100)
    vi.setSystemTime(1_009_999)
    f().currentTime = 11
    await fire('timeupdate')
    expect(onProgress).toHaveBeenCalledTimes(1)
    vi.setSystemTime(1_010_000)
    f().currentTime = 12
    await fire('timeupdate')
    expect(onProgress).toHaveBeenCalledTimes(2)
    expect(onProgress).toHaveBeenLastCalledWith(12, 100)
    // Paused: time updates don't save, but pausing does.
    await ui.click(label('Pause (k)'))
    expect(onProgress).toHaveBeenCalledTimes(3)
    vi.setSystemTime(1_100_000)
    await fire('timeupdate')
    expect(onProgress).toHaveBeenCalledTimes(3)
  })

  it('saves on ended, on pagehide and on unmount, and calls onEnded', async () => {
    const onProgress = vi.fn()
    const onEnded = vi.fn()
    await open({ onProgress, onEnded })
    await loaded()
    f().currentTime = 100
    await fire('ended')
    expect(onEnded).toHaveBeenCalledTimes(1)
    expect(onProgress).toHaveBeenLastCalledWith(100, 100)
    f().currentTime = 60
    await fire('pagehide', window)
    expect(onProgress).toHaveBeenLastCalledWith(60, 100)
    expect(onProgress).toHaveBeenCalledTimes(2)
    await ui.unmount()
    expect(onProgress).toHaveBeenCalledTimes(3)
    // The listener is gone.
    await fire('pagehide', window)
    expect(onProgress).toHaveBeenCalledTimes(3)
    ui = mount()
  })

  it('ends without callbacks', async () => {
    await open()
    await loaded()
    await fire('ended')
    await fire('pause')
  })

  it('seeks through the handle and reports the time', async () => {
    const ref = createRef<PlayerHandle>()
    await open({}, ref)
    expect(ref.current!.time()).toBe(0)
    act(() => ref.current!.seek(33))
    expect(f().currentTime).toBe(33)
    expect(play).toHaveBeenCalledTimes(1)
    expect(ref.current!.time()).toBe(33)
    play.mockImplementationOnce(() => Promise.reject(new Error('blocked')))
    act(() => ref.current!.seek(-4))
    expect(f().currentTime).toBe(0)
    await ui.unmount()
    // Without the media element, the handle does nothing.
    expect(ref.current).toBeNull()
    ui = mount()
  })
})

describe('SponsorBlock', () => {
  const sponsor = [
    { start: 10, end: 20, category: 'sponsor' },
    { start: 50, end: 60, category: 'mystery' },
  ]

  it('skips segments once each while playing, with Undo', async () => {
    const notify = vi.fn()
    await open({ sponsor, sponsorMode: 'skip', notify })
    await loaded()
    expect(ui.$$('.seek-sponsor').map((s) => [s.className, s.style.left, s.style.width])).toEqual([
      ['seek-sponsor sponsor', '10%', '10%'],
      ['seek-sponsor mystery', '50%', '10%'],
    ])
    // Paused: no skip.
    f().currentTime = 12
    await fire('timeupdate')
    expect(f().currentTime).toBe(12)
    await ui.click(label('Play (k)'))
    await fire('timeupdate')
    expect(f().currentTime).toBe(20)
    expect(notify).toHaveBeenCalledWith('Skipped sponsor', { label: 'Undo', run: expect.any(Function) })
    act(() => notify.mock.calls[0][1].run())
    expect(f().currentTime).toBe(12)
    // Undone segments aren't skipped again.
    await fire('timeupdate')
    expect(f().currentTime).toBe(12)
    // The last half second of a segment isn't skipped.
    f().currentTime = 59.6
    await fire('timeupdate')
    expect(f().currentTime).toBe(59.6)
    f().currentTime = 55
    await fire('timeupdate')
    expect(f().currentTime).toBe(60)
    expect(notify).toHaveBeenLastCalledWith('Skipped segment', expect.anything())
    expect(notify).toHaveBeenCalledTimes(2)
    // Outside segments nothing happens.
    f().currentTime = 30
    await fire('timeupdate')
    expect(f().currentTime).toBe(30)
  })

  it('skips without a notify callback, and Undo after unmount does nothing', async () => {
    const notify = vi.fn()
    await open({ sponsor, sponsorMode: 'skip' })
    await ui.click(label('Play (k)'))
    f().currentTime = 15
    await fire('timeupdate')
    expect(f().currentTime).toBe(20)
    await open({ sponsor, sponsorMode: 'skip', notify })
    f().currentTime = 51
    await fire('timeupdate')
    const undo = notify.mock.calls[0][1].run
    await ui.unmount()
    undo()
    ui = mount()
  })

  it('names every category', async () => {
    const names: [string, string][] = [
      ['selfpromo', 'self-promotion'],
      ['interaction', 'reminder to subscribe'],
      ['intro', 'intro'],
      ['outro', 'credits'],
      ['preview', 'preview'],
      ['music_offtopic', 'non-music section'],
      ['filler', 'filler'],
    ]
    const notify = vi.fn()
    await open({
      sponsor: names.map(([category], i) => ({ start: i * 10, end: i * 10 + 5, category })),
      sponsorMode: 'skip',
      notify,
    })
    await ui.click(label('Play (k)'))
    for (let i = 0; i < names.length; i++) {
      f().currentTime = i * 10 + 1
      await fire('timeupdate')
    }
    expect(notify.mock.calls.map((c) => c[0])).toEqual(names.map(([, name]) => 'Skipped ' + name))
  })

  it('only marks segments in mark mode, and hides them when off', async () => {
    const notify = vi.fn()
    await open({ sponsor, sponsorMode: 'mark', notify })
    await loaded()
    expect(ui.$$('.seek-sponsor')).toHaveLength(2)
    await ui.click(label('Play (k)'))
    f().currentTime = 12
    await fire('timeupdate')
    expect(f().currentTime).toBe(12)
    expect(notify).not.toHaveBeenCalled()
    await open({ sponsor, sponsorMode: 'off', notify })
    expect(ui.$$('.seek-sponsor')).toHaveLength(0)
  })
})

describe('Media Session', () => {
  type Handler = MediaSessionActionHandler | null
  let session: { metadata: unknown; setActionHandler: ReturnType<typeof vi.fn> }
  const handler = (action: string) =>
    session.setActionHandler.mock.calls.filter((c) => c[0] === action).at(-1)![1] as Handler
  beforeEach(() => {
    session = { metadata: null, setActionHandler: vi.fn() }
    Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: session })
    vi.stubGlobal(
      'MediaMetadata',
      class {
        constructor(public init: MediaMetadataInit) {}
      },
    )
  })
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'mediaSession')
  })

  it('sets the metadata and the media key handlers, and clears them', async () => {
    const onNext = vi.fn()
    await open({ onNext })
    expect((session.metadata as { init: MediaMetadataInit }).init).toEqual({
      title: 'A talk',
      artist: 'Channel',
      artwork: [{ src: base.poster, sizes: '1280x720', type: 'image/jpeg' }],
    })
    expect(session.setActionHandler.mock.calls.map((c) => c[0])).toEqual([
      'play',
      'pause',
      'seekbackward',
      'seekforward',
      'seekto',
      'nexttrack',
    ])
    await loaded()
    const details = (d: Partial<MediaSessionActionDetails>) => d as MediaSessionActionDetails
    act(() => handler('play')!(details({ action: 'play' })))
    expect(play).toHaveBeenCalledTimes(1)
    act(() => handler('pause')!(details({ action: 'pause' })))
    expect(pause).toHaveBeenCalledTimes(1)
    f().currentTime = 50
    act(() => handler('seekbackward')!(details({ action: 'seekbackward' })))
    expect(f().currentTime).toBe(40)
    act(() => handler('seekbackward')!(details({ action: 'seekbackward', seekOffset: 5 })))
    expect(f().currentTime).toBe(35)
    act(() => handler('seekforward')!(details({ action: 'seekforward' })))
    expect(f().currentTime).toBe(45)
    act(() => handler('seekforward')!(details({ action: 'seekforward', seekOffset: 15 })))
    expect(f().currentTime).toBe(60)
    act(() => handler('seekto')!(details({ action: 'seekto', seekTime: 7 })))
    expect(f().currentTime).toBe(7)
    act(() => handler('seekto')!(details({ action: 'seekto' })))
    expect(f().currentTime).toBe(7)
    act(() => handler('nexttrack')!(details({ action: 'nexttrack' })))
    expect(onNext).toHaveBeenCalledTimes(1)
    session.setActionHandler.mockClear()
    await ui.unmount()
    expect(session.setActionHandler.mock.calls).toEqual(
      ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'nexttrack'].map((a) => [a, null]),
    )
    ui = mount()
  })

  it('has no artwork without a poster and skips actions the browser refuses', async () => {
    session.setActionHandler.mockImplementation((action: string) => {
      if (action === 'seekto' || action === 'nexttrack') throw new Error('unsupported')
    })
    await open({ poster: undefined })
    expect((session.metadata as { init: MediaMetadataInit }).init.artwork).toEqual([])
    act(() => handler('nexttrack')!({ action: 'nexttrack' }))
    await ui.unmount()
    expect(session.setActionHandler).toHaveBeenCalledWith('nexttrack', null)
    ui = mount()
  })

  it('does nothing without MediaMetadata', async () => {
    vi.stubGlobal('MediaMetadata', undefined)
    await open()
    expect(session.setActionHandler).not.toHaveBeenCalled()
    expect(session.metadata).toBeNull()
  })
})
