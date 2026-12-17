// File-kind dispatcher: creates the editor session for the open file and renders the kind editor
// inside the shared shell. The route in packages/features/src/App.tsx is keyed by item ID, so each
// file gets a fresh session; drafts, recovery, history and saving live in session/.
import { useEffect, useMemo, type ComponentType } from 'react'
import type { Open } from '../../features/src/App'
import { DocEditor } from './docs/Editor'
import { Workbook } from './sheets/Workbook'
import { SlidesEditor } from './slides/Editor'
import { diffDocs } from './docs/diff'
import { diffSheets } from './sheets/diff'
import { diffSlides } from './slides/diff'
import type { DocFile, NativeFile, SheetFile, SlidesFile } from './model/v2'
import type { DiffResult } from './session/diff'
import type { EditorHost, KindEditorProps } from './session/types'
import { useEditorSession } from './session/useEditorSession'
import { EditorShell, type ThreadsRender } from './shell/EditorShell'
import { Threads } from './review/Threads'

const editors: Record<string, ComponentType<KindEditorProps<NativeFile>>> = {
  doc: DocEditor as unknown as ComponentType<KindEditorProps<NativeFile>>,
  sheet: Workbook as unknown as ComponentType<KindEditorProps<NativeFile>>,
  slides: SlidesEditor as unknown as ComponentType<KindEditorProps<NativeFile>>,
}

/** Per-kind version comparison for the History panel. */
export function diffFiles(kind: string, a: NativeFile, b: NativeFile): DiffResult {
  if (kind === 'doc') return diffDocs(a as DocFile, b as DocFile)
  if (kind === 'sheet') return diffSheets(a as SheetFile, b as SheetFile)
  return diffSlides(a as SlidesFile, b as SlidesFile)
}

const viewNames: Record<string, string> = {
  files: 'All files',
  recent: 'Recent',
  starred: 'Starred',
  shared: 'Shared',
  repositories: 'Repositories',
}

/** Where Back returns: the Drive location the file was opened from, else its containing folder. */
export function backTarget(props: Pick<Open, 'x' | 's' | 'back'>) {
  const url = props.back || '/files/' + (props.x.parent ?? '')
  const [view = 'files', id] = url.split('/').filter(Boolean)
  if (view !== 'files') return { url, label: 'Back to ' + (viewNames[view] ?? 'Drive') }
  const folder = id ? props.s.items.find((i) => i.id === id && i.kind === 'folder') : undefined
  return { url, label: 'Back to ' + (folder?.name ?? 'All files') }
}

/**
 * Review threads panel. Anchoring a comment to unsaved content saves a version first (or flushes a
 * live session) so the comment points at content others can see.
 */
const threads: ThreadsRender = ({ anchors, reload, snap, controller }) => (
  <Threads
    host={controller.host}
    comments={snap.detail?.comments ?? []}
    caps={snap.caps}
    members={snap.detail?.members ?? []}
    anchors={anchors}
    head={snap.base}
    reload={reload}
    flush={async () => {
      const current = controller.getSnapshot()
      // Live rooms are already shared: flushing pending edits is enough. Private work needs a version.
      if (current.live) await controller.flushLive()
      else if (current.dirty) await controller.saveVersion()
      // Let React re-render so the panel reads the new head.
      await new Promise((resolve) => setTimeout(resolve, 0))
    }}
  />
)

export function Editors(props: Open) {
  const { x, s, go, run, refresh, share } = props
  const host = useMemo<EditorHost>(
    () => ({ item: x, state: s, go, run, refresh, share }),
    [x, s, go, run, refresh, share],
  )
  const controller = useEditorSession(host, { diff: diffFiles })
  // Mounted files: a newer version in the folder listing means the host changed the file.
  useEffect(() => {
    if (x.mount) controller.noticeHostChange(x.head)
  }, [controller, x.mount, x.head])
  const Editor = editors[x.kind] ?? editors.doc
  return (
    <EditorShell
      host={host}
      controller={controller}
      back={backTarget(props)}
      Editor={Editor}
      threads={threads}
    />
  )
}
