import {
  ArrowRight,
  ArrowUp,
  CircleCheck,
  FileCode,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  MessageSquare,
  Plus,
  Trash2,
  TriangleAlert,
  Undo2,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { action, detail, type Detail } from '../../../contracts/src/client'
import type { QueueState, Review } from '../../../contracts/src/git'
import { Avatar, Empty, Loading } from '../../../ui/src/Parts'
import { Confirm, Dialog } from '../../../ui/src/Shell'
import { parseDiff } from './diff'
import { DiffView } from './DiffView'
import { CommitRows } from './History'
import { Ago, type Ctx } from './parts'

type Filter = 'open' | 'merged' | 'closed'
const stateOf = (q: QueueState): Filter => (q.merged ? 'merged' : q.closed ? 'closed' : 'open')
const filters: [Filter, string][] = [
  ['open', 'Open'],
  ['merged', 'Merged'],
  ['closed', 'Closed'],
]

/** Asks before deleting a branch, then deletes it. */
export function DeleteBranch({
  ctx,
  name,
  sha,
  close,
  done,
}: {
  ctx: Ctx
  name: string
  sha?: string
  close: () => void
  done: () => Promise<void> | void
}) {
  return (
    <Confirm
      title="Delete branch?"
      confirm="Delete branch"
      danger
      close={close}
      onConfirm={() =>
        void ctx.run(async () => {
          await ctx.call('delete-branch', { source: name, a: sha || '' })
          await done()
        })
      }
    >
      <p>
        The branch <code>{name}</code> will be removed from the repository. Commits that were merged stay
        in history; anyone with a clone can push it again.
      </p>
    </Confirm>
  )
}

function Discussion({ ctx, q }: { ctx: Ctx; q: QueueState }) {
  const [d, setD] = useState<Detail>()
  useEffect(() => {
    let live = true
    void detail(ctx.x.id)
      .then((v) => live && setD(v))
      .catch(() => live && setD({ head: 0, comments: [], grants: [], revisions: [] }))
    return () => {
      live = false
    }
  }, [q.id])
  const items = d?.comments.filter((c) => c.anchor === 'queue/' + q.id && !c.deleted) || []
  if (!d) return <Loading label="Loading discussion…" />
  return (
    <section className="comments">
      {items.map((c) => (
        <div className="comment" key={c.id}>
          <Avatar name={c.author} />
          <div>
            <div className="row comment-meta">
              <strong>{c.author}</strong>
              <small>
                <Ago date={c.created} />
              </small>
            </div>
            <p className="comment-text">{c.text}</p>
          </div>
        </div>
      ))}
      {!items.length && <p className="muted">No comments yet. Start the discussion below.</p>}
      {ctx.x.level > 1 || ctx.x.comment ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const f = e.currentTarget
            const value = String(new FormData(f).get('text') || '').trim()
            if (!value) return
            void ctx.run(async () => {
              await action('comment', { id: ctx.x.id, anchor: 'queue/' + q.id, value })
              setD(await detail(ctx.x.id))
              f.reset()
            })
          }}
        >
          <textarea
            name="text"
            required
            aria-label="Comment"
            placeholder="Leave a comment"
            onKeyDown={(e) => {
              // ⌘↩ or Ctrl+↩ sends, as in most review tools.
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                e.currentTarget.form?.requestSubmit()
              }
            }}
          />
          <div className="row">
            <small>⌘↩ to send</small>
            <button className="primary end">Comment</button>
          </div>
        </form>
      ) : null}
    </section>
  )
}

