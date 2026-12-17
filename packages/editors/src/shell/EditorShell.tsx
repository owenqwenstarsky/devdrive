// The editor workspace: file header, menus, toolbar, find bar, work surface with left dock and one
// right panel, bottom status bar, dialogs and notifications. Kind editors render the work surface and
// contribute commands, panels, status and find through the registry and slots contexts.
//
// Layout contract: 44 px file row, 28 px menu row, 40 px toolbar; breakpoints on the editor's own
// width (wide ≥ 1280, medium ≥ 1024, narrow ≥ 720, compact below).
import {
  ArrowLeft,
  Copy,
  Download,
  FileText,
  FolderInput,
  History as HistoryIcon,
  MessageSquare,
  MoreHorizontal,
  Presentation,
  Search,
  Share2,
  Sheet as SheetIcon,
  Star,
  Undo2,
  Redo2,
  Users,
} from 'lucide-react'
import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
} from 'react'
import { flushSync } from 'react-dom'
import type { Item } from '../../../contracts/src/client'
import { Empty, Loading } from '../../../ui/src/Parts'
import { CommandRegistry, RegistryContext, useCommands, type Command } from '../commands/registry'
import { focusInfo } from '../commands/focus'
import { findShortcut } from '../commands/shortcuts'
import type { NativeFile } from '../model/v2'
import { allows } from '../session/permissions'
import { staticSession, type SessionController, type SessionSnapshot } from '../session/useEditorSession'
import type { AnchorAdapter, EditorHost, KindEditorProps, Location } from '../session/types'
import { CommandSearch, ShortcutHelp } from './CommandSearch'
import { FindReplace } from './FindReplace'
import { HistoryPanel, PreviewBar } from './History'
import { ExportPreview, ImportPreview, download } from './ImportPreview'
import { InsertAsset } from './InsertAsset'
import { MenuBar } from './MenuBar'
import { MenuButton, Modal, menuEntries } from './Menu'
import { PanelFrame } from './Panel'
import { RecoveryDialog } from './Recovery'
import { Announcer, SaveStatus, StatusBar, announcement } from './Status'
import { TemplatesDialog } from './Templates'
import { Toolbar } from './Toolbar'
import {
  SlotsContext,
  type FindAdapter,
  type PanelSpec,
  type PickAssetOptions,
  type PickedAsset,
  type ShellSlots,
} from './slots'
import { createStore, useStore, type Store } from './store'

export type ThreadsRender = (props: {
  anchors: AnchorAdapter | null
  reload: () => Promise<void>
  snap: SessionSnapshot
  controller: SessionController
}) => ReactNode

export type EditorShellProps = {
  host: EditorHost
  controller: SessionController
  /** Where Back goes (the folder or view the file was opened from). */
  back: { url: string; label: string }
  Editor: ComponentType<KindEditorProps<NativeFile>>
  /** Review threads panel (rendered as the 'threads' panel). */
  threads?: ThreadsRender
}

type Toast = { id: number; message: string; action?: { label: string; run: () => void } }
type Dialog =
  | { type: 'search' }
  | { type: 'shortcuts' }
  | { type: 'templates' }
  | { type: 'import' }
  | { type: 'export' }
  | { type: 'move' }
  | { type: 'live' }
  | { type: 'notifications' }
  | { type: 'discard' }
  | { type: 'name-version' }
  | { type: 'asset'; options?: PickAssetOptions; resolve: (a: PickedAsset | null) => void }

export type Size = 'wide' | 'medium' | 'narrow' | 'compact'
export const sizeFor = (w: number): Size =>
  w >= 1280 ? 'wide' : w >= 1024 ? 'medium' : w >= 720 ? 'narrow' : 'compact'

const kindIcon = { doc: FileText, sheet: SheetIcon, slides: Presentation } as Record<
  string,
  typeof FileText
>
const linkOf = (x: Pick<Item, 'id' | 'kind'>) =>
  '/' + ({ doc: 'docs', sheet: 'sheets', slides: 'slides' }[x.kind] ?? 'preview') + '/' + x.id
const ZOOMS = ['50', '75', '90', '100', '125', '150', '200']

/** Location restored after a shell-level undo/redo (editors may listen for it). */
export const LOCATION_EVENT = 'editor:location'

class EditorBoundary extends Component<
  { children: ReactNode; onReset: () => void },
  { error: Error | null }
> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Editor crashed', error, info.componentStack)
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <Empty icon={FileText} title="This editor stopped working">
        <p>
          Your changes are kept on this device and as a private draft. Reload the editor to continue.
        </p>
        <button
          onClick={() => {
            this.setState({ error: null })
            this.props.onReset()
          }}
        >
          Reload editor
        </button>
      </Empty>
    )
  }
}

const noopSlots: ShellSlots = {
  setStatus: () => {},
  registerPanel: () => () => {},
  openPanel: () => {},
  activePanel: null,
  setFind: () => {},
  openFind: () => {},
  notify: () => {},
}

