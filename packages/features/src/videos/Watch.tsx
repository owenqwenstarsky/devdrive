// Watching a video: the player, what the video is, its description, and the side panel with Up next,
// chapters, transcript and comments. A video that isn't archived yet shows why and offers to archive it.
import { useEffect, useRef, useState } from 'react'
import {
  ArchiveRestore,
  Check,
  Download,
  ExternalLink,
  FolderOpen,
  ListPlus,
  LoaderCircle,
  MonitorPlay,
  RotateCcw,
  Share2,
  ThumbsUp,
  TriangleAlert,
  Undo2,
  X,
} from 'lucide-react'
import { api } from '../../../contracts/src/client'
import {
  videoAction,
  videoAsset,
  type VideoDetail,
  type VideoSettings,
} from '../../../contracts/src/videos'
import { readStored, writeStored } from '../../../ui/src/platform'
import { Empty, Loading } from '../../../ui/src/Parts'
import { Description } from './description'
import { compact, date, eta, goneReason, phaseNames, speed } from './format'
import { Player, resumeAt, type PlayerHandle } from './Player'
import { SidePanel } from './SidePanel'
import { downloadUrl, watchPath } from './VideoCard'
import type { VideoProps } from './Videos'

const AUTOPLAY_DELAY = 5

/** What to show in place of the player when the video isn't archived where the viewer can see it. */
function Pending({ v, act }: { v: VideoDetail; act: (op: string, extra?: object) => void }) {
  const d = v.download
  return (
    <div className="player pending">
      {v.thumb && <img className="player-art" src={videoAsset(v.thumb)} alt="" />}
      <div className="pending-body">
        {v.state === 'downloading' ? (
          <>
            <p className="row">
              <LoaderCircle className="spin" /> {d?.phase ? phaseNames[d.phase] : 'Downloading'}
              {d?.progress != null && ' · ' + Math.floor(d.progress * 100) + '%'}
            </p>
            {d?.progress != null && (
              <progress value={d.progress} max={1} aria-label="Download progress">
                {Math.floor(d.progress * 100)}%
              </progress>
            )}
            <p className="muted">{[speed(d?.speed), eta(d?.eta)].filter(Boolean).join(' · ')}</p>
            <button onClick={() => act('cancel')}>
              <X /> Cancel download
            </button>
          </>
        ) : v.state === 'queued' ? (
          <>
            <p>Waiting to download. It will play here once it’s archived.</p>
            <button onClick={() => act('cancel')}>
              <X /> Cancel download
            </button>
          </>
        ) : v.state === 'failed' ? (
          <>
            <p>The download failed{v.error ? ': ' + v.error : '.'}</p>
            <button className="primary" onClick={() => act('retry')}>
              <RotateCcw /> Retry
            </button>
          </>
        ) : v.state === 'deleted' ? (
          <>
            <p>You removed this video from your archive.</p>
            <button className="primary" onClick={() => act('retry')}>
              <RotateCcw /> Archive again
            </button>
          </>
        ) : v.state === 'ignored' ? (
          <>
            <p>You chose not to archive this video.</p>
            <button onClick={() => act('ignore', { value: false })}>
              <Undo2 /> Allow archiving
            </button>
          </>
        ) : v.trashed ? (
          <>
            <p>The archived file is in trash.</p>
            <button className="primary" onClick={() => act('restore')}>
              <ArchiveRestore /> Restore from trash
            </button>
          </>
        ) : v.gone ? (
          <p>This video isn’t archived, and it’s no longer on YouTube.</p>
        ) : (
          <>
            <p>This video isn’t archived yet.</p>
            <button className="primary" onClick={() => act(v.state === 'listed' ? 'archive' : 'add')}>
              <ListPlus /> Archive it
            </button>
          </>
        )}
      </div>
    </div>
  )
}

/** Lines of description shown before Show more. */
const DESCRIPTION_LINES = 4

