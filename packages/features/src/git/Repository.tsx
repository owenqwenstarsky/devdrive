import { Code } from '../../../ui/src/Code'
import { useEffect, useState } from 'react'
import Markdown from 'react-markdown'
import {
  ArrowRight,
  BookOpen,
  ChevronRight,
  Code2,
  Copy,
  Check,
  FileCode,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  History,
  Lock,
  LockOpen,
  MessageSquare,
  Plus,
  Settings,
  Share2,
  Tag,
  TriangleAlert,
  CircleCheck,
  Terminal,
  KeyRound,
} from 'lucide-react'
import type { Open } from '../App'
import { request, detail, action, type Detail } from '../../../contracts/src/client'
import { Dialog } from '../../../ui/src/Shell'
import { Avatar, CopyField, Empty, Loading, useInstanceOrigin } from '../../../ui/src/Parts'
import { COPY_FAILED, copyText } from '../../../ui/src/platform'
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
  /** readOnly: a repository found in a mounted folder, which can be browsed and cloned only. */
  repo: { remote: string; protected: boolean; readOnly?: boolean }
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
const tabIcons = [Code2, GitMerge, History, GitBranch, Tag, Settings]
const paths = ['', 'queue', 'commits', 'branches', 'releases', 'settings']
/** Splits a `%h %an • %s` log line into its parts. */
function commit(line: string) {
  const [hash = '', ...rest] = line.split(' ')
  const text = rest.join(' ')
  const at = text.indexOf(' • ')
  return at < 0
    ? { hash, author: '', subject: text }
    : { hash, author: text.slice(0, at), subject: text.slice(at + 3) }
}
function lineClass(l: string) {
  if (l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') || l.startsWith('index '))
    return 'muted'
  if (l.startsWith('@@')) return 'hunk'
  return l.startsWith('+') ? 'added' : l.startsWith('-') ? 'removed' : ''
}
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
    origin = useInstanceOrigin(),
    [copied, copy] = useState<'copied' | 'failed' | ''>('')
  const root = '/repositories/' + x.id,
    tab = parts[2] || '',
    path = tab === 'tree' ? parts.slice(3).map(decodeURIComponent).join('/') : ''
  const call = <T,>(op: string, data: object = {}) =>
    request<T>('git', { id: x.id, op, target, path, ...data })
  const load = async () => set(await call<Info>('browse'))
  useEffect(() => {
    void run(load)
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
  if (!info)
    return (
      <main>
        <Loading label="Opening repository…" />
      </main>
    )
  const clone = origin + '/git/' + info.repo.remote
  const open = info.queue.filter((t) => !t.merged).length
  // Read-only repositories have no merge queue, releases or settings; their links show the code.
  const readOnly = !!info.repo.readOnly
  const view = readOnly && ['queue', 'releases', 'settings'].includes(tab) ? '' : tab
  const shownTabs = tabs.flatMap((v, i) => (readOnly && [1, 4, 5].includes(i) ? [] : [i]))
  const branchSelect = (
    <select aria-label="Branch" value={info.current || target} onChange={(e) => branch(e.target.value)}>
      {info.branches.map((t) => (
        <option key={t}>{t}</option>
      ))}
    </select>
  )
  const fileLink = (p: string) => root + '/tree/' + p.split('/').map(encodeURIComponent).join('/')
  const segments = path ? path.split('/') : []
  const latest = info.commits[0] ? commit(info.commits[0]) : undefined
  const discussionItems = comment?.comments.filter((c) => q && c.anchor === 'queue/' + q.id) || []
  return (
    <main className="repository">
      <div className="row wrap repo-heading">
        <GitBranch />
        <h1>{x.name}</h1>
        {readOnly ? (
          <span className="badge" title="Found in a mounted folder. Browse and clone only.">
            <Lock /> Read-only
          </span>
        ) : (
          <span className="badge">
            <Lock /> Private
          </span>
        )}
        {info.repo.protected && <span className="badge accent">Protected</span>}
        <span className="end" />
        <button
          title={copied === 'failed' ? COPY_FAILED : clone}
          onClick={() =>
            // Copy inside the click (a user gesture); a refused clipboard is not an error.
            void copyText(clone).then((ok) => {
              copy(ok ? 'copied' : 'failed')
              setTimeout(() => copy(''), ok ? 1600 : 6000)
            })
          }
        >
          {copied === 'copied' ? <Check /> : <Copy />}{' '}
          {copied === 'copied' ? 'Copied' : copied === 'failed' ? 'Couldn’t copy' : 'Copy clone URL'}
        </button>
        {x.level === 3 && (
          <button onClick={() => share(x)}>
            <Share2 /> Share
          </button>
        )}
      </div>
      <nav className="repo-tabs" aria-label="Repository">
        {shownTabs.map((i) => {
          const v = tabs[i]
          const Icon = tabIcons[i]
          const active = (view === 'tree' ? '' : view) === paths[i]
          return (
            <button
              key={v}
              aria-current={active ? 'page' : undefined}
              className={active ? 'active' : ''}
              onClick={() => go(root + '/' + paths[i])}
            >
              <Icon />
              {v}
              {i === 1 && open > 0 && <span className="count">{open}</span>}
            </button>
          )
        })}
      </nav>
      {view === 'queue' ? (
        <div className="split queue">
          <aside>
            <div className="queue-head">
              <h2>Merge queue</h2>
              {x.level > 1 && (
                <button className="small secondary" onClick={() => show(true)}>
                  <Plus /> Queue
                </button>
              )}
            </div>
            <div className="segmented" role="group" aria-label="Queue filter">
              <button aria-pressed={!history} onClick={() => past(false)}>
                Active
              </button>
              <button aria-pressed={history} onClick={() => past(true)}>
                History
              </button>
            </div>
            {queue.map((t) => (
              <button
                key={t.id}
                className={t === q ? 'chosen' : ''}
                onClick={() => go(root + '/queue/' + t.number)}
              >
                <GitMerge />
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
            {!queue.length && (
              <p className="hint">{history ? 'No merged changes yet.' : 'Nothing is queued.'}</p>
            )}
          </aside>
          {q ? (
            <main>
              <div className="entry-head">
                <div>
                  <h2>
                    {q.title} <span className="muted">#{q.number}</span>
                  </h2>
                  <div className="branch-flow">
                    <code>{q.source}</code>
                    <ArrowRight />
                    <code>{q.target}</code>
                  </div>
                </div>
                {!history && x.level > 1 && (
                  <button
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
              {q.description && <p className="entry-description">{q.description}</p>}
              {diff ? (
                <>
                  <div className="merge-box">
                    {q.merged ? (
                      <span className="badge accent">
                        <GitMerge /> Merged
                      </span>
                    ) : diff.conflict ? (
                      <span className="badge bad">
                        <TriangleAlert /> Conflicts must be resolved locally
                      </span>
                    ) : diff.a === diff.b ? (
                      <span className="badge">Up to date</span>
                    ) : (
                      <span className="badge ok">
                        <CircleCheck /> No conflicts
                      </span>
                    )}
                    {!history && x.level > 1 && (
                      <div className="actions">
                        <select
                          aria-label="Merge strategy"
                          value={strategy}
                          onChange={(e) => method(e.target.value)}
                        >
                          <option value="merge">Merge commit</option>
                          <option value="squash">Squash and merge</option>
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
                          <GitMerge /> Merge
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="review-tabs">
                    <nav aria-label="Review">
                      <button className={!discussion ? 'active' : ''} onClick={() => talk(false)}>
                        <FileCode /> Files changed
                      </button>
                      <button className={discussion ? 'active' : ''} onClick={() => talk(true)}>
                        <MessageSquare /> Discussion
                        {discussionItems.length > 0 && (
                          <span className="count">{discussionItems.length}</span>
                        )}
                      </button>
                    </nav>
                    {!discussion && (
                      <div className="segmented" role="group" aria-label="Diff layout">
                        <button aria-pressed={!split} onClick={() => splitSet(false)}>
                          Unified
                        </button>
                        <button aria-pressed={split} onClick={() => splitSet(true)}>
                          Split
                        </button>
                      </div>
                    )}
                  </div>
                  {discussion ? (
                    <section className="comments">
                      {discussionItems.map((c, i) => (
                        <div className="comment" key={i}>
                          <Avatar name={c.author} />
                          <div>
                            <strong>{c.author}</strong>
                            <p>{c.text}</p>
                          </div>
                        </div>
                      ))}
                      {!discussionItems.length && (
                        <p className="muted">No comments yet. Start the discussion below.</p>
                      )}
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
                          <textarea
                            name="text"
                            required
                            aria-label="Comment"
                            placeholder="Leave a comment"
                          />
                          <button className="primary" style={{ alignSelf: 'flex-end' }}>
                            Comment
                          </button>
                        </form>
                      )}
                    </section>
                  ) : (
                    <div className="split diff">
                      {(split ? ['+', '-'] : ['']).map((skip) => (
                        <pre key={skip}>
                          {diff.diff.split('\n').map((l, i) => (
                            <div key={i} className={skip && l.startsWith(skip) ? '' : lineClass(l)}>
                              {skip && l.startsWith(skip) ? ' ' : l || ' '}
                            </div>
                          ))}
                        </pre>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <Loading label="Loading changes…" />
              )}
            </main>
          ) : (
            <main>
              <Empty icon={GitMerge} title={history ? 'No merged changes' : 'Nothing queued'} compact>
                <p>Queue a branch to review its changes and merge it into a target branch.</p>
                {x.level > 1 && !history && (
                  <button className="primary" onClick={() => show(true)}>
                    <Plus /> Queue changes
                  </button>
                )}
              </Empty>
            </main>
          )}
        </div>
      ) : tab === 'branches' ? (
        info.branches.length ? (
          <div className="rows">
            {info.branches.map((b) => (
              <div key={b}>
                <GitBranch />
                <div className="main">
                  <strong className="mono">{b}</strong>
                </div>
                {b === info.current && <span className="badge accent">Current</span>}
                <button
                  className="small"
                  onClick={() => {
                    branch(b)
                    go(root)
                  }}
                >
                  Browse files
                </button>
              </div>
            ))}
          </div>
        ) : (
          <Empty icon={GitBranch} title="No branches yet" compact>
            <p>
              {readOnly
                ? 'This repository has no commits yet.'
                : 'Push a commit to create the first branch.'}
            </p>
          </Empty>
        )
      ) : tab === 'commits' ? (
        <>
          <div className="row wrap repo-toolbar">
            {branchSelect}
            <small>Showing the latest {info.commits.filter(Boolean).length} commits</small>
          </div>
          {info.commits.filter(Boolean).length ? (
            <div className="rows">
              {info.commits.filter(Boolean).map((line, i) => {
                const c = commit(line)
                return (
                  <div key={i}>
                    <GitCommitHorizontal />
                    <div className="main">
                      <span>{c.subject}</span>
                      {c.author && <small>{c.author}</small>}
                    </div>
                    <code>{c.hash}</code>
                  </div>
                )
              })}
            </div>
          ) : (
            <Empty icon={History} title="No commits yet" compact />
          )}
        </>
      ) : view === 'settings' ? (
        <div className="stack" style={{ maxWidth: 760 }}>
          <section className="card">
            <div className="card-head">
              <Terminal />
              <div>
                <h3>Clone over HTTPS</h3>
                <p>
                  When Git asks for a password, use an access token from Security & devices. Any username
                  works.
                </p>
              </div>
            </div>
            <CopyField value={clone} label="clone URL" />
          </section>
          <section className="card">
            <div className="card-head">
              {info.repo.protected ? <Lock /> : <LockOpen />}
              <div>
                <h3>Branch protection</h3>
                <p>
                  {info.repo.protected
                    ? 'Direct pushes are blocked. Changes must go through the merge queue.'
                    : 'Anyone with write access can push directly to any branch.'}
                </p>
              </div>
              <span className={'badge ' + (info.repo.protected ? 'ok' : '')}>
                {info.repo.protected ? 'On' : 'Off'}
              </span>
            </div>
            {x.level === 3 && (
              <button
                className={info.repo.protected ? '' : 'primary'}
                style={{ alignSelf: 'flex-start' }}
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
        </div>
      ) : view === 'releases' ? (
        <div className="stack" style={{ maxWidth: 760 }}>
          {info.releases.length ? (
            info.releases.map((t) => (
              <article className="card" key={t.tag}>
                <div className="card-head">
                  <Tag />
                  <div>
                    <h3>{t.tag}</h3>
                    <p style={{ whiteSpace: 'pre-wrap' }}>{t.notes || 'No release notes.'}</p>
                  </div>
                </div>
              </article>
            ))
          ) : (
            <Empty icon={Tag} title="No releases yet" compact>
              <p>Publish notes for an existing tag to create a release.</p>
            </Empty>
          )}
          {x.level > 1 && (
            <form
              className="card"
              onSubmit={(e) => {
                e.preventDefault()
                const data = Object.fromEntries(new FormData(e.currentTarget))
                void run(async () => {
                  await call('release', data)
                  await load()
                })
              }}
            >
              <div className="card-head" style={{ margin: 0 }}>
                <div>
                  <h3>Publish a release</h3>
                  <p>Releases attach notes to a tag you have already pushed.</p>
                </div>
              </div>
              {info.tags.length ? (
                <>
                  <label>
                    Tag
                    <select name="title" required>
                      {info.tags.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Release notes
                    <textarea placeholder="What changed in this release?" name="description" />
                  </label>
                  <button className="primary">Publish release</button>
                </>
              ) : (
                <p className="muted">
                  Push a tag first, for example <code>git tag v1.0.0 && git push --tags</code>.
                </p>
              )}
            </form>
          )}
        </div>
      ) : !info.branches.length && readOnly ? (
        <Empty icon={GitBranch} title="No commits yet">
          <p>This repository in a mounted folder has no branches. Commit to it on the host.</p>
        </Empty>
      ) : !info.branches.length ? (
        <section className="card" style={{ maxWidth: 760 }}>
          <div className="card-head">
            <Terminal />
            <div>
              <h3>Push your first commit</h3>
              <p>
                This repository is empty. From an existing project folder, add it as a remote and push.
                When Git asks for a password, use an access token. Any username works.
              </p>
            </div>
          </div>
          <pre>
            git remote add origin {clone}
            {'\n'}git push -u origin main
          </pre>
          <p className="muted">Starting from nothing? Clone it instead, then commit and push:</p>
          <pre>git clone {clone}</pre>
          <button style={{ alignSelf: 'flex-start' }} onClick={() => go('/settings/security')}>
            <KeyRound /> Create an access token
          </button>
        </section>
      ) : (
        <>
          <div className="row wrap repo-toolbar">
            {branchSelect}
            <div className="path" aria-label="Path">
              <button aria-current={!path ? 'location' : undefined} onClick={() => go(root)}>
                {x.name}
              </button>
              {segments.map((seg, i) => (
                <span className="row" key={i} style={{ gap: 2 }}>
                  <ChevronRight size={14} />
                  <button
                    aria-current={i === segments.length - 1 ? 'location' : undefined}
                    onClick={() => go(fileLink(segments.slice(0, i + 1).join('/')))}
                  >
                    {seg}
                  </button>
                </span>
              ))}
            </div>
            <small className="end">
              {info.branches.length} {info.branches.length === 1 ? 'branch' : 'branches'} ·{' '}
              {info.tags.length} {info.tags.length === 1 ? 'tag' : 'tags'}
            </small>
          </div>
          <div className="split repo-files">
            <section className="panel">
              {latest && (
                <div className="commit-bar">
                  <GitCommitHorizontal size={16} />
                  {latest.author && <strong>{latest.author}</strong>}
                  <span>{latest.subject}</span>
                  <code className="end">{latest.hash}</code>
                </div>
              )}
              {info.content != null ? (
                <Code filename={path} text={info.content} />
              ) : (
                info.files.map((t) => (
                  <button
                    key={t.name}
                    onClick={() => go(fileLink([path, t.name].filter(Boolean).join('/')))}
                  >
                    {t.folder ? <Folder className="folder-icon" /> : <FileCode />}
                    {t.name}
                  </button>
                ))
              )}
              {!path && info.readme && (
                <>
                  <div className="readme-label">
                    <BookOpen /> README
                  </div>
                  <article className="markdown">
                    <Markdown skipHtml components={{ img: () => null }}>
                      {info.readme}
                    </Markdown>
                  </article>
                </>
              )}
            </section>
            <aside>
              <h3>Clone</h3>
              <CopyField value={clone} label="clone URL" />
              <h3>{readOnly ? 'Tags' : 'Releases'}</h3>
              {info.tags.length ? (
                <div className="chips">
                  {info.tags.map((t) => (
                    <span className="chip" key={t}>
                      <Tag size={12} /> {t}
                    </span>
                  ))}
                </div>
              ) : (
                <p>No tags yet</p>
              )}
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
            <div className="row" style={{ alignItems: 'flex-end' }}>
              {['source', 'target'].map((k, i) => (
                <label key={k} className="grow">
                  {k === 'source' ? 'From branch' : 'Into branch'}
                  <select required name={k} defaultValue={k === 'target' ? info.current : ''}>
                    <option value="">Choose branch</option>
                    {info.branches.map((b) => (
                      <option key={b}>{b}</option>
                    ))}
                  </select>
                  {i === 0 && <span className="sr-only">merges into</span>}
                </label>
              ))}
            </div>
            <label>
              Title
              <input name="title" placeholder="Defaults to the latest commit title" />
            </label>
            <label>
              Description
              <textarea name="description" placeholder="Optional context for reviewers" />
            </label>
            <div className="dialog-actions">
              <button type="button" onClick={() => show(false)}>
                Cancel
              </button>
              <button className="primary">Queue changes</button>
            </div>
          </form>
        </Dialog>
      )}
    </main>
  )
}
