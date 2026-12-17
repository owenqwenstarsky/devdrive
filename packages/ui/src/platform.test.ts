// @vitest-environment jsdom
// Platform helpers under the conditions real browsers and the desktop renderer produce: no async
// clipboard (plain HTTP), a refused clipboard (permission), storage that throws, and drive://app.
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import {
  copyText,
  copyTextFallback,
  DOWNLOAD_URL_LIFETIME,
  downloadBlob,
  initialInstanceOrigin,
  instanceOrigin,
  readStored,
  removeStored,
  webStorage,
  writeStored,
} from './platform'

const execCommand = vi.fn<(command: string) => boolean>()
let copiedByCommand: string | null = null

beforeEach(() => {
  copiedByCommand = null
  execCommand.mockReset()
  // jsdom has no copy command: record what the hidden textarea held when "copy" ran.
  execCommand.mockImplementation((command) => {
    if (command !== 'copy') return false
    const el = document.activeElement as HTMLTextAreaElement | null
    copiedByCommand = el?.tagName === 'TEXTAREA' ? el.value : null
    return copiedByCommand !== null
  })
  Object.defineProperty(document, 'execCommand', {
    value: execCommand,
    configurable: true,
    writable: true,
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  delete (window as { desktop?: unknown }).desktop
})

const stubClipboard = (clipboard: Partial<Clipboard> | undefined) =>
  vi.stubGlobal('navigator', { ...navigator, clipboard })

describe('copyText', () => {
  test('uses the async clipboard when it works', async () => {
    const writeText = vi.fn(async () => {})
    stubClipboard({ writeText })
    expect(await copyText('https://drive.example/git/a.git')).toBe(true)
    expect(writeText).toHaveBeenCalledWith('https://drive.example/git/a.git')
    expect(execCommand).not.toHaveBeenCalled()
  })

  test('falls back to the copy command when navigator.clipboard is missing (plain HTTP)', async () => {
    stubClipboard(undefined)
    expect(await copyText('clone me')).toBe(true)
    expect(copiedByCommand).toBe('clone me')
    expect(document.querySelector('textarea')).toBeNull()
  })

  test('falls back when the clipboard refuses the write (permission denied)', async () => {
    stubClipboard({
      writeText: vi.fn(async () => {
        throw new DOMException(
          "Failed to execute 'writeText' on 'Clipboard': Write permission denied.",
          'NotAllowedError',
        )
      }),
    })
    expect(await copyText('denied')).toBe(true)
    expect(copiedByCommand).toBe('denied')
  })

  test('resolves false, without rejecting, when every route is refused', async () => {
    stubClipboard({ writeText: vi.fn(async () => Promise.reject(new Error('denied'))) })
    execCommand.mockImplementation(() => false)
    await expect(copyText('x')).resolves.toBe(false)
    execCommand.mockImplementation(() => {
      throw new Error('not supported')
    })
    await expect(copyText('x')).resolves.toBe(false)
    expect(document.querySelector('textarea')).toBeNull()
  })

  test('copies from inside an open modal dialog and restores focus', () => {
    const dialog = document.createElement('dialog')
    dialog.setAttribute('open', '')
    const button = document.createElement('button')
    dialog.appendChild(button)
    document.body.appendChild(dialog)
    button.focus()
    let host: Element | null = null
    execCommand.mockImplementation(() => {
      host = document.activeElement?.parentElement ?? null
      return true
    })
    expect(copyTextFallback('in dialog')).toBe(true)
    expect(host).toBe(dialog)
    expect(document.activeElement).toBe(button)
  })
})

describe('downloadBlob', () => {
  test('clicks an attached anchor and revokes the URL only after the download started', () => {
    vi.useFakeTimers()
    const create = vi.fn(() => 'blob:drive://app/1')
    const revoke = vi.fn()
    const original = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL }
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke })
    onTestFinished(() => void Object.assign(URL, original))
    let attached = false
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      attached = this.isConnected
      expect(this.download).toBe('report.csv')
      expect(this.href).toBe('blob:drive://app/1')
    })
    expect(downloadBlob(new Blob(['a,b']), 'report.csv')).toBe(true)
    expect(click).toHaveBeenCalledOnce()
    expect(attached).toBe(true)
    expect(document.querySelector('a')).toBeNull()
    vi.advanceTimersByTime(1000)
    expect(revoke).not.toHaveBeenCalled()
    vi.advanceTimersByTime(DOWNLOAD_URL_LIFETIME)
    expect(revoke).toHaveBeenCalledWith('blob:drive://app/1')
  })
})

