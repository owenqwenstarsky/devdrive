import { useEffect, useState } from 'react'
import {
  Archive,
  History,
  CloudOff,
  Database,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Lock,
  Pencil,
  Power,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  Unplug,
} from 'lucide-react'
import {
  bytes,
  mountAction,
  type MountAdmin,
  type MountRow,
  type State,
} from '../../../contracts/src/client'
import { Dialog } from '../../../ui/src/Shell'
import { Empty, Loading, when } from '../../../ui/src/Parts'
import { MountDialog } from './MountDialog'

function status(m: MountRow) {
  if (m.disabled) return { label: 'Disabled', tone: '' }
  if (!m.available) return { label: 'Offline since ' + when(m.checked), tone: 'bad' }
  if (m.scan && !m.scan.finished)
    return { label: 'Indexing · ' + m.scan.entries + ' items', tone: 'accent' }
  return { label: 'Online', tone: 'ok' }
}

/** Administration → Storage → Mounted folders: registration, status, access and reporting. */
export function MountSettings({
  s,
  go,
  run,
  refresh,
  adding,
}: {
  s: State
  go: (url: string) => void
  run: (fn: () => Promise<unknown>) => Promise<void>
  refresh: () => Promise<void>
  adding: boolean
}) {
  const [data, set] = useState<MountAdmin>(),
    [dialog, show] = useState<'add' | MountRow | undefined>(adding ? 'add' : undefined),
    [removing, remove] = useState<MountRow>()
  const load = async () => set(await mountAction<MountAdmin>('list'))
  useEffect(() => {
    void run(load)
  }, [])
  const act = (op: string, m: MountRow, extra: object = {}) =>
    run(async () => {
      await mountAction(op, { id: m.id, ...extra })
      await load()
      await refresh()
    })
  const close = () => {
    show(undefined)
    if (adding) go('/admin/storage')
  }
  return (
    <section className="stack" id="mounts" aria-labelledby="mounts-title">
      <div className="row wrap">
        <div className="grow">
          <h2 className="rows-title" id="mounts-title">
            Mounted folders
          </h2>
          <p className="muted">
            Share directories from this server. Files stay where they are, and changes made in DevDrive
            change the originals.
          </p>
        </div>
        <button className="primary" onClick={() => show('add')} disabled={!data}>
          <FolderPlus /> Add mount
        </button>
      </div>
      {!data ? (
        <Loading />
      ) : !data.mounts.length ? (
        <Empty icon={HardDrive} title="No mounted folders" compact>
          <p>
            {data.roots.length
              ? 'Add a mount to share a directory from a configured storage root.'
              : 'Configure MOUNT_ROOTS and bind host directories into the web and worker services first.'}
          </p>
        </Empty>
      ) : (
        <div className="rows mounts">
          {data.mounts.map((m) => {
            const st = status(m)
            return (
              <div key={m.id}>
                {!m.available ? <CloudOff /> : m.writable ? <HardDrive /> : <Lock />}
                <div className="main">
                  <span>{m.name}</span>
                  <small className="mono">
                    {m.root}:/{m.path}
                  </small>
                  <small>
                    {m.writable ? 'Read and write' : 'Read-only'} ·{' '}
                    {m.members.length + (m.members.length === 1 ? ' person' : ' people')} plus
                    administrators · {m.indexed} indexed
                    {m.links && ' · Public links allowed'}
                    {m.scanned && ' · Last full check ' + when(m.scanned)}
                  </small>
                  {m.capacityBytes === null && (
                    <small className="danger-text">
                      No capacity set. Edit this mount to set one
                      {m.writable ? '; until then nobody can change files in it.' : '.'}
                    </small>
                  )}
                  {m.error && !m.disabled && <small className="danger-text">{m.error}</small>}
                  {m.failed > 0 && (
                    <small className="danger-text">
                      {m.failed} interrupted {m.failed === 1 ? 'operation needs' : 'operations need'}{' '}
                      review
                    </small>
                  )}
                </div>
                <span className={'badge ' + st.tone}>{st.label}</span>
                <div className="row wrap actions">
                  {!m.disabled && (
                    <button
                      className="small"
                      onClick={() => go('/files/' + m.item)}
                      disabled={!m.available}
                    >
                      <FolderOpen /> Open
                    </button>
                  )}
                  <button className="small" onClick={() => show(m)}>
                    <Pencil /> Edit
                  </button>
                  <button className="small" onClick={() => act('rescan', m)}>
                    <RefreshCw /> {m.available ? 'Rescan' : 'Try again'}
                  </button>
                  {m.error?.startsWith('Unexpected filesystem') && (
                    <button className="small" onClick={() => act('trust', m)}>
                      <ShieldCheck /> Trust this filesystem
                    </button>
                  )}
                  <button className="small" onClick={() => act('update', m, { disabled: !m.disabled })}>
                    <Power /> {m.disabled ? 'Enable' : 'Disable'}
                  </button>
                  <button className="small danger" onClick={() => remove(m)}>
                    <Unplug /> Unregister
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
      {data && data.mounts.length > 0 && (
        <section className="card">
          <div className="card-head">
            <Database />
            <div>
              <h3>Mounted storage</h3>
              <p>
                Each mount’s capacity and what DevDrive has recorded in it: indexed files, trash,
                versions and uploads in progress. Separate from My Drive quotas, which never include
                mounted content.
              </p>
            </div>
          </div>
          <div className="rows">
            {data.filesystems.map((f, i) => {
              const used = f.used ?? f.total - f.free
              return (
                <div key={i}>
                  <HardDrive />
                  <div className="main">
                    <span>{f.mounts.join(', ')}</span>
                    <small>
                      {bytes(used)} used of {bytes(f.total)} · {bytes(f.free)} free
                    </small>
                  </div>
                  <progress aria-label="Capacity used" value={Math.min(used, f.total)} max={f.total} />
                </div>
              )
            })}
            {data.mounts
              .filter((m) => m.writable)
              .map((m) => (
                <div key={m.id}>
                  {m.trashWarning ? <TriangleAlert style={{ color: 'var(--warning)' }} /> : <Archive />}
                  <div className="main">
                    <span>Trash in {m.name}</span>
                    <small>
                      {m.trashCount} {m.trashCount === 1 ? 'entry' : 'entries'} · {bytes(m.trashBytes)} ·
                      kept {m.retention} days
                      {m.trashWarning && ' · Using more than 10% of its capacity'}
                    </small>
                  </div>
                </div>
              ))}
            {data.mounts
              .filter((m) => m.writable)
              .map((m) => (
                <div key={m.id + ':versions'}>
                  <History />
                  <div className="main">
                    <span>Versions in {m.name}</span>
                    <small>
                      {m.versions
                        ? bytes(m.versionBytes) +
                          ' · ' +
                          m.versionCount +
                          ' per file for ' +
                          m.versionDays +
                          ' days' +
                          (m.versionShare ? ' · limit ' + m.versionShare + '% of the disk' : '')
                        : 'Off · replaced content goes to trash'}
                    </small>
                  </div>
                </div>
              ))}
          </div>
          <p className="muted">
            DevDrive backups include mounted-folder settings, access and file details, but not the files
            themselves. Back up mounted directories, including their .devdrive trash and versions, with
            your host backup tools. Files deleted outside DevDrive can only be recovered from those
            backups.
          </p>
        </section>
      )}
      {dialog && (
        <MountDialog
          edit={dialog === 'add' ? undefined : dialog}
          close={close}
          done={() => {
            close()
            void run(async () => {
              await load()
              await refresh()
            })
          }}
        />
      )}
      {removing && (
        <Dialog title={'Unregister “' + removing.name + '”?'} close={() => remove(undefined)}>
          <section className="stack">
            <p>
              The folder disappears from DevDrive for everyone. Stars, access settings, file details and
              trash records for it are removed.
            </p>
            <p>
              <strong>No files on the server are deleted</strong>, including items in its .devdrive trash
              folder. You can register the directory again later.
            </p>
            <div className="dialog-actions">
              <button type="button" onClick={() => remove(undefined)}>
                Cancel
              </button>
              <button
                className="primary danger"
                onClick={() => {
                  const m = removing
                  remove(undefined)
                  void act('unregister', m)
                }}
              >
                Unregister
              </button>
            </div>
          </section>
        </Dialog>
      )}
    </section>
  )
}
