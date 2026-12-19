// What went wrong with a yt-dlp run, from its error output, in words people can act on.

export type Reason =
  | 'botCheck'
  | 'rateLimited'
  | 'private'
  | 'removed'
  | 'unavailable'
  | 'membersOnly'
  | 'ageRestricted'
  | 'geoBlocked'
  | 'tooLarge'
  | 'tooLong'
  | 'upcoming'
  | 'folder'
  | 'noSpace'
  | 'transient'
  | 'unknown'

/** Checked in order; the first match wins. */
const PATTERNS: [Reason, RegExp][] = [
  ['botCheck', /confirm you.?re not a bot|confirm you are not a bot/i],
  ['rateLimited', /HTTP Error 429|Too Many Requests|rate[- ]?limit/i],
  ['ageRestricted', /confirm your age|age[- ]restricted|inappropriate for some users/i],
  [
    'membersOnly',
    /members[- ]only|Join this channel to get access|available to this channel.s members/i,
  ],
  [
    'geoBlocked',
    /not made this video available in your country|blocked it in your country|geo[- ]?restrict/i,
  ],
  ['private', /private video|video is private/i],
  [
    'removed',
    /has been removed|account associated with this video has been terminated|no longer available|copyright claim|due to a copyright|violating YouTube/i,
  ],
  [
    'upcoming',
    /Premieres in|live event will begin|is_upcoming|This live event|Waiting for scheduled stream/i,
  ],
  ['tooLarge', /larger than max-filesize|File is larger than/i],
  ['unavailable', /Video unavailable|This video is unavailable|does not exist|Incomplete YouTube ID/i],
  [
    'transient',
    /timed out|Connection (reset|refused|aborted)|Temporary failure|Name or service not known|HTTP Error 5\d\d|Unable to download (webpage|API page)|IncompleteRead|EOF occurred|Remote end closed|Network is unreachable|getaddrinfo/i,
  ],
]
/** Failures that won't change on their own, so retrying is pointless until something else changes. */
export const PERMANENT = new Set<Reason>([
  'private',
  'removed',
  'unavailable',
  'membersOnly',
  'ageRestricted',
  'geoBlocked',
  'tooLarge',
  'tooLong',
  'folder',
  'noSpace',
])
/** Failures that mean YouTube is limiting this server: every YouTube job backs off. */
export const BACKOFF = new Set<Reason>(['botCheck', 'rateLimited'])

export const messages: Record<Reason, string> = {
  botCheck:
    'YouTube asked to confirm this server isn’t a bot. Downloads pause for a while. An administrator can add cookies.',
  rateLimited: 'YouTube is limiting requests from this server. Downloads pause for a while.',
  private: 'This video is private.',
  removed: 'This video was removed from YouTube.',
  unavailable: 'This video isn’t available.',
  membersOnly:
    'This video is for channel members. An administrator can add cookies from a member account.',
  ageRestricted:
    'This video is age-restricted. An administrator can add cookies from a signed-in account.',
  geoBlocked: 'This video isn’t available in this server’s country.',
  tooLarge: 'This video is larger than the server allows.',
  tooLong: 'This video is longer than the server allows.',
  upcoming: 'This video hasn’t premiered or the stream hasn’t ended yet. DevDrive will try again later.',
  folder:
    'The folder for this video is gone, in trash or no longer yours to edit. Choose another folder and try again.',
  noSpace: 'There isn’t enough storage for this video. Free some space and try again.',
  transient: 'A network problem interrupted the download. DevDrive will try again.',
  unknown: 'The download failed.',
}

/** The failure class of a yt-dlp error output. */
export function classify(stderr: string): Reason {
  for (const [reason, pattern] of PATTERNS) if (pattern.test(stderr)) return reason
  return 'unknown'
}

/**
 * The line worth showing from yt-dlp's error output, without media addresses (which carry this
 * server's IP address and signatures), local paths or anything cookie-like, and at most 300 characters.
 */
export function summarize(stderr: string) {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const line = lines.filter((l) => l.startsWith('ERROR:')).at(-1) ?? lines.at(-1) ?? ''
  return redact(line).slice(0, 300)
}
export function redact(text: string) {
  return text
    .replace(/https?:\/\/[^\s'"]*(googlevideo|youtube\.com\/api|ytimg)[^\s'"]*/gi, '<media address>')
    .replace(/(^|[\s'"(=])\/(data|tmp|opt|home|root|private|var|mounts)\/[^\s'")]*/g, '$1<path>')
    .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, '<address>')
    .replace(
      /\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b|\b[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*::[0-9a-f:]*/gi,
      '<address>',
    )
    .replace(/(cookie|SAPISID|SID|HSID|SSID|APISID|LOGIN_INFO)[=:]\s*\S+/gi, '$1=<hidden>')
}
