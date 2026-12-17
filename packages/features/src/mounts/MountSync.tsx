// Settings → Sync: choose mounted folders to keep on this computer. Each mount, and each folder
// inside it, shows its indexed size before anything is chosen; nothing downloads until Apply.
import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, GitBranch, HardDrive, Folder } from 'lucide-react'
import {
  action,
  bytes,
  type FolderSizes,
  type MountSummary,
  type State,
} from '../../../contracts/src/client'

type Sizes = Record<string, FolderSizes | 'loading' | 'failed'>

/** "1.2 GB · 340 files", or "At least …" while the index is incomplete. */
export function describeSize(x: { size: number; files: number }, complete = true) {
  const text = bytes(x.size) + ' · ' + x.files.toLocaleString() + (x.files === 1 ? ' file' : ' files')
  return complete ? text : 'At least ' + text
}

export function MountSync({ s, selected }: { s: State; selected: string[] }) {
  const mounts = s.mounts ?? []
  const [picked, pick] = useState(() => new Set(selected))
  const [open, setOpen] = useState(() => new Set<string>())
  const [sizes, setSizes] = useState<Sizes>({})
  const load = (id: string) => {
    if (sizes[id] && sizes[id] !== 'failed') return
    setSizes((cur) => ({ ...cur, [id]: 'loading' }))
    action<FolderSizes>('sizes', { id }).then(
      (r) => setSizes((cur) => ({ ...cur, [id]: r })),
      () => setSizes((cur) => ({ ...cur, [id]: 'failed' })),
    )
  }
  useEffect(() => {
    for (const m of mounts) if (m.available) load(m.item)
  }, [mounts.map((m) => m.item).join()])
  if (!mounts.length) return null
  function toggle(id: string, on: boolean) {
    pick((cur) => {
      const next = new Set(cur)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }
  function expand(id: string) {
    setOpen((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else {
        next.add(id)
        load(id)
      }
      return next
    })
  }
  /**
   * One folder row and, when expanded, its child folders. `covered` means an ancestor is chosen.
   * A render function rather than a component, so rows keep focus across updates.
   */
  function node({
    id,
    name,
    m,
    size,
    complete,
    covered,
    depth,
    repo,
  }: {
    id: string
    name: string
    m: MountSummary
    size?: { size: number; files: number }
    complete: boolean
    covered: boolean
    depth: number
    repo?: string | null
  }): ReactNode {
    const blocked = !m.available ? 'Offline' : !m.sync ? 'Sync is turned off' : ''
    const chosen = picked.has(id)
    const loaded = sizes[id]
    const children = typeof loaded === 'object' ? loaded.folders : []
    return (
      <>
        <div className="row check" style={{ paddingLeft: depth * 24 }}>
          <button
            type="button"
            className="flat icon"
            aria-label={(open.has(id) ? 'Hide folders in ' : 'Show folders in ') + name}
            aria-expanded={open.has(id)}
            disabled={!m.available}
            onClick={() => expand(id)}
          >
            {open.has(id) ? <ChevronDown /> : <ChevronRight />}
          </button>
          <label className="check grow">
            <input
              type="checkbox"
              name={blocked || covered ? undefined : 'folder'}
              value={id}
              checked={chosen || covered}
              disabled={!!blocked || covered}
              onChange={(e) => toggle(id, e.target.checked)}
            />
            {depth ? repo ? <GitBranch /> : <Folder /> : <HardDrive />}
            {name}
          </label>
          {/* A chosen folder in a mount that is offline or turned off stays chosen. */}
          {blocked && chosen && <input type="hidden" name="folder" value={id} />}
          <small className="muted">
            {blocked ||
              (size
                ? describeSize(size, complete)
                : loaded === 'failed'
                  ? 'Size unavailable'
                  : 'Measuring…')}
          </small>
          {!depth && !blocked && m.level < 2 && <span className="badge">Download only</span>}
        </div>
        {open.has(id) &&
          (loaded === 'loading' || !loaded ? (
            <p className="muted" style={{ paddingLeft: (depth + 1) * 24 }} role="status">
              Loading folders…
            </p>
          ) : loaded === 'failed' ? (
            <p className="muted" style={{ paddingLeft: (depth + 1) * 24 }} role="alert">
              Couldn’t load folders.
            </p>
          ) : !children.length ? (
            <p className="muted" style={{ paddingLeft: (depth + 1) * 24 }}>
              No folders inside.
            </p>
          ) : (
            children.map((c) => (
              <Fragment key={c.id}>
                {node({
                  id: c.id,
                  name: c.name,
                  m,
                  size: c,
                  complete: loaded.complete,
                  covered: covered || chosen,
                  depth: depth + 1,
                  repo: c.repo,
                })}
              </Fragment>
            ))
          ))}
      </>
    )
  }
  return (
    <div className="stack">
      <h4>Mounted folders</h4>
      <p className="muted">
        Sizes come from DevDrive’s index. Choose a whole mount or folders inside it. Read-only mounts
        download only, and files you delete here are never deleted on the server.
      </p>
      <div className="checklist" aria-label="Mounted folders">
        {mounts.map((m) => {
          const root = sizes[m.item]
          return (
            <Fragment key={m.id}>
              {node({
                id: m.item,
                name: m.name,
                m,
                size: typeof root === 'object' ? root : undefined,
                complete: typeof root === 'object' ? root.complete : true,
                covered: false,
                depth: 0,
              })}
            </Fragment>
          )
        })}
      </div>
    </div>
  )
}
