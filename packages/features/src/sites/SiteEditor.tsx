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
  action,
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
import { PREVIEW_PATH, PREVIEW_READY, PREVIEW_RENDER } from '../../../sites/src/preview'
import {
  bytesOf,
  SITE_LIMIT,
  slugPattern,
  TITLE_MAX,
  TITLE_RULE,
  titleAllowed,
  type PageFormat,
} from '../../../sites/src/rules'
import { downloadHref, SiteFiles } from './SiteFiles'
import { formatNames, readSource, siteStatus } from './Sites'

/** How long typing must pause before the draft saves. */
export const SAVE_DELAY = 1000
/** How long typing must pause before the preview re-renders. */
export const PREVIEW_DELAY = 300

type Status = 'saved' | 'pending' | 'saving' | 'failed' | 'stale'
type Panel = 'versions' | 'settings' | 'trash' | 'unpublish'

/** The server refused a change because the draft changed since this editor last loaded or saved it. */
const isStale = (e: unknown): e is RequestError => e instanceof RequestError && e.code === 'stale_draft'
/** Thrown once a conflict is shown in the callout, so callers stop without reporting an error. */
const SHOWN = Symbol('shown')

/**
 * The site editor. People who can edit the site's item change the draft and publish it; people who
 * can only view it see the draft and its versions. Back returns to the folder it was opened from.
 */