/** The description, collapsed to four lines with Show more when it's longer, and the tags. */
function About({ v, seek }: { v: VideoDetail; seek?: (t: number) => void }) {
  const [open, setOpen] = useState(false),
    [long, setLong] = useState(v.description.split('\n').length > DESCRIPTION_LINES)
  const body = useRef<HTMLDivElement>(null)
  // Long lines wrap, so measure: the clamped text overflows when there's more to show.
  useEffect(() => {
    const el = body.current
    if (el && el.scrollHeight > el.clientHeight + 1) setLong(true)
  }, [])
  return (
    <section className="card watch-description" aria-label="Description">
      <div
        ref={body}
        id={'description-' + v.id}
        className={'description-body' + (open ? '' : ' clamped') + (long && !open ? ' fade' : '')}
        style={{ '--lines': DESCRIPTION_LINES } as React.CSSProperties}
      >
        <Description text={v.description} seek={seek} />
      </div>
      {open && v.tags.length > 0 && (
        <ul className="chips" aria-label="Tags">
          {v.tags.slice(0, 30).map((t) => (
            <li key={t} className="chip">
              {t}
            </li>
          ))}
        </ul>
      )}
      {(long || v.tags.length > 0) && (
        <button
          className="flat small show-more"
          aria-expanded={open}
          aria-controls={'description-' + v.id}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </section>
  )
}

export function Watch(p: VideoProps & { id: string; playlist?: string }) {
  const [v, setV] = useState<VideoDetail>(),
    [missing, setMissing] = useState(false),
    [settings, setSettings] = useState<VideoSettings>(),
    [time, setTime] = useState(0),
    [theater, setTheater] = useState(() => readStored('videos.theater') === '1'),
    [countdown, setCountdown] = useState<number | null>(null)
  const player = useRef<PlayerHandle>(null)
  const load = async () => {
    try {
      setV(
        await videoAction<VideoDetail>('video', {
          id: p.id,
          ...(p.playlist && { playlist: p.playlist }),
        }),
      )
    } catch (e) {
      if ((e as { status?: number }).status === 404) setMissing(true)
      else throw e
    }
  }
  useEffect(() => {
    void p.run(async () => {
      await load()
      setSettings(await videoAction<VideoSettings>('settings'))
    })
  }, [])
  // While it's downloading, check back until it's ready.
  const waiting = v && !v.file && (v.state === 'queued' || v.state === 'downloading')
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(
      () => document.visibilityState === 'visible' && void load().catch(() => {}),
      3000,
    )
    return () => clearInterval(timer)
  }, [waiting])
  useEffect(() => {
    if (v) document.title = v.title
  }, [v?.title])
  const next = v?.upNext[0]
  // Autoplay: count down, then go to the next video, unless cancelled.
  useEffect(() => {
    if (countdown == null || !next) return
    if (countdown <= 0) return p.go(watchPath(next.id, v?.playlist?.id))
    const timer = setTimeout(() => setCountdown(countdown - 1), 1000)
    return () => clearTimeout(timer)
  }, [countdown])
  if (missing)
    return (
      <Empty icon={MonitorPlay} title="This video isn’t available">
        <p>It isn’t archived where you can see it.</p>
        <button onClick={() => p.go('/videos')}>Back to Videos</button>
      </Empty>
    )
  if (!v) return <Loading />
  const act = (op: string, extra: object = {}) =>
    void p.run(async () => {
      if (op === 'add') await videoAction('add', { link: v.url })
      else await videoAction(op, { ids: [v.id], ...extra })
      await load()
    })
  const item = v.file ? p.s.items.find((x) => x.id === v.file!.item) : undefined
  const watched = !!v.progress?.watched
  const short = v.kind === 'short'
  const save = (position: number, length: number) =>
    void videoAction('progress', { id: v.id, position, duration: length }).catch(() => {})
  const goNext = next ? () => p.go(watchPath(next.id, v.playlist?.id)) : undefined
  return (
    <div className={'watch' + (theater && !short ? ' theater' : '') + (short ? ' short' : '')}>
      <div className="watch-main">
        {v.gone && (
          <p className="banner warn" role="note">
            <TriangleAlert /> No longer on YouTube{v.gone.since ? ' since ' + date(v.gone.since) : ''}.{' '}
            {goneReason(v.gone.availability)} {v.file ? 'Your archived copy is safe.' : ''}
          </p>
        )}
        {v.file ? (
          <div className="player-wrap">
            <Player
              ref={player}
              src={api('download/' + v.file.item + '?v=' + v.file.head)}
              poster={v.thumb ? videoAsset(v.thumb) : undefined}
              title={v.title}
              channel={v.channelName}
              audio={v.audio}
              short={short}
              chapters={v.chapters}
              sponsor={v.sponsor}
              sponsorMode={settings?.sponsor ?? 'mark'}
              subtitles={v.subtitles}
              start={resumeAt(v.progress?.position, v.duration)}
              onProgress={save}
              onTime={(t) => setTime(t)}
              onEnded={() => {
                if (settings?.autoplay && next) setCountdown(AUTOPLAY_DELAY)
              }}
              onNext={goNext}
              theater={theater}
              onTheater={() => {
                writeStored('videos.theater', theater ? '0' : '1')
                setTheater(!theater)
              }}
              notify={p.notify}
              globalKeys
            />
            {countdown != null && next && (
              <div className="up-next-overlay" role="status">
                <p>
                  Up next in {countdown}: <strong>{next.title}</strong>
                </p>
                <div className="row">
                  <button className="primary" onClick={goNext}>
                    Play now
                  </button>
                  <button onClick={() => setCountdown(null)}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <Pending v={v} act={act} />
        )}
        <h1 className="watch-title">{v.title}</h1>
        <div className="watch-meta row wrap">
          {v.channelInfo ? (
            <button
              className="flat channel-chip small"
              onClick={() => p.go('/videos/channel/' + v.channelInfo!.id)}
            >
              {v.channelInfo.avatar ? (
                <img src={videoAsset(v.channelInfo.avatar)} alt="" />
              ) : (
                <span className="avatar-blank">{v.channelInfo.title.slice(0, 1)}</span>
              )}
              <span className="channel-name">{v.channelInfo.title}</span>
            </button>
          ) : (
            v.channelName && <span>{v.channelName}</span>
          )}
          <span className="muted">
            {[
              v.published ? (v.approximate ? 'About ' : '') + date(v.published) : '',
              v.views != null ? compact(v.views) + ' views' : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {v.likes != null && (
            <span className="muted">
              <ThumbsUp aria-hidden /> {compact(v.likes)}
              <span className="sr-only"> likes</span>
            </span>
          )}
          <div className="actions end">
            {v.file && (
              <button onClick={() => act('watched', { value: !watched })} aria-pressed={watched}>
                {watched ? <Undo2 /> : <Check />} {watched ? 'Watched' : 'Mark as watched'}
              </button>
            )}
            {v.file && (
              <a className="button" href={downloadUrl(v.file.item)}>
                <Download /> Download
              </a>
            )}
            {v.file && (
              <button onClick={() => p.go('/preview/' + v.file!.item)}>
                <FolderOpen /> Open in Drive
              </button>
            )}
            {item && (
              <button onClick={() => p.share(item)}>
                <Share2 /> Share
              </button>
            )}
            <a className="button" href={v.url} target="_blank" rel="noreferrer noopener">
              <ExternalLink /> Open on YouTube
            </a>
          </div>
        </div>
        {(v.description || v.tags.length > 0) && (
          <About key={v.id} v={v} seek={v.file ? (t) => player.current?.seek(t) : undefined} />
        )}
      </div>
      <SidePanel
        v={v}
        time={time}
        seek={(t) => player.current?.seek(t)}
        go={p.go}
        autoplay={!!settings?.autoplay}
        setAutoplay={(on) =>
          void p.run(async () =>
            setSettings(await videoAction<VideoSettings>('saveSettings', { autoplay: on })),
          )
        }
      />
    </div>
  )
}
