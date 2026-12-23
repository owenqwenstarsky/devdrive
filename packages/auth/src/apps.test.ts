// OAuth applications: creating, listing and deleting them, and the whole sign-in through one, against
// the real better-auth. It and the Prisma stand-in share the same rows.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../database/src/client', async () =>
  (await import('../../database/src/memory')).memoryClient(),
)
import { betterAuth } from 'better-auth'
import { memoryAdapter, type MemoryDB } from 'better-auth/adapters/memory'
import { createHash } from 'node:crypto'
import { memory } from '../../database/src/memory'
import type { AgentsInfo, NewOauthApp } from '../../contracts/src/client'
import { command } from '../../domain/src/items'
import { setup, user, type Who } from '../../storage/src/fixture'
import { eitherSecret } from './apps'
import { agentFromToken, consentClient } from './agents'
import { plugins, secret } from './server'

const baseURL = 'https://drive.example.test'
const MCP = baseURL + '/mcp'
const CALLBACK = 'https://client.example.com/oauth/callback'
const AUTH = Symbol.for('devdrive.auth')
const shared = globalThis as { [k: symbol]: unknown }
const tokenUrl = baseURL + '/api/auth/oauth2/token'

beforeEach(() => {
  vi.stubEnv('PUBLIC_URL', baseURL)
  setup()
  memory.tables.instance[0].agents = true
  // Tables only better-auth uses, and ones it shares with the stand-in. Both sides replace a table's
  // rows at times, so the shared ones are read and written through the stand-in.
  const rows: MemoryDB = { account: [], verification: [], oauthResource: [] }
  for (const k of Object.keys(memory.tables).filter((k) => /^(user|session|oauth\w+)$/.test(k)))
    Object.defineProperty(rows, k, {
      enumerable: true,
      get: () => memory.tables[k],
      set: (next) => void (memory.tables[k] = next),
    })
  shared[AUTH] = betterAuth({
    baseURL,
    secret: secret(),
    database: memoryAdapter(rows),
    emailAndPassword: { enabled: true },
    plugins: plugins(),
  })
})
afterEach(() => {
  delete shared[AUTH]
  vi.unstubAllEnvs()
})
const handler = (r: Request) =>
  (shared[AUTH] as { handler: (r: Request) => Promise<Response> }).handler(r)

const run = <T>(who: Who, op: string, b: object = {}) => command(user(who), { op, ...b }) as Promise<T>
const create = (b: object = {}, who: Who = 'editor') =>
  run<NewOauthApp>(who, 'createOauthApp', { name: 'Team assistant', redirects: [CALLBACK], ...b })
const apps = async (who: Who) => (await run<AgentsInfo>(who, 'agents')).apps!

const send = (path: string, data?: object, cookie = '') =>
  handler(
    new Request(baseURL + '/api/auth/' + path, {
      headers: {
        origin: baseURL,
        cookie,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      method: data ? 'POST' : 'GET',
      body: data && JSON.stringify(data),
    }),
  )
/** A token request as the route passes it on. With `basic`, the credentials go in the header. */
async function token(fields: Record<string, string>, basic?: string) {
  const request = new Request(tokenUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(basic && { authorization: 'Basic ' + Buffer.from(basic).toString('base64') }),
    },
    body: new URLSearchParams(fields).toString(),
  })
  return handler(await eitherSecret(request))
}
/** Someone signs in through an application and allows it; returns what its token request needs. */
async function allowed(client_id: string, redirect_uri = CALLBACK) {
  const verifier = secret()
  const query = new URLSearchParams({
    client_id,
    redirect_uri,
    scope: 'offline_access drive.read',
    state: 's',
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    resource: MCP,
  })
  const login = await (await send('oauth2/authorize?' + query)).json()
  const account = { email: secret().slice(0, 8) + '@example.test', password: secret(), name: 'Tester' }
  await send('sign-up/email', account)
  const signed = await send('sign-in/email', { ...account, oauth_query: login.url.split('?')[1] })
  const cookie = signed.headers
    .getSetCookie()
    .map((s) => s.split(';')[0])
    .join('; ')
  const oauth_query = (await signed.json()).url.split('?')[1]
  const result = await (await send('oauth2/consent', { oauth_query, accept: true }, cookie)).json()
  return {
    grant_type: 'authorization_code',
    code: new URL(result.url).searchParams.get('code')!,
    redirect_uri,
    code_verifier: verifier,
    resource: MCP,
  }
}

