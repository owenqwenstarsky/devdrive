// AI agents (MCP clients): who is calling /mcp, what the consent screen shows about a client, and the
// RFC 9728 metadata that points agents at DevDrive's OAuth server.
import type { User } from '@prisma/client'
import type { ApiScope } from '../../contracts/src/apiKeys'
import { db, type Tx } from '../../database/src/client'
import { check } from '../../domain/src/policy'
import {
  AGENT_CLIENT_SCOPES,
  AGENT_SCOPES,
  DESKTOP,
  hash,
  isAgentScope,
  issuer,
  mcpResource,
  type AgentScope,
} from './server'

/** An authenticated agent request: the person it acts for and what they let it do. */
export type Agent = {
  user: User
  /** The OAuth client, or `key:<id>` for an API key. */
  clientId: string
  scopes: AgentScope[]
  /** Null for an API key that never expires. */
  expiresAt: Date | null
  /** Set when the request signed in with an API key instead of OAuth: its name and every scope. */
  key?: { name: string; scopes: ApiScope[] }
}

/** Whether administrators allow agents on this instance. On until turned off. */
export async function agentsEnabled() {
  const instance = await db.instance.findUnique({ where: { id: 1 }, select: { agents: true } })
  return !!instance && instance.agents
}

/**
 * Resolves an access token sent to /mcp.
 *
 * Only access tokens issued to an agent client are accepted: never the desktop app's, and only with at
 * least one agent scope. A token bound to resources (RFC 8707) must include the MCP endpoint. A token
 * without a resource is accepted, because some clients omit the parameter; agent scopes are only valid
 * here, so such a token can't have been meant for anything else.
 */
export async function agentFromToken(token: string): Promise<Agent & { expiresAt: Date }> {
  check(token && !/\s/.test(token), 'Sign in', 401)
  const t = await db.oauthAccessToken.findUnique({ where: { token: hash(token) } })
  const scopes = (t?.scopes ?? []).filter(isAgentScope)
  check(
    t?.userId &&
      t.clientId !== DESKTOP &&
      scopes.length &&
      !t.revoked &&
      t.expiresAt > new Date() &&
      (!t.resources.length || t.resources.includes(mcpResource())),
    'Sign in',
    401,
  )
  check(await agentsEnabled(), 'AI agents are turned off on this server', 404)
  const user = await db.user.findUniqueOrThrow({ where: { id: t.userId } })
  return { user, clientId: t.clientId, scopes, expiresAt: t.expiresAt }
}
/** The agent behind a request's `Authorization: Bearer` header. */
export async function agentActor(r: Request): Promise<Agent> {
  const header = r.headers.get('authorization') ?? ''
  check(/^Bearer [^\s]+$/.test(header), 'Sign in', 401)
  return agentFromToken(header.slice(7))
}

/** What the consent screen shows about the app asking for access. */
export type ConsentClient = {
  clientId: string
  name: string
  kind: 'desktop' | 'agent'
  /**
   * The host that vouches for the client: a Client ID Metadata Document is published at an HTTPS URL
   * on it. Null when the client registered itself, so its name is only what it claims.
   */
  verified: string | null
  /** The client's website, when it gave one. Not checked. */
  uri: string | null
  /** Handle of the person here who set the client up as an OAuth application. */
  by?: string
}
export async function consentClient(clientId: string): Promise<ConsentClient> {
  const c = await db.oauthClient.findUnique({ where: { clientId } })
  check(c && !c.disabled, 'Unknown app', 404)
  const verified = c.clientDiscoveryId === 'cimd' ? new URL(c.clientId).host : null
  const by =
    c.userId && (await db.user.findUnique({ where: { id: c.userId }, select: { handle: true } }))?.handle
  return {
    clientId,
    name: c.name?.trim() || (verified ?? 'Unnamed app'),
    kind: clientId === DESKTOP ? 'desktop' : 'agent',
    verified,
    uri: c.uri && /^https:\/\//.test(c.uri) ? c.uri : null,
    ...(by && { by }),
  }
}

/**
 * Lets an agent client ask for every agent scope. The OAuth server stores the agent scopes that
 * existed when a client registered and refuses anything else at authorization. So without this, an
 * agent registered before a scope was added (such as `sites.publish`) could never ask for it, even
 * when the person would agree. It grants nothing: the person still chooses on the consent screen.
 * Runs before each authorization request; the desktop app and disabled clients are left alone.
 */
export async function allowAgentScopes(clientId: string | null) {
  if (!clientId || clientId === DESKTOP) return
  const c = await db.oauthClient.findUnique({
    where: { clientId },
    select: { scopes: true, disabled: true },
  })
  if (!c || c.disabled || AGENT_CLIENT_SCOPES.every((s) => c.scopes.includes(s))) return
  await db.oauthClient.update({ where: { clientId }, data: { scopes: [...AGENT_CLIENT_SCOPES] } })
}

