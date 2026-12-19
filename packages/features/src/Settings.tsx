import { useEffect, useState, type ReactNode } from 'react'
import {
  Activity,
  Archive,
  Bot,
  CircleArrowUp,
  CircleCheck,
  Database,
  ExternalLink,
  Folder,
  GitBranch,
  HardDrive,
  ImageOff,
  KeyRound,
  Laptop,
  Globe,
  Mail,
  Monitor,
  MonitorPlay,
  Pause,
  Play,
  RefreshCw,
  Server,
  Settings as SettingsIcon,
  Shield,
  ShieldAlert,
  Terminal,
  TriangleAlert,
  UserPlus,
  Users,
  type LucideIcon,
} from 'lucide-react'
import type { Props } from './App'
import { action, bytes, request, type Desktop, type DesktopUpdate } from '../../contracts/src/client'
import { DEV_VERSION, type UpdateStatus } from '../../contracts/src/version'
import { Confirm } from '../../ui/src/Shell'
import { serverHost } from '../../ui/src/Servers'
import {
  Avatar,
  CopyField,
  day,
  Empty,
  Loading,
  Notice,
  SizeInput,
  useInstanceOrigin,
  when,
} from '../../ui/src/Parts'
import { MountSettings } from './mounts/MountSettings'
import { AgentsSettings } from './agents/AgentsSettings'
import { MountSync } from './mounts/MountSync'
import { AdminSites } from './sites/AdminSites'
import { AdminVideos } from './videos/AdminVideos'
type Admin = {
  users: { id: string; handle: string; email: string; quota: number | null; admin?: boolean }[]
  events: { created: string; action: string; actor: string }[]
  jobs: { id?: string; type: string; key?: string; attempts?: number }[]
  storage: { _sum: { size: number | null } }
}
type Security = {
  keys: { id: string; label: string; kind?: string; write?: boolean; created?: string }[]
  sessions: { id: string; userAgent: string | null; expiresAt?: string }[]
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
  sites: {
    title: 'Sites',
    lede: 'Markdown and HTML pages people publish to your tailnet.',
    Icon: Globe,
  },
  videos: {
    title: 'Videos',
    lede: 'Archiving YouTube videos, channels and playlists into people’s drives.',
    Icon: MonitorPlay,
  },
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
  app: {
    title: 'Desktop app',
    lede: 'The version of DevDrive on this computer, and its updates.',
    Icon: Laptop,
  },
  agents: {
    title: 'AI agents',
    lede: 'Let coding agents such as Claude Code and Codex work with your drive.',
    Icon: Bot,
  },
}
const adminTabs = ['instance', 'users', 'storage', 'git', 'sites', 'videos', 'backups', 'logs']
/** Readable names for audit actions. Unknown actions show their code. */
export const actionLabels: Record<string, string> = {
  invite: 'Created an invitation',
  config: 'Changed instance settings',
  quota: 'Changed a storage quota',
  create: 'Created an item',
  rename: 'Renamed an item',
  tag: 'Edited tags',
  star: 'Starred or unstarred an item',
  trash: 'Moved an item to trash',
  restore: 'Restored an item from trash',
  move: 'Moved an item',
  share: 'Shared an item',
  unshare: 'Removed someone’s access',
  link: 'Created a download link',
  unlink: 'Revoked download links',
  comment: 'Commented',
  save: 'Saved a new version',
  label: 'Named a version',
  copy: 'Duplicated an item',
  restoreVersion: 'Restored an earlier version',
  disconnectAgent: 'Disconnected an AI agent',
  siteCreate: 'Created a site',
  siteSettings: 'Changed a site’s settings',
  sitePublish: 'Published a site',
  siteUnpublish: 'Unpublished a site',
  siteRollback: 'Made an earlier site version live',
  siteDelete: 'Deleted a site',
  siteAdminUnpublish: 'Unpublished someone’s site',
  siteAdminDelete: 'Deleted someone’s site',
  sitesOn: 'Turned Sites on',
  sitesOff: 'Turned Sites off',
}
/** Largest banner image whose data URL fits the server's 2,000,000-character limit. */
const BANNER_LIMIT = 1_400_000
/** Browser and operating system named by a user-agent string, e.g. "Firefox on macOS". */
export function describeAgent(agent: string | null | undefined) {
  const label = agent || ''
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
  return browser + (os ? ' on ' + os : '')
}
function readImage(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('Couldn’t read that image. Try another file.'))
    reader.readAsDataURL(file)
  })
}
/** Running version and, when a newer release exists, the command that installs it. */
export function VersionCard({ status }: { status: UpdateStatus | 'failed' | undefined }) {
  const current = status && status !== 'failed' ? status.current : undefined
  return (
    <section className="card">
      <div className="card-head">
        <Server />
        <div>
          <h3>Version</h3>
          <p>
            {!current
              ? 'The version this server is running.'
              : current.version === DEV_VERSION
                ? 'Development build (made from source, not a release)'
                : 'DevDrive ' +
                  current.version +
                  (current.commit !== 'unknown' ? ' · commit ' + current.commit.slice(0, 7) : '')}
          </p>
        </div>
      </div>
      {status === undefined ? (
        <p className="muted" role="status">
          Checking for updates…
        </p>
      ) : status === 'failed' ? (
        <p className="muted">Couldn’t check for updates. Reload the page to try again.</p>
      ) : status.available && status.latest ? (
        <div className="callout" role="status">
          <CircleArrowUp />
          <div>
            <strong>DevDrive {status.latest.version} is available.</strong>
            <span>
              Run this from the DevDrive folder on the server. It backs up your data, installs the new
              version and checks that it started.
            </span>
            <CopyField value={'scripts/update ' + status.latest.version} label="update command" />
            <a href={status.latest.url} target="_blank" rel="noreferrer">
              <ExternalLink /> What’s new in {status.latest.version}
            </a>
          </div>
        </div>
      ) : status.latest ? (
        <span className="badge ok" role="status">
          <CircleCheck /> Up to date
        </span>
      ) : (
        <p className="muted">
          {status.problem === 'disabled'
            ? 'Update checks are turned off on this server (DEVDRIVE_UPDATE_CHECK=0).'
            : 'Couldn’t reach GitHub to check for updates. Try again later.'}
        </p>
      )}
      <small className="muted">
        See <code>docs/self-hosting/upgrades.md</code> for how updates work and how to roll back.
      </small>
    </section>
  )
}
/**
 * The desktop app's own version. Checking, downloading and restarting happen here on request, so
 * nobody has to wait for the background check's dialog.
 */
