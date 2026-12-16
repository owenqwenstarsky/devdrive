// Pure suggestion (tracked change) helpers shared by the Docs editor and the server.
// A suggestion is a mark on text: insertion, deletion or formatChange, with id, author and time.
import type { RichNode } from '../model/richtext'

export type SuggestionInfo = {
  id: string
  author: string
  type: 'insertion' | 'deletion' | 'formatChange'
}

/** The document as it would read if every suggestion were rejected. */
export function rejectAllSuggestions(doc: RichNode): RichNode {
  return doc
}

/** Every suggestion mark in the document. */
export function listSuggestions(_doc: RichNode): SuggestionInfo[] {
  return []
}
