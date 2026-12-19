// Videos home: Continue watching, New, Channels and the library grid with its filters; and search
// results when there's a query.
import { useEffect, useRef, useState } from 'react'
import { MonitorPlay, Plus, SearchX } from 'lucide-react'
import {
  videoAction,
  videoAsset,
  type Page,
  type VideoCard,
  type VideoHome,
  type VideoSettings,
} from '../../../contracts/src/videos'
import { Empty, Loading } from '../../../ui/src/Parts'
import { plural } from './format'
import { Shelf, VideoGrid, type Act } from './VideoCard'
import type { VideoProps } from './Videos'

/** A paged list that loads its first page on mount and more on request. */
export function usePaged<T>(
  load: (after: string | null) => Promise<Page<T>>,
  run: VideoProps['run'],
  deps: unknown[] = [],
) {
  const [page, setPage] = useState<Page<T>>()
  const seq = useRef(0)
  const reload = async () => {
    const n = ++seq.current
    const first = await load(null)
    if (n === seq.current) setPage(first)
  }
  useEffect(() => {
    setPage(undefined)
    void run(reload)
  }, deps)
  const more = async () => {
    if (!page?.next) return
    const n = seq.current
    const next = await load(page.next)
    if (n === seq.current) setPage({ items: [...page.items, ...next.items], next: next.next })
  }
  return { page, more: () => run(more), reload: () => run(reload), set: setPage }
}

/** Runs a card action and reloads. Removing asks first, since it moves files to trash. */
export function useAct(
  run: VideoProps['run'],
  notify: VideoProps['notify'],
  reload: () => Promise<void> | void,
): Act {
  return (op, ids, extra = {}) =>
    void run(async () => {
      if (
        op === 'remove' &&
        !confirm(
          ids.length === 1
            ? 'Move this video to trash and stop archiving it?'
            : 'Move ' + ids.length + ' videos to trash and stop archiving them?',
        )
      )
        return
      await videoAction(op, {
        ids: op === 'prioritize' ? undefined : ids,
        id: op === 'prioritize' ? ids[0] : undefined,
        ...extra,
      })
      const done: Record<string, string> = {
        archive: 'Queued for archiving',
        retry: 'Queued again',
        cancel: 'Download cancelled',
        remove: 'Moved to trash',
        restore: 'Restored from trash',
        ignore:
          (extra as { value?: boolean }).value === false
            ? 'Videos can be archived again'
            : 'Won’t be archived',
      }
      if (done[op]) notify(done[op])
      await reload()
    })
}

const filters = [
  ['all', 'All'],
  ['unwatched', 'Unwatched'],
  ['shorts', 'Shorts'],
  ['live', 'Live'],
  ['audio', 'Audio'],
  ['gone', 'No longer on YouTube'],
] as const
const sorts = [
  ['added', 'Recently added'],
  ['newest', 'Newest'],
  ['oldest', 'Oldest'],
  ['longest', 'Longest'],
] as const

function Library(p: VideoProps & { reloadHome: () => void }) {
  const [filter, setFilter] = useState('all'),
    [sort, setSort] = useState('added')
  const list = usePaged<VideoCard>(
    (after) => videoAction('library', { filter, sort, ...(after && { after }) }),
    p.run,
    [filter, sort],
  )
  const act = useAct(p.run, p.notify, async () => {
    await list.reload()
    p.reloadHome()
  })
  return (
    <section className="video-library" aria-label="Library">
      <div className="row wrap">
        <h2>Library</h2>
        <div className="segmented" role="group" aria-label="Show">
          {filters.map(([f, label]) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {label}
            </button>
          ))}
        </div>
        <label className="end row">
          <span className="muted">Sort</span>
          <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort library">
            {sorts.map(([s, label]) => (
              <option key={s} value={s}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!list.page ? (
        <Loading />
      ) : (
        <VideoGrid
          items={list.page.items}
          next={list.page.next}
          more={list.more}
          go={p.go}
          act={act}
          empty={<p className="muted">No videos here.</p>}
        />
      )}
    </section>
  )
}

function Results(p: VideoProps & { query: string }) {
  const list = usePaged<VideoCard>(
    (after) => videoAction('search', { q: p.query, ...(after && { after }) }),
    p.run,
    [p.query],
  )
  const act = useAct(p.run, p.notify, list.reload)
  if (!list.page) return <Loading />
  return (
    <section aria-label="Search results">
      <h2>Results for “{p.query}”</h2>
      <VideoGrid
        items={list.page.items}
        next={list.page.next}
        more={list.more}
        go={p.go}
        act={act}
        empty={
          <Empty icon={SearchX} title="No videos found" compact>
            <p>Search looks at titles, channels, descriptions and the transcripts of archived videos.</p>
          </Empty>
        }
      />
    </section>
  )
}

/** Home before anything is archived: what Videos does, where files go, and Add. */
function Welcome({ add }: { add?: () => void }) {
  const [folder, setFolder] = useState<string>()
  useEffect(() => {
    let live = true
    videoAction<VideoSettings>('settings').then(
      (x) => live && setFolder(x.folderName ?? undefined),
      () => {},
    )
    return () => {
      live = false
    }
  }, [])
  return (
    <Empty icon={MonitorPlay} title="Keep the videos you care about">
      <p>
        Paste a link to a YouTube video, channel or playlist with <strong>Add</strong> (or press{' '}
        <kbd>A</kbd>). DevDrive downloads it into your Drive, where it’s yours to watch, search and
        share, even if it leaves YouTube.
      </p>
      <p className="muted">
        Videos are saved to <strong>{folder || 'My Drive / YouTube'}</strong>. You can change this in
        Library settings.
      </p>
      {add && (
        <button className="primary" onClick={add}>
          <Plus /> Add a video or channel
        </button>
      )}
    </Empty>
  )
}

export function Home(p: VideoProps & { query: string }) {
  const [home, setHome] = useState<VideoHome>()
  const load = async () => setHome(await videoAction<VideoHome>('home'))
  useEffect(() => {
    if (!p.query) void p.run(load)
  }, [p.query])
  const act = useAct(p.run, p.notify, load)
  if (p.query) return <Results {...p} />
  if (!home) return <Loading />
  if (!home.archived && !home.sources && !home.continue.length && !home.fresh.length)
    return <Welcome add={p.add} />
  return (
    <>
      <Shelf title="Continue watching" items={home.continue} go={p.go} act={act} />
      <Shelf title="New" items={home.fresh} go={p.go} act={act} />
      {home.channels.length > 0 && (
        <section className="video-channels" aria-label="Channels">
          <h2>Channels</h2>
          <div className="channel-row">
            {home.channels.map((c) => (
              <button
                key={c.id}
                className="channel-chip"
                onClick={() => p.go('/videos/channel/' + c.id)}
              >
                {c.avatar ? (
                  <img src={videoAsset(c.avatar)} alt="" loading="lazy" />
                ) : (
                  <span className="avatar-blank">{c.title.slice(0, 1)}</span>
                )}
                <span className="channel-name">{c.title}</span>
                {c.unwatched > 0 && (
                  <span className="count" aria-label={plural(c.unwatched, 'unwatched video')}>
                    {c.unwatched}
                  </span>
                )}
              </button>
            ))}
          </div>
        </section>
      )}
      <Library {...p} reloadHome={() => void p.run(load)} />
    </>
  )
}
