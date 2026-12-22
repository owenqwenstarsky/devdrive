import { useState, type ReactNode } from 'react'
import { Globe } from 'lucide-react'
import type { Props } from '../App'
import {
  bytes,
  siteAction,
  type SiteDetail,
  type SiteFormat,
  type SiteSummary,
} from '../../../contracts/src/client'
import { Empty } from '../../../ui/src/Parts'
import {
  bytesOf,
  formatOf,
  SITE_LIMIT,
  slugify,
  slugPattern,
  TITLE_MAX,
  TITLE_RULE,
  titleAllowed,
} from '../../../sites/src/rules'
import { SiteEditor } from './SiteEditor'

export const formatNames: Record<SiteFormat, string> = {
  markdown: 'Markdown',
  html: 'HTML',
  files: 'Files',
}
/** "Live · v3", "Live · v3 · Unpublished changes" or "Draft". */
export function siteStatus(x: Pick<SiteSummary, 'live' | 'changed'>) {
  if (x.live === null) return { label: 'Draft', tone: '' }
  return x.changed
    ? { label: 'Live · v' + x.live + ' · Unpublished changes', tone: 'warn' }
    : { label: 'Live · v' + x.live, tone: 'ok' }
}

/** /sites/<id> opens a site in the editor. Sites are listed with other items in All files. */
export function Sites(props: Props) {
  const { s, parts } = props
  if (!s.sites) return <SitesUnavailable title="Sites aren’t set up on this server" />
  if (!s.sites.enabled)
    return <SitesUnavailable title="Sites are turned off on this server" admin={s.me.admin} />
  return <SiteEditor {...props} id={parts[1]} key={parts[1]} />
}
function SitesUnavailable({ title, admin }: { title: string; admin?: boolean }) {
  return (
    <main>
      <Empty icon={Globe} title={title}>
        <p>
          {admin
            ? 'Turn them on in Administration → Sites.'
            : 'Ask an administrator of this server about publishing sites.'}
        </p>
      </Empty>
    </main>
  )
}

/** Reads a chosen file as a site source. Fails for files that aren't Markdown or HTML, or are too large. */
export async function readSource(file: File) {
  const format = formatOf(file.name)
  if (!format) throw Error('Choose a Markdown (.md) or HTML (.html) file.')
  if (file.size > SITE_LIMIT) throw Error('That file is larger than ' + bytes(SITE_LIMIT) + '.')
  const text = await file.text()
  if (bytesOf(text) > SITE_LIMIT) throw Error('That file is larger than ' + bytes(SITE_LIMIT) + '.')
  return { format, text, title: file.name.replace(/\.[^.]+$/, '') }
}

/**
 * The form for a new site, for Drive's New dialog. `before` goes at the top of the form (the item
 * type picker). `handle` is the account whose address the site gets; it's unknown in a folder
 * someone else owns, where the site belongs to the folder's owner.
 */
export function NewSiteForm({
  origin,
  handle,
  parent,
  files = false,
  before,
  close,
  run,
  created,
}: {
  origin: string
  handle?: string
  parent: string | null
  /** Offers files sites, on servers that have them. */
  files?: boolean
  before?: ReactNode
  close: () => void
  run: Props['run']
  created: (x: SiteDetail) => void
}) {
  const [title, titleSet] = useState(''),
    [slug, slugSet] = useState(''),
    [typed, typedSet] = useState(false),
    [format, formatSet] = useState<SiteFormat>('markdown'),
    [source, sourceSet] = useState<{ name: string; text: string }>(),
    [problem, problemSet] = useState(''),
    [busy, busySet] = useState(false)
  const effective = typed ? slug : slugify(title)
  const titleOk = titleAllowed(title.trim())
  const valid = !!title.trim() && titleOk && slugPattern.test(effective)
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!valid) return
        busySet(true)
        void run(async () => {
          try {
            created(
              await siteAction<SiteDetail>('create', {
                title: title.trim(),
                slug: effective,
                format,
                source: format === 'files' ? '' : (source?.text ?? ''),
                parent,
              }),
            )
          } finally {
            busySet(false)
          }
        })
      }}
    >
      {before}
      <label>
        Format
        <select name="format" value={format} onChange={(e) => formatSet(e.target.value as SiteFormat)}>
          <option value="markdown">Markdown page</option>
          <option value="html">HTML page</option>
          {files && <option value="files">Files (a built website)</option>}
        </select>
        {format === 'files' && (
          <small>
            For apps built with Next.js, Vite and similar. You push the build after creating it.
          </small>
        )}
      </label>
      {format !== 'files' && (
        <label>
          Start from a file (optional)
          <input
            type="file"
            accept=".md,.markdown,.html,.htm,text/markdown,text/html"
            onChange={(e) => {
              const file = e.target.files?.[0]
              problemSet('')
              if (!file) return sourceSet(undefined)
              readSource(file).then(
                (r) => {
                  sourceSet({ name: file.name, text: r.text })
                  formatSet(r.format)
                  if (!title.trim()) titleSet(r.title)
                },
                (err: Error) => {
                  sourceSet(undefined)
                  problemSet(err.message)
                  e.target.value = ''
                },
              )
            }}
          />
          {problem ? (
            <small className="danger-text" role="alert">
              {problem}
            </small>
          ) : (
            <small>Without a file the site starts empty.</small>
          )}
        </label>
      )}
      <label>
        Title
        <input
          name="title"
          required
          autoFocus
          maxLength={TITLE_MAX}
          value={title}
          aria-invalid={!titleOk}
          onChange={(e) => titleSet(e.target.value)}
        />
        {titleOk ? (
          <small>Also the site’s name in your files.</small>
        ) : (
          <small className="danger-text">{TITLE_RULE}.</small>
        )}
      </label>
      <label>
        Address
        <input
          name="slug"
          required
          maxLength={63}
          value={effective}
          aria-invalid={!!effective && !slugPattern.test(effective)}
          onChange={(e) => {
            typedSet(true)
            slugSet(e.target.value.toLowerCase())
          }}
        />
        <small className="mono">{origin + '/' + (handle ?? '…') + '/' + (effective || '…')}</small>
        {!handle && (
          <small>This folder’s owner owns sites created here, so the site uses their address.</small>
        )}
        {!!effective && !slugPattern.test(effective) && (
          <small className="danger-text">
            Use lowercase letters, digits and hyphens, starting with a letter or digit.
          </small>
        )}
      </label>
      <div className="dialog-actions">
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button className="primary" disabled={!valid || busy}>
          {busy ? 'Creating…' : 'Create site'}
        </button>
      </div>
    </form>
  )
}
