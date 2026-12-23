// Git repository tools (drive.read, or git.read for API keys): browsing a repository and comparing
// branches.
import { z } from 'zod'
import { db } from '../../../database/src/client'
import { need } from '../../../domain/src/access'
import { branch, gitAction, rpc } from '../../../domain/src/git'
import { Fault } from '../../../domain/src/policy'
import { PAGE_BYTES } from '../content'
import { describe, itemRef } from '../paths'
import { json, text, type Tools } from './define'
import type { Browse, CommitDetail, History, LogEntry } from '../../../contracts/src/git'

const ref = z.string().min(1).max(4096).describe('The repository’s id or path')
const name = z.string().min(1).max(180)

/** Text cut to a page, saying so. */
const clip = (s: string, max = PAGE_BYTES) =>
  Buffer.byteLength(s) <= max
    ? { text: s, truncated: false }
    : {
        text: Buffer.from(s)
          .subarray(0, max)
          .toString()
          .replace(/\uFFFD$/, ''),
        truncated: true,
      }

/** A commit as agents see it: dates and names, without the abbreviated hash. */
const commitView = (c: LogEntry) => ({
  sha: c.sha,
  author: c.author,
  date: c.date,
  subject: c.subject,
})

/** A repository the person can open: a DevDrive repository, or a Git folder in a mounted folder. */
async function repository(me: Parameters<Tools>[1]['me'], item: string) {
  const d = await describe(me, await itemRef(me, item))
  if (d.item.kind !== 'repo' && !d.entry.repository)
    throw new Fault(d.path + ' is not a Git repository', 400, 'invalid')
  return d
}

export const repoTools: Tools = (t, { me }) => {
  t('browse_repository', {
    title: 'Browse a repository',
    description:
      'A Git repository at a branch: its branches and tags, the files in a folder (or a file’s content when `path` names a file), the folder’s README and recent commits. Repositories in mounted folders are read-only.',
    input: z.object({
      item: ref,
      branch: name.optional().describe('Branch to read. Defaults to the repository’s default branch.'),
      path: z.string().max(2048).default('').describe('Folder or file inside the repository'),
    }),
    keyScope: 'git.read',
    async run({ item, branch: target, path }) {
      const d = await repository(me, item)
      const b = (await gitAction(me.id, {
        id: d.item.id,
        op: 'browse',
        target: target ?? '',
        path: path.replace(/^\/+|\/+$/g, ''),
      })) as Browse
      const content = typeof b.content === 'string' ? clip(b.content) : null
      return json({
        item: d.entry,
        branch: b.current ?? null,
        ...(b.head && { default_branch: b.head }),
        branches: b.branches,
        tags: b.tags,
        path,
        ...(b.missing && { missing: true }),
        files: b.files,
        ...(content && { content: content.text, content_truncated: content.truncated }),
        ...(b.binary && { binary: true }),
        ...(b.large && { too_large: true }),
        readme: clip(b.readme, 20000).text,
        commits: b.commits.filter(Boolean),
        remote: b.repo.remote,
        read_only: !!b.repo.readOnly,
        merge_requests: b.queue.map((q) => ({
          number: q.number,
          title: q.title,
          source: q.source,
          target: q.target,
          merged: q.merged,
        })),
      })
    },
  })

  t('diff_repository', {
    title: 'Compare branches',
    description:
      'The diff of `head` against `base` in a DevDrive repository (what merging head into base would change), and whether they conflict.',
    input: z.object({ item: ref, base: name, head: name }),
    keyScope: 'git.read',
    async run({ item, base, head }) {
      const d = await repository(me, item)
      if (d.item.mount)
        throw new Fault(
          'Comparing branches isn’t available for repositories in mounted folders',
          400,
          'invalid',
        )
      // Same checks as the Git service, so a bad name fails here with a clear message.
      branch(base)
      branch(head)
      await need(db, me.id, d.item.id, 1)
      const r = (await rpc(d.item.id, 'review', { source: head, target: base })) as {
        diff: string
        conflict: boolean
        subject: string
      }
      const diff = clip(r.diff)
      return text(
        {
          item: d.entry,
          base,
          head,
          conflict: r.conflict,
          subject: r.subject,
          truncated: diff.truncated,
        },
        [
          `${d.path}: ${head} into ${base}${r.conflict ? ' (conflicts)' : ''}${diff.truncated ? '. The diff was cut at 256 KB.' : ''}`,
          diff.text || 'No changes.',
        ],
      )
    },
  })

  t('repository_history', {
    title: 'Repository history',
    description:
      'Commits on a branch of a Git repository, newest first, 50 at a time. Give `path` for only the commits that changed a file or folder, and `skip` for later pages.',
    input: z.object({
      item: ref,
      branch: name.optional().describe('Defaults to the repository’s default branch.'),
      path: z.string().max(2048).default('').describe('Only commits that changed this path'),
      skip: z.int().min(0).max(100000).default(0).describe('Commits to skip, for later pages'),
    }),
    keyScope: 'git.read',
    async run({ item, branch: target, path, skip }) {
      const d = await repository(me, item)
      const h = (await gitAction(me.id, {
        id: d.item.id,
        op: 'log',
        target: target ?? '',
        path: path.replace(/^\/+|\/+$/g, ''),
        skip,
      })) as History
      return json({ item: d.entry, commits: h.log.map(commitView), more: h.more })
    },
  })

  t('read_commit', {
    title: 'Read a commit',
    description:
      'One commit of a Git repository by its hash (full or abbreviated): its message, author, date, parents and the changes it made.',
    input: z.object({
      item: ref,
      commit: z
        .string()
        .regex(/^[0-9a-f]{4,40}$/, 'Give a commit hash')
        .describe('Full or abbreviated commit hash'),
    }),
    keyScope: 'git.read',
    async run({ item, commit }) {
      const d = await repository(me, item)
      const c = (await gitAction(me.id, { id: d.item.id, op: 'commit', commit })) as CommitDetail
      const diff = clip(c.diff)
      return text(
        {
          item: d.entry,
          ...commitView(c),
          body: c.body,
          parents: c.parents,
          truncated: diff.truncated,
        },
        [
          `${c.hash} ${c.subject}${c.body ? '\n\n' + c.body : ''}${diff.truncated ? '\n\nThe diff was cut at 256 KB.' : ''}`,
          diff.text || 'No changes.',
        ],
      )
    },
  })
}
