import { describe, expect, test } from 'vitest'
import { docSchema, parseDoc } from '../collab/text'
import { captureDocTarget } from './anchors'

const schema = docSchema()
const p = (id: string, text: string) => ({
  type: 'paragraph',
  attrs: { id },
  content: text ? [{ type: 'text', text }] : [],
})
const doc = (...blocks: object[]) => parseDoc(schema, { type: 'doc', content: blocks })

describe('captureDocTarget edges', () => {
  test('a selection ending between blocks ends at the previous block', () => {
    const d = doc(p('a', 'Hello'), p('b', 'World'))
    // Position 7 is between the two paragraphs (after "Hello" closes, before "World" opens).
    const t = captureDocTarget(d, 1, 7, 'tab')!
    expect(t.quote).toBe('Hello')
    expect(t.from).toEqual({ block: 'a', offset: 0 })
    expect(t.to).toEqual({ block: 'a', offset: 5 })
    expect(t.suffix).toBe('\nWorld')
  })

  test('a selection ending before any text has no target', () => {
    const d = doc(p('a', 'Hello'))
    expect(captureDocTarget(d, 0, 0, 'tab')).toBeNull()
  })

  test('reversed selections are normalised', () => {
    const d = doc(p('a', 'Hello'))
    expect(captureDocTarget(d, 6, 1, 'tab')!.quote).toBe('Hello')
  })
})
