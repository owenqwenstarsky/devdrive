// The video player: a native <video> (or <audio>) with DevDrive's own controls. A seek bar with
// chapters, what's buffered and SponsorBlock segments; volume, speed, captions, theater mode,
// picture-in-picture and full screen; keyboard shortcuts; resume and progress saving; and the Media
// Session, so system media keys and Now Playing work.
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import {
  Captions,
  CaptionsOff,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RectangleHorizontal,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react'
import {
  videoAsset,
  type Chapter,
  type SponsorMode,
  type SponsorSegment,
  type SubtitleTrack,
} from '../../../contracts/src/videos'
import { duration as clock, spokenDuration } from './format'

export type PlayerHandle = { seek: (seconds: number) => void; time: () => number }
export type PlayerProps = {
  src: string
  poster?: string
  title: string
  channel: string
  audio?: boolean
  short?: boolean
  chapters: Chapter[]
  sponsor: SponsorSegment[]
  sponsorMode: SponsorMode
  subtitles: SubtitleTrack[]
  /** Where to start, in seconds. */
  start?: number
  /** Called every 10 seconds while playing, on pause and when leaving, with position and length. */
  onProgress?: (position: number, duration: number) => void
  onTime?: (seconds: number) => void
  onEnded?: () => void
  /** Plays the next video (Shift+N, the media keys and the Next button). */
  onNext?: () => void
  theater?: boolean
  onTheater?: () => void
  /** Shows a message, such as "Skipped sponsor", with an optional action. */
  notify?: (text: string, action?: { label: string; run: () => void }) => void
  /** Keyboard shortcuts work anywhere on the page, not only with the player focused. */
  globalKeys?: boolean
}
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]
const SAVE_EVERY = 10000
const FRAME = 1 / 30
const sponsorNames: Record<string, string> = {
  sponsor: 'sponsor',
  selfpromo: 'self-promotion',
  interaction: 'reminder to subscribe',
  intro: 'intro',
  outro: 'credits',
  preview: 'preview',
  music_offtopic: 'non-music section',
  filler: 'filler',
}
export const chapterAt = (chapters: Chapter[], t: number) =>
  [...chapters].reverse().find((c) => t >= c.start) ?? null
/** Where playback should start: the saved position, unless it was within 10 seconds of the end. */
export const resumeAt = (position: number | undefined, length: number | null | undefined) =>
  !position || (length && position > length - 10) ? 0 : position
const typing = (e: KeyboardEvent) =>
  !!(e.target as HTMLElement | null)?.closest?.(
    'input:not([type=range]), textarea, select, [contenteditable=""], [contenteditable="true"]',
  )

