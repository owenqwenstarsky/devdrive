import { shell, safeStorage, app } from 'electron'
import { randomBytes, createHash } from 'node:crypto'
import { type AddressInfo } from 'node:net'
import { createServer as http } from 'node:http'
import { join } from 'node:path'
import { readFile, writeFile, rm } from 'node:fs/promises'
import { replace } from './files'
import { callback } from '../../../packages/sync/src/planner'
import type { DesktopServers } from '../../../packages/contracts/src/client'
type Token = { access_token: string; refresh_token: string; expires_in: number }
/**
 * One signed-in server. `name` is what the person called it; a server signed in before the app
 * supported several has none until they name it.
 */
type Server = { origin: string; refresh: string; name?: string }
/** The encrypted `servers` file. `active` is the server the window shows, or '' for none. */
type Stored = { v: 2; active: string; servers: Server[] }
const file = () => join(app.getPath('userData'), 'servers')
/** Older apps kept a single sign-in here as `[origin, refreshToken]`. */
const legacy = () => join(app.getPath('userData'), 'credentials')
export const NAME_LIMIT = 60
/** The server the window shows and the API proxy talks to, or '' when none is active. */
export let origin = ''
export const sessionEpoch = () => generation
let servers: Server[] = [],
  // Bumped whenever the active server changes, so work started for the old one stops.
  generation = 0,
  // Only the newest sign-in may finish.
  attempts = 0,
  // A legacy credentials file to delete once the new file is written.
  migrated = false
