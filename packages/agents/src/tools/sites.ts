// Site tools: drafting (drive.write), publishing (sites.publish) and reading (drive.read) the sites the
// person can open. Sites are Drive items of kind 'site', so access follows Drive's sharing, and the
// item tools move, rename, star and trash them. Every call goes through siteCommand(), the same
// operations as the site editor, so limits, quota, the Sites-off rule and audit events are shared.
// Files sites hold a build: agents with a terminal push a folder with a command from push_site_build,
// so its files never pass through the model, and others send files with push_site_files.
// Agents can't delete sites. Registered only when SITES_URL is set.
import type { User } from '@prisma/client'
import { z } from 'zod'
import { db } from '../../../database/src/client'
import { siteCommand, unchanged } from '../../../domain/src/sites'
import { need } from '../../../domain/src/access'
import { forbidden, tooLarge } from '../../../domain/src/errors'
import { Fault } from '../../../domain/src/policy'
import { readBytes } from '../../../storage/src/backend'
import type {
  SiteDetail,
  SiteFileContent,
  SiteFiles,
  SitePush,
  SiteSummary,
  SiteUpload,
  SiteVersionInfo,
} from '../../../contracts/src/client'
import { basePath } from '../../../sites/src/files'
import {
  formatOf,
  MESSAGE_MAX,
  SITE_LIMIT,
  siteFormats,
  slugify,
  slugPattern,
  TITLE_MAX,
  type PageFormat,
  type SiteFormat,
} from '../../../sites/src/rules'
import { applyEdits, decodeText, PAGE_LINES, pageLines, splitLines, unifiedDiff } from '../content'
import { describe, itemRef } from '../paths'
import { nativeFile, nativeText } from '../native'
import { DIFF_LIMIT, folderAt, textEdits } from './write'
import { json, text, type Tools } from './define'

const site = z
  .string()
  .min(1)
  .max(100)
  .describe('A site id, from list_sites. It is also the id of the site’s Drive item.')
const expectedDraft = z
  .string()
  .regex(/^[0-9a-f]{64}$/, 'A draft_digest from get_site')
  .describe(
    'The draft_digest you read (get_site, or the result of your last change). The call fails with stale_draft if the draft changed since.',
  )
const format = z.enum(siteFormats)
const source = z.string().max(SITE_LIMIT)
const fromItem = z
  .string()
  .min(1)
  .max(4096)
  .describe(
    'A drive item to take the content from: a Markdown or HTML file (or other text file, with format), or a Doc, which becomes Markdown. An id or a path.',
  )
const tab = z.string().max(200).optional().describe('With a Doc in from_item: one tab, by id or title')
const offset = z.int().min(0).default(0).describe('Zero-based line to start from')
const limit = z
  .int()
  .min(1)
  .max(PAGE_LINES * 5)
  .default(PAGE_LINES)
const number = z.int().min(1).describe('Version number, from list_site_versions')

const note = z
  .string()
  .max(MESSAGE_MAX)
  .optional()
  .describe('A short note on what changed, shown in the site’s versions')
const publishNow = z
  .boolean()
  .default(false)
  .describe(
    'Make the new version live at once. Needs the Publish sites permission. Only when the person asks.',
  )
const inVersion = z
  .int()
  .min(1)
  .optional()
  .describe('Version number, from list_site_versions. Defaults to the newest version.')

const HINTS = {
  unavailable:
    'Check the site id with list_sites, and a from_item id or path with list_folder or search. Sites and items you can’t open, and sites in trash, look the same as ones that don’t exist.',
  stale_draft:
    'The draft changed since you read it, perhaps in the DevDrive editor. Call get_site again, then redo your change against the new draft_digest.',
  conflict:
    'If a site already uses this address, choose another slug. Otherwise call get_site again, then retry.',
  forbidden:
    'This needs a change in DevDrive, such as edit access to the site, an administrator turning Sites back on, or the person allowing Publish sites. Tell the person.',
  too_large:
    'A single-page site can be at most 2,000,000 bytes. A files site can hold 10,000 files, 25 MB each and 100 MB together.',
}

