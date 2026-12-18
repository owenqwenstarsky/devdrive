/**
 * What the repository operations of `POST /api/v1/git` return. The Git service produces these
 * shapes and the repository screen and agent tools read them. Older servers leave out the fields
 * marked optional, so readers must cope without them.
 */

/** One commit in a history listing. */
export type LogEntry = {
  /** Full object name. */
  sha: string
  /** Abbreviated object name. */
  hash: string
  author: string
  email: string
  /** Author date, ISO 8601. */
  date: string
  subject: string
}

/** An entry in a folder listing. */
export type TreeEntry = {
  name: string
  folder: boolean
  /** blob (file), tree (folder), link (symbolic link) or module (Git submodule). */
  type?: 'blob' | 'tree' | 'link' | 'module'
  /** Size in bytes, for files and links. */
  size?: number
}

export type QueueState = {
  id: number
  number: number
  title: string
  description: string
  source: string
  target: string
  /** The merge commit, once merged. */
  merged: string | null
  /** When the entry was closed without merging. */
  closed?: string | null
  /** When it was queued. Absent for entries queued before this was recorded. */
  created?: string | null
  /** The handle of the person who queued it. */
  authorName?: string
}

export type Release = { tag: string; notes: string; created?: string }

export type Browse = {
  repo: { remote: string; protected: boolean; readOnly?: boolean }
  /** The branch shown. Absent when the repository has no branches. */
  current?: string
  /** The default branch: the one clones check out. */
  head?: string
  branches: string[]
  tags: string[]
  /** Recent commits as `<hash> <author> • <subject>` lines. Prefer `log`. */
  commits: string[]
  /** Recent commits on the branch shown. */
  log?: LogEntry[]
  /** The latest commit that changed the folder or file shown. */
  last?: LogEntry | null
  /** The README of the folder shown, or of the repository root on older servers. */
  readme: string
  readmeName?: string
  files: TreeEntry[]
  /** The file's text when the path names a text file small enough to show. */
  content?: string | null
  /** For a file: its size, and why it has no content. */
  size?: number
  binary?: boolean
  large?: boolean
  /** The path doesn't exist on this branch. */
  missing?: boolean
  /** SSH clone access is turned on for this server. */
  ssh?: boolean
  queue: QueueState[]
  releases: Release[]
}

export type Review = {
  diff: string
  conflict: boolean
  /** Source and target commits that were reviewed. Merging requires them unchanged. */
  a: string
  b: string
  subject?: string
  /** Commits on the source branch that the target lacks. */
  commits?: LogEntry[]
}

export type CommitDetail = LogEntry & {
  body: string
  parents: string[]
  diff: string
}

export type History = { log: LogEntry[]; more: boolean }

export type BranchInfo = {
  name: string
  sha: string
  date: string
  author: string
  subject: string
  /** Commits this branch has that the default branch lacks, and the reverse. */
  ahead?: number
  behind?: number
}

export type TagInfo = { name: string; sha: string; date: string; subject: string }

export type Refs = { head: string; branches: BranchInfo[]; tags: TagInfo[] }

export type FileList = { files: string[]; truncated: boolean }

export type RawFile = { name: string; size: number; data: string }
