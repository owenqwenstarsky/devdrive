// Video cards, shelves and the paged grid. A card shows the thumbnail with its length and how much
// has been watched, the title, channel and upload date, and what's happening with the download.
import { useEffect, useRef, useState } from 'react'
import {
  ArchiveRestore,
  Ban,
  Check,
  Download,
  EllipsisVertical,
  ExternalLink,
  FolderOpen,
  ListPlus,
  LoaderCircle,
  MonitorPlay,
  RotateCcw,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { api } from '../../../contracts/src/client'
import { videoAsset, type VideoCard } from '../../../contracts/src/videos'
import { Popover } from '../../../ui/src/Shell'
import { watchUrl } from '../../../youtube/src/urls'
import { ago, compact, date, duration, spokenDuration, stateLabel, watchedFraction } from './format'

/** What a card's menu and buttons can ask for. Each runs the op on the given videos and reloads. */
export type Act = (op: string, ids: string[], extra?: object) => void
export const watchPath = (id: string, playlist?: string) =>
  '/videos/watch/' + id + (playlist ? '/' + playlist : '')
export const downloadUrl = (item: string) => api('download/' + item + '?save')

export function Thumb({ v, wide }: { v: VideoCard; wide?: boolean }) {
  const watched = watchedFraction(v)
  const label = stateLabel(v)
  return (
    <div className={'thumb' + (v.kind === 'short' && !wide ? ' short' : '')}>
      {v.thumb ? (
        <img src={videoAsset(v.thumb)} alt="" loading="lazy" decoding="async" />
      ) : (
        <div className="thumb-blank" aria-hidden>
          <MonitorPlay />
        </div>
      )}
      {v.duration != null && v.duration > 0 && (
        <span className="thumb-length" aria-label={spokenDuration(v.duration)}>
          {duration(v.duration)}
        </span>
      )}
      {label && (
        <span className={'thumb-state' + (v.state === 'failed' ? ' bad' : '')}>
          {v.state === 'downloading' && <LoaderCircle className="spin" />}
          {label}
        </span>
      )}
      {watched > 0 && (
        <span className="thumb-watched" aria-hidden>
          <span style={{ width: watched * 100 + '%' }} />
        </span>
      )}
    </div>
  )
}

/** The actions a card offers for its video, by its state. */
export function actionsOf(v: VideoCard) {
  const out: ('archive' | 'retry' | 'cancel' | 'ignore' | 'unignore' | 'remove' | 'restore')[] = []
  if (v.state === 'listed') out.push('archive')
  if (v.state === 'failed' || v.state === 'deleted') out.push('retry')
  if (v.state === 'queued' || v.state === 'downloading') out.push('cancel')
  if (v.state === 'listed' || v.state === 'failed') out.push('ignore')
  if (v.state === 'ignored') out.push('unignore')
  if (v.state === 'done' && v.mine && v.item) out.push('remove')
  if (v.state === 'done' && v.mine && v.trashed) out.push('restore')
  return out
}

function CardMenu({
  v,
  go,
  act,
  close,
  anchor,
}: {
  v: VideoCard
  go: (url: string) => void
  act: Act
  close: () => void
  anchor: React.RefObject<HTMLButtonElement | null>
}) {
  const actions = actionsOf(v)
  const run = (op: string, extra?: object) => {
    close()
    act(op, [v.id], extra)
  }
  return (
    <Popover label={'Actions for ' + v.title} anchor={anchor} close={close} className="video-menu">
      <section className="menu">
        {v.item && (
          <>
            <button onClick={() => run('watched', { value: !v.progress?.watched })}>
              {v.progress?.watched ? <Undo2 /> : <Check />}
              {v.progress?.watched ? 'Mark as unwatched' : 'Mark as watched'}
            </button>
            <button
              onClick={() => {
                close()
                go('/preview/' + v.item)
              }}
            >
              <FolderOpen /> Open in Drive
            </button>
            <a href={downloadUrl(v.item)} onClick={close}>
              <Download /> Download file
            </a>
          </>
        )}
        {actions.includes('restore') && (
          <button onClick={() => run('restore')}>
            <ArchiveRestore /> Restore from trash
          </button>
        )}
        {actions.includes('archive') && (
          <button onClick={() => run('archive')}>
            <ListPlus /> Archive
          </button>
        )}
        {actions.includes('retry') && (
          <button onClick={() => run('retry')}>
            <RotateCcw /> {v.state === 'deleted' ? 'Archive again' : 'Retry'}
          </button>
        )}
        {actions.includes('cancel') && (
          <button onClick={() => run('cancel')}>
            <X /> Cancel download
          </button>
        )}
        {actions.includes('ignore') && (
          <button onClick={() => run('ignore', { value: true })}>
            <Ban /> Don’t archive
          </button>
        )}
        {actions.includes('unignore') && (
          <button onClick={() => run('ignore', { value: false })}>
            <Undo2 /> Allow archiving
          </button>
        )}
        <a href={watchUrl(v.id)} target="_blank" rel="noreferrer noopener" onClick={close}>
          <ExternalLink /> Open on YouTube
        </a>
        {actions.includes('remove') && (
          <>
            <hr className="menu-divider" />
            <button className="danger" onClick={() => run('remove')}>
              <Trash2 /> Remove from archive
            </button>
          </>
        )}
      </section>
    </Popover>
  )
}

export function VideoCardView({
  v,
  go,
  act,
  playlist,
  selected,
  select,
  hideChannel,
}: {
  v: VideoCard
  go: (url: string) => void
  act: Act
  /** Playlist the card was opened from, so Up next follows it. */
  playlist?: string
  selected?: boolean
  select?: (id: string, on: boolean) => void
  hideChannel?: boolean
}) {
  const [menu, setMenu] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const unwatched = v.item && !v.progress?.watched && !v.progress?.position
  const meta = [
    v.views != null ? compact(v.views) + ' views' : '',
    v.published ? (v.approximate ? '~' : '') + ago(v.published) : '',
  ].filter(Boolean)
  return (
    <article className={'video-card' + (selected ? ' selected' : '')} aria-label={v.title}>
      <button
        className="video-open"
        onClick={() => go(watchPath(v.id, playlist))}
        aria-label={'Watch ' + v.title}
      >
        <Thumb v={v} />
      </button>
      <div className="video-info">
        {select && (
          <input
            type="checkbox"
            aria-label={'Select ' + v.title}
            checked={!!selected}
            onChange={(e) => select(v.id, e.target.checked)}
          />
        )}
        <div className="video-text">
          <h3 title={v.title}>
            {unwatched && <span className="unwatched" aria-label="Unwatched" />}
            <button className="flat video-title" onClick={() => go(watchPath(v.id, playlist))}>
              {v.title}
            </button>
          </h3>
          {!hideChannel && v.channelName && (
            <small>
              {v.channel ? (
                <button className="flat channel-link" onClick={() => go('/videos/channel/' + v.channel)}>
                  {v.channelName}
                </button>
              ) : (
                v.channelName
              )}
            </small>
          )}
          <small title={date(v.published)}>
            {meta.join(' · ')}
            {v.gone && <span className="badge warn">No longer on YouTube</span>}
          </small>
          {v.state === 'failed' && v.error && <small className="video-error">{v.error}</small>}
        </div>
        <span className="anchor">
          <button
            ref={anchor}
            className="flat icon"
            aria-label={'More actions for ' + v.title}
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            <EllipsisVertical />
          </button>
          {menu && <CardMenu v={v} go={go} act={act} close={() => setMenu(false)} anchor={anchor} />}
        </span>
      </div>
      {v.trashed && v.mine && (
        <button className="small video-cta" onClick={() => act('restore', [v.id])}>
          <ArchiveRestore /> Restore
        </button>
      )}
      {!v.item && (v.state === 'listed' || v.state === 'failed' || v.state === 'deleted') && (
        <button
          className="small video-cta"
          onClick={() => act(v.state === 'listed' ? 'archive' : 'retry', [v.id])}
        >
          {v.state === 'listed' ? <ListPlus /> : <RotateCcw />}
          {v.state === 'listed' ? 'Archive' : v.state === 'deleted' ? 'Archive again' : 'Retry'}
        </button>
      )}
    </article>
  )
}

/** A horizontal row of cards with a heading, for Home. */
export function Shelf({
  title,
  items,
  go,
  act,
  action,
}: {
  title: string
  items: VideoCard[]
  go: (url: string) => void
  act: Act
  action?: React.ReactNode
}) {
  if (!items.length) return null
  return (
    <section className="video-shelf" aria-label={title}>
      <div className="row">
        <h2>{title}</h2>
        {action && <span className="end">{action}</span>}
      </div>
      <div className="video-shelf-items">
        {items.map((v) => (
          <VideoCardView key={v.id} v={v} go={go} act={act} />
        ))}
      </div>
    </section>
  )
}

/**
 * The paged grid. More pages load when the end of the grid scrolls into view, and with the Show more
 * button for keyboards and browsers without IntersectionObserver.
 */
/** Past this many cards, the grid renders only the rows near the viewport. */
export const VIRTUAL_AFTER = 300
/** Rows rendered above and below the viewport, in pixels. */
const OVERSCAN = 800
/** A card's height before one has been measured. */
const CARD_GUESS = 320

type Rows = { cols: number; card: number; row: number; start: number; end: number }
/**
 * Which rows of a long grid are near the viewport. Every row is as tall as the tallest card seen so
 * far, so the space above and below the rendered rows is exact. Recomputed on scroll and resize.
 */
export function useRows(grid: React.RefObject<HTMLDivElement | null>, count: number, on: boolean) {
  const [rows, setRows] = useState<Rows>({
    cols: 1,
    card: CARD_GUESS,
    row: CARD_GUESS,
    start: 0,
    end: 12,
  })
  const tallest = useRef(0)
  const measure = useRef(() => {})
  measure.current = () => {
    const el = grid.current
    if (!el) return
    const style = getComputedStyle(el)
    const cols = Math.max(1, style.gridTemplateColumns.split(' ').filter(Boolean).length)
    const gap = parseFloat(style.rowGap) || 0
    for (const c of el.children)
      tallest.current = Math.max(tallest.current, (c as HTMLElement).offsetHeight)
    const card = tallest.current || CARD_GUESS
    const row = card + gap
    const total = Math.ceil(count / cols)
    const top = el.getBoundingClientRect().top
    const start = Math.min(total, Math.max(0, Math.floor((-top - OVERSCAN) / row)))
    const end = Math.min(total, Math.max(start, Math.ceil((window.innerHeight - top + OVERSCAN) / row)))
    setRows((r) =>
      r.cols === cols && r.card === card && r.row === row && r.start === start && r.end === end
        ? r
        : { cols, card, row, start, end },
    )
  }
  useEffect(() => {
    if (!on) return
    let frame = 0
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          measure.current()
        })
    }
    measure.current()
    // Capture catches scrolling in any container, not just the page.
    document.addEventListener('scroll', schedule, { capture: true, passive: true })
    window.addEventListener('resize', schedule)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    if (grid.current) observer?.observe(grid.current)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('scroll', schedule, { capture: true })
      window.removeEventListener('resize', schedule)
      observer?.disconnect()
    }
  }, [on])
  // Newly rendered cards may be taller, and more cards may have loaded.
  useEffect(() => {
    if (on) measure.current()
  }, [on, count, rows.start, rows.end])
  return rows
}