const access = new Map<Server, { token: string; expires: number }>()
const pending = new Map<Server, Promise<void>>()
let writes: Promise<unknown> = Promise.resolve()
/** Writes the current list, one write at a time, so a later state never loses to an earlier one. */
function save() {
  const run = async () => {
    if (!servers.length) {
      await rm(file(), { force: true })
      await rm(legacy(), { force: true })
      migrated = false
      return
    }
    const data: Stored = { v: 2, active: origin, servers }
    await writeFile(file() + '.tmp', safeStorage.encryptString(JSON.stringify(data)), { mode: 0o600 })
    await replace(file() + '.tmp', file())
    if (migrated) {
      await rm(legacy(), { force: true })
      migrated = false
    }
  }
  const next = writes.then(run, run)
  writes = next.catch(() => {})
  return next
}
const sameName = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase()
/** Checks a server name and returns it trimmed. Names are unique among the other servers. */
export function checkName(name: unknown, server: string) {
  const value = typeof name === 'string' ? name.trim() : ''
  if (!value) throw Error('Name this server')
  if (value.length > NAME_LIMIT) throw Error('Use at most ' + NAME_LIMIT + ' characters')
  if (/\p{Cc}/u.test(value)) throw Error('Use letters, numbers and punctuation only')
  if (servers.some((s) => s.origin !== server && s.name && sameName(s.name, value)))
    throw Error('You already have a server named ' + value)
  return value
}
/** The signed-in servers in the order they were added, without their credentials. */
export function list(): DesktopServers {
  return {
    active: origin,
    servers: servers.map((s) => (s.name ? { origin: s.origin, name: s.name } : { origin: s.origin })),
  }
}
function parse(data: unknown): Server[] {
  if (!data || typeof data !== 'object' || !Array.isArray((data as Stored).servers)) throw Error()
  const out: Server[] = []
  for (const s of (data as Stored).servers) {
    if (!s || typeof s.origin !== 'string' || typeof s.refresh !== 'string' || !s.refresh) continue
    if (out.some((x) => x.origin === s.origin)) continue
    out.push({
      origin: s.origin,
      refresh: s.refresh,
      ...(typeof s.name === 'string' && s.name.trim() ? { name: s.name.trim() } : {}),
    })
  }
  return out
}
export async function restore() {
  servers = []
  origin = ''
  access.clear()
  pending.clear()
  try {
    const data = JSON.parse(safeStorage.decryptString(await readFile(file())))
    servers = parse(data)
    origin = servers.some((s) => s.origin === data.active) ? data.active : (servers[0]?.origin ?? '')
    return
  } catch {
    servers = []
  }
  // Signed in with an app from before several servers: keep that sign-in. It has no name yet, so
  // the app asks for one.
  try {
    const [url, refresh] = JSON.parse(safeStorage.decryptString(await readFile(legacy())))
    if (typeof url !== 'string' || typeof refresh !== 'string' || !refresh) return
    servers = [{ origin: url, refresh }]
    origin = url
    migrated = true
  } catch {
    return
  }
  // If writing fails the old file stays, and the next start tries again.
  await save().catch(() => {})
}
async function token(url: string, grant: Record<string, string>) {
  const r = await fetch(url + '/api/auth/oauth2/token', {
    redirect: 'error',
    method: 'POST',
    body: new URLSearchParams({ client_id: 'desktop', ...grant }),
    signal: AbortSignal.timeout(25000),
  })
  if (!r.ok) throw Error('Reconnect your account')
  const t = (await r.json()) as Token
  if (!t.access_token || !t.refresh_token) throw Error('Invalid token response')
  return t
}
async function refresh(server: Server) {
  const t = await token(server.origin, { grant_type: 'refresh_token', refresh_token: server.refresh })
  // The server may have replaced the old refresh token, so the new one is kept even when another
  // server became active meanwhile. Only a server that was signed out drops it.
  if (!servers.includes(server)) throw Error('Session changed')
  server.refresh = t.refresh_token
  access.set(server, { token: t.access_token, expires: Date.now() + 1000 * t.expires_in })
  await save()
}
export async function authorized(path: string, options: RequestInit = {}) {
  const server = servers.find((s) => s.origin === origin)
  if (!origin || !server || !/^\/api\/(v1|collab)\//.test(path)) throw Error('Connection required')
  const session = generation
  let current = access.get(server)
  if (!current || current.expires < Date.now() + 60000) {
    let refreshing = pending.get(server)
    if (!refreshing) {
      refreshing = refresh(server).finally(() => pending.delete(server))
      pending.set(server, refreshing)
    }
    await refreshing
    current = access.get(server)
  }
  if (session !== generation || !current) throw Error('Session changed')
  const headers = new Headers(options.headers)
  headers.set('Authorization', 'Bearer ' + current.token)
  headers.set('X-DevDrive', '1')
  headers.delete('origin')
  headers.delete('cookie')
  return fetch(server.origin + path, { ...options, redirect: 'error', headers })
}
/** Makes a signed-in server (or none, with '') the active one. */
export async function use(target: string) {
  if (target && !servers.some((s) => s.origin === target)) throw Error('Not signed in to that server')
  if (target === origin) return
  origin = target
  generation++
  await save()
}
/** Renames a signed-in server. */
export async function renameServer(target: string, name: unknown) {
  const server = servers.find((s) => s.origin === target)
  if (!server) throw Error('Not signed in to that server')
  server.name = checkName(name, target)
  await save()
}
/**
 * Signs out of one server, the active one by default. Signing out of the active server leaves none
 * active; the caller chooses what comes next.
 */
export async function logout(target = origin) {
  const server = servers.find((s) => s.origin === target)
  if (server) {
    servers = servers.filter((s) => s !== server)
    access.delete(server)
    pending.delete(server)
  }
  if (target === origin) {
    generation++
    origin = ''
  }
  await save()
}
/**
 * Signs in to a server through the system browser and adds it under the given name, replacing an
 * earlier sign-in to the same server. The active server doesn't change.
 */
export async function login(input: string, name: unknown) {
  const url = new URL(input)
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
  )
    throw Error('Use HTTPS')
  checkName(name, url.origin)
  if (!safeStorage.isEncryptionAvailable()) throw Error('Unlock the system credential store')
  const attempt = ++attempts,
    state = randomBytes(32).toString('base64url'),
    verifier = randomBytes(48).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const result = await new Promise<{ code: string; redirect_uri: string }>((resolve, reject) => {
    let redirect_uri = ''
    const server = http((req, res) => {
      try {
        const response = new URL(req.url!, 'http://127.0.0.1')
        if (response.searchParams.get('iss') !== url.origin + '/api/auth') throw Error('Wrong issuer')
        if (response.searchParams.get('state') === state && response.searchParams.has('error')) {
          res.end('Authorization canceled.')
          reject(Error('Authorization canceled'))
          finish()
          return
        }
        const code = callback(response, state)
        res.end('Return to DevDrive.')
        resolve({ code, redirect_uri })
        finish()
      } catch {
        res.writeHead(400).end('Invalid authorization response')
      }
    })
    const timer = setTimeout(() => {
      finish()
      reject(Error('Sign-in timed out'))
    }, 180000)
    function finish() {
      clearTimeout(timer)
      server.close()
    }
    server.on('error', (e) => {
      finish()
      reject(e)
    })
    server.listen(0, '127.0.0.1', () => {
      redirect_uri = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/callback'
      const query = new URLSearchParams({
        response_type: 'code',
        client_id: 'desktop',
        scope: 'profile drive offline_access',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        redirect_uri,
        state,
        prompt: 'consent',
      })
      shell.openExternal(url.origin + '/api/auth/oauth2/authorize?' + query).catch((e) => {
        finish()
        reject(e)
      })
    })
  })
  const t = await token(url.origin, {
    grant_type: 'authorization_code',
    code_verifier: verifier,
    ...result,
  })
  if (attempt !== attempts) throw Error('Sign-in replaced')
  // Another server may have taken the name while the browser was open.
  const entry: Server = {
    origin: url.origin,
    refresh: t.refresh_token,
    name: checkName(name, url.origin),
  }
  const old = servers.find((s) => s.origin === url.origin)
  if (old) {
    access.delete(old)
    pending.delete(old)
  }
  servers = old ? servers.map((s) => (s === old ? entry : s)) : [...servers, entry]
  access.set(entry, { token: t.access_token, expires: Date.now() + 1000 * t.expires_in })
  await save()
  return url.origin
}
