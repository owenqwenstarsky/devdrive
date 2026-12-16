import { useEffect, useState } from 'react'
import type { Props } from './App'
import { action, bytes, type Desktop } from '../../contracts/src/client'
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
export function Settings({ parts, s, go, refresh, run }: Props) {
  const admin = parts[0] === 'admin',
    tab = parts[1] || (admin ? 'instance' : 'security'),
    [data, set] = useState<Admin>(),
    [security, keys] = useState<Security>(),
    [code, out] = useState(''),
    [sync, update] = useState<Awaited<ReturnType<Desktop['sync']>>>()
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
  return (
    <div className="split settings">
      <aside>
        <h2>{admin ? 'Administration' : 'Settings'}</h2>
        {tabs.map((t) => (
          <button
            key={t}
            aria-current={t === tab ? 'page' : undefined}
            className={t === tab ? 'chosen' : ''}
            onClick={() => go('/' + parts[0] + '/' + t)}
          >
            {t === 'git' ? 'Git' : t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </aside>
      <main>
        <h1>{tab}</h1>
        <hr />
        {data &&
          (tab === 'users' ? (
            <>
              <small>Quota in bytes. Leave blank to inherit or use zero for unlimited.</small>
              {data.users.map((u) => (
                <form
                  className="row wrap"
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
                  <span>
                    {u.handle} · {u.email}
                  </span>
                  <input
                    type="number"
                    min="0"
                    name="quota"
                    defaultValue={u.quota ?? ''}
                    placeholder="Default quota"
                    aria-label="Account quota in bytes"
                  />
                  <button>Set quota</button>
                </form>
              ))}
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const value = new FormData(e.currentTarget).get('email')
                  void run(async () => out((await action<{ code: string }>('invite', { value })).code))
                }}
              >
                <input name="email" type="email" required placeholder="Email" />
                <button>Create 24-hour invite code</button>
              </form>
            </>
          ) : tab === 'logs' ? (
            <>
              {data.jobs.map((j, i) => (
                <p key={i}>Failed · {j.type}</p>
              ))}
              {data.events.map((e, i) => (
                <p key={i}>
                  {e.created} · {e.actor} · {e.action}
                </p>
              ))}
            </>
          ) : tab === 'backups' ? (
            <p>
              Stop writers and run <code>scripts/backup</code> on your server. Keep the encrypted
              configuration separately. See docs/self-hosting/backup-restore.md.
            </p>
          ) : tab === 'git' ? (
            <p>
              Git over HTTPS · {location.origin}/git/owner/project.git. Configure SSH on the server.
              Manage personal credentials under Security.
            </p>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget)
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
                  out('Saved')
                })
              }}
            >
              {tab === 'storage' ? (
                <>
                  <h2>{bytes(data.storage._sum.size || 0)} in revisions</h2>
                  <label>
                    Default quota in bytes · 0 for unlimited
                    <input min={0} type="number" name="quota" defaultValue={s.instance.quota} />
                  </label>
                  <label>
                    Trash retention in days
                    <input type="number" min={1} name="retention" defaultValue={s.instance.retention} />
                  </label>
                </>
              ) : (
                <>
                  <label>
                    Name
                    <input name="name" defaultValue={s.instance.name} />
                  </label>
                  <p>Public URL · {location.origin}</p>
                  <p>Registration · Invite only</p>
                  <label>
                    Banner
                    <input type="file" name="image" accept="image/png,image/jpeg,image/webp" />
                  </label>
                </>
              )}
              <button className="primary">Save changes</button>
            </form>
          ))}
        {security && (
          <>
            <h2>Git credentials</h2>
            <form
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
              <label>
                Device label
                <input required name="name" />
              </label>
              <label>
                SSH public key
                <input name="ssh" placeholder="Leave blank for an HTTPS token" />
              </label>
              <label>
                <input type="checkbox" name="edit" /> Allow pushes
              </label>
              <button className="primary">Add credential</button>
            </form>
            <h3>Keys and sessions</h3>
            {[
              ...security.keys,
              ...security.sessions.map((t) => ({ ...t, label: t.userAgent })),
              ...security.devices.map((t) => ({ ...t, label: 'Desktop · revoke all desktop access' })),
            ].map((t) => (
              <p key={t.id} className="row">
                {t.label}
                <button
                  className="end"
                  onClick={() =>
                    run(async () => {
                      await action('revoke', { id: t.id })
                      await load()
                    })
                  }
                >
                  Revoke
                </button>
              </p>
            ))}
          </>
        )}
        {sync && (
          <>
            <p>
              {sync.root} · {sync.status}
            </p>
            <button
              onClick={() =>
                run(async () => update(await window.desktop!.sync(undefined, !sync.paused)))
              }
            >
              {sync.paused ? 'Resume' : 'Pause'}
            </button>
            <h2>Selective sync</h2>
            <p>
              Regular files only. Clone repositories separately. Editors keep drafts in the application.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const folders = new FormData(e.currentTarget).getAll('folder').map(String)
                void run(async () => update(await window.desktop!.sync(folders)))
              }}
            >
              {s.items
                .filter((x) => x.kind === 'folder' && !x.parent && !x.trashed)
                .map((x) => (
                  <label key={x.id}>
                    <input
                      type="checkbox"
                      name="folder"
                      value={x.id}
                      defaultChecked={sync.folders.includes(x.id)}
                    />
                    {x.name}
                  </label>
                ))}
              <button>Apply changes</button>
            </form>
            <h3>Transfers</h3>
            {sync.activity.map((t, i) => (
              <p key={i}>{t}</p>
            ))}
          </>
        )}
        {code && <pre>{code}</pre>}
      </main>
    </div>
  )
}
