// The site editor's preview frame (see packages/sites/src/preview.ts), with a published site's headers.
import { siteHeaders } from '../../../../packages/sites/src/headers'
import { PREVIEW_PAGE } from '../../../../packages/sites/src/preview'

export const dynamic = 'force-static'

export function GET() {
  return new Response(PREVIEW_PAGE, { headers: siteHeaders() })
}
