// Save status wording. Every label states something true about where the person's work is:
// in flight, private on the server, only on this device, in a version everyone sees, or shared live.
import type { SaveState } from './types'

export type Tone = 'idle' | 'busy' | 'ok' | 'warn' | 'bad'

export type StatusView = {
  label: string
  tone: Tone
  /** Longer explanation for the tooltip and the status popover. */
  detail?: string
  /** Inline retry for recoverable errors. */
  retry?: () => void
  /** Text for the polite live region (only for transitions worth announcing). */
  announce?: string
}

export type StatusContext = {
  /** The file is in a live session. */
  live?: boolean
  /** Version others currently see. */
  head?: number
}

const others = (head?: number) =>
  head
    ? 'Others see version ' + head + ' until you save a version.'
    : 'Others don’t see your changes until you save a version.'

export function describeSave(s: SaveState, ctx: StatusContext = {}): StatusView {
  switch (s.kind) {
    case 'idle':
      return ctx.live
        ? {
            label: 'Live',
            tone: 'ok',
            detail: 'Changes are shared with everyone in this file as you type.',
          }
        : {
            label: ctx.head ? 'v' + ctx.head : '',
            tone: 'idle',
            detail: ctx.head ? 'Latest version ' + ctx.head : undefined,
          }
    case 'editing':
      return ctx.live
        ? { label: 'Sharing changes…', tone: 'busy' }
        : {
            label: 'Editing',
            tone: 'busy',
            detail: 'Your changes are kept on this device and saved as a private draft shortly.',
          }
    case 'saving-draft':
      return ctx.live
        ? { label: 'Sharing changes…', tone: 'busy' }
        : { label: 'Saving draft…', tone: 'busy', detail: others(ctx.head) }
    case 'draft-saved':
      return {
        label: 'Draft saved · only you',
        tone: 'ok',
        detail: 'Your draft is private. ' + others(ctx.head),
      }
    case 'offline':
      return {
        label: 'Offline · stored on this device',
        tone: 'warn',
        detail: 'Changes are kept in this browser and sent when you reconnect.',
        announce: 'Offline. Changes are stored on this device.',
      }
    case 'saving-version':
      return { label: 'Saving version…', tone: 'busy' }
    case 'version-saved':
      return {
        label: 'Version saved · v' + s.number,
        tone: 'ok',
        detail: 'Everyone with access now sees version ' + s.number + '.',
        announce: 'Version ' + s.number + ' saved.',
      }
    case 'shared':
      return { label: 'Changes shared', tone: 'ok', detail: 'Everyone in this file sees your changes.' }
    case 'error':
      return {
        label: 'Couldn’t save',
        tone: 'bad',
        detail: s.message,
        retry: s.retry,
        announce: 'Couldn’t save. ' + s.message,
      }
    case 'read-only':
      return { label: s.reason, tone: 'idle' }
  }
}
