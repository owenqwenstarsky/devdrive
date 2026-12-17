import { useEffect, useState } from 'react'
import {
  Activity,
  Archive,
  CircleCheck,
  Database,
  Folder,
  GitBranch,
  HardDrive,
  KeyRound,
  Laptop,
  Globe,
  Mail,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  Server,
  Shield,
  Terminal,
  TriangleAlert,
  UserPlus,
  Users,
  type LucideIcon,
} from 'lucide-react'
import type { Props } from './App'
import { action, bytes, type Desktop } from '../../contracts/src/client'
import { Avatar, CopyField, Empty, Loading, useInstanceOrigin, when } from '../../ui/src/Parts'
import { MountSettings } from './mounts/MountSettings'
type Admin = {
  users: { id: string; handle: string; email: string; quota: number | null }[]
  events: { created: string; action: string; actor: string }[]
  jobs: { type: string }[]
  storage: { _sum: { size: number } }
}
type Security = {
  keys: { id: string; label: string }[]
  sessions: { id: string; userAgent: string }[]
  devices: { id: string; createdAt: string }[]
}
const pages: Record<string, { title: string; lede: string; Icon: LucideIcon }> = {
  instance: {
    title: 'Instance',
    lede: 'Name and branding shown to everyone on this server.',
    Icon: Server,
  },
  users: { title: 'Users', lede: 'Accounts, storage quotas and invitations.', Icon: Users },
  storage: {
    title: 'Storage',
    lede: 'Default quotas, trash retention and mounted folders.',
    Icon: HardDrive,
  },
  git: { title: 'Git', lede: 'How people connect to repositories on this server.', Icon: GitBranch },
  backups: {
    title: 'Backups',
    lede: 'Protect your data with regular off-server backups.',
    Icon: Archive,
  },
  logs: {
    title: 'Logs',
    lede: 'Recent activity and background jobs that need attention.',
    Icon: Activity,
  },
  security: {
    title: 'Security & devices',
    lede: 'Git credentials, browser sessions and connected desktops.',
    Icon: Shield,
  },
  sync: { title: 'Sync', lede: 'Keep selected folders on this computer up to date.', Icon: Monitor },
}
/** Describes a credential or session row for display. */
function credential(kind: 'key' | 'session' | 'device', label: string) {
  if (kind === 'session') {
    const browser = /Edg\//.test(label)
      ? 'Edge'
      : /Firefox\//.test(label)
        ? 'Firefox'
        : /Chrome\//.test(label)
          ? 'Chrome'
          : /Safari\//.test(label)
            ? 'Safari'
            : 'Browser'
    const os = /Mac OS X|Macintosh/.test(label)
      ? 'macOS'
      : /Windows/.test(label)
        ? 'Windows'
        : /Android/.test(label)
          ? 'Android'
          : /iPhone|iPad/.test(label)
            ? 'iOS'
            : /Linux/.test(label)
              ? 'Linux'
              : ''
    return { Icon: Globe, title: browser + (os ? ' on ' + os : ''), kind: 'Browser session' }
  }
  if (kind === 'device') return { Icon: Laptop, title: 'DevDrive Desktop', kind: 'Desktop app' }
  return { Icon: KeyRound, title: label, kind: 'Git credential' }
}
export function Settings({ parts, s, go, refresh, run }: Props) {
  const admin = parts[0] === 'admin',
    tab = parts[1] || (admin ? 'instance' : 'security'),
    [data, set] = useState<Admin>(),
    [security, keys] = useState<Security>(),
    [code, out] = useState(''),
    [saved, save] = useState(false),
    [sync, update] = useState<Awaited<ReturnType<Desktop['sync']>>>(),
    origin = useInstanceOrigin()
  const load = async () => {
    if (admin) set(await action('admin'))
    else if (tab === 'sync') update(await window.desktop!.sync())
    else keys(await action('security'))
  }
  useEffect(() => {
    void run(load)
  }, [])
  const tabs = admin
    ? ['instance', 'users', 'storage', 'git', 'backups', 'logs']
    : window.desktop
      ? ['security', 'sync']
      : ['security']
  const page = pages[tab] || { title: tab, lede: '', Icon: Shield }
  const ready = admin ? !!data : tab === 'sync' ? !!sync : !!security
  const secret = code && (
    <div className="callout ok" role="status">
      <CircleCheck />
      <div>
        <strong>Copy this now. It won’t be shown again.</strong>
        <CopyField value={code} label="secret" />
      </div>
    </div>
  )
  return (
    <div className="split settings">
      <aside>
        <h2>{admin ? 'Administration' : 'Settings'}</h2>
        {tabs.map((t) => {
          const Icon = pages[t]?.Icon || Shield
          return (
            <button
              key={t}
              aria-current={t === tab ? 'page' : undefined}
              className={t === tab ? 'chosen' : ''}
              onClick={() => go('/' + parts[0] + '/' + t)}
            >
              <Icon />
              {pages[t]?.title || t}
            </button>
          )
        })}
      </aside>
      <main>
        <div className="page-head">
          <div>
            <h1>{page.title}</h1>
            {page.lede && <p className="lede">{page.lede}</p>}
          </div>
        </div>
        {!ready && <Loading />}
        {data && (
          <div className="stack lg">
            {tab === 'users' ? (
              <>
                <div>
                  <h2 className="rows-title">Accounts</h2>
                  <div className="rows">
                    {data.users.map((u) => (
                      <form
                        className="row"
                        key={u.email}
                        onSubmit={(e) => {
                          e.preventDefault()
                          const value = String(new FormData(e.currentTarget).get('quota'))
                          void run(async () => {
                            await action('quota', { id: u.id, value })
                            await load()
                            await refresh()
                          })
                        }}
                      >
                        <Avatar name={u.handle} />
                        <div className="main">
                          <strong>{u.handle}</strong>
                          <small>
                            {u.email} ·{' '}
                            {u.quota == null
                              ? 'Default quota'
                              : u.quota === 0
                                ? 'Unlimited'
                                : bytes(u.quota)}
                          </small>
                        </div>
                        <input
                          type="number"
                          min="0"
                          name="quota"
                          defaultValue={u.quota ?? ''}
                          placeholder="Default"
                          aria-label={'Quota in bytes for ' + u.handle}
                        />
                        <button className="small">Set quota</button>
                      </form>
                    ))}
                  </div>
                  <small style={{ marginTop: 8 }}>
                    Quotas are in bytes. Leave blank to use the instance default, or enter 0 for
                    unlimited.
                  </small>
                </div>
                <form
                  className="card"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const value = new FormData(e.currentTarget).get('email')
                    void run(async () => out((await action<{ code: string }>('invite', { value })).code))
                  }}
                >
                  <div className="card-head" style={{ margin: 0 }}>
                    <UserPlus />
                    <div>
                      <h3>Invite someone</h3>
                      <p>Creates a single-use code that expires in 24 hours.</p>
                    </div>
                  </div>
                  <div className="row wrap">
                    <input
                      name="email"
                      type="email"
                      required
                      placeholder="name@example.com"
                      aria-label="Email"
                    />
                    <button className="primary">
                      <Mail /> Create invite code
                    </button>
                  </div>
                  {secret}
                </form>
              </>
            ) : tab === 'logs' ? (
              <>
                {data.jobs.length > 0 && (
                  <div>
                    <h2 className="rows-title">Failed jobs</h2>
                    <div className="rows">
                      {data.jobs.map((j, i) => (
                        <div key={i}>
                          <TriangleAlert style={{ color: 'var(--danger)' }} />
                          <div className="main">
                            <span className="mono">{j.type}</span>
                          </div>
                          <span className="badge bad">Failed</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <div>
                  <h2 className="rows-title">Activity</h2>
                  {data.events.length ? (
                    <div className="events">
                      <table>
                        <thead>
                          <tr>
                            <th>Time</th>
                            <th>Account</th>
                            <th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.events.map((e, i) => (
                            <tr key={i}>
                              <td title={e.created}>{when(e.created)}</td>
                              <td>{e.actor}</td>
                              <td>
                                <code>{e.action}</code>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Empty icon={Activity} title="No activity yet" compact />
                  )}
                </div>
              </>
            ) : tab === 'backups' ? (
              <section className="card">
                <div className="card-head">
                  <Archive />
                  <div>
                    <h3>Run backups on the server</h3>
                    <p>Backups are made from the command line so they include the database and files.</p>
                  </div>
                </div>
                <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.9 }}>
                  <li>Stop writers (web, worker and Git services).</li>
                  <li>
                    Run <code>scripts/backup</code> on your server.
                  </li>
                  <li>Keep the encrypted configuration separately from the backup.</li>
                </ol>
                <p className="muted">
                  See <code>docs/self-hosting/backup-restore.md</code> for restore steps.
                </p>
              </section>
            ) : tab === 'git' ? (
              <section className="card">
                <div className="card-head">
                  <Terminal />
                  <div>
                    <h3>Git over HTTPS</h3>
                    <p>Repositories are available at this address pattern.</p>
                  </div>
                </div>
                <CopyField value={origin + '/git/owner/project.git'} label="URL pattern" />
                <p className="muted">
                  SSH access is configured on the server. People manage their own tokens and keys under
                  Security.
                </p>
              </section>
            ) : (
              <>
                <form
                  className="card"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const f = new FormData(e.currentTarget)
                    save(false)
                    void run(async () => {
                      const file = f.get('image') as File
                      let banner = s.instance.banner
                      if (file?.size) {
                        banner = await new Promise<string>((resolve, reject) => {
                          const reader = new FileReader()
                          reader.onload = () => resolve(String(reader.result))
                          reader.onerror = reject
                          reader.readAsDataURL(file)
                        })
                      }
                      await action('config', {
                        name: f.get('name') || s.instance.name,
                        banner,
                        quota: Number(f.get('quota') ?? s.instance.quota),
                        retention: Number(f.get('retention') ?? s.instance.retention),
                      })
                      await refresh()
                      save(true)
                    })
                  }}
                >
                  {tab === 'storage' ? (
                    <>
                      <div className="stat">
                        <Database />
                        <div>
                          <strong>{bytes(data.storage._sum.size || 0)}</strong>
                          <small>
                            Used by My Drive file and editor revisions. Mounted folders are reported
                            separately below.
                          </small>
                        </div>
                      </div>
                      <label>
                        Default quota (bytes)
                        <input min={0} type="number" name="quota" defaultValue={s.instance.quota} />
                        <small>
                          Currently {s.instance.quota ? bytes(s.instance.quota) : 'unlimited'}. Use 0 for
                          unlimited.
                        </small>
                      </label>
                      <label>
                        Trash retention (days)
                        <input
                          type="number"
                          min={1}
                          name="retention"
                          defaultValue={s.instance.retention}
                        />
                        <small>Items in trash are deleted permanently after this many days.</small>
                      </label>
                    </>
                  ) : (
                    <>
                      <label>
                        Name
                        <input name="name" defaultValue={s.instance.name} />
                      </label>
                      <dl className="kv" style={{ gridTemplateColumns: 'auto 1fr' }}>
                        <dt>Public URL</dt>
                        <dd>{origin}</dd>
                        <dt>Registration</dt>
                        <dd>Invite only</dd>
                      </dl>
                      <label>
                        Header banner
                        <input type="file" name="image" accept="image/png,image/jpeg,image/webp" />
                        <small>PNG, JPEG or WebP. Replaces the default mountain artwork.</small>
                      </label>
                    </>
                  )}
                  <div className="row">
                    <button className="primary">Save changes</button>
                    {saved && (
                      <span className="badge ok" role="status">
                        <CircleCheck /> Saved
                      </span>
                    )}
                  </div>
                </form>
                {tab === 'storage' && (
                  <MountSettings s={s} go={go} run={run} refresh={refresh} adding={parts[2] === 'add'} />
                )}
              </>
            )}
          </div>
        )}
        {security && (
          <div className="stack lg">
            <form
              className="card"
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget)
                void run(async () => {
                  const value = String(f.get('ssh'))
                  out(
                    (
                      await action<{ code: string }>(value ? 'ssh' : 'token', {
                        name: f.get('name'),
                        value,
                        edit: f.has('edit'),
                      })
                    ).code,
                  )
                  await load()
                })
              }}
            >
              <div className="card-head" style={{ margin: 0 }}>
                <KeyRound />
                <div>
                  <h3>Add a Git credential</h3>
                  <p>Paste an SSH public key, or leave it blank to create an HTTPS access token.</p>
                </div>
              </div>
              <label>
                Label
                <input required name="name" placeholder="e.g. Work laptop" />
              </label>
              <label>
                SSH public key <span className="muted">(optional)</span>
                <input name="ssh" placeholder="ssh-ed25519 AAAA…" className="mono" />
              </label>
              <label className="check">
                <input type="checkbox" name="edit" /> Allow pushes
              </label>
              <button className="primary">Add credential</button>
              {secret}
            </form>
            <div>
              <h2 className="rows-title">Keys, sessions and devices</h2>
              {security.keys.length + security.sessions.length + security.devices.length ? (
                <div className="rows">
                  {[
                    ...security.keys.map((t) => ({
                      id: t.id,
                      ...credential('key', t.label),
                      detail: '',
                    })),
                    ...security.sessions.map((t) => ({
                      id: t.id,
                      ...credential('session', t.userAgent),
                      detail: t.userAgent,
                    })),
                    ...security.devices.map((t) => ({
                      id: t.id,
                      ...credential('device', ''),
                      detail: 'Connected ' + when(t.createdAt) + ' · Revoking signs out all desktops',
                    })),
                  ].map((t) => (
                    <div key={t.id}>
                      <t.Icon />
                      <div className="main">
                        <span>{t.title}</span>
                        <small title={t.detail}>
                          {t.kind}
                          {t.detail && ' · ' + t.detail}
                        </small>
                      </div>
                      <button
                        className="small danger"
                        onClick={() =>
                          run(async () => {
                            await action('revoke', { id: t.id })
                            await load()
                          })
                        }
                      >
                        Revoke
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <Empty icon={KeyRound} title="No credentials yet" compact />
              )}
            </div>
          </div>
        )}
        {sync && (
          <div className="stack lg">
            <section className="card">
              <div className="card-head" style={{ margin: 0 }}>
                {sync.paused ? <Pause /> : <RefreshCw />}
                <div>
                  <h3>{sync.paused ? 'Sync is paused' : 'Sync is on'}</h3>
                  <p>{sync.status}</p>
                </div>
                <button
                  onClick={() =>
                    run(async () => update(await window.desktop!.sync(undefined, !sync.paused)))
                  }
                >
                  {sync.paused ? <Play /> : <Pause />}
                  {sync.paused ? 'Resume' : 'Pause'}
                </button>
              </div>
              <dl className="kv" style={{ gridTemplateColumns: 'auto 1fr' }}>
                <dt>Local folder</dt>
                <dd className="mono">{sync.root}</dd>
              </dl>
            </section>
            <form
              className="card"
              onSubmit={(e) => {
                e.preventDefault()
                const folders = new FormData(e.currentTarget).getAll('folder').map(String)
                void run(async () => update(await window.desktop!.sync(folders)))
              }}
            >
              <div className="card-head" style={{ margin: 0 }}>
                <Folder />
                <div>
                  <h3>Selective sync</h3>
                  <p>
                    Regular files only. Clone repositories separately. Editors keep drafts in the
                    application.
                  </p>
                </div>
              </div>
              <div className="checklist">
                {s.items
                  .filter((x) => x.kind === 'folder' && !x.parent && !x.trashed && !x.mount)
                  .map((x) => (
                    <label key={x.id} className="check">
                      <input
                        type="checkbox"
                        name="folder"
                        value={x.id}
                        defaultChecked={sync.folders.includes(x.id)}
                      />
                      <Folder />
                      {x.name}
                    </label>
                  ))}
              </div>
              <button className="primary">Apply changes</button>
            </form>
            <div>
              <h2 className="rows-title">Recent transfers</h2>
              {sync.activity.length ? (
                <div className="rows">
                  {sync.activity.map((t, i) => (
                    <p key={i}>
                      <RefreshCw />
                      <span className="main">{t}</span>
                    </p>
                  ))}
                </div>
              ) : (
                <p className="muted">No transfers yet.</p>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