export function EditorShell({ host, controller, back, Editor, threads }: EditorShellProps) {
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
  const [registry] = useState(() => new CommandRegistry())
  const [previewRegistry] = useState(() => new CommandRegistry())
  const [stores] = useState(() => ({
    status: createStore(new Map<string, ReactNode>()),
    panels: createStore(new Map<string, PanelSpec>()),
    find: createStore<FindAdapter | null>(null),
    anchors: createStore<AnchorAdapter | null>(null),
    toasts: createStore<Toast[]>([]),
  }))
  const [activePanel, setActivePanel] = useState<string | null>(null)
  const [hiddenLeft, setHiddenLeft] = useState<string[]>([])
  const [find, setFindBar] = useState<null | { replace: boolean; key: number }>(null)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [zoom, setZoom] = useState(100)
  const [size, setSize] = useState<Size>('wide')
  const [editorKey, setEditorKey] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLInputElement>(null)
  const toastId = useRef(0)

  const previewing = !!snap.preview
  registry.can = previewing ? (r) => r === 'view' && snap.caps.view : allows(snap.caps, snap.access)
  registry.readOnlyReason = previewing
    ? 'Previewing version ' + snap.preview!.revision
    : (snap.access.reason ?? 'View only')
  useEffect(() => registry.bump(), [snap.caps, snap.access, previewing])

  const toast = useCallback(
    (message: string, action?: Toast['action']) => {
      const id = ++toastId.current
      stores.toasts.set((list) => [...list.slice(-3), { id, message, action }])
    },
    [stores],
  )
  useEffect(() => {
    if (snap.notice) toast(snap.notice.message)
  }, [snap.notice?.id])

  useLayoutEffect(() => {
    const el = root.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([e]) => setSize(sizeFor(e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const slots = useMemo<ShellSlots>(
    () => ({
      setStatus: (owner, content) =>
        stores.status.set((prev) => {
          if (content === null || content === undefined) {
            if (!prev.has(owner)) return prev
            const m = new Map(prev)
            m.delete(owner)
            return m
          }
          return new Map(prev).set(owner, content)
        }),
      registerPanel: (panel) => {
        stores.panels.set((prev) => new Map(prev).set(panel.id, panel))
        return () =>
          stores.panels.set((prev) => {
            if (prev.get(panel.id) !== panel) return prev
            const m = new Map(prev)
            m.delete(panel.id)
            return m
          })
      },
      openPanel: (id) => {
        const spec = id ? stores.panels.get().get(id) : undefined
        if (spec?.side === 'left') setHiddenLeft((h) => h.filter((x) => x !== id))
        else setActivePanel(id)
      },
      activePanel,
      setFind: (adapter) => stores.find.set(adapter),
      openFind: (replace) => setFindBar({ replace: !!replace, key: Date.now() }),
      notify: toast,
      pickAsset: (options) => new Promise((resolve) => setDialog({ type: 'asset', options, resolve })),
    }),
    [activePanel, stores, toast],
  )
  const setAnchors = useCallback((a: AnchorAdapter | null) => stores.anchors.set(a), [stores])

  /** Run a command after closing whatever opened it, so focus is back in the document. */
  const run = useCallback(
    (c: Command, arg?: string) => {
      void registry.run(c.id, arg).then((ok) => {
        if (!ok) {
          const s = registry.get(c.id)
          const state = s ? registry.state(s) : 'Unavailable'
          if (state !== true) toast(c.label + ': ' + state)
        }
      })
    },
    [registry, toast],
  )
  const closeDialog = () => flushSync(() => setDialog(null))

  // Keyboard shortcuts, routed by focus scope.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const info = focusInfo(e.target)
      if (e.target === document.body || e.target === document.documentElement) info.inEditor = true
      const hit = findShortcut(registry.all(), e, info)
      if (!hit) return
      e.preventDefault()
      const state = registry.state(hit.command)
      if (state !== true) toast(hit.command.label + ': ' + state)
      else void registry.run(hit.command.id)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [registry, toast])

  const item = snap.item
  const KindIcon = kindIcon[item.kind] ?? FileText
  const announce = announcement(snap.save, !!snap.live)

  return (
    <RegistryContext.Provider value={registry}>
      <SlotsContext.Provider value={slots}>
        <div
          ref={root}
          className="editor-root"
          data-editor-root
          data-kind={item.kind}
          data-size={size}
          data-previewing={previewing || undefined}
          style={{ ['--ed-zoom' as string]: zoom / 100 }}
        >
          <ShellCommands
            controller={controller}
            snap={snap}
            host={host}
            stores={stores}
            hasThreads={!!threads}
            activePanel={activePanel}
            hiddenLeft={hiddenLeft}
            zoom={zoom}
            setZoom={setZoom}
            setActivePanel={setActivePanel}
            setHiddenLeft={setHiddenLeft}
            openFind={(replace) => setFindBar({ replace, key: Date.now() })}
            setDialog={setDialog}
            focusTitle={() => {
              title.current?.focus()
              title.current?.select()
            }}
            toast={toast}
          />
          <header className="ed-file">
            <button
              type="button"
              className="flat icon"
              aria-label={back.label}
              title={back.label}
              onClick={() => host.go(back.url)}
            >
              <ArrowLeft />
            </button>
            <KindIcon className="ed-kind" aria-hidden />
            <TitleField
              inputRef={title}
              name={item.name}
              canRename={snap.caps.edit && !previewing}
              onRename={(n) => void controller.rename(n)}
            />
            <button
              type="button"
              className="flat icon ed-secondary"
              aria-label={item.star ? 'Unstar' : 'Star'}
              aria-pressed={item.star}
              title={item.star ? 'Unstar' : 'Star'}
              onClick={() => void controller.star()}
            >
              <Star fill={item.star ? 'currentColor' : 'none'} />
            </button>
            {snap.caps.owner && (
              <button
                type="button"
                className="flat icon ed-secondary"
                aria-label="Move"
                title="Move"
                onClick={() => setDialog({ type: 'move' })}
              >
                <FolderInput />
              </button>
            )}
            <SaveStatus save={snap.save} live={!!snap.live} head={snap.detail?.head} />
            <span className="end" />
            {snap.live && snap.live.peers.length > 0 && (
              <div className="ed-peers" aria-label={snap.live.peers.length + ' people editing'}>
                {snap.live.peers.slice(0, 4).map((p) => (
                  <span
                    key={p.client}
                    className="ed-peer"
                    style={{ background: p.color }}
                    title={p.name}
                  >
                    {p.name.slice(0, 2)}
                  </span>
                ))}
                {snap.live.peers.length > 4 && (
                  <span className="ed-peer more">+{snap.live.peers.length - 4}</span>
                )}
              </div>
            )}
            <button
              type="button"
              className="flat icon ed-secondary"
              aria-label="Version history"
              title="Version history"
              aria-pressed={activePanel === 'history'}
              onClick={() => setActivePanel(activePanel === 'history' ? null : 'history')}
            >
              <HistoryIcon />
            </button>
            {threads && (
              <button
                type="button"
                className="flat icon ed-secondary"
                aria-label="Comments"
                title="Comments"
                aria-pressed={activePanel === 'threads'}
                onClick={() => setActivePanel(activePanel === 'threads' ? null : 'threads')}
              >
                <MessageSquare />
              </button>
            )}
            <MenuButton
              label="More file actions"
              className="flat icon ed-more"
              registry={registry}
              onRun={run}
              entries={menuEntries(registry.all(), (c) =>
                [
                  'file.star',
                  'file.move',
                  'file.history',
                  'view.panel.threads',
                  'file.share',
                  'file.copy',
                  'file.saveVersion',
                ].includes(c.id),
              )}
            >
              <MoreHorizontal />
            </MenuButton>
            {item.kind === 'slides' &&
              (registry.get('slide.present') || registry.get('view.present')) && (
                <button
                  type="button"
                  className="primary"
                  onClick={() =>
                    void registry.run(registry.get('slide.present') ? 'slide.present' : 'view.present')
                  }
                >
                  <Presentation /> Present
                </button>
              )}
            {snap.phase.kind === 'ready' && !snap.access.readOnly && !snap.live && (
              <button
                type="button"
                className={item.kind === 'slides' ? 'ed-secondary' : 'primary ed-secondary'}
                disabled={!snap.dirty && snap.source === 2}
                title={
                  !snap.dirty && snap.source === 2
                    ? 'No changes since the last version'
                    : 'Save a version everyone sees'
                }
                onClick={() => void controller.saveVersion()}
              >
                Save version
              </button>
            )}
            {snap.caps.share && (
              <button type="button" className="ed-share" onClick={() => host.share(item)}>
                <Share2 /> <span>Share</span>
              </button>
            )}
          </header>
          {snap.phase.kind === 'ready' && <MenuBar registry={registry} kind={item.kind} onRun={run} />}
          {snap.phase.kind === 'ready' && (
            <Toolbar
              registry={registry}
              onRun={run}
              end={
                <button
                  type="button"
                  className="ed-tool"
                  aria-label="Search commands"
                  title="Search commands (⌘/)"
                  onClick={() => setDialog({ type: 'search' })}
                >
                  <Search size={17} />
                </button>
              }
            />
          )}
          {find && (
            <FindBar
              key={find.key}
              store={stores.find}
              replace={find.replace}
              canEdit={!snap.access.readOnly && !previewing}
              onClose={() => setFindBar(null)}
            />
          )}
          <Banners
            snap={snap}
            controller={controller}
            host={host}
            openHistory={() => setActivePanel('history')}
            toast={toast}
          />
          <div className="ed-body">
            <LeftDock
              store={stores.panels}
              registry={registry}
              hidden={hiddenLeft}
              onHide={(id) => setHiddenLeft((h) => [...h, id])}
            />
            <main className="ed-surface" aria-label={item.name} data-zoom={zoom}>
              <PreviewBar controller={controller} snap={snap} />
              <Surface
                snap={snap}
                host={host}
                controller={controller}
                Editor={Editor}
                editorKey={editorKey}
                resetEditor={() => setEditorKey((k) => k + 1)}
                setAnchors={setAnchors}
                previewRegistry={previewRegistry}
              />
            </main>
            <RightPanel
              active={activePanel}
              store={stores.panels}
              registry={registry}
              close={() => setActivePanel(null)}
              history={<HistoryPanel controller={controller} snap={snap} />}
              threads={
                threads ? (
                  <ThreadsSlot
                    render={threads}
                    store={stores.anchors}
                    snap={snap}
                    controller={controller}
                  />
                ) : null
              }
            />
          </div>
          <StatusBar store={stores.status} registry={registry}>
            {snap.dirty && snap.save.kind !== 'read-only' && (
              <span className="ed-status-item">Unsaved changes · only you</span>
            )}
          </StatusBar>
          <Announcer message={announce} />
          <Toasts store={stores.toasts} />
          {snap.recovery && (
            <RecoveryDialog
              recovery={snap.recovery}
              name={item.name}
              otherTabs={snap.otherTabs.length}
              onChoose={(choice, id) => controller.resolveRecovery(choice, id)}
              onDownload={(body) => download(body, item.name + ' (recovered).json', 'application/json')}
            />
          )}
          {dialog?.type === 'search' && (
            <CommandSearch
              registry={registry}
              onClose={closeDialog}
              onRun={(c, arg) => (closeDialog(), run(c, arg))}
            />
          )}
          {dialog?.type === 'shortcuts' && <ShortcutHelp registry={registry} onClose={closeDialog} />}
          {dialog?.type === 'templates' && (
            <TemplatesDialog
              parent={item.parent}
              kind={item.kind}
              onClose={closeDialog}
              onCreated={(x) => {
                closeDialog()
                void host.refresh().catch(() => {})
                host.go(linkOf(x))
              }}
            />
          )}
          {dialog?.type === 'import' && (
            <ImportPreview
              parent={item.parent}
              account={host.state.me.id}
              current={{ kind: item.kind, canReplace: !snap.access.readOnly }}
              onClose={closeDialog}
              onReplace={(file) => {
                closeDialog()
                replaceContent(controller, file)
                toast('Replaced the content. Undo restores the previous content.')
              }}
              onCreated={(x, message) => {
                closeDialog()
                void host.refresh().catch(() => {})
                toast(message, x ? { label: 'Open', run: () => host.go(linkOf(x)) } : undefined)
              }}
            />
          )}
          {dialog?.type === 'export' && snap.model && (
            <ExportPreview file={snap.model} name={item.name} onClose={closeDialog} />
          )}
          {dialog?.type === 'move' && (
            <MoveDialog
              host={host}
              item={item}
              onClose={closeDialog}
              onMove={async (parent) => {
                if (await controller.move(parent)) {
                  closeDialog()
                  toast('Moved.')
                }
              }}
            />
          )}
          {dialog?.type === 'live' && (
            <LiveDialog
              snap={snap}
              onClose={closeDialog}
              onConfirm={async (on) => {
                closeDialog()
                if (await controller.setLive(on))
                  toast(
                    on
                      ? 'Live editing is on.'
                      : 'Live editing is off. Changes are saved as private drafts.',
                  )
              }}
            />
          )}
          {dialog?.type === 'notifications' && (
            <NotificationsDialog item={item.id} onClose={closeDialog} />
          )}
          {dialog?.type === 'discard' && (
            <Modal title="Discard unsaved changes?" onClose={closeDialog}>
              <p>
                Your changes since version {snap.base} will be removed from this device and your private
                draft. This can’t be undone.
              </p>
              <div className="dialog-actions">
                <button type="button" data-autofocus onClick={closeDialog}>
                  Keep changes
                </button>
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    closeDialog()
                    void controller.discardChanges()
                  }}
                >
                  Discard changes
                </button>
              </div>
            </Modal>
          )}
          {dialog?.type === 'name-version' && (
            <Modal title="Save a named version" onClose={closeDialog}>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const label = String(new FormData(e.currentTarget).get('label') ?? '').trim()
                  closeDialog()
                  void controller.saveVersion(label || undefined)
                }}
              >
                <label>
                  Version name
                  <input
                    name="label"
                    data-autofocus
                    maxLength={200}
                    placeholder="For example “Sent to finance”"
                  />
                </label>
                <div className="dialog-actions">
                  <button type="button" onClick={closeDialog}>
                    Cancel
                  </button>
                  <button className="primary">Save version</button>
                </div>
              </form>
            </Modal>
          )}
          {dialog?.type === 'asset' && (
            <InsertAsset
              items={host.state.items}
              options={dialog.options}
              onClose={() => {
                dialog.resolve(null)
                closeDialog()
              }}
              onPick={(a) => {
                dialog.resolve(a)
                closeDialog()
              }}
            />
          )}
        </div>
      </SlotsContext.Provider>
    </RegistryContext.Provider>
  )
}

