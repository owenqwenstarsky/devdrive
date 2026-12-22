// The body of a files site's page: pushing a build, from this computer or a terminal, and the files of
// the newest version. The header, versions and settings around it are the site editor's (SiteEditor.tsx).
import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ChevronRight,
  Download,
  File as FileIcon,
  FileArchive,
  Folder,
  FolderUp,
  LoaderCircle,
  SquareTerminal,
  TriangleAlert,
} from 'lucide-react'
import type { Props } from '../App'
import {
  api,
  bytes,
  request,
  siteAction,
  type SiteDetail,
  type SiteFileContent,
  type SiteFiles as Files,
  type SitePush,
  type SiteUpload,
} from '../../../contracts/src/client'
import { CopyField, Empty, Loading } from '../../../ui/src/Parts'
import { Dialog } from '../../../ui/src/Shell'
import { basePath, cleanPath, clutter, ignored } from '../../../sites/src/files'
import { FILE_LIMIT, FILES_MAX, PUSH_LIMIT } from '../../../sites/src/rules'
import { tarBlob } from '../../../sites/src/tar'

export const LIMITS = `Up to ${FILES_MAX.toLocaleString('en')} files, ${bytes(PUSH_LIMIT)} in all.`

/** Address a version, or one file of it, downloads from. */
export const downloadHref = (site: string, version: number, path?: string) =>
  api('download/' + site + '?') +
  new URLSearchParams({ site: '1', v: String(version), ...(path !== undefined && { path }) })

/** Packs a folder chosen in the browser, checking the limits first so nothing is sent in vain. */
export function packFolder(list: File[]) {
  const files: { path: string; file: File }[] = []
  let size = 0
  let left = 0
  for (const file of list) {
    // "out/index.html": the chosen folder itself isn't part of the site.
    const path = cleanPath(file.webkitRelativePath.split('/').slice(1).join('/') || file.name)
    if (!path) throw Error('A site can’t store a file named ' + file.name + '.')
    if (clutter(path)) continue
    if (ignored(path)) {
      left++
      continue
    }
    if (file.size > FILE_LIMIT) throw Error(path + ' is larger than ' + bytes(FILE_LIMIT) + '.')
    size += file.size
    files.push({ path, file })
  }
  if (!files.length) throw Error('That folder has no files to upload.')
  if (files.length > FILES_MAX || size > PUSH_LIMIT)
    throw Error(
      `That folder has ${files.length.toLocaleString('en')} files (${bytes(size)}). ${LIMITS} Choose the build’s output folder, such as out or dist.`,
    )
  return { body: tarBlob(files), left }
}

/** The entries of one folder: its folders first, then its files. */
export function listing(files: Files['files'], folder: string) {
  const folders = new Map<string, { name: string; count: number; size: number }>()
  const here: { name: string; path: string; size: number }[] = []
  for (const f of files) {
    if (!f.path.startsWith(folder)) continue
    const rest = f.path.slice(folder.length)
    const cut = rest.indexOf('/')
    if (cut < 0) here.push({ name: rest, path: f.path, size: f.size })
    else {
      const name = rest.slice(0, cut)
      const known = folders.get(name) ?? { name, count: 0, size: 0 }
      folders.set(name, { name, count: known.count + 1, size: known.size + f.size })
    }
  }
  return { folders: [...folders.values()], files: here }
}

