import {
  ArrowLeft,
  Download,
  Share2,
  Upload,
  File,
  FileText,
  Folder,
  GitBranch,
  Presentation,
  Sheet,
  RotateCcw,
  Lock,
  LoaderCircle,
  Pencil,
  Trash2,
  MonitorPlay,
} from 'lucide-react'
import { Code } from '../../../ui/src/Code'
import { day, when } from '../../../ui/src/Parts'
import { useEffect, useState } from 'react'
import type { Open } from '../App'
import { action, bytes, media, detail, upload, type Detail } from '../../../contracts/src/client'
import { link } from '../drive/model'
import { Comments, History } from './Discussion'
import { VideoPreview } from '../videos/VideoPreview'
import { backTarget } from '../../../editors/src/Editors'
const icons = {
  folder: Folder,
  file: File,
  doc: FileText,
  sheet: Sheet,
  slides: Presentation,
  repo: GitBranch,
}
export function Viewer({ x, s, go, refresh, run, share, back }: Open) {
  const [d, set] = useState<Detail>(),
    [text, show] = useState(''),
    [progress, report] = useState<number>()
  const exit = backTarget({ x, s, back })
  const url = media(x),
    ext = x.name.split('.').pop()!.toLowerCase()
  const type = /^(png|jpg|jpeg|gif|webp)$/.test(ext)
    ? 'image'
    : /^(mp4|webm)$/.test(ext)
      ? 'video'
      : /^(mp3|wav|m4a)$/.test(ext)
        ? 'audio'
        : ext
  const reload = async () => set(await detail(x.id))
  useEffect(() => {
    void run(async () => {
      await reload()
      if (type === 'zip') show(((await (await fetch(url + '&archive')).json()) as string[]).join('\n'))
      else if (!['image', 'video', 'audio', 'pdf'].includes(type)) {
        const r = await fetch(url, { headers: { Range: 'bytes=0-262143' } })
        const body = await r.text()
        show(body.includes('\0') ? 'Binary file · Download to view' : body)
      }
    })
  }, [url])
  const siblings = s.items.filter((t) => t.parent === x.parent && !t.trashed && !!t.mount === !!x.mount)
  return (
    <main className="viewer">
      <div className="viewer-head">
        <button className="icon" aria-label={exit.label} title={exit.label} onClick={() => go(exit.url)}>
          <ArrowLeft />
        </button>
        <div className="title-block">
          <h1 title={x.name}>{x.name}</h1>
          <small>
            {ext.toUpperCase()} · {bytes(x.size)} · Updated {day(x.updated)}
            {x.mount && ' · Mounted folder'}
          </small>
        </div>
        <div className="actions">
          {x.video && s.videos?.enabled && (
            <button className="primary" onClick={() => go('/videos/watch/' + x.video!.id)}>
              <MonitorPlay /> Open in Videos
            </button>
          )}
          <a className="button" href={url + '&save'}>
            <Download /> Download
          </a>
          {x.mount && x.level < 2 && (
            <span className="badge">
              <Lock /> Read-only
            </span>
          )}
          {(x.mount || x.level === 3) && (
            <button onClick={() => share(x)}>
              <Share2 /> Share
            </button>
          )}
        </div>
      </div>
      <div className="split">
        <div className="preview">
          {type === 'image' ? (
            <img src={url} alt={x.name} />
          ) : x.video && s.videos?.enabled && (type === 'video' || type === 'audio') ? (
            <VideoPreview id={x.video.id} src={url} audio={type === 'audio'} />
          ) : type === 'video' ? (
            <video controls src={url} />
          ) : type === 'audio' ? (
            <audio controls src={url} />
          ) : type === 'pdf' ? (
            <iframe title={x.name} src={url} />
          ) : (
            <Code filename={x.name} text={text} />
          )}
        </div>
        <aside>
          <h2>Details</h2>
          <dl className="kv">
            <dt>Size</dt>
            <dd>{bytes(x.size)}</dd>
            <dt>Modified</dt>
            <dd>{when(x.updated)}</dd>
            <dt>Version</dt>
            <dd>v{x.head}</dd>
          </dl>
          {x.tags.length > 0 && (
            <div className="chips" aria-label="Tags">
              {x.tags.map((t) => (
                <span className="chip" key={t}>
                  {t}
                </span>
              ))}
            </div>
          )}
          <h3>Version history</h3>
          <div className="revisions">
            {d?.revisions.map((v) =>
              // Mounted files: versions the host replaced before DevDrive could keep them.
              v.host && v.available === false && !v.author ? (
                <div className="revision gap" key={'gap' + v.number}>
                  <small className="muted">
                    {v.count && v.count > 1 ? v.count + ' versions changed' : 'Changed'} on the host (not
                    kept)
                  </small>
                </div>
              ) : (
                <div className="revision" key={v.number}>
                  <div className="main">
                    <strong>
                      v{v.number}
                      {v.number === d.head && <span className="badge accent">Current</span>}
                      {v.label && <span className="muted"> “{v.label}”</span>}
                    </strong>
                    <small>
                      {[
                        v.author ?? (x.mount ? 'On the host' : ''),
                        when(v.created),
                        v.available === false
                          ? v.host
                            ? 'Replaced on the host (not kept)'
                            : 'Unavailable'
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </div>
                  {v.available !== false && (
                    <a
                      className="icon-link"
                      href={media({ ...x, head: v.number }, '&save')}
                      aria-label={'Download version ' + v.number}
                      title="Download this version"
                    >
                      <Download />
                    </a>
                  )}
                  {x.mount && x.level >= 2 && v.available !== false && (
                    <button
                      className="icon-link flat"
                      aria-label={'Name version ' + v.number}
                      title="Name this version"
                      onClick={() => {
                        const value = prompt('Name this version', v.label ?? '')
                        if (value !== null)
                          void run(async () => {
                            await action('label', { id: x.id, base: v.number, value })
                            await reload()
                          })
                      }}
                    >
                      <Pencil />
                    </button>
                  )}
                  {x.level >= 2 && v.number !== d.head && v.available !== false && (
                    <button
                      className="small"
                      onClick={() =>
                        run(async () => {
                          await action('restoreVersion', { id: x.id, base: v.number, head: d.head })
                          await refresh()
                          await reload()
                        })
                      }
                    >
                      <RotateCcw /> Restore
                    </button>
                  )}
                  {d.deleteVersions && v.number !== d.head && (
                    <button
                      className="icon-link flat"
                      aria-label={'Delete version ' + v.number}
                      title="Delete this version"
                      onClick={() => {
                        if (confirm('Delete version ' + v.number + ' permanently?'))
                          void run(async () => {
                            await action('deleteVersion', { id: x.id, base: v.number })
                            await reload()
                          })
                      }}
                    >
                      <Trash2 />
                    </button>
                  )}
                </div>
              ),
            )}
          </div>
          {x.level >= 2 &&
            (progress !== undefined ? (
              <p className="upload-status" role="status">
                <LoaderCircle className="spin" /> Uploading new version · {Math.floor(progress * 100)}%
              </p>
            ) : (
              <label
                className="file-button"
                title={x.mount ? 'The current file is kept in version history' : undefined}
              >
                <Upload /> Upload new version
                <input
                  type="file"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    const input = e.target
                    if (f)
                      void run(async () => {
                        report(0)
                        try {
                          await upload(f, x.parent, report, x, s.me.id)
                          await refresh()
                          await reload()
                        } finally {
                          report(undefined)
                          input.value = ''
                        }
                      })
                  }}
                />
              </label>
            ))}
          {x.mount && x.level >= 2 && (
            <small className="muted">
              Uploading a new version keeps the current file in version history.
            </small>
          )}
          <Comments x={x} d={d} s={s} reload={reload} run={run} />
          <History id={x.id} key={x.id + ':' + x.head + ':' + (d?.comments.length ?? 0)} />
        </aside>
      </div>
      {siblings.length > 1 && (
        <div className="siblings">
          <h3>In this folder</h3>
          <div className="row scroll">
            {siblings.map((t) => {
              const Icon = icons[t.kind as keyof typeof icons] || File
              return (
                <button
                  key={t.id}
                  data-kind={t.kind}
                  aria-current={x.id === t.id ? 'page' : undefined}
                  className={x.id === t.id ? 'chosen' : ''}
                  onClick={() => go(link(t))}
                >
                  <Icon />
                  {t.name}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </main>
  )
}
