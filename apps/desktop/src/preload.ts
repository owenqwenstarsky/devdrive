import { contextBridge, ipcRenderer } from 'electron'
import type { Desktop } from '../../../packages/contracts/src/client'
import type { DesktopEditorCache } from '../../../packages/editors/src/collab/offline'
const desktop: Desktop = {
  instance: () => ipcRenderer.invoke('drive', 'instance'),
  connect: (url, name) => ipcRenderer.invoke('drive', 'connect', url, name),
  logout: (origin) => ipcRenderer.invoke('drive', 'logout', origin),
  servers: () => ipcRenderer.invoke('drive', 'servers'),
  switchServer: (origin) => ipcRenderer.invoke('drive', 'switch', origin),
  renameServer: (origin, name) => ipcRenderer.invoke('drive', 'rename', origin, name),
  sync: (folders, paused) => ipcRenderer.invoke('drive', 'sync', folders, paused),
  agents: (action, tool) => ipcRenderer.invoke('drive', 'agents', action, tool),
  update: (op) => ipcRenderer.invoke('drive', 'update', op),
  platform: process.platform,
  onWindow(listener) {
    const forward = (_event: unknown, state: Parameters<typeof listener>[0]) => listener(state)
    ipcRenderer.on('window', forward)
    return () => void ipcRenderer.removeListener('window', forward)
  },
  onUpdate(listener) {
    // Only the update itself crosses the bridge, never the IPC event.
    const forward = (_event: unknown, update: Parameters<typeof listener>[0]) => listener(update)
    ipcRenderer.on('update', forward)
    return () => void ipcRenderer.removeListener('update', forward)
  },
}
contextBridge.exposeInMainWorld('desktop', desktop)
// Native editor offline cache (drafts and pending live edits), validated in the main process.
const editorCache: DesktopEditorCache = {
  get: (account, item) => ipcRenderer.invoke('editor-cache', 'get', account, item),
  put: (account, item, entry) => ipcRenderer.invoke('editor-cache', 'put', account, item, entry),
  delete: (account, item, session) =>
    ipcRenderer.invoke('editor-cache', 'delete', account, item, session),
  list: (account) => ipcRenderer.invoke('editor-cache', 'list', account),
  clear: (account) => ipcRenderer.invoke('editor-cache', 'clear', account),
}
contextBridge.exposeInMainWorld('desktopEditorCache', editorCache)
