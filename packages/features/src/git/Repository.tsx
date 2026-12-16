import { Code } from '../../../ui/src/Code'
import { useEffect, useState } from 'react'
import Markdown from 'react-markdown'
import { Folder, FileCode, GitBranch, GitMerge } from 'lucide-react'
import type { Open } from '../App'
import { request, detail, action, type Detail } from '../../../contracts/src/client'
import { Dialog } from '../../../ui/src/Shell'
type Entry = {
  id: number
  number: number
  title: string
  description: string
  source: string
  target: string
  merged: string | null
}
type Info = {
  repo: { remote: string; protected: boolean }
  current: string
  commits: string[]
  branches: string[]
  tags: string[]
  readme: string
  files: { name: string; folder: boolean }[]
  content?: string
  queue: Entry[]
  releases: { tag: string; notes: string }[]
}
type Diff = { diff: string; conflict: boolean; a: string; b: string }
const tabs = ['Code', 'Merge queue', 'Commits', 'Branches', 'Releases', 'Settings']
const paths = ['', 'queue', 'commits', 'branches', 'releases', 'settings']
export function Repository({ x, go, run, parts, share }: Open) {
  const [info, set] = useState<Info>(),
    [target, branch] = useState('main'),
    [modal, show] = useState(false),
    [history, past] = useState(false),
    [diff, review] = useState<Diff>(),
    [split, splitSet] = useState(false),
    [comment, comments] = useState<Detail>(),
    [discussion, talk] = useState(false),
    [strategy, method] = useState('merge'),
    [origin, host] = useState(location.origin)
  const root = '/repositories/' + x.id,
    tab = parts[2] || '',
    path = tab === 'tree' ? parts.slice(3).map(decodeURIComponent).join('/') : ''
  const call = <T,>(op: string, data: object = {}) =>
    request<T>('git', { id: x.id, op, target, path, ...data })
  const load = async () => set(await call<Info>('browse'))
  useEffect(() => {
    void run(load)
    window.desktop?.instance().then(host)
  }, [path, target, tab])
  const queue = info?.queue.filter((t) => !!t.merged === history) || []
  const q = queue.find((t) => t.number === Number(parts[3])) || queue[0]
  useEffect(() => {
    let valid = true
    review(undefined)
    talk(false)
    if (q && tab === 'queue')
      void run(async () => {
        const d = await call<Diff>('review', { entry: q.id })
        if (valid) {
          review(d)
          comments(await detail(x.id))
        }
      })
    return () => {
      valid = false
    }
  }, [q, tab])
  if (!info) return <main>Opening repository…</main>
  const clone = origin + '/git/' + info.repo.remote
  const branchSelect = (
    <select value={info.current || target} onChange={(e) => branch(e.target.value)}>
      {info.branches.map((t) => (
        <option key={t}>{t}</option>
      ))}
    </select>
  )
  const fileLink = (p: string) => root + '/tree/' + p.split('/').map(encodeURIComponent).join('/')
  return (
    <main className="repository">
      <div className="row wrap repo-heading">
        <GitBranch />
        <h1>{x.name}</h1>
        <small>Private</small>
        <button className="end" onClick={() => navigator.clipboard.writeText(clone)}>
          Copy clone URL
        </button>
        {x.level === 3 && <button onClick={() => share(x)}>Share</button>}
      </div>
      <nav>
        {tabs.map((v, i) => (
          <button
            key={v}
            className={(tab === 'tree' ? '' : tab) === paths[i] ? 'active' : ''}
            onClick={() => go(root + '/' + paths[i])}
          >
            {v} {(i === 1 && info.queue.filter((t) => !t.merged).length) || ''}
          </button>
        ))}
      </nav>
      {tab === 'queue' ? (
        <div className="split">
          <aside>
            <div className="row">
              <h2>Queue</h2>
              {x.level > 1 && (
                <button className="end" onClick={() => show(true)}>
                  + Queue changes
                </button>
              )}
            </div>
            <nav>
              <button className={!history ? 'active' : ''} onClick={() => past(false)}>
                Active
              </button>
              <button className={history ? 'active' : ''} onClick={() => past(true)}>
                History
              </button>
            </nav>
            {queue.map((t) => (
              <button
                key={t.id}
                className={t === q ? 'chosen' : ''}
                onClick={() => go(root + '/queue/' + t.number)}
              >
                <GitMerge />
                <span>
                  {t.title} #{t.number}
                  <small>
                    {t.source} → {t.target}
                  </small>
                </span>
              </button>
            ))}
          </aside>
          {q ? (
            <main>
              <div className="row">
                <h2>
                  {q.title} #{q.number}
                </h2>
                {!history && x.level > 1 && (
                  <button
                    className="end"
                    onClick={() =>
                      run(async () => {
                        await call('raise', { entry: q.id })
                        await load()
                      })
                    }
                  >
                    Move up
                  </button>
                )}
              </div>
              <code>
                {q.source} → {q.target}
              </code>
              <p>{q.description}</p>
              {diff && (
                <>
                  <div className="row wrap">
                    <strong>
                      {q.merged
                        ? 'Merged'
                        : diff.conflict
                          ? 'Conflict'
                          : diff.a === diff.b
                            ? 'Up to date'
                            : '✓ No conflicts'}
                    </strong>
                    {!history && x.level > 1 && (
                      <>
                        <select
                          className="end"
                          value={strategy}
                          onChange={(e) => method(e.target.value)}
                        >
                          <option value="merge">Merge commit</option>
                          <option value="squash">Squash</option>
                        </select>
                        <button
                          disabled={diff.conflict || diff.a === diff.b}
                          className="primary"
                          onClick={() =>
                            run(async () => {
                              try {
                                await call('merge', { entry: q.id, a: diff.a, b: diff.b, strategy })
                              } finally {
                                await load()
                              }
                            })
                          }
                        >
                          Merge
                        </button>
                      </>
                    )}
                  </div>
                  <nav>
                    <button className={!discussion ? 'active' : ''} onClick={() => talk(false)}>
                      Files changed
                    </button>
                    <button className={discussion ? 'active' : ''} onClick={() => talk(true)}>
                      Discussion
                    </button>
                    <button onClick={() => splitSet(!split)}>{split ? 'Unified' : 'Split'}</button>
                  </nav>
                  {discussion ? (
                    <section>
                      {comment?.comments
                        .filter((c) => c.anchor === 'queue/' + q.id)
                        .map((c, i) => (
                          <p key={i}>
                            <b>{c.author}</b> {c.text}
                          </p>
                        ))}
                      {x.level > 1 && (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault()
                            const f = e.currentTarget
                            void run(async () => {
                              await action('comment', {
                                id: x.id,
                                anchor: 'queue/' + q.id,
                                value: new FormData(f).get('text'),
                              })
                              comments(await detail(x.id))
                              f.reset()
                            })
                          }}
                        >
                          <textarea name="text" required />
                          <button>Add comment</button>
                        </form>
                      )}
                    </section>
                  ) : (
                    <div className="split">
                      {(split ? ['+', '-'] : ['']).map((skip) => (
                        <pre key={skip}>
                          {diff.diff.split('\n').map((l, i) => (
                            <div
                              key={i}
                              className={
                                l.startsWith('+') ? 'added' : l.startsWith('-') ? 'removed' : ''
                              }
                            >
                              {skip && l.startsWith(skip) ? ' ' : l || ' '}
                            </div>
                          ))}
                        </pre>
                      ))}
                    </div>
                  )}
                </>
              )}
            </main>
          ) : (
            <main>Queue a branch to review its changes.</main>
          )}
        </div>
      ) : tab === 'branches' ? (
        info.branches.map((b) => (
          <button
            key={b}
            onClick={() => {
              branch(b)
              go(root)
            }}
          >
            <GitBranch />
            {b}
          </button>
        ))
      ) : tab === 'commits' ? (
        <>
          {branchSelect}
          <pre>{info.commits.join('\n')}</pre>
        </>
      ) : tab === 'settings' ? (
        <section>
          <code>{clone}</code>
          {x.level === 3 && (
            <button
              onClick={() =>
                run(async () => {
                  await call('protect')
                  await load()
                })
              }
            >
              {info.repo.protected ? 'Allow direct pushes' : 'Block all direct pushes'}
            </button>
          )}
        </section>
      ) : tab === 'releases' ? (
        <section>
          {info.releases.map((t) => (
            <article key={t.tag}>
              <h2>{t.tag}</h2>
              <p>{t.notes}</p>
            </article>
          ))}
          {x.level > 1 && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const data = Object.fromEntries(new FormData(e.currentTarget))
                void run(async () => {
                  await call('release', data)
                  await load()
                })
              }}
            >
              <select name="title" required>
                {info.tags.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
              <textarea placeholder="Release notes" name="description" />
              <button>Publish release for existing tag</button>
            </form>
          )}
        </section>
      ) : !info.branches.length ? (
        <>
          <h2>Push your first commit</h2>
          <pre>
            git remote add origin {clone}
            {'\n'}git push -u origin main
          </pre>
          <button onClick={() => go('/settings/security')}>Create Git token</button>
        </>
      ) : (
        <>
          <div className="row wrap tools">
            {branchSelect}
            <button onClick={() => go(root)}>{x.name}</button>
            {path && (
              <button onClick={() => go(fileLink(path.split('/').slice(0, -1).join('/')))}>
                ↑ {path}
              </button>
            )}
            <small>
              {info.branches.length} branches · {info.tags.length} tags
            </small>
          </div>
          <div className="split repo-files">
            <section className="panel">
              <code>{info.commits[0]}</code>
              {info.content != null ? (
                <Code filename={path} text={info.content} />
              ) : (
                info.files.map((t) => (
                  <button
                    key={t.name}
                    onClick={() => go(fileLink([path, t.name].filter(Boolean).join('/')))}
                  >
                    {t.folder ? <Folder /> : <FileCode />}
                    {t.name}
                  </button>
                ))
              )}
              {!path && (
                <article className="markdown">
                  <Markdown skipHtml components={{ img: () => null }}>
                    {info.readme}
                  </Markdown>
                </article>
              )}
            </section>
            <aside>
              <h3>Clone via HTTPS</h3>
              <code>{clone}</code>
              <hr />
              <h3>Releases</h3>
              {info.tags.join(' · ') || 'No tags yet'}
            </aside>
          </div>
        </>
      )}
      {modal && (
        <Dialog title="Queue changes" close={() => show(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const data = Object.fromEntries(new FormData(e.currentTarget))
              void run(async () => {
                const entry = await call<Entry>('queue', data)
                await load()
                past(false)
                show(false)
                go(root + '/queue/' + entry.number)
              })
            }}
          >
            {['source', 'target'].map((k) => (
              <label key={k}>
                {k}
                <select required name={k} defaultValue={k === 'target' ? info.current : ''}>
                  <option value="">Choose branch</option>
                  {info.branches.map((b) => (
                    <option key={b}>{b}</option>
                  ))}
                </select>
              </label>
            ))}
            <input name="title" placeholder="Use latest commit title" />
            <textarea name="description" placeholder="Optional description" />
            <button>Queue changes</button>
          </form>
        </Dialog>
      )}
    </main>
  )
}
