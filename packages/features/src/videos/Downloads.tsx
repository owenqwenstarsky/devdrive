// The download queue: what's downloading now, what's waiting, what failed and what finished lately.
// Refreshes every two seconds while open and visible.
import { useEffect, useRef, useState } from 'react'
import { ArrowUpToLine, Pause, Play, RotateCcw, TriangleAlert, X } from 'lucide-react'
import { bytes } from '../../../contracts/src/client'
import { videoAction, type DownloadRow, type Downloads } from '../../../contracts/src/videos'
import { Empty, Loading } from '../../../ui/src/Parts'
import { messages, type Reason } from '../../../youtube/src/errors'
import { ago, eta, phaseNames, plural, speed } from './format'
import { statusText, type VideoProps } from './Videos'
import { Thumb, watchPath } from './VideoCard'

const POLL = 2000
function Row({
  r,
  p,
  act,
  first,
}: {
  r: DownloadRow
  p: VideoProps
  act: (op: string, r: DownloadRow, extra?: object) => void
  first?: boolean
}) {
  const d = r.download
  const pct = d?.progress != null ? Math.floor(d.progress * 100) : null
  return (
    <li className="download-row">
      <button
        className="flat download-thumb"
        onClick={() => p.go(watchPath(r.video.id))}
        aria-label={'Open ' + r.video.title}
      >
        <Thumb v={r.video} wide />
      </button>
      <div className="download-text">
        <button className="flat video-title" onClick={() => p.go(watchPath(r.video.id))}>
          {r.video.title}
        </button>
        <small className="muted">
          {[r.video.channelName, r.source ? 'from ' + r.source : ''].filter(Boolean).join(' · ')}
        </small>
        {r.state === 'downloading' && (
          <>
            <small>
              {d?.phase ? phaseNames[d.phase] : 'Starting'}
              {pct != null && ' · ' + pct + '%'}
              {[speed(d?.speed), eta(d?.eta)].filter(Boolean).map((t) => ' · ' + t)}
            </small>
            <progress
              value={d?.progress ?? undefined}
              max={1}
              aria-label={'Download progress for ' + r.video.title}
            />
          </>
        )}
        {r.state === 'queued' && (
          <small className="muted">
            {r.attempts > 0
              ? 'Retrying after ' + plural(r.attempts, 'attempt')
              : 'Queued ' + ago(r.queued)}
          </small>
        )}
        {r.state === 'failed' && (
          <small className="video-error">
            {r.error || (r.reason && messages[r.reason as Reason]) || messages.unknown}
            {r.finished && ' · ' + ago(r.finished)}
          </small>
        )}
        {r.state === 'done' && (
          <small className="muted">
            {[r.bytes != null ? bytes(r.bytes) : '', r.finished ? 'archived ' + ago(r.finished) : '']
              .filter(Boolean)
              .join(' · ')}
          </small>
        )}
      </div>
      <div className="actions">
        {r.state === 'queued' && !first && (
          <button className="small" onClick={() => act('prioritize', r)}>
            <ArrowUpToLine /> Move to top
          </button>
        )}
        {(r.state === 'queued' || r.state === 'downloading') && (
          <button
            className="small"
            onClick={() => act('cancel', r)}
            aria-label={'Cancel ' + r.video.title}
          >
            <X /> Cancel
          </button>
        )}
        {r.state === 'failed' && (
          <>
            <button className="small" onClick={() => act('retry', r)}>
              <RotateCcw /> Retry
            </button>
            <button className="small flat" onClick={() => act('ignore', r, { value: true })}>
              Don’t archive
            </button>
          </>
        )}
      </div>
    </li>
  )
}

export function DownloadsView(p: VideoProps) {
  const [data, setData] = useState<Downloads>()
  const live = useRef(true)
  const load = async () => {
    const x = await videoAction<Downloads>('downloads')
    if (live.current) setData(x)
  }
  useEffect(() => {
    live.current = true
    void p.run(load)
    const timer = setInterval(
      () => document.visibilityState === 'visible' && void load().catch(() => {}),
      POLL,
    )
    return () => {
      live.current = false
      clearInterval(timer)
    }
  }, [])
  if (!data) return <Loading />
  const act = (op: string, r: DownloadRow, extra: object = {}) =>
    void p.run(async () => {
      await videoAction(op, op === 'prioritize' ? { id: r.video.id } : { ids: [r.video.id], ...extra })
      await load()
    })
  const status = data.status
  const empty = !data.active.length && !data.queued.length && !data.failed.length && !data.done.length
  const text = statusText(status)
  return (
    <div className="downloads">
      <div className="page-head">
        <div>
          <h1>Downloads</h1>
          {text && <p className="lede">{text}</p>}
        </div>
        <div className="actions">
          <button
            onClick={() =>
              void p.run(async () => {
                await videoAction('pauseMine', { paused: !status.paused })
                await load()
              })
            }
          >
            {status.paused ? <Play /> : <Pause />}{' '}
            {status.paused ? 'Resume my downloads' : 'Pause my downloads'}
          </button>
        </div>
      </div>
      {status.server.paused && (
        <p className="banner warn" role="note">
          <TriangleAlert /> {statusText({ ...status, paused: false })}
          {status.server.until &&
            ' until ' +
              new Date(status.server.until).toLocaleTimeString(undefined, { timeStyle: 'short' })}
          . Downloads continue on their own afterwards.
        </p>
      )}
      {empty ? (
        <Empty icon={ArrowUpToLine} title="Nothing downloading">
          <p>
            Videos you archive, and new uploads from channels you follow, appear here while they
            download.
          </p>
        </Empty>
      ) : (
        <>
          {[
            ['Downloading', data.active],
            ['Queued', data.queued],
            ['Failed', data.failed],
            ['Recently archived', data.done],
          ].map(
            ([title, rows]) =>
              (rows as DownloadRow[]).length > 0 && (
                <section key={title as string} aria-label={title as string}>
                  <h2>
                    {title as string} <span className="count">{(rows as DownloadRow[]).length}</span>
                  </h2>
                  {title === 'Failed' && (rows as DownloadRow[]).length > 1 && (
                    <div className="row">
                      <button
                        className="small"
                        onClick={() =>
                          void p.run(async () => {
                            await videoAction('retry', {
                              ids: data.failed.map((r) => r.video.id).slice(0, 500),
                            })
                            await load()
                          })
                        }
                      >
                        <RotateCcw /> Retry all
                      </button>
                    </div>
                  )}
                  <ul className="rows downloads-list">
                    {(rows as DownloadRow[]).map((r, i) => (
                      <Row key={r.copy} r={r} p={p} act={act} first={i === 0} />
                    ))}
                  </ul>
                </section>
              ),
          )}
        </>
      )}
    </div>
  )
}
