// Videos → Add: paste a link. A video is archived straight away. A channel or playlist is looked up
// first (listed without downloading anything), so the dialog can show what it found and estimate the
// size of each choice before anything downloads; Start archiving then applies the choice. Closing the
// dialog before that forgets the lookup.
import { useEffect, useRef, useState } from 'react'
import { ListVideo, LoaderCircle, MonitorPlay, Search, Tv } from 'lucide-react'
import type { State } from '../../../contracts/src/client'
import {
  videoAction,
  videoAsset,
  type AddResult,
  type Preset,
  type SourceInfo,
  type SourceOptions,
  type VideoCard,
  type VideoSettings,
} from '../../../contracts/src/videos'
import { Dialog } from '../../../ui/src/Shell'
import { parseLink, type Link } from '../../../youtube/src/urls'
import { plural } from './format'
import { FolderSelect, QualityFields, SourceForm } from './SourceForm'

type Step = 'link' | 'looking' | 'options'
const kindName = (l: Link | null) =>
  !l ? '' : l.kind === 'channel' ? 'channel' : l.kind === 'playlist' ? 'playlist' : 'video'

export function defaults(
  kind: 'channel' | 'playlist',
  settings: VideoSettings | undefined,
): SourceOptions {
  return {
    tabs: ['videos', 'streams'],
    backfill: kind === 'playlist' ? 'all' : 'latest',
    since: null,
    latest: 25,
    follow: true,
    preset: settings?.preset ?? 'compatible',
    height: settings?.height ?? 1080,
    subLangs: [],
    autoSubs: settings?.autoSubs ?? true,
    comments: false,
    sponsor: false,
    include: null,
    exclude: null,
    minSeconds: null,
    maxSeconds: null,
    keepLatest: null,
    keepDays: null,
    watchedDays: null,
    interval: 180,
    folder: null,
  }
}

