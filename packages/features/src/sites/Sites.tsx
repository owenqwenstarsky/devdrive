import { useEffect, useState } from 'react'
import { ExternalLink, FilePlus2, Globe, Pencil } from 'lucide-react'
import type { Props } from '../App'
import {
  bytes,
  siteAction,
  type SiteDetail,
  type SiteFormat,
  type SiteSummary,
} from '../../../contracts/src/client'
import { Dialog } from '../../../ui/src/Shell'
import { Empty, Loading, when } from '../../../ui/src/Parts'
import { bytesOf, formatOf, SITE_LIMIT, slugify, slugPattern, TITLE_MAX } from '../../../sites/src/rules'
import { SiteEditor } from './SiteEditor'

export const formatNames: Record<SiteFormat, string> = { markdown: 'Markdown', html: 'HTML' }
/** "Live · v3", "Live · v3 · Unpublished changes" or "Draft". */
export function siteStatus(x: Pick<SiteSummary, 'live' | 'changed'>) {
  if (x.live === null) return { label: 'Draft', tone: '' }
  return x.changed
    ? { label: 'Live · v' + x.live + ' · Unpublished changes', tone: 'warn' }
    : { label: 'Live · v' + x.live, tone: 'ok' }
}

/** /sites lists your sites; /sites/<id> opens one in the editor. */
export function Sites(props: Props) {
  const { s, parts } = props
  if (!s.sites) return <SitesUnavailable title="Sites aren’t set up on this server" />
  if (!s.sites.enabled)
    return <SitesUnavailable title="Sites are turned off on this server" admin={s.me.admin} />
  if (parts[1]) return <SiteEditor {...props} id={parts[1]} key={parts[1]} />
  return <SiteList {...props} />
}
function SitesUnavailable({ title, admin }: { title: string; admin?: boolean }) {
  return (
    <main>
      <Empty icon={Globe} title={title}>
        <p>
          {admin
            ? 'Turn them on in Administration → Sites.'
            : 'Ask an administrator of this server about publishing sites.'}
        </p>
      </Empty>
    </main>
  )
}

function SiteList({ s, go, run }: Props) {
  const [sites, set] = useState<SiteSummary[]>(),
    [creating, create] = useState(false)
  useEffect(() => {
    void run(async () => set((await siteAction<{ sites: SiteSummary[] }>('list')).sites))
  }, [])
  return (
    <main>
      <div className="page-head">
        <div>
          <h1>Sites</h1>
          <p className="lede">
            Publish a Markdown or HTML page at <span className="mono">{s.sites!.url}</span>. Anyone on
            your tailnet can open it without a DevDrive account.
          </p>
        </div>
        <div className="actions">
          <button className="primary" onClick={() => create(true)}>
            <FilePlus2 /> New site
          </button>
        </div>
      </div>
      {!sites ? (
        <Loading />
      ) : !sites.length ? (
        <Empty icon={Globe} title="No sites yet">
          <p>Create a site from a Markdown or HTML file, or start with an empty page.</p>
          <button className="primary" onClick={() => create(true)}>
            <FilePlus2 /> New site
          </button>
        </Empty>
      ) : (
        <div className="rows sites">
          {sites.map((x) => {
            const st = siteStatus(x)
            return (
              <div key={x.id}>
                <Globe />
                <div className="main">
                  <button className="row-link" onClick={() => go('/sites/' + x.id)}>
                    {x.title}
                  </button>
                  <small className="mono">{x.address}</small>
                  <small>
                    {formatNames[x.format]} · {bytes(x.bytes)} · Edited {when(x.edited)}
                  </small>
                </div>
                <span className={'badge ' + st.tone}>{st.label}</span>
                <div className="row wrap actions">
                  {x.live !== null && (
                    <a className="button small" href={x.address} target="_blank" rel="noreferrer">
                      <ExternalLink /> Open
                    </a>
                  )}
                  <button className="small" onClick={() => go('/sites/' + x.id)}>
                    <Pencil /> Edit
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
      {creating && (
        <NewSite
          origin={s.sites!.url}
          handle={s.me.handle}
          close={() => create(false)}
          run={run}
          created={(x) => go('/sites/' + x.id)}
        />
      )}
    </main>
  )
}

/** Reads a chosen file as a site source. Fails for files that aren't Markdown or HTML, or are too large. */
export async function readSource(file: File) {
  const format = formatOf(file.name)
  if (!format) throw Error('Choose a Markdown (.md) or HTML (.html) file.')
  if (file.size > SITE_LIMIT) throw Error('That file is larger than ' + bytes(SITE_LIMIT) + '.')
  const text = await file.text()
  if (bytesOf(text) > SITE_LIMIT) throw Error('That file is larger than ' + bytes(SITE_LIMIT) + '.')
  return { format, text, title: file.name.replace(/\.[^.]+$/, '') }
}

export function NewSite({
  origin,
  handle,
  close,
  run,
  created,
}: {
  origin: string
  handle: string
  close: () => void
  run: Props['run']
  created: (x: SiteDetail) => void
}) {
  const [title, titleSet] = useState(''),
    [slug, slugSet] = useState(''),
    [typed, typedSet] = useState(false),
    [format, formatSet] = useState<SiteFormat>('markdown'),
    [source, sourceSet] = useState<{ name: string; text: string }>(),
    [problem, problemSet] = useState(''),
    [busy, busySet] = useState(false)
  const effective = typed ? slug : slugify(title)
  const valid = !!title.trim() && slugPattern.test(effective)
  return (
    <Dialog title="New site" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!valid) return
          busySet(true)
          void run(async () => {
            try {
              created(
                await siteAction<SiteDetail>('create', {
                  title: title.trim(),
                  slug: effective,
                  format,
                  source: source?.text ?? '',
                }),
              )
            } finally {
              busySet(false)
            }
          })
        }}
      >
        <label>
          Start from a file (optional)
          <input
            type="file"
            accept=".md,.markdown,.html,.htm,text/markdown,text/html"
            onChange={(e) => {
              const file = e.target.files?.[0]
              problemSet('')
              if (!file) return sourceSet(undefined)
              readSource(file).then(
                (r) => {
                  sourceSet({ name: file.name, text: r.text })
                  formatSet(r.format)
                  if (!title.trim()) titleSet(r.title)
                },
                (err: Error) => {
                  sourceSet(undefined)
                  problemSet(err.message)
                  e.target.value = ''
                },
              )
            }}
          />
          {problem ? (
            <small className="danger-text" role="alert">
              {problem}
            </small>
          ) : (
            <small>Without a file the site starts empty.</small>
          )}
        </label>
        <label>
          Title
          <input
            name="title"
            required
            maxLength={TITLE_MAX}
            value={title}
            onChange={(e) => titleSet(e.target.value)}
          />
        </label>
        <label>
          Address
          <input
            name="slug"
            required
            maxLength={63}
            value={effective}
            aria-invalid={!!effective && !slugPattern.test(effective)}
            onChange={(e) => {
              typedSet(true)
              slugSet(e.target.value.toLowerCase())
            }}
          />
          <small className="mono">{origin + '/' + handle + '/' + (effective || '…')}</small>
          {!!effective && !slugPattern.test(effective) && (
            <small className="danger-text">
              Use lowercase letters, digits and hyphens, starting with a letter or digit.
            </small>
          )}
        </label>
        <label>
          Format
          <select name="format" value={format} onChange={(e) => formatSet(e.target.value as SiteFormat)}>
            <option value="markdown">Markdown</option>
            <option value="html">HTML</option>
          </select>
        </label>
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={!valid || busy}>
            {busy ? 'Creating…' : 'Create site'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
