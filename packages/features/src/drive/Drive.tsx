import { useState, useRef, useEffect, useContext } from 'react'
import { createPortal } from 'react-dom'
import {
  Folder,
  File,
  FileText,
  Presentation,
  Sheet,
  GitBranch,
  LayoutGrid,
  List,
  Upload,
  Plus,
  Ellipsis,
  Star,
  ChevronRight,
  FolderOpen,
  Search,
  X,
  Download,
  Share2,
  Pencil,
  Tags,
  Copy,
  FolderInput,
  Trash2,
  RotateCcw,
  HardDrive,
  LoaderCircle,
  Lock,
  CloudOff,
  RefreshCw,
  ChevronDown,
  FolderPlus,
  LayoutTemplate,
  CopyPlus,
  Info,
  Globe,
  ExternalLink,
} from 'lucide-react'
import type { DragEvent, ReactNode } from 'react'
import {
  action,
  upload,
  bytes,
  media,
  detail,
  request,
  type Conflict,
  type State,
  type Item,
  type TransferInfo,
} from '../../../contracts/src/client'
import type { Props } from '../App'
import {
  filter,
  trail,
  link,
  views,
  routes,
  select,
  collisions,
  targets,
  crossing,
  type Target,
} from './model'
import { Transfers } from './Transfers'
import { Dialog, SidebarSlot } from '../../../ui/src/Shell'
import { day, Notice, when } from '../../../ui/src/Parts'
import { readStored, writeStored } from '../../../ui/src/platform'
import { extractText } from '../../../editors/src/model/extractText'
import { TemplatePicker, createFromTemplate, createWithBody } from '../../../editors/src/shell/Templates'
import { NewSiteForm } from '../sites/Sites'
const DRAG = 'application/x-devdrive-items'
const conflictChoices: [Conflict, string, string][] = [
  ['keep', 'Keep both', 'Add a number to the new name'],
  ['replace', 'Replace', 'Move the existing item to trash first'],
  ['skip', 'Skip', 'Leave the existing item unchanged'],
]
const icons = {
  folder: Folder,
  file: File,
  doc: FileText,
  sheet: Sheet,
  slides: Presentation,
  repo: GitBranch,
  site: Globe,
}
const kinds = {
  folder: 'Folder',
  file: 'File',
  doc: 'Document',
  sheet: 'Spreadsheet',
  slides: 'Presentation',
  repo: 'Repository',
  site: 'Site',
}
/** A site's publishing state, short enough for a file row. */
export function siteBadge(x: Item) {
  if (!x.site) return null
  if (x.site.live === null) return { label: 'Draft', tone: '' }
  return x.site.changed ? { label: 'Live · changes', tone: 'warn' } : { label: 'Live', tone: 'ok' }
}
function Tile({ x }: { x: Item }) {
  const [text, set] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const Icon = icons[x.kind as keyof typeof icons]
  useEffect(() => {
    const load = () => {
      if (x.kind === 'file' && /\.(txt|ts|tsx|rs|json|md|py|js|css|go)$/i.test(x.name))
        fetch(media(x), { headers: { Range: 'bytes=0-1499' } })
          .then((r) => (r.ok ? r.text() : ''))
          .then(set)
          .catch(() => {})
      if (x.head && ['doc', 'sheet', 'slides'].includes(x.kind))
        detail(x.id)
          .then((d) => set(d.body ? extractText(d.body).slice(0, 1500) : ''))
          .catch(() => {})
    }
    // Previews load when scrolled into view; without IntersectionObserver tiles keep their icons
    // rather than fetching every item at once.
    if (typeof IntersectionObserver === 'undefined' || !ref.current) return
    const ob = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return
      ob.disconnect()
      load()
    })
    ob.observe(ref.current)
    return () => ob.disconnect()
  }, [x.id, x.head])
  return (
    <div ref={ref} className={'tile ' + x.kind}>
      {x.kind === 'file' && /\.(png|jpg|jpeg|webp|gif)$/i.test(x.name) ? (
        <img loading="lazy" alt="" src={media(x)} />
      ) : x.kind === 'file' && /\.(webm|mp4)$/i.test(x.name) ? (
        <video muted preload="metadata" src={media(x) + '#t=0.2'} />
      ) : text ? (
        <pre>{text}</pre>
      ) : (
        <Icon size={52} strokeWidth={1.2} />
      )}
    </div>
  )
}
export function Drive({
  s,
  go,
  refresh,
  run,
  parts,
  share,
  tree,
  toggleTree,
  listing,
  more,
  explore,
}: Props & {
  /** Whether the sidebar's folder list is open. */
  tree: boolean
  /** Opens or folds the folder list; without it the list has no heading. */
  toggleTree?: () => void
}) {
  const slot = useContext(SidebarSlot)
  const [view = 'files', id] = parts,
    [layout, layoutSet] = useState(() => readStored('layout') || 'grid'),
    [sort, sortSet] = useState('Modified'),
    [kind, kindSet] = useState(''),
    [place, placeSet] = useState(''),
    [q, query] = useState(''),
    [selected, set] = useState<string[]>([]),
    [modal, show] = useState(''),
    [progress, report] = useState(''),
    [ask, asking] = useState<{
      name: string
      resolve: (r: { choice: Conflict; all: boolean }) => void
    }>(),
    [expanded, expand] = useState<string[]>([]),
    [loadingMore, setLoadingMore] = useState(false),
    [creating, setCreating] = useState(false),
    [newKind, newKindSet] = useState('folder'),
    [dropping, dropSet] = useState(false),
    [notice, noticeSet] = useState<{ id: number; text: string; undo?: () => void }>(),
    [transfers, bump] = useState(0)
  const note = (text: string, undo?: () => void) => noticeSet({ id: Date.now(), text, undo })
  const files = useRef<HTMLInputElement>(null),
    grid = useRef<HTMLDivElement>(null)
  const [hits, match] = useState<Item[]>([])
  useEffect(() => {
    match([])
    if (!q) return
    const abort = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const data = await request<State>(
          'search?q=' + encodeURIComponent(q) + (place ? '&location=' + encodeURIComponent(place) : ''),
        )
        if (!abort.signal.aborted) match(data.items)
      } catch {}
    }, 250)
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [q, place])
  const rows = filter(s.items, view, id, s.me.id, q, kind, sort)
  if (q)
    for (const t of hits)
      if (
        !!t.trashed === (view === 'trash') &&
        (!kind || t.kind === kind) &&
        !rows.some((r) => r.id === t.id)
      )
        rows.push(t)
  // Trash and search list My Drive and mounted entries together; the location filter narrows them.
  if ((view === 'trash' || q) && place)
    rows.splice(
      0,
      rows.length,
      ...rows.filter((x) => (place === 'drive' ? !x.mount : x.mount === place)),
    )
  const expiry = (x: Item) =>
    x.trashed
      ? (x.expires ??
        (x.mount ? null : new Date(Date.parse(x.trashed) + s.instance.retention * 86400000)))
      : null
  const current = rows.filter((x) => selected.includes(x.id)),
    folder = s.items.find((x) => x.id === id)
  const mountOf = (x?: Item) =>
    x?.mount
      ? listing?.mount.id === x.mount
        ? listing.mount
        : s.mounts?.find((m) => m.id === x.mount)
      : undefined
  const mount = mountOf(folder)
  const offline = !!mount && !mount.available
  const isRoot = (x: Item) => !!x.mount && !x.parent
  const folders = s.items.filter((x) => !x.trashed && x.kind === 'folder' && x.owner === s.me.id)
  const destination = view === 'files' ? id || null : null
  /** Asks how to resolve a name conflict; resolves to Skip when the dialog is dismissed. */
  const resolve = (name: string) =>
    new Promise<{ choice: Conflict; all: boolean }>((done) =>
      asking({
        name,
        resolve: (r) => {
          asking(undefined)
          done(r)
        },
      }),
    )
  async function send(input: FileList | null) {
    const list = Array.from(input ?? [])
    if (!list.length) return
    if (mount && !canCreate)
      throw Error(
        offline
          ? 'This mounted folder is unavailable.'
          : mount.writable
            ? 'You can view this folder but not add to it.'
            : 'This mounted folder is read-only.',
      )
    const clashes = new Set(
      mount && destination
        ? collisions(
            s.items,
            destination,
            list.map((f) => f.name),
          ).map((n) => n.normalize('NFC').toLowerCase())
        : [],
    )
    let always: Conflict | '' = ''
    const sent: string[] = []
    try {
      for (const [i, f] of list.entries()) {
        let conflict: Conflict | '' = ''
        if (clashes.has(f.name.normalize('NFC').toLowerCase())) {
          conflict = always
          if (!conflict) {
            const r = await resolve(f.name)
            conflict = r.choice
            if (r.all) always = r.choice
          }
          if (conflict === 'skip') continue
        }
        const count = list.length > 1 ? ' (' + (i + 1) + ' of ' + list.length + ')' : ''
        report(f.name + count)
        await upload(
          f,
          destination,
          (n) => report(f.name + count + ' · ' + Math.floor(n * 100) + '%'),
          undefined,
          s.me.id,
          conflict,
        )
        sent.push(f.name)
        await refresh()
      }
      if (sent.length)
        note(
          (sent.length === 1 ? '“' + sent[0] + '”' : sent.length + ' files') +
            ' uploaded to ' +
            (destination ? folder?.name || 'this folder' : 'All files'),
        )
    } finally {
      report('')
      if (files.current) files.current.value = ''
    }
  }
  /** Names one item in quotes, or counts several, for notices. */
  const describe = (list: Item[]) =>
    list.length === 1 ? '“' + list[0].name + '”' : list.length + ' items'
  function perform(op: string, extra: object = {}) {
    const chosen = current.slice()
    void run(async () => {
      try {
        for (const x of chosen) await action(op, { id: x.id, ...extra })
      } finally {
        show('')
        set([])
        await refresh()
      }
      if (op === 'trash')
        note(describe(chosen) + ' moved to trash', () =>
          run(async () => {
            try {
              for (const x of chosen) await action('restore', { id: x.id })
            } finally {
              await refresh()
            }
            note(describe(chosen) + ' restored')
          }),
        )
      else if (op === 'restore') note(describe(chosen) + ' restored')
      else if (op === 'move') {
        const to = s.items.find((f) => f.id === (extra as { parent?: string }).parent)
        note(describe(chosen) + ' moved to ' + (to?.name ?? 'All files'))
      }
    })
  }
  const trashable = current.length > 0 && view !== 'trash' && current.every((x) => x.level === 3)
  function openNew() {
    newKindSet(view === 'repositories' ? 'repo' : 'folder')
    show('New')
  }
  const selectedOne = current[0]
  /** Destinations for the open Move, Copy to or Restore to dialog. */
  const choices: Target[] =
    modal === 'Restore to'
      ? targets(s.items, s.mounts || [], s.me.id, current, false).filter(
          (t) => !!t.mount && t.mount === current[0]?.mount,
        )
      : modal === 'Move' || modal === 'Copy to'
        ? targets(s.items, s.mounts || [], s.me.id, current, modal === 'Copy to')
        : []
  const copyable =
    current.length > 0 &&
    current.every((x) => ['file', 'folder'].includes(x.kind) && !x.trashed) &&
    targets(s.items, s.mounts || [], s.me.id, current, true).length > 0
  const open = (x: Item) => {
    if (x.trashed) {
      set([x.id])
      show('Actions')
    } else go(link(x))
  }
  /** Starts a verified background copy or move between storage locations. */
  async function cross(op: 'copyTo' | 'moveTo', ids: string[], parent: string | null, value: Conflict) {
    await action<TransferInfo>(op, { ids, parent, value })
    bump((n) => n + 1)
    set([])
  }
  /**
   * Dropping items on a folder: within one writable mount it moves them; between My Drive and a
   * mount, or between mounts, it copies them in the background, so originals are never removed
   * by a drag. Read-only sources can only be copied.
   */
  function dropOn(target: Item, ids: string[]) {
    const moving = s.items.filter(
      (t) => ids.includes(t.id) && t.id !== target.id && t.parent !== target.id,
    )
    void run(async () => {
      if (!moving.length) return
      const into = mountOf(target)
      if (target.mount ? target.level < 2 || !into?.writable || !into.available : target.level < 2)
        throw Error('You can’t add items to this folder.')
      if (crossing(moving, { mount: target.mount ?? null })) {
        await cross(
          'copyTo',
          moving.map((t) => t.id),
          target.id,
          'keep',
        )
        return
      }
      if (!target.mount) throw Error('Use Move to… to move items within My Drive.')
      for (const t of moving)
        await action('move', { id: t.id, parent: target.id, edit: true, value: 'keep' })
      set([])
      await refresh()
    })
  }
  const dropTarget = (target: Item) => ({
    onDragOver: (e: DragEvent) => {
      if (target.kind === 'folder' && e.dataTransfer.types.includes(DRAG)) {
        e.preventDefault()
        e.stopPropagation()
      }
    },
    onDrop: (e: DragEvent) => {
      const raw = e.dataTransfer.getData(DRAG)
      if (!raw || target.kind !== 'folder') return
      e.preventDefault()
      e.stopPropagation()
      dropOn(target, JSON.parse(raw))
    },
  })
  const path = trail(s.items, id)
  const label = folder?.mount ? 'Mounted folders' : views[routes.indexOf(view)] || 'Files'
  const home = folder?.mount ? '/mounts' : '/' + view
  const filtered = !!(q || kind)
  const canCreate = view !== 'trash' && view !== 'mounts' && (!folder || folder.level > 1) && !offline
  /** One expandable node of the mounted folder tree. Children load on first expansion. */
  function branch(x: Item, depth: number): ReactNode {
    const open = expanded.includes(x.id)
    const children = s.items.filter((t) => t.parent === x.id && t.kind === 'folder' && !t.trashed)
    const m = isRoot(x) ? mountOf(x) : undefined
    return (
      <>
        <div className="row tree-node" style={{ paddingLeft: depth * 14 }}>
          <button
            className="flat toggle"
            aria-label={(open ? 'Collapse ' : 'Expand ') + x.name}
            aria-expanded={open}
            onClick={() => {
              expand(open ? expanded.filter((e) => e !== x.id) : [...expanded, x.id])
              if (!open && explore) void run(() => explore(x.id))
            }}
          >
            {open ? <ChevronDown /> : <ChevronRight />}
          </button>
          <button
            className={x.id === id ? 'chosen grow' : 'grow'}
            onClick={() => go(link(x))}
            {...dropTarget(x)}
          >
            {m && !m.writable ? <Lock /> : <Folder />}
            <span>{x.name}</span>
            {m && !m.available && <CloudOff className="end" aria-label="Offline" />}
          </button>
        </div>
        {open && children.map((c) => <div key={c.id}>{branch(c, depth + 1)}</div>)}
      </>
    )
  }
  // Repositories live in the creator's own drive; the server rejects them in others' folders.
  const repoAllowed = !folder || folder.owner === s.me.id
  // Sites live in My Drive, where Sites are set up and turned on.
  const siteAllowed = !!s.sites?.enabled && !mount && !folder?.mount
  /** The item type choice at the top of the New dialog. */
  const kindPicker = (
    <fieldset>
      <legend>Type</legend>
      <div className="kinds">
        {Object.entries(kinds)
          .filter(
            ([k]) =>
              // Mounted folders hold folders, documents, spreadsheets and presentations.
              k !== 'file' && (k !== 'repo' || (!mount && repoAllowed)) && (k !== 'site' || siteAllowed),
          )
          .map(([k, v]) => {
            const Icon = icons[k as keyof typeof icons]
            return (
              <label key={k} data-kind={k}>
                <input
                  type="radio"
                  name="kind"
                  value={k}
                  checked={k === newKind}
                  onChange={() => newKindSet(k)}
                />
                <Icon />
                {v}
              </label>
            )
          })}
      </div>
    </fieldset>
  )
  const empty = (
    {
      repositories: ['No repositories yet', 'Use New to create a repository.'],
      starred: ['No starred items', 'Star a file or folder from its actions menu to find it here.'],
      shared: ['Nothing shared yet', 'Items shared with you will appear here.'],
      recent: ['No recent items', 'Your recent files will appear here.'],
      trash: [
        'Trash is empty',
        'Items you move to trash stay here for ' +
          s.instance.retention +
          ' days, then are deleted permanently.',
      ],
      mounts: [
        'No mounted folders',
        s.me.admin
          ? 'Add a mount to share a directory from this server.'
          : 'Folders an administrator shares with you will appear here.',
      ],
    } as Record<string, string[]>
  )[view] || [
    'Nothing here yet',
    canCreate ? 'Drop files here or use New to create your first item.' : 'This folder is empty.',
  ]
  const showMounts = !!s.mounts?.length || s.me.admin
  /**
   * The folder list. Inside the app it sits in the sidebar under the pages, folding away with its
   * heading; rendered on its own (without the app's sidebar) it is a side panel.
   */
  const folderTree = (
    <section className="folders" aria-label="Folders">
      {toggleTree && (
        <button className="sidebar-heading" aria-expanded={tree} onClick={toggleTree}>
          <ChevronRight className="chevron" />
          <span>Folders</span>
        </button>
      )}
      {tree && (
        <div className="folder-list">
          {folders
            .slice()
            .sort((a, b) =>
              trail(folders, a.id)
                .map((x) => x.name)
                .join('/')
                .localeCompare(
                  trail(folders, b.id)
                    .map((x) => x.name)
                    .join('/'),
                ),
            )
            .map((x) => (
              <button
                className={x.id === id ? 'chosen' : ''}
                aria-current={x.id === id ? 'page' : undefined}
                key={x.id}
                title={x.name}
                style={{ paddingLeft: (Math.min(6, trail(folders, x.id).length) - 1) * 14 + 10 }}
                onClick={() => go(link(x))}
                {...dropTarget(x)}
              >
                <Folder />
                <span>{x.name}</span>
              </button>
            ))}
          {!folders.length && <small className="sidebar-empty">Folders you create appear here.</small>}
        </div>
      )}
      {tree && showMounts && (
        <div className="mount-tree">
          <span className="sidebar-subheading">Mounted folders</span>
          {s.mounts?.map((m) => {
            const root = s.items.find((t) => t.id === m.item)
            return root ? <div key={m.id}>{branch(root, 0)}</div> : null
          })}
          {s.me.admin && (
            <button className="add-mount" onClick={() => go('/admin/storage/add')}>
              <FolderPlus /> Add mount
            </button>
          )}
        </div>
      )}
    </section>
  )
  return (
    <div
      className={'split drive' + (dropping ? ' dropping' : '')}
      onDragOver={(e) => {
        e.preventDefault()
        if (canCreate && e.dataTransfer.types.includes('Files')) dropSet(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) dropSet(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        dropSet(false)
        if (e.dataTransfer.types.includes(DRAG)) return
        if (!e.dataTransfer.files.length) return
        if (!canCreate) {
          note(
            view === 'trash'
              ? 'Files can’t be uploaded to Trash. Open a folder first.'
              : 'You can view this folder but not add files to it.',
          )
          return
        }
        void run(() => send(e.dataTransfer.files))
      }}
    >
      {slot ? createPortal(folderTree, slot) : tree && folderTree}
      <main>
        <Transfers version={transfers} refresh={refresh} run={run} />
        <div className="row drive-heading">
          <div className="row crumbs">
            {path.length > 0 && (
              <>
                <button className="flat" onClick={() => go(home)}>
                  {label}
                </button>
                {path.slice(0, -1).map((x) => (
                  <button key={x.id} className="flat" title={x.name} onClick={() => go(link(x))}>
                    <ChevronRight />
                    <span>{x.name}</span>
                  </button>
                ))}
                <ChevronRight />
              </>
            )}
            <h1 title={path.at(-1)?.name}>{path.at(-1)?.name || label}</h1>
            {mount && !mount.writable && (
              <span className="badge" title="Files in this mounted folder can’t be changed">
                <Lock /> Read-only
              </span>
            )}
            {offline && (
              <span className="badge warn">
                <CloudOff /> Offline
              </span>
            )}
          </div>
          {view === 'mounts' && s.me.admin && (
            <button onClick={() => go('/admin/storage/add')}>
              <FolderPlus /> Add mount
            </button>
          )}
          {canCreate && (
            <>
              <input
                ref={files}
                hidden
                type="file"
                multiple
                onChange={(e) => run(() => send(e.target.files))}
              />
              <button onClick={() => files.current?.click()}>
                <Upload /> Upload
              </button>
              <button className="primary" onClick={openNew}>
                <Plus /> New
              </button>
            </>
          )}
        </div>
        <div className="row wrap tools filters">
          <select aria-label="Type" value={kind} onChange={(e) => kindSet(e.target.value)}>
            <option value="">All types</option>
            {Object.entries(kinds)
              .filter(([k]) => k !== 'site' || !!s.sites)
              .map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
          </select>
          {(view === 'trash' || !!q) && !!s.mounts?.length && (
            <select aria-label="Location" value={place} onChange={(e) => placeSet(e.target.value)}>
              <option value="">All locations</option>
              <option value="drive">My Drive</option>
              {s.mounts.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          )}
          <div className="row file-search">
            <Search size={16} />
            <input
              aria-label="Search files, text and tags"
              placeholder="Search files, text and tags"
              value={q}
              onChange={(e) => query(e.target.value)}
            />
            {q && (
              <button className="flat" aria-label="Clear search" onClick={() => query('')}>
                <X />
              </button>
            )}
          </div>
          {current.length > 0 && (
            <div className="row selection">
              <button className="flat" onClick={() => show('Actions')}>
                {current.length} selected · Actions
              </button>
              <button className="flat" aria-label="Clear selection" onClick={() => set([])}>
                <X />
              </button>
            </div>
          )}
          <select
            aria-label="Sort"
            className="end"
            value={sort}
            onChange={(e) => sortSet(e.target.value)}
          >
            {['Modified', 'Name', 'Largest'].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <div role="group" className="row layouts" aria-label="File layout">
            {['grid', 'list'].map((t) => (
              <button
                aria-label={t}
                key={t}
                aria-pressed={layout === t}
                onClick={() => {
                  layoutSet(t)
                  writeStored('layout', t)
                }}
              >
                {t === 'grid' ? <LayoutGrid /> : <List />}
              </button>
            ))}
          </div>
        </div>
        {progress && (
          <p className="upload-status" role="status">
            <LoaderCircle className="spin" /> Uploading {progress}
          </p>
        )}
        {view === 'trash' && rows.length > 0 && (
          <div className="callout trash-note">
            <Info />
            <div>
              Items in trash are deleted permanently after {s.instance.retention} days
              {rows.some((x) => x.mount) && ', or after their mounted folder’s retention period'}. Open
              an item’s actions to restore it.
            </div>
          </div>
        )}
        {offline && view === 'files' ? (
          <div className="empty" role="status">
            <CloudOff />
            <h2>This folder is unavailable</h2>
            <p>
              DevDrive can’t reach the storage for “{mount.name}”. Your files stay on the server and will
              reappear when it reconnects.
              {mount.seen && ' Last connected ' + when(mount.seen) + '.'}
            </p>
            {mount.error && <p className="muted">{mount.error}</p>}
            <button onClick={() => run(refresh)}>
              <RefreshCw /> Try again
            </button>
          </div>
        ) : (
          !rows.length && (
            <div className="empty">
              {filtered ? <Search /> : <FolderOpen />}
              <h2>{filtered ? 'No matching items' : empty[0]}</h2>
              {filtered ? (
                <button
                  onClick={() => {
                    query('')
                    kindSet('')
                  }}
                >
                  Clear filters
                </button>
              ) : (
                <p>{empty[1]}</p>
              )}
            </div>
          )
        )}
        {layout === 'list' && rows.length > 0 && (
          <div className="list-head" role="group" aria-label="Sort by">
            {(
              [
                ['Name', 'Name'],
                ['Kind', ''],
                ['Modified', 'Modified'],
                ['Size', 'Largest'],
              ] as const
            ).map(([label, by]) =>
              by ? (
                <button
                  key={label}
                  className={'flat' + (sort === by ? ' sorted' : '')}
                  aria-pressed={sort === by}
                  onClick={() => sortSet(by)}
                >
                  {label}
                  {sort === by && <ChevronDown aria-hidden />}
                </button>
              ) : (
                <span key={label}>{label}</span>
              ),
            )}
          </div>
        )}
        <div
          className={layout}
          ref={grid}
          onClick={(e) => {
            if (e.target === e.currentTarget) set([])
          }}
        >
          {rows.map((x, i) => {
            const Icon = x.repo ? GitBranch : icons[x.kind as keyof typeof icons]
            return (
              <article
                aria-label={x.name}
                data-kind={x.kind}
                tabIndex={0}
                key={x.id}
                className={selected.includes(x.id) ? 'chosen' : ''}
                draggable={
                  !x.trashed && ['file', 'folder'].includes(x.kind) && !!(x.mount || x.level === 3)
                }
                onDragStart={(e) => {
                  e.dataTransfer.setData(
                    DRAG,
                    JSON.stringify(selected.includes(x.id) ? selected : [x.id]),
                  )
                  e.dataTransfer.effectAllowed = 'copyMove'
                }}
                {...dropTarget(x)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
                  if (e.key === 'Escape' && selected.length) {
                    e.preventDefault()
                    set([])
                  }
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
                    e.preventDefault()
                    set(rows.map((r) => r.id))
                  }
                  if ((e.key === 'Delete' || e.key === 'Backspace') && trashable) {
                    e.preventDefault()
                    perform('trash')
                  }
                  if (e.key === 'Enter') open(x)
                  if (e.key === ' ') {
                    e.preventDefault()
                    set(select(selected, x.id, true))
                  }
                  if (e.key.startsWith('Arrow')) {
                    e.preventDefault()
                    const cols =
                      layout === 'list'
                        ? 1
                        : getComputedStyle(grid.current!).gridTemplateColumns.split(' ').length
                    const j =
                      i + ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[e.key] || 0)
                    ;(grid.current!.children[j] as HTMLElement)?.focus()
                  }
                }}
                onClick={(e) => set(select(selected, x.id, e.metaKey || e.ctrlKey || e.shiftKey))}
                onDoubleClick={() => open(x)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  if (!selected.includes(x.id)) set([x.id])
                  show('Actions')
                }}
              >
                {layout === 'grid' && <Tile x={x} />}
                <div className="row meta">
                  <Icon />
                  <button
                    className="flat title"
                    title={x.name}
                    onClick={(e) => {
                      e.stopPropagation()
                      open(x)
                    }}
                  >
                    {x.name}
                  </button>
                  {x.star && <Star className="favorite" fill="currentColor" aria-label="Starred" />}
                  {isRoot(x) && !mountOf(x)?.writable && (
                    <Lock className="state" aria-label="Read-only" />
                  )}
                  {isRoot(x) && mountOf(x)?.available === false && (
                    <CloudOff className="state" aria-label="Offline" />
                  )}
                  <small>
                    <span>
                      {isRoot(x)
                        ? 'Mounted folder'
                        : x.repo
                          ? 'Git repository'
                          : kinds[x.kind as keyof typeof kinds]}
                    </span>
                    <time dateTime={x.updated} title={new Date(x.updated).toLocaleString()}>
                      {day(x.updated)}
                    </time>
                    {x.size > 0 && <span>{bytes(x.size)}</span>}
                    {siteBadge(x) && (
                      <span className={'site-state ' + siteBadge(x)!.tone}>{siteBadge(x)!.label}</span>
                    )}
                    {view === 'trash' && expiry(x) && (
                      <span title="Deleted permanently after this date">Deletes {day(expiry(x)!)}</span>
                    )}
                  </small>
                  <button
                    className="flat more"
                    aria-label={`Actions for ${x.name}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      set([x.id])
                      show('Actions')
                    }}
                  >
                    <Ellipsis />
                  </button>
                </div>
              </article>
            )
          })}
        </div>
        {listing?.next && !filtered && !offline && (
          <button
            className="load-more"
            disabled={loadingMore}
            onClick={() => {
              setLoadingMore(true)
              void run(async () => more?.()).finally(() => setLoadingMore(false))
            }}
          >
            {loadingMore ? <LoaderCircle className="spin" /> : <ChevronDown />}
            Load more · {rows.filter((x) => x.parent === id).length} of {listing.total}
          </button>
        )}
      </main>
      {ask && (
        <Dialog title="Name conflict" close={() => ask.resolve({ choice: 'skip', all: true })}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              ask.resolve({ choice: f.get('choice') as Conflict, all: f.has('all') })
            }}
          >
            <p>
              An item named “{ask.name}” already exists in this folder. Files in mounted folders are
              changed on the server directly.
            </p>
            <fieldset className="choices">
              <legend>Choose what to do</legend>
              {conflictChoices.map(([value, title, hint]) => (
                <label key={value} className="check">
                  <input type="radio" name="choice" value={value} defaultChecked={value === 'keep'} />
                  <span>
                    {title}
                    <small>{hint}</small>
                  </span>
                </label>
              ))}
            </fieldset>
            <label className="check">
              <input type="checkbox" name="all" /> Apply to all conflicts
            </label>
            <div className="dialog-actions">
              <button type="button" onClick={() => ask.resolve({ choice: 'skip', all: true })}>
                Cancel remaining
              </button>
              <button className="primary">Continue</button>
            </div>
          </form>
        </Dialog>
      )}
      {modal && (
        <Dialog title={modal} close={() => show('')}>
          {['Rename', 'Edit tags', 'Duplicate'].includes(modal) && selectedOne ? (
            <form
              key={modal}
              onSubmit={(e) => {
                e.preventDefault()
                const value = String(new FormData(e.currentTarget).get('value'))
                if (modal === 'Edit tags') perform('tag', { value })
                else perform(modal === 'Rename' ? 'rename' : 'copy', { name: value })
              }}
            >
              <label>
                {modal === 'Edit tags' ? 'Comma-separated tags' : 'Name'}
                <input
                  autoFocus
                  name="value"
                  onFocus={(e) => {
                    // Rename selects the name without its extension, as file managers do.
                    if (modal !== 'Rename' || selectedOne.kind !== 'file') return
                    const dot = e.target.value.lastIndexOf('.')
                    if (dot > 0) e.target.setSelectionRange(0, dot)
                  }}
                  required={modal !== 'Edit tags'}
                  placeholder={modal === 'Edit tags' ? 'design, q3, draft' : undefined}
                  defaultValue={
                    modal === 'Edit tags'
                      ? selectedOne.tags.join(', ')
                      : modal === 'Duplicate'
                        ? 'Copy of ' + selectedOne.name
                        : selectedOne.name
                  }
                />
              </label>
              <div className="dialog-actions">
                <button type="button" onClick={() => show('')}>
                  Cancel
                </button>
                <button className="primary">{modal === 'Duplicate' ? 'Duplicate' : 'Save'}</button>
              </div>
            </form>
          ) : modal === 'From template' ? (
            <>
              <TemplatePicker
                busy={creating}
                onPick={(choice) =>
                  void run(async () => {
                    setCreating(true)
                    try {
                      const x =
                        'template' in choice
                          ? await createFromTemplate(choice.template, { parent: destination })
                          : await createWithBody({
                              name:
                                'Untitled ' + kinds[choice.blank as keyof typeof kinds].toLowerCase(),
                              kind: choice.blank,
                              parent: destination,
                            })
                      show('')
                      await refresh()
                      go(link(x))
                    } finally {
                      setCreating(false)
                    }
                  })
                }
              />
              <div className="dialog-actions">
                <button type="button" onClick={openNew}>
                  Back
                </button>
              </div>
            </>
          ) : modal === 'New' && newKind === 'site' ? (
            <NewSiteForm
              origin={s.sites!.url}
              handle={!folder || folder.owner === s.me.id ? s.me.handle : undefined}
              parent={destination}
              files={!!s.sites!.files}
              before={kindPicker}
              close={() => show('')}
              run={run}
              created={(x) =>
                void run(async () => {
                  show('')
                  await refresh()
                  go('/sites/' + x.id)
                })
              }
            />
          ) : modal === 'New' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const values = Object.fromEntries(new FormData(e.currentTarget))
                const kind = String(values.kind)
                const name =
                  String(values.name ?? '').trim() ||
                  'Untitled ' + kinds[kind as keyof typeof kinds].toLowerCase()
                void run(async () => {
                  const x = await action('create', { ...values, name, parent: destination })
                  await refresh()
                  go(link(x))
                })
              }}
            >
              {kindPicker}
              {newKind === 'repo' ? (
                <label key="repo">
                  Repository name
                  <input
                    name="name"
                    required
                    autoFocus
                    placeholder="my-project"
                    pattern="[a-z0-9][a-z0-9._\-]{0,80}"
                    title="Lowercase letters, numbers, dots, dashes and underscores"
                  />
                  <small>
                    Lowercase letters, numbers, dots, dashes and underscores. It becomes part of the
                    clone URL: {s.me.handle}/<em>name</em>.git
                  </small>
                </label>
              ) : (
                <label key="name">
                  Name
                  <input
                    name="name"
                    autoFocus
                    placeholder={'Untitled ' + kinds[newKind as keyof typeof kinds].toLowerCase()}
                  />
                </label>
              )}
              <div className="dialog-actions">
                <button type="button" className="flat" onClick={() => show('From template')}>
                  <LayoutTemplate /> From template…
                </button>
                <button type="button" onClick={() => show('')}>
                  Cancel
                </button>
                <button className="primary">Create</button>
              </div>
            </form>
          ) : modal === 'Delete forever' ? (
            <section className="stack">
              <p>
                Permanently delete{' '}
                {current.length === 1 ? '“' + selectedOne?.name + '”' : current.length + ' items'} from
                the server? This can’t be undone in DevDrive. Only a separate host backup can recover{' '}
                {current.length === 1 ? 'it' : 'them'}.
              </p>
              <div className="dialog-actions">
                <button type="button" onClick={() => show('')}>
                  Cancel
                </button>
                <button className="primary danger" onClick={() => perform('purge')}>
                  Delete forever
                </button>
              </div>
            </section>
          ) : modal === 'Move' || modal === 'Restore to' || modal === 'Copy to' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget)
                const parent = String(f.get('parent') || '') || null
                const value = (f.get('conflict') || 'keep') as Conflict
                const target = choices.find((t) => t.id === parent)
                const ids = current.map((x) => x.id)
                if (modal === 'Restore to') perform('restore', { parent })
                else if (modal === 'Copy to' || (target && crossing(current, target)))
                  void run(async () => {
                    await cross(modal === 'Copy to' ? 'copyTo' : 'moveTo', ids, parent, value)
                    show('')
                  })
                // Moving items to the folder they are already in changes nothing.
                else if (current.every((x) => x.parent === parent)) show('')
                else perform('move', { parent, edit: true, value })
              }}
            >
              <p className="muted">
                {modal === 'Copy to'
                  ? 'Copies run in the background. Each file is checked against the original.'
                  : modal === 'Restore to'
                    ? 'Choose a folder in the same mounted folder.'
                    : current.some((x) => x.mount)
                      ? 'This changes the original files on the server. Moving to another storage location copies and checks each file, then moves the originals to trash.'
                      : 'Moving ' +
                        (current.length === 1 ? 'this item' : current.length + ' items') +
                        ' can change who has access through shared folders. Moving to a mounted folder copies and checks each file, then moves the originals to trash.'}
              </p>
              <label>
                Destination
                <select
                  name="parent"
                  defaultValue={modal === 'Move' ? (selectedOne?.parent ?? '') : undefined}
                >
                  {[...new Set(choices.map((t) => t.group))].map((group) => (
                    <optgroup key={group} label={group}>
                      {choices
                        .filter((t) => t.group === group)
                        .map((t) => (
                          <option key={t.id ?? ''} value={t.id ?? ''}>
                            {t.label}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
                {choices.some((t) => t.mount) && (
                  <small>Mounted folders list only the folders you’ve opened.</small>
                )}
              </label>
              {modal !== 'Restore to' &&
                (current.some((x) => x.mount) || choices.some((t) => t.mount)) && (
                  <label>
                    If an item with the same name exists
                    <select name="conflict" defaultValue="keep">
                      {conflictChoices.map(([value, title]) => (
                        <option key={value} value={value}>
                          {title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              <div className="dialog-actions">
                <button type="button" onClick={() => show('')}>
                  Cancel
                </button>
                <button className="primary" disabled={!choices.length}>
                  {modal === 'Restore to'
                    ? 'Restore here'
                    : modal === 'Copy to'
                      ? 'Copy here'
                      : 'Move here'}
                </button>
              </div>
            </form>
          ) : (
            selectedOne && (
              <section className="menu">
                <p>{current.length === 1 ? selectedOne.name : current.length + ' items selected'}</p>
                {view === 'trash' ? (
                  <>
                    <button onClick={() => perform('restore')}>
                      <RotateCcw />
                      Restore
                    </button>
                    {current.length === 1 && selectedOne.mount && selectedOne.level > 1 && (
                      <button onClick={() => show('Restore to')}>
                        <FolderInput />
                        Restore to…
                      </button>
                    )}
                    {current.every((x) => x.mount && x.level === 3) && (
                      <button className="danger" onClick={() => show('Delete forever')}>
                        <Trash2 />
                        Delete forever
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <button onClick={() => perform('star', { edit: !selectedOne.star })}>
                      <Star />
                      {selectedOne.star ? 'Unstar' : 'Star'}
                    </button>
                    {current.length === 1 && (
                      <>
                        {selectedOne.repo === 'work' && (
                          <button onClick={() => go('/repositories/' + selectedOne.id)}>
                            <GitBranch />
                            Open repository
                          </button>
                        )}
                        {selectedOne.kind === 'file' && (
                          <a href={media(selectedOne, '&save')}>
                            <Download />
                            Download
                          </a>
                        )}
                        {(selectedOne.mount ? true : selectedOne.level === 3) && (
                          <button
                            onClick={() => {
                              show('')
                              share(selectedOne)
                            }}
                          >
                            <Share2 />
                            Share
                          </button>
                        )}
                        {selectedOne.level > 1 && !isRoot(selectedOne) && (
                          <>
                            <button onClick={() => show('Rename')}>
                              <Pencil />
                              Rename
                            </button>
                            <button onClick={() => show('Edit tags')}>
                              <Tags />
                              Edit tags
                            </button>
                          </>
                        )}
                        {selectedOne.site && selectedOne.site.live !== null && (
                          <a href={selectedOne.site.address} target="_blank" rel="noreferrer">
                            <ExternalLink />
                            Open published site
                          </a>
                        )}
                        {(selectedOne.mount
                          ? selectedOne.kind === 'file' && selectedOne.level > 1
                          : (selectedOne.head > 0 ||
                              (selectedOne.kind === 'site' &&
                                !!s.sites?.enabled &&
                                selectedOne.site?.format !== 'files')) &&
                            selectedOne.level === 3) && (
                          <button onClick={() => show('Duplicate')}>
                            <Copy />
                            Duplicate
                          </button>
                        )}
                      </>
                    )}
                    {current.length === 1 && isRoot(selectedOne) && s.me.admin && (
                      <button onClick={() => go('/admin/storage')}>
                        <HardDrive />
                        Manage mount
                      </button>
                    )}
                    {copyable && (
                      <button onClick={() => show('Copy to')}>
                        <CopyPlus />
                        Copy to…
                      </button>
                    )}
                    {current.every((x) => (x.mount ? x.level > 1 && !isRoot(x) : x.level === 3)) && (
                      <>
                        <button onClick={() => show('Move')}>
                          <FolderInput />
                          Move
                        </button>
                        <button className="danger" onClick={() => perform('trash')}>
                          <Trash2 />
                          Move to trash
                        </button>
                      </>
                    )}
                  </>
                )}
              </section>
            )
          )}
        </Dialog>
      )}
      {notice && (
        <Notice
          key={notice.id}
          close={() => noticeSet(undefined)}
          action={notice.undo && { label: 'Undo', run: notice.undo }}
        >
          {notice.text}
        </Notice>
      )}
    </div>
  )
}
