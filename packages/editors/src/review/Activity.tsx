// Review activity: unread notifications (mentions, replies to your discussions, assignments) and the
// notification preference. Opening one goes to the file and its thread (?comment=<id>).
import { useCallback, useEffect, useState } from 'react'
import { AtSign, CornerDownRight, Share2, UserCheck } from 'lucide-react'
import { action } from '../../../contracts/src/client'
import { when } from '../../../ui/src/Parts'
import type { EditorHost } from '../session/types'

export type NotificationInfo = {
  id: string
  kind: 'mention' | 'reply' | 'assign' | 'share'
  item: string
  itemName: string
  comment: string
  reply: string | null
  author: string
  text: string
  created: string
}
export type Preference = 'all' | 'mentions' | 'none'

export const preferenceLabels: Record<Preference, string> = {
  all: 'Mentions, assignments and replies to my discussions',
  mentions: 'Only mentions and assignments',
  none: 'Nothing',
}

const verbs = {
  mention: 'mentioned you',
  reply: 'replied',
  assign: 'assigned you a discussion',
  share: 'sent you a file',
}
const icons = { mention: AtSign, reply: CornerDownRight, assign: UserCheck, share: Share2 }

export type ActivityProps = {
  host: Pick<EditorHost, 'go'>
  /** Open a notification (default: the file at /files/<id> with ?comment=<id>). */
  open?: (n: NotificationInfo) => void
}

/** Navigate to a file and link its thread without putting the query in the app's route. */
export function openThread(
  go: (url: string) => void,
  n: Pick<NotificationInfo, 'item' | 'comment' | 'reply'>,
) {
  const path = '/files/' + n.item
  go(path)
  // Share notifications point at the item itself, not a discussion.
  if (!(n.reply ?? n.comment)) return
  if (typeof history !== 'undefined')
    history.replaceState(
      history.state,
      '',
      path + '?comment=' + encodeURIComponent(n.reply ?? n.comment),
    )
}

export function Activity({ host, open }: ActivityProps) {
  const [list, setList] = useState<NotificationInfo[] | null>(null)
  const [pref, setPref] = useState<Preference | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const [items, p] = await Promise.all([
        action<NotificationInfo[]>('notifications'),
        action<{ value: Preference }>('preference'),
      ])
      setList(items)
      setPref(p.value)
      setError('')
    } catch (e) {
      setError((e as Error).message || 'Couldn’t load activity')
    }
  }, [])
  useEffect(() => void load(), [load])

  async function read(ids: string[] | 'all') {
    setList((l) => (l ? (ids === 'all' ? [] : l.filter((n) => !ids.includes(n.id))) : l))
    await action('notificationsRead', { value: ids }).catch(() => load())
  }

  return (
    <section className="review-activity" aria-label="Activity">
      <header className="review-activity-head">
        <h2>Activity</h2>
        {!!list?.length && (
          <button type="button" className="flat" onClick={() => void read('all')}>
            Mark all as read
          </button>
        )}
      </header>
      {error && (
        <p className="review-error" role="alert">
          {error}{' '}
          <button type="button" className="flat" onClick={() => void load()}>
            Retry
          </button>
        </p>
      )}
      {list === null && !error && <p className="review-empty">Loading…</p>}
      {list?.length === 0 && <p className="review-empty">You’re all caught up.</p>}
      {!!list?.length && (
        <ul className="review-notifications">
          {list.map((n) => {
            const Icon = icons[n.kind]
            return (
              <li key={n.id}>
                <button
                  type="button"
                  className="review-notification"
                  onClick={() => {
                    void read([n.id])
                    if (open) open(n)
                    else openThread(host.go, n)
                  }}
                >
                  <Icon size={16} aria-hidden />
                  <span>
                    <strong>{n.author}</strong>{' '}
                    {n.kind === 'share' ? (
                      <>
                        sent you <strong>{n.itemName}</strong>
                      </>
                    ) : (
                      <>
                        {verbs[n.kind]} in <strong>{n.itemName}</strong>
                      </>
                    )}
                    <span className="review-notification-text">{n.text}</span>
                  </span>
                  <time dateTime={n.created}>{when(n.created)}</time>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <label className="review-preference">
        <span>Notify me about</span>
        <select
          value={pref ?? 'mentions'}
          disabled={pref === null}
          onChange={(e) => {
            const value = e.target.value as Preference
            setPref(value)
            void action('preference', { value }).catch(() => load())
          }}
        >
          {(Object.keys(preferenceLabels) as Preference[]).map((p) => (
            <option key={p} value={p}>
              {preferenceLabels[p]}
            </option>
          ))}
        </select>
      </label>
    </section>
  )
}
