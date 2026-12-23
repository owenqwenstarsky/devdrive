export type Item = {
  id: string
  name: string
  parent: string | null
  kind: string
  owner: string
  level: number
  head: number
  size: number
  updated: string
  trashed: string | null
  star: boolean
  tags: string[]
  /** Mount id for items stored in a mounted host folder; null for My Drive. */
  mount?: string | null
  /** When a mounted trash entry is permanently deleted; My Drive trash uses instance retention. */
  expires?: string | null
  /** Comment capability (view + comment and suggest). Implied by level >= 2. */
  comment?: boolean
  /** Live (simultaneous) editing is on for this native file. */
  live?: boolean
  /** A Git repository found in a mounted folder: a work tree (.git directory) or a bare repository. */
  repo?: 'work' | 'bare' | null
  /** Publishing state of a site (kind 'site'). Absent when the server has no sites address. */
  site?: ItemSite
}
/** What Drive lists show about a site item. */
export type ItemSite = Pick<SiteSummary, 'live' | 'changed' | 'address'> & {
  /** Absent on servers older than files sites. */
  format?: SiteFormat
}
/** A mounted folder the current user can open. Level: Viewer 1, Editor 2, Administrator 3. */
export type MountSummary = {
  id: string
  item: string
  name: string
  writable: boolean
  available: boolean
  seen: string
  level: number
  error: string | null
  /** Desktop apps may sync this mount. */
  sync: boolean
}
/** Indexed size of a mounted folder and its child folders, for choosing what to sync. */
export type FolderSizes = {
  id: string
  size: number
  files: number
  folders: { id: string; name: string; size: number; files: number; repo?: 'work' | 'bare' | null }[]
  /** False when the mount hasn't finished a full scan or the count stopped at its limit. */
  complete: boolean
}
/** One page of a mounted folder, read from the host filesystem. */
export type Listing = {
  items: Item[]
  next: string | null
  total: number
  folder: string
  mount: MountSummary
}
export type Conflict = 'keep' | 'replace' | 'skip'
export type MountMember = { user: string; edit: boolean; email?: string; name?: string; handle?: string }
export type MountRow = {
  id: string
  name: string
  root: string
  path: string
  item: string
  writable: boolean
  hidden: boolean
  watch: boolean
  retention: number
  disabled: boolean
  available: boolean
  error: string | null
  seen: string
  checked: string
  scanned: string | null
  trashBytes: number
  members: MountMember[]
  scan: {
    started: string
    finished: string | null
    directories: number
    entries: number
    error: string | null
  } | null
  capacity: { total: number; free: number } | null
  indexed: number
  trashCount: number
  failed: number
  trashWarning: boolean
  links: boolean
  versions: boolean
  versionCount: number
  versionDays: number
  versionShare: number
  versionBytes: number
  sync: boolean
}
export type MountAdmin = {
  roots: string[]
  mounts: MountRow[]
  filesystems: { total: number; free: number; mounts: string[] }[]
}
export type Root = { name: string; available: boolean; writable: boolean; total?: number; free?: number }
export type Directory = {
  root: string
  path: string
  name: string
  writable: boolean
  total?: number
  free?: number
  mount: string | null
  blocked: string | null
  directories: { name: string; path: string; mount: string | null; blocked: string | null }[]
}
export type Account = { id: string; name: string; email: string; handle: string; admin: boolean }
export type State = {
  me: { handle: string; email: string; id: string; admin: boolean }
  items: Item[]
  mounts?: MountSummary[]
  /** `agents` and `sites` are absent on servers older than AI agent support and Sites. */
  instance: {
    name: string
    banner: string
    quota: number
    retention: number
    agents?: boolean
    sites?: boolean
  }
  usage: { max: number; used: number }
  /**
   * Present only when the server has a sites address (SITES_URL). Older servers never send it, so
   * the Sites section stays hidden there.
   */
  sites?: {
    url: string
    enabled: boolean
    /** The server has files sites. Absent on servers older than them, so clients don't offer them. */
    files?: boolean
  }
  /** The server has API keys. Absent on servers older than them, which hides their settings. */
  apiKeys?: boolean
  cursor: number
  next: string | null
}
/** What the current person may do with an item. Server-computed; the client mirrors it. */
export type Capabilities = {
  level: number
  view: boolean
  /** Post comments and replies. */
  comment: boolean
  /** Propose changes (suggestions) for an editor to accept. */
  suggest: boolean
  edit: boolean
  /** Accept or reject suggestions. */
  accept: boolean
  share: boolean
  owner: boolean
  copy: boolean
  download: boolean
  present: boolean
}
/** Stable position in a Docs tab: block ID plus character offset within that block's text. */
export type RelPos = { block: string; offset: number }
/** Versioned review anchor. Quote context lets a moved anchor be re-found without stealing duplicates. */
export type CommentTarget =
  | {
      v: 1
      kind: 'doc'
      tab: string
      from: RelPos
      to: RelPos
      quote: string
      prefix: string
      suffix: string
    }
  | { v: 1; kind: 'sheet'; tab: string; range: { r0: string; c0: string; r1: string; c1: string } }
  | { v: 1; kind: 'slides'; slide: string; object?: string; quote?: string }