/** A site as agents see it. */
const shape = (s: SiteSummary) => ({
  id: s.id,
  title: s.title,
  slug: s.slug,
  format: s.format,
  address: s.address,
  // Where the site is served: what a build has to use as its base path.
  ...(s.format === 'files' && { base_path: basePath(s.address) }),
  published: s.live !== null,
  live_version: s.live,
  unpublished_changes: s.changed,
  bytes: s.bytes,
  created: s.created,
  edited: s.edited,
  // Null for a files site nothing was pushed to.
  draft_digest: s.digest || null,
  can_edit: (s.level ?? 3) >= 2,
})

/** Images a single-page site can't load: anything but data URLs and http(s) addresses. */
export function localImages(text: string) {
  const sources = [
    ...[...text.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]*)/g)].map((m) => m[1]),
    ...[...text.matchAll(/<img\b[^>]*?\ssrc\s*=\s*["']?([^"'\s>]*)/gi)].map((m) => m[1]),
  ]
  return sources.filter((src) => !/^(data:|https?:\/\/|\/\/)/i.test(src)).length
}
const notes = (text: string) => {
  const n = localImages(text)
  return n
    ? {
        notes: [
          `${n === 1 ? '1 image points' : n + ' images point'} to an address the site can’t load, such as a file in the drive. Use a data URL or an external address instead.`,
        ],
      }
    : {}
}

/** Content for a draft from a drive item, with the format its name implies (null for other text). */
async function readItem(me: User, ref: string, docTab: string | undefined) {
  const d = await describe(me, await itemRef(me, ref))
  const x = d.item
  if (x.kind === 'doc') {
    const { file } = await nativeFile(me, x)
    const doc = nativeText(file, docTab).text
    return { text: doc, format: 'markdown' as PageFormat | null, path: d.path, doc: true }
  }
  if (x.kind !== 'file')
    throw new Fault(
      d.path + ' can’t be made into a site. Use a Markdown or HTML file, or a Doc.',
      400,
      'invalid',
    )
  if (docTab) throw new Fault('tab is for Docs only', 400, 'invalid')
  // A byte-order mark and one byte more than the limit, so a file just over it is reported.
  const r = await readBytes(me.id, x.id, SITE_LIMIT + 4)
  if (r.truncated) throw tooLarge(r.size, SITE_LIMIT)
  const decoded = decodeText(r.data)
  if (decoded === null) throw new Fault(d.path + ' isn’t a text file', 400, 'invalid')
  return { text: decoded.replace(/^\uFEFF/, ''), format: formatOf(x.name), path: d.path, doc: false }
}

/** A one-line description of a site for text results. */
function headline(s: ReturnType<typeof shape>) {
  const state = s.published
    ? `published (version ${s.live_version}) at ${s.address}${s.unpublished_changes ? ', with unpublished changes' : ''}`
    : `not published; it will be at ${s.address}`
  return `Site ${JSON.stringify(s.title)} (${s.format}, id ${s.id}): ${state}. draft_digest ${s.draft_digest}.`
}

export const siteTools: Tools = (t, { me, agent }) => {
  const sites = <T>(op: string, body: object = {}) => siteCommand(me, { ...body, op }) as Promise<T>
  const draft = { scope: 'drive.write' as const, hints: HINTS }
  const publish = { scope: 'sites.publish' as const, openWorld: true, hints: HINTS }
  // Pushing stores a version, which only people with access see; making it live needs Publish sites.
  const pushes = {
    ...draft,
    openWorld: true,
    writes: { destructive: false, idempotent: false },
    stepUp: async (a: Record<string, unknown>) =>
      a.publish === true ? ('sites.publish' as const) : null,
  }
  const mayPublish = (wanted: boolean) => {
    if (wanted && !agent.scopes.includes('sites.publish'))
      throw forbidden('Publishing needs the Publish sites permission')
  }

  t('list_sites', {
    title: 'List sites',
    description:
      'Sites the person can open, most recently edited first: their own and ones shared with them, directly or through a folder. Each has id, title, address, format, whether it’s published, whether the draft has unpublished changes, and can_edit (edit access lets you change and publish it). A site is one Markdown or HTML page, or a folder of files (format files), kept in the drive as an item of kind site.',
    input: z.object({}),
    hints: HINTS,
    async run() {
      const { sites: rows } = await sites<{ sites: SiteSummary[] }>('list')
      const { sites: enabled } = await db.instance.findFirstOrThrow({ select: { sites: true } })
      return json({
        sites: rows.map(shape),
        enabled,
        ...(!enabled && {
          note: 'An administrator has turned Sites off on this server. Sites can be listed but not read, changed or published.',
        }),
      })
    },
  })

  t('get_site', {
    title: 'Read a site',
    description:
      'One site’s details and its draft (the text that publish_site would publish), by line: up to `limit` lines from `offset`, with total_lines and next_offset. Returns draft_digest; pass it as expected_draft when you change the site. A files site has no draft: this gives its details and base_path, and list_site_files its files.',
    input: z.object({ site, offset, limit }),
    hints: HINTS,
    async run(a) {
      const s = await sites<SiteDetail>('get', { id: a.site })
      if (s.format === 'files') return json({ ...shape(s), versions: s.versions })
      const page = pageLines(splitLines(s.draft), a.offset, a.limit, true)
      const info = { ...shape(s), versions: s.versions }
      const range = page.lines ? `lines ${a.offset + 1}–${a.offset + page.lines}` : 'no lines'
      return text({ ...info, ...page }, [
        `${headline(info)} ${s.versions} published version${s.versions === 1 ? '' : 's'} kept. Draft: ${range} of ${page.total_lines}.${page.next_offset !== null ? ` Continue with offset ${page.next_offset}.` : ''}`,
        page.text,
      ])
    },
  })

  t('create_site', {
    title: 'Create a site',
    description:
      'Creates a site with a private draft from `source`, or from a drive item (`from_item`), as an item in My Drive or in `folder`. For a built website, such as a Next.js or Vite app, use format files: the site starts empty, and the result has the base_path to build with before you call push_site_build. It isn’t published; use publish_site when the person asks. The address is <sites address>/<handle>/<slug>; the slug defaults to one made from the title. A site created in a folder someone shared with the person belongs to that folder’s owner, so it uses their handle.',
    input: z.object({
      title: z
        .string()
        .min(1)
        .max(TITLE_MAX)
        .describe('The page title, also the item’s name in the drive'),
      folder: z
        .string()
        .min(1)
        .max(4096)
        .optional()
        .describe('The folder to create it in, by id or path. Defaults to the top of My Drive.'),
      slug: z
        .string()
        .regex(slugPattern, 'Use lowercase letters, digits and hyphens')
        .optional()
        .describe('Last part of the address: lowercase letters, digits and hyphens'),
      format: format
        .optional()
        .describe('markdown, html or files. Taken from the file name of from_item when not given.'),
      source: source
        .optional()
        .describe('The page, in the format given. Markdown can include HTML and <style> blocks.'),
      from_item: fromItem.optional(),
      tab,
    }),
    ...draft,
    writes: { destructive: false, idempotent: false },
    async run(a) {
      if (a.source !== undefined && a.from_item !== undefined)
        throw new Fault('Give source or from_item, not both', 400, 'invalid')
      const item = a.from_item === undefined ? null : await readItem(me, a.from_item, a.tab)
      if (item?.doc && a.format === 'html')
        throw new Fault('A Doc becomes Markdown; leave format out, or use markdown', 400, 'invalid')
      const f = a.format ?? item?.format
      if (!f) throw new Fault('Give format: markdown, html or files', 400, 'invalid')
      if (f === 'files' && (item || a.source !== undefined))
        throw new Fault(
          'A files site starts empty. Create it without source or from_item, then push files to it.',
          400,
          'invalid',
        )
      const body = item?.text ?? a.source ?? ''
      const place = a.folder === undefined ? null : await folderAt(me, a.folder, false)
      if (place?.mount) throw new Fault('Sites can only be created in My Drive', 400, 'invalid')
      const s = await sites<SiteDetail>('create', {
        parent: place?.id ?? null,
        title: a.title,
        slug: a.slug ?? slugify(a.title),
        format: f,
        source: body,
      })
      return json({ site: shape(s), ...notes(body) })
    },
  })

  t('push_site_build', {
    title: 'Push a build to a site',
    description:
      'The way to put a built website (Next.js, Vite, Astro and so on) on a files site, when you can run shell commands. Returns a command that uploads a whole folder from the machine you run it on as a new version, without the files passing through you. First build for the site’s base_path. Next.js: output: "export" and basePath: "<base_path>" in next.config, then push out. Vite: --base=<base_path>/, then push dist. Sites serve static files only, so server routes, middleware and server actions don’t work. The command prints JSON with the version, and notes on anything that won’t load; fix those and push again. It works for 30 minutes, for this site only.',
    input: z.object({
      site,
      folder: z
        .string()
        .min(1)
        .max(1000)
        .default('out')
        .describe(
          'The build’s output folder, relative to where you run the command, such as out or dist',
        ),
      message: note,
      publish: publishNow,
    }),
    ...pushes,
    async run(a) {
      mayPublish(a.publish)
      const s = await sites<SiteDetail>('get', { id: a.site })
      const u = await sites<SiteUpload>('upload', {
        id: a.site,
        folder: a.folder,
        message: a.message,
        publish: a.publish,
      })
      return json({
        site: shape(s),
        base_path: basePath(s.address),
        command: u.command,
        expires: u.expires,
        note: 'Run the command in a shell. It contains a key for this site, so don’t save it in a file or show it to others.',
      })
    },
  })

  t('push_site_files', {
    title: 'Push files to a site',
    description:
      'Adds, replaces or removes files of a files site and stores the result as a new version. Files you don’t mention are kept, unless `replace` is true. For small sites and small changes, or when you can’t run shell commands; use push_site_build for a build. With expected_draft, fails if the site’s files changed since you read them. Returns the version and notes on anything that won’t load.',
    input: z.object({
      site,
      files: z
        .array(
          z.object({
            path: z
              .string()
              .min(1)
              .max(512)
              .describe('Path in the site, such as index.html or img/logo.png'),
            text: z.string().optional().describe('The file’s text'),
            base64: z.string().optional().describe('The file’s bytes, for files that aren’t text'),
          }),
        )
        .max(1000)
        .default([]),
      remove: z
        .array(z.string().min(1).max(512))
        .max(1000)
        .default([])
        .describe('Files or folders to remove'),
      replace: z.boolean().default(false).describe('Start from nothing instead of the newest version'),
      expected_draft: expectedDraft.optional(),
      message: note,
      publish: publishNow,
    }),
    ...pushes,
    async run(a) {
      mayPublish(a.publish)
      const r = await sites<SitePush>('push', {
        id: a.site,
        files: a.files,
        remove: a.remove,
        replace: a.replace,
        base: a.expected_draft,
        message: a.message,
        publish: a.publish,
      })
      return json({
        site: shape(r.site),
        version: r.version,
        changed: r.created,
        files: r.files,
        ...(r.notes.length && { notes: r.notes }),
      })
    },
  })

  t('list_site_files', {
    title: 'List a site’s files',
    description:
      'Paths and sizes of the files in a files site: the newest pushed version, or the version given. Up to `limit` from `offset`, with total and next_offset.',
    input: z.object({
      site,
      version: inVersion,
      offset: z.int().min(0).default(0),
      limit: z.int().min(1).max(2000).default(500),
    }),
    hints: HINTS,
    async run(a) {
      const r = await sites<SiteFiles>('files', { id: a.site, number: a.version })
      const end = a.offset + a.limit
      return json({
        site: a.site,
        version: r.number,
        files: r.files.slice(a.offset, end),
        total: r.files.length,
        next_offset: end < r.files.length ? end : null,
      })
    },
  })

  t('read_site_file', {
    title: 'Read a site’s file',
    description:
      'One text file of a files site, by line, from the newest pushed version or the version given. Files that aren’t text give only their details.',
    input: z.object({
      site,
      path: z.string().min(1).max(512).describe('Path in the site, from list_site_files'),
      version: inVersion,
      offset,
      limit,
    }),
    hints: HINTS,
    async run(a) {
      const f = await sites<SiteFileContent>('file', { id: a.site, path: a.path, number: a.version })
      const info = { site: a.site, version: f.number, path: f.path, size: f.size, type: f.type }
      if (f.text === null) return json({ ...info, note: 'Not text, or too large to read here.' })
      const page = pageLines(splitLines(f.text), a.offset, a.limit, true)
      const range = page.lines ? `lines ${a.offset + 1}–${a.offset + page.lines}` : 'no lines'
      return text({ ...info, ...page }, [
        `${f.path} in version ${f.number}: ${range} of ${page.total_lines}.${page.next_offset !== null ? ` Continue with offset ${page.next_offset}.` : ''}`,
        page.text,
      ])
    },
  })

  t('update_site', {
    title: 'Change a site’s draft',
    description:
      'Changes the draft: replace it all (`source` or `from_item`), or apply exact replacements (`edits`, as in edit_file). Needs expected_draft. Published visitors see the change only after publish_site. Returns a diff and the new draft_digest. The draft has no history, so read it before replacing it.',
    input: z.object({
      site,
      expected_draft: expectedDraft,
      source: source.optional().describe('The whole new draft'),
      from_item: fromItem.optional(),
      tab,
      edits: textEdits.optional(),
    }),
    ...draft,
    writes: { destructive: true, idempotent: false },
    async run(a) {
      const given = [a.source, a.from_item, a.edits].filter((v) => v !== undefined).length
      if (given !== 1) throw new Fault('Give one of source, from_item or edits', 400, 'invalid')
      const s = await sites<SiteDetail>('get', { id: a.site })
      if (s.format === 'files')
        throw new Fault(
          'This site holds files and has no draft. Use push_site_build or push_site_files.',
          400,
          'invalid',
        )
      unchanged(s as { digest: string }, a.expected_draft)
      let after: string, replacements: number | undefined
      if (a.edits) ({ text: after, replacements } = applyEdits(s.draft, a.edits))
      else if (a.from_item !== undefined) {
        const item = await readItem(me, a.from_item, a.tab)
        if (item.format && item.format !== s.format)
          throw new Fault(
            `${item.path} is ${item.format === 'html' ? 'HTML' : 'Markdown'}, but this site is ${s.format === 'html' ? 'HTML' : 'Markdown'}. Change the format with set_site first.`,
            400,
            'invalid',
          )
        after = item.text
      } else after = a.source!
      const extra = replacements === undefined ? {} : { replacements }
      if (after === s.draft) return json({ site: shape(s), changed: false, ...extra })
      const next = await sites<SiteSummary>('save', {
        id: s.id,
        source: after,
        base: a.expected_draft,
      })
      const diff = unifiedDiff(s.draft, after, 'a/draft', 'b/draft')
      return json({
        site: shape(next),
        changed: true,
        ...extra,
        diff: diff && diff.length <= DIFF_LIMIT ? diff : null,
        ...notes(after),
      })
    },
  })

  t('set_site', {
    title: 'Change a site’s title, format or address',
    description:
      'Changes the title, the format (markdown, html or files; the draft is kept as text, and pushed files are kept as versions) or the slug. A new slug moves the site to a new address, so a files site needs a build for the new base_path; for a published site that also needs the Publish sites permission. A format change changes draft_digest.',
    input: z.object({
      site,
      title: z.string().min(1).max(TITLE_MAX).optional(),
      slug: z.string().regex(slugPattern, 'Use lowercase letters, digits and hyphens').optional(),
      format: format.optional(),
    }),
    ...draft,
    writes: { destructive: false, idempotent: true },
    // Moving a published site changes what its viewers reach, so it needs Publish sites.
    async stepUp(a) {
      if (typeof a.site !== 'string' || typeof a.slug !== 'string') return null
      const s = await db.site.findUnique({
        where: { id: a.site },
        select: { id: true, live: true, slug: true },
      })
      if (!s || s.live === null || s.slug === a.slug) return null
      // Only for sites the person can edit, so the challenge doesn't reveal other sites.
      await need(db, me.id, s.id, 2)
      return 'sites.publish'
    },
    async run(a) {
      if (a.title === undefined && a.slug === undefined && a.format === undefined)
        throw new Fault('Give title, slug or format', 400, 'invalid')
      const s = await sites<SiteDetail>('get', { id: a.site })
      if (
        a.slug !== undefined &&
        a.slug !== s.slug &&
        s.live !== null &&
        !agent.scopes.includes('sites.publish')
      )
        throw forbidden('Changing the address of a published site needs the Publish sites permission')
      const next = await sites<SiteSummary>('settings', {
        id: s.id,
        title: a.title,
        slug: a.slug,
        format: a.format,
        leaveFiles: true,
      })
      return json({ site: shape(next) })
    },
  })

  t('publish_site', {
    title: 'Publish a site',
    description:
      'Publishes the draft as a new version (for a files site, the newest pushed version) and makes it live at the site’s address, for everyone who can open sites on this network. Publish only when the person asks. With expected_draft, fails if the draft changed since you read it.',
    input: z.object({ site, expected_draft: expectedDraft.optional() }),
    ...publish,
    writes: { destructive: false, idempotent: false },
    async run(a) {
      const s = await sites<SiteSummary>('publish', { id: a.site, base: a.expected_draft })
      return json({ site: shape(s), version: s.live!, address: s.address })
    },
  })

  t('unpublish_site', {
    title: 'Unpublish a site',
    description:
      'Takes the site offline: its address stops showing it. The draft and published versions are kept, so it can be published again.',
    input: z.object({ site }),
    ...publish,
    writes: { destructive: true, idempotent: true },
    async run(a) {
      return json({ site: shape(await sites<SiteSummary>('unpublish', { id: a.site })) })
    },
  })

  t('list_site_versions', {
    title: 'List site versions',
    description:
      'Published versions of a site, newest first: number, format, date, size, who published it (and through which agent) and which one is live. For files versions also the number of files and the note given. Up to 20 are kept.',
    input: z.object({ site }),
    hints: HINTS,
    async run(a) {
      const { versions } = await sites<{ versions: SiteVersionInfo[] }>('versions', { id: a.site })
      return json({ site: a.site, versions })
    },
  })

  t('read_site_version', {
    title: 'Read a site version',
    description:
      'The source of one published version, by line, as get_site reads the draft. For a files version, use list_site_files and read_site_file.',
    input: z.object({ site, number, offset, limit }),
    hints: HINTS,
    async run(a) {
      const v = await sites<{ number: number; format: SiteFormat; source: string }>('version', {
        id: a.site,
        number: a.number,
      })
      const page = pageLines(splitLines(v.source), a.offset, a.limit, true)
      const range = page.lines ? `lines ${a.offset + 1}–${a.offset + page.lines}` : 'no lines'
      return text({ site: a.site, number: v.number, format: v.format, ...page }, [
        `Version ${v.number} (${v.format}): ${range} of ${page.total_lines}.${page.next_offset !== null ? ` Continue with offset ${page.next_offset}.` : ''}`,
        page.text,
      ])
    },
  })

  t('rollback_site', {
    title: 'Make an earlier version live',
    description:
      'Makes an earlier published version live again, for everyone who can open the site. The draft isn’t changed.',
    input: z.object({ site, number }),
    ...publish,
    writes: { destructive: true, idempotent: true },
    async run(a) {
      const s = await sites<SiteSummary>('rollback', { id: a.site, number: a.number })
      return json({ site: shape(s), version: a.number })
    },
  })

  t('restore_site_version', {
    title: 'Copy a version into the draft',
    description:
      'Replaces the draft (and its format) with an earlier published version’s source. Not for files versions; use rollback_site. Needs expected_draft. Nothing is published until publish_site.',
    input: z.object({ site, number, expected_draft: expectedDraft }),
    ...draft,
    writes: { destructive: true, idempotent: true },
    async run(a) {
      const s = await sites<SiteDetail>('restore', {
        id: a.site,
        number: a.number,
        base: a.expected_draft,
      })
      return json({ site: shape(s) })
    },
  })
}
