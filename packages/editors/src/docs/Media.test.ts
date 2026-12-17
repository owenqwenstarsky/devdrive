// Image by URL: plain http images are mixed content on a secure page (https sites and the desktop
// app's drive://app origin) and would not load, so they are refused there.
import { describe, expect, it } from 'vitest'
import { imageUrlIssue } from './Media'

describe('imageUrlIssue', () => {
  it('accepts https everywhere', () => {
    expect(imageUrlIssue('https://example.com/a.png', 'https:')).toBeNull()
    expect(imageUrlIssue('  https://example.com/a.png  ', 'drive:')).toBeNull()
    expect(imageUrlIssue('https://example.com/a.png', 'http:')).toBeNull()
  })

  it('refuses http on a secure page and says the address must start with https://', () => {
    for (const protocol of ['https:', 'drive:']) {
      const issue = imageUrlIssue('http://example.com/a.png', protocol)
      expect(issue).toMatch(/starts with https:\/\//)
      expect(issue).toMatch(/blocked/)
    }
  })

  it('accepts http only when the page itself is http', () => {
    expect(imageUrlIssue('http://example.com/a.png', 'http:')).toBeNull()
  })

  it('refuses other schemes and invalid addresses', () => {
    expect(imageUrlIssue('', 'https:')).toBe('Enter an image address')
    expect(imageUrlIssue('ftp://example.com/a.png', 'https:')).toBe(
      'Use an address that starts with https://',
    )
    expect(imageUrlIssue('data:image/png;base64,AAAA', 'http:')).toBe(
      'Use an address that starts with https:// or http://',
    )
    expect(imageUrlIssue('example.com/a.png', 'https:')).toBe('That is not a valid web address')
  })

  it('treats an unknown page (no location) as secure', () => {
    expect(typeof location).toBe('undefined')
    expect(imageUrlIssue('http://example.com/a.png')).toMatch(/starts with https:\/\//)
  })
})
