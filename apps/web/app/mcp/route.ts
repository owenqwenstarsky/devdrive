// The MCP endpoint for AI agents (Streamable HTTP, stateless). Agents sign in with OAuth and send
// their access token as a Bearer token; each request is served as the person who signed them in.
import {
  getOAuthProtectedResourceMetadataUrl,
  originValidationResponse,
  requireBearerAuth,
} from '@modelcontextprotocol/server'
import { agentsEnabled, type Agent } from '../../../../packages/auth/src/agents'
import { mcpResource, throttle } from '../../../../packages/auth/src/server'
import { MCP_RATE, verifier } from '../../../../packages/agents/src/auth'
import { mcpHandler } from '../../../../packages/agents/src/server'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(r: Request) {
  if (!(await agentsEnabled())) return new Response(null, { status: 404 })
  const resource = new URL(mcpResource())
  // Browsers send Origin: only DevDrive's own pages may call. Agents outside a browser send none.
  const rejected = originValidationResponse(r, [resource.hostname])
  if (rejected) return rejected
  const auth = await requireBearerAuth({
    verifier,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource),
  })(r)
  if (auth instanceof Response) return auth
  const agent = auth.extra!.agent as Agent
  try {
    throttle('mcp:' + agent.user.id + ':' + agent.clientId, MCP_RATE)
  } catch {
    return Response.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: 'Too many requests. Wait a minute.' },
      },
      { status: 429, headers: { 'retry-after': '60' } },
    )
  }
  return mcpHandler().fetch(r, { authInfo: auth })
}

// Stateless: no server-to-client stream (GET) and no sessions to end (DELETE).
const notAllowed = () => new Response(null, { status: 405, headers: { allow: 'POST' } })
export { notAllowed as GET, notAllowed as DELETE }
