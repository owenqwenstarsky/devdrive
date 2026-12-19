// The Videos section: home and library, search, channel and playlist pages, watching, downloads and
// library settings, under /videos. The header with search, Add and the download status is shared.
import { useEffect, useRef, useState } from 'react'
import { Download, Home as HomeIcon, Pause, Plus, Search, Settings2, TriangleAlert } from 'lucide-react'
import type { Props } from '../App'
import {
  videoAction,
  type SourceInfo,
  type VideoSettings,
  type VideoStatus,
} from '../../../contracts/src/videos'
import { readStored, writeStored } from '../../../ui/src/platform'
import { languagePattern } from '../../../youtube/src/rules'
import { Notice } from '../../../ui/src/Parts'
import { AddDialog } from './AddDialog'
import { ChannelView } from './ChannelPage'
import { DownloadsView } from './Downloads'
import { Home } from './Home'
import { LibrarySettings } from './LibrarySettings'
import { PlaylistView } from './PlaylistPage'
import { Watch } from './Watch'

/** "Downloading 2 · 14 queued", or why downloads are paused. */
export function statusText(x: VideoStatus) {
  if (x.server.paused)
    return x.server.reason === 'botCheck'
      ? 'Paused: YouTube asked to confirm this server isn’t a bot'
      : x.server.reason === 'rateLimited'
        ? 'Paused: YouTube is limiting requests'
        : 'Paused by an administrator'
  if (x.paused) return 'Your downloads are paused'
  const parts = [
    x.active ? 'Downloading ' + x.active : '',
    x.queued ? x.queued + ' queued' : '',
    x.failed ? x.failed + ' failed' : '',
  ]
  return parts.filter(Boolean).join(' · ')
}
const typing = (e: KeyboardEvent) =>
  !!(e.target as HTMLElement | null)?.closest?.(
    'input, textarea, select, [contenteditable=""], [contenteditable="true"]',
  )

/** Where to go after adding a channel or playlist. */
export const sourcePath = (x: SourceInfo) =>
  x.remote
    ? '/videos/' + (x.kind === 'channel' ? 'channel/' : 'playlist/') + x.remote
    : '/videos/downloads'

export type VideoProps = Props & {
  /** Shows a short message at the bottom of the page, with an optional action such as Undo. */
  notify: (message: string, action?: { label: string; run: () => void }) => void
  /** Opens the Add dialog. */
  add?: () => void
}

function Header({
  go,
  run,
  s,
  page,
  query,
  notify,
  added,
  adding,
  setAdding,
}: Props & {
  page: string
  query: string
  notify: VideoProps['notify']
  added: () => void
  adding: boolean
  setAdding: (on: boolean) => void
}) {
  const [q, setQ] = useState(query),
    [status, setStatus] = useState<VideoStatus>()
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    const load = () =>
      videoAction<VideoStatus>('status').then(
        (x) => live.current && setStatus(x),
        () => {},
      )
    void load()
    const timer = setInterval(() => document.visibilityState === 'visible' && void load(), 15000)
    const key = (e: KeyboardEvent) => {
      if (
        e.key !== 'a' ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        typing(e) ||
        document.querySelector('dialog[open]')
      )
        return
      e.preventDefault()
      setAdding(true)
    }
    window.addEventListener('keydown', key)
    return () => {
      live.current = false
      clearInterval(timer)
      window.removeEventListener('keydown', key)
    }
  }, [])
  const text = status ? statusText(status) : ''
  const tabs: [string, string, typeof HomeIcon][] = [
    ['', 'Home', HomeIcon],
    ['downloads', 'Downloads', Download],
    ['settings', 'Library settings', Settings2],
  ]
  return (
    <header className="videos-head">
      <nav className="videos-tabs" aria-label="Videos">
        {tabs.map(([p, label, Icon]) => (
          <button
            key={p}
            className={page === p ? 'active' : ''}
            aria-current={page === p ? 'page' : undefined}
            onClick={() => go('/videos' + (p ? '/' + p : ''))}
          >
            <Icon /> {label}
          </button>
        ))}
      </nav>
      <form
        role="search"
        className="videos-search"
        onSubmit={(e) => {
          e.preventDefault()
          if (q.trim()) go('/videos/search/' + encodeURIComponent(q.trim()))
        }}
      >
        <Search aria-hidden />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search titles, descriptions and what was said"
          aria-label="Search videos"
        />
      </form>
      {text && (
        <button
          className={'status-pill' + (status?.server.paused || status?.paused ? ' warn' : '')}
          onClick={() => go('/videos/downloads')}
        >
          {status?.server.paused ? <TriangleAlert /> : status?.paused ? <Pause /> : <Download />}
          {text}
        </button>
      )}
      <button className="primary" onClick={() => setAdding(true)} aria-keyshortcuts="a">
        <Plus /> Add
      </button>
      {adding && (
        <AddDialog
          s={s}
          run={run}
          close={() => setAdding(false)}
          done={(r) => {
            if (r.video) notify('Archiving “' + r.video.title + '”')
            if (r.source) {
              notify(
                r.existing
                  ? 'You already archive this. Here are its settings.'
                  : 'Archiving from ' + (r.source.title || 'the ' + r.source.kind),
              )
              go(sourcePath(r.source))
            }
            added()
          }}
        />
      )}
    </header>
  )
}

