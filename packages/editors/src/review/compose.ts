// A request from an editor command (Insert › Comment) to start a new comment on the current
// selection. The Threads panel may not be mounted yet when the request is made (the command opens
// it), so the request is held until a panel consumes it.
let pending = false
const listeners = new Set<() => void>()

/** Ask the Threads panel to open its composer for the current selection. */
export function requestComment() {
  pending = true
  for (const l of listeners) l()
}

/** Take the pending request, if any. */
export function takeCommentRequest() {
  const had = pending
  pending = false
  return had
}

/** Subscribe to comment requests; returns an unsubscribe function. */
export function onCommentRequest(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
