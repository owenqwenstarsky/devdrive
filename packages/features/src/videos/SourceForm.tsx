// What to archive from a channel or playlist: tabs, existing videos, new uploads, quality, subtitles,
// destination and the advanced rules. Used by the Add dialog and by a source's settings.
import { useId, useState } from 'react'
import type { State } from '../../../contracts/src/client'
import { bytes } from '../../../contracts/src/client'
import type { ChannelTab, Preset, SourceInfo, SourceOptions } from '../../../contracts/src/videos'
import { COMPATIBLE_MAX, estimateBytes, heights, presetNames } from '../../../youtube/src/rules'
import { trail } from '../drive/model'
import { plural } from './format'

export const tabNames: Record<ChannelTab, string> = {
  videos: 'Videos',
  shorts: 'Shorts',
  streams: 'Past live streams',
}
/** "en, es" into ['en', 'es']. */
export const parseLangs = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((l) => l.trim())
    .filter(Boolean)
/** A comma-separated list of language codes. Keeps what's typed, so commas and spaces aren't eaten. */
export function LangsInput({
  value,
  onChange,
  placeholder,
}: {
  value: string[]
  onChange: (langs: string[]) => void
  placeholder?: string
}) {
  const [text, setText] = useState(value.join(', '))
  return (
    <input
      value={text}
      placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value)
        onChange(parseLangs(e.target.value))
      }}
      onBlur={() => setText(parseLangs(text).join(', '))}
    />
  )
}
/** Folders the person can archive into: ones they can edit, not in trash, on writable storage. */
export function folderOptions(s: State) {
  const writable = new Set(
    (s.mounts ?? []).filter((m) => m.writable && m.available && m.level >= 2).map((m) => m.id),
  )
  return s.items
    .filter(
      (x) => x.kind === 'folder' && !x.trashed && x.level >= 2 && (!x.mount || writable.has(x.mount)),
    )
    .map((x) => {
      const mount = x.mount ? s.mounts?.find((m) => m.id === x.mount)?.name : null
      const path = trail(s.items, x.id).map((t) => t.name)
      if (x.mount && path.length) path[0] = mount ?? path[0]
      return { id: x.id, label: (x.mount ? '' : 'My Drive / ') + path.join(' / ') }
    })
    .sort((a, b) => a.label.localeCompare(b.label))
}
export function FolderSelect({
  s,
  value,
  onChange,
  defaultLabel,
  label = 'Destination',
}: {
  s: State
  value: string | null
  onChange: (id: string | null) => void
  defaultLabel: string
  label?: string
}) {
  const options = folderOptions(s)
  const known = !value || options.some((o) => o.id === value)
  return (
    <label>
      {label}
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{defaultLabel}</option>
        {!known && <option value={value!}>The folder chosen before</option>}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}
export function QualityFields({
  preset,
  height,
  onChange,
}: {
  preset: Preset
  height: number
  onChange: (v: { preset: Preset; height: number }) => void
}) {
  const allowed = heights.filter((h) => preset !== 'compatible' || h <= COMPATIBLE_MAX)
  return (
    <div className="row wrap fields">
      <label>
        Quality
        <select
          value={preset}
          onChange={(e) => {
            const next = e.target.value as Preset
            onChange({
              preset: next,
              height: next === 'compatible' ? Math.min(height, COMPATIBLE_MAX) : height,
            })
          }}
        >
          {(Object.keys(presetNames) as Preset[]).map((p) => (
            <option key={p} value={p}>
              {presetNames[p]}
            </option>
          ))}
        </select>
      </label>
      {preset !== 'audio' && (
        <label>
          Highest resolution
          <select value={height} onChange={(e) => onChange({ preset, height: Number(e.target.value) })}>
            {allowed.map((h) => (
              <option key={h} value={h}>
                {h}p
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  )
}

/** How much the "Existing videos" choice would download, from what the listing found. */
export function estimate(
  o: Pick<SourceOptions, 'backfill' | 'latest' | 'preset' | 'height'>,
  info: Pick<SourceInfo, 'counts' | 'listedSeconds'>,
) {
  const listed = info.counts.listed
  const all = estimateBytes(info.listedSeconds, o.preset, o.height)
  if (o.backfill === 'none' || !listed) return { videos: 0, bytes: 0, upTo: false }
  if (o.backfill === 'latest') {
    const n = Math.min(o.latest ?? 0, listed)
    return { videos: n, bytes: Math.round((all * n) / listed), upTo: false }
  }
  return { videos: listed, bytes: all, upTo: o.backfill === 'since' }
}
export function EstimateLine({
  o,
  info,
  s,
  mounted,
}: {
  o: SourceOptions
  info: SourceInfo
  s: State
  mounted: boolean
}) {
  const e = estimate(o, info)
  if (!e.videos)
    return <p className="muted">Nothing is downloaded now{o.follow ? '; new uploads are.' : '.'}</p>
  const room = s.usage.max ? s.usage.max - s.usage.used : Infinity
  const label = o.preset === 'audio' ? 'as audio' : 'at ' + o.height + 'p'
  return (
    <>
      <p className="estimate">
        {e.upTo ? 'Up to ' : 'About '}
        {plural(e.videos, 'video')} · {e.upTo ? '' : 'about '}
        {bytes(e.bytes)} {label}
      </p>
      {!mounted && e.bytes > room && (
        <p className="warn-text" role="alert">
          That’s more than the {bytes(Math.max(0, room))} left in your storage. Choose fewer videos or a
          mounted folder.
        </p>
      )}
      {mounted && <p className="muted">Check that the mounted disk has room for this.</p>}
    </>
  )
}

export function SourceForm({
  kind,
  value,
  onChange,
  s,
  info,
}: {
  kind: 'channel' | 'playlist'
  value: SourceOptions
  onChange: (next: SourceOptions) => void
  s: State
  /** The source as listed, for estimates. */
  info?: SourceInfo
}) {
  const id = useId()
  const set = (patch: Partial<SourceOptions>) => onChange({ ...value, ...patch })
  // Empty means no limit; counts and day limits start at 1, "days after watching" at 0.
  const num = (v: string, min = 1) => (v === '' || Number(v) < min ? null : Math.floor(Number(v)))
  const mounted = !!value.folder && !!s.items.find((x) => x.id === value.folder)?.mount
  return (
    <div className="source-form">
      {kind === 'channel' && (
        <fieldset>
          <legend>Include</legend>
          <div className="row wrap">
            {(Object.keys(tabNames) as ChannelTab[]).map((t) => (
              <label className="check" key={t}>
                <input
                  type="checkbox"
                  checked={value.tabs.includes(t)}
                  disabled={value.tabs.length === 1 && value.tabs.includes(t)}
                  onChange={(e) =>
                    set({
                      tabs: e.target.checked ? [...value.tabs, t] : value.tabs.filter((x) => x !== t),
                    })
                  }
                />
                {tabNames[t]}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset>
        <legend>Existing videos</legend>
        <label className="check">
          <input
            type="radio"
            name={id + 'b'}
            checked={value.backfill === 'all'}
            onChange={() => set({ backfill: 'all' })}
          />
          All
        </label>
        <div className="row wrap">
          <label className="check">
            <input
              type="radio"
              name={id + 'b'}
              checked={value.backfill === 'since'}
              onChange={() =>
                set({
                  backfill: 'since',
                  since: value.since ?? new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10),
                })
              }
            />
            Uploaded since
          </label>
          <input
            type="date"
            aria-label="Uploaded since"
            value={value.since ?? ''}
            disabled={value.backfill !== 'since'}
            onChange={(e) => set({ since: e.target.value || null })}
          />
        </div>
        <div className="row wrap">
          <label className="check">
            <input
              type="radio"
              name={id + 'b'}
              checked={value.backfill === 'latest'}
              onChange={() => set({ backfill: 'latest', latest: value.latest ?? 25 })}
            />
            The latest
          </label>
          <input
            type="number"
            className="narrow"
            aria-label="How many of the latest videos"
            min={1}
            max={10000}
            value={value.latest ?? ''}
            disabled={value.backfill !== 'latest'}
            onChange={(e) => set({ latest: num(e.target.value) })}
          />
        </div>
        <label className="check">
          <input
            type="radio"
            name={id + 'b'}
            checked={value.backfill === 'none'}
            onChange={() => set({ backfill: 'none' })}
          />
          None, only new uploads
        </label>
        {info && <EstimateLine o={value} info={info} s={s} mounted={mounted} />}
      </fieldset>
      <label className="check">
        <input
          type="checkbox"
          checked={value.follow}
          onChange={(e) => set({ follow: e.target.checked })}
        />
        {kind === 'playlist'
          ? 'Keep in sync: archive videos added to the playlist'
          : 'Keep downloading new uploads'}
      </label>
      <QualityFields preset={value.preset} height={value.height} onChange={(q) => set(q)} />
      <FolderSelect
        s={s}
        value={value.folder}
        onChange={(folder) => set({ folder })}
        defaultLabel={'Your library folder, in a folder named after the ' + kind}
      />
      <details className="advanced">
        <summary>Advanced</summary>
        <div className="row wrap fields">
          <label>
            Subtitle languages
            <LangsInput
              value={value.subLangs}
              placeholder="Your library languages"
              onChange={(subLangs) => set({ subLangs })}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={value.autoSubs}
              onChange={(e) => set({ autoSubs: e.target.checked })}
            />
            Automatic captions too
          </label>
        </div>
        <div className="row wrap fields">
          <label>
            Only titles matching
            <input
              value={value.include ?? ''}
              placeholder="e.g. tutorial|review"
              onChange={(e) => set({ include: e.target.value || null })}
            />
          </label>
          <label>
            Skip titles matching
            <input
              value={value.exclude ?? ''}
              placeholder="e.g. #shorts|trailer"
              onChange={(e) => set({ exclude: e.target.value || null })}
            />
          </label>
        </div>
        <div className="row wrap fields">
          <label>
            Shortest, in minutes
            <input
              type="number"
              min={0}
              value={value.minSeconds == null ? '' : value.minSeconds / 60}
              onChange={(e) =>
                set({
                  minSeconds: e.target.value === '' ? null : Math.round(Number(e.target.value) * 60),
                })
              }
            />
          </label>
          <label>
            Longest, in minutes
            <input
              type="number"
              min={1}
              value={value.maxSeconds == null ? '' : value.maxSeconds / 60}
              onChange={(e) =>
                set({
                  maxSeconds: e.target.value === '' ? null : Math.round(Number(e.target.value) * 60),
                })
              }
            />
          </label>
        </div>
        <fieldset>
          <legend>Keep</legend>
          <div className="row wrap fields">
            <label>
              Only the latest
              <input
                type="number"
                min={1}
                placeholder="All"
                value={value.keepLatest ?? ''}
                onChange={(e) => set({ keepLatest: num(e.target.value) })}
              />
            </label>
            <label>
              Only uploads from the last … days
              <input
                type="number"
                min={1}
                placeholder="Forever"
                value={value.keepDays ?? ''}
                onChange={(e) => set({ keepDays: num(e.target.value) })}
              />
            </label>
            <label>
              Remove … days after watching
              <input
                type="number"
                min={0}
                placeholder="Never"
                value={value.watchedDays ?? ''}
                onChange={(e) => set({ watchedDays: num(e.target.value, 0) })}
              />
            </label>
          </div>
          <small className="muted">
            Videos outside these rules move to Drive trash, where they can be restored for a while.
          </small>
        </fieldset>
        <label className="check">
          <input
            type="checkbox"
            checked={value.sponsor}
            onChange={(e) => set({ sponsor: e.target.checked })}
          />
          Fetch SponsorBlock segments
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={value.comments}
            onChange={(e) => set({ comments: e.target.checked })}
          />
          Save the top comments
        </label>
        <label>
          Check for new videos every
          <select value={value.interval} onChange={(e) => set({ interval: Number(e.target.value) })}>
            {[60, 180, 360, 720, 1440, 4320, 10080].map((m) => (
              <option key={m} value={m}>
                {m < 1440 ? plural(m / 60, 'hour') : plural(m / 1440, 'day')}
              </option>
            ))}
          </select>
        </label>
      </details>
    </div>
  )
}
/** The options of a source, for editing. */
export function optionsOf(x: SourceInfo): SourceOptions {
  const {
    tabs,
    backfill,
    since,
    latest,
    follow,
    preset,
    height,
    subLangs,
    autoSubs,
    comments,
    sponsor,
  } = x
  const {
    include,
    exclude,
    minSeconds,
    maxSeconds,
    keepLatest,
    keepDays,
    watchedDays,
    interval,
    folder,
  } = x
  return {
    tabs,
    backfill,
    since,
    latest,
    follow,
    preset,
    height,
    subLangs,
    autoSubs,
    comments,
    sponsor,
    include,
    exclude,
    minSeconds,
    maxSeconds,
    keepLatest,
    keepDays,
    watchedDays,
    interval,
    folder,
  }
}