/** Replace the whole content as one undoable step (import into this file). */
function replaceContent(controller: SessionController, file: NativeFile) {
  const current = controller.getSnapshot().model as Record<string, unknown> | undefined
  if (!current) return
  const next = file as unknown as Record<string, unknown>
  const keys = new Set([...Object.keys(current), ...Object.keys(next)])
  keys.delete('version')
  keys.delete('kind')
  controller.apply({
    label: 'Import',
    ops: [...keys].map((k) => ({ t: 'set' as const, p: [k], v: next[k] })),
  })
}

function TitleField({
  name,
  canRename,
  onRename,
  inputRef,
}: {
  name: string
  canRename: boolean
  onRename: (name: string) => void
  inputRef: React.RefObject<HTMLInputElement | null>
}) {
  const [value, setValue] = useState(name)
  const editing = useRef(false)
  useEffect(() => {
    if (!editing.current) setValue(name)
  }, [name])
  if (!canRename)
    return (
      <h1 className="ed-title" title={name}>
        {name}
      </h1>
    )
  const commit = () => {
    editing.current = false
    const v = value.trim()
    if (v && v !== name) onRename(v)
    else setValue(name)
  }
  return (
    <input
      ref={inputRef}
      className="ed-title"
      aria-label="File name"
      title="Rename"
      value={value}
      maxLength={255}
      size={Math.max(8, Math.min(48, value.length + 1))}
      onFocus={() => (editing.current = true)}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          editing.current = false
          setValue(name)
          e.currentTarget.blur()
        }
      }}
    />
  )
}

