import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  CircleCheck,
  Copy,
  Download,
  ExternalLink,
  EyeOff,
  FileUp,
  Globe,
  History,
  LoaderCircle,
  Settings2,
  Trash2,
  TriangleAlert,
  Upload,
} from 'lucide-react'
import type { Props } from '../App'
import {
  bytes,
  RequestError,
  siteAction,
  type SiteDetail,
  type SiteFormat,
  type SiteSummary,
  type SiteVersionInfo,
} from '../../../contracts/src/client'
import { Confirm, Dialog } from '../../../ui/src/Shell'
import { Empty, Loading, Notice, when } from '../../../ui/src/Parts'
import { COPY_FAILED, copyText, downloadBlob } from '../../../ui/src/platform'
import { renderSite } from '../../../sites/src/render'
import { SANDBOX } from '../../../sites/src/headers'
import { bytesOf, SITE_LIMIT, slugPattern, TITLE_MAX } from '../../../sites/src/rules'
import { formatNames, readSource, siteStatus } from './Sites'

/** How long typing must pause before the draft saves. */
export const SAVE_DELAY = 1000
/** How long typing must pause before the preview re-renders. */
export const PREVIEW_DELAY = 300

type Status = 'saved' | 'pending' | 'saving' | 'failed'
type Panel = 'versions' | 'settings' | 'delete' | 'unpublish'