describe('managing applications', () => {
  test('the secret is shown once and never stored readable; only the maker lists it', async () => {
    const { app, secret } = await create()
    expect(app).toMatchObject({ name: 'Team assistant', redirects: [CALLBACK], secret: true })
    expect(secret!.length).toBeGreaterThan(20)
    expect(JSON.stringify(memory.tables.oauthClient)).not.toContain(secret)
    expect(await apps('editor')).toEqual([app])
    expect(await apps('admin')).toEqual([])
    expect(memory.tables.change.map((c) => c.action)).toEqual(['createOauthApp'])
    expect(await consentClient(app.clientId)).toMatchObject({ name: 'Team assistant', by: 'ed' })
  })
  test('an application for people’s own computers has no secret', async () => {
    const { app, secret } = await create({ secret: false, redirects: ['http://127.0.0.1/callback'] })
    expect(secret).toBeNull()
    expect(app.secret).toBe(false)
  })
  test('needs a name and addresses the OAuth server accepts, and says which it refuses', async () => {
    for (const b of [{ name: '' }, { redirects: [] }, { redirects: ['  '] }])
      await expect(create(b)).rejects.toBeTruthy()
    await expect(create({ redirects: ['http://client.example.com/cb'] })).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('Check the redirect addresses'),
    })
    expect(await apps('editor')).toEqual([])
  })
  test('can’t be made while agents are turned off', async () => {
    memory.tables.instance[0].agents = false
    await expect(create()).rejects.toMatchObject({ status: 400 })
  })
  test('only the maker deletes one, and never a client that registered itself', async () => {
    const { app } = await create()
    memory.tables.oauthClient.push({ id: 'x', clientId: 'codex', userId: null })
    for (const [who, value] of [
      ['admin', app.clientId],
      ['editor', 'codex'],
      ['editor', 'desktop'],
    ] as const)
      await expect(run(who, 'deleteOauthApp', { value })).rejects.toMatchObject({ status: 404 })
    await run('editor', 'deleteOauthApp', { value: app.clientId })
    expect(memory.tables.oauthClient.map((c) => c.clientId)).toEqual(['codex'])
  })
})

describe('signing in through one', () => {
  test('works with the secret in the header or the form, for /mcp only', async () => {
    const { app, secret } = await create()
    const inHeader = await token(await allowed(app.clientId), app.clientId + ':' + secret)
    expect(inHeader.status).toBe(200)
    const inForm = await token({
      ...(await allowed(app.clientId)),
      client_id: app.clientId,
      client_secret: secret!,
    })
    expect(inForm.status).toBe(200)
    const { access_token, refresh_token } = await inForm.json()
    const agent = await agentFromToken(access_token)
    expect(agent).toMatchObject({ clientId: app.clientId, scopes: ['drive.read'] })
    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token,
      client_id: app.clientId,
      client_secret: secret!,
    })
    expect(refreshed.status).toBe(200)
  })
  test('fails without the secret, with the wrong one, or without PKCE', async () => {
    const { app } = await create()
    const client_id = app.clientId
    expect((await token({ ...(await allowed(client_id)), client_id })).status).toBeGreaterThanOrEqual(
      400,
    )
    const wrong = { ...(await allowed(client_id)), client_id, client_secret: 'wrong' }
    expect((await token(wrong)).status).toBeGreaterThanOrEqual(400)
    const res = await send(
      'oauth2/authorize?' +
        new URLSearchParams({
          client_id,
          redirect_uri: CALLBACK,
          response_type: 'code',
          scope: 'drive.read',
          state: 's',
        }),
    )
    expect(new URL((await res.json()).url).searchParams.get('error')).toBe('invalid_request')
  })
  test('deleting it ends everyone’s access', async () => {
    const { app, secret } = await create()
    const res = await token(await allowed(app.clientId), app.clientId + ':' + secret)
    const { access_token } = await res.json()
    await agentFromToken(access_token)
    await run('editor', 'deleteOauthApp', { value: app.clientId })
    await expect(agentFromToken(access_token)).rejects.toMatchObject({ status: 401 })
    expect(memory.tables.oauthRefreshToken).toEqual([])
    expect(memory.tables.oauthConsent).toEqual([])
  })
})

describe('eitherSecret leaves alone', () => {
  const form = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
    new Request(tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(fields).toString(),
    })
  test('requests from other clients and ones that aren’t a form with a secret', async () => {
    const { app } = await create()
    memory.tables.oauthClient.push({
      id: 'x',
      clientId: 'self',
      userId: null,
      tokenEndpointAuthMethod: 'client_secret_basic',
    })
    const id = app.clientId
    for (const r of [
      form({ client_id: 'self', client_secret: 's' }),
      form({ client_id: 'missing', client_secret: 's' }),
      form({ client_id: id }),
      form({ client_id: id, client_secret: 's' }, { authorization: 'Basic x' }),
      form({ client_id: id, client_secret: 's' }, { 'content-length': '10000000' }),
      form({ client_id: id, client_secret: 's' }, { 'content-type': 'application/json' }),
      new Request(tokenUrl),
    ])
      expect(await eitherSecret(r)).toBe(r)
  })
})
