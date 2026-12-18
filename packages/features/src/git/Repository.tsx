import {
  ChevronDown,
  Code2,
  GitBranch,
  GitMerge,
  History,
  Lock,
  Settings,
  Share2,
  Tag,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Open } from '../App'
import { request } from '../../../contracts/src/client'
import type { Browse } from '../../../contracts/src/git'
import { Loading, useInstanceOrigin } from '../../../ui/src/Parts'
import { Popover } from '../../../ui/src/Shell'
import { Files, Finder } from './Files'
import { CommitPage, Commits } from './History'
import { href, parseRoute, type Tab } from './model'
import { CloneBox, type Ctx } from './parts'
import { Queue, QueueDialog } from './Queue'
import { Branches, Releases, RepoSettings } from './Refs'

/** The SSH clone address: the server's host on port 2222, as the Git service listens. */
export function sshUrl(origin: string, remote: string) {
  try {
    return 'ssh://git@' + new URL(origin).hostname + ':2222/' + remote
  } catch {
    return undefined
  }
}
/** Whether a key press belongs to a field, where single-letter shortcuts must not fire. */
const typing = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null
  return !!t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName))
}

export function Repository({ x, go, run, parts, share }: Open) {
  const route = parseRoute(parts)
  const root = '/repositories/' + x.id
  const origin = useInstanceOrigin()
  const [info, setInfo] = useState<Browse>()
  const [busy, setBusy] = useState(false)
  const [finder, setFinder] = useState(false)
  const [queueing, setQueueing] = useState<{ source?: string }>()
  const [cloneMenu, setCloneMenu] = useState(false)
  const cloneButton = useRef<HTMLButtonElement>(null)
  const seq = useRef(0)
  const call = <T,>(op: string, data: object = {}) => request<T>('git', { id: x.id, op, ...data })
  // Files are browsed by branch and path; the other tabs keep what was last loaded.
  const target = route.tab === 'code' ? { target: route.branch, path: route.path } : null
  const last = useRef({ target: '', path: '' })
  async function load(want = last.current) {
    last.current = want
    const n = ++seq.current
    setBusy(true)
    try {
      const next = await call<Browse>('browse', want)
      if (n === seq.current) setInfo(next)
    } finally {
      if (n === seq.current) setBusy(false)
    }
  }
  useEffect(() => {
    if (target || !info) void run(() => load(target ?? undefined))
  }, [target?.target, target?.path, route.tab === 'code'])
  // T opens the file finder, as on other code hosts.
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== 't' || e.metaKey || e.ctrlKey || e.altKey || typing(e)) return
      if (!info?.branches.length || document.querySelector('dialog[open]')) return
      e.preventDefault()
      setFinder(true)
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [info?.branches.length])
  if (!info)
    return (
      <main>
        <Loading label="Opening repository…" />
      </main>
    )
  const readOnly = !!info.repo.readOnly
  const head = info.head ?? (info.branches.includes('main') ? 'main' : (info.current ?? ''))
  const ctx: Ctx = {
    x,
    info,
    route,
    root,
    go,
    run,
    call,
    reload: () => load(),
    // A path is always read on a named branch, so its address never has an empty segment.
    link: (r) => href(root, r.path && !r.branch ? { ...r, branch: info.current ?? '' } : r),
    branch: info.current ?? '',
    head,
    readOnly,
    busy,
    canWrite: !readOnly && x.level > 1,
    canManage: !readOnly && x.level === 3,
    clone: {
      https: origin + '/git/' + info.repo.remote,
      ssh: info.ssh ? sshUrl(origin, info.repo.remote) : undefined,
    },
    queueChanges: (source) => setQueueing({ source }),
  }
  // Read-only repositories have no merge queue or settings; their addresses show the code.
  const tab: Tab = readOnly && ['queue', 'settings'].includes(route.tab) ? 'code' : route.tab
  const open = info.queue.filter((q) => !q.merged && !q.closed).length
  const tabs: [Tab, string, LucideIcon, number?][] = [
    ['code', 'Code', Code2],
    ['commits', 'Commits', History],
    ...(readOnly ? [] : [['queue', 'Merge queue', GitMerge, open] as [Tab, string, LucideIcon, number]]),
    ['branches', 'Branches', GitBranch, info.branches.length],
    readOnly
      ? ['releases', 'Tags', Tag, info.tags.length]
      : ['releases', 'Releases', Tag, info.releases.length],
    ...(readOnly ? [] : [['settings', 'Settings', Settings] as [Tab, string, LucideIcon]]),
  ]
  const current = tab === 'commit' ? 'commits' : tab
  return (
    <main className={'repository' + (busy ? ' busy' : '')} aria-busy={busy}>
      <div className="row wrap repo-heading">
        <GitBranch />
        <h1>{x.name}</h1>
        {readOnly ? (
          <span className="badge" title="Found in a mounted folder. Browse and clone only.">
            <Lock /> Read-only
          </span>
        ) : (
          <span className="badge">
            <Lock /> Private
          </span>
        )}
        {info.repo.protected && <span className="badge accent">Protected</span>}
        <span className="end" />
        <span className="popover-anchor">
          <button
            ref={cloneButton}
            className="primary"
            aria-expanded={cloneMenu}
            onClick={() => setCloneMenu(!cloneMenu)}
          >
            <Code2 /> Clone <ChevronDown />
          </button>
          {cloneMenu && (
            <Popover
              label="Clone"
              anchor={cloneButton}
              close={() => setCloneMenu(false)}
              className="clone-menu"
            >
              <h3>Clone this repository</h3>
              <CloneBox ctx={ctx} />
            </Popover>
          )}
        </span>
        {x.level === 3 && (
          <button onClick={() => share(x)}>
            <Share2 /> Share
          </button>
        )}
      </div>
      <nav className="repo-tabs" aria-label="Repository">
        {tabs.map(([t, label, Icon, count]) => (
          <button
            key={t}
            aria-current={current === t ? 'page' : undefined}
            className={current === t ? 'active' : ''}
            onClick={() => go(href(root, { tab: t }))}
          >
            <Icon />
            {label}
            {!!count && <span className="count">{count}</span>}
          </button>
        ))}
      </nav>
      {tab === 'queue' ? (
        <Queue ctx={ctx} />
      ) : tab === 'commits' ? (
        <Commits ctx={ctx} />
      ) : tab === 'commit' ? (
        <CommitPage ctx={ctx} />
      ) : tab === 'branches' ? (
        <Branches ctx={ctx} />
      ) : tab === 'releases' ? (
        <Releases ctx={ctx} />
      ) : tab === 'settings' ? (
        <RepoSettings ctx={ctx} />
      ) : (
        <Files ctx={ctx} openFinder={() => setFinder(true)} />
      )}
      {finder && <Finder ctx={ctx} close={() => setFinder(false)} />}
      {queueing && (
        <QueueDialog ctx={ctx} source={queueing.source} close={() => setQueueing(undefined)} />
      )}
    </main>
  )
}