/** RFC 9728 protected resource metadata for /mcp. */
export async function protectedResourceMetadata() {
  const instance = await db.instance.findUnique({ where: { id: 1 }, select: { name: true } })
  return {
    resource: mcpResource(),
    authorization_servers: [issuer()],
    scopes_supported: [...AGENT_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: instance?.name || 'DevDrive',
  }
}

/** How long an agent client may stay registered without ever getting a token. */
export const UNUSED_CLIENT_DAYS = 1
/**
 * Deletes agent clients that never got a token: registered or discovered more than a day ago and
 * never authorized. Unauthenticated registration would otherwise let anyone grow the client table
 * forever. Clients that were used are kept even after their tokens expire or are revoked, because
 * agents remember their client id and would fail to sign in again with one the server forgot.
 * The desktop client and OAuth applications people set up are never touched.
 */
export async function pruneAgentClients(tx: Tx, now = new Date()) {
  const used = new Set<string>([DESKTOP])
  for (const t of await tx.oauthRefreshToken.findMany({ select: { clientId: true } }))
    used.add(t.clientId)
  for (const t of await tx.oauthAccessToken.findMany({ select: { clientId: true } }))
    used.add(t.clientId)
  const stale = await tx.oauthClient.findMany({
    where: {
      clientId: { notIn: [...used] },
      userId: null,
      createdAt: { lt: new Date(now.getTime() - UNUSED_CLIENT_DAYS * 86400000) },
    },
    select: { clientId: true },
    take: 500,
  })
  const ids = stale.map((c) => c.clientId)
  if (!ids.length) return 0
  const where = { clientId: { in: ids } }
  await tx.oauthConsent.deleteMany({ where })
  await tx.oauthClientResource.deleteMany({ where })
  await tx.oauthClient.deleteMany({ where })
  return ids.length
}

/** An agent signed in to someone's account, for Settings → Agents. */
export type ConnectedAgent = ConsentClient & {
  /** What the person allowed, from their latest approval. */
  scopes: AgentScope[]
  /** When the person first approved this agent. */
  connected: string
  /** When the agent last signed in or renewed its access (about hourly while in use). */
  active: string
}

/**
 * Agents with access to the person's account now: every client other than the desktop app that holds
 * an unexpired, unrevoked token for them. Most recently active first.
 */
export async function connectedAgents(
  tx: Tx,
  user: string,
  now = new Date(),
): Promise<ConnectedAgent[]> {
  const live = {
    userId: user,
    clientId: { not: DESKTOP },
    revoked: null,
    expiresAt: { gt: now },
  }
  const select = { clientId: true, createdAt: true, scopes: true } as const
  const tokens = [
    ...(await tx.oauthRefreshToken.findMany({ where: live, select })),
    ...(await tx.oauthAccessToken.findMany({ where: live, select })),
  ]
  const latest = new Map<string, Date>()
  for (const t of tokens)
    if (t.scopes.some(isAgentScope) && t.createdAt > (latest.get(t.clientId) ?? new Date(0)))
      latest.set(t.clientId, t.createdAt)
  const out: ConnectedAgent[] = []
  for (const [clientId, active] of latest) {
    const client = await consentClient(clientId).catch(() => null)
    // A client that was removed or disabled can't use its tokens any more.
    if (!client) continue
    const consents = await tx.oauthConsent.findMany({ where: { userId: user, clientId } })
    const first = consents.reduce<Date | null>((d, c) => (!d || c.createdAt < d ? c.createdAt : d), null)
    const newest = consents.reduce<(typeof consents)[number] | null>(
      (a, c) => (!a || c.updatedAt > a.updatedAt ? c : a),
      null,
    )
    // Without a stored approval, show what the tokens carry.
    const granted =
      newest?.scopes ?? tokens.filter((t) => t.clientId === clientId).flatMap((t) => t.scopes)
    out.push({
      ...client,
      scopes: AGENT_SCOPES.filter((s) => granted.includes(s)),
      connected: (first ?? active).toISOString(),
      active: active.toISOString(),
    })
  }
  return out.sort((a, b) => b.active.localeCompare(a.active))
}

/** Whether an agent still has access to the person's account: any token that isn't expired or revoked. */
export async function agentConnected(user: string, clientId: string, now = new Date()) {
  const where = { userId: user, clientId, revoked: null, expiresAt: { gt: now } }
  return (await db.oauthAccessToken.count({ where })) + (await db.oauthRefreshToken.count({ where })) > 0
}

/**
 * Disconnects one agent from the person's account: revokes its tokens and forgets the approval, so it
 * has to ask again. Other agents, other people's connections and the desktop app are untouched.
 */
export async function disconnectAgent(tx: Tx, user: string, clientId: string) {
  check(clientId && clientId !== DESKTOP, 'Unknown agent', 404)
  const where = { userId: user, clientId }
  const now = new Date()
  const refresh = await tx.oauthRefreshToken.updateMany({
    where: { ...where, revoked: null },
    data: { revoked: now },
  })
  const access = await tx.oauthAccessToken.updateMany({
    where: { ...where, revoked: null },
    data: { revoked: now },
  })
  const consent = await tx.oauthConsent.deleteMany({ where })
  check(refresh.count + access.count + consent.count > 0, 'Unknown agent', 404)
  return { ok: true }
}
