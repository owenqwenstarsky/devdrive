/**
 * The public origin of the sites service, from SITES_URL, or null when Sites aren't set up.
 *
 * Only a bare http(s) origin is accepted. An origin equal to PUBLIC_URL's is refused: sites run
 * scripts, and on DevDrive's own origin those scripts would act as whoever opened the page.
 */
export function sitesUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.SITES_URL?.trim()
  if (!raw) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (!['http:', 'https:'].includes(url.protocol)) return null
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) return null
  if (env.PUBLIC_URL && originOf(env.PUBLIC_URL) === url.origin) return null
  return url.origin
}
function originOf(value: string) {
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}
