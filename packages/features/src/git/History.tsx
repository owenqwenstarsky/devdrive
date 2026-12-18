import { ArrowLeft, GitCommitHorizontal, History as HistoryIcon, X, FileCode } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { CommitDetail, History, LogEntry } from '../../../contracts/src/git'
import { Avatar, Empty, Loading, day } from '../../../ui/src/Parts'
import { DiffView } from './DiffView'
import { dayKey } from './model'
import { Ago, BranchSelect, CopyHash, type Ctx } from './parts'

/** Commits listed under the day they were made. */
export function CommitRows({ ctx, log }: { ctx: Ctx; log: LogEntry[] }) {
  const groups: { key: string; date: string; commits: LogEntry[] }[] = []
  for (const c of log) {
    const key = dayKey(c.date)
    const last = groups.at(-1)
    if (last && last.key === key) last.commits.push(c)
    else groups.push({ key, date: c.date, commits: [c] })
  }
  return (
    <div className="commit-groups">
      {groups.map((g, i) => (
        <section key={i}>
          {g.key && (
            <h3 className="commit-day">
              <GitCommitHorizontal /> Commits on {day(g.date)}
            </h3>
          )}
          <div className="rows">
            {g.commits.map((c) => (
              <div key={c.sha + c.hash}>
                <Avatar name={c.author} />
                <div className="main">
                  <button
                    className="row-link"
                    onClick={() => ctx.go(ctx.link({ tab: 'commit', sha: c.sha }))}
                  >
                    {c.subject}
                  </button>
                  <small>
                    {c.author}
                    {c.date && ' committed '}
                    <Ago date={c.date} />
                  </small>
                </div>
                <CopyHash sha={c.sha} hash={c.hash} />
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

/** The Commits tab: a branch's history, or one path's, 50 commits at a time. */
export function Commits({ ctx }: { ctx: Ctx }) {
  const { route } = ctx
  const [page, setPage] = useState<History>()
  const [more, setMore] = useState(false)
  useEffect(() => {
    let live = true
    setPage(undefined)
    void ctx.run(async () => {
      const h = await ctx.call<History>('log', { target: route.branch, path: route.path })
      if (live) setPage(h)
    })
    return () => {
      live = false
    }
  }, [route.branch, route.path])
  if (!ctx.info.branches.length)
    return (
      <Empty icon={HistoryIcon} title="No commits yet" compact>
        {!ctx.readOnly && <p>Push a commit to start the history.</p>}
      </Empty>
    )
  const next = () =>
    ctx.run(async () => {
      if (!page) return
      setMore(true)
      try {
        const h = await ctx.call<History>('log', {
          target: route.branch,
          path: route.path,
          skip: page.log.length,
        })
        setPage({ log: [...page.log, ...h.log], more: h.more })
      } finally {
        setMore(false)
      }
    })
  return (
    <>
      <div className="row wrap repo-toolbar">
        <BranchSelect
          ctx={ctx}
          value={route.branch || ctx.head}
          onChange={(b) =>
            ctx.go(
              ctx.link({
                tab: 'commits',
                branch: b === ctx.head && !route.path ? '' : b,
                path: route.path,
              }),
            )
          }
        />
        {route.path && (
          <span className="chip path-filter">
            <FileCode size={13} /> History of <code>{route.path}</code>
            <button
              className="flat icon"
              aria-label="Show all commits"
              onClick={() => ctx.go(ctx.link({ tab: 'commits', branch: route.branch }))}
            >
              <X size={13} />
            </button>
          </span>
        )}
      </div>
      {!page ? (
        <Loading label="Loading commits…" />
      ) : page.log.length ? (
        <>
          <CommitRows ctx={ctx} log={page.log} />
          {page.more && (
            <button className="load-more" disabled={more} onClick={() => void next()}>
              {more ? 'Loading…' : 'Show older commits'}
            </button>
          )}
        </>
      ) : (
        <Empty icon={HistoryIcon} title="No commits" compact>
          <p>
            {route.path ? 'Nothing on this branch changed this path.' : 'This branch has no commits.'}
          </p>
        </Empty>
      )}
    </>
  )
}

/** One commit: its message, author, parents and changes. */
export function CommitPage({ ctx }: { ctx: Ctx }) {
  const sha = ctx.route.sha || ''
  const [c, setC] = useState<CommitDetail>()
  const [failed, setFailed] = useState('')
  useEffect(() => {
    let live = true
    setC(undefined)
    setFailed('')
    ctx
      .call<CommitDetail>('commit', { commit: sha })
      .then((d) => live && setC(d))
      .catch((e: Error) => live && setFailed(e.message))
    return () => {
      live = false
    }
  }, [sha])
  const back = (
    <button className="small flat back" onClick={() => ctx.go(ctx.link({ tab: 'commits' }))}>
      <ArrowLeft /> All commits
    </button>
  )
  if (failed)
    return (
      <>
        {back}
        <Empty icon={GitCommitHorizontal} title="Commit not found" compact>
          <p>{failed}</p>
        </Empty>
      </>
    )
  if (!c) return <Loading label="Loading commit…" />
  return (
    <div className="commit-page">
      {back}
      <section className="card commit-head">
        <h2>{c.subject}</h2>
        {c.body && <pre className="commit-body">{c.body}</pre>}
        <div className="commit-meta">
          <Avatar name={c.author} />
          <span>
            <strong title={c.email}>{c.author}</strong> committed <Ago date={c.date} />
          </span>
          <span className="end" />
          {c.parents.length > 0 && (
            <span className="parents">
              {c.parents.length === 1 ? 'Parent' : 'Parents'}
              {c.parents.map((p) => (
                <button
                  key={p}
                  className="small flat"
                  onClick={() => ctx.go(ctx.link({ tab: 'commit', sha: p }))}
                >
                  <code>{p.slice(0, 7)}</code>
                </button>
              ))}
            </span>
          )}
          <CopyHash sha={c.sha} hash={c.sha.slice(0, 12)} />
        </div>
      </section>
      <DiffView diff={c.diff} empty="This commit changed no files." />
    </div>
  )
}
