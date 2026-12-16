// v1 editor data shapes shared by the extracted editors.
import type { Open } from '../../../features/src/App'
export type Sheet = { name: string; cells: Record<string, string>; bold: string[]; chart: boolean }
export type Shape = {
  text: string
  x: number
  y: number
  width: number
  size: number
  color: string
  image?: string
  box?: boolean
}
export type Slide = { nodes: Shape[]; notes: string; bg: string; fade: boolean }
export type Data = { kind: string; version: number; doc?: object; sheets: Sheet[]; slides: Slide[] }
export const sheet = (name: string): Sheet => ({ name, cells: {}, bold: [], chart: false })
export const slide = (): Slide => ({ nodes: [], notes: '', bg: '#fffaf0', fade: true })
export function download(text: string, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
export type Tool = { data: Data; change: (p: Partial<Data>) => void; props: Open }
