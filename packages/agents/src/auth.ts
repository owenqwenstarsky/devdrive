// How /mcp checks agents: their access token or API key, and how often they may call. Kept out of the
// route file, which Next.js lets export only request handlers and route options.
import { OAuthError, OAuthErrorCode, type AuthInfo } from '@modelcontextprotocol/server'
import { agentFromToken } from '../../auth/src/agents'
import { keyAgent } from '../../auth/src/keys'
import { mcpResource } from '../../auth/src/server'
import { toResponse } from '../../domain/src/errors'
import { Fault } from '../../domain/src/policy'

/** Tool calls and other requests a minute, per person and agent. */
export const MCP_RATE = 300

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

/**
 * Checks a request that signs in with an API key. Refusals never point at the OAuth server: signing in
 * there wouldn't fix the key, and an agent set up with a key can't open a browser anyway.
 */
export async function keyAuth(r: Request): Promise<AuthInfo | Response> {
  try {
    const agent = await keyAgent(r)
    return {
      token: r.headers.get('authorization')!.slice('Bearer '.length),
      clientId: agent.clientId,
      scopes: agent.scopes,
      ...(agent.expiresAt && { expiresAt: Math.floor(agent.expiresAt.getTime() / 1000) }),
      resource: new URL(mcpResource()),
      extra: { agent },
    }
  } catch (e) {
    const { status, body } = toResponse(e)
    if (status >= 500) console.error('DevDrive MCP sign-in failed', e)
    return Response.json(
      { jsonrpc: '2.0', id: null, error: { code: -32000, message: body.error } },
      {
        status,
        ...(status === 401 && { headers: { 'www-authenticate': 'Bearer error="invalid_token"' } }),
      },
    )
  }
}