function EntryView({ ctx, q, first }: { ctx: Ctx; q: QueueState; first: boolean }) {
  const [review, setReview] = useState<Review>()
  const [failed, setFailed] = useState('')
  const [tab, setTab] = useState<'files' | 'commits' | 'discussion'>('files')
  const [strategy, setStrategy] = useState('merge')
  const [removing, setRemoving] = useState(false)
  const state = stateOf(q)
  useEffect(() => {
    let live = true
    setReview(undefined)
    setFailed('')
    setTab('files')
    ctx
      .call<Review>('review', { entry: q.id })
      .then((r) => live && setReview(r))
      .catch((e: Error) => live && setFailed(e.message))
    return () => {
      live = false
    }
  }, [q.id, q.merged, q.closed])
  const files = useMemo(() => (review ? parseDiff(review.diff).length : 0), [review])
  const upToDate = !!review && review.a === review.b
  const sourceExists = ctx.info.branches.includes(q.source)
  // Keep this entry in view while it moves between the open, merged and closed lists.
  const pin = () => {
    if (ctx.route.entry !== q.number) ctx.go(ctx.link({ tab: 'queue', entry: q.number }))
  }
  const act = (op: string) =>
    ctx.run(async () => {
      pin()
      await ctx.call(op, { entry: q.id })
      await ctx.reload()
    })
  return (
    <main>
      <div className="entry-head">
        <div>
          <h2>
            {q.title} <span className="muted">#{q.number}</span>
          </h2>
          <div className="branch-flow">
            <span className={'badge state ' + state}>
              {state === 'merged' ? (
                <GitMerge />
              ) : state === 'closed' ? (
                <GitPullRequestClosed />
              ) : (
                <GitPullRequest />
              )}
              {state === 'merged' ? 'Merged' : state === 'closed' ? 'Closed' : 'Open'}
            </span>
            <code>{q.source}</code>
            <ArrowRight />
            <code>{q.target}</code>
            {(q.authorName || q.created) && (
              <small>
                {q.authorName && 'Queued by ' + q.authorName}
                {q.authorName && q.created ? ' ' : ''}
                {q.created && <Ago date={q.created} />}
              </small>
            )}
          </div>
        </div>
        {ctx.canWrite && state === 'open' && (
          <div className="actions">
            {!first && (
              <button className="small" onClick={() => void act('raise')}>
                <ArrowUp /> Move up
              </button>
            )}
            <button className="small" onClick={() => void act('close')}>
              <GitPullRequestClosed /> Close
            </button>
          </div>
        )}
        {ctx.canWrite && state === 'closed' && (
          <button className="small" onClick={() => void act('reopen')}>
            <Undo2 /> Reopen
          </button>
        )}
      </div>
      {q.description && <p className="entry-description">{q.description}</p>}
      {failed ? (
        <div className="merge-box">
          <span className="badge bad">
            <TriangleAlert /> {failed}
          </span>
        </div>
      ) : !review ? (
        <Loading label="Loading changes…" />
      ) : (
        <>
          <div className="merge-box">
            {state === 'merged' ? (
              <>
                <span className="badge accent">
                  <GitMerge /> Merged into {q.target}
                </span>
                <button
                  className="small flat"
                  onClick={() => ctx.go(ctx.link({ tab: 'commit', sha: q.merged! }))}
                >
                  <code>{q.merged!.slice(0, 7)}</code>
                </button>
                {ctx.canWrite && sourceExists && q.source !== ctx.head && (
                  <button className="small end" onClick={() => setRemoving(true)}>
                    <Trash2 /> Delete branch {q.source}
                  </button>
                )}
              </>
            ) : state === 'closed' ? (
              <span className="badge">
                <GitPullRequestClosed /> Closed without merging
              </span>
            ) : review.conflict ? (
              <span className="badge bad">
                <TriangleAlert /> Conflicts must be resolved locally
              </span>
            ) : upToDate ? (
              <span className="badge">Up to date: nothing to merge</span>
            ) : (
              <span className="badge ok">
                <CircleCheck /> No conflicts. Ready to merge.
              </span>
            )}
            {state === 'open' && ctx.canWrite && (
              <div className="actions">
                <select
                  aria-label="Merge strategy"
                  value={strategy}
                  onChange={(e) => setStrategy(e.target.value)}
                >
                  <option value="merge">Merge commit</option>
                  <option value="squash">Squash and merge</option>
                </select>
                <button
                  disabled={review.conflict || upToDate}
                  className="primary"
                  onClick={() =>
                    void ctx.run(async () => {
                      pin()
                      try {
                        await ctx.call('merge', { entry: q.id, a: review.a, b: review.b, strategy })
                      } finally {
                        await ctx.reload()
                      }
                    })
                  }
                >
                  <GitMerge /> Merge
                </button>
              </div>
            )}
          </div>
          {state === 'open' && review.conflict && (
            <pre className="conflict-help">
              git fetch origin{'\n'}git switch {q.source}
              {'\n'}git merge origin/{q.target}
              {'\n'}# resolve the conflicts, commit, then{'\n'}git push
            </pre>
          )}
          <nav className="review-tabs" aria-label="Review">
            <button className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}>
              <FileCode /> Files changed <span className="count">{files}</span>
            </button>
            {review.commits && (
              <button className={tab === 'commits' ? 'active' : ''} onClick={() => setTab('commits')}>
                <GitCommitHorizontal /> Commits <span className="count">{review.commits.length}</span>
              </button>
            )}
            <button
              className={tab === 'discussion' ? 'active' : ''}
              onClick={() => setTab('discussion')}
            >
              <MessageSquare /> Discussion
            </button>
          </nav>
          {tab === 'discussion' ? (
            <Discussion ctx={ctx} q={q} />
          ) : tab === 'commits' && review.commits ? (
            review.commits.length ? (
              <CommitRows ctx={ctx} log={review.commits} />
            ) : (
              <p className="muted">No commits to merge.</p>
            )
          ) : (
            <DiffView
              diff={review.diff}
              empty={
                state === 'open' ? 'Nothing to merge: the branches have the same files.' : 'No changes.'
              }
              open={
                state === 'open' && sourceExists
                  ? (path) => ctx.go(ctx.link({ tab: 'code', branch: q.source, path }))
                  : undefined
              }
            />
          )}
        </>
      )}
      {removing && (
        <DeleteBranch ctx={ctx} name={q.source} close={() => setRemoving(false)} done={ctx.reload} />
      )}
    </main>
  )
}