export function SiteEditor({ go, run, id }: Props & { id: string }) {
  const [site, siteSet] = useState<SiteDetail>(),
    [missing, missingSet] = useState(false),
    [draft, draftSet] = useState(''),
    [status, statusSet] = useState<Status>('saved'),
    [problem, problemSet] = useState(''),
    [preview, previewSet] = useState(''),
    [panel, open] = useState<Panel>(),
    [busy, busySet] = useState(false),
    [notice, noticeSet] = useState<{ id: number; text: string }>()
  const draftRef = useRef(''),
    savedRef = useRef(''),
    chain = useRef<Promise<unknown>>(Promise.resolve()),
    timer = useRef<ReturnType<typeof setTimeout>>(undefined),
    saving = useRef(false),
    file = useRef<HTMLInputElement>(null)
  draftRef.current = draft
  const note = (text: string) => noticeSet({ id: Date.now(), text })
  const merge = (sum: Partial<SiteDetail>) => siteSet((cur) => cur && { ...cur, ...sum })
  const size = bytesOf(draft),
    over = size > SITE_LIMIT

  useEffect(() => {
    void run(async () => {
      try {
        const d = await siteAction<SiteDetail>('get', { id })
        siteSet(d)
        savedRef.current = d.draft
        draftSet(d.draft)
      } catch (e) {
        if (e instanceof RequestError && e.status === 404) missingSet(true)
        else throw e
      }
    })
  }, [id])

  /** Saves the current draft if it changed. Saves run one at a time, in order. */
  const flush = () => {
    clearTimeout(timer.current)
    const next = chain.current.then(async () => {
      const text = draftRef.current
      if (bytesOf(text) > SITE_LIMIT) return
      if (text === savedRef.current) {
        problemSet('')
        statusSet('saved')
        return
      }
      saving.current = true
      statusSet('saving')
      try {
        merge(await siteAction<SiteSummary>('save', { id, source: text }))
        savedRef.current = text
        problemSet('')
        // Typing during the save is saved next, after the usual pause.
        if (draftRef.current === text) statusSet('saved')
        else {
          statusSet('pending')
          timer.current = setTimeout(() => void flush().catch(() => {}), SAVE_DELAY)
        }
      } catch (e) {
        statusSet('failed')
        problemSet((e as Error).message)
        throw e
      } finally {
        saving.current = false
      }
    })
    chain.current = next.catch(() => {})
    return next
  }
  // Autosave after a pause in typing. Typing back to the saved text needs no save.
  useEffect(() => {
    if (!site) return
    if (draft === savedRef.current) {
      clearTimeout(timer.current)
      if (!saving.current) {
        problemSet('')
        statusSet('saved')
      }
      return
    }
    statusSet('pending')
    if (over) return
    timer.current = setTimeout(() => void flush().catch(() => {}), SAVE_DELAY)
    return () => clearTimeout(timer.current)
  }, [draft, !!site])
  // Keep unsaved typing when leaving the page or the app.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (draftRef.current !== savedRef.current) e.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
      clearTimeout(timer.current)
      const text = draftRef.current
      if (text !== savedRef.current && bytesOf(text) <= SITE_LIMIT)
        void siteAction('save', { id, source: text }).catch(() => {})
    }
  }, [id])
  // The preview uses the same renderer as publishing, after a short pause in typing.
  useEffect(() => {
    if (!site) return
    const render = () =>
      previewSet(renderSite({ format: site.format, source: draft, title: site.title }))
    if (!preview) return render()
    const t = setTimeout(render, PREVIEW_DELAY)
    return () => clearTimeout(t)
  }, [draft, site?.format, site?.title])

  if (missing)
    return (
      <main>
        <Empty icon={Globe} title="This site isn’t available">
          <p>It may have been deleted, or it belongs to someone else.</p>
          <button onClick={() => go('/sites')}>Back to sites</button>
        </Empty>
      </main>
    )
  if (!site)
    return (
      <main>
        <Loading />
      </main>
    )

  const st = siteStatus(site)
  const act = (fn: () => Promise<unknown>) => {
    busySet(true)
    return run(fn).finally(() => busySet(false))
  }
  const publish = () =>
    act(async () => {
      await flush()
      const sum = await siteAction<SiteSummary>('publish', { id })
      merge({ ...sum, versions: site.versions + 1 })
      note('Published version ' + sum.live)
    })
  const replace = (f: File) =>
    act(async () => {
      const r = await readSource(f)
      if (r.format !== site.format) {
        await flush()
        merge(await siteAction<SiteSummary>('settings', { id, format: r.format }))
      }
      draftSet(r.text)
      note('Replaced the draft with ' + f.name + '. Publish to make it live.')
    })
  return (
    <main className="site-editor">
      <div className="viewer-head">
        <button
          className="icon"
          aria-label="Back to sites"
          title="Back to sites"
          onClick={() => go('/sites')}
        >
          <ArrowLeft />
        </button>
        <div className="title-block">
          <h1 title={site.title}>{site.title}</h1>
          <small>
            <span className="mono">{site.address}</span> · {formatNames[site.format]}
          </small>
        </div>
        <span className={'badge ' + st.tone}>{st.label}</span>
        <div className="actions wrap">
          <button
            className="primary"
            disabled={
              busy || over || (site.live !== null && !site.changed && draft === savedRef.current)
            }
            onClick={() => void publish()}
          >
            <Upload /> Publish
          </button>
          {site.live !== null && (
            <>
              <a className="button" href={site.address} target="_blank" rel="noreferrer">
                <ExternalLink /> Open
              </a>
              <button
                onClick={() =>
                  void copyText(site.address).then((ok) => note(ok ? 'Link copied' : COPY_FAILED))
                }
              >
                <Copy /> Copy link
              </button>
            </>
          )}
        </div>
      </div>
      <div className="toolbar site-tools" role="toolbar" aria-label="Site">
        <button className="small" onClick={() => open('versions')} disabled={!site.versions}>
          <History /> Versions
        </button>
        <button className="small" onClick={() => open('settings')}>
          <Settings2 /> Settings
        </button>
        <button className="small" onClick={() => file.current?.click()} disabled={busy}>
          <FileUp /> Replace from file
        </button>
        <input
          ref={file}
          type="file"
          hidden
          aria-label="Replacement file"
          accept=".md,.markdown,.html,.htm,text/markdown,text/html"
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void replace(f)
          }}
        />
        <button
          className="small"
          onClick={() =>
            downloadBlob(
              new Blob([draft], { type: site.format === 'html' ? 'text/html' : 'text/markdown' }),
              site.slug + (site.format === 'html' ? '.html' : '.md'),
            )
          }
        >
          <Download /> Download source
        </button>
        {site.live !== null && (
          <button className="small" onClick={() => open('unpublish')} disabled={busy}>
            <EyeOff /> Unpublish
          </button>
        )}
        <button className="small danger" onClick={() => open('delete')} disabled={busy}>
          <Trash2 /> Delete
        </button>
      </div>
      <div className="site-panes">
        <label className="site-source">
          <span className="sr-only">{formatNames[site.format]} source</span>
          <textarea
            value={draft}
            spellCheck={false}
            aria-invalid={over}
            placeholder={
              site.format === 'html'
                ? '<!doctype html>\n<html>\n  <body>\n    <h1>Hello</h1>\n  </body>\n</html>'
                : '# Hello\n\nWrite your page in Markdown.'
            }
            onChange={(e) => draftSet(e.target.value)}
          />
        </label>
        <div className="site-preview">
          <iframe title="Preview" sandbox={SANDBOX.join(' ')} srcDoc={preview} />
        </div>
      </div>
      <p className="site-status" role="status">
        {over ? (
          <span className="danger-text">
            <TriangleAlert /> {bytes(size)} is over the {bytes(SITE_LIMIT)} limit. Shorten the page to
            save it.
          </span>
        ) : status === 'failed' ? (
          <span className="danger-text">
            <TriangleAlert /> Couldn’t save the draft: {problem}{' '}
            <button className="flat small" onClick={() => void flush().catch(() => {})}>
              Try again
            </button>
          </span>
        ) : status === 'saving' ? (
          <span>
            <LoaderCircle className="spin" /> Saving…
          </span>
        ) : status === 'pending' ? (
          <span>Unsaved changes</span>
        ) : (
          <span>
            <CircleCheck /> Draft saved
          </span>
        )}
        <span className="muted">
          {bytes(size)} of {bytes(SITE_LIMIT)} · Edited {when(site.edited)}
        </span>
      </p>
      {panel === 'versions' && (
        <Versions
          site={site}
          run={run}
          close={() => open(undefined)}
          changed={(sum) => merge(sum)}
          restored={(d) => {
            clearTimeout(timer.current)
            siteSet(d)
            savedRef.current = d.draft
            draftSet(d.draft)
            statusSet('saved')
            note('Copied the version into the draft')
          }}
          flush={flush}
        />
      )}
      {panel === 'settings' && (
        <SiteSettings
          site={site}
          run={run}
          close={() => open(undefined)}
          saved={(sum) => {
            merge(sum)
            open(undefined)
            note('Settings saved')
          }}
          flush={flush}
        />
      )}
      {panel === 'unpublish' && (
        <Confirm
          title="Unpublish this site?"
          confirm="Unpublish"
          close={() => open(undefined)}
          onConfirm={() =>
            void act(async () => {
              merge(await siteAction<SiteSummary>('unpublish', { id }))
              note('The site is no longer published')
            })
          }
        >
          <p>
            <span className="mono">{site.address}</span> will stop working. The draft and versions are
            kept, so you can publish again later.
          </p>
        </Confirm>
      )}
      {panel === 'delete' && (
        <Confirm
          title="Delete this site?"
          confirm="Delete site"
          danger
          close={() => open(undefined)}
          onConfirm={() =>
            void act(async () => {
              clearTimeout(timer.current)
              savedRef.current = draftRef.current
              await siteAction('delete', { id })
              go('/sites')
            })
          }
        >
          <p>
            “{site.title}”, its draft and every version are deleted for good, and{' '}
            <span className="mono">{site.address}</span> stops working.
          </p>
        </Confirm>
      )}
      {notice && (
        <Notice key={notice.id} close={() => noticeSet(undefined)}>
          {notice.text}
        </Notice>
      )}
    </main>
  )
}