function FindBar({
  store,
  replace,
  canEdit,
  onClose,
}: {
  store: Store<FindAdapter | null>
  replace: boolean
  canEdit: boolean
  onClose: () => void
}) {
  const adapter = useStore(store)
  return <FindReplace adapter={adapter} replace={replace} canEdit={canEdit} onClose={onClose} />
}

function Surface({
  snap,
  host,
  controller,
  Editor,
  editorKey,
  resetEditor,
  setAnchors,
  previewRegistry,
}: {
  snap: SessionSnapshot
  host: EditorHost
  controller: SessionController
  Editor: ComponentType<KindEditorProps<NativeFile>>
  editorKey: number
  resetEditor: () => void
  setAnchors: (a: AnchorAdapter | null) => void
  previewRegistry: CommandRegistry
}) {
  const phase = snap.phase
  if (phase.kind === 'loading') return <Loading label="Opening…" />
  if (phase.kind === 'error')
    return (
      <Empty icon={FileText} title="Couldn’t open this file">
        <p role="alert">{phase.message}</p>
        <button
          onClick={() => {
            controller.close()
            controller.start()
          }}
        >
          Try again
        </button>
      </Empty>
    )
  if (phase.kind === 'future' || phase.kind === 'invalid')
    return (
      <Empty
        icon={FileText}
        title={
          phase.kind === 'future'
            ? 'Saved by a newer version of DevDrive'
            : 'This file can’t be opened for editing'
        }
      >
        <p>{snap.access.detail}</p>
        {phase.kind === 'invalid' && <small>{phase.issues.slice(0, 3).join('; ')}</small>}
        {snap.detail?.body && snap.caps.download && (
          <button
            onClick={() => download(snap.detail!.body!, snap.item.name + '.json', 'application/json')}
          >
            <Download /> Download original
          </button>
        )}
      </Empty>
    )
  const session = controller.session
  const preview = snap.preview
  return (
    <>
      {preview?.status === 'ready' && preview.model && (
        <div className="ed-preview" data-scope="text">
          <RegistryContext.Provider value={previewRegistry}>
            <SlotsContext.Provider value={noopSlots}>
              <Editor
                key={'preview-' + preview.revision}
                host={host}
                session={staticSession(
                  preview.model,
                  snap.caps,
                  'Previewing version ' + preview.revision,
                )}
                setAnchors={() => {}}
              />
            </SlotsContext.Provider>
          </RegistryContext.Provider>
        </div>
      )}
      <div
        className="ed-live"
        hidden={preview?.status === 'ready'}
        inert={preview?.status === 'ready' || undefined}
      >
        {session && (
          <EditorBoundary onReset={resetEditor}>
            <Editor key={editorKey} host={host} session={session} setAnchors={setAnchors} />
          </EditorBoundary>
        )}
      </div>
    </>
  )
}

