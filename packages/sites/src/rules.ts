// Limits and naming rules for sites, shared by the domain, the UI and the sites service.

export type SiteFormat = 'markdown' | 'html'
export const siteFormats = ['markdown', 'html'] as const satisfies readonly SiteFormat[]
/** Largest draft or published source, in UTF-8 bytes. JSON escaping can nearly double HTML, and the
 * API caps requests at 5,000,000 bytes. */
export const SITE_LIMIT = 2000000
/** Versions kept per site. The live version is never pruned. */
export const VERSION_KEEP = 20
/** Sites one account can own. */
export const SITES_PER_USER = 200
/** Last segment of a site's address: lowercase letters, digits and hyphens, starting with a letter or
 * digit. Handles start with a letter, so neither can collide with the service's `_health` path. */
export const slugPattern = /^[a-z0-9][a-z0-9-]{0,62}$/
export const TITLE_MAX = 120
/** A site's title is its Drive item's name, so it follows the same rules as file names. */
export const titleAllowed = (title: string) =>
  !/[\\/\x00-\x1f]/.test(title) && title !== '.' && title !== '..'
export const TITLE_RULE = 'Titles can’t contain slashes'

/** UTF-8 length of a string, in the browser and in Node. */
export const bytesOf = (text: string) => new TextEncoder().encode(text).length

/** A slug suggested from a title: "Team Notes 2027!" → "team-notes-2027". */
export function slugify(title: string) {
  const slug = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 63)
    .replace(/-+$/, '')
  return slug || 'site'
}

/** The format a file name implies, or null for anything that isn't Markdown or HTML. */
export function formatOf(filename: string): SiteFormat | null {
  const ext = filename.toLowerCase().split('.').pop()
  return ext === 'md' || ext === 'markdown'
    ? 'markdown'
    : ext === 'html' || ext === 'htm'
      ? 'html'
      : null
}

/** Public address of a site: `<origin>/<handle>/<slug>`. */
export const siteAddress = (origin: string, handle: string, slug: string) =>
  origin.replace(/\/+$/, '') + '/' + handle + '/' + slug
