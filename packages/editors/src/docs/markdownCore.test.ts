// Runs in Node without a DOM, as on the server.
import { expect, test } from 'vitest'
import { blankDoc } from '../model/defaults'
import type { RichNode } from '../model/richtext'
import {
  blockIds,
  docToMarkdown,
  fileToMarkdown,
  markdownImportLosses,
  markdownToDoc,
  replacementLosses,
} from './markdownCore'

const p = (text: string, marks?: RichNode['marks']): RichNode => ({
  type: 'paragraph',
  content: [{ type: 'text', text, ...(marks && { marks }) }],
})
const doc = (...content: RichNode[]): RichNode => ({ type: 'doc', content })

test('documents serialize to Markdown without an editor', () => {
  expect(typeof document).toBe('undefined')
  const md = docToMarkdown(
    doc(
      { type: 'title', content: [{ type: 'text', text: 'Plan' }] },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Goals' }] },
      p('Ship it', [{ type: 'bold' }]),
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [p('one')] },
          { type: 'listItem', content: [p('two')] },
        ],
      },
      p('docs', [{ type: 'link', attrs: { href: 'https://example.com' } }]),
    ),
  )
  expect(md).toBe('# Plan\n\n## Goals\n\n**Ship it**\n\n- one\n- two\n\n[docs](https://example.com)')
})

test('pending suggestions are shown as if accepted', () => {
  const md = docToMarkdown(
    doc({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'keep ' },
        { type: 'text', text: 'old', marks: [{ type: 'deletion', attrs: { id: 's1' } }] },
        { type: 'text', text: 'new', marks: [{ type: 'insertion', attrs: { id: 's2' } }] },
      ],
    }),
  )
  expect(md).toBe('keep new')
})

test('a single-tab file is plain Markdown; several tabs are labeled', () => {
  const file = blankDoc()
  file.tabs[0].doc = doc(p('First'))
  expect(fileToMarkdown(file)).toBe('First')
  file.tabs.push({ id: 't2', title: 'Notes "B"', doc: doc(p('Second')) })
  const id = file.tabs[0].id
  expect(fileToMarkdown(file)).toBe(
    `<!-- tab ${JSON.stringify(file.tabs[0].title)} id=${id} -->\n\nFirst\n\n<!-- tab "Notes \\"B\\"" id=t2 -->\n\nSecond`,
  )
  expect(fileToMarkdown(file, 't2')).toBe('<!-- tab "Notes \\"B\\"" id=t2 -->\n\nSecond')
})

test('Markdown becomes a valid tab with a fresh id on every block', () => {
  const d = markdownToDoc('# Goals\r\n\r\n- one\n- two\n\n> quote', ['b0000000001'])!
  expect(d.content!.map((n) => n.type)).toEqual(['heading', 'bulletList', 'blockquote'])
  const ids = blockIds(d)
  // heading, list, two items and their paragraphs, quote and its paragraph
  expect(ids.length).toBe(8)
  expect(new Set(ids).size).toBe(8)
  expect(ids).not.toContain('b0000000001')
  expect(docToMarkdown(d)).toBe('# Goals\n\n- one\n- two\n\n> quote')
  // Parsing again gives new ids: defaults are never shared between documents.
  expect(blockIds(markdownToDoc('# Goals')!)[0]).not.toBe(ids[0])
})

test('loose inline content is wrapped in paragraphs, and empty text is one blank paragraph', () => {
  const d = markdownToDoc('![a](x.png)![b](y.png)\n\ntext')!
  expect(d.content!.map((n) => n.type)).toEqual(['paragraph', 'paragraph'])
  expect(docToMarkdown(d)).toBe('ab\n\ntext')
  expect(markdownToDoc('')!.content).toEqual([expect.objectContaining({ type: 'paragraph' })])
})

test('content deeper than a document may nest is refused', () => {
  expect(markdownToDoc('a'.repeat(10) + '\n\n' + '>'.repeat(200) + ' deep')).toBeNull()
})

test('the import and replacement notes are shared with the app', () => {
  expect(markdownImportLosses('---\na: 1\n---\nText')).toEqual([
    'Front matter at the top is kept as plain text',
  ])
  expect(replacementLosses(doc(p('x')), 2)).toEqual(['2 comments lose their place in the text'])
})