function LeftDock({
  store,
  registry,
  hidden,
  onHide,
}: {
  store: Store<Map<string, PanelSpec>>
  registry: CommandRegistry
  hidden: string[]
  onHide: (id: string) => void
}) {
  const panels = useStore(store)
  useSyncExternalStore(registry.subscribe, registry.snapshot, registry.snapshot)
  const left = [...panels.values()].filter((p) => p.side === 'left' && !hidden.includes(p.id))
  if (!left.length) return null
  return (
    <div className="ed-dock">
      {left.map((p) => (
        <PanelFrame key={p.id} id={p.id} title={p.title} side="left" onClose={() => onHide(p.id)}>
          {p.render()}
        </PanelFrame>
      ))}
    </div>
  )
}

function RightPanel({
  active,
  store,
  registry,
  close,
  history,
  threads,
}: {
  active: string | null
  store: Store<Map<string, PanelSpec>>
  registry: CommandRegistry
  close: () => void
  history: ReactNode
  threads: ReactNode
}) {
  const panels = useStore(store)
  // Panels render editor state: re-render whenever the editor bumps the registry after rendering.
  useSyncExternalStore(registry.subscribe, registry.snapshot, registry.snapshot)
  if (!active) return null
  if (active === 'history')
    return (
      <PanelFrame id="history" title="Version history" onClose={close}>
        {history}
      </PanelFrame>
    )
  if (active === 'threads' && threads)
    return (
      <PanelFrame id="threads" title="Comments" onClose={close}>
        {threads}
      </PanelFrame>
    )
  const spec = panels.get(active)
  if (!spec || spec.side === 'left') return null
  return (
    <PanelFrame id={spec.id} title={spec.title} onClose={close}>
      {spec.render()}
    </PanelFrame>
  )
}

function ThreadsSlot({
  render,
  store,
  snap,
  controller,
}: {
  render: ThreadsRender
  store: Store<AnchorAdapter | null>
  snap: SessionSnapshot
  controller: SessionController
}) {
  const anchors = useStore(store)
  return <>{render({ anchors, reload: controller.refreshDetail, snap, controller })}</>
}

function Toasts({ store }: { store: Store<Toast[]> }) {
  const list = useStore(store)
  useEffect(() => {
    if (!list.length) return
    const first = list[0]
    const t = setTimeout(
      () => store.set((l) => l.filter((x) => x.id !== first.id)),
      first.action ? 10_000 : 6000,
    )
    return () => clearTimeout(t)
  }, [list, store])
  return (
    <div className="ed-toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className="ed-toast">
          <span>{t.message}</span>
          {t.action && (
            <button
              type="button"
              className="ed-link"
              onClick={() => {
                t.action!.run()
                store.set((l) => l.filter((x) => x.id !== t.id))
              }}
            >
              {t.action.label}
            </button>
          )}
          <button
            type="button"
            className="flat icon"
            aria-label="Dismiss"
            onClick={() => store.set((l) => l.filter((x) => x.id !== t.id))}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  )
}

/**
 * A mounted file changed on the host while it was open. The work stays safe; the person decides:
 * keep it as a copy, open the host's version (keeping the work as a recoverable draft), or replace
 * the host's version after confirming (the server keeps it as a version first).
 */
function HostChanged({
  conflict,
  controller,
  host,
  toast,
}: {
  conflict: NonNullable<SessionSnapshot['conflict']>
  controller: SessionController
  host: EditorHost
  toast: (m: string, a?: Toast['action']) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="ed-banner" data-tone="warn" role="alert">
      <strong>{conflict.missing ? 'Replaced on the host' : 'Changed on the host'}</strong>
      <span>{conflict.message} Your changes are safe on this device.</span>
      <span className="end" />
      {confirming ? (
        <>
          <span>Replace the host’s version? It’s kept in version history.</span>
          <button
            type="button"
            className="small danger"
            disabled={busy}
            onClick={() =>
              run(async () => {
                if (await controller.replaceLatest()) toast('Saved over the host’s version.')
                setConfirming(false)
              })
            }
          >
            {busy ? 'Saving…' : 'Replace'}
          </button>
          <button type="button" className="small" onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className="small primary"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const x = await controller.saveConflictCopy()
                if (x)
                  toast('Saved your changes as “' + x.name + '”.', {
                    label: 'Open',
                    run: () => host.go(linkOf(x)),
                  })
              })
            }
          >
            Save as a copy
          </button>
          {!conflict.missing && (
            <>
              <button
                type="button"
                className="small"
                disabled={busy}
                onClick={() => run(() => controller.reloadLatest())}
              >
                Reload latest
              </button>
              <button
                type="button"
                className="small"
                disabled={busy}
                onClick={() => setConfirming(true)}
              >
                Replace latest…
              </button>
            </>
          )}
        </>
      )}
    </div>
  )
}

