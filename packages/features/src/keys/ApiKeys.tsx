// Settings → API keys, for a person's own keys, and Administration → Instance API keys. A key's
// scopes say what it may do. Only instance keys can act as other people.
import { useEffect, useState } from 'react'
import { CircleCheck, KeyRound, UserCheck } from 'lucide-react'
import { action } from '../../../contracts/src/client'
import { keyCommands } from '../../../contracts/src/agents'
import {
  ACT_AS_HEADER,
  INSTANCE_SCOPES,
  SCOPE_INFO,
  USER_SCOPES,
  withImplied,
  type ApiKeyInfo,
  type ApiKeyList,
  type ApiScope,
  type NewApiKey,
} from '../../../contracts/src/apiKeys'
import { CopyField, day, Empty, Loading, useInstanceOrigin, when } from '../../../ui/src/Parts'
import type { Ask } from '../agents/AgentsSettings'

type Props = {
  /** The instance's keys instead of the person's own. */
  instance?: boolean
  /** Accounts an instance key can be limited to. */
  people?: { id: string; handle: string }[]
  run: (fn: () => Promise<unknown>) => Promise<void>
  ask: Ask
  note: (text: string) => void
}

const ADMINISTRATION = INSTANCE_SCOPES.filter((s) => s !== 'users.impersonate')
const LIFETIMES = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: '', label: 'Never' },
]

