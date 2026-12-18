import { useEffect, useState } from 'react'
import { Lock, PencilLine, ShieldCheck, TriangleAlert, UserPlus, X } from 'lucide-react'
import {
  bytes,
  mountAction,
  type Account,
  type MountMember,
  type MountRow,
} from '../../../contracts/src/client'
import { Dialog } from '../../../ui/src/Shell'
import { Avatar } from '../../../ui/src/Parts'
import { DirectoryPicker, unavailable, type Selection } from './DirectoryPicker'

type Settings = {
  name: string
  writable: boolean
  hidden: boolean
  watch: boolean
  retention: number
  links: boolean
  versions: boolean
  versionCount: number
  versionDays: number
  versionShare: number
  sync: boolean
  /** Required before registering or saving; null while the field is empty or invalid. */
  capacityBytes: number | null
}
const GB = 1024 ** 3,
  TB = 1024 ** 4
const versionDefaults = { versions: true, versionCount: 30, versionDays: 30, versionShare: 10 }
const steps = ['Choose a directory', 'Configure access', 'Review and confirm']

/** Searches accounts by name or email and lists chosen members with a Viewer or Editor role. */
function Members({
  members,
  writable,
  change,
}: {
  members: MountMember[]
  writable: boolean
  change: (next: MountMember[]) => void
}) {
  const [q, query] = useState(''),
    [found, setFound] = useState<Account[]>([])
  useEffect(() => {
    if (!q.trim()) return setFound([])
    const timer = setTimeout(() => {
      void mountAction<Account[]>('users', { value: q })
        .then(setFound)
        .catch(() => setFound([]))
    }, 200)
    return () => clearTimeout(timer)
  }, [q])
  return (
    <section className="dialog-section">
      <h3>People</h3>
      <p className="muted">All administrators have access automatically.</p>
      <label>
        Add people by name or email
        <input
          type="search"
          value={q}
          placeholder="Search accounts"
          onChange={(e) => query(e.target.value)}
        />
      </label>
      {found.length > 0 && (
        <div className="rows">
          {found.map((u) => {
            const added = members.some((m) => m.user === u.id)
            return (
              <div key={u.id}>
                <Avatar name={u.handle} />
                <div className="main">
                  <span>{u.name || u.handle}</span>
                  <small>{u.email}</small>
                </div>
                {u.admin ? (
                  <span className="badge">Administrator</span>
                ) : (
                  <button
                    type="button"
                    className="small"
                    disabled={added}
                    onClick={() => {
                      change([
                        ...members,
                        { user: u.id, edit: false, email: u.email, name: u.name, handle: u.handle },
                      ])
                      query('')
                    }}
                  >
                    <UserPlus /> {added ? 'Added' : 'Add'}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
      {members.length > 0 && (
        <div className="rows">
          {members.map((m) => (
            <div key={m.user}>
              <Avatar name={m.handle || m.email || '?'} />
              <div className="main">
                <span>{m.name || m.handle || m.email}</span>
                <small>{m.email}</small>
              </div>
              <select
                aria-label={'Role for ' + (m.email || m.user)}
                value={m.edit && writable ? 'editor' : 'viewer'}
                onChange={(e) =>
                  change(
                    members.map((x) =>
                      x.user === m.user ? { ...x, edit: e.target.value === 'editor' } : x,
                    ),
                  )
                }
              >
                <option value="viewer">Viewer</option>
                {writable && <option value="editor">Editor</option>}
              </select>
              <button
                type="button"
                className="flat"
                aria-label={'Remove ' + (m.email || m.user)}
                onClick={() => change(members.filter((x) => x.user !== m.user))}
              >
                <X />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

/** Capacity in GB or TB (binary, matching how sizes are shown). Empty or invalid input gives null. */
function Capacity({ value, set }: { value: number | null; set: (n: number | null) => void }) {
  const [unit, setUnit] = useState(value !== null && value >= TB ? TB : GB),
    [text, setText] = useState(value === null ? '' : String(+(value / unit).toFixed(2)))
  const apply = (t: string, u: number) => {
    setText(t)
    setUnit(u)
    const n = Number(t)
    set(t.trim() && Number.isFinite(n) && n > 0 ? Math.round(n * u) : null)
  }
  return (
    <label>
      Capacity
      <span className="row">
        <input
          type="number"
          required
          min={0.01}
          step="any"
          inputMode="decimal"
          value={text}
          onChange={(e) => apply(e.target.value, unit)}
        />
        <select
          aria-label="Capacity unit"
          value={unit}
          onChange={(e) => apply(text, Number(e.target.value))}
        >
          <option value={GB}>GB</option>
          <option value={TB}>TB</option>
        </select>
      </span>
      <small>
        The most this folder may hold. Uploads and copies that would go over it are refused, and the
        version history limit is a share of it. Some setups, such as Docker Desktop on a Mac, report the
        wrong disk size, so DevDrive asks instead.
      </small>
    </label>
  )
}

function Options({ v, set }: { v: Settings; set: (v: Settings) => void }) {
  return (
    <>
      <label>
        Display name
        <input
          required
          maxLength={80}
          value={v.name}
          onChange={(e) => set({ ...v, name: e.target.value })}
        />
      </label>
      <fieldset className="choices">
        <legend>Access mode</legend>
        <label className="check">
          <input
            type="radio"
            name="mode"
            checked={!v.writable}
            onChange={() => set({ ...v, writable: false })}
          />
          <span>
            Read-only
            <small>Everyone can browse, preview and download. Nobody can change files.</small>
          </span>
        </label>
        <label className="check">
          <input
            type="radio"
            name="mode"
            checked={v.writable}
            onChange={() => set({ ...v, writable: true })}
          />
          <span>
            Read and write
            <small>
              Editors and administrators can upload, rename, move and trash files on the server.
            </small>
          </span>
        </label>
      </fieldset>
      <Capacity value={v.capacityBytes} set={(capacityBytes) => set({ ...v, capacityBytes })} />
      {v.writable && (
        <label>
          Trash retention (days)
          <input
            type="number"
            min={1}
            max={3650}
            value={v.retention}
            onChange={(e) => set({ ...v, retention: Number(e.target.value) })}
          />
          <small>Trashed items stay in a hidden .devdrive folder on the same disk until then.</small>
        </label>
      )}
      {v.writable && (
        <fieldset className="versions">
          <legend>Version history</legend>
          <label className="check">
            <input
              type="checkbox"
              checked={v.versions}
              onChange={(e) => set({ ...v, versions: e.target.checked })}
            />
            Keep replaced content as versions
          </label>
          {v.versions ? (
            <div className="row wrap">
              <label>
                Versions per file
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={v.versionCount}
                  onChange={(e) => set({ ...v, versionCount: Number(e.target.value) })}
                />
              </label>
              <label>
                Keep for (days)
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={v.versionDays}
                  onChange={(e) => set({ ...v, versionDays: Number(e.target.value) })}
                />
              </label>
              <label>
                Space limit (% of capacity, 0 for none)
                <input
                  type="number"
                  min={0}
                  max={90}
                  value={v.versionShare}
                  onChange={(e) => set({ ...v, versionShare: Number(e.target.value) })}
                />
              </label>
            </div>
          ) : null}
          <small className="muted">
            {v.versions
              ? 'Saving, restoring or uploading a new version keeps the previous content in a hidden .devdrive folder on the same disk. Named versions are kept past the count and age limits. When the space limit is reached, the oldest unnamed versions are removed first, then replaced content goes to trash instead.'
              : 'Replaced content goes to trash instead of version history.'}
          </small>
        </fieldset>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={v.watch}
          onChange={(e) => set({ ...v, watch: e.target.checked })}
        />
        Update automatically when files change outside DevDrive
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={v.hidden}
          onChange={(e) => set({ ...v, hidden: e.target.checked })}
        />
        Show hidden files
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={v.links}
          onChange={(e) => set({ ...v, links: e.target.checked })}
        />
        Allow public links
      </label>
      <small className="muted">
        Administrators and Editors can create 24-hour download links that work without signing in.
        Turning this off revokes every link to files in this folder.
      </small>
      <label className="check">
        <input
          type="checkbox"
          checked={v.sync}
          onChange={(e) => set({ ...v, sync: e.target.checked })}
        />
        Allow desktop sync
      </label>
      <small className="muted">
        Members can choose folders to keep on their computers with the desktop app. Turning this off
        stops syncing; files already on computers stay there.
      </small>
    </>
  )
}

/** Registers a new mounted folder in three steps, or edits an existing one. */
export function MountDialog({
  edit,
  close,
  done,
}: {
  edit?: MountRow
  close: () => void
  done: () => void
}) {
  const [step, setStep] = useState(edit ? 1 : 0),
    [where, choose] = useState<Selection>(),
    [v, set] = useState<Settings>(
      edit
        ? {
            name: edit.name,
            writable: edit.writable,
            hidden: edit.hidden,
            watch: edit.watch,
            retention: edit.retention,
            links: edit.links,
            versions: edit.versions ?? versionDefaults.versions,
            versionCount: edit.versionCount ?? versionDefaults.versionCount,
            versionDays: edit.versionDays ?? versionDefaults.versionDays,
            versionShare: edit.versionShare ?? versionDefaults.versionShare,
            sync: edit.sync ?? true,
            capacityBytes: edit.capacityBytes ?? null,
          }
        : {
            name: '',
            writable: false,
            hidden: false,
            watch: true,
            retention: 30,
            links: false,
            ...versionDefaults,
            sync: true,
            capacityBytes: null,
          },
    ),
    [members, setMembers] = useState<MountMember[]>(edit?.members ?? []),
    [error, fail] = useState(''),
    [busy, setBusy] = useState(false)
  async function submit() {
    setBusy(true)
    fail('')
    try {
      const list = members.map((m) => ({ user: m.user, edit: m.edit && v.writable }))
      if (edit) {
        await mountAction('update', { id: edit.id, ...v })
        for (const m of edit.members)
          if (!list.some((x) => x.user === m.user))
            await mountAction('revoke', { id: edit.id, user: m.user })
        for (const m of list) {
          const before = edit.members.find((x) => x.user === m.user)
          if (!before || before.edit !== m.edit) await mountAction('grant', { id: edit.id, ...m })
        }
      } else await mountAction('register', { root: where!.root, path: where!.path, ...v, members: list })
      done()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const blocked = unavailable(where?.info)
  return (
    <Dialog title={edit ? 'Edit “' + edit.name + '”' : 'Add mount'} close={close} wide>
      {!edit && (
        <ol className="steps" aria-label="Steps">
          {steps.map((t, i) => (
            <li
              key={t}
              aria-current={i === step ? 'step' : undefined}
              className={i < step ? 'done' : ''}
            >
              {t}
            </li>
          ))}
        </ol>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          // Every mount needs a capacity, including existing ones edited before it was required.
          if (step > 0 && v.capacityBytes === null) return
          if (edit || step === 2) void submit()
          else {
            if (step === 0 && !v.name) set({ ...v, name: where?.info.name || '' })
            setStep(step + 1)
          }
        }}
      >
        {step === 0 && <DirectoryPicker value={where} onChange={choose} />}
        {step === 1 && (
          <>
            <Options v={v} set={set} />
            <Members members={members} writable={v.writable} change={setMembers} />
          </>
        )}
        {step === 2 && where && (
          <section className="stack">
            <dl className="kv">
              <dt>Directory</dt>
              <dd className="mono">
                {where.root}:/{where.path}
              </dd>
              <dt>Name</dt>
              <dd>{v.name}</dd>
              <dt>Access</dt>
              <dd>{v.writable ? 'Read and write' : 'Read-only'}</dd>
              <dt>Capacity</dt>
              <dd>{v.capacityBytes === null ? 'Not set' : bytes(v.capacityBytes)}</dd>
              <dt>People</dt>
              <dd>
                Administrators
                {members.length > 0 &&
                  ', ' +
                    members
                      .map(
                        (m) =>
                          (m.name || m.email) +
                          ' (' +
                          (m.edit && v.writable ? 'Editor' : 'Viewer') +
                          ')',
                      )
                      .join(', ')}
              </dd>
              <dt>Public links</dt>
              <dd>{v.links ? 'Allowed for administrators and Editors' : 'Off'}</dd>
              <dt>Desktop sync</dt>
              <dd>{v.sync ? 'Allowed' : 'Off'}</dd>
              {v.writable && (
                <>
                  <dt>Trash</dt>
                  <dd>Kept for {v.retention} days</dd>
                  <dt>Version history</dt>
                  <dd>
                    {v.versions
                      ? v.versionCount +
                        ' versions per file for ' +
                        v.versionDays +
                        ' days' +
                        (v.versionShare ? ', up to ' + v.versionShare + '% of the capacity' : '')
                      : 'Off · replaced content goes to trash'}
                  </dd>
                </>
              )}
            </dl>
            {v.writable ? (
              <div className="callout warn">
                <TriangleAlert />
                <div>
                  <strong>Changes affect the original files</strong>
                  <p>
                    Uploads, renames, moves and deletions in DevDrive change the files on the server
                    directly. Keep a separate backup of this directory.
                  </p>
                </div>
              </div>
            ) : (
              <div className="callout ok">
                <Lock />
                <div>
                  <strong>Read-only</strong>
                  <p>DevDrive will never change files in this directory.</p>
                </div>
              </div>
            )}
            <p className="muted">
              <ShieldCheck size={14} /> DevDrive checks the directory and its permissions before
              registering. People can browse right away while file details are indexed in the background.
            </p>
          </section>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="dialog-actions">
          {!edit && step > 0 ? (
            <button type="button" onClick={() => setStep(step - 1)}>
              Back
            </button>
          ) : (
            <button type="button" onClick={close}>
              Cancel
            </button>
          )}
          <button
            className="primary"
            disabled={
              busy ||
              (step === 0 && !!blocked) ||
              (step > 0 && (!v.name.trim() || v.capacityBytes === null))
            }
          >
            {edit ? (
              <>
                <PencilLine /> Save changes
              </>
            ) : step === 2 ? (
              'Register mount'
            ) : (
              'Next'
            )}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
