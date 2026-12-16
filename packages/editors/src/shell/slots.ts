// Shell regions that kind editors contribute to: the bottom status bar, the single right panel
// (threads, history or properties), and find/replace. The shell (EditorShell) provides the context.
import { createContext, useContext, useEffect, useRef, type ComponentType, type ReactNode } from 'react'

export type PanelSpec = {
  /** 'properties', 'outline', 'chart', 'theme', ... ('threads' and 'history' belong to the shell). */
  id: string
  title: string
  icon?: ComponentType<{ size?: number | string }>
  render: () => ReactNode
  /** Panels with `side: 'left'` dock on the left (outline, filmstrip); default right. */
  side?: 'left' | 'right'
}

export type FindOptions = { caseSensitive: boolean; wholeWord: boolean; regex?: boolean }
/** Editor-specific find/replace. The shell's FindReplace bar drives it. */
export type FindAdapter = {
  /** Run a search; returns match count. Highlights matches. */
  search: (query: string, options: FindOptions) => number
  /** Index of the current match (0-based), or -1. */
  current: () => number
  /** Move to the next/previous match, scrolling it into view. */
  next: () => void
  previous: () => void
  /** Replace the current match, then move to the next. */
  replace?: (replacement: string) => void
  /** Replace all matches as one undo step; returns the number replaced. */
  replaceAll?: (replacement: string) => number
  /** Clear highlights. */
  clear: () => void
}

export type ShellSlots = {
  setStatus: (owner: string, content: ReactNode | null) => void
  registerPanel: (panel: PanelSpec) => () => void
  openPanel: (id: string | null) => void
  activePanel: string | null
  setFind: (adapter: FindAdapter | null) => void
  /** Open the find bar (optionally in replace mode). */
  openFind: (replace?: boolean) => void
  /** Show a transient, non-blocking message (for example what a paste transformed). */
  notify: (message: string, action?: { label: string; run: () => void }) => void
  /**
   * Open the Drive asset picker (images by default). Resolves with the chosen asset, or null when
   * cancelled. Optional: absent outside the editor shell.
   */
  pickAsset?: (options?: PickAssetOptions) => Promise<PickedAsset | null>
}

export type PickAssetOptions = { accept?: 'image' | 'any'; title?: string }
/** A Drive item chosen in the asset picker, resolved by ID with the viewer's permissions. */
export type PickedAsset = { id: string; name: string; head: number; kind?: string }

const noop = () => {}
export const SlotsContext = createContext<ShellSlots>({
  setStatus: noop,
  registerPanel: () => noop,
  openPanel: noop,
  activePanel: null,
  setFind: noop,
  openFind: noop,
  notify: noop,
})

export const useSlots = () => useContext(SlotsContext)

/** Open the shell's asset picker; resolves null when unavailable or cancelled. */
export function usePickAsset() {
  const { pickAsset } = useSlots()
  return (options?: PickAssetOptions) => (pickAsset ? pickAsset(options) : Promise.resolve(null))
}

/** Show content in the status bar while the caller is mounted. */
export function useStatus(owner: string, content: ReactNode | null) {
  const { setStatus } = useSlots()
  useEffect(() => setStatus(owner, content))
  useEffect(() => () => setStatus(owner, null), [owner, setStatus])
}

/** Register a panel while the caller is mounted. `render` always uses the latest closure. */
export function usePanel(panel: PanelSpec) {
  const { registerPanel } = useSlots()
  const latest = useRef(panel)
  latest.current = panel
  useEffect(
    () => registerPanel({ ...panel, render: () => latest.current.render() }),
    [registerPanel, panel.id, panel.title, panel.side],
  )
}

/** Register this editor's find adapter while mounted. */
export function useFind(adapter: FindAdapter | null) {
  const { setFind } = useSlots()
  useEffect(() => {
    setFind(adapter)
    return () => setFind(null)
  }, [adapter, setFind])
}
