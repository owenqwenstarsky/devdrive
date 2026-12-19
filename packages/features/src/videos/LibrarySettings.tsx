// The person's own defaults for Videos: where archived videos go, quality, subtitles, playback.
// Channels and playlists keep their own choices; these apply to new ones and to single videos.
import { useEffect, useState } from 'react'
import { Save } from 'lucide-react'
import { videoAction, type SponsorMode, type VideoSettings } from '../../../contracts/src/videos'
import { Loading } from '../../../ui/src/Parts'
import { FolderSelect, LangsInput, QualityFields } from './SourceForm'
import type { VideoProps } from './Videos'

/** A typed watched percentage, kept between 50 and 100; blank or not a number gives `fallback`. */
export function clampWatched(text: string, fallback: number) {
  const n = Math.round(Number(text))
  return text.trim() === '' || !Number.isFinite(n) ? fallback : Math.min(100, Math.max(50, n))
}
const sponsorModes: [SponsorMode, string, string][] = [
  ['off', 'Off', 'Play everything'],
  ['mark', 'Show', 'Mark sponsors, intros and reminders on the seek bar'],
  ['skip', 'Skip', 'Skip them automatically, with Undo'],
]

export function LibrarySettings(p: VideoProps) {
  const [saved, setSaved] = useState<VideoSettings>(),
    [draft, setDraft] = useState<VideoSettings>(),
    // Bumped when the draft is replaced, so inputs that keep their own text start over.
    [gen, setGen] = useState(0),
    // The watched percentage as typed, clamped when the field loses focus or the form is saved.
    [percent, setPercent] = useState<string | null>(null)
  useEffect(() => {
    void p.run(async () => {
      const x = await videoAction<VideoSettings>('settings')
      setSaved(x)
      setDraft(x)
    })
  }, [])
  if (!saved || !draft) return <Loading />
  const set = (v: Partial<VideoSettings>) => setDraft({ ...draft, ...v })
  const changed = JSON.stringify(saved) !== JSON.stringify(draft)
  return (
    <form
      className="library-settings"
      onSubmit={(e) => {
        e.preventDefault()
        void p.run(async () => {
          const { folder, preset, height, subLangs, autoSubs, autoplay, sponsor } = draft
          const watchedAt = percent === null ? draft.watchedAt : clampWatched(percent, saved.watchedAt)
          setPercent(null)
          const x = await videoAction<VideoSettings>('saveSettings', {
            folder,
            preset,
            height,
            subLangs: subLangs.length ? subLangs : ['en'],
            autoSubs,
            autoplay,
            sponsor,
            watchedAt,
          })
          setSaved(x)
          setDraft(x)
          setGen(gen + 1)
          p.notify('Settings saved')
        })
      }}
    >
      <div className="page-head">
        <div>
          <h1>Library settings</h1>
          <p className="lede">
            Defaults for new channels, playlists and single videos. Each channel keeps its own settings.
          </p>
        </div>
      </div>
      <section className="card" aria-labelledby="ls-where">
        <h2 id="ls-where">Where videos go</h2>
        <FolderSelect
          s={p.s}
          value={draft.folder}
          onChange={(folder) => set({ folder })}
          defaultLabel="My Drive / YouTube"
          label="Folder"
        />
        <p className="muted">Each channel and playlist gets its own folder inside, named after it.</p>
      </section>
      <section className="card" aria-labelledby="ls-quality">
        <h2 id="ls-quality">Quality</h2>
        <QualityFields preset={draft.preset} height={draft.height} onChange={(q) => set(q)} />
        <div className="row wrap fields">
          <label>
            Subtitle languages
            <LangsInput
              key={gen}
              value={draft.subLangs}
              placeholder="en"
              onChange={(subLangs) => set({ subLangs })}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={draft.autoSubs}
              onChange={(e) => set({ autoSubs: e.target.checked })}
            />
            Automatic captions when there are no others
          </label>
        </div>
      </section>
      <section className="card" aria-labelledby="ls-play">
        <h2 id="ls-play">Watching</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={draft.autoplay}
            onChange={(e) => set({ autoplay: e.target.checked })}
          />
          Play the next video automatically
        </label>
        <fieldset>
          <legend>Sponsored segments (from SponsorBlock)</legend>
          {sponsorModes.map(([m, label, hint]) => (
            <label key={m} className="check">
              <input
                type="radio"
                name="sponsor"
                checked={draft.sponsor === m}
                onChange={() => set({ sponsor: m })}
              />
              <span>
                {label} <span className="muted">· {hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <label>
          Count a video as watched after
          <span className="row">
            <input
              type="number"
              min={50}
              max={100}
              value={percent ?? String(draft.watchedAt)}
              onChange={(e) => {
                const text = e.target.value
                setPercent(text)
                const n = Number(text)
                if (text.trim() && Number.isInteger(n) && n >= 50 && n <= 100) set({ watchedAt: n })
              }}
              onBlur={() => {
                if (percent === null) return
                set({ watchedAt: clampWatched(percent, saved.watchedAt) })
                setPercent(null)
              }}
              aria-label="Percent watched"
            />
            % of it
          </span>
        </label>
      </section>
      <div className="row">
        <button className="primary" disabled={!changed}>
          <Save /> Save
        </button>
        {changed && (
          <button
            type="button"
            onClick={() => {
              setDraft(saved)
              setGen(gen + 1)
              setPercent(null)
            }}
          >
            Discard changes
          </button>
        )}
      </div>
    </form>
  )
}