export const Player = forwardRef<PlayerHandle, PlayerProps>(function Player(props, ref) {
  const { src, poster, title, channel, audio, short, chapters, sponsor, sponsorMode, subtitles } = props
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props
  const [playing, setPlaying] = useState(false),
    [time, setTime] = useState(0),
    [length, setLength] = useState(0),
    [buffered, setBuffered] = useState(0),
    [volume, setVolume] = useState(1),
    [muted, setMuted] = useState(false),
    [rate, setRate] = useState(1),
    [caption, setCaption] = useState(''),
    [full, setFull] = useState(false),
    [hover, setHover] = useState<number | null>(null),
    [idle, setIdle] = useState(false)
  // Segments already skipped this play, so Undo doesn't skip them again straight away.
  const skipped = useRef(new Set<number>())
  const lastSave = useRef(0)
  useImperativeHandle(ref, () => ({
    seek: (t) => {
      const m = media.current
      if (!m) return
      m.currentTime = Math.max(0, t)
      void m.play().catch(() => {})
    },
    time: () => media.current?.currentTime ?? 0,
  }))
  const save = (m = media.current) => {
    if (!m || !Number.isFinite(m.duration) || !m.duration) return
    lastSave.current = Date.now()
    latest.current.onProgress?.(m.currentTime, m.duration)
  }
  // Start where the person stopped.
  useEffect(() => {
    const m = media.current
    if (!m) return
    const start = () => {
      if (props.start) m.currentTime = props.start
    }
    if (m.readyState >= 1) start()
    else m.addEventListener('loadedmetadata', start, { once: true })
    return () => m.removeEventListener('loadedmetadata', start)
  }, [src])
  // Save when leaving the page or the video. The element is kept here because React clears the ref
  // before this cleanup runs on unmount.
  useEffect(() => {
    const m = media.current
    const leave = () => save(m)
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      save(m)
    }
  }, [src])
  // Media Session: title, channel, artwork and the system's media keys.
  useEffect(() => {
    const ms = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined
    if (!ms || typeof MediaMetadata === 'undefined') return
    ms.metadata = new MediaMetadata({
      title,
      artist: channel,
      artwork: poster ? [{ src: poster, sizes: '1280x720', type: 'image/jpeg' }] : [],
    })
    const m = () => media.current
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', () => void m()?.play()],
      ['pause', () => m()?.pause()],
      ['seekbackward', (d) => m() && (m()!.currentTime -= d.seekOffset ?? 10)],
      ['seekforward', (d) => m() && (m()!.currentTime += d.seekOffset ?? 10)],
      ['seekto', (d) => m() && d.seekTime != null && (m()!.currentTime = d.seekTime)],
      ['nexttrack', () => latest.current.onNext?.()],
    ]
    for (const [action, handler] of handlers)
      try {
        ms.setActionHandler(action, handler)
      } catch {
        // Not every browser supports every action.
      }
    return () => {
      for (const [action] of handlers)
        try {
          ms.setActionHandler(action, null)
        } catch {
          // As above.
        }
    }
  }, [src, title, channel, poster])
  useEffect(() => {
    const change = () => setFull(document.fullscreenElement === box.current)
    document.addEventListener('fullscreenchange', change)
    return () => document.removeEventListener('fullscreenchange', change)
  }, [])
  // Controls fade while playing without the pointer moving.
  useEffect(() => {
    if (!playing) return setIdle(false)
    const timer = setTimeout(() => setIdle(true), 2500)
    return () => clearTimeout(timer)
  }, [playing, time === 0, hover])
  // Captions: show the chosen track, hide the rest.
  useEffect(() => {
    const m = media.current
    if (!m) return
    for (const t of Array.from(m.textTracks))
      t.mode =
        t.language + (t.label.endsWith('(auto)') ? ':auto' : '') === caption ? 'showing' : 'disabled'
  }, [caption, subtitles.length])
  const seekBy = (d: number) => {
    const m = media.current
    if (m) m.currentTime = Math.min(Math.max(0, m.currentTime + d), m.duration || Infinity)
  }
  const toggle = () => {
    const m = media.current
    if (!m) return
    if (m.paused) void m.play().catch(() => {})
    else m.pause()
  }
  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    else void box.current?.requestFullscreen?.().catch(() => {})
  }
  const pip = () => {
    const m = media.current as HTMLVideoElement | null
    if (!m || audio) return
    if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {})
    else void m.requestPictureInPicture?.().catch(() => {})
  }
  const setSpeed = (r: number) => {
    setRate(r)
    if (media.current) media.current.playbackRate = r
  }
  const trackKey = (t: SubtitleTrack) => t.lang + (t.auto ? ':auto' : '')
  const cycleCaptions = () => {
    const keys = ['', ...subtitles.map(trackKey)]
    setCaption(keys[(keys.indexOf(caption) + 1) % keys.length])
  }
  // Keyboard shortcuts.
  useEffect(() => {
    const target: HTMLElement | Window | null = props.globalKeys ? window : box.current
    if (!target) return
    const key = (ev: Event) => {
      const e = ev as KeyboardEvent
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e) || document.querySelector('dialog[open]'))
        return
      const m = media.current
      if (!m) return
      const k = e.key
      const handled = (() => {
        if (k === ' ' || k === 'k') return (toggle(), true)
        if (k === 'j') return (seekBy(-10), true)
        if (k === 'l') return (seekBy(10), true)
        if (k === 'ArrowLeft') return (seekBy(-5), true)
        if (k === 'ArrowRight') return (seekBy(5), true)
        if (k === 'ArrowUp' || k === 'ArrowDown') {
          m.volume = Math.min(1, Math.max(0, m.volume + (k === 'ArrowUp' ? 0.05 : -0.05)))
          m.muted = false
          return true
        }
        if (k === 'm') return ((m.muted = !m.muted), true)
        if (k === 'f') return (fullscreen(), true)
        if (k === 't') return (latest.current.onTheater?.(), true)
        if (k === 'c') return (cycleCaptions(), true)
        if (k === 'i') return (pip(), true)
        if (k === '>' || k === '<') {
          const i = SPEEDS.indexOf(m.playbackRate)
          const next =
            SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, (i < 0 ? 3 : i) + (k === '>' ? 1 : -1)))]
          setSpeed(next)
          return true
        }
        if (/^[0-9]$/.test(k) && m.duration)
          return ((m.currentTime = (m.duration * Number(k)) / 10), true)
        if ((k === ',' || k === '.') && m.paused) return (seekBy(k === '.' ? FRAME : -FRAME), true)
        if (k === 'N' && e.shiftKey) return (latest.current.onNext?.(), true)
        return false
      })()
      if (handled) e.preventDefault()
    }
    target.addEventListener('keydown', key)
    return () => target.removeEventListener('keydown', key)
  }, [props.globalKeys, caption, subtitles.length])
  function onTime() {
    const m = media.current!
    const t = m.currentTime
    setTime(t)
    latest.current.onTime?.(t)
    if (m.buffered.length) setBuffered(m.buffered.end(m.buffered.length - 1))
    if (!m.paused && Date.now() - lastSave.current >= SAVE_EVERY) save()
    // SponsorBlock: skip segments the person chose to skip, once each.
    if (sponsorMode !== 'skip' || m.paused) return
    const i = sponsor.findIndex((s) => t >= s.start && t < s.end - 0.5)
    if (i < 0 || skipped.current.has(i)) return
    skipped.current.add(i)
    const from = t
    m.currentTime = sponsor[i].end
    latest.current.notify?.('Skipped ' + (sponsorNames[sponsor[i].category] ?? 'segment'), {
      label: 'Undo',
      run: () => {
        if (media.current) media.current.currentTime = from
      },
    })
  }
  const at = (fraction: number) => fraction * (length || 0)
  const chapter = chapterAt(chapters, time)
  const hoverChapter = hover == null ? null : chapterAt(chapters, at(hover))
  const VolumeIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2
  const Media = audio ? 'audio' : 'video'
  return (
    <div
      ref={box}
      className={
        'player' +
        (short ? ' short' : '') +
        (audio ? ' audio' : '') +
        (idle ? ' idle' : '') +
        (full ? ' full' : '')
      }
      tabIndex={-1}
      onMouseMove={() => setIdle(false)}
    >
      {audio && poster && <img className="player-art" src={poster} alt="" />}
      <Media
        ref={media}
        src={src}
        poster={audio ? undefined : poster}
        preload="metadata"
        playsInline
        crossOrigin="use-credentials"
        onClick={toggle}
        onDoubleClick={fullscreen}
        onPlay={() => setPlaying(true)}
        onPause={() => {
          setPlaying(false)
          save()
        }}
        onEnded={() => {
          save()
          latest.current.onEnded?.()
        }}
        onTimeUpdate={onTime}
        onProgress={() => {
          const m = media.current
          if (m?.buffered.length) setBuffered(m.buffered.end(m.buffered.length - 1))
        }}
        onLoadedMetadata={() => setLength(media.current?.duration || 0)}
        onDurationChange={() => setLength(media.current?.duration || 0)}
        onVolumeChange={() => {
          setVolume(media.current?.volume ?? 1)
          setMuted(!!media.current?.muted)
        }}
        onRateChange={() => setRate(media.current?.playbackRate ?? 1)}
      >
        {subtitles.map((t) => (
          <track
            key={trackKey(t)}
            kind="subtitles"
            srcLang={t.lang}
            label={t.name + (t.auto ? ' (auto)' : '')}
            src={videoAsset(t.asset)}
          />
        ))}
      </Media>
      <div className="player-controls">
        <div
          className="seek"
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setHover(Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width || 1))))
          }}
          onMouseLeave={() => setHover(null)}
        >
          <div className="seek-track" aria-hidden>
            {length > 0 && (
              <span className="seek-buffered" style={{ width: (buffered / length) * 100 + '%' }} />
            )}
            {length > 0 && (
              <span className="seek-played" style={{ width: (time / length) * 100 + '%' }} />
            )}
            {length > 0 &&
              chapters
                .slice(1)
                .map((c) => (
                  <span
                    key={c.start}
                    className="seek-chapter"
                    style={{ left: (c.start / length) * 100 + '%' }}
                  />
                ))}
            {length > 0 &&
              sponsorMode !== 'off' &&
              sponsor.map((s) => (
                <span
                  key={s.start}
                  className={'seek-sponsor ' + s.category}
                  style={{
                    left: (s.start / length) * 100 + '%',
                    width: ((s.end - s.start) / length) * 100 + '%',
                  }}
                />
              ))}
          </div>
          <input
            type="range"
            min={0}
            max={length || 0}
            step="any"
            value={Math.min(time, length || 0)}
            aria-label="Seek"
            aria-valuetext={
              clock(time) + ' of ' + clock(length) + (chapter ? ', chapter: ' + chapter.title : '')
            }
            onChange={(e) => {
              const m = media.current
              if (m) m.currentTime = Number(e.target.value)
            }}
          />
          {hover != null && length > 0 && (
            <span className="seek-hover" style={{ left: hover * 100 + '%' }} aria-hidden>
              {hoverChapter && <span>{hoverChapter.title}</span>}
              {clock(at(hover))}
            </span>
          )}
        </div>
        <div className="player-bar">
          <button
            className="flat icon"
            onClick={toggle}
            aria-label={playing ? 'Pause (k)' : 'Play (k)'}
            title={playing ? 'Pause (k)' : 'Play (k)'}
          >
            {playing ? <Pause /> : <Play />}
          </button>
          {props.onNext && (
            <button
              className="flat icon"
              onClick={props.onNext}
              aria-label="Next video (Shift+N)"
              title="Next (Shift+N)"
            >
              <SkipForward />
            </button>
          )}
          <span className="volume">
            <button
              className="flat icon"
              onClick={() => media.current && (media.current.muted = !media.current.muted)}
              aria-label={muted ? 'Unmute (m)' : 'Mute (m)'}
              title={muted ? 'Unmute (m)' : 'Mute (m)'}
            >
              <VolumeIcon />
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              aria-label="Volume"
              aria-valuetext={Math.round((muted ? 0 : volume) * 100) + '%'}
              onChange={(e) => {
                const m = media.current
                if (!m) return
                m.volume = Number(e.target.value)
                m.muted = m.volume === 0
              }}
            />
          </span>
          <span
            className="player-time"
            aria-label={spokenDuration(time) + ' of ' + spokenDuration(length)}
          >
            {clock(time)} / {clock(length)}
          </span>
          {chapter && <span className="player-chapter">· {chapter.title}</span>}
          <span className="end" />
          <select
            className="small"
            value={rate}
            onChange={(e) => setSpeed(Number(e.target.value))}
            aria-label="Playback speed"
          >
            {SPEEDS.map((r) => (
              <option key={r} value={r}>
                {r === 1 ? 'Normal' : r + '×'}
              </option>
            ))}
          </select>
          {subtitles.length > 0 && (
            <>
              <button
                className="flat icon"
                onClick={cycleCaptions}
                aria-label={caption ? 'Captions on (c)' : 'Captions off (c)'}
                aria-pressed={!!caption}
                title="Captions (c)"
              >
                {caption ? <Captions /> : <CaptionsOff />}
              </button>
              <select
                className="small"
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                aria-label="Captions"
              >
                <option value="">Off</option>
                {subtitles.map((t) => (
                  <option key={trackKey(t)} value={trackKey(t)}>
                    {t.name + (t.auto ? ' (auto)' : '')}
                  </option>
                ))}
              </select>
            </>
          )}
          {props.onTheater && !short && (
            <button
              className="flat icon"
              onClick={props.onTheater}
              aria-label="Theater mode (t)"
              aria-pressed={!!props.theater}
              title="Theater mode (t)"
            >
              <RectangleHorizontal />
            </button>
          )}
          {!audio && (
            <button
              className="flat icon"
              onClick={pip}
              aria-label="Picture in picture (i)"
              title="Picture in picture (i)"
            >
              <PictureInPicture2 />
            </button>
          )}
          <button
            className="flat icon"
            onClick={fullscreen}
            aria-label={full ? 'Exit full screen (f)' : 'Full screen (f)'}
            title="Full screen (f)"
          >
            {full ? <Minimize /> : <Maximize />}
          </button>
        </div>
      </div>
    </div>
  )
})
