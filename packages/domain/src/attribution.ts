// Which app made a change on someone's behalf. Agents (MCP clients) act as the person who connected
// them; their tool calls run inside actingVia(clientId), and every Change row written during the call
// records that client in `via`, so Activity can show "Alice via Claude Code". Changes made in the app
// itself run outside any context and record nothing extra. Requests that sign in with an API key do the
// same with "key:<id>" as the client.
import { AsyncLocalStorage } from 'node:async_hooks'

const KEY = Symbol.for('devdrive.attribution')
type Holder = { [KEY]?: AsyncLocalStorage<string> }
// One store per process, even if this module is loaded twice (Next.js bundles routes separately).
const store = ((globalThis as Holder)[KEY] ??= new AsyncLocalStorage<string>())

/** Runs `run` with changes attributed to the OAuth client `client`. */
export function actingVia<T>(client: string, run: () => T): T {
  return store.run(client, run)
}

/** The client the current change is made through, if any. */
export function via(): string | undefined {
  return store.getStore()
}

/** Change row data with the current client added when there is one. */
export function stamp<T extends object>(data: T): T & { via?: string } {
  const client = via()
  return client ? { ...data, via: client } : data
}
