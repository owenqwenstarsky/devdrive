// Review threads panel. Lists discussions anchored to content (highlighted through the editor's
// anchor adapter), file-wide discussions and unplaced ones (legacy quote-only comments and threads
// whose content was deleted). Supports reply, resolve/reopen, assign, edit, delete, attaching an
// unplaced thread to the current selection, filters and ?comment=<id> deep links.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, Link2, MessageSquarePlus, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import {
  action,
  RequestError,
  type Capabilities,
  type CommentInfo,
  type CommentTarget,
  type Member,
} from '../../../contracts/src/client'
import { Avatar, when } from '../../../ui/src/Parts'
import type { AnchorAdapter, EditorHost } from '../session/types'
import { Composer } from './Composer'
import { onCommentRequest, takeCommentRequest } from './compose'

export type ThreadsProps = {
  host: EditorHost
  comments: CommentInfo[]
  caps: Capabilities
  members: Member[]
  anchors: AnchorAdapter | null
  /** Head revision the editor shows (comments anchored to unsaved content need a save first). */
  head: number
  reload: () => Promise<void>
  /**
   * Make the current content shareable before anchoring to it: save a version (or flush a live
   * session). Resolves once `head` is current.
   */
  flush: () => Promise<void>
}

export type ThreadKind = 'placed' | 'general' | 'unplaced'
export type Thread = {
  root: CommentInfo
  replies: CommentInfo[]
  kind: ThreadKind
  label: string
}
export type Filter = 'open' | 'resolved' | 'mine' | 'assigned' | 'mentions'
export const filters: { id: Filter; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'mine', label: 'Mine' },
  { id: 'assigned', label: 'Assigned to me' },
  { id: 'mentions', label: 'Mentions' },
]

/** Group comments into threads and place them with the anchor adapter. Git discussions are excluded. */
export function buildThreads(
  comments: readonly CommentInfo[],
  resolve?: (t: CommentTarget) => { placed: boolean; label: string },
): Thread[] {
  const replies = new Map<string, CommentInfo[]>()
  for (const c of comments) if (c.thread) replies.set(c.thread, [...(replies.get(c.thread) ?? []), c])
  const out: Thread[] = []
  for (const root of comments) {
    if (root.thread || root.anchor.startsWith('queue/')) continue
    const list = (replies.get(root.id) ?? []).slice().sort((a, b) => a.created.localeCompare(b.created))
    // A deleted comment with nothing after it disappears; otherwise it keeps its place.
    if (root.deleted && list.every((r) => r.deleted)) continue
    let kind: ThreadKind, label: string
    if (root.target) {
      const r = resolve?.(root.target) ?? { placed: true, label: targetLabel(root.target) }
      kind = r.placed ? 'placed' : 'unplaced'
      label = r.label || targetLabel(root.target)
    } else if (!root.anchor || root.anchor === 'Document') {
      kind = 'general'
      label = 'Whole file'
    } else {
      kind = 'unplaced'
      label = '“' + root.anchor + '”'
    }
    out.push({ root, replies: list, kind, label })
  }
  return out.sort((a, b) => a.root.created.localeCompare(b.root.created))
}

export function targetLabel(t: CommentTarget) {
  if (t.kind === 'doc') return '“' + (t.quote.length > 80 ? t.quote.slice(0, 80) + '…' : t.quote) + '”'
  if (t.kind === 'sheet') return 'Cell range'
  return t.quote ? '“' + t.quote.slice(0, 80) + '”' : t.object ? 'Slide object' : 'Slide'
}

export function filterThreads(threads: readonly Thread[], filter: Filter, me: string) {
  const all = (t: Thread) => [t.root, ...t.replies]
  switch (filter) {
    case 'open':
      return threads.filter((t) => !t.root.resolved)
    case 'resolved':
      return threads.filter((t) => !!t.root.resolved)
    case 'mine':
      return threads.filter((t) => all(t).some((c) => c.authorId === me))
    case 'assigned':
      return threads.filter((t) => t.root.assignee === me && !t.root.resolved)
    case 'mentions':
      return threads.filter((t) => all(t).some((c) => c.mentions.includes(me)))
  }
}

/** The thread root for a ?comment= ID (root or reply). */
export function threadFor(threads: readonly Thread[], id: string | null) {
  if (!id) return undefined
  return threads.find((t) => t.root.id === id || t.replies.some((r) => r.id === id))
}

