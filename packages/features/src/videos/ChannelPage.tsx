// A channel: its banner and details, what's archived of it, and its videos, Shorts, live streams,
// archived playlists and description. Owners of the channel's source can select videos to archive,
// skip or remove, and change what is archived.
import { useEffect, useState } from 'react'
import {
  Ban,
  ExternalLink,
  ListPlus,
  ListVideo,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
  X,
} from 'lucide-react'
import { bytes } from '../../../contracts/src/client'
import {
  videoAction,
  videoAsset,
  type ChannelPage,
  type SourceInfo,
  type VideoCard,
} from '../../../contracts/src/videos'
import { Empty, Loading } from '../../../ui/src/Parts'
import { AddDialog } from './AddDialog'
import { Description } from './description'
import { compact, plural } from './format'
import { useAct, usePaged } from './Home'
import { SourceSettings } from './SourceSettings'
import { VideoGrid } from './VideoCard'
import type { VideoProps } from './Videos'

type Tab = 'videos' | 'shorts' | 'live' | 'playlists' | 'about'
const tabs: [Tab, string][] = [
  ['videos', 'Videos'],
  ['shorts', 'Shorts'],
  ['live', 'Live'],
  ['playlists', 'Playlists'],
  ['about', 'About'],
]
const filters = [
  ['all', 'All'],
  ['archived', 'Archived'],
  ['notArchived', 'Not archived'],
  ['unwatched', 'Unwatched'],
  ['gone', 'No longer on YouTube'],
] as const
const sorts = [
  ['newest', 'Newest'],
  ['oldest', 'Oldest'],
  ['popular', 'Most viewed'],
  ['longest', 'Longest'],
] as const

/** The bar shown while videos are selected. */
export function SelectionBar({
  count,
  clear,
  act,
}: {
  count: number
  clear: () => void
  act: (op: string, extra?: object) => void
}) {
  if (!count) return null
  return (
    <div className="selection-bar" role="toolbar" aria-label="Selected videos">
      <strong>{plural(count, 'video')} selected</strong>
      <button onClick={() => act('archive')}>
        <ListPlus /> Archive
      </button>
      <button onClick={() => act('ignore', { value: true })}>
        <Ban /> Don’t archive
      </button>
      <button className="danger" onClick={() => act('remove')}>
        <Trash2 /> Remove
      </button>
      <button className="flat end" aria-label="Clear selection" onClick={clear}>
        <X />
      </button>
    </div>
  )
}