export function AddDialog({
  s,
  close,
  run,
  done,
  initial = '',
}: {
  s: State
  close: () => void
  run: (fn: () => Promise<unknown>) => Promise<void>
  /** Called with what was added: a queued video, or a source that is now archiving. */
  done: (r: { video?: VideoCard; source?: SourceInfo; existing?: boolean }) => void
  initial?: string
}) {
  const [text, setText] = useState(initial),
    [mode, setMode] = useState<'video' | 'playlist'>('video'),
    [step, setStep] = useState<Step>('link'),
    [settings, setSettings] = useState<VideoSettings>(),
    [quality, setQuality] = useState<{ preset: Preset; height: number }>(),
    [folder, setFolder] = useState<string | null>(null),
    [source, setSource] = useState<SourceInfo>(),
    [options, setOptions] = useState<SourceOptions>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  // A looked-up source is removed again unless Start archiving applied the choice.
  const pending = useRef<string | null>(null)
  const link = text.trim() ? parseLink(text.trim()) : null
  const asVideo = link?.kind === 'video' || (link?.kind === 'videoInPlaylist' && mode === 'video')
  const kind: 'channel' | 'playlist' = link?.kind === 'channel' ? 'channel' : 'playlist'
  useEffect(() => {
    void videoAction<VideoSettings>('settings').then(
      (x) => {
        setSettings(x)
        setQuality((q) => q ?? { preset: x.preset, height: x.height })
      },
      () => {},
    )
    return () => {
      const id = pending.current
      if (id) void videoAction('removeSource', { id }).catch(() => {})
    }
  }, [])
  // Poll the lookup until the worker has listed the source.
  useEffect(() => {
    if (step !== 'looking' || !source) return
    const timer = setInterval(() => {
      void videoAction<SourceInfo>('source', { id: source.id }).then(
        (x) => {
          setSource(x)
          if (x.state !== 'resolving') setStep('options')
        },
        () => {},
      )
    }, 1500)
    return () => clearInterval(timer)
  }, [step, source?.id])
  async function submit() {
    if (!link) return
    setBusy(true)
    setError('')
    try {
      if (asVideo) {
        const r = await videoAction<AddResult>('add', {
          link: text.trim(),
          mode: 'video',
          options: { ...(quality ?? {}), folder },
        })
        if (r.kind === 'video') done({ video: r.video })
        close()
        return
      }
      if (step === 'link') {
        // Look it up without downloading: nothing existing, nothing new until the choice is made.
        const known = (await videoAction<{ sources: SourceInfo[] }>('sources')).sources
        const r = await videoAction<AddResult>('add', {
          link: text.trim(),
          mode: 'playlist',
          options: { backfill: 'none', follow: false },
        })
        if (r.kind !== 'source') return
        if (known.some((k) => k.id === r.source.id)) {
          done({ source: r.source, existing: true })
          close()
          return
        }
        pending.current = r.source.id
        setSource(r.source)
        setOptions(defaults(r.source.kind, settings))
        setStep(r.source.state === 'resolving' ? 'looking' : 'options')
        return
      }
      if (source && options) {
        const saved = await videoAction<SourceInfo>('updateSource', { id: source.id, ...options })
        pending.current = null
        done({ source: saved })
        close()
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const title = step === 'link' ? 'Add to Videos' : source?.title || 'Looking it up…'
  return (
    <Dialog title={title} close={close} wide={step !== 'link'}>
      <form
        className="add-video"
        onSubmit={(e) => {
          e.preventDefault()
          void run(submit)
        }}
      >
        {step === 'link' && (
          <>
            <label>
              Paste a YouTube link
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="https://www.youtube.com/@channel, a video or a playlist"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={!!text.trim() && !link}
              />
            </label>
            {text.trim() && !link && (
              <p className="warn-text" role="alert">
                Paste a link to a YouTube video, channel or playlist.
              </p>
            )}
            {link && (
              <p className="row add-kind">
                {link.kind === 'channel' ? (
                  <Tv />
                ) : link.kind === 'playlist' ? (
                  <ListVideo />
                ) : (
                  <MonitorPlay />
                )}
                {link.kind === 'videoInPlaylist' ? 'A video in a playlist' : 'A ' + kindName(link)}
              </p>
            )}
            {link?.kind === 'videoInPlaylist' && (
              <fieldset>
                <legend>Archive</legend>
                <label className="check">
                  <input type="radio" checked={mode === 'video'} onChange={() => setMode('video')} />{' '}
                  Just this video
                </label>
                <label className="check">
                  <input
                    type="radio"
                    checked={mode === 'playlist'}
                    onChange={() => setMode('playlist')}
                  />{' '}
                  The whole playlist
                </label>
              </fieldset>
            )}
            {asVideo && quality && (
              <>
                <QualityFields preset={quality.preset} height={quality.height} onChange={setQuality} />
                <FolderSelect
                  s={s}
                  value={folder}
                  onChange={setFolder}
                  defaultLabel={
                    'Your library folder' +
                    (settings?.folderName ? ' (' + settings.folderName + ')' : '') +
                    ', by channel'
                  }
                />
              </>
            )}
          </>
        )}
        {step === 'looking' && (
          <p className="row" role="status">
            <LoaderCircle className="spin" /> Listing the {kind}’s videos. Nothing is downloaded yet.
          </p>
        )}
        {step === 'options' && source && options && (
          <>
            <div className="source-found">
              {source.avatar && <img className="avatar" src={videoAsset(source.avatar)} alt="" />}
              <div>
                <strong>{source.title || source.input}</strong>
                <small>
                  {source.state === 'error'
                    ? source.error
                    : plural(source.counts.listed + source.counts.done, 'video') + ' found'}
                </small>
              </div>
            </div>
            {source.state !== 'error' && (
              <SourceForm kind={source.kind} value={options} onChange={setOptions} s={s} info={source} />
            )}
          </>
        )}
        {error && (
          <p className="warn-text" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          {step !== 'looking' && !(step === 'options' && source?.state === 'error') && (
            <button className="primary" disabled={!link || busy}>
              {busy && <LoaderCircle className="spin" />}
              {asVideo ? (
                'Archive'
              ) : step === 'link' ? (
                <>
                  <Search /> Look up
                </>
              ) : (
                'Start archiving'
              )}
            </button>
          )}
        </div>
      </form>
    </Dialog>
  )
}