export type CommentInfo = {
  id: string
  author: string
  authorId?: string | null
  text: string
  /** Legacy quote text, 'Document', or a Git discussion key. */
  anchor: string
  created: string
  updated?: string | null
  thread?: string | null
  resolved?: string | null
  resolvedBy?: string | null
  assignee?: string | null
  mentions: string[]
  target?: CommentTarget | null
  base?: number | null
  deleted?: string | null
}
export type DraftInfo = {
  session: string
  base: number
  body: string
  sequence: number
  format: number
  device: string
  created: string
  updated: string
}
export type RevisionInfo = {
  number: number
  created: string
  size: number
  digest?: string | null
  /** Author handle. */
  author?: string
  label?: string | null
  format?: number | null
  /**
   * Mounted files: false when this version's content is not available, because it was not kept
   * (see `host`) or its kept file is missing. Absent means available.
   */
  available?: boolean
  /** Mounted files: the content changed on the host and DevDrive did not keep this version. */
  host?: boolean
  /** Mounted files: how many consecutive versions this not-kept entry stands for. */
  count?: number
}
/** Native format negotiation for this item's kind. */
export type FormatInfo = {
  /** Format version of the head revision (1 for legacy rows, 0 when empty). */
  head: number
  /** Version writes to this item must use: the kind's writer, never below the head's format. */
  write: number
  /** Versions this server accepts. */
  read: number[]
  /** Whether live sessions may start for this kind. */
  collab: boolean
}
export type Member = { id: string; handle: string; email?: string; level: number; comment: boolean }
export type Detail = {
  body?: string
  head: number
  /** Most recent draft for this person (legacy field kept for older callers). */
  draft?: DraftInfo
  /** Every draft this person has for the item, one per editor session. */
  drafts?: DraftInfo[]
  comments: CommentInfo[]
  grants: { email: string; edit: boolean; comment?: boolean }[]
  revisions: RevisionInfo[]
  format?: FormatInfo
  caps?: Capabilities
  live?: boolean
  /** People with access, for mentions and assignment. */
  members?: Member[]
  /** Mounted files: whether the caller may create public links (mount setting and role). */
  links?: boolean
  /** Mounted native files that can't be opened for editing (too large or unreadable), and why. */
  unreadable?: string
  /** Mounted files: whether the caller may delete individual versions (administrators). */
  deleteVersions?: boolean
}
/** One entry in an item's activity history. `actor` is null for changes made on the host. */
/** An AI agent (MCP client) with access to the person's account. */
export type ConnectedAgent = {
  clientId: string
  name: string
  kind: 'desktop' | 'agent'
  /** Host that publishes the agent's identity document; null when it registered itself. */
  verified: string | null
  uri: string | null
  /** Handle of the person here who set it up as an OAuth application. */
  by?: string
  scopes: ('drive.read' | 'drive.write' | 'drive.share' | 'sites.publish')[]
  connected: string
  active: string
}
/** An OAuth application someone set up for an MCP client that can't register itself. */
export type OauthApp = {
  clientId: string
  name: string
  redirects: string[]
  /** Whether it signs in with a client secret as well as its ID. */
  secret: boolean
  created: string
}
/** A new application, with the secret that is only shown once. */
export type NewOauthApp = { app: OauthApp; secret: string | null }
/** Settings → Agents: whether agents may connect, where, and who is connected. */
export type AgentsInfo = {
  enabled: boolean
  url: string
  agents: ConnectedAgent[]
  /** The person's OAuth applications. Absent on servers older than them. */
  apps?: OauthApp[]
}
/** Coding agents the desktop app can set up. */
export type AgentTool = 'claude' | 'codex'
export type AgentAction = 'status' | 'setup' | 'signIn' | 'cancel' | 'remove'
/** One agent CLI on this computer, as the desktop app found it. */
export type AgentSetup = {
  tool: AgentTool
  /** Where the CLI was found; null when it isn't installed. */
  path: string | null
  version: string | null
  /** Whether a server named devdrive is configured, and the URL it points to (null for a non-HTTP one). */
  configured: boolean
  url: string | null
  /** Signed in to that server, when the CLI can tell (Codex); null when unknown (Claude Code). */
  signedIn: boolean | null
  /** A sign-in started from the app is waiting for the browser. */
  signingIn: boolean
}
export type AgentsStatus = {
  /** The signed-in server's MCP URL, or null when the server doesn't support agents (or none). */
  url: string | null
  tools: AgentSetup[]
}
export type ActivityEntry = {
  id: string
  action: string
  actor: string | null
  host: boolean
  created: string
  /** The agent or API key the change was made through, by name. Absent on older servers. */
  via?: string | null
}
/** An active public link. The secret code is only shown once, when the link is created. */
export type LinkInfo = {
  id: string
  version: number
  created: string
  expires: string
  creator: string | null
}
/** A cross-storage copy or move running in the background. */
export type TransferInfo = {
  id: string
  kind: 'copy' | 'move'
  state: 'planning' | 'copying' | 'finishing' | 'done' | 'failed' | 'canceling' | 'canceled'
  files: number
  folders: number
  bytes: number
  doneFiles: number
  doneBytes: number
  skipped: number
  error: string | null
  destination: string | null
  created: string
  updated: string
}
/** Draft write acknowledgement. `sequence` is the durable sequence for this session. */
export type DraftAck = { session: string; sequence: number; updated: string }
/** Response to save and restoreVersion: the updated item and the revision that holds the content. */
export type SaveResult = Item & { revision: number; session?: string; sequence?: number | null }
/** A Drive item resolved by ID (for example an image inserted into a document). */
export type AssetInfo = {
  id: string
  name: string
  kind: string
  head: number
  size: number
  updated: string
}
/**
 * Request fields for draft and save (see packages/domain/src/items.ts).
 * draft:  { id, base, value, session, sequence, writer, device } -> DraftAck
 * save:   { id, base, value, session, sequence, writer, request, label? } -> SaveResult
 */
