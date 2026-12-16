import { contextBridge, ipcRenderer } from 'electron'
import type { Desktop } from '../../../packages/contracts/src/client'
const desktop: Desktop = {
  instance: () => ipcRenderer.invoke('drive', 'instance'),
  connect: (url) => ipcRenderer.invoke('drive', 'connect', url),
  logout: () => ipcRenderer.invoke('drive', 'logout'),
  sync: (folders, paused) => ipcRenderer.invoke('drive', 'sync', folders, paused),
}
contextBridge.exposeInMainWorld('desktop', desktop)
