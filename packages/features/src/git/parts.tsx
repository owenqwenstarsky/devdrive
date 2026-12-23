import { Check, GitBranch, KeyRound } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Item } from '../../../contracts/src/client'
import type { Browse } from '../../../contracts/src/git'
import { CopyField, when } from '../../../ui/src/Parts'
import { copyText } from '../../../ui/src/platform'
import { ago, repoLink, type Route, type Tab } from './model'

/** What every part of the repository screen shares. */
export type Ctx = {
  x: Item
  info: Browse
  route: Route
  /** `/repositories/<id>`. */
  root: string
  go: (url: string) => void
  run: (fn: () => Promise<unknown>) => Promise<void>
  /** Runs a repository operation. */
  call: <T>(op: string, data?: object) => Promise<T>
  /** Loads the repository again, after a change. */
  reload: () => Promise<void>
  /** The address of a place in this repository. */
  link: (r: Partial<Route> & { tab: Tab }) => string
  /** The branch shown, and the default branch. Empty when there are no branches. */
  branch: string
  head: string
  readOnly: boolean
  /** A newer view of the repository is loading. */
  busy: boolean
  /** May queue, merge, publish releases and delete branches. */
  canWrite: boolean
  /** May change settings. */
  canManage: boolean
  clone: { https: string; ssh?: string }
  /** Opens the Queue changes dialog, optionally for a branch. */
  queueChanges: (source?: string) => void
}

/** A relative time, with the exact date and time on hover. */
export function Ago({ date }: { date?: string | null }) {
  const text = ago(date)
  if (!date || !text) return null
  return (
    <time dateTime={date} title={when(date)}>
      {text}
    </time>
  )
}

/** A short commit hash that copies the full one. */
export function CopyHash({ sha, hash }: { sha: string; hash?: string }) {
  const [done, set] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <button
      type="button"
      className="small hash"
      title={done ? 'Copied' : 'Copy the full commit hash'}
      aria-label={'Copy commit hash ' + (hash || sha.slice(0, 7))}
      onClick={() =>
        void copyText(sha).then((ok) => {
          set(ok)
          clearTimeout(timer.current)
          timer.current = setTimeout(() => set(false), 1600)
        })
      }
    >
      {done ? <Check /> : null}
      <code>{hash || sha.slice(0, 7)}</code>
    </button>
  )
}

/** Branch picker. Changing it keeps the person where they are on the new branch. */
export function BranchSelect({
  ctx,
  value,
  onChange,
}: {
  ctx: Ctx
  value?: string
  onChange: (branch: string) => void
}) {
  return (
    <label className="branch-select">
      <GitBranch aria-hidden />
      <span className="sr-only">Branch</span>
      <select value={value || ctx.branch} onChange={(e) => onChange(e.target.value)}>
        {ctx.info.branches.map((b) => (
          <option key={b} value={b}>
            {b}
            {b === ctx.head ? ' (default)' : ''}
          </option>
        ))}
      </select>
    </label>
  )
}

/**
 * Markdown from the repository. Raw HTML and images are left out. Links to other files in the
 * repository open them here, on the same branch; other links open outside.
 */
export function RepoMarkdown({ ctx, text, folder }: { ctx: Ctx; text: string; folder: string }) {
  return (
    <article className="markdown">
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          img: () => null,
          a: ({ href: to, children }) => {
            const inside = repoLink(to, folder)
            if (inside == null)
              return to?.startsWith('#') ? (
                <a href={to}>{children}</a>
              ) : (
                <a href={to} target="_blank" rel="noreferrer noopener">
                  {children}
                </a>
              )
            const url = ctx.link({ tab: 'code', branch: ctx.branch, path: inside })
            return (
              <a
                href={url}
                onClick={(e) => {
                  e.preventDefault()
                  ctx.go(url)
                }}
              >
                {children}
              </a>
            )
          },
        }}
      >
        {text}
      </Markdown>
    </article>
  )
}

/** Clone addresses over HTTPS and, when the server offers it, SSH, with how to sign in. */
export function CloneBox({ ctx, compact }: { ctx: Ctx; compact?: boolean }) {
  const [ssh, setSsh] = useState(false)
  const url = ssh && ctx.clone.ssh ? ctx.clone.ssh : ctx.clone.https
  return (
    <div className="clone-box">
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
      <CopyField value={url} label="clone URL" />
      <small>
        {ssh
          ? 'Uses an Ed25519 key added under Security & devices.'
          : 'When Git asks for a password, use an API key with a Git scope. Any username works.'}
      </small>
      {!compact && (
        <button className="small" onClick={() => ctx.go(ssh ? '/settings/security' : '/settings/keys')}>
          <KeyRound /> {ssh ? 'Add an SSH key' : 'Create an API key'}
        </button>
      )}
    </div>
  )
}