const readLink = () =>
  typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('comment')
function writeLink(id: string | null) {
  if (typeof history === 'undefined') return
  const url = new URL(location.href)
  if (id) url.searchParams.set('comment', id)
  else url.searchParams.delete('comment')
  history.replaceState(history.state, '', url.pathname + url.search + url.hash)
}

function message(e: unknown) {
  if (e instanceof RequestError) {
    if (e.code === 'stale_head') return 'This file changed. Save a version, then comment again.'
    if (e.code === 'forbidden') return 'You can no longer comment on this file.'
    return e.message
  }
  return (e as Error)?.message || 'Something went wrong'
}

export function Threads({ host, comments, caps, members, anchors, head, reload, flush }: ThreadsProps) {
  const me = host.state.me.id
  const [filter, setFilter] = useState<Filter>('open')
  const [active, setActive] = useState<string | null>(readLink)
  const [drafting, setDrafting] = useState<{ target: CommentTarget | null; quote?: string } | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [replying, setReplying] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const headRef = useRef(head)
  headRef.current = head
  const cards = useRef(new Map<string, HTMLElement>())
  const linked = useRef(false)

  const names = useMemo(() => new Map(members.map((m) => [m.id, m.handle])), [members])
  const assignable = useMemo(() => members.filter((m) => m.comment), [members])
  const threads = useMemo(
    () => buildThreads(comments, anchors ? (t) => anchors.resolve(t) : undefined),
    [comments, anchors],
  )
  const counts = useMemo(
    () =>
      Object.fromEntries(filters.map((f) => [f.id, filterThreads(threads, f.id, me).length])) as Record<
        Filter,
        number
      >,
    [threads, me],
  )
  const shown = filterThreads(threads, filter, me)
  const groups: { kind: ThreadKind; title: string; list: Thread[] }[] = [
    { kind: 'placed', title: 'In this file', list: shown.filter((t) => t.kind === 'placed') },
    { kind: 'general', title: 'Whole file', list: shown.filter((t) => t.kind === 'general') },
    { kind: 'unplaced', title: 'Unplaced', list: shown.filter((t) => t.kind === 'unplaced') },
  ]

  const select = useCallback(
    (t: Thread | undefined, reveal = true) => {
      const id = t?.root.id ?? null
      setActive(id)
      writeLink(id)
      if (t && reveal && t.kind === 'placed' && t.root.target) anchors?.reveal(t.root.target)
    },
    [anchors],
  )

  // Deep link: select and reveal the linked thread once comments are loaded.
  useEffect(() => {
    if (linked.current) return
    const t = threadFor(threads, readLink())
    if (!t) return
    linked.current = true
    if (t.root.resolved) setFilter('resolved')
    select(t)
    requestAnimationFrame(() => cards.current.get(t.root.id)?.scrollIntoView?.({ block: 'nearest' }))
  }, [threads, select])

  // Highlight placed, open threads in the content; the active one is emphasized.
  useEffect(() => {
    anchors?.highlight?.(
      threads
        .filter((t) => t.kind === 'placed' && !t.root.resolved && t.root.target)
        .map((t) => ({ id: t.root.id, target: t.root.target!, active: t.root.id === active })),
    )
  }, [anchors, threads, active])
  useEffect(() => () => anchors?.highlight?.([]), [anchors])

  async function run(fn: () => Promise<unknown>) {
    setNotice('')
    try {
      await fn()
      await reload()
    } catch (e) {
      setNotice(message(e))
      throw e
    }
  }

  /** Post against current content: make it shareable first, retry once if the head moved. */
  async function anchored<T>(send: (base: number) => Promise<T>) {
    await flush()
    try {
      return await send(headRef.current)
    } catch (e) {
      if (!(e instanceof RequestError && e.code === 'stale_head')) throw e
      await flush()
      await reload()
      const latest = (e.details?.head as number | undefined) ?? headRef.current
      return send(Math.max(latest, headRef.current))
    }
  }

  function startComment() {
    const target = anchors?.capture() ?? null
    setDrafting({
      target,
      quote: target?.kind === 'doc' ? target.quote : target ? anchors?.resolve(target).label : undefined,
    })
  }

  // Insert › Comment: open the composer on the current selection, now or once mounted.
  const startRef = useRef(startComment)
  startRef.current = startComment
  useEffect(() => {
    const take = () => {
      if (takeCommentRequest() && caps.comment) startRef.current()
    }
    take()
    return onCommentRequest(take)
  }, [caps.comment])

  async function post(text: string, mentions: string[]) {
    const target = drafting?.target ?? null
    await run(async () => {
      const created = target
        ? await anchored((base) =>
            action<CommentInfo>('comment', { id: host.item.id, value: text, target, base, mentions }),
          )
        : await action<CommentInfo>('comment', { id: host.item.id, value: text, mentions })
      setDrafting(null)
      setFilter('open')
      setActive(created.id)
      writeLink(created.id)
    })
  }

  const author = (c: CommentInfo) => (c.authorId && names.get(c.authorId)) || c.author

  function renderComment(t: Thread, c: CommentInfo) {
    const mine = c.authorId ? c.authorId === me : c.author === host.state.me.handle
    if (c.deleted)
      return (
        <li key={c.id} className="review-comment deleted">
          <p className="review-text">Comment deleted</p>
        </li>
      )
    return (
      <li key={c.id} className="review-comment">
        <header>
          <Avatar name={author(c)} />
          <strong>{author(c)}</strong>
          <time dateTime={c.created}>{when(c.created)}</time>
          {c.updated && <span className="review-edited">edited</span>}
          {caps.comment && (
            <span className="review-comment-actions">
              {mine && (
                <button
                  type="button"
                  className="icon"
                  aria-label="Edit comment"
                  title="Edit"
                  onClick={() => setEditing(c.id)}
                >
                  <Pencil size={14} />
                </button>
              )}
              {(mine || caps.edit) && (
                <button
                  type="button"
                  className="icon"
                  aria-label="Delete comment"
                  title="Delete"
                  onClick={() => {
                    if (confirm('Delete this comment?'))
                      void run(() => action('commentDelete', { id: host.item.id, comment: c.id })).catch(
                        () => {},
                      )
                  }}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </span>
          )}
        </header>
        {editing === c.id ? (
          <Composer
            members={members}
            me={me}
            label="Edit comment"
            initial={c.text}
            submitLabel="Save"
            autoFocus
            onCancel={() => setEditing(null)}
            onSubmit={(text, mentions) =>
              run(async () => {
                await action('commentEdit', { id: host.item.id, comment: c.id, value: text, mentions })
                setEditing(null)
              })
            }
          />
        ) : (
          <p className="review-text">{highlightMentions(c.text, members)}</p>
        )}
        {t.root === c && c.assignee && (
          <p className="review-assigned">Assigned to {names.get(c.assignee) ?? 'someone'}</p>
        )}
      </li>
    )
  }

  function renderThread(t: Thread) {
    const isActive = active === t.root.id
    const rootMine = t.root.authorId ? t.root.authorId === me : t.root.author === host.state.me.handle
    return (
      <article
        key={t.root.id}
        ref={(el) => {
          if (el) cards.current.set(t.root.id, el)
          else cards.current.delete(t.root.id)
        }}
        className={'review-thread' + (isActive ? ' active' : '') + (t.root.resolved ? ' resolved' : '')}
        aria-current={isActive || undefined}
        tabIndex={-1}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button, textarea, select, a, input')) return
          select(t)
        }}
      >
        <header className="review-thread-head">
          <button
            type="button"
            className="review-anchor"
            onClick={() => select(t)}
            disabled={t.kind !== 'placed'}
          >
            {t.label}
          </button>
          {t.kind === 'unplaced' && <span className="badge">Unplaced</span>}
          {t.root.resolved && (
            <span className="badge success">
              Resolved{t.root.resolvedBy ? ' by ' + (names.get(t.root.resolvedBy) ?? 'someone') : ''}
            </span>
          )}
        </header>
        <ol className="review-comments">{[t.root, ...t.replies].map((c) => renderComment(t, c))}</ol>
        {caps.comment && (
          <footer className="review-thread-actions">
            {!t.root.deleted && (
              <button type="button" className="flat" onClick={() => setReplying(t.root.id)}>
                Reply
              </button>
            )}
            <button
              type="button"
              className="flat"
              onClick={() =>
                void run(() =>
                  action('resolve', { id: host.item.id, comment: t.root.id, edit: !t.root.resolved }),
                ).catch(() => {})
              }
            >
              {t.root.resolved ? <RotateCcw size={14} /> : <Check size={14} />}
              {t.root.resolved ? 'Reopen' : 'Resolve'}
            </button>
            <label className="review-assign">
              <span className="sr-only">Assign</span>
              <select
                aria-label="Assign to"
                value={t.root.assignee ?? ''}
                onChange={(e) =>
                  void run(() =>
                    action('assign', { id: host.item.id, comment: t.root.id, value: e.target.value }),
                  ).catch(() => {})
                }
              >
                <option value="">Unassigned</option>
                {assignable.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id === me ? 'Me (' + m.handle + ')' : m.handle}
                  </option>
                ))}
              </select>
            </label>
            {t.kind === 'unplaced' && anchors && (rootMine || caps.edit) && (
              <button
                type="button"
                className="flat"
                title="Attach this discussion to the current selection"
                onClick={() => {
                  const target = anchors.capture()
                  if (!target) return setNotice('Select the content this discussion is about first.')
                  void run(() =>
                    anchored((base) =>
                      action('commentAttach', { id: host.item.id, comment: t.root.id, target, base }),
                    ),
                  ).catch(() => {})
                }}
              >
                <Link2 size={14} /> Attach to selection
              </button>
            )}
          </footer>
        )}
        {replying === t.root.id && (
          <Composer
            members={members}
            me={me}
            label="Reply"
            placeholder="Reply or add others with @"
            submitLabel="Reply"
            autoFocus
            onCancel={() => setReplying(null)}
            onSubmit={(text, mentions) =>
              run(async () => {
                await action('comment', { id: host.item.id, value: text, thread: t.root.id, mentions })
                setReplying(null)
              })
            }
          />
        )}
      </article>
    )
  }

  return (
    <section className="review-threads" aria-label="Comments">
      <div className="review-toolbar">
        {caps.comment ? (
          <button type="button" className="primary" onClick={startComment}>
            <MessageSquarePlus size={16} /> Comment
          </button>
        ) : (
          <p className="review-readonly">You can view comments but not add them.</p>
        )}
      </div>
      <div className="review-filters" role="tablist" aria-label="Show">
        {filters.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={filter === f.id}
            className={filter === f.id ? 'chosen' : ''}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
            <span className="review-count">{counts[f.id]}</span>
          </button>
        ))}
      </div>
      {notice && (
        <p className="review-error" role="alert">
          {notice}
        </p>
      )}
      {drafting && (
        <Composer
          members={members}
          me={me}
          label="New comment"
          submitLabel="Comment"
          autoFocus
          quote={drafting.quote}
          onCancel={() => setDrafting(null)}
          onSubmit={post}
        />
      )}
      {!shown.length && !drafting && (
        <p className="review-empty">
          {filter === 'open'
            ? caps.comment
              ? 'No open comments. Select content and choose Comment to start a discussion.'
              : 'No open comments.'
            : 'Nothing here.'}
        </p>
      )}
      {groups.map(
        (g) =>
          g.list.length > 0 && (
            <div key={g.kind} className={'review-group ' + g.kind}>
              {(g.kind !== 'placed' || groups.some((x) => x.kind !== 'placed' && x.list.length)) && (
                <h3>{g.title}</h3>
              )}
              {g.kind === 'unplaced' && (
                <p className="review-hint">The content these refer to changed or was removed.</p>
              )}
              {g.list.map(renderThread)}
            </div>
          ),
      )}
    </section>
  )
}

/** Render @handles of members as emphasized mentions. */
export function highlightMentions(text: string, members: readonly Member[]) {
  if (!members.length || !text.includes('@')) return text
  const handles = members
    .map((m) => m.handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .sort((a, b) => b.length - a.length)
  const re = new RegExp('(^|[^\\w.@-])(@(?:' + handles.join('|') + '))(?![\\w-])', 'gi')
  const parts: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(re)) {
    const start = m.index! + m[1].length
    parts.push(text.slice(last, start))
    parts.push(
      <span key={start} className="review-mention">
        {m[2]}
      </span>,
    )
    last = start + m[2].length
  }
  parts.push(text.slice(last))
  return parts
}