export function ChannelView(p: VideoProps & { id: string }) {
  const [tab, setTab] = useState<Tab>('videos'),
    [filter, setFilter] = useState('all'),
    [sort, setSort] = useState('newest'),
    [head, setHead] = useState<ChannelPage>(),
    [missing, setMissing] = useState(false),
    [settings, setSettings] = useState(false),
    [adding, setAdding] = useState(false),
    [selection, setSelection] = useState<Set<string>>(new Set())
  const listTab = tab === 'shorts' ? 'shorts' : tab === 'live' ? 'live' : 'videos'
  const list = usePaged<VideoCard>(
    async (after) => {
      try {
        const r = await videoAction<ChannelPage>('channel', {
          id: p.id,
          tab: listTab,
          filter,
          sort,
          ...(after && { after }),
        })
        if (!after) setHead(r)
        return r.page
      } catch (e) {
        if ((e as { status?: number }).status === 404) {
          setMissing(true)
          return { items: [], next: null }
        }
        throw e
      }
    },
    p.run,
    [listTab, filter, sort],
  )
  useEffect(() => setSelection(new Set()), [listTab, filter, sort])
  const act = useAct(p.run, p.notify, list.reload)
  if (missing)
    return (
      <Empty icon={ListVideo} title="This channel isn’t available">
        <p>Nothing from it is archived where you can see it.</p>
      </Empty>
    )
  if (!head) return <Loading />
  const c = head.channel
  const source = head.source
  const mine = !!source
  const sourceAct = (op: string, extra: object = {}) =>
    p.run(async () => {
      await videoAction<SourceInfo>(op, { id: source!.id, ...extra })
      await list.reload()
    })
  return (
    <div className="channel-page">
      <div className="channel-banner">{c.banner && <img src={videoAsset(c.banner)} alt="" />}</div>
      <div className="channel-head">
        {c.avatar ? (
          <img className="channel-avatar" src={videoAsset(c.avatar)} alt="" />
        ) : (
          <span className="channel-avatar avatar-blank">{c.title.slice(0, 1)}</span>
        )}
        <div className="channel-title">
          <h1>{c.title}</h1>
          <small>
            {[c.handle, c.subscribers != null ? compact(c.subscribers) + ' subscribers' : '']
              .filter(Boolean)
              .join(' · ')}
          </small>
          <small>
            {plural(head.counts.archived, 'video')} archived
            {mine ? ' of ' + head.counts.listed.toLocaleString() : ''}
            {head.counts.bytes ? ' · ' + bytes(head.counts.bytes) : ''}
            {source?.paused && <span className="badge warn">Paused</span>}
            {source?.state === 'error' && (
              <span className="badge bad" title={source.error ?? ''}>
                Problem
              </span>
            )}
          </small>
        </div>
        <div className="actions row wrap">
          {source ? (
            <>
              <button onClick={() => setSettings(true)}>
                <Settings2 /> Archive settings
              </button>
              <button onClick={() => sourceAct('checkNow')}>
                <RefreshCw /> Check now
              </button>
              <button
                onClick={() => sourceAct('pauseSource', { paused: !source.paused })}
                aria-pressed={source.paused}
              >
                {source.paused ? <Play /> : <Pause />} {source.paused ? 'Resume' : 'Pause'}
              </button>
            </>
          ) : (
            <button className="primary" onClick={() => setAdding(true)}>
              <Plus /> Archive this channel
            </button>
          )}
          <a className="button" href={c.url} target="_blank" rel="noreferrer noopener">
            <ExternalLink /> Open on YouTube
          </a>
        </div>
      </div>
      <nav className="video-subtabs" aria-label="Channel">
        {tabs.map(([t, label]) => (
          <button
            key={t}
            className={tab === t ? 'active' : ''}
            aria-current={tab === t ? 'page' : undefined}
            onClick={() => setTab(t)}
          >
            {label}
          </button>
        ))}
      </nav>
      {tab === 'about' ? (
        <section className="channel-about">
          {c.description ? (
            <Description text={c.description} />
          ) : (
            <p className="muted">No description.</p>
          )}
        </section>
      ) : tab === 'playlists' ? (
        head.playlists.length ? (
          <div className="rows">
            {head.playlists.map((pl) => (
              <button key={pl.id} className="row-link" onClick={() => p.go('/videos/playlist/' + pl.id)}>
                <ListVideo />
                <span className="main">
                  <span>{pl.title}</span>
                  <small className="muted">{plural(pl.count, 'video')}</small>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p className="muted">None of this channel’s playlists are archived.</p>
        )
      ) : (
        <>
          <div className="row wrap">
            <div className="segmented" role="group" aria-label="Show">
              {filters
                .filter(([f]) => mine || ['all', 'unwatched', 'gone'].includes(f))
                .map(([f, label]) => (
                  <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                    {label}
                  </button>
                ))}
              {mine && (
                <button aria-pressed={filter === 'ignored'} onClick={() => setFilter('ignored')}>
                  Skipped
                </button>
              )}
            </div>
            <label className="end row">
              <span className="muted">Sort</span>
              <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort videos">
                {sorts.map(([s, label]) => (
                  <option key={s} value={s}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <SelectionBar
            count={selection.size}
            clear={() => setSelection(new Set())}
            act={(op, extra) => {
              act(op, [...selection], extra)
              setSelection(new Set())
            }}
          />
          {!list.page ? (
            <Loading />
          ) : (
            <VideoGrid
              items={list.page.items}
              next={list.page.next}
              more={list.more}
              go={p.go}
              act={act}
              hideChannel
              selection={mine ? selection : undefined}
              select={
                mine
                  ? (id, on) =>
                      setSelection((cur) => {
                        const next = new Set(cur)
                        if (on) next.add(id)
                        else next.delete(id)
                        return next
                      })
                  : undefined
              }
              empty={<p className="muted">No videos here.</p>}
            />
          )}
        </>
      )}
      {settings && source && (
        <SourceSettings
          s={p.s}
          source={source}
          run={p.run}
          close={() => setSettings(false)}
          changed={(x) => {
            if (!x) p.notify('Stopped archiving ' + c.title)
            void list.reload()
          }}
        />
      )}
      {adding && (
        <AddDialog
          s={p.s}
          run={p.run}
          initial={c.url}
          close={() => setAdding(false)}
          done={() => {
            p.notify('Archiving from ' + c.title)
            void list.reload()
          }}
        />
      )}
    </div>
  )
}
