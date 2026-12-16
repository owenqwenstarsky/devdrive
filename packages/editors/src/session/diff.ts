// Per-kind version comparison results, rendered by the shell's History panel.
import type { Location } from './types'

export type DiffChange = {
  kind: 'added' | 'removed' | 'changed' | 'moved'
  /** Where, in words: "Paragraph 3", "Budget!B4", "Slide 2 · Title". */
  label: string
  before?: string
  after?: string
  location?: Location
}
export type DiffResult = { summary: string; changes: DiffChange[] }