export function AppUpdateCard({
  update,
  run,
}: {
  update: DesktopUpdate
  run: (fn: () => Promise<unknown>) => Promise<void>
}) {
  const send = (op: 'check' | 'install' | 'restart') => () => void run(() => window.desktop!.update!(op))
  const checking = update.state === 'checking'
  const current = update.state === 'idle' && !!update.checked && !update.problem
  const found =
    update.state === 'available' || update.state === 'downloading' || update.state === 'ready'
  return (
    <section className="card">
      <div className="card-head" style={current || found || update.problem ? undefined : { margin: 0 }}>
        <Laptop />
        <div>
          <h3>DevDrive {update.current}</h3>
          <p>
            {update.checked ? 'Last checked ' + when(update.checked) : 'Installed on this computer.'}
          </p>
        </div>
        {/* Always offered; it waits while a check or download runs or an update waits to install. */}
        <button
          disabled={checking || update.state === 'downloading' || update.state === 'ready'}
          title={
            update.state === 'downloading'
              ? 'Wait for the download to finish'
              : update.state === 'ready'
                ? 'Restart to install the downloaded update first'
                : undefined
          }
          onClick={send('check')}
        >
          <RefreshCw /> {checking ? 'Checking…' : 'Check for Updates'}
        </button>
      </div>
      <div className="stack">
        {current && (
          <div>
            <span className="badge ok" role="status">
              <CircleCheck /> Up to date
            </span>
          </div>
        )}
        {update.state === 'available' && (
          <div className="callout" role="status">
            <CircleArrowUp />
            <div>
              <strong>DevDrive {update.latest} is available.</strong>
              <span>DevDrive downloads and checks the update, then restarts when you’re ready.</span>
              <div className="row">
                <button className="primary" onClick={send('install')}>
                  <CircleArrowUp /> Update
                </button>
                <ReleaseNotes update={update} />
              </div>
            </div>
          </div>
        )}
        {update.state === 'downloading' && (
          <div className="callout" role="status">
            <RefreshCw />
            <div>
              <strong>
                Downloading DevDrive {update.latest}… {Math.round((update.progress ?? 0) * 100)}%
              </strong>
              <progress
                className="update-progress"
                aria-label="Update download"
                value={update.progress ?? 0}
                max={1}
              />
            </div>
          </div>
        )}
        {update.state === 'ready' && (
          <div className="callout ok" role="status">
            <CircleCheck />
            <div>
              <strong>DevDrive {update.latest} is ready to install.</strong>
              <span>Restart now to finish, or it installs the next time you quit DevDrive.</span>
              <div className="row">
                <button className="primary" onClick={send('restart')}>
                  <RefreshCw /> Restart to Update
                </button>
                <ReleaseNotes update={update} />
              </div>
            </div>
          </div>
        )}
        {update.problem && (
          <div className="callout warn" role="alert">
            <TriangleAlert />
            <div>
              <span>{update.problem}</span>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
function ReleaseNotes({ update }: { update: DesktopUpdate }) {
  if (!update.notes) return null
  return (
    <a href={update.notes} target="_blank" rel="noreferrer">
      <ExternalLink /> What’s new in {update.latest}
    </a>
  )
}
function Group({
  title,
  empty,
  Icon,
  children,
}: {
  title: string
  empty: string
  Icon: LucideIcon
  children: ReactNode[]
}) {
  return (
    <div>
      <h2 className="rows-title">{title}</h2>
      {children.length ? (
        <div className="rows">{children}</div>
      ) : (
        <Empty icon={Icon} title={empty} compact />
      )}
    </div>
  )
}
export function Settings({ parts, s, go, refresh, run }: Props) {
  const admin = parts[0] === 'admin'
  const desktop = typeof window === 'undefined' ? undefined : window.desktop
  const tabs = admin
    ? adminTabs
    : [
        'security',
        // Desktop builds that can't report their updates leave the app page out.
        ...(desktop ? ['sync', ...(desktop.update && desktop.onUpdate ? ['app'] : [])] : []),
        // Servers older than AI agent support don't report the setting and have no Agents page.
        ...(s.instance.agents === undefined ? [] : ['agents']),
      ]
  // An unknown page (an old link or a typo) shows the section's first page.
  const tab = tabs.includes(parts[1]) ? parts[1] : tabs[0]
  const allowed = !admin || s.me.admin
  const [data, set] = useState<Admin>(),
    [security, keys] = useState<Security>(),
    [secret, reveal] = useState<{ kind: 'token' | 'invite'; code: string; email?: string }>(),
    [saved, save] = useState(false),
    [busy, setBusy] = useState(false),
    [credential, credentialSet] = useState<'token' | 'ssh'>('token'),
    [banner, bannerSet] = useState(s.instance.banner),
    [confirm, ask] = useState<{
      title: string
      body: string
      label: string
      run: () => Promise<unknown>
    }>(),
    [notice, noticeSet] = useState<{ id: number; text: string }>(),
    [sync, update] = useState<Awaited<ReturnType<Desktop['sync']>>>(),
    [updates, updatesSet] = useState<UpdateStatus | 'failed'>(),
    [appUpdate, appUpdateSet] = useState<DesktopUpdate>(),
    origin = useInstanceOrigin()
  const note = (text: string) => noticeSet({ id: Date.now(), text })
  const load = async () => {
    if (!allowed) return
    if (admin) set(await action('admin'))
    // The Agents page loads its own data.
    else if (tab === 'agents') return
    else if (tab === 'sync') update(await window.desktop!.sync())
    else if (tab === 'app') appUpdateSet(await window.desktop!.update!())
    else keys(await action('security'))
  }
  useEffect(() => {
    void run(load)
  }, [])
  // Download progress and changes the tray or a dialog started arrive as events.
  useEffect(() => {
    if (tab === 'app') return window.desktop!.onUpdate!(appUpdateSet)
  }, [tab])
  // Checked on its own, outside run(), so a failed check never blocks or errors the admin page.
  const versionTab = admin && allowed && tab === 'instance'
  useEffect(() => {
    if (!versionTab) return
    let live = true
    request<UpdateStatus>('updates').then(
      (r) => live && updatesSet(r),
      () => live && updatesSet('failed'),
    )
    return () => {
      live = false
    }
  }, [versionTab])
  /** Runs a save with a busy button and a Saved badge afterwards. */
  const saving = (fn: () => Promise<unknown>) => {
    save(false)
    setBusy(true)
    void run(async () => {
      try {
        await fn()
        save(true)
      } finally {
        setBusy(false)
      }
    })
  }
  const page = pages[tab] || { title: tab, lede: '', Icon: Shield }
  const ready =
    !allowed ||
    (admin
      ? !!data
      : tab === 'agents'
        ? true
        : tab === 'sync'
          ? !!sync
          : tab === 'app'
            ? !!appUpdate
            : !!security)
  const defaultQuota = s.instance.quota ? bytes(s.instance.quota) : 'unlimited'
  const handles = new Map(data?.users.map((u) => [u.id, u.handle]))
  // Session rows can only be matched to this browser by user agent; mark one only when it's unambiguous.
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent
  const here = security?.sessions.filter((t) => t.userAgent === agent) ?? []
  const current = here.length === 1 ? here[0].id : undefined
  const revoke = (id: string, title: string, body: string, signsOut = false) =>
    ask({
      title,
      body,
      label: 'Revoke',
      run: async () => {
        await action('revoke', { id })
        if (signsOut) return refresh()
        await load()
        note('Access revoked')
      },
    })
  const saveButton = (
    <div className="row">
      <button className="primary" disabled={busy}>
        {busy ? 'Saving…' : 'Save changes'}
      </button>
      {saved && (
        <span className="badge ok" role="status">
          <CircleCheck /> Saved
        </span>
      )}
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
        {s.me.admin && (
          <>
            <hr />
            <button onClick={() => go(admin ? '/settings/security' : '/admin/instance')}>
              {admin ? <Shield /> : <SettingsIcon />}
              {admin ? 'Your settings' : 'Administration'}
            </button>
          </>
        )}
      </aside>
      <main>
        <div className="page-head">
          <div>
            <h1>{allowed ? page.title : 'Administration'}</h1>
            {allowed && page.lede && <p className="lede">{page.lede}</p>}
          </div>
        </div>
        {!allowed && (
          <Empty icon={ShieldAlert} title="Administrators only">
            <p>Ask an administrator of this server to change instance settings or invite people.</p>
            <button onClick={() => go('/settings/security')}>Go to your settings</button>
          </Empty>
        )}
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
                        key={u.id}
                        onSubmit={(e) => {
                          e.preventDefault()
                          const value = String(new FormData(e.currentTarget).get('quota'))
                          void run(async () => {
                            await action('quota', { id: u.id, value })
                            await load()
                            await refresh()
                            note('Quota updated for ' + u.handle)
                          })
                        }}
                      >
                        <Avatar name={u.handle} />
                        <div className="main">
                          <strong>
                            {u.handle}
                            {u.id === s.me.id && <span className="muted"> (you)</span>}
                          </strong>
                          <small>
                            {u.email} ·{' '}
                            {u.quota == null
                              ? 'Default quota (' + defaultQuota + ')'
                              : u.quota === 0
                                ? 'Unlimited storage'
                                : bytes(u.quota) + ' quota'}
                          </small>
                        </div>
                        {u.admin && <span className="badge accent">Admin</span>}
                        <SizeInput
                          key={String(u.quota)}
                          name="quota"
                          defaultValue={u.quota}
                          placeholder="Default"
                          label={'Storage quota for ' + u.handle}
                        />
                        <button className="small">Save</button>
                      </form>
                    ))}
                  </div>
                  <small style={{ marginTop: 8 }}>
                    Leave a quota blank to use the default ({defaultQuota}). Enter 0 for unlimited.
                  </small>
                </div>
                <form
                  className="card"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const form = e.currentTarget
                    const email = String(new FormData(form).get('email')).trim().toLowerCase()
                    void run(async () => {
                      const { code } = await action<{ code: string }>('invite', { value: email })
                      reveal({ kind: 'invite', code, email })
                      form.reset()
                    })
                  }}
                >
                  <div className="card-head" style={{ margin: 0 }}>
                    <UserPlus />
                    <div>
                      <h3>Invite someone</h3>
                      <p>
                        Creates a single-use invitation for one email address. It expires in 24 hours.
                      </p>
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
                      <Mail /> Create invitation
                    </button>
                  </div>
                  {secret?.kind === 'invite' && (
                    <div className="callout ok" role="status">
                      <CircleCheck />
                      <div>
                        <strong>
                          Invitation ready for {secret.email}. Send this link privately. It won’t be
                          shown again.
                        </strong>
                        <CopyField
                          value={
                            origin +
                            '/join#' +
                            new URLSearchParams({ code: secret.code, email: secret.email ?? '' })
                          }
                          label="invitation link"
                        />
                        <small>
                          The link opens the sign-up form with the code and email filled in. To share the
                          code on its own, they choose “Have an invitation?” on the sign-in page.
                        </small>
                        <CopyField value={secret.code} label="invitation code" />
                      </div>
                    </div>
                  )}
                </form>
              </>
            ) : tab === 'logs' ? (
              <>
                {data.jobs.length > 0 && (
                  <div>
                    <h2 className="rows-title">Failed jobs</h2>
                    <div className="rows">
                      {data.jobs.map((j, i) => (
                        <div key={j.id ?? i}>
                          <TriangleAlert style={{ color: 'var(--danger)' }} />
                          <div className="main">
                            <span className="mono">{j.type}</span>
                            {!!(j.key || j.attempts) && (
                              <small className="mono">
                                {[j.key, j.attempts && j.attempts + ' attempts']
                                  .filter(Boolean)
                                  .join(' · ')}
                              </small>
                            )}
                          </div>
                          <span className="badge bad">Failed</span>
                        </div>
                      ))}
                    </div>
                    <small style={{ marginTop: 8 }}>
                      Check the worker logs on the server for details. See
                      docs/self-hosting/troubleshooting.md.
                    </small>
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
                              <td title={e.actor}>{handles.get(e.actor) ?? e.actor}</td>
                              <td title={e.action}>
                                {actionLabels[e.action] ?? <code>{e.action}</code>}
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
                <ol className="steps">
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
            ) : tab === 'sites' ? (
              <AdminSites s={s} run={run} refresh={refresh} />
            ) : tab === 'videos' ? (
              <AdminVideos s={s} run={run} refresh={refresh} />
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
                  When Git asks for credentials, any username works and the password is an access token.
                  People create their own tokens and SSH keys under Security & devices. SSH access is
                  configured on the server.
                </p>
              </section>
            ) : (
              <>
                <form
                  className="card"
                  onChange={() => save(false)}
                  onSubmit={(e) => {
                    e.preventDefault()
                    const f = new FormData(e.currentTarget)
                    saving(async () => {
                      await action('config', {
                        name: String(f.get('name') ?? s.instance.name).trim() || s.instance.name,
                        banner: tab === 'instance' ? banner : s.instance.banner,
                        quota: Number(f.get('quota') ?? s.instance.quota),
                        retention: Number(f.get('retention') ?? s.instance.retention),
                        // Only the Instance page has the switch; elsewhere the setting stays as it is.
                        ...(f.has('agentsShown') ? { agents: f.has('agents') } : {}),
                      })
                      await refresh()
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
                            Used by My Drive file and editor revisions across all accounts. Mounted
                            folders are reported separately below.
                          </small>
                        </div>
                      </div>
                      <label>
                        Default quota per account
                        <SizeInput
                          name="quota"
                          required
                          defaultValue={s.instance.quota}
                          label="Default quota per account"
                          onChange={() => save(false)}
                        />
                        <small>
                          Applies to accounts without their own quota (set those under Users). Enter 0
                          for unlimited.
                        </small>
                      </label>
                      <label>
                        Trash retention (days)
                        <input
                          type="number"
                          min={1}
                          max={3650}
                          required
                          name="retention"
                          defaultValue={s.instance.retention}
                        />
                        <small>
                          Items in trash are deleted permanently after this many days (1 to 3650).
                        </small>
                      </label>
                    </>
                  ) : (
                    <>
                      <label>
                        Name
                        <input name="name" required maxLength={60} defaultValue={s.instance.name} />
                        <small>Shown at the top of the sidebar and in the window title.</small>
                      </label>
                      <dl className="kv" style={{ gridTemplateColumns: 'auto 1fr' }}>
                        <dt>Public URL</dt>
                        <dd>{origin}</dd>
                        <dt>Registration</dt>
                        <dd>Invite only</dd>
                      </dl>
                      <div className="stack">
                        <label>
                          Sidebar banner
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            onChange={(e) => {
                              const input = e.target
                              const file = input.files?.[0]
                              if (!file) return
                              void run(async () => {
                                if (!/^image\/(png|jpeg|webp)$/.test(file.type))
                                  throw Error('Choose a PNG, JPEG or WebP image.')
                                if (file.size > BANNER_LIMIT)
                                  throw Error(
                                    'That image is ' +
                                      bytes(file.size) +
                                      '. Choose one under ' +
                                      bytes(BANNER_LIMIT) +
                                      '.',
                                  )
                                bannerSet(await readImage(file))
                              }).finally(() => (input.value = ''))
                            }}
                          />
                          <small>
                            PNG, JPEG or WebP under {bytes(BANNER_LIMIT)}. Shown behind the name at the
                            top of the sidebar, in place of the default mountain artwork. Save to apply.
                          </small>
                        </label>
                        {banner ? (
                          <div className="row wrap">
                            <img
                              src={banner}
                              alt="Banner preview"
                              style={{
                                height: 56,
                                maxWidth: 280,
                                objectFit: 'cover',
                                borderRadius: 8,
                              }}
                            />
                            <button
                              type="button"
                              className="small"
                              onClick={() => {
                                bannerSet('')
                                save(false)
                              }}
                            >
                              <ImageOff /> Use default artwork
                            </button>
                          </div>
                        ) : (
                          <small className="muted">Using the default artwork.</small>
                        )}
                      </div>
                      {s.instance.agents !== undefined && (
                        <label className="check">
                          <input type="hidden" name="agentsShown" value="1" />
                          <input type="checkbox" name="agents" defaultChecked={s.instance.agents} />{' '}
                          Allow AI agents
                          <small className="muted">
                            People can connect coding agents such as Claude Code and Codex to their
                            drive. Agents act as the person who approved them. Turning this off stops
                            every connected agent at once; turning it back on lets them in again.
                          </small>
                        </label>
                      )}
                    </>
                  )}
                  {saveButton}
                </form>
                {tab === 'storage' && (
                  <MountSettings s={s} go={go} run={run} refresh={refresh} adding={parts[2] === 'add'} />
                )}
              </>
            )}
            {tab === 'instance' && <VersionCard status={updates} />}
          </div>
        )}
        {security && (
          <div className="stack lg">
            <form
              className="card"
              onSubmit={(e) => {
                e.preventDefault()
                const form = e.currentTarget
                const f = new FormData(form)
                void run(async () => {
                  const { code } = await action<{ code: string }>(credential, {
                    name: f.get('name'),
                    value: credential === 'ssh' ? String(f.get('ssh')).trim() : '',
                    edit: f.has('edit'),
                  })
                  if (credential === 'token') reveal({ kind: 'token', code })
                  else {
                    reveal(undefined)
                    note('SSH key added')
                  }
                  form.reset()
                  await load()
                })
              }}
            >
              <div className="card-head" style={{ margin: 0 }}>
                <KeyRound />
                <div>
                  <h3>Add a Git credential</h3>
                  <p>Git uses these to clone and push repositories on this server.</p>
                </div>
              </div>
              <div className="segmented credential-type" role="group" aria-label="Credential type">
                <button
                  type="button"
                  aria-pressed={credential === 'token'}
                  onClick={() => credentialSet('token')}
                >
                  HTTPS access token
                </button>
                <button
                  type="button"
                  aria-pressed={credential === 'ssh'}
                  onClick={() => credentialSet('ssh')}
                >
                  SSH key
                </button>
              </div>
              <label>
                Label
                <input required name="name" placeholder="e.g. Work laptop" maxLength={180} />
                <small>Helps you recognize it later.</small>
              </label>
              {credential === 'ssh' && (
                <label>
                  SSH public key
                  <input
                    required
                    name="ssh"
                    placeholder="ssh-ed25519 AAAA… you@laptop"
                    className="mono"
                    pattern="\s*ssh-ed25519 [A-Za-z0-9+\/]{68}( .*)?\s*"
                    title="An Ed25519 public key, starting with ssh-ed25519"
                  />
                  <small>
                    Ed25519 keys only. Paste the contents of ~/.ssh/id_ed25519.pub, or create one with{' '}
                    <code>ssh-keygen -t ed25519</code>.
                  </small>
                </label>
              )}
              <label className="check">
                <input type="checkbox" name="edit" /> Allow pushes
                <small className="muted">Without this it can only clone and fetch.</small>
              </label>
              <button className="primary credential-type">
                {credential === 'ssh' ? 'Add SSH key' : 'Create token'}
              </button>
              {secret?.kind === 'token' && (
                <div className="callout ok" role="status">
                  <CircleCheck />
                  <div>
                    <strong>Copy this token now. It won’t be shown again.</strong>
                    <CopyField value={secret.code} label="access token" />
                    <small>When Git asks for a password, paste this token. Any username works.</small>
                  </div>
                </div>
              )}
            </form>
            <Group title="Git credentials" empty="No Git credentials yet" Icon={KeyRound}>
              {security.keys.map((t) => (
                <div key={t.id}>
                  <KeyRound />
                  <div className="main">
                    <span>{t.label}</span>
                    <small>
                      {[
                        t.kind === 'ssh' ? 'SSH key' : 'HTTPS token',
                        t.write == null ? '' : t.write ? 'Can push' : 'Read only',
                        t.created ? 'Added ' + day(t.created) : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </div>
                  <button
                    className="small danger"
                    onClick={() =>
                      revoke(
                        t.id,
                        'Revoke “' + t.label + '”?',
                        'Git clients using this credential will stop working. This can’t be undone.',
                      )
                    }
                  >
                    Revoke
                  </button>
                </div>
              ))}
            </Group>
            <Group title="Browser sessions" empty="No browser sessions" Icon={Globe}>
              {security.sessions.map((t) => (
                <div key={t.id}>
                  <Globe />
                  <div className="main">
                    <span>{describeAgent(t.userAgent)}</span>
                    <small title={t.userAgent ?? ''}>
                      {t.expiresAt ? 'Signed in until ' + day(t.expiresAt) : 'Browser session'}
                    </small>
                  </div>
                  {t.id === current && <span className="badge ok">This browser</span>}
                  <button
                    className="small danger"
                    onClick={() =>
                      revoke(
                        t.id,
                        t.id === current ? 'Sign out this browser?' : 'Sign out this session?',
                        t.id === current
                          ? 'You’ll return to the sign-in page.'
                          : describeAgent(t.userAgent) + ' will need to sign in again.',
                        t.id === current,
                      )
                    }
                  >
                    {t.id === current ? 'Sign out' : 'Revoke'}
                  </button>
                </div>
              ))}
            </Group>
            <Group title="Desktop apps" empty="No connected desktops" Icon={Laptop}>
              {security.devices.map((t) => (
                <div key={t.id}>
                  <Laptop />
                  <div className="main">
                    <span>DevDrive Desktop</span>
                    <small>Connected {when(t.createdAt)}</small>
                  </div>
                  <button
                    className="small danger"
                    onClick={() =>
                      revoke(
                        t.id,
                        'Disconnect all desktops?',
                        'Every DevDrive Desktop signed in to your account is disconnected and must connect again. Unsynced local changes stay on those computers.',
                      )
                    }
                  >
                    Revoke
                  </button>
                </div>
              ))}
            </Group>
          </div>
        )}
        {!admin && tab === 'agents' && (
          <AgentsSettings run={run} ask={ask} note={note} admin={!!s.me.admin} go={go} />
        )}
        {appUpdate && (
          <div className="stack lg">
            <AppUpdateCard update={appUpdate} run={run} />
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
                <dt>Server</dt>
                <dd>{origin ? serverHost(origin) : '…'}</dd>
                <dt>Local folder</dt>
                <dd className="mono">{sync.root}</dd>
              </dl>
              {desktop?.servers && (
                <p className="muted">
                  Only the server you’re viewing syncs. Other signed-in servers sync when you switch to
                  them.
                </p>
              )}
            </section>
            <form
              className="card"
              onSubmit={(e) => {
                e.preventDefault()
                const folders = new FormData(e.currentTarget).getAll('folder').map(String)
                void run(async () => {
                  update(await window.desktop!.sync(folders))
                  note(
                    folders.length
                      ? 'Syncing ' + folders.length + (folders.length === 1 ? ' folder' : ' folders')
                      : 'No folders selected. Nothing will sync.',
                  )
                })
              }}
            >
              <div className="card-head" style={{ margin: 0 }}>
                <Folder />
                <div>
                  <h3>Selective sync</h3>
                  <p>
                    Choose top-level folders to keep on this computer. Regular files only: clone
                    repositories separately, and editor files keep drafts in the app.
                  </p>
                </div>
              </div>
              {!!s.mounts?.length && <h4>My Drive</h4>}
              {s.items.some((x) => x.kind === 'folder' && !x.parent && !x.trashed && !x.mount) ? (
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
              ) : (
                <p className="muted">
                  You don’t have any top-level folders yet. Create one in All files to sync it.
                </p>
              )}
              <MountSync s={s} selected={sync.folders} />
              <button className="primary credential-type">Apply changes</button>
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
      {confirm && (
        <Confirm
          title={confirm.title}
          confirm={confirm.label}
          danger
          close={() => ask(undefined)}
          onConfirm={() => void run(confirm.run)}
        >
          <p>{confirm.body}</p>
        </Confirm>
      )}
      {notice && (
        <Notice key={notice.id} close={() => noticeSet(undefined)}>
          {notice.text}
        </Notice>
      )}
    </div>
  )
}
