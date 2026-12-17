// File comments and activity history in the file viewer, for My Drive and mounted files alike.
// Comments use the shared review operations: anyone who can comment may start or reply to a
// discussion, mention people who can open the file, and resolve it.
import { useEffect, useState } from 'react'
import { AtSign, Check, CornerDownRight, HardDrive, RotateCcw, Trash2 } from 'lucide-react'
import {
  action,
  type ActivityEntry,
  type CommentInfo,
  type Detail,
  type Item,
  type State,
} from '../../../contracts/src/client'
import { when } from '../../../ui/src/Parts'

const verbs: Record<string, string> = {
  create: 'created this',
  upload: 'uploaded a version',
  save: 'saved a version',
  rename: 'renamed this',
  move: 'moved this',
  copy: 'made a copy',
  transfer: 'copied or moved this between storage locations',
  trash: 'moved this to trash',
  restore: 'restored this',
  purge: 'deleted this permanently',
  comment: 'commented',
  share: 'changed sharing',
  unshare: 'removed someone’s access',
  link: 'created a public link',
  unlink: 'revoked public links',
  notify: 'sent this to someone',
  restoreVersion: 'restored a version',
  label: 'named a version',
  deleteVersion: 'deleted a version',
}
/** One line of history, in plain language. */
export const sentence = (e: ActivityEntry) =>
  e.host
    ? 'Changed on the host'
    : (e.actor ?? 'Someone') + (e.via ? ' via ' + e.via : '') + ' ' + (verbs[e.action] ?? e.action)

export function History({ id }: { id: string }) {
  const [list, set] = useState<ActivityEntry[] | null>(null),
    [error, fail] = useState('')
  useEffect(() => {
    let live = true
    action<ActivityEntry[]>('activity', { id }).then(
      (rows) => live && set(rows),
      (e) => live && fail((e as Error).message),
    )
    return () => {
      live = false
    }
  }, [id])
  return (
    <section className="history" aria-label="Activity">
      <h3>Activity</h3>
      {error ? (
        <p className="muted">{error}</p>
      ) : !list ? (
        <p className="muted">Loading…</p>
      ) : !list.length ? (
        <p className="muted">No activity yet.</p>
      ) : (
        <ol>
          {list.map((e) => (
            <li key={e.id}>
              {e.host && <HardDrive size={14} aria-hidden />}
              <span>{sentence(e)}</span>
              <time dateTime={e.created}>{when(e.created)}</time>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

function Composer({
  members,
  me,
  label,
  send,
  cancel,
}: {
  members: NonNullable<Detail['members']>
  me: string
  label: string
  send: (text: string, mentions: string[]) => Promise<void>
  cancel?: () => void
}) {
  const [text, setText] = useState(''),
    [mentions, setMentions] = useState<string[]>([]),
    [busy, setBusy] = useState(false)
  const others = members.filter((m) => m.id !== me)
  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault()
        if (!text.trim()) return
        setBusy(true)
        // Only people still named in the text are mentioned.
        const named = mentions.filter((id) =>
          text.includes('@' + (others.find((m) => m.id === id)?.handle ?? '\0')),
        )
        void send(text.trim(), named)
          .then(() => {
            setText('')
            setMentions([])
          })
          .finally(() => setBusy(false))
      }}
    >
      <textarea
        aria-label={label}
        placeholder={label}
        value={text}
        maxLength={5000}
        rows={2}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="row wrap">
        {others.length > 0 && (
          <label className="mention">
            <AtSign size={14} aria-hidden />
            <select
              aria-label="Mention someone"
              value=""
              onChange={(e) => {
                const m = others.find((o) => o.id === e.target.value)
                if (!m) return
                setText((t) => (t && !t.endsWith(' ') ? t + ' ' : t) + '@' + m.handle + ' ')
                setMentions((list) => [...new Set([...list, m.id])])
              }}
            >
              <option value="">Mention…</option>
              {others.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.handle}
                </option>
              ))}
            </select>
          </label>
        )}
        {cancel && (
          <button type="button" className="small end" onClick={cancel}>
            Cancel
          </button>
        )}
        <button className={'small primary' + (cancel ? '' : ' end')} disabled={busy || !text.trim()}>
          {label.startsWith('Reply') ? 'Reply' : 'Comment'}
        </button>
      </div>
    </form>
  )
}

export function Comments({
  x,
  d,
  s,
  reload,
  run,
}: {
  x: Item
  d?: Detail
  s: State
  reload: () => Promise<void>
  run: (fn: () => Promise<unknown>) => Promise<void>
}) {
  const [replying, reply] = useState('')
  if (!d) return null
  const caps = d.caps
  const members = d.members ?? []
  const roots = d.comments.filter((c) => !c.thread)
  const mine = (c: CommentInfo) => c.authorId === s.me.id
  const post = (value: string, mentions: string[], thread?: string) =>
    run(async () => {
      await action('comment', { id: x.id, value, mentions, thread })
      reply('')
      await reload()
    })
  const act = (op: string, data: object) =>
    run(async () => {
      await action(op, { id: x.id, ...data })
      await reload()
    })
  const entry = (c: CommentInfo) => (
    <div className="comment" key={c.id}>
      <div className="row">
        <strong>{c.author}</strong>
        <time dateTime={c.created}>{when(c.created)}</time>
        {!c.deleted && (mine(c) || caps?.edit) && caps?.comment && (
          <button
            className="flat end"
            aria-label="Delete comment"
            title="Delete comment"
            onClick={() => act('commentDelete', { comment: c.id })}
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>
      <p className={c.deleted ? 'muted' : ''}>{c.deleted ? 'Comment deleted' : c.text}</p>
    </div>
  )
  return (
    <section className="comments" aria-label="Comments">
      <h3>Comments</h3>
      {!roots.length && <p className="muted">No comments yet.</p>}
      {roots.map((c) => (
        <article key={c.id} className={'thread' + (c.resolved ? ' resolved' : '')}>
          {entry(c)}
          {d.comments.filter((r) => r.thread === c.id).map(entry)}
          {caps?.comment && !c.deleted && (
            <div className="row wrap thread-actions">
              {replying === c.id ? null : (
                <button className="small" onClick={() => reply(c.id)}>
                  <CornerDownRight size={14} /> Reply
                </button>
              )}
              <button
                className="small"
                onClick={() => act('resolve', { comment: c.id, edit: !c.resolved })}
              >
                {c.resolved ? <RotateCcw size={14} /> : <Check size={14} />}
                {c.resolved ? 'Reopen' : 'Resolve'}
              </button>
            </div>
          )}
          {replying === c.id && (
            <Composer
              members={members}
              me={s.me.id}
              label="Reply to this discussion"
              send={(t, m) => post(t, m, c.id)}
              cancel={() => reply('')}
            />
          )}
        </article>
      ))}
      {caps?.comment ? (
        <Composer members={members} me={s.me.id} label="Add a comment" send={(t, m) => post(t, m)} />
      ) : (
        <p className="muted">You can view comments but not add them.</p>
      )}
    </section>
  )
}
