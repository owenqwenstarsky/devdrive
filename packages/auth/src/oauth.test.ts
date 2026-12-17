// End-to-end OAuth flows against the real better-auth with the in-memory adapter: the desktop app,
// AI agents that register themselves (RFC 7591) or publish a Client ID Metadata Document, consent
// that narrows scopes, tokens bound to the MCP endpoint, and discovery metadata. No network: the CIMD
// transport is a fake.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { betterAuth } from 'better-auth'
import { memoryAdapter, type MemoryDB } from 'better-auth/adapters/memory'
import { oauthProviderAuthServerMetadata } from '@better-auth/oauth-provider'
import { createHash } from 'node:crypto'
import { AGENT_CLIENT_SCOPES, desktopClient, plugins, hash, secret } from './server'

const baseURL = 'https://drive.example.test'
const MCP = baseURL + '/mcp'
const CIMD_ID = 'https://client.agent-example.com/oauth/client.json'
const metadata = vi.fn(async (): Promise<Response> =>
  Response.json(
    {
      client_id: CIMD_ID,
      client_name: 'Example Agent',
      client_uri: 'https://agent-example.com',
      redirect_uris: ['http://127.0.0.1/callback'],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
    { headers: { 'cache-control': 'max-age=3600' } },
  ),
)

let memory: MemoryDB
let auth: ReturnType<typeof create>
const create = () =>
  betterAuth({
    baseURL,
    secret: secret(),
    database: memoryAdapter(memory),
    emailAndPassword: { enabled: true },
    plugins: plugins(metadata),
  })
beforeEach(() => {
  vi.stubEnv('PUBLIC_URL', baseURL)
  metadata.mockClear()
  memory = {
    user: [],
    session: [],
    account: [],
    verification: [],
    oauthClient: [desktopClient()],
    oauthConsent: [],
    oauthAccessToken: [],
    oauthRefreshToken: [],
    oauthResource: [],
    oauthClientResource: [],
  }
  auth = create()
})
afterEach(() => vi.unstubAllEnvs())

const send = (path: string, data?: object, cookie = '') =>
  auth.handler(
    new Request(baseURL + '/api/auth/' + path, {
      headers: {
        origin: baseURL,
        cookie,
        accept: 'application/json',
        'content-type':
          data instanceof URLSearchParams ? 'application/x-www-form-urlencoded' : 'application/json',
      },
      method: data ? 'POST' : 'GET',
      body: data instanceof URLSearchParams ? data : data ? JSON.stringify(data) : undefined,
    }),
  )
const pkce = () => {
  const verifier = secret()
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}
/** Starts authorization, signs in, and returns the consent screen's query and the session cookie. */
async function toConsent(query: URLSearchParams) {
  const login = await (await send('oauth2/authorize?' + query)).json()
  expect(login.url).toContain('/login?')
  const account = { email: 'test@example.test', password: secret(), name: 'Tester' }
  await send('sign-up/email', account)
  const signed = await send('sign-in/email', { ...account, oauth_query: login.url.split('?')[1] })
  const cookie = signed.headers
    .getSetCookie()
    .map((s) => s.split(';')[0])
    .join('; ')
  const consent = await signed.json()
  expect(consent.url).toContain('/consent?')
  return { oauth_query: consent.url.split('?')[1] as string, cookie }
}
/** The full agent flow: authorize, consent with `granted` (all when omitted), exchange the code. */
async function agentTokens(client_id: string, granted?: string, resource: string | null = MCP) {
  const { verifier, challenge } = pkce()
  const redirect_uri = 'http://127.0.0.1:41234/callback'
  const query = new URLSearchParams({
    scope: 'offline_access drive.read drive.write drive.share',
    state: 'agent-state',
    response_type: 'code',
    client_id,
    redirect_uri,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    ...(resource && { resource }),
  })
  const { oauth_query, cookie } = await toConsent(query)
  const consent = new URLSearchParams(oauth_query)
  expect(consent.get('client_id')).toBe(client_id)
  expect(consent.get('scope')).toBe('offline_access drive.read drive.write drive.share')
  const result = await (
    await send('oauth2/consent', { oauth_query, accept: true, scope: granted }, cookie)
  ).json()
  const code = new URL(result.url).searchParams.get('code')!
  expect(code).toBeTruthy()
  const res = await send(
    'oauth2/token',
    new URLSearchParams({
      client_id,
      grant_type: 'authorization_code',
      code,
      redirect_uri,
      code_verifier: verifier,
      ...(resource && { resource }),
    }),
  )
  expect(res.status).toBe(200)
  return res.json()
}
/** Registers a public native client the way an agent's DCR fallback does. */
async function register(body: object = {}) {
  return send('oauth2/register', {
    client_name: 'Codex',
    redirect_uris: ['http://127.0.0.1/callback'],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    ...body,
  })
}

test('desktop authorization, consent, code exchange, token storage and rotation in memory', async () => {
  const { verifier, challenge } = pkce()
  const redirect_uri = 'http://127.0.0.1:34567/callback'
  const params = new URLSearchParams({
    scope: 'profile drive offline_access',
    state: 'random-state',
    prompt: 'consent',
    response_type: 'code',
    client_id: 'desktop',
    redirect_uri,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  })
  const { oauth_query, cookie } = await toConsent(params)
  const result = await (await send('oauth2/consent', { oauth_query, accept: true }, cookie)).json()
  expect(result.url).toContain(redirect_uri)
  expect(new URL(result.url).searchParams.get('iss')).toBe(baseURL + '/api/auth')
  const code = new URL(result.url).searchParams.get('code')!
  const body = new URLSearchParams({
    client_id: 'desktop',
    grant_type: 'authorization_code',
    code,
    redirect_uri,
    code_verifier: verifier,
  })
  const tokens = await (await send('oauth2/token', body)).json()
  expect(tokens.access_token).toBeTruthy()
  expect(memory.oauthAccessToken[0].token).toBe(hash(tokens.access_token))
  // The desktop flow is unchanged: no resource, the desktop scopes.
  expect(memory.oauthAccessToken[0]).toMatchObject({
    clientId: 'desktop',
    scopes: ['profile', 'drive', 'offline_access'],
  })
  expect(memory.oauthAccessToken[0].resources ?? []).toEqual([])
  expect(tokens.refresh_token).toBeTruthy()
  const rotated = await (
    await send(
      'oauth2/token',
      new URLSearchParams({
        client_id: 'desktop',
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
      }),
    )
  ).json()
  expect(rotated.refresh_token).toBeTruthy()
  expect(rotated.refresh_token).not.toBe(tokens.refresh_token)
})

test('the desktop app cannot ask for agent scopes', async () => {
  const { challenge } = pkce()
  const res = await send(
    'oauth2/authorize?' +
      new URLSearchParams({
        scope: 'drive drive.read',
        response_type: 'code',
        client_id: 'desktop',
        redirect_uri: 'http://127.0.0.1:34567/callback',
        code_challenge_method: 'S256',
        code_challenge: challenge,
        state: 's',
      }),
  )
  const url = new URL((await res.json()).url)
  expect(url.searchParams.get('error')).toBe('invalid_scope')
})

describe('agents that register themselves', () => {
  test('get a public client limited to the agent scopes', async () => {
    const res = await register()
    expect(res.status).toBe(201)
    const client = await res.json()
    expect(client.client_id).toBeTruthy()
    expect(client.client_secret).toBeUndefined()
    const stored = memory.oauthClient.find((c) => c.clientId === client.client_id)!
    expect(stored).toMatchObject({ name: 'Codex', tokenEndpointAuthMethod: 'none' })
    expect([...stored.scopes].sort()).toEqual(
      ['drive.read', 'drive.share', 'drive.write', 'offline_access', 'sites.publish'].sort(),
    )
    // Public clients must use PKCE.
    const res2 = await send(
      'oauth2/authorize?' +
        new URLSearchParams({
          scope: 'drive.read',
          response_type: 'code',
          client_id: client.client_id,
          redirect_uri: 'http://127.0.0.1:41234/callback',
          resource: MCP,
          state: 's',
        }),
    )
    const error = new URL((await res2.json()).url).searchParams.get('error')
    expect(error).toBe('invalid_request')
  })
  test('cannot register for the desktop scopes', async () => {
    const res = await register({ scope: 'drive profile' })
    expect(res.status).toBe(400)
  })
  test('get a token for /mcp with exactly the scopes the person allowed', async () => {
    const { client_id } = await (await register()).json()
    const tokens = await agentTokens(client_id, 'offline_access drive.read')
    expect(tokens.access_token).toBeTruthy()
    expect(tokens.refresh_token).toBeTruthy()
    expect(tokens.scope.split(' ').sort()).toEqual(['drive.read', 'offline_access'])
    const row = memory.oauthAccessToken.find((t) => t.token === hash(tokens.access_token))!
    expect(row).toMatchObject({ clientId: client_id, resources: [MCP] })
    expect([...row.scopes].sort()).toEqual(['drive.read', 'offline_access'])
    // Refreshing keeps the audience and the narrowed scopes.
    const rotated = await (
      await send(
        'oauth2/token',
        new URLSearchParams({
          client_id,
          grant_type: 'refresh_token',
          refresh_token: tokens.refresh_token,
        }),
      )
    ).json()
    const next = memory.oauthAccessToken.find((t) => t.token === hash(rotated.access_token))!
    expect(next.resources).toEqual([MCP])
    expect([...next.scopes].sort()).toEqual(['drive.read', 'offline_access'])
  })
  test('without a resource the token has no audience, which /mcp accepts', async () => {
    const { client_id } = await (await register()).json()
    const tokens = await agentTokens(client_id, undefined, null)
    const row = memory.oauthAccessToken.find((t) => t.token === hash(tokens.access_token))!
    expect(row.resources ?? []).toEqual([])
    expect([...row.scopes].sort()).toEqual(
      ['drive.read', 'drive.share', 'drive.write', 'offline_access'].sort(),
    )
  })
  test('consent cannot grant more than was asked for', async () => {
    const { client_id } = await (await register()).json()
    const { challenge } = pkce()
    const { oauth_query, cookie } = await toConsent(
      new URLSearchParams({
        scope: 'drive.read',
        response_type: 'code',
        client_id,
        redirect_uri: 'http://127.0.0.1:41234/callback',
        code_challenge_method: 'S256',
        code_challenge: challenge,
        resource: MCP,
        state: 's',
      }),
    )
    const res = await send(
      'oauth2/consent',
      { oauth_query, accept: true, scope: 'drive.read drive.share' },
      cookie,
    )
    expect(res.status).toBe(400)
  })
  test('a resource other than /mcp is refused', async () => {
    const { client_id } = await (await register()).json()
    const { challenge } = pkce()
    const res = await send(
      'oauth2/authorize?' +
        new URLSearchParams({
          scope: 'drive.read',
          response_type: 'code',
          client_id,
          redirect_uri: 'http://127.0.0.1:41234/callback',
          code_challenge_method: 'S256',
          code_challenge: challenge,
          resource: baseURL + '/api/v1',
          state: 's',
        }),
    )
    const body = await res.json()
    expect(new URL(body.url).searchParams.get('error')).toBe('invalid_target')
  })
})

describe('agents asking for a scope they did not register with', () => {
  const query = (client_id: string, scope: string) =>
    new URLSearchParams({
      scope,
      response_type: 'code',
      client_id,
      redirect_uri: 'http://127.0.0.1:41234/callback',
      code_challenge_method: 'S256',
      code_challenge: pkce().challenge,
      resource: MCP,
      state: 's',
    })
  test('registration stores every agent scope, even when the agent asks for fewer', async () => {
    const { client_id } = await (await register({ scope: 'offline_access drive.read' })).json()
    const stored = memory.oauthClient.find((c) => c.clientId === client_id)!
    expect([...stored.scopes].sort()).toEqual([...AGENT_CLIENT_SCOPES].sort())
  })
  test('an agent registered before a scope existed is refused it until the client is widened', async () => {
    const { client_id } = await (await register()).json()
    const stored = memory.oauthClient.find((c) => c.clientId === client_id)!
    // The scopes stored before Publish sites existed.
    stored.scopes = ['offline_access', 'drive.read', 'drive.write', 'drive.share']
    const wanted = 'offline_access drive.read sites.publish'
    const refused = await (await send('oauth2/authorize?' + query(client_id, wanted))).json()
    expect(new URL(refused.url).searchParams.get('error')).toBe('invalid_scope')
    // What allowAgentScopes stores before each authorization (tested against Prisma in connected.test).
    stored.scopes = [...AGENT_CLIENT_SCOPES]
    const { oauth_query, cookie } = await toConsent(query(client_id, wanted))
    const result = await (
      await send(
        'oauth2/consent',
        { oauth_query, accept: true, scope: 'drive.read sites.publish' },
        cookie,
      )
    ).json()
    expect(new URL(result.url).searchParams.get('code')).toBeTruthy()
  })
})

describe('agents with a Client ID Metadata Document', () => {
  test('are created from the fetched document and get a token for /mcp', async () => {
    const tokens = await agentTokens(CIMD_ID)
    expect(metadata).toHaveBeenCalled()
    expect(String((metadata.mock.calls[0] as unknown[])[0])).toBe(CIMD_ID)
    const client = memory.oauthClient.find((c) => c.clientId === CIMD_ID)!
    expect(client).toMatchObject({ name: 'Example Agent', clientDiscoveryId: 'cimd' })
    expect([...client.scopes].sort()).toEqual([...AGENT_CLIENT_SCOPES].sort())
    const row = memory.oauthAccessToken.find((t) => t.token === hash(tokens.access_token))!
    expect(row.resources).toEqual([MCP])
    expect([...row.scopes].sort()).toEqual(
      ['drive.read', 'drive.share', 'drive.write', 'offline_access'].sort(),
    )
  })
})

test('authorization server metadata advertises registration, CIMD and the agent scopes', async () => {
  const res = await oauthProviderAuthServerMetadata(auth)(
    new Request(baseURL + '/.well-known/oauth-authorization-server/api/auth'),
  )
  const body = await res.json()
  expect(body).toMatchObject({
    issuer: baseURL + '/api/auth',
    authorization_endpoint: baseURL + '/api/auth/oauth2/authorize',
    token_endpoint: baseURL + '/api/auth/oauth2/token',
    registration_endpoint: baseURL + '/api/auth/oauth2/register',
    scopes_supported: ['offline_access', 'drive.read', 'drive.write', 'drive.share', 'sites.publish'],
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  })
  expect(body.token_endpoint_auth_methods_supported).toContain('none')
})
