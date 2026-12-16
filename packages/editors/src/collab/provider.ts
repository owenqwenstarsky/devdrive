// Live session provider: connects to a file's room, sends local operations, replays remote ones.
import type { Op } from '../model/ops'
import type { NativeFile } from '../model/v2'
import type { EditorKind } from '../model/flags'
import type { LiveSession } from '../session/types'

export type ConnectOptions = {
  item: string
  kind: EditorKind
  /** Per-tab session/client ID. */
  client: string
  user: { id: string; handle: string }
  /** Model the room should start from when this client seeds it. */
  base: NativeFile
  head: number
  /** Called with remote operations (already sequenced by the server) to apply to the model. */
  onRemote: (ops: Op[]) => void
  /** Called whenever connection state, peers, pending count or conflicts change. */
  onState: (s: LiveSession) => void
  /** Called when the server announces a new generation (restore); the session must reload. */
  onReset: (file: NativeFile, seq: number) => void
}

export type LiveProvider = {
  /** Queue local operations for the room. */
  send: (ops: Op[]) => void
  /** Resolve once all pending operations are acknowledged (or reject when offline). */
  flush: () => Promise<number>
  close: () => void
}

export function connectLive(_options: ConnectOptions): LiveProvider {
  throw new Error('Live editing is not available yet')
}
