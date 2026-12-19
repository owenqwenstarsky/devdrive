// @vitest-environment jsdom
// Video descriptions: timestamp parsing, splitting into text, links and timestamps, and the rendered nodes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '../dom.test-utils'
import { Description, seconds, tokens } from './description'

describe('seconds', () => {
  it('reads minutes and hours', () => {
    expect(seconds('0:05')).toBe(5)
    expect(seconds('12:34')).toBe(754)
    expect(seconds('1:23:45')).toBe(5025)
  })
})

describe('tokens', () => {
  it('splits text, links and timestamps', () => {
    expect(tokens('Intro 0:00 then https://example.com/a?b=1 and 1:02:03 end')).toEqual([
      { text: 'Intro ' },
      { time: 0, label: '0:00' },
      { text: ' then ' },
      { url: 'https://example.com/a?b=1' },
      { text: ' and ' },
      { time: 3723, label: '1:02:03' },
      { text: ' end' },
    ])
  })
  it('leaves trailing punctuation out of links', () => {
    expect(tokens('See (http://x.io/page).')).toEqual([
      { text: 'See (' },
      { url: 'http://x.io/page' },
      { text: ').' },
    ])
  })
  it('ignores digits that are not timestamps', () => {
    expect(tokens('Version 12:345, ratio 1:2, 1:23:45:67 and 2026')).toEqual([
      { text: 'Version 12:345, ratio 1:2, 1:23:45:67 and 2026' },
    ])
  })
  it('handles text that starts with a token and empty text', () => {
    expect(tokens('3:15')).toEqual([{ time: 195, label: '3:15' }])
    expect(tokens('')).toEqual([])
  })
})

describe('Description', () => {
  let ui: ReturnType<typeof mount>
  beforeEach(() => {
    ui = mount()
  })
  afterEach(async () => {
    await ui.unmount()
    vi.unstubAllGlobals()
  })

  it('renders links that open safely in a new tab without the scheme', async () => {
    await ui.render(<Description text="Go to https://www.example.com/x now" />)
    const a = ui.$<HTMLAnchorElement>('.description a')!
    expect(a.getAttribute('href')).toBe('https://www.example.com/x')
    expect(a.target).toBe('_blank')
    expect(a.rel).toBe('noreferrer noopener')
    expect(a.textContent).toBe('example.com/x')
    expect(ui.$('.description')!.textContent).toBe('Go to example.com/x now')
  })

  it('makes timestamps seek when it can', async () => {
    const seek = vi.fn()
    await ui.render(<Description text="Chorus at 1:05" seek={seek} />)
    const stamp = ui.byText('1:05')!
    expect(stamp.className).toBe('timestamp')
    expect(stamp.type).toBe('button')
    await ui.click(stamp)
    expect(seek).toHaveBeenCalledWith(65)
  })

  it('shows timestamps as text without seek', async () => {
    await ui.render(<Description text="Chorus at 1:05" />)
    expect(ui.$('button')).toBeNull()
    expect(ui.$('.description')!.textContent).toBe('Chorus at 1:05')
  })

  it('never parses the text as HTML', async () => {
    await ui.render(<Description text={'<b>bold</b> <img src=x onerror=alert(1)>'} />)
    expect(ui.$('b')).toBeNull()
    expect(ui.$('img')).toBeNull()
    expect(ui.$('.description')!.textContent).toContain('<b>bold</b>')
  })
})
