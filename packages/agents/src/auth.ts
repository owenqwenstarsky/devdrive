// How /mcp checks agents: their access token, and how often they may call. Kept out of the route
// file, which Next.js lets export only request handlers and route options.
import { OAuthError, OAuthErrorCode, type AuthInfo } from '@modelcontextprotocol/server'
import { agentFromToken } from '../../auth/src/agents'
import { mcpResource } from '../../auth/src/server'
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