function Scopes({
  legend,
  scopes,
  chosen,
  toggle,
}: {
  legend: string
  scopes: readonly ApiScope[]
  chosen: ReadonlySet<ApiScope>
  toggle: (scope: ApiScope, on: boolean) => void
}) {
  const all = new Set(withImplied(chosen))
  return (
    <fieldset className="choices">
      <legend>{legend}</legend>
      {scopes.map((s) => (
        <label className="check" key={s}>
          <input
            type="checkbox"
            name="scope"
            value={s}
            checked={all.has(s)}
            // Included by another choice, such as reading by changing.
            disabled={all.has(s) && !chosen.has(s)}
            onChange={(e) => toggle(s, e.target.checked)}
          />
          <span>
            <strong>
              {SCOPE_INFO[s].label} <code>{s}</code>
            </strong>
            <small>{SCOPE_INFO[s].detail}</small>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

/** The new key, once, with how to use it for what it was made for. */
function Created({ made, origin }: { made: NewApiKey; origin: string }) {
  const { key, secret } = made
  const has = (s: ApiScope) => key.scopes.includes(s)
  const commands = keyCommands(origin + '/mcp', secret)
  return (
    <div className="callout ok" role="status">
      <CircleCheck />
      <div>
        <strong>Copy “{key.name}” now. It won’t be shown again.</strong>
        <CopyField value={secret} label="API key" />
        <small>
          Send it as <code>Authorization: Bearer</code> to {origin}/api/v1.
          {has('users.impersonate') && (
            <>
              {' '}
              Name the person to act as, by handle or email, in <code>{ACT_AS_HEADER}</code>.
            </>
          )}
        </small>
        {has('git.read') && (
          <small>
            {key.instance
              ? 'When Git asks, the username is the person to act as and the password is this key.'
              : 'When Git asks for a password, paste this key. Any username works.'}
          </small>
        )}
        {has('mcp') && !key.instance && (
          <>
            <small>To connect Claude Code:</small>
            <CopyField value={commands.claude} label="command that connects Claude Code" />
            <small>To connect Codex, which reads the key from your environment each time it runs:</small>
            <CopyField value={commands.codex} label="commands that connect Codex" />
          </>
        )}
      </div>
    </div>
  )
}

function describeKey(k: ApiKeyInfo) {
  const actsAs = !k.scopes.includes('users.impersonate')
    ? ''
    : k.anyone
      ? 'Acts as anyone'
      : 'Acts as ' + (k.users.map((u) => u.handle).join(', ') || 'nobody who still has an account')
  return [
    k.scopes
      .filter((s) => s !== 'users.impersonate')
      .map((s) => SCOPE_INFO[s].label)
      .join(', '),
    actsAs,
  ]
    .filter(Boolean)
    .join(' · ')
}

export function ApiKeys({ instance = false, people = [], run, ask, note }: Props) {
  const [list, setList] = useState<ApiKeyList>(),
    [chosen, choose] = useState<ReadonlySet<ApiScope>>(new Set()),
    [anyone, setAnyone] = useState(false),
    [users, setUsers] = useState<ReadonlySet<string>>(new Set()),
    [made, setMade] = useState<NewApiKey>(),
    [busy, setBusy] = useState(false)
  const origin = useInstanceOrigin()
  const load = async () => setList(await action<ApiKeyList>('apiKeys', { instance }))
  useEffect(() => {
    void run(load)
  }, [])
  const impersonates = chosen.has('users.impersonate')
  const toggle = (scope: ApiScope, on: boolean) => {
    const next = new Set(chosen)
    if (on) next.add(scope)
    else next.delete(scope)
    // Without acting as people, an instance key can't reach their files.
    if (scope === 'users.impersonate' && !on) for (const s of USER_SCOPES) next.delete(s)
    choose(next)
  }
  const create = (form: HTMLFormElement) => {
    const f = new FormData(form)
    const days = String(f.get('days'))
    setBusy(true)
    void run(async () => {
      try {
        setMade(undefined)
        setMade(
          await action<NewApiKey>('createApiKey', {
            name: String(f.get('name')).trim(),
            scopes: [...chosen],
            instance,
            days: days ? Number(days) : null,
            ...(impersonates && { anyone, users: anyone ? [] : [...users] }),
          }),
        )
        form.reset()
        choose(new Set())
        setUsers(new Set())
        setAnyone(false)
        await load()
      } finally {
        setBusy(false)
      }
    })
  }
  if (!list) return <Loading />
  const ready =
    chosen.size > 0 &&
    (!impersonates || (USER_SCOPES.some((s) => chosen.has(s)) && (anyone || users.size > 0)))
  return (
    <div className="stack lg">
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault()
          create(e.currentTarget)
        }}
      >
        <div className="card-head" style={{ margin: 0 }}>
          <KeyRound />
          <div>
            <h3>{instance ? 'Create an instance API key' : 'Create an API key'}</h3>
            <p>
              {instance
                ? 'For automation that administers this server or works for several people. Give it only what it needs.'
                : 'For scripts, Git over HTTPS and AI agents. It acts as you, limited to what you choose here.'}
            </p>
          </div>
        </div>
        <label>
          Name
          <input
            required
            name="name"
            maxLength={180}
            placeholder={instance ? 'e.g. Nightly backup' : 'e.g. Work laptop'}
          />
          <small>Shown next to changes made with the key.</small>
        </label>
        {instance ? (
          <>
            <Scopes legend="Administration" scopes={ADMINISTRATION} chosen={chosen} toggle={toggle} />
            <Scopes legend="People" scopes={['users.impersonate']} chosen={chosen} toggle={toggle} />
            {impersonates && (
              <>
                <fieldset className="choices">
                  <legend>Who it can act as</legend>
                  <label className="check">
                    <input type="radio" name="who" checked={!anyone} onChange={() => setAnyone(false)} />
                    <span>Only the people I choose</span>
                  </label>
                  <label className="check">
                    <input type="radio" name="who" checked={anyone} onChange={() => setAnyone(true)} />
                    <span>
                      Anyone
                      <small>
                        Including people who join later. It can open everyone’s private files.
                      </small>
                    </span>
                  </label>
                  {!anyone &&
                    people.map((p) => (
                      <label className="check" key={p.id}>
                        <input
                          type="checkbox"
                          name="user"
                          value={p.id}
                          checked={users.has(p.id)}
                          onChange={(e) => {
                            const next = new Set(users)
                            if (e.target.checked) next.add(p.id)
                            else next.delete(p.id)
                            setUsers(next)
                          }}
                        />
                        <span>{p.handle}</span>
                      </label>
                    ))}
                  <small className="muted">
                    People see in their own settings when an instance key acted as them.
                  </small>
                </fieldset>
                <Scopes
                  legend="What it can do as them"
                  scopes={USER_SCOPES}
                  chosen={chosen}
                  toggle={toggle}
                />
              </>
            )}
          </>
        ) : (
          <Scopes legend="What it can do" scopes={USER_SCOPES} chosen={chosen} toggle={toggle} />
        )}
        <label>
          Expires after
          <select name="days" defaultValue="90">
            {LIFETIMES.map((l) => (
              <option key={l.label} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <div className="row">
          <button className="primary" disabled={busy || !ready}>
            {busy ? 'Creating…' : 'Create key'}
          </button>
        </div>
        {made && <Created made={made} origin={origin} />}
      </form>
      <div>
        <h2 className="rows-title">{instance ? 'Instance API keys' : 'Your API keys'}</h2>
        {list.keys.length ? (
          <div className="rows">
            {list.keys.map((k) => (
              <div key={k.id}>
                <KeyRound />
                <div className="main">
                  <strong>
                    {k.name} {k.hint && <code>…{k.hint}</code>}
                  </strong>
                  <small>{describeKey(k)}</small>
                  <small>
                    {[
                      'Created ' + day(k.created) + (instance ? ' by ' + k.creator : ''),
                      k.used ? 'Last used ' + when(k.used) : 'Never used',
                      k.expired ? '' : k.expires ? 'Expires ' + day(k.expires) : 'Never expires',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </div>
                {k.expired && <span className="badge warn">Expired {day(k.expires!)}</span>}
                <button
                  className="small danger"
                  onClick={() =>
                    ask({
                      title: 'Revoke “' + k.name + '”?',
                      body: 'Anything using this key stops working now. This can’t be undone.',
                      label: 'Revoke',
                      run: async () => {
                        await action('revokeApiKey', { id: k.id })
                        if (made?.key.id === k.id) setMade(undefined)
                        await load()
                        note('API key revoked')
                      },
                    })
                  }
                >
                  Revoke
                </button>
              </div>
            ))}
          </div>
        ) : (
          <Empty icon={KeyRound} title="No API keys yet" compact />
        )}
      </div>
      {list.acted.length > 0 && (
        <div>
          <h2 className="rows-title">Instance keys that acted as you</h2>
          <div className="rows">
            {list.acted.map((a) => (
              <div key={a.name + a.first}>
                <UserCheck />
                <div className="main">
                  <strong>{a.name}</strong>
                  <small>
                    {a.creator && 'Made by ' + a.creator + ' · '}First used {when(a.first)} · Last used{' '}
                    {when(a.last)}
                  </small>
                </div>
              </div>
            ))}
          </div>
          <small style={{ marginTop: 8 }}>
            Administrators of this server make these keys. They had your access, within the key’s scopes.
          </small>
        </div>
      )}
    </div>
  )
}