function Banners({
  snap,
  controller,
  host,
  openHistory,
  toast,
}: {
  snap: SessionSnapshot
  controller: SessionController
  host: EditorHost
  openHistory: () => void
  toast: (m: string, a?: Toast['action']) => void
}) {
  const out: ReactNode[] = []
  const a = snap.access
  if (snap.phase.kind === 'ready' && a.readOnly && a.code !== 'recovery' && !snap.preview)
    out.push(
      <div key="ro" className="ed-banner" data-tone="info" role="note">
        <strong>{a.reason}</strong>
        <span>{a.detail}</span>
        <span className="end" />
        {snap.caps.copy && snap.model && (
          <button
            type="button"
            className="small"
            onClick={async () => {
              const x = await controller.makeCopy()
              if (x)
                toast('Made a copy: “' + x.name + '”.', { label: 'Open', run: () => host.go(linkOf(x)) })
            }}
          >
            <Copy size={14} /> Make a copy
          </button>
        )}
      </div>,
    )
  const conflict = snap.conflict
  if (conflict?.kind === 'host-changed')
    out.push(
      <HostChanged key="host" conflict={conflict} controller={controller} host={host} toast={toast} />,
    )
  else if (snap.conflict)
    out.push(
      <div key="conflict" className="ed-banner" data-tone="warn" role="alert">
        <strong>Newer version saved</strong>
        <span>{snap.conflict.message} Your changes are safe on this device.</span>
        <span className="end" />
        <button
          type="button"
          className="small primary"
          onClick={async () => {
            const x = await controller.saveConflictCopy()
            if (x)
              toast('Saved your changes as “' + x.name + '”.', {
                label: 'Open',
                run: () => host.go(linkOf(x)),
              })
          }}
        >
          Save my changes as a copy
        </button>
        <button type="button" className="small" onClick={openHistory}>
          View history
        </button>
      </div>,
    )
  if (snap.otherTabs.length && !a.readOnly)
    out.push(
      <div key="tabs" className="ed-banner" data-tone="info" role="note">
        <Users size={15} aria-hidden />
        <span>
          This file is also open in another tab. Each tab keeps its own private draft until you save a
          version.
        </span>
      </div>,
    )
  if ((snap.journal === 'quota' || snap.journal === 'denied') && snap.dirty)
    out.push(
      <div key="journal" className="ed-banner" data-tone="warn" role="note">
        <span>
          {snap.journal === 'quota'
            ? 'This device’s storage is full.'
            : 'This browser window can’t store data.'}{' '}
          Changes aren’t kept on this device; keep this tab open until your draft is saved.
        </span>
      </div>,
    )
  if (snap.live && snap.live.conflicts.length)
    out.push(
      <div key="live-conflicts" className="ed-banner" data-tone="warn" role="alert">
        <span>
          {snap.live.conflicts.length} change{snap.live.conflicts.length > 1 ? 's' : ''} conflicted with
          someone else’s.
        </span>
        {snap.live.conflicts.slice(0, 3).map((c) => (
          <span key={c.id} className="ed-conflict">
            {c.label}
            <button
              type="button"
              className="small"
              onClick={() => snap.live!.resolveConflict(c.id, 'mine')}
            >
              Keep mine
            </button>
            <button
              type="button"
              className="small"
              onClick={() => snap.live!.resolveConflict(c.id, 'theirs')}
            >
              Keep theirs
            </button>
          </span>
        ))}
      </div>,
    )
  return out.length ? <div className="ed-banners">{out}</div> : null
}

function MoveDialog({
  host,
  item,
  onClose,
  onMove,
}: {
  host: EditorHost
  item: Item
  onClose: () => void
  onMove: (parent: string | null) => Promise<void>
}) {
  const folders = host.state.items.filter(
    (x) => x.kind === 'folder' && !x.trashed && x.owner === host.state.me.id && x.id !== item.id,
  )
  const path = (id: string) => {
    const out: string[] = []
    let x = folders.find((f) => f.id === id)
    while (x && out.length < 20) {
      out.unshift(x.name)
      x = folders.find((f) => f.id === x!.parent)
    }
    return out.join(' / ')
  }
  return (
    <Modal title={'Move “' + item.name + '”'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const v = String(new FormData(e.currentTarget).get('parent') ?? '')
          void onMove(v || null)
        }}
      >
        <p className="ed-note">Moving can change who has access through shared folders.</p>
        <label>
          Destination
          <select name="parent" defaultValue={item.parent ?? ''} data-autofocus>
            <option value="">All files</option>
            {folders
              .map((f) => ({ id: f.id, label: path(f.id) }))
              .sort((a, b) => a.label.localeCompare(b.label))
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
          </select>
        </label>
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary">Move here</button>
        </div>
      </form>
    </Modal>
  )
}

function LiveDialog({
  snap,
  onClose,
  onConfirm,
}: {
  snap: SessionSnapshot
  onClose: () => void
  onConfirm: (on: boolean) => void
}) {
  const on = !!snap.detail?.live
  return (
    <Modal title={on ? 'Turn off live editing?' : 'Turn on live editing?'} onClose={onClose}>
      {on ? (
        <p>
          Changes will be private drafts again until someone saves a version. Everyone keeps the latest
          shared content.
        </p>
      ) : (
        <>
          <p>
            Everyone with edit access will see changes as they’re made, and comments can refer to them.
            Right now others see version {snap.detail?.head ?? 0}; your private draft stays private until
            you turn this on.
          </p>
          {snap.dirty && (
            <p className="ed-note">Your unsaved changes will be saved as a new version first.</p>
          )}
        </>
      )}
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary" data-autofocus onClick={() => onConfirm(!on)}>
          {on ? 'Turn off' : 'Turn on live editing'}
        </button>
      </div>
    </Modal>
  )
}

const NOTIFY_KEY = 'devdrive-notify:'
function NotificationsDialog({ item, onClose }: { item: string; onClose: () => void }) {
  const read = () => {
    try {
      return localStorage.getItem(NOTIFY_KEY + item) || 'mentions'
    } catch {
      return 'mentions'
    }
  }
  const [value, setValue] = useState(read)
  return (
    <Modal title="Notifications for this file" onClose={onClose}>
      <fieldset className="ed-radios">
        <legend>Notify me about</legend>
        {[
          ['all', 'All comments and replies'],
          ['mentions', 'Only mentions and assignments'],
          ['none', 'Nothing'],
        ].map(([v, label]) => (
          <label key={v} className="check">
            <input
              type="radio"
              name="notify"
              value={v}
              checked={value === v}
              onChange={() => setValue(v)}
            />{' '}
            {label}
          </label>
        ))}
      </fieldset>
      <p className="ed-note">This preference is stored on this device.</p>
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => {
            try {
              localStorage.setItem(NOTIFY_KEY + item, value)
            } catch {
              // Optional preference.
            }
            onClose()
          }}
        >
          Save
        </button>
      </div>
    </Modal>
  )
}

