// Administration → Videos: the switch, how hard the server downloads from YouTube, pausing, the
// download tools, cookies for videos that need an account, and every person's channels and failures.
import { useEffect, useState } from 'react'
import {
  Cookie,
  MonitorPlay,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  TriangleAlert,
  Upload,
  Wrench,
} from 'lucide-react'
import { bytes, type State } from '../../../contracts/src/client'
import {
  videoAction,
  type AdminSourceRow,
  type VideoAdmin,
  type VideoConfig,
} from '../../../contracts/src/videos'
import { Confirm } from '../../../ui/src/Shell'
import { Empty, Loading, when } from '../../../ui/src/Parts'
import { messages, type Reason } from '../../../youtube/src/errors'
import { LIMITS } from '../../../youtube/src/rules'

const GB = 1e9

/** Reads a cookies.txt file the admin picked, refusing anything over the size limit. */
export async function readCookies(file: File) {
  if (file.size > LIMITS.cookies) throw new Error('Cookie files can be at most ' + bytes(LIMITS.cookies))
  return file.text()
}

function ConfigForm({ config, save }: { config: VideoConfig; save: (c: Partial<VideoConfig>) => void }) {
  const [d, setD] = useState(config)
  const set = (v: Partial<VideoConfig>) => setD({ ...d, ...v })
  const n = (v: string, fallback: number) =>
    v.trim() === '' || Number.isNaN(Number(v)) ? fallback : Number(v)
  const changed = JSON.stringify(d) !== JSON.stringify(config)
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        save(d)
      }}
    >
      <div className="row wrap fields">
        <label>
          Downloads at once
          <select value={d.concurrency} onChange={(e) => set({ concurrency: Number(e.target.value) })}>
            {[1, 2, 3, 4].map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label>
          Pause between downloads (seconds)
          <span className="row">
            <input
              type="number"
              min={0}
              max={600}
              value={d.pauseMin}
              onChange={(e) => set({ pauseMin: n(e.target.value, 0) })}
              aria-label="Shortest pause"
            />
            to
            <input
              type="number"
              min={0}
              max={3600}
              value={d.pauseMax}
              onChange={(e) => set({ pauseMax: n(e.target.value, 0) })}
              aria-label="Longest pause"
            />
          </span>
        </label>
        <label>
          Pause between requests (seconds)
          <input
            type="number"
            min={0}
            max={60}
            step={0.5}
            value={d.requestPause}
            onChange={(e) => set({ requestPause: n(e.target.value, 0) })}
          />
        </label>
      </div>
      <div className="row wrap fields">
        <label>
          Speed limit per download
          <input
            value={d.rateLimit ?? ''}
            placeholder="No limit (e.g. 8M)"
            onChange={(e) => set({ rateLimit: e.target.value.trim() || null })}
          />
        </label>
        <label>
          Largest video (GB)
          <input
            type="number"
            min={0.001}
            step="any"
            value={d.maxBytes / GB}
            onChange={(e) => set({ maxBytes: Math.round(n(e.target.value, d.maxBytes / GB) * GB) })}
          />
        </label>
        <label>
          Longest video (hours)
          <input
            type="number"
            min={0.02}
            step="any"
            value={Math.round((d.maxSeconds / 3600) * 100) / 100}
            onChange={(e) =>
              set({ maxSeconds: Math.round(n(e.target.value, d.maxSeconds / 3600) * 3600) })
            }
          />
        </label>
        <label>
          Videos per day
          <input
            type="number"
            min={0}
            value={d.dailyLimit}
            onChange={(e) => set({ dailyLimit: n(e.target.value, 0) })}
            aria-describedby="daily-hint"
          />
          <small id="daily-hint" className="muted">
            0 means no limit
          </small>
        </label>
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={d.autoUpdate}
          onChange={(e) => set({ autoUpdate: e.target.checked })}
        />
        Keep the download tools up to date automatically
        <small className="muted">
          YouTube changes often; old versions of yt-dlp stop working within weeks.
        </small>
      </label>
      <div className="row">
        <button className="primary" disabled={!changed}>
          Save
        </button>
        {changed && (
          <button type="button" onClick={() => setD(config)}>
            Discard changes
          </button>
        )}
      </div>
    </form>
  )
}