export function SiteEditor({ s, go, run, refresh, back, id }: Props & { id: string }) {
  const home = back || '/files'
  const [site, siteSet] = useState<SiteDetail>(),
    [missing, missingSet] = useState(false),
    [draft, draftSet] = useState(''),
    [status, statusSet] = useState<Status>('saved'),
    [problem, problemSet] = useState(''),
    [preview, previewSet] = useState(''),
    // Bumped for each render: a new preview frame loads and asks for the rendered draft.
    [frameKey, frameKeySet] = useState(0),
    [panel, open] = useState<Panel>(),
    [busy, busySet] = useState(false),
    [notice, noticeSet] = useState<{ id: number; text: string }>(),
    // The draft changed elsewhere: autosave stops until the person chooses. Holds the server's digest.
    [conflict, conflictSet] = useState<{ digest?: string }>()
  const draftRef = useRef(''),
    savedRef = useRef(''),
    // Digest of the draft savedRef holds, sent as `base` so changes made elsewhere aren't overwritten.
    // Absent from older servers, which don't check.
    baseRef = useRef<string | undefined>(undefined),
    conflictRef = useRef(false),
    busyRef = useRef(false),
    chain = useRef<Promise<unknown>>(Promise.resolve()),
    timer = useRef<ReturnType<typeof setTimeout>>(undefined),
    saving = useRef(false),
    file = useRef<HTMLInputElement>(null),
    frame = useRef<HTMLIFrameElement>(null),
    previewRef = useRef('')
  draftRef.current = draft
  previewRef.current = preview
  const note = (text: string) => noticeSet({ id: Date.now(), text })
  const merge = (sum: Partial<SiteDetail>) => siteSet((cur) => cur && { ...cur, ...sum })
  /** Takes a draft the server holds as the saved one. */
  const adopt = (d: SiteDetail) => {
    clearTimeout(timer.current)
    siteSet(d)
    savedRef.current = d.draft
    // A files site has no digest before its first push.
    baseRef.current = d.digest || undefined
    draftSet(d.draft)
  }
  /** Shows the conflict callout for a stale_draft failure. False for any other failure. */
  const showConflict = (e: unknown) => {
    if (!isStale(e)) return false
    clearTimeout(timer.current)
    conflictRef.current = true
    conflictSet({ digest: e.details?.digest as string | undefined })
    statusSet('stale')
    return true
  }
  const resolved = () => {
    conflictRef.current = false
    conflictSet(undefined)
  }
  const size = bytesOf(draft),
    over = size > SITE_LIMIT

  useEffect(() => {
    void run(async () => {
      try {
        const d = await siteAction<SiteDetail>('get', { id })
        adopt(d)
      } catch (e) {
        if (e instanceof RequestError && e.status === 404) missingSet(true)
        else throw e
      }
    })
  }, [id])

  /**
   * Saves the current draft if it changed (or always, with `force`). Saves run one at a time, in
   * order, and none while a conflict is shown.
   */
  const flush = (force = false) => {
    clearTimeout(timer.current)
    const next = chain.current.then(async () => {
      const text = draftRef.current
      if (conflictRef.current) throw SHOWN
      if (bytesOf(text) > SITE_LIMIT) return
      if (text === savedRef.current && !force) {
        problemSet('')
        statusSet('saved')
        return
      }
      saving.current = true
      statusSet('saving')
      try {
        const sum = await siteAction<SiteSummary>('save', { id, source: text, base: baseRef.current })
        merge(sum)
        savedRef.current = text
        baseRef.current = sum.digest
        problemSet('')
        // Typing during the save is saved next, after the usual pause.
        if (draftRef.current === text) statusSet('saved')
        else {
          statusSet('pending')
          timer.current = setTimeout(() => void flush().catch(() => {}), SAVE_DELAY)
        }
      } catch (e) {
        if (showConflict(e)) throw SHOWN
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
    if (!site || conflictRef.current) return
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
      if (text !== savedRef.current && bytesOf(text) <= SITE_LIMIT && !conflictRef.current)
        void siteAction('save', { id, source: text, base: baseRef.current }).catch(() => {})
    }
  }, [id])
  // Show changes made elsewhere (by an agent, say) when the window comes back, if nothing is unsaved.
  useEffect(() => {
    if (!site) return
    const quiet = (seen: string) =>
      !conflictRef.current &&
      !saving.current &&
      !busyRef.current &&
      draftRef.current === seen &&
      savedRef.current === seen
    const reload = () => {
      const seen = savedRef.current
      if (!quiet(seen)) return
      siteAction<SiteDetail>('get', { id }).then(
        (d) => {
          // Typing or saving that started meanwhile wins.
          if (!quiet(seen)) return
          adopt(d)
          if (d.format === 'files' && d.digest !== site.digest)
            note('A new version was pushed. Showing its files.')
          else if (d.draft !== seen) note('This draft was changed somewhere else. Showing the latest.')
        },
        (e) => {
          if (e instanceof RequestError && e.status === 404) missingSet(true)
        },
      )
    }
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [id, !!site, site?.digest])
  // The preview uses the same renderer as publishing, after a short pause in typing.
  useEffect(() => {
    if (!site || site.format === 'files') return
    const format: PageFormat = site.format
    const render = () => {
      previewSet(renderSite({ format, source: draft, title: site.title }))
      frameKeySet((k) => k + 1)
    }
    if (!preview) return render()
    const t = setTimeout(render, PREVIEW_DELAY)
    return () => clearTimeout(t)
  }, [draft, site?.format, site?.title])
  // The preview frame's page asks for the rendered draft each time it loads, reloads included (see
  // sites/src/preview.ts).
  useEffect(() => {
    const answer = (e: MessageEvent) => {
      const target = frame.current?.contentWindow
      if (!target || e.source !== target) return
      if ((e.data as { type?: unknown } | null)?.type !== PREVIEW_READY) return
      // The frame has an opaque origin, so no narrower target origin matches it.
      target.postMessage({ type: PREVIEW_RENDER, html: previewRef.current }, '*')
    }
    window.addEventListener('message', answer)
    return () => window.removeEventListener('message', answer)
  }, [])

  if (missing)
    return (
      <main>
        <Empty icon={Globe} title="This site isn’t available">
          <p>It may have been moved to trash or deleted, or you no longer have access.</p>
          <button onClick={() => go('/files')}>Back to all files</button>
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
  const files = site.format === 'files'
  // Servers that don't report access only sent sites to their owners.
  const editable = (site.level ?? 3) >= 2,
    owner = (site.level ?? 3) >= 3
  /** Runs an action, showing a conflict as the callout rather than as an error. */
  const act = (fn: () => Promise<unknown>) => {
    busySet(true)
    busyRef.current = true
    return run(() =>
      fn().catch(async (e) => {
        // Nothing here is unsaved in a files site, so show what was pushed instead of asking.
        if (files && isStale(e)) {
          adopt(await siteAction<SiteDetail>('get', { id }))
          note('A new version was pushed meanwhile. Check it, then try again.')
        } else if (e !== SHOWN && !showConflict(e)) throw e
      }),
    ).finally(() => {
      busySet(false)
      busyRef.current = false
    })
  }
  /**
   * Runs a dialog's action after saving pending typing. A failed save doesn't stop it, but a conflict
   * does, and closes the dialog so the callout shows.
   */
  const actFromDialog = (fn: () => Promise<unknown>) =>
    act(async () => {
      await flush().catch((e) => {
        if (e === SHOWN) throw e
      })
      await fn()
    }).finally(() => {
      if (conflictRef.current) open(undefined)
    })
  const publish = () =>
    act(async () => {
      await flush()
      const sum = await siteAction<SiteSummary>('publish', { id, base: baseRef.current })
      // A files site's version was stored by the push.
      merge({ ...sum, versions: site.versions + (files ? 0 : 1) })
      note('Published version ' + sum.live)
    })
  const replace = (f: File) =>
    act(async () => {
      const r = await readSource(f)
      if (r.format !== site.format) {
        await flush()
        const sum = await siteAction<SiteSummary>('settings', {
          id,
          format: r.format,
          base: baseRef.current,
        })
        merge(sum)
        baseRef.current = sum.digest
      }
      draftSet(r.text)
      note('Replaced the draft with ' + f.name + '. Publish to make it live.')
    })
  const ext = site.format === 'html' ? '.html' : '.md'
  const type = site.format === 'html' ? 'text/html' : 'text/markdown'
  /** Replaces the person's text with the server's, keeping a copy of theirs first. */
  const loadLatest = () =>
    act(async () => {
      const mine = draftRef.current
      let kept = 'Your version was copied to the clipboard.'
      if (!(await copyText(mine))) {
        if (!downloadBlob(new Blob([mine], { type }), site.slug + '-mine' + ext))
          throw new Error(
            'Couldn’t keep a copy of your version, so nothing was replaced. Select the text and copy it first.',
          )
        kept = 'Your version was downloaded as a file.'
      }
      const d = await siteAction<SiteDetail>('get', { id })
      resolved()
      adopt(d)
      problemSet('')
      statusSet('saved')
      note('Loaded the latest draft. ' + kept)
    })
  /** Saves the person's text over the changes made elsewhere. */
  const keepMine = () =>
    act(async () => {
      baseRef.current = conflict?.digest
      resolved()
      await flush(true)
    })
  return (
    <main className="site-editor">
      <div className="viewer-head">
        <button className="icon" aria-label="Back" title="Back" onClick={() => go(home)}>
          <ArrowLeft />
        </button>
        <div className="title-block">
          <h1 title={site.title}>{site.title}</h1>
          <small>
            <span className="mono">{site.address}</span> · {formatNames[site.format]}
          </small>
        </div>
        <span className={'badge ' + st.tone}>{st.label}</span>
        {!editable && <span className="badge">View only</span>}
        <div className="actions wrap">
          {editable && (
            <button
              className="primary"
              disabled={
                busy ||
                over ||
                !!conflict ||
                (files && !site.digest) ||
                (site.live !== null && !site.changed && draft === savedRef.current)
              }
              onClick={() => void publish()}
            >
              <Upload /> Publish
            </button>
          )}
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
        {editable && (
          <>
            <button className="small" onClick={() => open('settings')}>
              <Settings2 /> Settings
            </button>
            {!files && (
              <button className="small" onClick={() => file.current?.click()} disabled={busy}>
                <FileUp /> Replace from file
              </button>
            )}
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
          </>
        )}
        {!files && (
          <button
            className="small"
            onClick={() => downloadBlob(new Blob([draft], { type }), site.slug + ext)}
          >
            <Download /> Download source
          </button>
        )}
        {editable && site.live !== null && (
          <button className="small" onClick={() => open('unpublish')} disabled={busy}>
            <EyeOff /> Unpublish
          </button>
        )}
        {owner && (
          <button className="small danger" onClick={() => open('trash')} disabled={busy}>
            <Trash2 /> Move to trash
          </button>
        )}
      </div>
      {conflict && (
        <div className="callout warn site-conflict" role="alert">
          <TriangleAlert />
          <div>
            <strong>This draft was changed somewhere else, for example by an AI agent.</strong>
            <span>
              Your version isn’t saved. Load the latest to see the other changes (your version is copied
              to the clipboard first), or keep yours to save it over them.
            </span>
            <div className="row wrap">
              <button className="small primary" disabled={busy} onClick={() => void loadLatest()}>
                Load the latest
              </button>
              <button className="small" disabled={busy} onClick={() => void keepMine()}>
                Keep mine
              </button>
            </div>
          </div>
        </div>
      )}
      {files ? (
        <SiteFiles
          site={site}
          editable={editable}
          run={run}
          pushed={(r) => {
            merge({ ...r.site, versions: site.versions + (r.created ? 1 : 0) })
            baseRef.current = r.site.digest
            note(
              !r.created && r.site.live !== r.version
                ? 'These files are the same as version ' + r.version
                : (r.site.live === r.version ? 'Published version ' : 'Pushed version ') + r.version,
            )
          }}
        />
      ) : (
        <>
          <div className="site-panes">
            <label className="site-source">
              <span className="sr-only">{formatNames[site.format]} source</span>
              <textarea
                value={draft}
                readOnly={!editable}
                spellCheck={false}
                aria-invalid={over}
                placeholder={
                  site.format === 'html'
                    ? '<!doctype html>\n<html>\n  <body>\n    <h1>Hello</h1>\n  </body>\n</html>'
                    : '# Hello\n\nWrite your page in Markdown. You can add HTML, and CSS in a <style> block.'
                }
                onChange={(e) => draftSet(e.target.value)}
              />
            </label>
            <div className="site-preview">
              {/* A new frame per render rather than a new src, so re-renders add no history entries. */}
              <iframe
                key={frameKey}
                ref={frame}
                title="Preview"
                sandbox={SANDBOX.join(' ')}
                src={PREVIEW_PATH}
              />
            </div>
          </div>
          <p className="site-status" role="status">
            {over ? (
              <span className="danger-text">
                <TriangleAlert /> {bytes(size)} is over the {bytes(SITE_LIMIT)} limit. Shorten the page
                to save it.
              </span>
            ) : status === 'stale' ? (
              <span className="danger-text">
                <TriangleAlert /> Not saved: the draft changed somewhere else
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
        </>
      )}
      {panel === 'versions' && (
        <Versions
          site={site}
          editable={editable}
          run={run}
          close={() => open(undefined)}
          changed={(sum) => merge(sum)}
          restore={(n) =>
            actFromDialog(async () => {
              adopt(await siteAction<SiteDetail>('restore', { id, number: n, base: baseRef.current }))
              statusSet('saved')
              open(undefined)
              note('Copied the version into the draft')
            })
          }
        />
      )}
      {panel === 'settings' && (
        <SiteSettings
          site={site}
          files={files || !!s.sites?.files}
          close={() => open(undefined)}
          save={(changes) =>
            actFromDialog(async () => {
              const sum = await siteAction<SiteSummary>('settings', {
                id,
                ...changes,
                ...(files && changes.format !== 'files' && { leaveFiles: true }),
                base: baseRef.current,
              })
              merge(sum)
              baseRef.current = sum.digest || undefined
              open(undefined)
              note('Settings saved')
            })
          }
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
            <span className="mono">{site.address}</span> will stop working.{' '}
            {files ? 'Versions' : 'The draft and versions'} are kept, so you can publish again later.
          </p>
        </Confirm>
      )}
      {panel === 'trash' && (
        <Confirm
          title="Move this site to trash?"
          confirm="Move to trash"
          danger
          close={() => open(undefined)}
          onConfirm={() =>
            void act(async () => {
              await flush().catch(() => {})
              clearTimeout(timer.current)
              savedRef.current = draftRef.current
              await action('trash', { id })
              await refresh()
              go(home)
            })
          }
        >
          <p>
            {site.live !== null ? (
              <>
                <span className="mono">{site.address}</span> stops working until “{site.title}” is
                restored.{' '}
              </>
            ) : null}
            Items in trash are deleted for good after {s.instance.retention} days.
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
  editable,
  run,
  close,
  changed,
  restore,
}: {
  site: SiteDetail
  /** False for people who can only view the site: they can read versions but not use them. */
  editable: boolean
  run: Props['run']
  close: () => void
  changed: (sum: SiteSummary) => void
  /** Copies a version into the draft, checking the draft the editor holds. */
  restore: (n: number) => Promise<unknown>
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
  return (
    <Dialog title={viewing ? 'Version ' + viewing.number : 'Versions'} close={close} wide>
      {viewing ? (
        <section className="stack">
          <pre className="site-version-source">{viewing.source}</pre>
          <div className="dialog-actions">
            <button onClick={() => view(undefined)}>Back to versions</button>
            {editable && (
              <button className="primary" onClick={() => void restore(viewing.number)}>
                Copy to draft
              </button>
            )}
          </div>
        </section>
      ) : !list ? (
        <Loading />
      ) : (
        <section className="stack">
          <p className="muted">
            The last 20 versions are kept.{' '}
            {site.format === 'files'
              ? 'One of them is live. The rest are only visible to people with access here.'
              : 'Making a version live changes the published page but not your draft.'}
          </p>
          <div className="rows">
            {list.map((v) => (
              <div key={v.number}>
                <History />
                <div className="main">
                  <span>Version {v.number}</span>
                  <small>
                    {when(v.created)} · {formatNames[v.format]} · {bytes(v.bytes)}
                    {v.files !== undefined && ' · ' + v.files + (v.files === 1 ? ' file' : ' files')}
                    {v.author && ' · ' + v.author + (v.via ? ' via ' + v.via : '')}
                  </small>
                  {v.message && <small>{v.message}</small>}
                </div>
                {v.live && <span className="badge ok">Live</span>}
                <div className="row wrap actions">
                  {v.format === 'files' ? (
                    <a className="button small" href={downloadHref(site.id, v.number)} download>
                      <Download /> Download
                    </a>
                  ) : (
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
                  )}
                  {editable && !v.live && (
                    <button className="small" onClick={() => void rollback(v.number)}>
                      Make live
                    </button>
                  )}
                  {editable && v.format !== 'files' && site.format !== 'files' && (
                    <button className="small" onClick={() => void restore(v.number)}>
                      Copy to draft
                    </button>
                  )}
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
  files,
  close,
  save,
}: {
  site: SiteDetail
  /** Offers the Files format, on servers that have it. */
  files: boolean
  close: () => void
  /** Saves the settings and closes the dialog, or leaves it open after a failure. */
  save: (changes: { title: string; slug: string; format: FormDataEntryValue | null }) => Promise<unknown>
}) {
  const [slug, slugSet] = useState(site.slug),
    [title, titleSet] = useState(site.title),
    [busy, busySet] = useState(false)
  const titleOk = titleAllowed(title.trim())
  const moving = site.live !== null && slug !== site.slug
  return (
    <Dialog title="Site settings" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          busySet(true)
          void save({ title: String(f.get('title')).trim(), slug, format: f.get('format') }).finally(
            () => busySet(false),
          )
        }}
      >
        <label>
          Title
          <input
            name="title"
            required
            maxLength={TITLE_MAX}
            value={title}
            aria-invalid={!titleOk}
            onChange={(e) => titleSet(e.target.value)}
          />
          {!titleOk ? (
            <small className="danger-text">{TITLE_RULE}.</small>
          ) : (
            <small>
              Also the site’s name in your files.
              {site.format === 'markdown' && ' Shown as the page title in the browser tab.'}
            </small>
          )}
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
              <span>
                The old address stops working, so links people already have will break.
                {site.format === 'files' &&
                  ' Builds are made for one address, so push one made for the new address too.'}
              </span>
            </div>
          </div>
        )}
        <label>
          Format
          <select name="format" defaultValue={site.format}>
            <option value="markdown">Markdown</option>
            <option value="html">HTML</option>
            {files && <option value="files">Files (a built website)</option>}
          </select>
          <small>
            {site.format === 'files'
              ? 'Pushed versions are kept if you change this. The live version stays until you publish.'
              : 'Markdown pages can include HTML, and CSS in a <style> block. Applies to the draft. Publish to change the live page.'}
          </small>
        </label>
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !titleOk || !slugPattern.test(slug)}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