export type WriteRequest = {
  id: string
  /** Revision the body was edited from. Saves require it to be the current head. */
  base: number
  value: string
  session?: string
  sequence?: number
  /** Format version the client writes (FormatInfo.write). Omitted means 1. */
  writer?: number
  device?: string
  /** Idempotency key: retrying a save with the same key returns the same revision. */
  request?: string
  label?: string
}
/** `files` sites hold a folder of files, such as a built app; each push is a version. */
export type SiteFormat = 'markdown' | 'html' | 'files'
/** A site as people with access (or an administrator) see it in lists. */
export type SiteSummary = {
  /** Also the id of the site's Drive item (kind 'site'). */
  id: string
  /** The Drive item's name. */
  title: string
  slug: string
  format: SiteFormat
  /** Number of the live version; null when unpublished. */
  live: number | null
  /**
   * The draft, or a files site's newest version, differs from the live version. Always true for an
   * unpublished site with content.
   */
  changed: boolean
  /** Public address, built from the server's SITES_URL, the owner's handle and the slug. */
  address: string
  /** Draft size in UTF-8 bytes, or the size of a files site's newest version. */
  bytes: number
  created: string
  edited: string
  /**
   * SHA-256 of the format and draft, or of a files site's newest version (empty before the first push).
   * Sent back as `base` when saving, so a draft changed elsewhere
   * (by an agent, or another window) isn't overwritten. Absent from servers older than this.
   */
  digest?: string
  /**
   * The caller's access, as for Drive items: 1 can view, 2 can edit and publish, 3 owner (can also
   * share, move and trash it). Absent from the administrator's list of every site.
   */
  level?: number
}
/** One site with its draft, for the editor. */
export type SiteDetail = SiteSummary & { draft: string; versions: number }
export type SiteVersionInfo = {
  number: number
  format: SiteFormat
  bytes: number
  created: string
  /** Handle of the account that published it. */
  author: string
  /** Name of the AI agent that published it for the author, if one did. */
  via?: string | null
  live: boolean
  /** Files versions only: how many files it has, and the note given with the push. */
  files?: number
  message?: string
}
/** The files of one version of a files site. `number` is null before the first push. */
export type SiteFiles = { number: number | null; files: { path: string; size: number }[] }
/** One file of a version. `text` is null when it isn't text, or is too large to show. */
export type SiteFileContent = {
  number: number
  path: string
  size: number
  type: string
  text: string | null
}
/** What a push to a files site did. */
export type SitePush = {
  site: SiteSummary
  version: number
  /** False when the files are the same as the newest version's, so no version was added. */
  created: boolean
  files: number
  /** Problems found in the build, such as files it loads from outside the site's address. */
  notes: string[]
}
/** A command that packs a folder and pushes it, with a key that works for this site until `expires`. */
export type SiteUpload = { command: string; url: string; token: string; expires: string }
/** A site in the administrator's list of every site. */
export type SiteAdminRow = SiteSummary & {
  owner: { id: string; handle: string; email: string }
  /** The site's item is in trash, directly or through a folder, so it isn't served. */
  trashed: boolean
}
/** Typed error codes returned with failures. */
export type ErrorCode =
  | 'stale_head'
  | 'stale_draft'
  | 'writer_outdated'
  | 'too_large'
  | 'quota'
  | 'storage_full'
  | 'unavailable'
  | 'forbidden'
  | 'invalid'
  | 'protected'
  | 'conflict'
  | 'generation'
  /** A mounted file changed on the host since it was opened. */
  | 'host_changed'
