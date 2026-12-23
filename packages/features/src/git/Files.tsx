import {
  BookOpen,
  ChevronRight,
  Copy,
  Check,
  Download,
  File,
  FileCode,
  FileImage,
  FileText,
  Folder,
  FolderUp,
  GitBranch,
  GitCommitHorizontal,
  History,
  Link2,
  Package,
  Search,
  Tag,
  Terminal,
  FileQuestion,
  GitMerge,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { bytes } from '../../../contracts/src/client'
import type { FileList, RawFile, TreeEntry } from '../../../contracts/src/git'
import { Code } from '../../../ui/src/Code'
import { Dialog } from '../../../ui/src/Shell'
import { Empty, Loading } from '../../../ui/src/Parts'
import { copyText, downloadBlob } from '../../../ui/src/platform'
import { extension, find, fromBase64, imageType, isMarkdown, lineCount, logOf, plural } from './model'
import { Ago, BranchSelect, CloneBox, CopyHash, RepoMarkdown, type Ctx } from './parts'

const CODE = new Set(
  'ts tsx js jsx mjs cjs json py rb go rs java kt swift c h cpp hpp cs php sh bash zsh css scss html xml yml yaml toml sql lua dart vue svelte'.split(
    ' ',
  ),
)
function EntryIcon({ entry }: { entry: TreeEntry }) {
  if (entry.folder) return <Folder className="folder-icon" />
  if (entry.type === 'module') return <Package />
  if (entry.type === 'link') return <Link2 />
  if (imageType(entry.name)) return <FileImage />
  if (CODE.has(extension(entry.name))) return <FileCode />
  if (isMarkdown(entry.name) || ['txt', 'rst'].includes(extension(entry.name))) return <FileText />
  return <File />
}

/** Downloads a file from the repository on a branch. */
async function download(ctx: Ctx, path: string) {
  const raw = await ctx.call<RawFile>('raw', { target: ctx.branch, path })
  downloadBlob(new Blob([fromBase64(raw.data)]), raw.name)
}

function ImagePreview({ ctx, path }: { ctx: Ctx; path: string }) {
  const [src, setSrc] = useState<string>()
  const [failed, setFailed] = useState('')
  useEffect(() => {
    let live = true
    setSrc(undefined)
    ctx
      .call<RawFile>('raw', { target: ctx.branch, path })
      .then((raw) => live && setSrc('data:' + imageType(path) + ';base64,' + raw.data))
      .catch((e: Error) => live && setFailed(e.message))
    return () => {
      live = false
    }
  }, [ctx.branch, path])
  if (failed) return <p className="file-message">{failed}</p>
  if (!src) return <Loading label="Loading image…" />
  return (
    <div className="image-preview">
      <img src={src} alt={path.split('/').pop()} />
    </div>
  )
}

function FileView({ ctx }: { ctx: Ctx }) {
  const { info, route } = ctx
  const name = route.path.split('/').pop() || ''
  const markdown = isMarkdown(name) && info.content != null
  const [preview, setPreview] = useState(true)
  const [copied, setCopied] = useState(false)
  const text = info.content ?? ''
  const image = imageType(name)
  const meta = [
    info.content != null && plural(lineCount(text), 'line'),
    info.size != null && bytes(info.size),
  ].filter(Boolean)
  return (
    <section className="panel file-view">
      <div className="file-head">
        <strong className="file-name">{name}</strong>
        {meta.length > 0 && <small>{meta.join(' · ')}</small>}
        <span className="end" />
        {markdown && (
          <div className="segmented" role="group" aria-label="Show as">
            <button aria-pressed={preview} onClick={() => setPreview(true)}>
              Preview
            </button>
            <button aria-pressed={!preview} onClick={() => setPreview(false)}>
              Code
            </button>
          </div>
        )}
        {info.content != null && (
          <button
            className="small"
            title="Copy the file’s contents"
            onClick={() =>
              void copyText(text).then((ok) => {
                setCopied(ok)
                setTimeout(() => setCopied(false), 1600)
              })
            }
          >
            {copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy'}
          </button>
        )}
        <button className="small" onClick={() => void ctx.run(() => download(ctx, route.path))}>
          <Download /> Download
        </button>
        <button
          className="small"
          onClick={() => ctx.go(ctx.link({ tab: 'commits', branch: route.branch, path: route.path }))}
        >
          <History /> History
        </button>
      </div>
      {info.content != null ? (
        markdown && preview ? (
          <RepoMarkdown ctx={ctx} text={text} folder={route.path.split('/').slice(0, -1).join('/')} />
        ) : text ? (
          <Code filename={name} text={text} />
        ) : (
          <p className="file-message">This file is empty.</p>
        )
      ) : image && !info.large ? (
        <ImagePreview ctx={ctx} path={route.path} />
      ) : (
        <div className="file-message">
          <p>
            {info.large
              ? 'This file is too large to show here.'
              : 'This is a binary file, so it isn’t shown.'}
          </p>
          <button onClick={() => void ctx.run(() => download(ctx, route.path))}>
            <Download /> Download {info.size != null ? '(' + bytes(info.size) + ')' : ''}
          </button>
        </div>
      )}
    </section>
  )
}

function Listing({ ctx }: { ctx: Ctx }) {
  const { info, route } = ctx
  const open = (p: string) => ctx.go(ctx.link({ tab: 'code', branch: route.branch, path: p }))
  const parent = route.path.split('/').slice(0, -1).join('/')
  return (
    <div className="file-list" role="group" aria-label="Files">
      {route.path && (
        <button className="file-row up" onClick={() => open(parent)}>
          <FolderUp />
          <span className="name">..</span>
        </button>
      )}
      {info.files.map((f) =>
        f.type === 'module' ? (
          <div className="file-row" key={f.name} title="Git submodule">
            <EntryIcon entry={f} />
            <span className="name">{f.name}</span>
            <small className="size">submodule</small>
          </div>
        ) : (
          <button
            className="file-row"
            key={f.name}
            onClick={() => open([route.path, f.name].filter(Boolean).join('/'))}
          >
            <EntryIcon entry={f} />
            <span className="name">{f.name}</span>
            <small className="size">{!f.folder && f.size != null ? bytes(f.size) : ''}</small>
          </button>
        ),
      )}
      {!info.files.length && <p className="file-message">This folder is empty.</p>}
    </div>
  )
}

/** The latest commit that changed the folder or file shown. */
function LastCommit({ ctx }: { ctx: Ctx }) {
  const c = ctx.info.last ?? logOf(ctx.info)[0]
  if (!c) return null
  const open = () => ctx.go(ctx.link({ tab: 'commit', sha: c.sha }))
  return (
    <div className="commit-bar">
      <GitCommitHorizontal size={16} />
      {c.author && <strong>{c.author}</strong>}
      <button className="flat subject" onClick={open} title={c.subject}>
        {c.subject}
      </button>
      <span className="end" />
      <CopyHash sha={c.sha} hash={c.hash} />
      <small>
        <Ago date={c.date} />
      </small>
      <button
        className="small flat"
        onClick={() =>
          ctx.go(ctx.link({ tab: 'commits', branch: ctx.route.branch, path: ctx.route.path }))
        }
      >
        <History /> History
      </button>
    </div>
  )
}

/** The repository has no commits yet: how to push the first one. */
function FirstPush({ ctx }: { ctx: Ctx }) {
  const [ssh, setSsh] = useState(false)
  const url = ssh && ctx.clone.ssh ? ctx.clone.ssh : ctx.clone.https
  return (
    <section className="card first-push">
      <div className="card-head">
        <Terminal />
        <div>
          <h3>Push your first commit</h3>
          <p>
            This repository is empty. From an existing project folder, add it as a remote and push.{' '}
            {ssh
              ? 'Git signs in with an SSH key added under Security & devices.'
              : 'When Git asks for a password, use an API key that can change repositories. Any username works.'}
          </p>
        </div>
        {ctx.clone.ssh && (
          <div className="segmented" role="group" aria-label="Clone over">
            <button aria-pressed={!ssh} onClick={() => setSsh(false)}>
              HTTPS
            </button>
            <button aria-pressed={ssh} onClick={() => setSsh(true)}>
              SSH
            </button>
          </div>
        )}
      </div>
      <pre>
        git remote add origin {url}
        {'\n'}git push -u origin main
      </pre>
      <p className="muted">Starting from nothing? Clone it instead, then commit and push:</p>
      <pre>git clone {url}</pre>
      <button
        style={{ alignSelf: 'flex-start' }}
        onClick={() => ctx.go(ssh ? '/settings/security' : '/settings/keys')}
      >
        {ssh ? 'Add an SSH key' : 'Create an API key'}
      </button>
    </section>
  )
}

function About({ ctx }: { ctx: Ctx }) {
  const { info } = ctx
  const open = info.queue.filter((q) => !q.merged && !q.closed).length
  const latest = info.releases[0]
  return (
    <aside className="repo-about">
      <h3>Clone</h3>
      <CloneBox ctx={ctx} compact />
      <h3>About</h3>
      <dl className="about-list">
        <div>
          <dt>
            <GitBranch /> Default branch
          </dt>
          <dd>
            <code>{ctx.head}</code>
          </dd>
        </div>
        <div>
          <dt>
            <GitBranch /> Branches
          </dt>
          <dd>
            <button className="flat link" onClick={() => ctx.go(ctx.link({ tab: 'branches' }))}>
              {info.branches.length}
            </button>
          </dd>
        </div>
        {!ctx.readOnly && (
          <div>
            <dt>
              <GitMerge /> Open in queue
            </dt>
            <dd>
              <button className="flat link" onClick={() => ctx.go(ctx.link({ tab: 'queue' }))}>
                {open}
              </button>
            </dd>
          </div>
        )}
      </dl>
      <h3>{ctx.readOnly ? 'Tags' : 'Releases'}</h3>
      {latest ? (
        <button className="latest-release" onClick={() => ctx.go(ctx.link({ tab: 'releases' }))}>
          <Tag />
          <span>
            <strong>{latest.tag}</strong>
            <small>
              Latest <Ago date={latest.created} />
            </small>
          </span>
        </button>
      ) : info.tags.length ? (
        <div className="chips">
          {info.tags.slice(0, 8).map((t) => (
            <span className="chip" key={t}>
              <Tag size={12} /> {t}
            </span>
          ))}
          {info.tags.length > 8 && (
            <button className="flat link small" onClick={() => ctx.go(ctx.link({ tab: 'releases' }))}>
              All {info.tags.length} tags
            </button>
          )}
        </div>
      ) : (
        <p>No tags yet</p>
      )}
    </aside>
  )
}

/** The Code tab: a branch's files, a file, or the instructions for an empty repository. */
export function Files({ ctx, openFinder }: { ctx: Ctx; openFinder: () => void }) {
  const { info, route, x } = ctx
  if (!info.branches.length)
    return ctx.readOnly ? (
      <Empty icon={GitBranch} title="No commits yet">
        <p>This repository in a mounted folder has no branches. Commit to it on the host.</p>
      </Empty>
    ) : (
      <FirstPush ctx={ctx} />
    )
  const segs = route.path ? route.path.split('/') : []
  const isFile = !info.missing && (typeof info.content === 'string' || !!info.binary || !!info.large)
  const goPath = (p: string) => ctx.go(ctx.link({ tab: 'code', branch: route.branch, path: p }))
  const wanted = !ctx.busy && route.branch && route.branch !== info.current
  return (
    <>
      <div className="row wrap repo-toolbar">
        <BranchSelect
          ctx={ctx}
          onChange={(b) =>
            ctx.go(
              ctx.link({
                tab: 'code',
                branch: b === ctx.head && !route.path ? '' : b,
                path: route.path,
              }),
            )
          }
        />
        <div className="path" aria-label="Path">
          <button aria-current={!route.path ? 'location' : undefined} onClick={() => goPath('')}>
            {x.name}
          </button>
          {segs.map((seg, i) => (
            <span className="row" key={i} style={{ gap: 2 }}>
              <ChevronRight size={14} />
              <button
                aria-current={i === segs.length - 1 ? 'location' : undefined}
                onClick={() => goPath(segs.slice(0, i + 1).join('/'))}
              >
                {seg}
              </button>
            </span>
          ))}
        </div>
        <span className="end" />
        <button className="small" onClick={openFinder} title="Go to file (T)">
          <Search /> Go to file <kbd>T</kbd>
        </button>
      </div>
      {wanted && (
        <p className="repo-note" role="status">
          The branch <code>{route.branch}</code> doesn’t exist. Showing <code>{info.current}</code>.
        </p>
      )}
      <div className="split repo-files">
        <div className="repo-main">
          {info.missing ? (
            <section className="panel">
              <Empty icon={FileQuestion} title="Not on this branch" compact>
                <p>
                  <code>{route.path}</code> doesn’t exist on <code>{info.current}</code>.
                </p>
                <button onClick={() => goPath('')}>Go to the top of {info.current}</button>
              </Empty>
            </section>
          ) : (
            <section className="panel">
              <LastCommit ctx={ctx} />
              {isFile ? null : <Listing ctx={ctx} />}
            </section>
          )}
          {isFile && <FileView ctx={ctx} key={route.branch + ':' + route.path} />}
          {!isFile && !info.missing && info.readme && (
            <section className="panel readme">
              <div className="readme-label">
                <BookOpen /> {info.readmeName || 'README'}
              </div>
              {info.readmeName && !isMarkdown(info.readmeName) ? (
                <pre className="readme-text">{info.readme}</pre>
              ) : (
                <RepoMarkdown ctx={ctx} text={info.readme} folder={route.path} />
              )}
            </section>
          )}
        </div>
        <About ctx={ctx} />
      </div>
    </>
  )
}

/** “Go to file”: every path on the branch, filtered as you type. */
export function Finder({ ctx, close }: { ctx: Ctx; close: () => void }) {
  const [list, setList] = useState<FileList>()
  const [failed, setFailed] = useState('')
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLUListElement>(null)
  useEffect(() => {
    let live = true
    ctx
      .call<FileList>('files', { target: ctx.branch })
      .then((l) => live && setList(l))
      .catch((e: Error) => live && setFailed(e.message))
    return () => {
      live = false
    }
  }, [ctx.branch])
  const results = useMemo(() => (list ? find(list.files, query) : []), [list, query])
  const pick = (p: string) => {
    close()
    ctx.go(ctx.link({ tab: 'code', branch: ctx.route.branch || '', path: p }))
  }
  useEffect(() => setActive(0), [query])
  useEffect(() => {
    listRef.current?.children[active]?.scrollIntoView?.({ block: 'nearest' })
  }, [active])
  return (
    <Dialog title="Go to file" close={close} wide className="finder" light>
      <input
        type="search"
        aria-label="File name"
        placeholder={'Search files on ' + ctx.branch}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            const step = e.key === 'ArrowDown' ? 1 : -1
            setActive((a) => Math.min(Math.max(a + step, 0), Math.max(results.length - 1, 0)))
          } else if (e.key === 'Enter' && results[active]) {
            e.preventDefault()
            pick(results[active])
          }
        }}
      />
      {failed ? (
        <p className="muted">{failed}</p>
      ) : !list ? (
        <Loading label="Loading files…" />
      ) : results.length ? (
        <ul className="finder-results" ref={listRef} role="listbox" aria-label="Matching files">
          {results.map((p, i) => {
            const cut = p.lastIndexOf('/') + 1
            return (
              <li key={p} role="option" aria-selected={i === active}>
                <button
                  className="flat"
                  tabIndex={-1}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(p)}
                >
                  <EntryIcon entry={{ name: p, folder: false }} />
                  <span className="name">{p.slice(cut)}</span>
                  <small>{p.slice(0, cut)}</small>
                </button>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="muted">{list.files.length ? 'No matching files.' : 'This branch has no files.'}</p>
      )}
      {list?.truncated && (
        <small>Only the first {list.files.length.toLocaleString()} files are searched.</small>
      )}
    </Dialog>
  )
}
