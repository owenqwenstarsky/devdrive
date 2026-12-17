// Response headers for every page the sites service sends.
//
// Pages run in a sandbox without allow-same-origin, so each one gets an opaque origin: scripts, forms,
// popups and network requests work, but nothing can read or set cookies, use storage, or read another
// site on the same host.
export const SANDBOX = [
  'allow-scripts',
  'allow-forms',
  'allow-popups',
  'allow-popups-to-escape-sandbox',
  'allow-modals',
  'allow-downloads',
]
export const SITE_CSP = 'sandbox ' + SANDBOX.join(' ')

export function siteHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': SITE_CSP,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-cache',
    ...extra,
  }
}