/** English plus the browser's languages, as subtitle codes: ['en', 'de'] for a German browser. */
export function browserLangs(
  list: readonly string[] = typeof navigator === 'undefined' ? [] : (navigator.languages ?? []),
) {
  const codes = ['en', ...list.map((l) => l.split('-')[0].toLowerCase())]
  return [...new Set(codes)].filter((c) => languagePattern.test(c)).slice(0, 3)
}
/**
 * The first time someone opens Videos, their subtitle languages start as English plus the browser's
 * languages. Checked once a session; failures are ignored, since the server default is English.
 */
export async function firstRun() {
  if (readStored('videos.firstRun', 'session')) return
  writeStored('videos.firstRun', '1', 'session')
  const settings = await videoAction<VideoSettings>('settings')
  if (settings.saved !== false) return
  const subLangs = browserLangs()
  if (subLangs.join() !== settings.subLangs.join()) await videoAction('saveSettings', { subLangs })
}

export function Videos(props: Props) {
  const { parts } = props
  useEffect(() => {
    firstRun().catch(() => {})
  }, [])
  const [page = '', a, b] = parts.slice(1)
  const [message, setMessage] = useState<{
    text: string
    n: number
    action?: { label: string; run: () => void }
  }>()
  const [version, bump] = useState(0),
    [adding, setAdding] = useState(false)
  const notify: VideoProps['notify'] = (text, action) =>
    setMessage((m) => ({ text, action, n: (m?.n ?? 0) + 1 }))
  const query = page === 'search' && a ? decodeURIComponent(a) : ''
  const p: VideoProps = { ...props, notify, add: () => setAdding(true) }
  const tab = ['downloads', 'settings'].includes(page)
    ? page
    : page === '' || page === 'search'
      ? ''
      : 'other'
  return (
    <main className="videos">
      <Header
        {...props}
        page={tab}
        query={query}
        notify={notify}
        added={() => bump((n) => n + 1)}
        adding={adding}
        setAdding={setAdding}
        key={query}
      />
      {page === 'watch' && a ? (
        <Watch {...p} id={a} playlist={b} key={a + (b ?? '') + version} />
      ) : page === 'channel' && a ? (
        <ChannelView {...p} id={a} key={a + version} />
      ) : page === 'playlist' && a ? (
        <PlaylistView {...p} id={a} key={a + version} />
      ) : page === 'downloads' ? (
        <DownloadsView {...p} key={version} />
      ) : page === 'settings' ? (
        <LibrarySettings {...p} />
      ) : (
        <Home {...p} query={query} key={query + version} />
      )}
      {message && (
        <Notice key={message.n} close={() => setMessage(undefined)} action={message.action}>
          {message.text}
        </Notice>
      )}
    </main>
  )
}
