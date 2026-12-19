// WebVTT subtitles: parsing, cleaning YouTube's auto-generated captions, and transcript text.
// Auto-generated captions scroll: each cue repeats the previous line and adds the next one word by
// word, with inline timings. Cleaning merges them into one cue per spoken line. Manual subtitles
// keep their cues and only lose markup. Nothing here throws on malformed input.

export type Cue = { start: number; end: number; text: string }

const TIME = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/
function seconds(stamp: string) {
  const m = TIME.exec(stamp.trim())
  if (!m) return null
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000
}
const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  lrm: '',
  rlm: '',
}
/** Cue text without voice, class, timing or styling tags, with entities decoded. */
export function plain(text: string) {
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
      if (e[0] === '#') {
        const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))
        return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''
      }
      return ENTITIES[e.toLowerCase()] ?? all
    })
    .replace(/[ \t]+/g, ' ')
}

/** Cues of a WebVTT document, in order. Header, NOTE, STYLE and REGION blocks are skipped. */
export function parseVtt(source: string): Cue[] {
  const blocks = source
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
  const cues: Cue[] = []
  for (const block of blocks) {
    const lines = block.split('\n')
    const at = lines.findIndex((l) => l.includes('-->'))
    if (at < 0 || /^(NOTE|STYLE|REGION)\b/.test(lines[0])) continue
    const [from, rest = ''] = lines[at].split('-->')
    const start = seconds(from),
      end = seconds(rest.trim().split(/\s+/)[0] ?? '')
    if (start === null || end === null || end < start) continue
    const text = lines
      .slice(at + 1)
      .map((l) => plain(l).trim())
      .join('\n')
      .trim()
    cues.push({ start, end, text })
  }
  return cues.sort((a, b) => a.start - b.start)
}

/** True for YouTube's scrolling auto-generated captions. */
export function isRolling(source: string, cues: Cue[]) {
  if (/<\d{2}:\d{2}:\d{2}\.\d{3}>/.test(source) || /<c>/.test(source)) return true
  let repeats = 0
  for (let i = 1; i < cues.length; i++) {
    const prev = cues[i - 1].text.split('\n').at(-1)
    if (prev && cues[i].text.split('\n')[0] === prev) repeats++
  }
  return cues.length > 3 && repeats / cues.length > 0.3
}

/** One cue per spoken line for auto-generated captions; markup-free cues otherwise. */
export function cleanCues(source: string): Cue[] {
  const cues = parseVtt(source)
  if (!isRolling(source, cues)) return cues.filter((c) => c.text)
  const out: Cue[] = []
  for (const cue of cues) {
    for (const line of cue.text.split('\n').map((l) => l.trim())) {
      if (!line) continue
      const recent = out.slice(-2).find((c) => c.text === line)
      if (recent) {
        recent.end = Math.max(recent.end, cue.end)
        continue
      }
      out.push({ start: cue.start, end: cue.end, text: line })
    }
  }
  // Each line stays on screen until the next one starts.
  for (let i = 0; i < out.length - 1; i++)
    if (out[i + 1].start > out[i].start) out[i].end = Math.min(out[i].end, out[i + 1].start)
  return out
}

const stamp = (s: number) => {
  const ms = Math.round(s * 1000)
  const h = Math.floor(ms / 3600000),
    m = Math.floor((ms % 3600000) / 60000),
    sec = Math.floor((ms % 60000) / 1000)
  return (
    String(h).padStart(2, '0') +
    ':' +
    String(m).padStart(2, '0') +
    ':' +
    String(sec).padStart(2, '0') +
    '.' +
    String(ms % 1000).padStart(3, '0')
  )
}
/** A WebVTT document for cues. Text is escaped so it can't contain markup or a cue timing line. */
export function serializeVtt(cues: Cue[]) {
  return (
    'WEBVTT\n\n' +
    cues
      .map(
        (c) =>
          stamp(c.start) +
          ' --> ' +
          stamp(c.end) +
          '\n' +
          c.text
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('-->', '→')
            .replace(/\n{2,}/g, '\n'),
      )
      .join('\n\n') +
    '\n'
  )
}
/** Transcript text for search: the cues' words in order, without timings. */
export const transcriptText = (cues: Cue[]) =>
  cues
    .map((c) => c.text.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' ')
