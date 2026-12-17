// RFC 9728 protected resource metadata for the MCP endpoint, at the path form
// (/.well-known/oauth-protected-resource/mcp) and the root form agents fall back to.
import { agentsEnabled, protectedResourceMetadata } from '../../../../../../packages/auth/src/agents'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(r: Request) {
  const path = new URL(r.url).pathname.replace(/\/+$/, '')
  const known = ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']
  if (!known.includes(path) || !(await agentsEnabled())) return new Response(null, { status: 404 })
  return Response.json(await protectedResourceMetadata(), {
    headers: {
      'cache-control': 'no-store',
      // Public metadata: browser-based MCP clients read it from other origins.
      'access-control-allow-origin': '*',
    },
  })
}
