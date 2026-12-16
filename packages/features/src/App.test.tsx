// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import App from './App'

vi.mock('../../ui/src/Shell', () => ({
  Brand: () => null,
  Shell: ({ children }: { children: ReactNode }) => children,
  Dialog: () => null,
}))
vi.mock('./drive/Drive', () => ({ Drive: () => 'My files' }))
vi.mock('./preview/Viewer', () => ({ Viewer: () => null }))
vi.mock('./git/Repository', () => ({ Repository: () => null }))
vi.mock('../../editors/src/Editors', () => ({ Editors: () => null }))
vi.mock('./Settings', () => ({ Settings: () => null }))

it('opens the workspace in the same renderer once desktop OAuth finishes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let finish!: (url: string) => void
  const auth = new Promise<string>((resolve) => {
    finish = resolve
  })
  let instance = ''
  const connect = vi.fn(async () => (instance = await auth))
  window.desktop = { connect, instance: async () => instance, logout: vi.fn(), sync: vi.fn() }
  const fetch = vi.fn(async () => Response.json({ items: [] }))
  vi.stubGlobal('fetch', fetch)
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(async () => root.render(<App />))
    const url = 'http://localhost:3100'
    container.querySelector('input')!.value = url
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(connect).toHaveBeenCalledWith(url)
    expect(fetch).not.toHaveBeenCalled()
    await act(async () => finish(url))
    expect(fetch).toHaveBeenCalledWith('/api/v1/items', expect.anything())
    expect(container.textContent).toContain('My files')
    expect(container.querySelector('form')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    delete window.desktop
    vi.unstubAllGlobals()
  }
})
