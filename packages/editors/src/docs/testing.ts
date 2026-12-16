// Headless helpers for Docs tests: a real Tiptap editor on a detached element (jsdom).
import { Editor, type AnyExtension } from '@tiptap/react'
import { getSchema } from '@tiptap/react'
import type { RichNode } from '../model/richtext'
import { docExtensions } from './extensions'

export function makeEditor(content?: RichNode, extra: AnyExtension[] = []) {
  return new Editor({
    element: document.createElement('div'),
    extensions: docExtensions({ extra }),
    content: content ?? { type: 'doc', content: [{ type: 'paragraph' }] },
  })
}

let cached: ReturnType<typeof getSchema> | undefined
/** The Docs schema without an editor (pure ProseMirror tests). */
export function docSchema() {
  return (cached ??= getSchema(docExtensions()))
}

export const p = (text = '', id?: string, marks?: RichNode['marks']): RichNode => ({
  type: 'paragraph',
  attrs: id ? { id } : undefined,
  content: text ? [{ type: 'text', text, ...(marks ? { marks } : {}) }] : undefined,
})
export const h = (level: number, text: string, id?: string): RichNode => ({
  type: 'heading',
  attrs: { level, ...(id ? { id } : {}) },
  content: text ? [{ type: 'text', text }] : undefined,
})
export const doc = (...content: RichNode[]): RichNode => ({ type: 'doc', content })
