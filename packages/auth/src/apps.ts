// OAuth applications for MCP: clients someone sets up by hand, for tools that can't register
// themselves and ask for a client ID and secret instead. Anyone can create one, and everyone on the
// server can sign in through it. It grants nothing by itself: each person approves it when they
// connect. `userId` on the client row marks these; clients that registered themselves have none.
import type { User } from '@prisma/client'
import { z } from 'zod'
import type { NewOauthApp, OauthApp } from '../../contracts/src/client'
import { db, write, type Tx } from '../../database/src/client'
import { event } from '../../domain/src/access'
import { check, Fault, name } from '../../domain/src/policy'
import { agentsEnabled } from './agents'
import { AGENT_CLIENT_SCOPES, auth } from './server'

export const oauthAppOps = new Set(['createOauthApp', 'deleteOauthApp'])

export async function oauthApps(tx: Tx, user: string): Promise<OauthApp[]> {
  const rows = await tx.oauthClient.findMany({
    where: { userId: user },
    orderBy: { createdAt: 'desc' },
  })
  return rows.map((c) => ({
    clientId: c.clientId,
    name: c.name ?? '',
    redirects: c.redirectUris,
    secret: c.tokenEndpointAuthMethod !== 'none',
    created: (c.createdAt ?? new Date(0)).toISOString(),
  }))
}

/** `http:` works only on the person's own computer, and custom schemes only in installed apps. */
const installed = (uri: string) => !/^https:/i.test(uri)

const createSpec = z.object({
  name: z.string(),
  redirects: z.array(z.string().trim().min(1).max(2000)).min(1, 'Add a redirect address').max(10),
  /** Whether the client can keep a secret. Without one it relies on PKCE alone. */
  secret: z.boolean().default(true),
})
async function create(me: User, body: unknown): Promise<NewOauthApp> {
  const q = createSpec.parse(body)
  const client_name = name(q.name)
  check(await agentsEnabled(), 'AI agents are turned off on this server', 400)
  let made: { client_id: string; client_secret?: string }
  try {
    // The way agents register themselves, which limits the client to the agent scopes.
    made = await auth().api.registerOAuthClient({
      body: {
        client_name,
        redirect_uris: q.redirects,
        application_type: q.redirects.some(installed) ? 'native' : 'web',
        token_endpoint_auth_method: q.secret ? 'client_secret_basic' : 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: AGENT_CLIENT_SCOPES.join(' '),
      },
    })
  } catch (e) {
    // The OAuth server explains which address it refuses and why. Other failures stay its own.
    const said = (e as { body?: { error?: string; error_description?: string } }).body
    if (said?.error === 'invalid_redirect_uri' && said.error_description)
      throw new Fault('Check the redirect addresses: ' + said.error_description, 400, 'invalid')
    throw e
  }
  const { client_id: clientId, client_secret: secret } = made
  return write(async (tx) => {
    await tx.oauthClient.update({ where: { clientId }, data: { userId: me.id, requirePKCE: true } })
    await event(tx, me.id, 'createOauthApp')
    const app = (await oauthApps(tx, me.id)).find((a) => a.clientId === clientId)!
    return { app, secret: secret ?? null }
  })
}
/** Deletes an application, which signs out everyone who connected through it. */
async function remove(me: User, body: unknown) {
  const { value: clientId } = z.object({ value: z.string().min(1).max(2048) }).parse(body)
  return write(async (tx) => {
    const app = await tx.oauthClient.findFirst({ where: { clientId, userId: me.id } })
    check(app, 'Unknown application', 404)
    const where = { clientId }
    await tx.oauthAccessToken.deleteMany({ where })
    await tx.oauthRefreshToken.deleteMany({ where })
    await tx.oauthConsent.deleteMany({ where })
    await tx.oauthClientResource.deleteMany({ where })
    await tx.oauthClient.deleteMany({ where })
    await event(tx, me.id, 'deleteOauthApp')
    return { ok: true }
  })
}
export const oauthAppCommand = (me: User, op: string, body: unknown) =>
  op === 'createOauthApp' ? create(me, body) : remove(me, body)

/** The most a token request needs; anything longer isn't one. */
const FORM_LIMIT = 64 * 1024
/**
 * Lets an application send its secret in the form (client_secret_post) as well as in a Basic header.
 * The OAuth server accepts only the way a client is registered for, and people setting up a tool often
 * can't tell which one it uses. Requests from other clients pass through unchanged.
 */
export async function eitherSecret(r: Request): Promise<Request> {
  if (
    r.method !== 'POST' ||
    r.headers.has('authorization') ||
    !r.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded') ||
    Number(r.headers.get('content-length')) > FORM_LIMIT
  )
    return r
  const form = new URLSearchParams(await r.clone().text())
  const id = form.get('client_id'),
    secret = form.get('client_secret')
  if (!id || !secret) return r
  const client = await db.oauthClient.findUnique({
    where: { clientId: id },
    select: { tokenEndpointAuthMethod: true, userId: true },
  })
  if (!client?.userId || client.tokenEndpointAuthMethod !== 'client_secret_basic') return r
  form.delete('client_secret')
  const headers = new Headers(r.headers)
  headers.delete('content-length')
  // RFC 6749 2.3.1: both parts are form-encoded before they are joined.
  const basic = [id, secret].map(encodeURIComponent).join(':')
  headers.set('authorization', 'Basic ' + Buffer.from(basic).toString('base64'))
  return new Request(r.url, { method: 'POST', headers, body: form.toString() })
}
