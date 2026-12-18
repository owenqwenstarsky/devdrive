// @vitest-environment node
// The preload bridge: the renderer only gets these two objects, and each method maps to exactly one
// IPC channel and operation that the main process validates (see main.ts).
import { expect, test, vi } from 'vitest'
import type { Desktop } from '../../../packages/contracts/src/client'
import type { DesktopEditorCache } from '../../../packages/editors/src/collab/offline'

const exposed = vi.hoisted(() => new Map<string, unknown>())
const invoke = vi.hoisted(() => vi.fn(async (...args: unknown[]) => args))
const listeners = vi.hoisted(() => new Map<string, Set<(...args: unknown[]) => void>>())
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (key: string, api: unknown) => exposed.set(key, api) },
  ipcRenderer: {
    invoke,
    on: (channel: string, fn: (...args: unknown[]) => void) =>
      listeners.set(channel, (listeners.get(channel) ?? new Set()).add(fn)),
    removeListener: (channel: string, fn: (...args: unknown[]) => void) =>
      listeners.get(channel)?.delete(fn),
  },
}))

await import('./preload')

test('exposes only the desktop and editor cache bridges', () => {
  expect([...exposed.keys()]).toEqual(['desktop', 'desktopEditorCache'])
})

test('desktop calls go through the drive channel', async () => {
  const desktop = exposed.get('desktop') as Desktop
  await desktop.instance()
  await desktop.connect('https://drive.example', 'Work')
  await desktop.logout()
  await desktop.logout('https://other.example')
  await desktop.servers!()
  await desktop.switchServer!('https://other.example')
  await desktop.renameServer!('https://other.example', 'Home')
  await desktop.sync(['f1'], true)
  await desktop.agents!('setup', 'codex')
  await desktop.update!()
  await desktop.update!('install')
  expect(invoke.mock.calls).toEqual([
    ['drive', 'instance'],
    ['drive', 'connect', 'https://drive.example', 'Work'],
    ['drive', 'logout', undefined],
    ['drive', 'logout', 'https://other.example'],
    ['drive', 'servers'],
    ['drive', 'switch', 'https://other.example'],
    ['drive', 'rename', 'https://other.example', 'Home'],
    ['drive', 'sync', ['f1'], true],
    ['drive', 'agents', 'setup', 'codex'],
    ['drive', 'update', undefined],
    ['drive', 'update', 'install'],
  ])
})

test('update events reach the listener without the IPC event, until it unsubscribes', () => {
  const desktop = exposed.get('desktop') as Desktop
  const heard = vi.fn()
  const stop = desktop.onUpdate!(heard)
  const update = { current: '0.1.57', state: 'idle' }
  for (const fn of listeners.get('update')!) fn({ sender: 'ipc' }, update)
  expect(heard.mock.calls).toEqual([[update]])
  stop()
  expect(listeners.get('update')!.size).toBe(0)
})

test('reports the platform and forwards full screen changes until the listener unsubscribes', () => {
  const desktop = exposed.get('desktop') as Desktop
  expect(desktop.platform).toBe(process.platform)
  const heard = vi.fn()
  const stop = desktop.onWindow!(heard)
  for (const fn of listeners.get('window')!) fn({ sender: 'ipc' }, { fullScreen: true })
  expect(heard.mock.calls).toEqual([[{ fullScreen: true }]])
  stop()
  expect(listeners.get('window')!.size).toBe(0)
})

test('editor cache calls go through the editor-cache channel', async () => {
  invoke.mockClear()
  const cache = exposed.get('desktopEditorCache') as DesktopEditorCache
  const entry = { session: 's', updated: 1 }
  await cache.get('acct', 'item')
  await cache.put('acct', 'item', entry)
  await cache.delete('acct', 'item', 's')
  await cache.list('acct')
  await cache.clear('acct')
  expect(invoke.mock.calls).toEqual([
    ['editor-cache', 'get', 'acct', 'item'],
    ['editor-cache', 'put', 'acct', 'item', entry],
    ['editor-cache', 'delete', 'acct', 'item', 's'],
    ['editor-cache', 'list', 'acct'],
    ['editor-cache', 'clear', 'acct'],
  ])
})