describe('downloadBlob failures', () => {
  test('reports false where object URLs are missing or refused', () => {
    const original = URL.createObjectURL
    onTestFinished(() => void Object.assign(URL, { createObjectURL: original }))
    Object.assign(URL, { createObjectURL: undefined })
    expect(downloadBlob(new Blob(['a']), 'a.txt')).toBe(false)
    Object.assign(URL, {
      createObjectURL: () => {
        throw new Error('Blob too large')
      },
    })
    expect(downloadBlob(new Blob(['a']), 'a.txt')).toBe(false)
    expect(document.querySelector('a')).toBeNull()
  })

  test('reports a refused click and still cleans up the anchor and URL', () => {
    vi.useFakeTimers()
    const revoke = vi.fn()
    const original = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL }
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: revoke })
    onTestFinished(() => void Object.assign(URL, original))
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('Blocked')
    })
    expect(downloadBlob(new Blob(['a']), 'a.txt')).toBe(false)
    expect(document.querySelector('a')).toBeNull()
    vi.advanceTimersByTime(DOWNLOAD_URL_LIFETIME)
    expect(revoke).toHaveBeenCalledWith('blob:x')
  })
})

describe('storage', () => {
  test('reads nothing when a stored value cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Denied', 'SecurityError')
    })
    expect(readStored('layout', 'session')).toBeNull()
  })

  test('reads and writes when storage works', () => {
    expect(writeStored('layout', 'list')).toBe(true)
    expect(readStored('layout')).toBe('list')
    removeStored('layout')
    expect(readStored('layout')).toBeNull()
  })

  test('never throws when the browser refuses storage access', () => {
    const denied = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError')
    }
    const local = Object.getOwnPropertyDescriptor(window, 'localStorage')
    Object.defineProperty(window, 'localStorage', { get: denied, configurable: true })
    try {
      expect(webStorage('local')).toBeNull()
      expect(readStored('layout')).toBeNull()
      expect(writeStored('layout', 'grid')).toBe(false)
      expect(() => removeStored('layout')).not.toThrow()
    } finally {
      if (local) Object.defineProperty(window, 'localStorage', local)
    }
  })

  test('reports a full store as a failed write', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })
    expect(writeStored('k', 'v', 'session')).toBe(false)
  })
})

describe('instance origin', () => {
  test('is the page origin on the web', async () => {
    expect(initialInstanceOrigin()).toBe(location.origin)
    expect(await instanceOrigin()).toBe(location.origin)
  })

  test('is the connected instance in the desktop app, not drive://app', async () => {
    window.desktop = {
      instance: async () => 'https://drive.example.com/',
      connect: vi.fn(),
      logout: vi.fn(),
      sync: vi.fn(),
    }
    expect(initialInstanceOrigin()).toBe('')
    expect(await instanceOrigin()).toBe('https://drive.example.com')
  })

  test('falls back to the page origin when the desktop bridge fails', async () => {
    window.desktop = {
      instance: async () => {
        throw new Error('Invalid caller')
      },
      connect: vi.fn(),
      logout: vi.fn(),
      sync: vi.fn(),
    }
    expect(await instanceOrigin()).toBe(location.origin)
  })
})
