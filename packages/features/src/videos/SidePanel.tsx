// The panel beside the player: Up next, Chapters, the Transcript (searchable, follows playback and
// seeks on click) and the saved top Comments.
import { useEffect, useMemo, useRef, useState } from 'react'
import { MessageSquare, ThumbsUp } from 'lucide-react'
import { request } from '../../../contracts/src/client'
import { videoAsset, type SavedComment, type VideoDetail } from '../../../contracts/src/videos'
import { parseVtt, plain, type Cue } from '../../../youtube/src/vtt'
import { Loading } from '../../../ui/src/Parts'
import { Description } from './description'
import { ago, compact, duration, plural } from './format'
import { Thumb, watchPath } from './VideoCard'

type Tab = 'next' | 'chapters' | 'transcript' | 'comments'

/** Fetches and parses a stored WebVTT file into cues with plain text. */
export async function loadTranscript(asset: string): Promise<Cue[]> {
  const res = await fetch(videoAsset(asset), { headers: { 'x-devdrive': '1' } })
  if (!res.ok) throw new Error('Couldn’t load the transcript')
  return parseVtt(await res.text())
    .map((c) => ({ ...c, text: plain(c.text) }))
    .filter((c) => c.text)
}
/** The index of the cue playing at `t`, or the last one before it. */
export function cueAt(cues: Cue[], t: number) {
  let lo = 0,
    hi = cues.length - 1,
    found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (cues[mid].start <= t) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found
}

function Transcript({ asset, time, seek }: { asset: string; time: number; seek: (t: number) => void }) {
  const [cues, setCues] = useState<Cue[]>(),
    [error, setError] = useState(''),
    [q, setQ] = useState(''),
    [follow, setFollow] = useState(true)
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    let live = true
    setCues(undefined)
    loadTranscript(asset).then(
      (c) => live && setCues(c),
      (e: Error) => live && setError(e.message),
    )
    return () => {
      live = false
    }
  }, [asset])
  const shown = useMemo(() => {
    if (!cues) return []
    const needle = q.trim().toLowerCase()
    return cues
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => !needle || c.text.toLowerCase().includes(needle))
  }, [cues, q])
  const now = cues ? cueAt(cues, time) : -1
  useEffect(() => {
    if (!follow || q || now < 0) return
    const el = list.current?.querySelector<HTMLElement>('[data-cue="' + now + '"]')
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [now, follow, q])
  if (error) return <p className="muted">{error}</p>
  if (!cues) return <Loading />
  return (
    <div className="transcript">
      <div className="row">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search the transcript"
          aria-label="Search the transcript"
        />
        <label className="row nowrap">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow
        </label>
      </div>
      {q && <p className="muted">{plural(shown.length, 'match', 'matches')}</p>}
      <ol ref={list} className="cues">
        {shown.map(({ c, i }) => (
          <li
            key={i}
            data-cue={i}
            className={i === now ? 'current' : ''}
            aria-current={i === now ? 'true' : undefined}
          >
            <button className="flat" onClick={() => seek(c.start)}>
              <span className="cue-time">{duration(c.start)}</span>
              <span>{c.text}</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  )
}

function Comments({ asset }: { asset: string }) {
  const [list, setList] = useState<SavedComment[]>(),
    [error, setError] = useState('')
  useEffect(() => {
    let live = true
    request<SavedComment[]>('video-assets/' + asset).then(
      (c) => live && setList(Array.isArray(c) ? c : []),
      (e: Error) => live && setError(e.message),
    )
    return () => {
      live = false
    }
  }, [asset])
  if (error) return <p className="muted">{error}</p>
  if (!list) return <Loading />
  if (!list.length) return <p className="muted">No comments were saved.</p>
  return (
    <ol className="comments">
      {list.map((c, i) => (
        <li key={i}>
          <div className="row">
            <strong>{c.author}</strong>
            {c.time && <span className="muted">{ago(c.time)}</span>}
          </div>
          <Description text={c.text} />
          <div className="row muted small">
            {c.likes != null && (
              <span>
                <ThumbsUp aria-hidden /> {compact(c.likes)}
                <span className="sr-only"> likes</span>
              </span>
            )}
            {!!c.replies && (
              <span>
                <MessageSquare aria-hidden /> {plural(c.replies, 'reply', 'replies')}
              </span>
            )}
          </div>
        </li>
      ))}
    </ol>
  )
}

export function SidePanel({
  v,
  time,
  seek,
  go,
  autoplay,
  setAutoplay,
}: {
  v: VideoDetail
  time: number
  seek: (t: number) => void
  go: (url: string) => void
  autoplay: boolean
  setAutoplay: (on: boolean) => void
}) {
  const transcript = v.subtitles.find((t) => !t.auto) ?? v.subtitles[0]
  const tabs: [Tab, string][] = [['next', v.playlist ? 'Playlist' : 'Up next']]
  if (v.chapters.length) tabs.push(['chapters', 'Chapters'])
  if (transcript) tabs.push(['transcript', 'Transcript'])
  if (v.comments) tabs.push(['comments', 'Comments'])
  const [tab, setTab] = useState<Tab>('next')
  const current = tabs.some(([t]) => t === tab) ? tab : 'next'
  const chapter = v.chapters.length ? [...v.chapters].reverse().find((c) => time >= c.start) : undefined
  return (
    <aside className="side-panel" aria-label="More about this video">
      <div className="segmented" role="tablist">
        {tabs.map(([t, label]) => (
          <button
            key={t}
            role="tab"
            aria-selected={current === t}
            aria-pressed={current === t}
            onClick={() => setTab(t)}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="side-body">
        {current === 'next' && (
          <>
            {v.playlist && (
              <p className="muted">
                <button
                  className="flat channel-link"
                  onClick={() => go('/videos/playlist/' + v.playlist!.id)}
                >
                  {v.playlist.title}
                </button>{' '}
                · {v.playlist.position} of {v.playlist.count}
              </p>
            )}
            <label className="row">
              <input
                type="checkbox"
                checked={autoplay}
                onChange={(e) => setAutoplay(e.target.checked)}
              />{' '}
              Play the next video automatically
            </label>
            {v.upNext.length ? (
              <ol className="up-next">
                {v.upNext.map((n) => (
                  <li key={n.id}>
                    <button
                      className="flat up-next-item"
                      onClick={() => go(watchPath(n.id, v.playlist?.id))}
                    >
                      <Thumb v={n} wide />
                      <span>
                        <span className="title">{n.title}</span>
                        <span className="muted">{n.channelName}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="muted">Nothing else to play here.</p>
            )}
          </>
        )}
        {current === 'chapters' && (
          <ol className="chapters">
            {v.chapters.map((c) => (
              <li
                key={c.start}
                className={c === chapter ? 'current' : ''}
                aria-current={c === chapter ? 'true' : undefined}
              >
                <button className="flat" onClick={() => seek(c.start)}>
                  <span className="cue-time">{duration(c.start)}</span>
                  <span>{c.title}</span>
                </button>
              </li>
            ))}
          </ol>
        )}
        {current === 'transcript' && transcript && (
          <Transcript asset={transcript.asset} time={time} seek={seek} />
        )}
        {current === 'comments' && v.comments && <Comments asset={v.comments} />}
      </div>
    </aside>
  )
}