/** The Merge queue tab. */
export function Queue({ ctx }: { ctx: Ctx }) {
  const { info, route } = ctx
  const chosen = route.entry ? info.queue.find((t) => t.number === route.entry) : undefined
  const [filter, setFilter] = useState<Filter>(chosen ? stateOf(chosen) : 'open')
  // Opening an entry by its address, or merging or closing it, shows the list it is now in.
  useEffect(() => {
    if (chosen) setFilter(stateOf(chosen))
  }, [chosen?.number, chosen && stateOf(chosen)])
  const counts = { open: 0, merged: 0, closed: 0 }
  for (const t of info.queue) counts[stateOf(t)]++
  const list = info.queue.filter((t) => stateOf(t) === filter)
  const q = chosen && stateOf(chosen) === filter ? chosen : list[0]
  const openList = info.queue.filter((t) => stateOf(t) === 'open')
  return (
    <div className="split queue">
      <aside>
        <div className="queue-head">
          <h2>Merge queue</h2>
          {ctx.canWrite && (
            <button className="small secondary" onClick={() => ctx.queueChanges()}>
              <Plus /> Queue
            </button>
          )}
        </div>
        <div className="segmented" role="group" aria-label="Queue filter">
          {filters.map(([f, label]) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {label}
              {counts[f] > 0 && <span className="count">{counts[f]}</span>}
            </button>
          ))}
        </div>
        {list.map((t, i) => (
          <button
            key={t.id}
            className={t === q ? 'chosen' : ''}
            onClick={() => ctx.go(ctx.link({ tab: 'queue', entry: t.number }))}
          >
            {filter === 'open' ? (
              <span className="position" aria-label={'Position ' + (i + 1)}>
                {i + 1}
              </span>
            ) : filter === 'merged' ? (
              <GitMerge />
            ) : (
              <GitPullRequestClosed />
            )}
            <span>
              <span>
                {t.title} <span className="muted">#{t.number}</span>
              </span>
              <small>
                {t.source} → {t.target}
              </small>
            </span>
          </button>
        ))}
        {!list.length && (
          <p className="hint">
            {filter === 'open'
              ? 'Nothing is queued.'
              : filter === 'merged'
                ? 'No merged changes yet.'
                : 'Nothing was closed.'}
          </p>
        )}
      </aside>
      {q ? (
        <EntryView key={q.id} ctx={ctx} q={q} first={openList[0]?.id === q.id} />
      ) : (
        <main>
          <Empty
            icon={GitMerge}
            title={
              filter === 'open'
                ? 'Nothing queued'
                : filter === 'merged'
                  ? 'No merged changes'
                  : 'Nothing closed'
            }
            compact
          >
            <p>Queue a branch to review its changes and merge it into a target branch.</p>
            {ctx.canWrite && filter === 'open' && info.branches.length > 1 && (
              <button className="primary" onClick={() => ctx.queueChanges()}>
                <Plus /> Queue changes
              </button>
            )}
          </Empty>
        </main>
      )}
    </div>
  )
}

/** Queue changes: pick the branches and describe them. */
export function QueueDialog({ ctx, source, close }: { ctx: Ctx; source?: string; close: () => void }) {
  const { info } = ctx
  const [target, setTarget] = useState(ctx.head)
  const [from, setFrom] = useState(
    source && source !== ctx.head ? source : (info.branches.find((b) => b !== ctx.head) ?? ''),
  )
  const same = !!from && from === target
  return (
    <Dialog title="Queue changes" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const data = Object.fromEntries(new FormData(e.currentTarget))
          void ctx.run(async () => {
            const entry = await ctx.call<QueueState>('queue', data)
            close()
            await ctx.reload()
            ctx.go(ctx.link({ tab: 'queue', entry: entry.number }))
          })
        }}
      >
        <div className="row queue-branches">
          <label className="grow">
            From branch
            <select required name="source" value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">Choose branch</option>
              {info.branches.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </label>
          <ArrowRight aria-hidden />
          <span className="sr-only">merges into</span>
          <label className="grow">
            Into branch
            <select required name="target" value={target} onChange={(e) => setTarget(e.target.value)}>
              {info.branches.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </label>
        </div>
        {same && (
          <p className="field-error" role="alert">
            Choose two different branches.
          </p>
        )}
        <label>
          Title
          <input name="title" maxLength={180} placeholder="Defaults to the latest commit’s title" />
        </label>
        <label>
          Description
          <textarea name="description" maxLength={8000} placeholder="Optional context for reviewers" />
        </label>
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={same || !from}>
            Queue changes
          </button>
        </div>
      </form>
    </Dialog>
  )
}
