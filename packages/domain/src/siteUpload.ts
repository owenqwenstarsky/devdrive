// Pushing a build over HTTP: the request body is an archive. People push from the app with their
// session. Agents and terminals use a command from the `upload` operation, whose key is a signed note
// of who may push to which site until when. It opens nothing else, and what the person may do is
// checked again when it's used.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { User } from '@prisma/client'
import { db } from '../../database/src/client'
import type { SitePush, SiteUpload } from '../../contracts/src/client'
import { agentConnected, agentsEnabled } from '../../auth/src/agents'
import { keyActsAs, keyOfVia } from '../../auth/src/keys'
import { origin, throttle } from '../../auth/src/server'
import { pushTooLarge } from '../../sites/src/archive'
import { MESSAGE_MAX, PUSH_LIMIT } from '../../sites/src/rules'
import { actingVia, via } from './attribution'
import { check, Fault } from './policy'
import { pushArchive, type PushOptions } from './siteFiles'

/** How long an upload command works. */
export const UPLOAD_MINUTES = 30
/** Pushes a minute for each person, and pushes the server takes in at once. */
export const PUSH_RATE = 20
export const PUSHES_AT_ONCE = 4
/** Largest request body: the files plus an uncompressed tar's headers and padding. */
const BODY_LIMIT = PUSH_LIMIT * 1.2
const PREFIX = 'ddsite_'

const claims = z.object({
  site: z.string(),
  user: z.string(),
  /** The agent or API key the command was made for, if any, as changes record it. */
  client: z.string().optional(),
  publish: z.boolean(),
  message: z.string().max(MESSAGE_MAX),
  expires: z.number(),
})
function sign(text: string) {
  const secret = process.env.BETTER_AUTH_SECRET
  check(secret && secret.length >= 32, 'Configure auth secret', 503)
  // A key of its own, so these signatures mean nothing anywhere else the secret is used.
  const key = createHmac('sha256', secret).update('devdrive site upload v1').digest()
  return createHmac('sha256', key).update(text).digest('base64url')
}
/** Quotes a value for sh, bash and zsh. */
const quoted = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

export function uploadCommand(
  me: User,
  o: { id: string; folder: string; publish: boolean; message: string },
): SiteUpload {
  const expires = Date.now() + UPLOAD_MINUTES * 60000
  const client = via()
  const body = Buffer.from(
    JSON.stringify({
      site: o.id,
      user: me.id,
      ...(client && { client }),
      publish: o.publish,
      message: o.message,
      expires,
    } satisfies z.infer<typeof claims>),
  ).toString('base64url')
  const token = PREFIX + body + '.' + sign(body)
  const url = origin() + '/api/v1/site-upload'
  return {
    // COPYFILE_DISABLE keeps macOS tar from adding "._" files.
    command:
      `COPYFILE_DISABLE=1 tar -czf - -C ${quoted(o.folder)} . | ` +
      `curl -sS --fail-with-body -H 'Authorization: Bearer ${token}' ` +
      `-H 'Content-Type: application/gzip' --data-binary @- ${quoted(url)}`,
    url,
    token,
    expires: new Date(expires).toISOString(),
  }
}
function read(token: string) {
  const [body, signature = ''] = token.slice(PREFIX.length).split('.')
  const expected = Buffer.from(sign(body))
  const given = Buffer.from(signature)
  check(
    token.startsWith(PREFIX) && given.length === expected.length && timingSafeEqual(given, expected),
    'This upload key isn’t valid',
    401,
  )
  const c = claims.parse(JSON.parse(Buffer.from(body, 'base64url').toString()))
  check(c.expires > Date.now(), 'This upload command has expired. Get a new one.', 401)
  return c
}

/** POST /api/v1/site-upload: pushes the body to the site an upload key is for. */
export async function uploadSite(r: Request): Promise<SitePush> {
  const c = read(/^Bearer (\S+)$/.exec(r.headers.get('authorization') ?? '')?.[1] ?? '')
  const user = await db.user.findUnique({ where: { id: c.user } })
  check(user, 'This upload key isn’t valid', 401)
  const push = () => receive(user, c.site, r, { publish: c.publish, message: c.message })
  if (!c.client) return push()
  const key = keyOfVia(c.client)
  if (key) {
    check(
      await keyActsAs(key, c.user),
      'The API key this upload command was made with no longer works',
      401,
    )
    return actingVia(c.client, push)
  }
  // Disconnecting an agent, or turning agents off, also ends the commands it was given.
  check(
    (await agentsEnabled()) && (await agentConnected(c.user, c.client)),
    'The agent this upload command was made for is no longer connected',
    401,
  )
  return actingVia(c.client, push)
}

let active = 0
/** Pushes a request's body to a site. */
export async function receive(me: User, site: string, r: Request, o: PushOptions): Promise<SitePush> {
  throttle('site-push:' + me.id, PUSH_RATE)
  check(r.body, 'Send a .zip, .tar or .tar.gz file', 400, 'invalid')
  if (active >= PUSHES_AT_ONCE)
    throw new Fault('The server is busy with other uploads. Try again shortly.', 429)
  active++
  const reader = (r.body as ReadableStream<Uint8Array>).getReader()
  let size = 0
  const next = async () => {
    const { done, value } = await reader.read()
    if (done) return null
    size += value.length
    return value
  }
  async function* chunks() {
    for (let c = await next(); c; c = await next()) {
      if (size > BODY_LIMIT) throw pushTooLarge()
      yield c
    }
  }
  try {
    if (Number(r.headers.get('content-length')) > BODY_LIMIT) throw pushTooLarge()
    return await pushArchive(me, site, chunks(), o)
  } catch (e) {
    // Take in the rest of a refused upload: senders such as curl only read the answer after sending.
    while (size <= BODY_LIMIT && (await next().catch(() => null)));
    await reader.cancel().catch(() => {})
    throw e
  } finally {
    active--
  }
}
