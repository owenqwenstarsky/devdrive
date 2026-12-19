// YouTube links: what a pasted link points to, and canonical addresses rebuilt from validated ids.
// Shared by the web process, the worker and the UI. Nothing typed by a person reaches yt-dlp except
// ids that match these patterns, always inside a URL built here.

export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
export const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/
export const PLAYLIST_ID = /^[A-Za-z0-9_-]{10,64}$/
/** Handles are 3–30 letters, digits, underscores, hyphens or periods, in any script. */
export const HANDLE = /^@[\p{L}\p{N}._-]{3,30}$/u
/** Legacy /c/ and /user/ names. */
const LEGACY = /^[A-Za-z0-9._-]{1,100}$/

export const isVideoId = (id: string) => VIDEO_ID.test(id)
export const isChannelId = (id: string) => CHANNEL_ID.test(id)
/** Mixes (RD…) are generated per viewer and never end, so they can't be archived. */
export const isPlaylistId = (id: string) => PLAYLIST_ID.test(id) && !id.startsWith('RD')

export type ChannelRef =
  | { type: 'id'; value: string }
  | { type: 'handle'; value: string }
  | { type: 'custom'; value: string }
  | { type: 'user'; value: string }
export type Link =
  | { kind: 'video'; id: string; canonical: string }
  | { kind: 'playlist'; id: string; canonical: string }
  | { kind: 'channel'; ref: ChannelRef; canonical: string }
  /** A video opened from a playlist: the person chooses the video or the whole playlist. */
  | { kind: 'videoInPlaylist'; id: string; list: string; canonical: string; playlist: string }

const ORIGIN = 'https://www.youtube.com'
export const watchUrl = (id: string) => {
  if (!isVideoId(id)) throw Error('Invalid video id')
  return ORIGIN + '/watch?v=' + id
}
export const playlistUrl = (id: string) => {
  if (!isPlaylistId(id)) throw Error('Invalid playlist id')
  return ORIGIN + '/playlist?list=' + id
}
export function channelUrl(ref: ChannelRef) {
  if (ref.type === 'id' && isChannelId(ref.value)) return ORIGIN + '/channel/' + ref.value
  if (ref.type === 'handle' && HANDLE.test(ref.value))
    return ORIGIN + '/' + encodeURIComponent(ref.value).replace('%40', '@')
  if (ref.type === 'custom' && LEGACY.test(ref.value)) return ORIGIN + '/c/' + ref.value
  if (ref.type === 'user' && LEGACY.test(ref.value)) return ORIGIN + '/user/' + ref.value
  throw Error('Invalid channel')
}
export const channelIdUrl = (id: string) => channelUrl({ type: 'id', value: id })
export const channelTabs = ['videos', 'shorts', 'streams'] as const
export type ChannelTab = (typeof channelTabs)[number]
/** One tab of a channel, from its canonical address. */
export function tabUrl(channel: string, tab: ChannelTab) {
  if (!channelTabs.includes(tab) || !channel.startsWith(ORIGIN + '/')) throw Error('Invalid channel')
  return channel.replace(/\/+$/, '') + '/' + tab
}
/** Small thumbnail of any video, from YouTube's image host. */
export const thumbnailUrl = (id: string, name: 'mqdefault' | 'hqdefault' = 'mqdefault') => {
  if (!isVideoId(id)) throw Error('Invalid video id')
  return 'https://i.ytimg.com/vi/' + id + '/' + name + '.jpg'
}

const VIDEO_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'])
const SHORT_HOSTS = new Set(['youtu.be', 'www.youtu.be'])
const NOCOOKIE = new Set(['youtube-nocookie.com', 'www.youtube-nocookie.com'])
const TAB_PATHS = new Set([
  '',
  'videos',
  'shorts',
  'streams',
  'featured',
  'playlists',
  'about',
  'community',
  'releases',
  'podcasts',
])

const video = (id: string): Link | null =>
  isVideoId(id) ? { kind: 'video', id, canonical: watchUrl(id) } : null
const channel = (ref: ChannelRef): Link | null => {
  try {
    return { kind: 'channel', ref, canonical: channelUrl(ref) }
  } catch {
    return null
  }
}
const segment = (s: string | undefined) => {
  try {
    return decodeURIComponent(s ?? '')
  } catch {
    return ''
  }
}

/** What a pasted link points to, or null for anything that isn't a YouTube video, channel or playlist. */
export function parseLink(input: string): Link | null {
  const text = input.trim()
  if (!text || text.length > 2048 || /\s/.test(text)) return null
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : 'https://' + text)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password || (url.port && url.port !== '443' && url.port !== '80')) return null
  const host = url.hostname.toLowerCase()
  const parts = url.pathname.split('/').filter(Boolean).map(segment)
  const v = url.searchParams.get('v') ?? '',
    list = url.searchParams.get('list') ?? ''
  if (SHORT_HOSTS.has(host)) return parts.length === 1 ? withList(parts[0], list) : null
  if (NOCOOKIE.has(host)) return parts[0] === 'embed' && parts.length === 2 ? video(parts[1]) : null
  if (!VIDEO_HOSTS.has(host)) return null
  const [first = '', second = '', third] = parts
  if (first === 'watch' && parts.length === 1) return withList(v, list)
  if (['shorts', 'live', 'embed', 'v', 'e'].includes(first) && parts.length === 2) return video(second)
  if (first === 'playlist' && parts.length === 1)
    return isPlaylistId(list) ? { kind: 'playlist', id: list, canonical: playlistUrl(list) } : null
  if (first.startsWith('@'))
    return TAB_PATHS.has(second) && parts.length <= 2 ? channel({ type: 'handle', value: first }) : null
  const tabOk = TAB_PATHS.has(third ?? '') && parts.length <= 3
  if (first === 'channel' && tabOk) return channel({ type: 'id', value: second })
  // YouTube Music shows channels as /browse/UC….
  if (first === 'browse' && parts.length === 2 && isChannelId(second))
    return channel({ type: 'id', value: second })
  if (first === 'c' && tabOk) return channel({ type: 'custom', value: second })
  if (first === 'user' && tabOk) return channel({ type: 'user', value: second })
  return null
}
function withList(id: string, list: string): Link | null {
  const base = video(id)
  if (!base || !isPlaylistId(list)) return base
  return { kind: 'videoInPlaylist', id, list, canonical: base.canonical, playlist: playlistUrl(list) }
}