/** Shell-level commands. Registered as fallbacks so an editor can provide its own (for example undo). */
function ShellCommands({
  controller,
  snap,
  host,
  stores,
  hasThreads,
  activePanel,
  hiddenLeft,
  zoom,
  setZoom,
  setActivePanel,
  setHiddenLeft,
  openFind,
  setDialog,
  focusTitle,
  toast,
}: {
  controller: SessionController
  snap: SessionSnapshot
  host: EditorHost
  stores: { find: Store<FindAdapter | null>; panels: Store<Map<string, PanelSpec>> }
  hasThreads: boolean
  activePanel: string | null
  hiddenLeft: string[]
  zoom: number
  setZoom: (z: number) => void
  setActivePanel: (p: string | null) => void
  setHiddenLeft: (f: (h: string[]) => string[]) => void
  openFind: (replace: boolean) => void
  setDialog: (d: Dialog) => void
  focusTitle: () => void
  toast: (m: string, a?: Toast['action']) => void
}) {
  const adapter = useStore(stores.find)
  const panels = useStore(stores.panels)
  const caps = snap.caps
  const ready = snap.phase.kind === 'ready'
  const kindName =
    snap.item.kind === 'doc'
      ? 'Word (.docx)'
      : snap.item.kind === 'sheet'
        ? 'Excel (.xlsx)'
        : 'PowerPoint (.pptx)'
  const emitLocation = (loc: Location | undefined) => {
    if (loc)
      document
        .querySelector('[data-editor-root]')
        ?.dispatchEvent(new CustomEvent(LOCATION_EVENT, { detail: loc }))
  }
  const list: Command[] = [
    // File
    {
      id: 'file.new',
      label: 'New from template…',
      aliases: ['template', 'create'],
      scope: 'global',
      menu: 'file',
      group: 'new',
      requires: 'view',
      run: () => setDialog({ type: 'templates' }),
    },
    {
      id: 'file.copy',
      label: 'Make a copy',
      aliases: ['duplicate', 'save as'],
      scope: 'global',
      menu: 'file',
      group: 'new',
      icon: Copy,
      requires: 'view',
      enabled: () => (caps.copy && !!snap.model) || 'You can’t copy this file',
      run: async () => {
        const x = await controller.makeCopy()
        if (x) toast('Made a copy: “' + x.name + '”.', { label: 'Open', run: () => host.go(linkOf(x)) })
      },
    },
    {
      id: 'file.import',
      label: 'Import…',
      aliases: ['open', 'upload', 'docx', 'xlsx', 'pptx', 'office'],
      scope: 'global',
      menu: 'file',
      group: 'new',
      requires: 'view',
      run: () => setDialog({ type: 'import' }),
    },
    {
      id: 'file.rename',
      label: 'Rename',
      scope: 'global',
      menu: 'file',
      group: 'file',
      requires: 'view',
      enabled: () => caps.edit || 'Only editors can rename this file',
      run: focusTitle,
    },
    {
      id: 'file.move',
      label: 'Move…',
      aliases: ['folder'],
      scope: 'global',
      menu: 'file',
      group: 'file',
      icon: FolderInput,
      requires: 'view',
      enabled: () => caps.owner || 'Only the owner can move this file',
      run: () => setDialog({ type: 'move' }),
    },
    {
      id: 'file.star',
      label: 'Star',
      aliases: ['favorite'],
      scope: 'global',
      menu: 'file',
      group: 'file',
      requires: 'view',
      checked: () => snap.item.star,
      run: () => void controller.star(),
    },
    {
      id: 'file.share',
      label: 'Share…',
      aliases: ['permissions', 'invite', 'access'],
      scope: 'global',
      menu: 'file',
      group: 'share',
      icon: Share2,
      requires: 'view',
      enabled: () => caps.share || 'Only the owner can share this file',
      run: () => host.share(snap.item),
    },
    {
      id: 'file.live',
      label: 'Live editing',
      aliases: ['collaborate', 'real time', 'simultaneous'],
      scope: 'global',
      menu: 'file',
      group: 'share',
      requires: 'edit',
      checked: () => !!snap.detail?.live,
      enabled: () =>
        snap.item.mount
          ? 'Live editing isn’t available for files in mounted folders'
          : !snap.detail?.format?.collab
            ? 'Live editing isn’t available for this file type'
            : caps.owner || 'Only the owner can change live editing',
      run: () => setDialog({ type: 'live' }),
    },
    {
      id: 'file.saveVersion',
      label: 'Save version',
      aliases: ['save', 'checkpoint', 'publish'],
      shortcut: 'Mod+S',
      scope: 'global',
      menu: 'file',
      group: 'version',
      enabled: () => (ready ? true : 'Not ready'),
      run: () => void controller.saveVersion(),
    },
    {
      id: 'file.nameVersion',
      label: 'Name current version…',
      aliases: ['label version'],
      scope: 'global',
      menu: 'file',
      group: 'version',
      run: () => setDialog({ type: 'name-version' }),
    },
    {
      id: 'file.history',
      label: 'Version history',
      aliases: ['revisions', 'restore', 'versions', 'compare'],
      shortcut: 'Mod+Alt+Shift+H',
      scope: 'global',
      menu: 'file',
      group: 'version',
      icon: HistoryIcon,
      requires: 'view',
      run: () => setActivePanel(activePanel === 'history' ? null : 'history'),
    },
    {
      id: 'file.discard',
      label: 'Discard unsaved changes…',
      aliases: ['revert'],
      scope: 'global',
      menu: 'file',
      group: 'version',
      enabled: () => snap.dirty || 'No unsaved changes',
      run: () => setDialog({ type: 'discard' }),
    },
    {
      id: 'file.download.native',
      label: 'DevDrive file (.json)',
      aliases: ['download', 'export', 'backup'],
      scope: 'global',
      menu: 'file',
      group: 'output',
      submenu: 'Download',
      requires: 'view',
      enabled: () => (caps.download && !!snap.model) || 'You can’t download this file',
      run: () => download(JSON.stringify(snap.model), snap.item.name + '.json', 'application/json'),
    },
    {
      id: 'file.download.office',
      label: kindName,
      aliases: ['download', 'export', 'office', 'microsoft'],
      scope: 'global',
      menu: 'file',
      group: 'output',
      submenu: 'Download',
      requires: 'view',
      enabled: () => (caps.download && !!snap.model) || 'You can’t download this file',
      run: () => setDialog({ type: 'export' }),
    },
    {
      id: 'file.print',
      label: 'Print',
      aliases: ['pdf'],
      shortcut: 'Mod+P',
      scope: 'global',
      menu: 'file',
      group: 'output',
      requires: 'view',
      run: () => window.print(),
    },
    // Edit
    {
      id: 'edit.undo',
      label: snap.undoLabel ? 'Undo ' + snap.undoLabel.toLowerCase() : 'Undo',
      shortcut: 'Mod+Z',
      scope: 'global',
      menu: 'edit',
      group: 'history',
      icon: Undo2,
      toolbar: 0,
      enabled: () => snap.canUndo || 'Nothing to undo',
      run: () => emitLocation(controller.undo()),
    },
    {
      id: 'edit.redo',
      label: snap.redoLabel ? 'Redo ' + snap.redoLabel.toLowerCase() : 'Redo',
      shortcut: 'Mod+Shift+Z',
      shortcuts: ['Mod+Y'],
      scope: 'global',
      menu: 'edit',
      group: 'history',
      icon: Redo2,
      toolbar: 0,
      enabled: () => snap.canRedo || 'Nothing to redo',
      run: () => emitLocation(controller.redo()),
    },
    ...(adapter
      ? ([
          {
            id: 'edit.find',
            label: 'Find',
            aliases: ['search in file'],
            shortcut: 'Mod+F',
            scope: 'global',
            menu: 'edit',
            group: 'find',
            requires: 'view',
            run: () => openFind(false),
          },
          {
            id: 'edit.replace',
            label: 'Find and replace',
            aliases: ['replace'],
            shortcut: 'Mod+Shift+H',
            scope: 'global',
            menu: 'edit',
            group: 'find',
            enabled: () => !!adapter.replace || 'Replace isn’t available here',
            run: () => openFind(true),
          },
        ] satisfies Command[])
      : []),
    // View. The shell's page zoom (CSS zoom, see editor.css); Sheets and Slides register their own zoom commands.
    ...(snap.item.kind !== 'slides'
      ? ([
          {
            id: 'view.zoom',
            label: 'Zoom',
            aliases: ['magnify', 'scale'],
            scope: 'global',
            menu: 'view',
            group: 'zoom',
            requires: 'view',
            control: 'select',
            value: () => String(zoom),
            options: () => ZOOMS.map((z) => ({ value: z, label: z + '%' })),
            run: (v) => {
              if (v) setZoom(Number(v))
            },
          },
          {
            id: 'view.zoomIn',
            label: 'Zoom in',
            scope: 'global',
            menu: 'view',
            group: 'zoom',
            requires: 'view',
            enabled: () => zoom < 200 || 'Already at the largest zoom',
            run: () => setZoom(Number(ZOOMS.find((z) => Number(z) > zoom) ?? 200)),
          },
          {
            id: 'view.zoomOut',
            label: 'Zoom out',
            scope: 'global',
            menu: 'view',
            group: 'zoom',
            requires: 'view',
            enabled: () => zoom > 50 || 'Already at the smallest zoom',
            run: () => setZoom(Number([...ZOOMS].reverse().find((z) => Number(z) < zoom) ?? 50)),
          },
        ] satisfies Command[])
      : []),
    {
      id: 'view.panel.history',
      label: 'Version history panel',
      scope: 'global',
      menu: 'view',
      group: 'panels',
      requires: 'view',
      checked: () => activePanel === 'history',
      run: () => setActivePanel(activePanel === 'history' ? null : 'history'),
    },
    ...(hasThreads
      ? ([
          {
            id: 'view.panel.threads',
            label: 'Comments',
            aliases: ['threads', 'discussion', 'review'],
            shortcut: 'Mod+Alt+Shift+A',
            scope: 'global',
            menu: 'view',
            group: 'panels',
            icon: MessageSquare,
            requires: 'view',
            checked: () => activePanel === 'threads',
            run: () => setActivePanel(activePanel === 'threads' ? null : 'threads'),
          },
        ] satisfies Command[])
      : []),
    ...[...panels.values()].map((p): Command => ({
      id: 'view.panel.' + p.id,
      label: p.title,
      scope: 'global',
      menu: 'view',
      group: 'panels',
      requires: 'view',
      checked: () => (p.side === 'left' ? !hiddenLeft.includes(p.id) : activePanel === p.id),
      run: () =>
        p.side === 'left'
          ? setHiddenLeft((h) => (h.includes(p.id) ? h.filter((x) => x !== p.id) : [...h, p.id]))
          : setActivePanel(activePanel === p.id ? null : p.id),
    })),
    // Tools and Help
    {
      id: 'tools.commands',
      label: 'Search commands',
      aliases: ['command palette', 'menus', 'actions'],
      shortcut: 'Mod+/',
      shortcuts: ['Mod+Shift+P'],
      scope: 'global',
      menu: 'help',
      group: 'search',
      icon: Search,
      requires: 'view',
      run: () => setDialog({ type: 'search' }),
    },
    {
      id: 'help.shortcuts',
      label: 'Keyboard shortcuts',
      aliases: ['keys', 'hotkeys'],
      shortcut: 'Mod+Alt+/',
      shortcuts: ['Shift+/'],
      scope: 'global',
      menu: 'help',
      group: 'search',
      requires: 'view',
      run: () => setDialog({ type: 'shortcuts' }),
    },
    {
      id: 'tools.notifications',
      label: 'Notification settings…',
      aliases: ['notify', 'email', 'alerts'],
      scope: 'global',
      menu: 'tools',
      group: 'prefs',
      requires: 'view',
      run: () => setDialog({ type: 'notifications' }),
    },
  ]
  useCommands(list, { fallback: true })
  return null
}