export function AdminVideos({
  s,
  run,
  refresh,
}: {
  s: State
  run: (fn: () => Promise<unknown>) => Promise<void>
  refresh: () => Promise<void>
}) {
  const [data, set] = useState<VideoAdmin>(),
    [confirm, ask] = useState<AdminSourceRow>(),
    [gen, setGen] = useState(0),
    [note, setNote] = useState('')
  const load = async () => set(await videoAction<VideoAdmin>('adminStatus'))
  useEffect(() => {
    void run(load)
  }, [])
  if (!data) return <Loading />
  const op = (name: string, body: object = {}, after?: string) =>
    run(async () => {
      const r = await videoAction<VideoAdmin | { ok: true }>(name, body)
      if ('config' in r) set(r)
      else await load()
      if (after) setNote(after)
    })
  const server = data.server
  const backoff = server.until && !server.admin
  return (
    <>
      <section className="card">
        <div className="card-head">
          <MonitorPlay />
          <div>
            <h3>Videos</h3>
            <p>
              People can archive YouTube videos, channels and playlists into their drive and watch them
              here.
            </p>
          </div>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={data.enabled}
            onChange={(e) => {
              const enabled = e.target.checked
              void run(async () => {
                set(await videoAction<VideoAdmin>('enable', { enabled }))
                await refresh()
              })
            }}
          />{' '}
          Turn on Videos for everyone
          <small className="muted">
            Turning this off hides Videos and stops downloads. Archived files stay in people’s drives.
          </small>
        </label>
        <p className="muted">
          {bytes(data.archivedBytes)} of archived videos · {bytes(data.assetBytes)} of thumbnails,
          subtitles and details
        </p>
      </section>
      <section className="card">
        <div className="card-head">
          {server.paused ? <Pause /> : <Play />}
          <div>
            <h3>Downloading</h3>
            <p>
              {server.admin
                ? 'Paused. Nothing is downloaded until you resume.'
                : backoff
                  ? 'Paused until ' +
                    new Date(server.until!).toLocaleString() +
                    ': ' +
                    (messages[server.reason as Reason] ?? 'YouTube is limiting this server.')
                  : 'Running.'}
            </p>
          </div>
        </div>
        {backoff && (
          <p className="banner warn" role="note">
            <TriangleAlert /> DevDrive waits longer after each warning from YouTube. Resuming early can
            make it worse.
          </p>
        )}
        <div className="row wrap">
          <button onClick={() => void op('adminPause', { paused: !server.admin })}>
            {server.admin ? <Play /> : <Pause />}{' '}
            {server.admin ? 'Resume downloads' : 'Pause all downloads'}
          </button>
          {backoff && (
            <button onClick={() => void op('adminPause', { paused: false, clearBackoff: true })}>
              <Play /> Resume now
            </button>
          )}
        </div>
        <ConfigForm
          key={gen}
          config={data.config}
          save={(c) => void op('adminConfig', c, 'Saved').then(() => setGen(gen + 1))}
        />
      </section>
      <section className="card">
        <div className="card-head">
          <Wrench />
          <div>
            <h3>Download tools</h3>
            <p>
              yt-dlp {data.tools.version ?? 'version unknown'}
              {data.tools.checked && ' · checked ' + when(data.tools.checked)}
            </p>
            {(data.tools.ffmpeg || data.tools.runtime) && (
              <p className="muted">
                {[
                  data.tools.ffmpeg && 'ffmpeg ' + data.tools.ffmpeg,
                  data.tools.runtime && 'JavaScript runtime: ' + data.tools.runtime,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
          </div>
        </div>
        {data.tools.error && (
          <p className="banner warn" role="alert">
            <TriangleAlert /> {data.tools.error}
          </p>
        )}
        <div className="row">
          <button
            onClick={() =>
              void op('adminUpdate', {}, 'Checking for a new version. This takes a minute.')
            }
          >
            <RefreshCw /> Update now
          </button>
        </div>
      </section>
      <section className="card">
        <div className="card-head">
          <Cookie />
          <div>
            <h3>YouTube cookies</h3>
            <p>
              Some videos need a signed-in account: age-restricted, members-only, or when YouTube asks to
              confirm the server isn’t a bot. Export cookies.txt from a browser signed in to a spare
              account, not your main one. YouTube may block accounts used this way.
            </p>
          </div>
        </div>
        <p>
          {data.cookies.loaded
            ? data.cookies.count + ' cookies, added ' + when(data.cookies.at!)
            : 'No cookies added.'}
        </p>
        <div className="row wrap">
          <label className="button">
            <Upload /> {data.cookies.loaded ? 'Replace cookies.txt' : 'Add cookies.txt'}
            <input
              type="file"
              accept=".txt,text/plain"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file)
                  void run(async () =>
                    set(
                      await videoAction<VideoAdmin>('adminCookies', { text: await readCookies(file) }),
                    ),
                  )
              }}
            />
          </label>
          {data.cookies.loaded && (
            <button className="danger" onClick={() => void op('adminClearCookies')}>
              <Trash2 /> Remove cookies
            </button>
          )}
        </div>
      </section>
      <div>
        <h2 className="rows-title">Channels and playlists</h2>
        {!data.sources.length ? (
          <Empty icon={MonitorPlay} title="No one archives a channel or playlist yet" compact />
        ) : (
          <div className="rows">
            {data.sources.map((x) => (
              <div key={x.id}>
                <MonitorPlay />
                <div className="main">
                  <span>{x.title}</span>
                  <small>
                    {x.owner || 'Unknown account'} · {x.kind === 'channel' ? 'Channel' : 'Playlist'} ·{' '}
                    {x.counts.done} archived
                    {x.counts.listed ? ' · ' + x.counts.listed + ' not archived' : ''} ·{' '}
                    {bytes(x.counts.bytes)}
                    {x.checked && ' · checked ' + when(x.checked)}
                  </small>
                  {x.error && <small className="video-error">{x.error}</small>}
                </div>
                {x.paused && <span className="badge">Paused</span>}
                {x.counts.failed > 0 && <span className="badge bad">{x.counts.failed} failed</span>}
                <div className="row wrap actions">
                  <button
                    className="small"
                    onClick={() => void op('adminPauseSource', { id: x.id, paused: !x.paused })}
                  >
                    {x.paused ? <Play /> : <Pause />} {x.paused ? 'Resume' : 'Pause'}
                  </button>
                  <button className="small danger" onClick={() => ask(x)}>
                    <Trash2 /> Stop
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {data.failures.length > 0 && (
        <div>
          <h2 className="rows-title">Recent failures</h2>
          <div className="rows">
            {data.failures.map((f, i) => (
              <div key={f.video + i}>
                <TriangleAlert />
                <div className="main">
                  <span className="mono">{f.video}</span>
                  <small>
                    {f.owner || 'Unknown account'}
                    {f.when && ' · ' + when(f.when)}
                  </small>
                  <small>{f.error || messages[f.reason as Reason] || messages.unknown}</small>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {note && (
        <p className="muted" role="status">
          {note}
        </p>
      )}
      {confirm && (
        <Confirm
          title="Stop archiving this?"
          confirm="Stop archiving"
          danger
          close={() => ask(undefined)}
          onConfirm={() => void op('adminRemoveSource', { id: confirm.id })}
        >
          <p>
            “{confirm.title}” by {confirm.owner || 'an unknown account'} stops being checked and its
            queued downloads are dropped. Videos already archived stay in their drive.
          </p>
        </Confirm>
      )}
    </>
  )
}
