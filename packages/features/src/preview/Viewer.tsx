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
} from 'lucide-react'
import { Code } from '../../../ui/src/Code'
import { day, when } from '../../../ui/src/Parts'
import { useEffect, useState } from 'react'
import type { Open } from '../App'
import { action, bytes, media, detail, upload, type Detail } from '../../../contracts/src/client'
import { link } from '../drive/model'
import { Comments, History } from './Discussion'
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
      : /^(mp3|wav)$/.test(ext)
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
          <h3>{x.mount ? 'Current version' : 'Version history'}</h3>
          <div className="revisions">
            {d?.revisions.map((v) => (
              <div className="revision" key={v.number}>
                <div className="main">
                  <strong>
                    v{v.number}
                    {v.number === x.head && <span className="badge accent">Current</span>}
                  </strong>
                  <small>{when(v.created)}</small>
                </div>
                <a
                  className="icon-link"
                  href={media({ ...x, head: v.number }, '&save')}
                  aria-label={'Download version ' + v.number}
                  title="Download this version"
                >
                  <Download />
                </a>
                {x.level >= 2 && v.number !== x.head && (
                  <button
                    className="small"
                    onClick={() =>
                      run(async () => {
                        await action('restoreVersion', { id: x.id, base: v.number, head: x.head })
                        await refresh()
                      })
                    }
                  >
                    <RotateCcw /> Restore
                  </button>
                )}
              </div>
            ))}
          </div>
          {x.level >= 2 &&
            (progress !== undefined ? (
              <p className="upload-status" role="status">
                <LoaderCircle className="spin" /> Uploading new version · {Math.floor(progress * 100)}%
              </p>
            ) : (
              <label
                className="file-button"
                title={x.mount ? 'The current file moves to trash' : undefined}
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
            <small className="muted">Uploading a new version moves the current file to trash.</small>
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