export function VideoGrid({
  items,
  next,
  more,
  go,
  act,
  playlist,
  selection,
  select,
  hideChannel,
  empty,
}: {
  items: VideoCard[]
  next: string | null
  more: () => Promise<void>
  go: (url: string) => void
  act: Act
  playlist?: string
  selection?: Set<string>
  select?: (id: string, on: boolean) => void
  hideChannel?: boolean
  empty?: React.ReactNode
}) {
  const end = useRef<HTMLDivElement>(null),
    grid = useRef<HTMLDivElement>(null)
  const virtual = items.length > VIRTUAL_AFTER
  const w = useRows(grid, items.length, virtual)
  const [loading, setLoading] = useState(false)
  const load = useRef(async () => {})
  load.current = async () => {
    if (!next || loading) return
    setLoading(true)
    try {
      await more()
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    if (!end.current || typeof IntersectionObserver === 'undefined') return
    const o = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void load.current()
      },
      { rootMargin: '600px' },
    )
    o.observe(end.current)
    return () => o.disconnect()
  }, [])
  if (!items.length && !next) return <>{empty}</>
  const rows = Math.ceil(items.length / w.cols)
  const shown = virtual ? items.slice(w.start * w.cols, w.end * w.cols) : items
  return (
    <>
      <div
        ref={grid}
        className={'video-grid' + (virtual ? ' virtual' : '')}
        style={
          virtual
            ? ({
                paddingTop: w.start * w.row,
                paddingBottom: Math.max(0, rows - w.end) * w.row,
                '--row': w.card + 'px',
              } as React.CSSProperties)
            : undefined
        }
      >
        {shown.map((v) => (
          <VideoCardView
            key={v.id}
            v={v}
            go={go}
            act={act}
            playlist={playlist}
            selected={selection?.has(v.id)}
            select={select}
            hideChannel={hideChannel}
          />
        ))}
      </div>
      <div ref={end} className="video-grid-end">
        {next && (
          <button onClick={() => void load.current()} disabled={loading}>
            {loading ? <LoaderCircle className="spin" /> : null} Show more
          </button>
        )}
      </div>
    </>
  )
}
