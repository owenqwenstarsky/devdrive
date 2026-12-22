// Writes tar archives: the browser packs a chosen folder into one to push it, and the server sends a
// version back as one. Plain ustar entries, with a pax header for paths or names ustar can't hold.
const encoder = new TextEncoder()
const BLOCK = 512

function header(path: Uint8Array, size: number, type: string, prefix = new Uint8Array()) {
  const h = new Uint8Array(BLOCK)
  const put = (text: string, at: number) => h.set(encoder.encode(text), at)
  h.set(path.subarray(0, 100), 0)
  put('0000644\0', 100)
  put('0000000\0', 108)
  put('0000000\0', 116)
  put(size.toString(8).padStart(11, '0') + '\0', 124)
  put('00000000000\0', 136)
  put('        ', 148)
  put(type, 156)
  put('ustar\x0000', 257)
  h.set(prefix, 345)
  put(
    h
      .reduce((sum, b) => sum + b, 0)
      .toString(8)
      .padStart(6, '0') + '\0 ',
    148,
  )
  return h
}
/** Zeros that fill the last block of `size` bytes. */
export const padding = (size: number) => new Uint8Array((BLOCK - (size % BLOCK)) % BLOCK)
/** The two empty blocks that end an archive. */
export const trailer = () => new Uint8Array(BLOCK * 2)

/** Splits a path into ustar's prefix and name, or null when it doesn't fit. */
function split(path: Uint8Array) {
  if (path.length <= 100) return { prefix: new Uint8Array(), name: path }
  for (let i = Math.max(0, path.length - 101); i <= Math.min(155, path.length - 2); i++)
    if (path[i] === 0x2f && i > 0) return { prefix: path.slice(0, i), name: path.slice(i + 1) }
  return null
}
/** Everything that comes before a file's content. Follow the content with padding(size). */
export function entry(path: string, size: number): Uint8Array[] {
  const bytes = encoder.encode(path)
  const fits = split(bytes)
  if (fits) return [header(fits.name, size, '0', fits.prefix)]
  // " path=…\n", with a length that counts its own digits.
  const body = encoder.encode(' path=' + path + '\n')
  let length = body.length + 1
  while (String(length).length + body.length !== length) length = String(length).length + body.length
  const record = new Uint8Array(length)
  record.set(encoder.encode(String(length)))
  record.set(body, length - body.length)
  return [
    header(encoder.encode('PaxHeader'), record.length, 'x'),
    record,
    padding(record.length),
    header(bytes, size, '0'),
  ]
}
/** Packs files into one archive. The files' contents are read only when the Blob is sent. */
export function tarBlob(files: { path: string; file: Blob }[]) {
  const parts: BlobPart[] = []
  for (const { path, file } of files)
    parts.push(...(entry(path, file.size) as BlobPart[]), file, padding(file.size) as BlobPart)
  parts.push(trailer() as BlobPart)
  return new Blob(parts, { type: 'application/x-tar' })
}
