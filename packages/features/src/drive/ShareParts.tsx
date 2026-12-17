// Parts of the Share dialog. Mounted items never grant access from here: administrators manage
// mounted folder access, so the dialog lists who can open the item and lets people point a member
// to it. Public links are listed with per-link revocation for both storage kinds.
import { useEffect, useState } from 'react'
import { Bell, Link2 } from 'lucide-react'
import { action, type Item, type LinkInfo, type Member } from '../../../contracts/src/client'
import { Avatar, CopyField, when } from '../../../ui/src/Parts'
import { instanceOrigin } from '../../../ui/src/platform'
import { link } from './model'

export const levelLabel = (m: Pick<Member, 'level'>) =>
  m.level >= 3 ? 'Administrator' : m.level >= 2 ? 'Editor' : 'Viewer'

/** Who can open a mounted item, a way to send it to one of them, and its internal link. */
export function MountedAccess({
  x,
  me,
  members,
  run,
}: {
  x: Item
  me: string
  members: Member[]
  run: (fn: () => Promise<unknown>) => Promise<void>
}) {
  const [internal, setInternal] = useState(''),
    [sent, setSent] = useState('')
  const others = members.filter((m) => m.id !== me)
  useEffect(() => {
    let live = true
    void instanceOrigin().then((o) => live && setInternal(o + link(x)))
    return () => {
      live = false
    }
  }, [x.id])
  return (
    <>
      <p className="muted">
        Administrators manage access to mounted folders. Everyone below can already open this item.
      </p>
      {internal && <CopyField value={internal} label="internal link" />}
      <form
        className="dialog-section"
        onSubmit={(e) => {
          e.preventDefault()
          const form = e.currentTarget,
            f = new FormData(form),
            to = String(f.get('to'))
          void run(async () => {
            await action('notify', { id: x.id, value: to, note: String(f.get('note') || '') })
            setSent(others.find((m) => m.id === to)?.handle ?? '')
            form.reset()
          })
        }}
      >
        <h3>Notify someone</h3>
        {others.length ? (
          <>
            <label>
              Person
              <select name="to" required defaultValue="">
                <option value="" disabled>
                  Choose someone…
                </option>
                {others.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.handle}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Note (optional)
              <input name="note" maxLength={500} placeholder="Have a look at this" />
            </label>
            <div className="row wrap">
              {sent && (
                <small role="status" className="muted">
                  Sent to {sent}.
                </small>
              )}
              <button className="primary end">
                <Bell /> Notify
              </button>
            </div>
          </>
        ) : (
          <p className="muted">No one else can open this mounted folder.</p>
        )}
      </form>
      <section className="dialog-section">
        <h3>People with access</h3>
        {members.map((m) => (
          <div className="member" key={m.id}>
            <Avatar name={m.handle} />
            <div className="main">
              <span>
                {m.handle}
                {m.id === me ? ' (you)' : ''}
              </span>
              {m.email && <small className="muted">{m.email}</small>}
            </div>
            <small>{levelLabel(m)}</small>
          </div>
        ))}
      </section>
    </>
  )
}

/** Create, list and revoke 24-hour public download links for a file. */
export function PublicLinks({
  x,
  run,
}: {
  x: Item
  run: (fn: () => Promise<unknown>) => Promise<void>
}) {
  const [list, setList] = useState<LinkInfo[]>(),
    [fresh, setFresh] = useState('')
  const load = async () => setList(await action<LinkInfo[]>('links', { id: x.id }))
  useEffect(() => {
    setFresh('')
    void run(load)
  }, [x.id])
  return (
    <section className="dialog-section">
      <h3>Public download link</h3>
      <p>
        Anyone with the link can download this version for 24 hours.
        {x.mount ? ' The link stops working if the file changes or access is turned off.' : ''}
      </p>
      {fresh && <CopyField value={fresh} label="download link" />}
      <div className="row wrap">
        <button
          onClick={() =>
            run(async () => {
              const { code } = await action<{ code: string }>('link', { id: x.id })
              setFresh((await instanceOrigin()) + '/api/v1/public/' + code)
              await load()
            })
          }
        >
          <Link2 /> {fresh ? 'Create another link' : 'Create link'}
        </button>
        {!!list?.length && (
          <button
            className="flat danger end"
            onClick={() =>
              run(async () => {
                await action('unlink', { id: x.id })
                setFresh('')
                await load()
              })
            }
          >
            Revoke all links
          </button>
        )}
      </div>
      {!!list?.length && (
        <ul className="links" aria-label="Active links">
          {list.map((l) => (
            <li key={l.id} className="row">
              <div className="main">
                <span>
                  Version {l.version}
                  {l.creator ? ' · by ' + l.creator : ''}
                </span>
                <small className="muted">
                  Created {when(l.created)} · expires {when(l.expires)}
                </small>
              </div>
              <button
                className="small"
                onClick={() =>
                  run(async () => {
                    await action('unlink', { id: x.id, value: l.id })
                    setFresh('')
                    await load()
                  })
                }
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
