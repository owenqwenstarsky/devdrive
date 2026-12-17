// Client capabilities and read-only reasons. The server computes capabilities (Detail.caps); older
// servers only report the numeric level, so the fallback derives the same answers from Item.level
// and Item.comment without reinterpreting levels (1 view, 2 edit, 3 owner).
import type { Capabilities, Detail, FormatInfo, Item } from '../../../contracts/src/client'
import { LATEST_FORMAT } from '../model/flags'
import type { Requirement } from '../commands/registry'

export function capabilities(
  item: Pick<Item, 'level' | 'comment'>,
  detail?: Pick<Detail, 'caps'> | null,
): Capabilities {
  if (detail?.caps) return detail.caps
  const level = item.level
  const view = level >= 1
  const edit = level >= 2
  const comment = edit || (view && !!item.comment)
  return {
    level,
    view,
    comment,
    suggest: comment,
    edit,
    accept: edit,
    share: level >= 3,
    owner: level >= 3,
    copy: view,
    download: view,
    present: view,
  }
}

export type ReadOnlyCode =
  | 'view'
  | 'comment'
  | 'future'
  | 'invalid'
  | 'writer-outdated'
  | 'writes-paused'
  | 'offline'
  | 'revoked'
  | 'recovery'

export type Access = {
  readOnly: boolean
  code?: ReadOnlyCode
  /** Short label for the header ("View only"). */
  reason?: string
  /** One sentence explaining what the person can do. */
  detail?: string
  /**
   * Commenters on a document may type, but only as tracked suggestions: the editor forces suggestion
   * mode and the session accepts text changes. The server verifies the saved change is only their
   * own suggestions.
   */
  suggestOnly?: boolean
}

const texts: Record<ReadOnlyCode, [string, string]> = {
  view: ['View only', 'You can view, find and copy. Ask the owner for edit access.'],
  comment: ['Comment only', 'You can view and comment. Ask the owner for edit access.'],
  future: [
    'Opened read-only',
    'This file was saved by a newer version of DevDrive. Download it or update DevDrive to edit.',
  ],
  invalid: [
    'Can’t open for editing',
    'The saved content failed validation. Download the original to keep it.',
  ],
  'writer-outdated': ['Update needed', 'This server requires a newer DevDrive to edit this file type.'],
  'writes-paused': [
    'Editing paused',
    'Editing this file type is turned off on this server. You can still view it.',
  ],
  offline: ['Offline · read-only', 'Reconnect to edit. This file wasn’t available offline.'],
  revoked: ['Access changed', 'You can no longer edit this file. Unsaved work is kept on this device.'],
  recovery: ['Choose what to keep', 'Unsaved work was found. Decide what to keep before editing.'],
}

export function readOnly(code: ReadOnlyCode): Access {
  const [reason, detail] = texts[code]
  return { readOnly: true, code, reason, detail }
}

/** Decide whether this person may edit right now, and why not. */
export function access(input: {
  caps: Capabilities
  format?: FormatInfo | null
  opened?: 'ready' | 'future' | 'invalid'
  offline?: boolean
  revoked?: boolean
  recovering?: boolean
  /** File kind; documents let suggest-capable commenters propose changes. */
  kind?: string
}): Access {
  const { caps, format } = input
  if (input.opened === 'future') return readOnly('future')
  if (input.opened === 'invalid') return readOnly('invalid')
  if (input.revoked) return readOnly('revoked')
  if (!caps.edit && caps.suggest && input.kind === 'doc' && !input.offline && !input.recovering)
    return {
      ...readOnly('comment'),
      suggestOnly: true,
      reason: 'Suggesting',
      detail: 'Your changes are tracked as suggestions for an editor to accept.',
    }
  if (!caps.edit) return readOnly(caps.comment ? 'comment' : 'view')
  if (format && format.write > LATEST_FORMAT) return readOnly('writer-outdated')
  if (format && format.write < LATEST_FORMAT) return readOnly('writes-paused')
  if (format && format.head > LATEST_FORMAT) return readOnly('future')
  if (input.offline) return readOnly('offline')
  if (input.recovering) return readOnly('recovery')
  return { readOnly: false }
}

/** Capability check for the command registry. */
export function allows(caps: Capabilities, a: Access) {
  return (r: Requirement) => (r === 'view' ? caps.view : r === 'comment' ? caps.comment : !a.readOnly)
}
