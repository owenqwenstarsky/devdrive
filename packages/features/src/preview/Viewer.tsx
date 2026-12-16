import { ArrowLeft, Download, Share2 } from 'lucide-react'
import { Code } from '../../../ui/src/Code'
import { useEffect, useState } from 'react'
import type { Open } from '../App'
import { action, bytes, media, detail, upload, type Detail } from '../../../contracts/src/client'
import { link } from '../drive/model'
export function Viewer({ x, s, go, refresh, run, share }: Open) {
  const [d, set] = useState<Detail>(),
    [text, show] = useState('')
  const url = media(x),
    ext = x.name.split('.').pop()!.toLowerCase()
  const type = /^(png|jpg|jpeg|gif|webp)$/.test(ext)
    ? 'image'
    : /^(mp4|webm)$/.test(ext)
      ? 'video'
      : /^(mp3|wav)$/.test(ext)
        ? 'audio'
        : ext
  useEffect(() => {
    void run(async () => {
      set(await detail(x.id))
      if (type === 'zip') show(((await (await fetch(url + '&archive')).json()) as string[]).join('\n'))
      else if (!['image', 'video', 'audio', 'pdf'].includes(type)) {
        const r = await fetch(url, { headers: { Range: 'bytes=0-262143' } })
        const body = await r.text()
        show(body.includes('\0') ? 'Binary file · Download to view' : body)
      }
    })
  }, [url])
  return (
    <main className="viewer">
      <div className="row wrap">
        <button aria-label="Back to folder" onClick={() => go('/files/' + (x.parent || ''))}>
          <ArrowLeft />
        </button>
        <h2>{x.name}</h2>
        <a className="end" href={url + '&save'}>
          <Download /> Download
        </a>
        {x.level === 3 && (
          <button onClick={() => share(x)}>
            <Share2 /> Share
          </button>
        )}
      </div>
      <hr />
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
          <p>{bytes(x.size)}</p>
          <small>{x.tags.join(' · ')}</small>
          <hr />
          <h3>Version history</h3>
          {d?.revisions.map((v) => (
            <div className="revision" key={v.number}>
              <a href={media({ ...x, head: v.number }, '&save')}>
                v{v.number} · {new Date(v.created).toLocaleString()}
              </a>
              {x.level >= 2 && v.number !== x.head && (
                <button
                  onClick={() =>
                    run(async () => {
                      await action('restoreVersion', { id: x.id, base: v.number })
                      await refresh()
                    })
                  }
                >
                  Restore
                </button>
              )}
            </div>
          ))}
          {x.level >= 2 && (
            <label>
              Upload revision
              <input
                type="file"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f)
                    void run(async () => {
                      await upload(f, x.parent, () => {}, x, s.me.id)
                      await refresh()
                    })
                }}
              />
            </label>
          )}
        </aside>
      </div>
      <hr />
      <div className="row scroll">
        {s.items
          .filter((t) => t.parent === x.parent && !t.trashed)
          .map((t) => (
            <button key={t.id} className={x.id === t.id ? 'chosen' : ''} onClick={() => go(link(t))}>
              {t.name}
            </button>
          ))}
      </div>
    </main>
  )
}