function Versions({
  site,
  run,
  close,
  changed,
  restored,
  flush,
}: {
  site: SiteDetail
  run: Props['run']
  close: () => void
  changed: (sum: SiteSummary) => void
  restored: (d: SiteDetail) => void
  flush: () => Promise<unknown>
}) {
  const [list, set] = useState<SiteVersionInfo[]>(),
    [viewing, view] = useState<{ number: number; format: SiteFormat; source: string }>()
  const load = async () =>
    set((await siteAction<{ versions: SiteVersionInfo[] }>('versions', { id: site.id })).versions)
  useEffect(() => {
    void run(load)
  }, [])
  const rollback = (n: number) =>
    run(async () => {
      changed(await siteAction<SiteSummary>('rollback', { id: site.id, number: n }))
      await load()
    })
  const restore = (n: number) =>
    run(async () => {
      await flush().catch(() => {})
      restored(await siteAction<SiteDetail>('restore', { id: site.id, number: n }))
      close()
    })
  return (
    <Dialog title={viewing ? 'Version ' + viewing.number : 'Versions'} close={close} wide>
      {viewing ? (
        <section className="stack">
          <pre className="site-version-source">{viewing.source}</pre>
          <div className="dialog-actions">
            <button onClick={() => view(undefined)}>Back to versions</button>
            <button className="primary" onClick={() => void restore(viewing.number)}>
              Copy to draft
            </button>
          </div>
        </section>
      ) : !list ? (
        <Loading />
      ) : (
        <section className="stack">
          <p className="muted">
            The last 20 versions are kept. Making a version live changes the published page but not your
            draft.
          </p>
          <div className="rows">
            {list.map((v) => (
              <div key={v.number}>
                <History />
                <div className="main">
                  <span>Version {v.number}</span>
                  <small>
                    {when(v.created)} · {formatNames[v.format]} · {bytes(v.bytes)}
                    {v.author && ' · ' + v.author}
                  </small>
                </div>
                {v.live && <span className="badge ok">Live</span>}
                <div className="row wrap actions">
                  <button
                    className="small"
                    onClick={() =>
                      void run(async () =>
                        view(await siteAction('version', { id: site.id, number: v.number })),
                      )
                    }
                  >
                    View
                  </button>
                  {!v.live && (
                    <button className="small" onClick={() => void rollback(v.number)}>
                      Make live
                    </button>
                  )}
                  <button className="small" onClick={() => void restore(v.number)}>
                    Copy to draft
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </Dialog>
  )
}

function SiteSettings({
  site,
  run,
  close,
  saved,
  flush,
}: {
  site: SiteDetail
  run: Props['run']
  close: () => void
  saved: (sum: SiteSummary) => void
  flush: () => Promise<unknown>
}) {
  const [slug, slugSet] = useState(site.slug),
    [busy, busySet] = useState(false)
  const moving = site.live !== null && slug !== site.slug
  return (
    <Dialog title="Site settings" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          busySet(true)
          void run(async () => {
            try {
              await flush().catch(() => {})
              saved(
                await siteAction<SiteSummary>('settings', {
                  id: site.id,
                  title: String(f.get('title')).trim(),
                  slug,
                  format: f.get('format'),
                }),
              )
            } finally {
              busySet(false)
            }
          })
        }}
      >
        <label>
          Title
          <input name="title" required maxLength={TITLE_MAX} defaultValue={site.title} />
          {site.format === 'markdown' && <small>Shown as the page title in the browser tab.</small>}
        </label>
        <label>
          Address
          <input
            name="slug"
            required
            maxLength={63}
            value={slug}
            aria-invalid={!slugPattern.test(slug)}
            onChange={(e) => slugSet(e.target.value.toLowerCase())}
          />
          <small className="mono">{site.address.replace(/[^/]+$/, '') + (slug || '…')}</small>
          {!slugPattern.test(slug) && (
            <small className="danger-text">
              Use lowercase letters, digits and hyphens, starting with a letter or digit.
            </small>
          )}
        </label>
        {moving && (
          <div className="callout warn" role="alert">
            <TriangleAlert />
            <div>
              <strong>The published site moves right away.</strong>
              <span>The old address stops working, so links people already have will break.</span>
            </div>
          </div>
        )}
        <label>
          Format
          <select name="format" defaultValue={site.format}>
            <option value="markdown">Markdown</option>
            <option value="html">HTML</option>
          </select>
          <small>Applies to the draft. Publish to change the live page.</small>
        </label>
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !slugPattern.test(slug)}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
