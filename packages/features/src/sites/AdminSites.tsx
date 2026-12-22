import { useEffect, useState } from 'react'
import { ExternalLink, EyeOff, Globe, Trash2 } from 'lucide-react'
import { bytes, siteAction, type SiteAdminRow, type State } from '../../../contracts/src/client'
import { Confirm } from '../../../ui/src/Shell'
import { CopyField, Empty, Loading, when } from '../../../ui/src/Parts'
import { formatNames, siteStatus } from './Sites'

type AdminList = { enabled: boolean; url: string; sites: SiteAdminRow[] }

/** Administration → Sites: the instance switch and every site on the server. */
export function AdminSites({
  s,
  run,
  refresh,
}: {
  s: State
  run: (fn: () => Promise<unknown>) => Promise<void>
  refresh: () => Promise<void>
}) {
  const [data, set] = useState<AdminList>(),
    [confirm, ask] = useState<{ kind: 'unpublish' | 'delete'; site: SiteAdminRow }>()
  const load = async () => set(await siteAction<AdminList>('all'))
  useEffect(() => {
    if (s.sites) void run(load)
  }, [])
  if (!s.sites)
    return (
      <section className="card">
        <div className="card-head">
          <Globe />
          <div>
            <h3>Sites aren’t set up</h3>
            <p>
              People can publish Markdown and HTML pages to your tailnet once the sites service is
              running.
            </p>
          </div>
        </div>
        <ol className="steps">
          <li>
            Host a <code>svc:sites</code> Tailscale Service on this server:{' '}
            <code>tailscale serve --service=svc:sites --https=443 http://127.0.0.1:3100</code>
          </li>
          <li>
            In <code>.env</code>, set <code>COMPOSE_PROFILES=sites</code> and{' '}
            <code>SITES_URL=https://sites.&lt;tailnet&gt;.ts.net</code>, then run{' '}
            <code>docker compose up -d</code>.
          </li>
        </ol>
        <p className="muted">
          See <code>docs/self-hosting/sites.md</code> for the full steps.
        </p>
      </section>
    )
  if (!data) return <Loading />
  const act = (op: string, site: SiteAdminRow) =>
    run(async () => {
      await siteAction(op, { id: site.id })
      await load()
    })
  return (
    <>
      <section className="card">
        <div className="card-head">
          <Globe />
          <div>
            <h3>Publishing</h3>
            <p>Sites are served to everyone on your tailnet who can reach this address.</p>
          </div>
        </div>
        <CopyField value={data.url} label="Sites address" />
        <label className="check">
          <input
            type="checkbox"
            checked={data.enabled}
            onChange={(e) => {
              const value = e.target.checked
              void run(async () => {
                await siteAction('enable', { value })
                await load()
                await refresh()
              })
            }}
          />{' '}
          Let people publish sites
          <small className="muted">
            Turning this off takes every site offline and hides Sites. Nothing is deleted.
          </small>
        </label>
      </section>
      <div>
        <h2 className="rows-title">All sites</h2>
        {!data.sites.length ? (
          <Empty icon={Globe} title="No one has created a site yet" compact />
        ) : (
          <div className="rows sites">
            {data.sites.map((x) => {
              const st = siteStatus(x)
              return (
                <div key={x.id}>
                  <Globe />
                  <div className="main">
                    <span>{x.title}</span>
                    <small className="mono">{x.address}</small>
                    <small>
                      {x.owner.handle || 'Unknown account'} · {formatNames[x.format]} · {bytes(x.bytes)}
                      {x.format === 'files' ? '' : ' draft'} · Edited {when(x.edited)}
                    </small>
                  </div>
                  <span className={'badge ' + st.tone}>{st.label}</span>
                  {x.trashed && (
                    <span className="badge" title="Sites in trash aren’t served">
                      In trash
                    </span>
                  )}
                  <div className="row wrap actions">
                    {x.live !== null && data.enabled && !x.trashed && (
                      <a className="button small" href={x.address} target="_blank" rel="noreferrer">
                        <ExternalLink /> Open
                      </a>
                    )}
                    {x.live !== null && (
                      <button className="small" onClick={() => ask({ kind: 'unpublish', site: x })}>
                        <EyeOff /> Unpublish
                      </button>
                    )}
                    <button className="small danger" onClick={() => ask({ kind: 'delete', site: x })}>
                      <Trash2 /> Delete
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
      {confirm && (
        <Confirm
          title={confirm.kind === 'delete' ? 'Delete this site?' : 'Unpublish this site?'}
          confirm={confirm.kind === 'delete' ? 'Delete site' : 'Unpublish'}
          danger={confirm.kind === 'delete'}
          close={() => ask(undefined)}
          onConfirm={() =>
            void act(confirm.kind === 'delete' ? 'adminDelete' : 'adminUnpublish', confirm.site)
          }
        >
          <p>
            {confirm.kind === 'delete'
              ? '“' +
                confirm.site.title +
                '” by ' +
                (confirm.site.owner.handle || 'an unknown account') +
                ', its draft and every version are deleted for good, without going to trash first.'
              : '“' +
                confirm.site.title +
                '” by ' +
                (confirm.site.owner.handle || 'an unknown account') +
                ' stops being published. The owner keeps the draft and versions and can publish again.'}
          </p>
        </Confirm>
      )}
    </>
  )
}
