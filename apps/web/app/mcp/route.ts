// The MCP endpoint for AI agents (Streamable HTTP, stateless). Agents sign in with OAuth and send
// their access token as a Bearer token; each request is served as the person who signed them in.
import {
  getOAuthProtectedResourceMetadataUrl,
  OAuthError,
  OAuthErrorCode,
  originValidationResponse,
  requireBearerAuth,
  type AuthInfo,
} from '@modelcontextprotocol/server'
import { agentFromToken, agentsEnabled, type Agent } from '../../../../packages/auth/src/agents'
import { mcpResource, throttle } from '../../../../packages/auth/src/server'
import { Fault } from '../../../../packages/domain/src/policy'
import { mcpHandler } from '../../../../packages/agents/src/server'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Tool calls and other requests a minute, per person and agent. */
export const RATE = 300

/** Checks a token and describes it for the SDK; the agent rides along in `extra`. */
export const verifier = {
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    try {
      const agent = await agentFromToken(token)
      return {
        token,
        clientId: agent.clientId,
        scopes: agent.scopes,
        expiresAt: Math.floor(agent.expiresAt.getTime() / 1000),
        resource: new URL(mcpResource()),
        extra: { agent },
      }
    } catch (e) {
      // 401 sends the agent back through sign-in; anything else is a server error.
      if (e instanceof Fault && e.status === 401)
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'Sign in to DevDrive again')
      throw e
    }
  },
}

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
    throttle('mcp:' + agent.user.id + ':' + agent.clientId, RATE)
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
