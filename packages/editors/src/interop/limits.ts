// Resource and safety limits for Office conversion. Conversion runs on untrusted uploads, so every
// stage is bounded: archive expansion (total, per entry, entry count, compression ratio), XML depth
// and node counts, and wall-clock time through cooperative checks. Active content is never run:
// macros (vbaProject.bin), OLE objects and ActiveX controls are ignored and reported as unsupported,
// and external relationships are reported, never fetched.
//
// Conversion never mutates the uploaded bytes. The original upload stays a normal Drive file that can
// be downloaded at any time; the native copy is a separate file.

export type OfficeLimits = {
  /** Size of the uploaded archive. */
  inputBytes: number
  /** Number of entries in the archive's central directory. */
  entries: number
  /** Uncompressed size of any single entry. */
  entryBytes: number
  /** Sum of the uncompressed sizes of the entries actually read. */
  totalBytes: number
  /** Maximum uncompressed/compressed ratio for an entry larger than `ratioFloor` bytes. */
  ratio: number
  /** Entries smaller than this are exempt from the ratio check (tiny XML compresses extremely well). */
  ratioFloor: number
  /** Wall-clock budget for one conversion (ms). */
  timeMs: number
  /** Maximum element nesting in one XML part. */
  xmlDepth: number
  /** Maximum elements plus text nodes in one XML part. */
  xmlNodes: number
  /** Maximum attributes on one element. */
  xmlAttrs: number
}

export const DEFAULT_LIMITS: OfficeLimits = {
  inputBytes: 50 * 1024 * 1024,
  entries: 10_000,
  entryBytes: 100 * 1024 * 1024,
  totalBytes: 300 * 1024 * 1024,
  ratio: 200,
  ratioFloor: 1024 * 1024,
  timeMs: 30_000,
  xmlDepth: 256,
  xmlNodes: 3_000_000,
  xmlAttrs: 512,
}

export type LimitCode =
  | 'input-too-large'
  | 'too-many-entries'
  | 'entry-too-large'
  | 'archive-too-large'
  | 'compression-ratio'
  | 'unsafe-path'
  | 'duplicate-entry'
  | 'encrypted'
  | 'unsupported-archive'
  | 'corrupt-archive'
  | 'time'
  | 'aborted'
  | 'xml-depth'
  | 'xml-nodes'
  | 'xml-dtd'
  | 'xml-syntax'
  | 'output-too-large'

/** A conversion stopped by a safety limit or malformed input. The message is safe to show. */
export class ConversionError extends Error {
  constructor(
    public code: LimitCode,
    message: string,
  ) {
    super(message)
    this.name = 'ConversionError'
  }
}

/**
 * Cooperative time budget. Long loops call `check()` periodically; it throws once the budget is spent
 * or the signal is aborted. `now` is injectable for tests.
 */
export class Budget {
  private start: number
  private calls = 0
  constructor(
    public limits: OfficeLimits = DEFAULT_LIMITS,
    private signal?: AbortSignal,
    private now: () => number = Date.now,
  ) {
    this.start = now()
  }
  /** Throw if the conversion was cancelled or ran out of time. Cheap enough to call in hot loops. */
  check() {
    if (++this.calls & 255) return
    this.checkNow()
  }
  checkNow() {
    if (this.signal?.aborted) throw new ConversionError('aborted', 'Conversion was cancelled.')
    if (this.now() - this.start > this.limits.timeMs)
      throw new ConversionError(
        'time',
        'Conversion took longer than ' +
          Math.round(this.limits.timeMs / 1000) +
          ' seconds and was stopped.',
      )
  }
  elapsed() {
    return this.now() - this.start
  }
}

/** Merge partial overrides with the defaults. */
export const limitsWith = (overrides: Partial<OfficeLimits> = {}): OfficeLimits => ({
  ...DEFAULT_LIMITS,
  ...overrides,
})

/**
 * A safe archive entry name: relative, forward slashes, no `..` segments, drive letters, NUL or
 * control characters. Names failing this check reject the whole archive.
 */
export function isSafeEntryName(name: string) {
  if (!name || name.length > 1024) return false
  if (/[\u0000-\u001f\\]/.test(name)) return false
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false
  return !name.split('/').some((seg) => seg === '..' || seg === '.')
}

/** Parts carrying macros. Never executed or kept; reported as unsupported. */
export const isMacroPart = (name: string) =>
  /(^|\/)vbaProject\.bin$/i.test(name) || /(^|\/)vbaData\.xml$/i.test(name)
/** Parts carrying active embedded content (OLE objects, ActiveX controls). Never run or kept. */
export const isActivePart = (name: string) =>
  /(^|\/)(embeddings|activeX)\//i.test(name) && !/\.(xlsx|docx|pptx)$/i.test(name)