export function SiteFiles({
  site,
  editable,
  run,
  pushed,
}: {
  site: SiteDetail
  editable: boolean
  run: Props['run']
  /** Called with the outcome of a push from this page. */
  pushed: (r: SitePush) => void
}) {
  const [data, dataSet] = useState<Files>(),
    [folder, folderSet] = useState(''),
    [publish, publishSet] = useState(false),
    [busy, busySet] = useState(false),
    [problem, problemSet] = useState(''),
    [notes, notesSet] = useState<string[]>([]),
    [terminal, terminalSet] = useState(false),
    [open, openSet] = useState<string>()
  const picker = useRef<HTMLInputElement>(null),
    archive = useRef<HTMLInputElement>(null)
  // The digest is the newest version's, so this follows pushes from anywhere once the site reloads.
  useEffect(() => {
    let gone = false
    void run(async () => {
      const next = await siteAction<Files>('files', { id: site.id })
      if (gone) return
      dataSet(next)
      folderSet((at) => (next.files.some((f) => f.path.startsWith(at)) ? at : ''))
    })
    return () => {
      gone = true
    }
  }, [site.id, site.digest])

  const push = async (make: () => { body: Blob; left: number }) => {
    problemSet('')
    notesSet([])
    busySet(true)
    try {
      const { body, left } = make()
      const r = await request<SitePush>(
        'sites/' + site.id + '?' + new URLSearchParams({ publish: publish ? '1' : '0' }),
        body,
      )
      notesSet([
        ...r.notes,
        ...(left
          ? [
              `Left out ${left} file${left === 1 ? '' : 's'} that sites don’t store (.env files, Git data and node_modules).`,
            ]
          : []),
      ])
      pushed(r)
    } catch (e) {
      problemSet((e as Error).message)
    } finally {
      busySet(false)
    }
  }
  const base = basePath(site.address)
  const shown = data && listing(data.files, folder)
  const crumbs = folder.split('/').filter(Boolean)
  return (
    <div className="site-files">
      {editable && (
        <section className="card">
          <div className="card-head">
            <FolderUp />
            <div>
              <h3>Push a build</h3>
              <p>
                Each push is stored as a new version. Sites serve static files, so export the app first.{' '}
                {LIMITS}
              </p>
            </div>
          </div>
          <div className="row wrap">
            <button disabled={busy} onClick={() => picker.current?.click()}>
              <Folder /> Upload folder
            </button>
            <button disabled={busy} onClick={() => archive.current?.click()}>
              <FileArchive /> Upload archive
            </button>
            <button disabled={busy} onClick={() => terminalSet(true)}>
              <SquareTerminal /> Use a terminal
            </button>
            <label className="check">
              <input type="checkbox" checked={publish} onChange={(e) => publishSet(e.target.checked)} />{' '}
              Publish it right away
            </label>
          </div>
          <input
            ref={picker}
            type="file"
            hidden
            multiple
            aria-label="Build folder"
            {...{ webkitdirectory: '' }}
            onChange={(e) => {
              const list = [...(e.target.files ?? [])]
              e.target.value = ''
              if (list.length) void push(() => packFolder(list))
            }}
          />
          <input
            ref={archive}
            type="file"
            hidden
            aria-label="Build archive"
            accept=".zip,.tar,.tgz,.gz,application/zip,application/gzip,application/x-tar"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void push(() => ({ body: file, left: 0 }))
            }}
          />
          <p className="muted">
            Build it for <span className="mono">{base}</span>, where this site is served. Next.js: set{' '}
            <code>output: 'export'</code> and <code>basePath: '{base}'</code>, and push <code>out</code>.
            Vite: build with <code>--base={base}/</code>, and push <code>dist</code>.
          </p>
          {busy && (
            <p role="status">
              <LoaderCircle className="spin" /> Uploading…
            </p>
          )}
          {problem && (
            <p className="danger-text" role="alert">
              {problem}
            </p>
          )}
          {!!notes.length && (
            <div className="callout warn" role="alert">
              <TriangleAlert />
              <div>
                <strong>Check this build</strong>
                {notes.map((n) => (
                  <span key={n}>{n}</span>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
      {!shown ? (
        <Loading />
      ) : data.number === null ? (
        <Empty icon={Folder} title="Nothing has been pushed yet" compact>
          <p>
            {editable
              ? 'Push a build above, or ask an AI agent connected to DevDrive to push one.'
              : 'Files appear here after the first push.'}
          </p>
        </Empty>
      ) : (
        <section>
          <div className="row wrap site-files-head">
            <nav aria-label="Folder" className="row wrap">
              <button className="flat small" onClick={() => folderSet('')} disabled={!folder}>
                Version {data.number}
              </button>
              {crumbs.map((name, i) => (
                <span key={i} className="row">
                  <ChevronRight />
                  <button
                    className="flat small"
                    disabled={i === crumbs.length - 1}
                    onClick={() => folderSet(crumbs.slice(0, i + 1).join('/') + '/')}
                  >
                    {name}
                  </button>
                </span>
              ))}
            </nav>
            <a className="button small" href={downloadHref(site.id, data.number)} download>
              <Download /> Download all
            </a>
          </div>
          <div className="rows">
            {folder && (
              <button
                className="site-file"
                onClick={() =>
                  folderSet(
                    crumbs
                      .slice(0, -1)
                      .map((c) => c + '/')
                      .join(''),
                  )
                }
              >
                <ArrowLeft />
                <span>Up one folder</span>
              </button>
            )}
            {shown.folders.map((f) => (
              <button
                key={f.name + '/'}
                className="site-file"
                onClick={() => folderSet(folder + f.name + '/')}
              >
                <Folder />
                <span>{f.name}</span>
                <small>
                  {f.count} file{f.count === 1 ? '' : 's'} · {bytes(f.size)}
                </small>
              </button>
            ))}
            {shown.files.map((f) => (
              <button key={f.path} className="site-file" onClick={() => openSet(f.path)}>
                <FileIcon />
                <span>{f.name}</span>
                <small>{bytes(f.size)}</small>
              </button>
            ))}
          </div>
        </section>
      )}
      {open !== undefined && data?.number != null && (
        <FileView
          site={site.id}
          version={data.number}
          path={open}
          run={run}
          close={() => openSet(undefined)}
        />
      )}
      {terminal && <Terminal site={site} publish={publish} run={run} close={() => terminalSet(false)} />}
    </div>
  )
}

function FileView({
  site,
  version,
  path,
  run,
  close,
}: {
  site: string
  version: number
  path: string
  run: Props['run']
  close: () => void
}) {
  const [file, set] = useState<SiteFileContent>()
  useEffect(() => {
    void run(async () =>
      set(await siteAction<SiteFileContent>('file', { id: site, number: version, path })),
    )
  }, [])
  return (
    <Dialog title={path} close={close} wide>
      <section className="stack">
        {!file ? (
          <Loading />
        ) : file.text === null ? (
          <p className="muted">
            This file can’t be shown as text ({bytes(file.size)}). Download it to open it.
          </p>
        ) : (
          <pre className="site-version-source">{file.text}</pre>
        )}
        <div className="dialog-actions">
          <a className="button" href={downloadHref(site, version, path)} download>
            <Download /> Download
          </a>
        </div>
      </section>
    </Dialog>
  )
}

function Terminal({
  site,
  publish,
  run,
  close,
}: {
  site: SiteDetail
  publish: boolean
  run: Props['run']
  close: () => void
}) {
  const [folder, folderSet] = useState('out'),
    [made, madeSet] = useState<SiteUpload>(),
    [busy, busySet] = useState(false)
  return (
    <Dialog title="Push from a terminal" close={close} wide>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          busySet(true)
          void run(async () =>
            madeSet(
              await siteAction<SiteUpload>('upload', { id: site.id, folder: folder.trim(), publish }),
            ),
          ).finally(() => busySet(false))
        }}
      >
        <label>
          Build folder
          <input
            name="folder"
            required
            value={folder}
            onChange={(e) => {
              folderSet(e.target.value)
              madeSet(undefined)
            }}
          />
          <small>Relative to where you run the command: out for Next.js, dist for Vite.</small>
        </label>
        {made && (
          <>
            <CopyField value={made.command} label="command" />
            <p className="muted">
              Works for 30 minutes and only for this site.{' '}
              {publish ? 'Each push is published right away.' : 'Pushes aren’t published.'} Anyone with
              the command can push, so don’t share it.
            </p>
          </>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            {made ? 'Done' : 'Cancel'}
          </button>
          {!made && (
            <button className="primary" disabled={busy || !folder.trim()}>
              Get command
            </button>
          )}
        </div>
      </form>
    </Dialog>
  )
}
