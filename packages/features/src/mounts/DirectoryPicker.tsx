import { useEffect, useState } from 'react'
import { ChevronRight, CircleAlert, Folder, FolderLock, HardDrive, LoaderCircle } from 'lucide-react'
import { bytes, mountAction, type Directory, type Root } from '../../../contracts/src/client'

export type Selection = { root: string; path: string; info: Directory }
/** Why a directory can't be registered, or an empty string when it can. */
export const unavailable = (d?: Directory) =>
  !d ? 'Choose a directory' : d.blocked || (d.mount ? 'Already part of “' + d.mount + '”' : '')

/**
 * Browses the configured storage roots. Only directories inside those roots are shown; links,
 * hidden directories and DevDrive’s internal storage are left out by the server.
 */
export function DirectoryPicker({
  value,
  onChange,
}: {
  value?: Selection
  onChange: (s: Selection) => void
}) {
  const [roots, setRoots] = useState<Root[]>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function open(root: string, path: string) {
    setBusy(true)
    setError('')
    try {
      onChange({ root, path, info: await mountAction<Directory>('directories', { root, path }) })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void mountAction<Root[]>('roots')
      .then((r) => {
        setRoots(r)
        const first = value?.root ?? r.find((x) => x.available)?.name
        if (first) void open(first, value?.path ?? '')
      })
      .catch((e) => setError((e as Error).message))
  }, [])
  const d = value?.info
  const crumbs = value?.path ? value.path.split('/') : []
  if (roots && !roots.length)
    return (
      <div className="callout warn" role="status">
        <CircleAlert />
        <div>
          <strong>No storage roots are configured</strong>
          <p>
            Set MOUNT_ROOTS for the web and worker services and bind the host directories into both
            containers. See docs/self-hosting/mounted-folders.md.
          </p>
        </div>
      </div>
    )
  return (
    <div className="picker">
      <div className="row wrap picker-roots" role="group" aria-label="Storage roots">
        {roots?.map((r) => (
          <button
            key={r.name}
            type="button"
            aria-pressed={value?.root === r.name}
            disabled={!r.available || busy}
            title={r.available ? undefined : 'Unavailable'}
            onClick={() => open(r.name, '')}
          >
            <HardDrive /> {r.name}
            {r.free !== undefined && <small>{bytes(r.free)} free</small>}
          </button>
        ))}
      </div>
      {value && (
        <nav className="row wrap crumbs" aria-label="Location">
          <button type="button" className="flat" onClick={() => open(value.root, '')}>
            {value.root}
          </button>
          {crumbs.map((c, i) => (
            <button
              type="button"
              key={i}
              className="flat"
              onClick={() => open(value.root, crumbs.slice(0, i + 1).join('/'))}
            >
              <ChevronRight />
              <span>{c}</span>
            </button>
          ))}
        </nav>
      )}
      <div className="rows picker-list" aria-busy={busy}>
        {busy && !d && (
          <p>
            <LoaderCircle className="spin" /> Loading…
          </p>
        )}
        {d?.directories.map((x) => (
          <button
            type="button"
            key={x.path}
            className="row-link"
            disabled={busy}
            onClick={() => open(d.root, x.path)}
          >
            {x.mount || x.blocked ? <FolderLock /> : <Folder />}
            <span className="main">
              <span>{x.name}</span>
              {(x.mount || x.blocked) && <small>{x.blocked || 'Mounted as “' + x.mount + '”'}</small>}
            </span>
            <ChevronRight />
          </button>
        ))}
        {d && !d.directories.length && <p className="muted">No subdirectories</p>}
      </div>
      {error && <p role="alert">{error}</p>}
      {d && (
        <dl className="kv picker-summary">
          <dt>Selected</dt>
          <dd className="mono">
            {d.root}:/{d.path}
          </dd>
          <dt>Availability</dt>
          <dd>{d.writable ? 'Online · writable by DevDrive' : 'Online · read-only for DevDrive'}</dd>
          {d.free !== undefined && (
            <>
              <dt>Free space</dt>
              <dd>
                {bytes(d.free)} of {bytes(d.total || 0)}
              </dd>
            </>
          )}
          {unavailable(d) && (
            <>
              <dt>Status</dt>
              <dd role="status">{unavailable(d)}</dd>
            </>
          )}
        </dl>
      )}
    </div>
  )
}
