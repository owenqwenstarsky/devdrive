import {
  Code2,
  GitBranch,
  GitMerge,
  History,
  Lock,
  LockOpen,
  Pencil,
  Search,
  Tag,
  Terminal,
  Trash2,
  Star,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Refs } from '../../../contracts/src/git'
import { Empty, Loading } from '../../../ui/src/Parts'
import { Confirm } from '../../../ui/src/Shell'
import { DeleteBranch } from './Queue'
import { Ago, CloneBox, RepoMarkdown, type Ctx } from './parts'

/** Branches and tags with their latest commits, loaded when a tab opens. */
function useRefs(ctx: Ctx) {
  const [refs, setRefs] = useState<Refs>()
  const load = async () => setRefs(await ctx.call<Refs>('refs'))
  useEffect(() => {
    void ctx.run(load)
  }, [ctx.info.branches.join('\0'), ctx.info.tags.join('\0')])
  return [refs, load] as const
}

/** The Branches tab. */
export function Branches({ ctx }: { ctx: Ctx }) {
  const [refs, load] = useRefs(ctx)
  const [query, setQuery] = useState('')
  const [removing, setRemoving] = useState<{ name: string; sha: string }>()
  if (!ctx.info.branches.length)
    return (
      <Empty icon={GitBranch} title="No branches yet" compact>
        <p>
          {ctx.readOnly
            ? 'This repository has no commits yet.'
            : 'Push a commit to create the first branch.'}
        </p>
      </Empty>
    )
  if (!refs) return <Loading label="Loading branches…" />
  const q = query.trim().toLowerCase()
  const shown = refs.branches.filter((b) => b.name.toLowerCase().includes(q))
  const queued = new Map(
    ctx.info.queue.filter((t) => !t.merged && !t.closed).map((t) => [t.source, t.number]),
  )
  return (
    <>
      <div className="row wrap repo-toolbar">
        <label className="search-field">
          <Search aria-hidden />
          <input
            type="search"
            aria-label="Filter branches"
            placeholder="Filter branches"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <small className="end">
          {refs.branches.length} {refs.branches.length === 1 ? 'branch' : 'branches'}, newest first
        </small>
      </div>
      {shown.length ? (
        <div className="rows branch-rows">
          {shown.map((b) => {
            const isHead = b.name === refs.head
            return (
              <div key={b.name}>
                <GitBranch />
                <div className="main">
                  <button
                    className="row-link mono"
                    onClick={() => ctx.go(ctx.link({ tab: 'code', branch: isHead ? '' : b.name }))}
                  >
                    {b.name}
                  </button>
                  <small>
                    {b.subject}
                    {b.author && ' · ' + b.author + ' · '}
                    <Ago date={b.date} />
                  </small>
                </div>
                {isHead ? (
                  <span className="badge accent">
                    <Star /> Default
                  </span>
                ) : (
                  b.ahead != null && (
                    <span
                      className="ahead-behind"
                      title={`${b.ahead} ahead of and ${b.behind} behind ${refs.head}`}
                    >
                      <span className="behind">{b.behind} behind</span>
                      <span className="ahead">{b.ahead} ahead</span>
                    </span>
                  )
                )}
                {queued.has(b.name) && (
                  <button
                    className="badge"
                    onClick={() => ctx.go(ctx.link({ tab: 'queue', entry: queued.get(b.name) }))}
                  >
                    <GitMerge /> #{queued.get(b.name)}
                  </button>
                )}
                <div className="row-actions">
                  <button
                    className="small flat"
                    title="Commits"
                    aria-label={'Commits on ' + b.name}
                    onClick={() => ctx.go(ctx.link({ tab: 'commits', branch: b.name }))}
                  >
                    <History />
                  </button>
                  {ctx.canWrite && !isHead && !queued.has(b.name) && (
                    <button className="small" onClick={() => ctx.queueChanges(b.name)}>
                      <GitMerge /> Queue
                    </button>
                  )}
                  {ctx.canWrite && !isHead && (
                    <button
                      className="small flat danger"
                      aria-label={'Delete ' + b.name}
                      title="Delete branch"
                      onClick={() => setRemoving({ name: b.name, sha: b.sha })}
                    >
                      <Trash2 />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <p className="muted">No branches match “{query}”.</p>
      )}
      {removing && (
        <DeleteBranch
          ctx={ctx}
          name={removing.name}
          sha={removing.sha}
          close={() => setRemoving(undefined)}
          done={async () => {
            await ctx.reload()
            await load()
          }}
        />
      )}
    </>
  )
}

/** The Releases tab (Tags for read-only repositories): release notes and every tag. */
export function Releases({ ctx }: { ctx: Ctx }) {
  const { info } = ctx
  const [refs] = useRefs(ctx)
  const [editing, setEditing] = useState<string>()
  const [removing, setRemoving] = useState<string>()
  const released = new Set(info.releases.map((r) => r.tag))
  const unreleased = info.tags.filter((t) => !released.has(t))
  const [tag, setTag] = useState(unreleased[0] ?? info.tags[0] ?? '')
  const current = editing ?? tag
  const existing = info.releases.find((r) => r.tag === current)
  const tagInfo = new Map(refs?.tags.map((t) => [t.name, t]))
  return (
    <div className="releases">
      {!ctx.readOnly && (
        <section className="stack">
          <h2 className="section-title">Releases</h2>
          {info.releases.length ? (
            info.releases.map((r, i) => (
              <article className="card release" key={r.tag}>
                <div className="card-head">
                  <Tag />
                  <div>
                    <h3>
                      {r.tag} {i === 0 && <span className="badge ok">Latest</span>}
                    </h3>
                    <small>
                      {r.created && (
                        <>
                          Published <Ago date={r.created} />
                        </>
                      )}
                    </small>
                  </div>
                  {tagInfo.get(r.tag) && (
                    <button
                      className="small flat"
                      onClick={() => ctx.go(ctx.link({ tab: 'commit', sha: tagInfo.get(r.tag)!.sha }))}
                    >
                      <code>{tagInfo.get(r.tag)!.sha.slice(0, 7)}</code>
                    </button>
                  )}
                  {ctx.canWrite && (
                    <div className="row-actions">
                      <button
                        className="small flat"
                        aria-label={'Edit ' + r.tag}
                        onClick={() => {
                          setEditing(r.tag)
                          document.getElementById('release-form')?.scrollIntoView?.()
                        }}
                      >
                        <Pencil />
                      </button>
                      <button
                        className="small flat danger"
                        aria-label={'Delete release ' + r.tag}
                        onClick={() => setRemoving(r.tag)}
                      >
                        <Trash2 />
                      </button>
                    </div>
                  )}
                </div>
                {r.notes ? (
                  <RepoMarkdown ctx={ctx} text={r.notes} folder="" />
                ) : (
                  <p className="muted">No release notes.</p>
                )}
              </article>
            ))
          ) : (
            <Empty icon={Tag} title="No releases yet" compact>
              <p>Publish notes for an existing tag to create a release.</p>
            </Empty>
          )}
          {ctx.canWrite && (
            <form
              id="release-form"
              className="card"
              key={current + (existing ? '!' : '')}
              onSubmit={(e) => {
                e.preventDefault()
                const data = Object.fromEntries(new FormData(e.currentTarget))
                void ctx.run(async () => {
                  await ctx.call('release', data)
                  setEditing(undefined)
                  await ctx.reload()
                })
              }}
            >
              <div className="card-head" style={{ margin: 0 }}>
                <div>
                  <h3>{existing ? 'Edit release ' + existing.tag : 'Publish a release'}</h3>
                  <p>Releases attach notes, written in Markdown, to a tag you have already pushed.</p>
                </div>
              </div>
              {info.tags.length ? (
                <>
                  <label>
                    Tag
                    <select
                      name="title"
                      required
                      value={current}
                      onChange={(e) => {
                        setEditing(undefined)
                        setTag(e.target.value)
                      }}
                    >
                      {[...unreleased, ...info.tags.filter((t) => released.has(t))].map((t) => (
                        <option key={t} value={t}>
                          {t}
                          {released.has(t) ? ' (released)' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Release notes
                    <textarea
                      placeholder="What changed in this release?"
                      name="description"
                      maxLength={8000}
                      defaultValue={existing?.notes ?? ''}
                    />
                  </label>
                  <div className="row">
                    {editing && (
                      <button type="button" onClick={() => setEditing(undefined)}>
                        Cancel
                      </button>
                    )}
                    <button className="primary">{existing ? 'Save release' : 'Publish release'}</button>
                  </div>
                </>
              ) : (
                <p className="muted">
                  Push a tag first, for example <code>git tag v1.0.0 && git push --tags</code>.
                </p>
              )}
            </form>
          )}
        </section>
      )}
      <section className="stack">
        <h2 className="section-title">Tags</h2>
        {!info.tags.length ? (
          <Empty icon={Tag} title="No tags yet" compact>
            <p>
              Tags mark versions. Create one with <code>git tag v1.0.0 && git push --tags</code>.
            </p>
          </Empty>
        ) : !refs ? (
          <Loading label="Loading tags…" />
        ) : (
          <div className="rows">
            {refs.tags.map((t) => (
              <div key={t.name}>
                <Tag />
                <div className="main">
                  <strong className="mono">{t.name}</strong>
                  <small>
                    {t.subject} · <Ago date={t.date} />
                  </small>
                </div>
                {released.has(t.name) && <span className="badge ok">Released</span>}
                <button
                  className="small flat"
                  onClick={() => ctx.go(ctx.link({ tab: 'commit', sha: t.sha }))}
                >
                  <code>{t.sha.slice(0, 7)}</code>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
      {removing && (
        <Confirm
          title="Delete release?"
          confirm="Delete release"
          danger
          close={() => setRemoving(undefined)}
          onConfirm={() =>
            void ctx.run(async () => {
              await ctx.call('unrelease', { title: removing })
              await ctx.reload()
            })
          }
        >
          <p>
            The notes for <code>{removing}</code> will be removed. The tag itself stays in the
            repository.
          </p>
        </Confirm>
      )}
    </div>
  )
}

/** The Settings tab: cloning, the default branch and branch protection. */
export function RepoSettings({ ctx }: { ctx: Ctx }) {
  const { info } = ctx
  const [head, setHead] = useState(ctx.head)
  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      <section className="card">
        <div className="card-head">
          <Terminal />
          <div>
            <h3>Clone</h3>
            <p>Clone with HTTPS and an access token{ctx.clone.ssh ? ', or with SSH and a key' : ''}.</p>
          </div>
        </div>
        <CloneBox ctx={ctx} />
      </section>
      {info.branches.length > 0 && (
        <section className="card">
          <div className="card-head">
            <Code2 />
            <div>
              <h3>Default branch</h3>
              <p>
                The branch new clones check out and the repository page opens on. Merge requests target
                it unless you choose otherwise.
              </p>
            </div>
          </div>
          {ctx.canManage ? (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                void ctx.run(async () => {
                  await ctx.call('default', { target: head })
                  await ctx.reload()
                })
              }}
            >
              <select aria-label="Default branch" value={head} onChange={(e) => setHead(e.target.value)}>
                {info.branches.map((b) => (
                  <option key={b}>{b}</option>
                ))}
              </select>
              <button className="primary" disabled={head === ctx.head}>
                Save
              </button>
            </form>
          ) : (
            <code>{ctx.head}</code>
          )}
        </section>
      )}
      <section className="card">
        <div className="card-head">
          {info.repo.protected ? <Lock /> : <LockOpen />}
          <div>
            <h3>Branch protection</h3>
            <p>
              {info.repo.protected
                ? 'Direct pushes are blocked. Changes must go through the merge queue, and only people who manage the repository can delete branches.'
                : 'Anyone with write access can push directly to any branch.'}
            </p>
          </div>
          <span className={'badge ' + (info.repo.protected ? 'ok' : '')}>
            {info.repo.protected ? 'On' : 'Off'}
          </span>
        </div>
        {ctx.canManage && (
          <button
            className={info.repo.protected ? '' : 'primary'}
            style={{ alignSelf: 'flex-start' }}
            onClick={() =>
              void ctx.run(async () => {
                await ctx.call('protect')
                await ctx.reload()
              })
            }
          >
            {info.repo.protected ? 'Allow direct pushes' : 'Block all direct pushes'}
          </button>
        )}
      </section>
    </div>
  )
}
