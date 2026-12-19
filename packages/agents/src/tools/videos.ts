// Video tools: find archived YouTube videos, read one with its chapters and a paged transcript, and
// archive a video, channel or playlist. Every call goes through videoCommand(), the same operations
// as the Videos section, so what an agent sees and can archive matches the person's own view, and
// archiving is recorded as made through the agent. Registered only while Videos is turned on.
import { z } from 'zod'
import { videoCommand } from '../../../domain/src/youtube'
import { readAsset } from '../../../storage/src/youtubeAssets'
import type { AddResult, Page, VideoCard, VideoDetail } from '../../../contracts/src/videos'
import { isChannelId, parseLink } from '../../../youtube/src/urls'
import { heights, LIMITS } from '../../../youtube/src/rules'
import { cleanCues, plain } from '../../../youtube/src/vtt'
import { folderAt } from './write'
import { json, text, type Tools } from './define'

/** Transcript lines per page by default, and at most. */
export const CUES_PAGE = 200
const CUES_MAX = 1000

const HINTS = {
  unavailable:
    'Find videos with search_videos and use the id it returns. Videos that aren’t archived where the person can see them look the same as ones that don’t exist.',
  forbidden: 'Videos are turned off on this server. An administrator can turn them on in DevDrive.',
  invalid: 'Check the link: it must be a YouTube video, channel or playlist address.',
  conflict: 'The person already archives the maximum number of channels and playlists.',
}