/** The desktop app's own update, as Settings › Desktop app shows it. */
export type DesktopUpdate = {
  /** Version of the running app. */
  current: string
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'ready'
  /** The newer release, once one was found. */
  latest?: string
  /** Release notes for `latest`. */
  notes?: string
  /** Download progress from 0 to 1, while downloading. */
  progress?: number
  /** When the app last heard from the release server (ISO time). */
  checked?: string
  /** Why the last check or update started from Settings did not work. */
  problem?: string
}
/** A server the desktop app is signed in to. `name` is missing until the person names it. */
export type DesktopServer = { origin: string; name?: string }
/** Every server the desktop app is signed in to, and the one the window shows ('' for none). */
export type DesktopServers = { active: string; servers: DesktopServer[] }
export type Desktop = {
  /**
   * Signs in to a server through the system browser and adds it under `name`. With another server
   * active, the app then reloads the window onto the new one.
   */
  connect: (url: string, name: string) => Promise<string>
  instance: () => Promise<string>
  /**
   * Signs out of one server, the active one by default. Signing out of the active server reloads
   * the window onto the next signed-in server, or the Connect screen when none is left.
   */
  logout: (origin?: string) => Promise<void>
  /** The signed-in servers. Absent in desktop apps older than multiple server support. */
  servers?: () => Promise<DesktopServers>
  /**
   * Reloads the window onto another signed-in server. The switch happens only once the page lets
   * go, so choosing Stay at the unsaved-changes question keeps the current server.
   */
  switchServer?: (origin: string) => Promise<void>
  /** Renames a signed-in server and returns the updated list. */
  renameServer?: (origin: string, name: string) => Promise<DesktopServers>
  sync: (
    folders?: string[],
    paused?: boolean,
  ) => Promise<{ folders: string[]; root: string; status: string; paused: boolean; activity: string[] }>
  /** Sets up Claude Code and Codex. Absent in desktop apps older than AI agent support. */
  agents?: (action: AgentAction, tool?: AgentTool) => Promise<AgentsStatus>
  /**
   * Reads the app's update state or, with an operation, checks for a release, downloads it or
   * restarts into it, without the dialogs the background check shows.
   */
  update?: (op?: 'check' | 'install' | 'restart') => Promise<DesktopUpdate>
  /** Calls the listener on every update state change, such as download progress. Returns an unsubscribe. */
  onUpdate?: (listener: (update: DesktopUpdate) => void) => () => void
  /**
   * The operating system the app runs on (`darwin` on macOS, `win32` on Windows). Both hide the
   * system title bar, so the app's own title bar leaves room for the window buttons. Absent in older
   * apps.
   */
  platform?: string
  /** Calls the listener when the window enters or leaves full screen. Returns an unsubscribe. */
  onWindow?: (listener: (state: { fullScreen: boolean }) => void) => () => void
}
declare global {
  interface Window {
    desktop?: Desktop
  }
}
export const api = (path: string) => '/api/v1/' + path
export const media = (x: Item, query = '') => api('download/' + x.id + '?v=' + x.head + query)
export class RequestError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: ErrorCode,
    public details?: Record<string, unknown>,
  ) {
    super(message)
  }
}
/** True for failures where retrying the same request later may succeed. */
export const retryable = (e: unknown) =>
  !(e instanceof RequestError) || e.status >= 500 || e.status === 408 || e.status === 429
