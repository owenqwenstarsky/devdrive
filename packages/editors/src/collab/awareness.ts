// Presence: who else is in a live file, where they are, what they selected and whom they follow.
// Ephemeral: sent with POST, fanned out over the room stream, never persisted. Local updates are
// throttled (latest value wins) so dragging a selection does not flood the server.
import { hash53 } from '../model/ids'
import type { Location, Peer } from '../session/types'
import type { PresenceRequest } from './transport'

/** Collaborator colors with names, so a color is never the only cue (labels show name and color). */
export const collaboratorColors = [
  { name: 'Blue', value: '#5b9cff' },
  { name: 'Green', value: '#3fc58a' },
  { name: 'Purple', value: '#b18cff' },
  { name: 'Pink', value: '#ff6fae' },
  { name: 'Teal', value: '#2ec4c4' },
  { name: 'Yellow', value: '#e6b422' },
  { name: 'Red', value: '#ff6b6b' },
  { name: 'Lime', value: '#9bd34a' },
] as const

/** Stable color for a person (the same in every client and session). */
export function colorFor(user: string) {
  return collaboratorColors[hash53(user) % collaboratorColors.length]
}

export const colorName = (value: string) =>
  collaboratorColors.find((c) => c.value === value)?.name ?? 'Collaborator'

export type PresenceState = Pick<PresenceRequest, 'location' | 'selection' | 'following'>

type Clock = {
  now: () => number
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (t: unknown) => void
}
const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
}

/**
 * Local presence plus the peer list. `send` delivers presence to the room; failures are ignored
 * (presence is best effort and re-sent on reconnect).
 */
export class Awareness {
  private local: PresenceState = {}
  private peers = new Map<string, Peer>()
  private last = -Infinity
  private timer: unknown = null
  private listeners = new Set<() => void>()

  constructor(
    private readonly client: string,
    private readonly send: (p: PresenceRequest) => Promise<void>,
    private readonly options: { throttle?: number; clock?: Clock } = {},
  ) {}

  private get clock() {
    return this.options.clock ?? realClock
  }

  /** Merge into local presence and schedule a send (leading and trailing, at most one per interval). */
  set(p: Partial<PresenceState>) {
    this.local = { ...this.local, ...p }
    const wait = (this.options.throttle ?? 120) - (this.clock.now() - this.last)
    if (wait <= 0 && this.timer === null) return this.flush()
    if (this.timer === null) this.timer = this.clock.setTimeout(() => this.flush(), Math.max(0, wait))
  }

  /** Send the current presence now (also used after reconnecting). */
  flush() {
    if (this.timer !== null) this.clock.clearTimeout(this.timer)
    this.timer = null
    this.last = this.clock.now()
    this.send({ client: this.client, ...this.local }).catch(() => {})
  }

  get state() {
    return this.local
  }

  list(): Peer[] {
    return [...this.peers.values()].filter((p) => p.client !== this.client)
  }

  /** Replace the peer list (on hello). */
  reset(peers: Peer[]) {
    this.peers = new Map(peers.map((p) => [p.client, p]))
    this.emit()
  }

  upsert(peer: Peer) {
    this.peers.set(peer.client, peer)
    this.emit()
  }

  remove(client: string) {
    if (this.peers.delete(client)) this.emit()
  }

  onChange(fn: () => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  dispose() {
    if (this.timer !== null) this.clock.clearTimeout(this.timer)
    this.timer = null
    this.listeners.clear()
  }

  private emit() {
    for (const l of this.listeners) l()
  }
}

/** Where to go when following `client`: their location, or undefined when they left. */
export function followed(peers: readonly Peer[], client: string | undefined): Location | undefined {
  if (!client) return undefined
  return peers.find((p) => p.client === client)?.location
}

/** People who follow `client` (to show "N following you"). */
export const followers = (peers: readonly Peer[], client: string) =>
  peers.filter((p) => p.following === client)