/** "1:02:03" or "4:05". */
export function stamp(seconds: number) {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    r = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`
}

/** A video as agents see it in lists. */
const card = (v: VideoCard) => ({
  id: v.id,
  title: v.title,
  channel: v.channelName,
  channel_id: v.channel,
  published: v.published,
  duration_seconds: v.duration,
  kind: v.kind,
  archived: !!v.item,
  item: v.item,
  state: v.state,
  watched: !!v.progress?.watched,
  no_longer_on_youtube: !!v.gone,
})

/** Reads a stored subtitle file as plain cues. */
async function transcript(asset: string) {
  const source = (await readAsset(asset)).toString('utf8')
  return cleanCues(source)
    .map((c) => ({ start: c.start, text: plain(c.text) }))
    .filter((c) => c.text)
}

export const videoTools: Tools = (define, { me }) => {
  define('search_videos', {
    title: 'Search archived videos',
    description:
      'Find YouTube videos archived in DevDrive that the person can see: by words in titles, channels, descriptions and transcripts, by channel, or the most recently archived when given neither. Returns video ids for get_video.',
    input: z.object({
      query: z.string().trim().min(1).max(200).optional().describe('Words to look for'),
      channel: z
        .string()
        .refine(isChannelId, 'A YouTube channel id (UC…), from a video’s channel_id')
        .optional()
        .describe('Only videos from this channel, by channel_id'),
      after: z.string().max(20).optional().describe('The next cursor from the previous page'),
    }),
    hints: HINTS,
    run: async ({ query, channel, after }) => {
      const page = (await videoCommand(
        me,
        query
          ? { op: 'search', q: query, ...(after && { after }) }
          : channel
            ? { op: 'channel', id: channel, filter: 'archived', ...(after && { after }) }
            : { op: 'library', sort: 'added', ...(after && { after }) },
      )) as Page<VideoCard> | { page: Page<VideoCard> }
      const p = 'page' in page ? page.page : page
      // Search covers every channel; a channel narrows its results, so a page can come back short.
      const items = query && channel ? p.items.filter((v) => v.channel === channel) : p.items
      return json({ videos: items.map(card), next: p.next })
    },
  })

  define('get_video', {
    title: 'Read an archived video',
    description:
      'An archived YouTube video’s details: title, channel, date, description, chapters, its Drive file, and a page of its transcript with timestamps, when it has subtitles. Use transcript_offset to read further.',
    input: z.object({
      id: z
        .string()
        .regex(/^[A-Za-z0-9_-]{11}$/, 'An 11-character YouTube video id')
        .describe('Video id, from search_videos'),
      transcript_offset: z.int().min(0).default(0).describe('Zero-based transcript line to start from'),
      transcript_limit: z
        .int()
        .min(0)
        .max(CUES_MAX)
        .default(CUES_PAGE)
        .describe('Transcript lines to return; 0 for none'),
    }),
    hints: HINTS,
    run: async ({ id, transcript_offset, transcript_limit }) => {
      const v = (await videoCommand(me, { op: 'video', id })) as VideoDetail
      const track = v.subtitles.find((t) => !t.auto) ?? v.subtitles[0]
      const cues = track && transcript_limit ? await transcript(track.asset) : []
      const lines = cues.slice(transcript_offset, transcript_offset + transcript_limit)
      const end = transcript_offset + lines.length
      const data = {
        video: {
          ...card(v),
          description: v.description,
          tags: v.tags,
          views: v.views,
          likes: v.likes,
          url: v.url,
          file: v.file && {
            item: v.file.item,
            name: v.file.name,
            size: v.file.size,
            height: v.file.height,
          },
          chapters: v.chapters.map((c) => ({ start: c.start, title: c.title })),
        },
        transcript: track
          ? {
              language: track.lang,
              automatic: track.auto,
              total_lines: cues.length,
              offset: transcript_offset,
              ...(end < cues.length && { next_offset: end }),
            }
          : null,
      }
      const head = [
        v.title + ' — ' + v.channelName + (v.published ? ' (' + v.published.slice(0, 10) + ')' : ''),
        v.url,
        ...(v.chapters.length
          ? ['', 'Chapters:', ...v.chapters.map((c) => stamp(c.start) + ' ' + c.title)]
          : []),
        ...(v.description ? ['', 'Description:', v.description] : []),
      ].join('\n')
      const body = !track
        ? 'No transcript: this video has no subtitles saved.'
        : lines.length
          ? 'Transcript (lines ' +
            (transcript_offset + 1) +
            '–' +
            end +
            ' of ' +
            cues.length +
            '):\n' +
            lines.map((c) => '[' + stamp(c.start) + '] ' + c.text).join('\n') +
            (end < cues.length ? '\n\nMore: call again with transcript_offset ' + end + '.' : '')
          : 'Transcript has ' + cues.length + ' lines; none in this range.'
      return text(data, [head, body])
    },
  })

  define('archive_youtube', {
    title: 'Archive from YouTube',
    description:
      'Archive a YouTube video, or follow a channel or playlist, into the person’s drive. A video is queued to download now. A channel or playlist is looked up, its new uploads are archived from then on (follow), and `existing` decides which of its earlier videos are downloaded. Downloads happen in the background and can take a while; the person sees them in Videos → Downloads. Only archive what the person asked for.',
    input: z.object({
      link: z
        .string()
        .min(1)
        .max(2048)
        .describe('A YouTube video, channel (@handle or /channel/UC…) or playlist address'),
      whole_playlist: z
        .boolean()
        .default(false)
        .describe(
          'For a video link inside a playlist (…&list=…): archive the playlist instead of the one video',
        ),
      quality: z
        .enum(['compatible', 'best', 'audio'])
        .optional()
        .describe(
          'compatible (H.264, plays everywhere), best, or audio only. Defaults to the person’s setting.',
        ),
      max_height: z
        .int()
        .refine((h) => (heights as readonly number[]).includes(h), 'One of ' + heights.join(', '))
        .optional()
        .describe('Highest resolution, such as 1080'),
      folder: z
        .string()
        .max(4096)
        .optional()
        .describe('Folder to save into, by id or path. Defaults to the person’s library folder.'),
      existing: z
        .enum(['all', 'latest', 'none'])
        .optional()
        .describe(
          'Channels and playlists: download every earlier video, only the latest few, or none. Defaults to the latest 25 for channels and all for playlists.',
        ),
      latest: z
        .int()
        .min(LIMITS.latest.min)
        .max(LIMITS.latest.max)
        .optional()
        .describe('With existing: latest, how many'),
      follow: z.boolean().default(true).describe('Channels and playlists: keep archiving new videos'),
    }),
    scope: 'drive.write',
    writes: { destructive: false, idempotent: true },
    openWorld: true,
    hints: HINTS,
    run: async (a) => {
      const folder = a.folder ? (await folderAt(me, a.folder, false)).id : undefined
      // Like the Add dialog: a channel downloads its latest 25 unless told otherwise; a playlist, all.
      const backfill = a.existing ?? (parseLink(a.link)?.kind === 'channel' ? 'latest' : undefined)
      const options = {
        ...(a.quality && { preset: a.quality }),
        ...(a.max_height && { height: a.max_height }),
        ...(folder !== undefined && { folder }),
        ...(backfill && { backfill }),
        ...(backfill === 'latest' && { latest: a.latest ?? 25 }),
        follow: a.follow,
      }
      const r = (await videoCommand(me, {
        op: 'add',
        link: a.link,
        mode: a.whole_playlist ? 'playlist' : 'video',
        options,
      })) as AddResult
      if (r.kind === 'video')
        return json({
          kind: 'video',
          video: r.video ? card(r.video) : null,
          message: 'Queued. It downloads in the background.',
        })
      const s = r.source
      return json({
        kind: s.kind,
        source: {
          id: s.id,
          title: s.title || s.input,
          state: s.state,
          follow: s.follow,
          existing: s.backfill,
          folder: s.folderName,
        },
        message:
          s.state === 'resolving'
            ? 'Looking it up. Its videos are listed and queued in the background.'
            : 'Archiving. New videos are queued in the background.',
      })
    },
  })
}