export async function request<T>(path: string, b?: object, method = b ? 'POST' : 'GET'): Promise<T> {
  const res = await fetch(api(path), {
    method,
    headers: { 'x-devdrive': '1' },
    body: b instanceof Blob ? b : b ? JSON.stringify(b) : undefined,
    cache: 'no-store',
  })
  // Proxies and crashed servers may answer with HTML or nothing; never let parsing hide the status.
  const text = await res.text()
  let data: { error?: unknown; code?: ErrorCode; details?: Record<string, unknown> } | undefined
  try {
    data = text ? JSON.parse(text) : undefined
  } catch {
    data = undefined
  }
  if (!res.ok) {
    let message = typeof data?.error === 'string' && data.error ? data.error : failure(res.status)
    // Generic validation failures name the first field that was rejected, so people know what to fix.
    const issues = data?.details?.issues
    if (
      message === 'Check the supplied fields' &&
      Array.isArray(issues) &&
      typeof issues[0] === 'string'
    )
      message += ' (' + issues[0] + ')'
    throw new RequestError(message, res.status, data?.code, data?.details)
  }
  if (data === undefined) throw new RequestError('Unexpected response from server', res.status)
  return data as T
}
/** Message for a failure without a usable JSON body. */
export function failure(status: number) {
  if (status === 401) return 'Sign in to continue'
  if (status === 413) return 'Request too large'
  if (status === 429) return 'Too many requests. Try again shortly.'
  if (status === 507) return 'Server storage is full'
  if (status >= 500) return 'Server unavailable. Try again.'
  return 'Request failed (' + status + ')'
}
export const action = <T = Item>(op: string, data: object = {}) => request<T>('items', { ...data, op })
export const detail = (id: string, base?: number) => action<Detail>('detail', { id, base })
export const browse = (id: string, after = '', limit?: number) =>
  request<Listing>(
    'browse/' + id + '?' + new URLSearchParams({ after, ...(limit ? { limit: String(limit) } : {}) }),
  )
export const mountAction = <T>(op: string, data: object = {}) => request<T>('mounts', { ...data, op })
export const siteAction = <T>(op: string, data: object = {}) => request<T>('sites', { ...data, op })
export async function snapshot() {
  const s = await request<State>('items')
  const seen = new Set<string>()
  while (s.next) {
    if (seen.has(s.next)) throw Error('Inventory changed. Refresh to retry.')
    seen.add(s.next)
    const extra = await request<State>('items?after=' + s.next)
    s.items.push(...extra.items)
    s.next = extra.next
  }
  return s
}
/**
 * Upload IDs kept in sessionStorage so a reload resumes the upload. Storage can be disabled or full
 * (some private modes throw on access); the upload then simply starts over next time.
 */
const resumable = {
  get(key: string) {
    try {
      return globalThis.sessionStorage?.getItem(key) ?? null
    } catch {
      return null
    }
  },
  set(key: string, id: string) {
    try {
      globalThis.sessionStorage?.setItem(key, id)
    } catch {
      // Not resumable after a reload.
    }
  },
  remove(key: string) {
    try {
      globalThis.sessionStorage?.removeItem(key)
    } catch {
      // Nothing stored.
    }
  },
}
export async function upload(
  file: File,
  parent: string | null,
  progress: (n: number) => void,
  x?: Item,
  scope = '',
  conflict: Conflict | '' = '',
) {
  const key = JSON.stringify([scope, parent, x?.id, x?.head, file.name, file.size, file.lastModified])
  let id = resumable.get(key)
  if (!id) {
    id = (
      await request<{ id: string }>('uploads', {
        parent,
        name: file.name,
        size: file.size,
        id: x?.id,
        base: x?.head,
      })
    ).id
    resumable.set(key, id)
  }
  const path = 'uploads/' + id
  try {
    let { offset } = await request<{ offset: number }>(path)
    while (offset < file.size) {
      const chunk = file.slice(offset, offset + 4194304)
      offset = (await request<{ offset: number }>(path + '?offset=' + offset, chunk, 'PATCH')).offset
      progress(offset / file.size)
    }
    await request(path + (conflict ? '?conflict=' + conflict : ''), {})
    resumable.remove(key)
  } catch (e) {
    if (e instanceof RequestError && [404, 409].includes(e.status)) {
      resumable.remove(key)
      await request(path, undefined, 'DELETE').catch(() => {})
    }
    throw e
  }
}
export function bytes(n: number) {
  const i = Math.min(4, Math.max(0, Math.floor(Math.log(n || 1) / Math.log(1024))))
  return +(n / 1024 ** i).toFixed(1) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i]
}
