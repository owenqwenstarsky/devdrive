import { useState, useRef, useEffect } from 'react'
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
  LayoutTemplate,
} from 'lucide-react'
import {
  action,
  upload,
  bytes,
  media,
  detail,
  request,
  type State,
  type Item,
} from '../../../contracts/src/client'
import type { Props } from '../App'
import { filter, trail, link, views, routes, select } from './model'
import { Dialog } from '../../../ui/src/Shell'
import { day } from '../../../ui/src/Parts'
import { readStored, writeStored } from '../../../ui/src/platform'
import { extractText } from '../../../editors/src/model/extractText'
import { TemplatePicker, createFromTemplate, createWithBody } from '../../../editors/src/shell/Templates'
const icons = {
  folder: Folder,
  file: File,
  doc: FileText,
  sheet: Sheet,
  slides: Presentation,
  repo: GitBranch,
}
const kinds = {
  folder: 'Folder',
  file: 'File',
  doc: 'Document',
  sheet: 'Spreadsheet',
  slides: 'Presentation',
  repo: 'Repository',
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
export function Drive({ s, go, refresh, run, parts, share, tree }: Props & { tree: boolean }) {
  const [view = 'files', id] = parts,
    [layout, layoutSet] = useState(() => readStored('layout') || 'grid'),
    [sort, sortSet] = useState('Modified'),
    [kind, kindSet] = useState(''),
    [q, query] = useState(''),
    [selected, set] = useState<string[]>([]),
    [modal, show] = useState(''),
    [progress, report] = useState(''),
    [creating, setCreating] = useState(false)
  const files = useRef<HTMLInputElement>(null),
    grid = useRef<HTMLDivElement>(null)
  const [hits, match] = useState<Item[]>([])
  useEffect(() => {
    match([])
    if (!q) return
    const abort = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const data = await request<State>('search?q=' + encodeURIComponent(q))
        if (!abort.signal.aborted) match(data.items)
      } catch {}
    }, 250)
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [q])
  const rows = filter(s.items, view, id, s.me.id, q, kind, sort)
  if (q)
    for (const t of hits)
      if (
        !!t.trashed === (view === 'trash') &&
        (!kind || t.kind === kind) &&
        !rows.some((r) => r.id === t.id)
      )
        rows.push(t)
  const current = rows.filter((x) => selected.includes(x.id)),
    folder = s.items.find((x) => x.id === id)
  const folders = s.items.filter((x) => !x.trashed && x.kind === 'folder' && x.owner === s.me.id)
  const destination = view === 'files' ? id || null : null
  async function send(input: FileList | null) {
    if (!input) return
    try {
      for (const f of Array.from(input)) {
        report(f.name)
        await upload(
          f,
          destination,
          (n) => report(f.name + ' · ' + Math.floor(n * 100) + '%'),
          undefined,
          s.me.id,
        )
        await refresh()
      }
    } finally {
      report('')
      if (files.current) files.current.value = ''
    }
  }
  function perform(op: string, extra: object = {}) {
    void run(async () => {
      for (const x of current) await action(op, { id: x.id, ...extra })
      show('')
      set([])
      await refresh()
    })
  }
  const selectedOne = current[0]
  const open = (x: Item) => {
    if (x.trashed) {
      set([x.id])
      show('Actions')
    } else go(link(x))
  }
  const path = trail(s.items, id)
  const label = views[routes.indexOf(view)] || 'Files'
  const filtered = !!(q || kind)
  const canCreate = view !== 'trash' && (!folder || folder.level > 1)
  const empty = (
    {
      repositories: ['No repositories yet', 'Use New to create a repository.'],
      starred: ['No starred items', 'Star a file or folder from its actions menu to find it here.'],
      shared: ['Nothing shared yet', 'Items shared with you will appear here.'],
      recent: ['No recent items', 'Your recent files will appear here.'],
      trash: ['Trash is empty', 'Items you move to trash will appear here.'],
    } as Record<string, string[]>
  )[view] || [
    'Nothing here yet',
    canCreate ? 'Drop files here or use New to create your first item.' : 'This folder is empty.',
  ]
  return (
    <div
      className="split drive"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        void run(() => send(e.dataTransfer.files))
      }}
    >
      {tree && (
        <aside className="folders" aria-label="Folders">
          <span className="aside-label">Folders</span>
          <button className={!id && view === 'files' ? 'chosen' : ''} onClick={() => go('/files')}>
            <FolderOpen /> All files
          </button>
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
                key={x.id}
                style={{ paddingLeft: Math.min(6, trail(folders, x.id).length) * 14 + 10 }}
                onClick={() => go(link(x))}
              >
                <Folder />
                {x.name}
              </button>
            ))}
          <hr />
          <h3 className="row">
            <HardDrive size={15} /> Storage
          </h3>
          {s.usage.max > 0 && (
            <progress aria-label="Storage used" value={s.usage.used} max={s.usage.max} />
          )}
          <small>
            {bytes(s.usage.used)} / {s.usage.max ? bytes(s.usage.max) : 'Unlimited'}
          </small>
        </aside>
      )}
      <main>
        <div className="row drive-heading">
          <div className="row crumbs">
            {path.length > 0 && (
              <>
                <button className="flat" onClick={() => go('/' + view)}>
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
          </div>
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
              <button className="primary" onClick={() => show('New')}>
                <Plus /> New
              </button>
            </>
          )}
        </div>
        <div className="row wrap tools filters">
          <select aria-label="Type" value={kind} onChange={(e) => kindSet(e.target.value)}>
            <option value="">All types</option>
            {Object.entries(kinds).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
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
        {!rows.length && (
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
        )}
        <div className={layout} ref={grid}>
          {rows.map((x, i) => {
            const Icon = icons[x.kind as keyof typeof icons]
            return (
              <article
                aria-label={x.name}
                data-kind={x.kind}
                tabIndex={0}
                key={x.id}
                className={selected.includes(x.id) ? 'chosen' : ''}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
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
                  <small>
                    <span>{kinds[x.kind as keyof typeof kinds]}</span>
                    <time dateTime={x.updated} title={new Date(x.updated).toLocaleString()}>
                      {day(x.updated)}
                    </time>
                    {x.size > 0 && <span>{bytes(x.size)}</span>}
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
      </main>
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
                <button type="button" onClick={() => show('New')}>
                  Back
                </button>
              </div>
            </>
          ) : modal === 'New' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const values = Object.fromEntries(new FormData(e.currentTarget))
                void run(async () => {
                  const x = await action('create', { ...values, parent: destination })
                  await refresh()
                  go(link(x))
                })
              }}
            >
              <fieldset>
                <legend>Type</legend>
                <div className="kinds">
                  {Object.entries(kinds)
                    .filter(([k]) => k !== 'file')
                    .map(([k, v]) => {
                      const Icon = icons[k as keyof typeof icons]
                      return (
                        <label key={k} data-kind={k}>
                          <input
                            type="radio"
                            name="kind"
                            value={k}
                            defaultChecked={k === (view === 'repositories' ? 'repo' : 'folder')}
                          />
                          <Icon />
                          {v}
                        </label>
                      )
                    })}
                </div>
              </fieldset>
              <label>
                Name
                <input name="name" required autoFocus placeholder="Untitled" />
              </label>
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
          ) : modal === 'Move' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                perform('move', { parent: new FormData(e.currentTarget).get('parent'), edit: true })
              }}
            >
              <p className="muted">
                Moving {current.length === 1 ? 'this item' : current.length + ' items'} can change who
                has access through shared folders.
              </p>
              <label>
                Destination
                <select name="parent">
                  <option value="">All files</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {trail(folders, f.id)
                        .map((t) => t.name)
                        .join(' / ')}
                    </option>
                  ))}
                </select>
              </label>
              <div className="dialog-actions">
                <button type="button" onClick={() => show('')}>
                  Cancel
                </button>
                <button className="primary">Move here</button>
              </div>
            </form>
          ) : (
            selectedOne && (
              <section className="menu">
                <p>{current.length === 1 ? selectedOne.name : current.length + ' items selected'}</p>
                {view === 'trash' ? (
                  <button onClick={() => perform('restore')}>
                    <RotateCcw />
                    Restore
                  </button>
                ) : (
                  <>
                    <button onClick={() => perform('star', { edit: !selectedOne.star })}>
                      <Star />
                      {selectedOne.star ? 'Unstar' : 'Star'}
                    </button>
                    {current.length === 1 && (
                      <>
                        {selectedOne.kind === 'file' && (
                          <a href={media(selectedOne, '&save')}>
                            <Download />
                            Download
                          </a>
                        )}
                        {selectedOne.level === 3 && (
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
                        {selectedOne.level > 1 && (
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
                        {selectedOne.head > 0 && selectedOne.level === 3 && (
                          <button onClick={() => show('Duplicate')}>
                            <Copy />
                            Duplicate
                          </button>
                        )}
                      </>
                    )}
                    {current.every((x) => x.level === 3) && (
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
    </div>
  )
}
