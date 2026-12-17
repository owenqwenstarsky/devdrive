// The site editor's preview frame page: it asks its parent for the rendered draft and replaces itself
// with it. Its script runs here against stand-ins for the frame's window and document.
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { PREVIEW_PAGE, PREVIEW_READY, PREVIEW_RENDER } from './preview'

const script = /<script>([\s\S]*)<\/script>/.exec(PREVIEW_PAGE)![1]

function load(framed = true) {
  const listeners: ((e: { source: unknown; data: unknown }) => void)[] = []
  const written: string[] = []
  const document = {
    open: vi.fn(() => written.push('open')),
    write: vi.fn((html: string) => written.push(html)),
    close: vi.fn(() => written.push('close')),
  }
  const self: Record<string, unknown> = {}
  const parent = framed ? { postMessage: vi.fn() } : self
  Object.assign(self, {
    parent,
    document,
    addEventListener: (type: string, fn: (typeof listeners)[number]) => {
      expect(type).toBe('message')
      listeners.push(fn)
    },
  })
  self.window = self
  runInNewContext(script, self)
  const send = (source: unknown, data: unknown) => listeners.forEach((fn) => fn({ source, data }))
  return { parent, written, send }
}

describe('preview page', () => {
  it('asks its parent for the draft and writes it as the whole document', () => {
    const { parent, written, send } = load()
    expect((parent as { postMessage: ReturnType<typeof vi.fn> }).postMessage).toHaveBeenCalledWith(
      { type: PREVIEW_READY },
      '*',
    )
    send(parent, { type: PREVIEW_RENDER, html: '<!doctype html><p>Hi</p>' })
    expect(written).toEqual(['open', '<!doctype html><p>Hi</p>', 'close'])
  })

  it('ignores other senders and other messages', () => {
    const { parent, written, send } = load()
    send({}, { type: PREVIEW_RENDER, html: '<p>Not the editor</p>' })
    send(parent, { type: 'other', html: '<p>x</p>' })
    send(parent, { type: PREVIEW_RENDER, html: 42 })
    send(parent, null)
    expect(written).toEqual([])
  })

  it('does nothing when opened on its own rather than in a frame', () => {
    const { written, send, parent } = load(false)
    send(parent, { type: PREVIEW_RENDER, html: '<p>x</p>' })
    expect(written).toEqual([])
  })

  it('is a complete document with a doctype and charset', () => {
    expect(PREVIEW_PAGE.startsWith('<!doctype html>')).toBe(true)
    expect(PREVIEW_PAGE).toContain('<meta charset="utf-8">')
  })
})
