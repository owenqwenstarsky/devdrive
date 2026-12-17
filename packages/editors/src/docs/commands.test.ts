// @vitest-environment jsdom
// Docs command registry entries run against a real headless editor with a fake command context.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/core'
import { AllSelection } from '@tiptap/pm/state'
import { docCommands, type DocCommandContext } from './commands'
import {
  cellPositions,
  img,
  marksOn,
  posOf,
  select,
  selectCells,
  selectNode,
  selectText,
  setup as baseSetup,
  table,
} from './commands.test-utils'
import { doc, h, p } from './testing'
import type { RichNode } from '../model/richtext'

const editors: Editor[] = []
function setup(content: RichNode, over: Partial<DocCommandContext> = {}) {
  const s = baseSetup(content, over)
  editors.push(s.editor)
  return s
}
afterEach(() => {
  while (editors.length) editors.pop()!.destroy()
})

const top = (e: Editor) => (e.getJSON() as RichNode).content!
const ins = (id: string) => ({ type: 'insertion', attrs: { id, user: 'u2', name: 'Bo', at: 1 } })

describe('history, paint and visibility', () => {
  it('routes undo and redo to the context and reports when there is nothing to do', () => {
    const canUndo = vi.fn(() => false)
    const { cmd, ctx } = setup(doc(p('x')), { canUndo, canRedo: () => true })
    expect(cmd('edit.undo').enabled!()).toBe('Nothing to undo')
    canUndo.mockReturnValue(true)
    expect(cmd('edit.undo').enabled!()).toBe(true)
    expect(cmd('edit.redo').enabled!()).toBe(true)
    cmd('edit.undo').run()
    cmd('edit.redo').run()
    expect(ctx.undo).toHaveBeenCalledTimes(1)
    expect(ctx.redo).toHaveBeenCalledTimes(1)
    const { cmd: c2 } = setup(doc(p('x')), { canRedo: () => false })
    expect(c2('edit.redo').enabled!()).toBe('Nothing to redo')
  })

  it('starts paint format and shows its checked state', () => {
    const { cmd, ctx } = setup(doc(p('x')), { painting: true })
    expect(cmd('format.paint').checked!()).toBe(true)
    cmd('format.paint').run()
    expect(ctx.startPaint).toHaveBeenCalled()
  })

  it('disables text commands for viewers', () => {
    const { cmd } = setup(doc(p('x')), { editable: false, canEdit: false, canAccept: false })
    for (const id of [
      'format.bold',
      'format.align.left',
      'format.style',
      'insert.link',
      'format.indent',
    ])
      expect(cmd(id).enabled!()).toBe('View only')
    expect(cmd('insert.table').enabled!()).toBe('View only')
    expect(cmd('table.fill').enabled!()).toBe('View only')
    expect(cmd('image.wrap').enabled!()).toBe('View only')
    expect(cmd('file.importMarkdown').enabled!()).toBe('View only')
    expect(cmd('tools.suggest').enabled!()).toBe('View only')
    expect(cmd('view.paged').enabled!()).toBe('Only editors can change page setup')
    expect(cmd('file.pageSetup').enabled!()).toBe('Only editors can change page setup')
    expect(cmd('insert.tab').enabled!()).toBe('Only editors can add tabs')
    expect(cmd('format.style.update').enabled!()).toBe('Only editors can change styles')
    expect(cmd('format.style.reset').enabled!()).toBe('Only editors can change styles')
    expect(cmd('tools.acceptAll').enabled!()).toBe('Only editors can accept suggestions')
    expect(cmd('tools.rejectAll').enabled!()).toBe('Only editors can reject suggestions')
  })

  it('hides edit-only commands for commenters who are forced to suggest', () => {
    const { cmd, list } = setup(doc(p('x')), { forced: true, canEdit: false, suggesting: true })
    expect(cmd('format.bulletList').hidden).toBe(true)
    expect(cmd('table.addRowAfter').hidden).toBe(true)
    expect(cmd('view.paged').hidden).toBe(true)
    // Text commands stay visible and only need comment access.
    expect(cmd('format.bold').hidden).toBeFalsy()
    expect(cmd('format.bold').requires).toBe('comment')
    expect(cmd('tools.suggest').enabled!()).toBe('You can only suggest changes to this document')
    expect(list.filter((c) => c.requires === 'edit').every((c) => c.hidden)).toBe(true)
  })
})

describe('paragraph styles', () => {
  it('applies a style through the select and the per-style commands', () => {
    const { editor: e, cmd } = setup(doc(p('Hello', 'a')))
    select(e, 2)
    expect(cmd('format.style').value!()).toBe('normal')
    expect(cmd('format.style').options!().map((o) => o.value)).toContain('h6')
    cmd('format.style').run('h2')
    expect(top(e)[0]).toMatchObject({ type: 'heading', attrs: { level: 2, id: 'a' } })
    expect(cmd('format.style.h2').checked!()).toBe(true)
    expect(cmd('format.style.normal').checked!()).toBe(false)
    cmd('format.style').run('bogus')
    cmd('format.style').run(undefined)
    expect(top(e)[0].type).toBe('heading')
    cmd('format.style.title').run()
    expect(top(e)[0].type).toBe('title')
    cmd('format.style.normal').run()
    expect(top(e)[0].type).toBe('paragraph')
  })

  it('has shortcuts for normal text and headings only', () => {
    const { cmd } = setup(doc(p('x')))
    expect(cmd('format.style.normal').shortcut).toBe('Alt+Mod+0')
    expect(cmd('format.style.h3').shortcut).toBe('Alt+Mod+3')
    expect(cmd('format.style.title').shortcut).toBeUndefined()
  })

  it('falls back to normal when the selection has no textblock', () => {
    const { editor: e, cmd } = setup(doc(img(), p('x')))
    selectNode(e, 0)
    expect(cmd('format.style').value!()).toBe('normal')
  })

  it('updates a style from the selection and labels it by the current style', () => {
    const {
      editor: e,
      cmd,
      ctx,
    } = setup(
      doc(
        {
          type: 'heading',
          attrs: { level: 1, textAlign: 'center' },
          content: [{ type: 'text', text: 'Big', marks: [{ type: 'italic' }] }],
        },
        p('body'),
      ),
    )
    select(e, 2)
    expect(cmd('format.style.update').label).toBe('Update “Heading 1” to match')
    expect(cmd('format.style.update').enabled!()).toBe(true)
    cmd('format.style.update').run()
    expect(ctx.apply).toHaveBeenCalledWith(
      [
        {
          t: 'set',
          p: ['styles', 'h1'],
          v: expect.objectContaining({ align: 'center', italic: true, bold: true, size: 20 }),
        },
      ],
      'Update Heading 1',
    )
  })

  it('refuses to update a style for mixed selections', () => {
    const { editor: e, cmd, ctx } = setup(doc(h(1, 'Head'), p('body')))
    select(e, 2, e.state.doc.content.size - 1)
    // The label is computed when the commands are built (the editor rebuilds them on selection changes).
    const update = docCommands(ctx).find((c) => c.id === 'format.style.update')!
    expect(update.label).toBe('Update “style” to match')
    expect(cmd('format.style.update').enabled!()).toBe('Place the cursor in one paragraph style')
    cmd('format.style.update').run()
    expect(ctx.apply).not.toHaveBeenCalled()
  })

  it('resets styles only when some are customised', () => {
    const { cmd, ctx } = setup(doc(p('x')))
    ctx.model.styles = {}
    expect(cmd('format.style.reset').enabled!()).toBe('Already default')
    ctx.model.styles = { normal: { size: 12 } }
    expect(cmd('format.style.reset').enabled!()).toBe(true)
    cmd('format.style.reset').run()
    const [ops, label] = vi.mocked(ctx.apply).mock.calls[0]
    expect(label).toBe('Reset styles')
    expect(ops).toHaveLength(9)
    expect(ops[0]).toEqual({ t: 'set', p: ['styles', 'normal'], v: undefined })
  })
})

describe('fonts and colors', () => {
  it('sets and clears the font family', () => {
    const { editor: e, cmd } = setup(doc(p('Hello')))
    selectText(e, 'Hello')
    expect(cmd('format.font').value!()).toBe('default')
    expect(cmd('format.font').options!()[0]).toEqual({ value: 'default', label: 'Default' })
    cmd('format.font').run('Georgia')
    expect(marksOn(e, 'Hello')[0].attrs.fontFamily).toBe('Georgia')
    expect(cmd('format.font').value!()).toBe('Georgia')
    cmd('format.font').run(undefined)
    expect(marksOn(e, 'Hello')[0].attrs.fontFamily).toBe('Georgia')
    cmd('format.font').run('default')
    expect(marksOn(e, 'Hello')).toEqual([])
  })

  it('reads the style default font when the style sets one', () => {
    const { editor: e, cmd, ctx } = setup(doc(p('Hello')))
    ctx.model.styles = { normal: { font: 'Arial' } }
    selectText(e, 'Hello')
    expect(cmd('format.font').value!()).toBe('Arial')
  })

  it('sets font sizes in half points and ignores invalid sizes', () => {
    const { editor: e, cmd } = setup(doc(p('Hello')))
    selectText(e, 'Hello')
    expect(cmd('format.fontSize').value!()).toBe('11')
    expect(cmd('format.fontSize').options!().length).toBeGreaterThan(5)
    cmd('format.fontSize').run('13.3')
    expect(marksOn(e, 'Hello')[0].attrs.fontSize).toBe('13.5pt')
    expect(cmd('format.fontSize').value!()).toBe('13.5')
    for (const bad of ['0', '401', 'abc']) cmd('format.fontSize').run(bad)
    expect(marksOn(e, 'Hello')[0].attrs.fontSize).toBe('13.5pt')
  })

  it('steps the font size up and down through the preset sizes', () => {
    const { editor: e, cmd } = setup(doc(p('Hello')))
    selectText(e, 'Hello')
    const size = () => marksOn(e, 'Hello')[0]?.attrs.fontSize
    cmd('format.fontSize.increase').run()
    expect(size()).toBe('12pt')
    cmd('format.fontSize.decrease').run()
    expect(size()).toBe('11pt')
    cmd('format.fontSize').run('96')
    cmd('format.fontSize.increase').run()
    expect(size()).toBe('108pt')
    cmd('format.fontSize').run('8')
    cmd('format.fontSize.decrease').run()
    expect(size()).toBe('7pt')
    // A mixed selection counts as the default size.
    const { editor: e2, cmd: c2 } = setup(
      doc(p('aa', 'a', [{ type: 'textStyle', attrs: { fontSize: '30pt' } }]), p('bb')),
    )
    editors.push(e2)
    select(e2, 1, e2.state.doc.content.size - 1)
    expect(c2('format.fontSize').value!()).toBe('')
    c2('format.fontSize.increase').run()
    expect(marksOn(e2, 'bb')[0].attrs.fontSize).toBe('12pt')
  })

  it('sets and clears the text color', () => {
    const { editor: e, cmd } = setup(doc(p('Hello')))
    selectText(e, 'Hello')
    expect(cmd('format.color').value!()).toBe('none')
    cmd('format.color').run('red')
    expect(marksOn(e, 'Hello')[0].attrs.color).toBe('#ff0000')
    expect(cmd('format.color').value!()).toBe('#ff0000')
    cmd('format.color').run('none')
    expect(marksOn(e, 'Hello')).toEqual([])
  })

  it('sets and clears the highlight', () => {
    const { editor: e, cmd } = setup(doc(p('Hello')))
    selectText(e, 'Hello')
    cmd('format.highlight').run('#ffff00')
    expect(marksOn(e, 'Hello')).toEqual([{ type: 'highlight', attrs: { color: '#ffff00' } }])
    expect(cmd('format.highlight').value!()).toBe('#ffff00')
    cmd('format.highlight').run('none')
    expect(marksOn(e, 'Hello')).toEqual([])
    expect(cmd('format.highlight').value!()).toBe('none')
  })
})

describe('marks', () => {
  it('toggles each inline mark and reports it as checked', () => {
    const cases = [
      ['format.bold', 'bold'],
      ['format.italic', 'italic'],
      ['format.underline', 'underline'],
      ['format.strike', 'strike'],
      ['format.subscript', 'subscript'],
      ['format.superscript', 'superscript'],
      ['format.code', 'code'],
    ] as const
    for (const [id, name] of cases) {
      const { editor: e, cmd } = setup(doc(p('Hello')))
      selectText(e, 'Hello')
      expect(cmd(id).checked!()).toBe(false)
      expect(cmd(id).enabled!()).toBe(true)
      cmd(id).run()
      expect(marksOn(e, 'Hello').map((m) => m.type)).toEqual([name])
      expect(cmd(id).checked!()).toBe(true)
    }
  })

  it('clears formatting', () => {
    const { editor: e, cmd } = setup(doc(p('Hello', 'a', [{ type: 'bold' }])))
    selectText(e, 'Hello')
    cmd('format.clear').run()
    expect(marksOn(e, 'Hello')).toEqual([])
  })
})

describe('alignment and spacing', () => {
  it('aligns paragraphs and reports the checked and mixed state', () => {
    const { editor: e, cmd } = setup(doc(p('one'), p('two')))
    selectText(e, 'one')
    expect(cmd('format.align.left').checked!()).toBe(true)
    cmd('format.align.center').run()
    expect(top(e)[0].attrs?.textAlign).toBe('center')
    expect(cmd('format.align.center').checked!()).toBe(true)
    select(e, 2, e.state.doc.content.size - 1)
    expect(cmd('format.align.center').checked!()).toBe('mixed')
    selectText(e, 'one')
    cmd('format.align.left').run()
    expect(top(e)[0].attrs?.textAlign).toBeNull()
    cmd('format.align.justify').run()
    cmd('format.align.right').run()
    expect(top(e)[0].attrs?.textAlign).toBe('right')
  })

  it('sets line spacing within range and shows mixed as empty', () => {
    const { editor: e, cmd } = setup(doc(p('one'), p('two')))
    selectText(e, 'one')
    expect(cmd('format.lineHeight').value!()).toBe('1.5')
    expect(cmd('format.lineHeight').options!().map((o) => o.label)).toEqual([
      'Single',
      '1.15',
      '1.5',
      'Double',
      '2.5',
      '3',
    ])
    cmd('format.lineHeight').run('2')
    expect(top(e)[0].attrs?.lineHeight).toBe(2)
    cmd('format.lineHeight').run('9')
    cmd('format.lineHeight').run('x')
    expect(top(e)[0].attrs?.lineHeight).toBe(2)
    select(e, 2, e.state.doc.content.size - 1)
    expect(cmd('format.lineHeight').value!()).toBe('')
  })

  it('toggles space before and after paragraphs', () => {
    const { editor: e, cmd } = setup(doc(p('one'), p('two')))
    selectText(e, 'one')
    expect(cmd('format.spaceBefore').checked!()).toBe(false)
    cmd('format.spaceBefore').run()
    expect(top(e)[0].attrs?.spaceBefore).toBe(12)
    expect(cmd('format.spaceBefore').checked!()).toBe(true)
    cmd('format.spaceBefore').run()
    expect(top(e)[0].attrs?.spaceBefore).toBe(0)
    // Normal text has space after by default; toggling removes it.
    expect(cmd('format.spaceAfter').checked!()).toBe(true)
    cmd('format.spaceAfter').run()
    expect(top(e)[0].attrs?.spaceAfter).toBe(0)
    select(e, 2, e.state.doc.content.size - 1)
    expect(cmd('format.spaceAfter').checked!()).toBe('mixed')
    cmd('format.spaceAfter').run()
    expect(top(e).map((n) => n.attrs?.spaceAfter)).toEqual([12, 12])
  })

  it('indents paragraphs and nests list items', () => {
    const { editor: e, cmd } = setup(doc(p('para')))
    selectText(e, 'para')
    cmd('format.indent').run()
    expect(top(e)[0].attrs?.indent).toBe(36)
    cmd('format.outdent').run()
    expect(top(e)[0].attrs?.indent).toBeNull()

    const list = (type: string, item: string): RichNode => ({
      type,
      content: ['one', 'two'].map((t) => ({
        type: item,
        ...(item === 'taskItem' ? { attrs: { checked: false } } : {}),
        content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }],
      })),
    })
    for (const [type, item] of [
      ['bulletList', 'listItem'],
      ['taskList', 'taskItem'],
    ]) {
      const { editor: le, cmd: lc } = setup(doc(list(type, item)))
      select(le, posOf(le, 'two') + 1)
      lc('format.indent').run()
      const outer = top(le)[0]
      expect(outer.content).toHaveLength(1)
      expect(outer.content![0].content![1].type).toBe(type)
      lc('format.outdent').run()
      expect(top(le)[0].content).toHaveLength(2)
    }
  })
})

describe('lists and blocks', () => {
  it('toggles bulleted, numbered and check lists', () => {
    for (const [id, type] of [
      ['format.bulletList', 'bulletList'],
      ['format.orderedList', 'orderedList'],
      ['format.taskList', 'taskList'],
    ]) {
      const { editor: e, cmd } = setup(doc(p('item')))
      select(e, 2)
      expect(cmd(id).checked!()).toBe(false)
      cmd(id).run()
      expect(top(e)[0].type).toBe(type)
      expect(cmd(id).checked!()).toBe(true)
    }
  })

  it('toggles quotes and code blocks', () => {
    const { editor: e, cmd } = setup(doc(p('text')))
    select(e, 2)
    cmd('format.blockquote').run()
    expect(top(e)[0].type).toBe('blockquote')
    expect(cmd('format.blockquote').checked!()).toBe(true)
    cmd('format.blockquote').run()
    cmd('format.codeBlock').run()
    expect(top(e)[0].type).toBe('codeBlock')
    expect(cmd('format.codeBlock').checked!()).toBe(true)
  })
})

describe('insert', () => {
  it('opens dialogs for links, images, references and markdown', () => {
    const { cmd, ctx } = setup(doc(p('x')))
    const opened: Record<string, unknown> = {
      'insert.link': { kind: 'link' },
      'insert.image': { kind: 'image', source: 'upload' },
      'insert.imageDrive': { kind: 'image', source: 'drive' },
      'insert.imageUrl': { kind: 'image', source: 'url' },
      'insert.bookmark': { kind: 'bookmark' },
      'insert.crossReference': { kind: 'crossReference' },
      'insert.citation': { kind: 'citation' },
      'file.pageSetup': { kind: 'pageSetup' },
      'file.printPreview': { kind: 'printPreview' },
      'file.importMarkdown': { kind: 'markdownImport' },
      'file.exportMarkdown': { kind: 'markdownExport' },
      'tools.wordCount': { kind: 'wordCount' },
      'tools.compare': { kind: 'compare' },
    }
    for (const [id, dialog] of Object.entries(opened)) {
      vi.mocked(ctx.open).mockClear()
      expect(cmd(id).enabled?.() ?? true).toBe(true)
      cmd(id).run()
      expect(ctx.open).toHaveBeenCalledWith(dialog)
    }
  })

  it('reports whether a link is under the caret', () => {
    const { editor: e, cmd } = setup(
      doc(p('site', 'a', [{ type: 'link', attrs: { href: 'https://example.com' } }])),
    )
    select(e, 2)
    expect(cmd('insert.link').checked!()).toBe(true)
  })

  it('asks for a text selection before commenting', () => {
    const { editor: e, cmd, ctx } = setup(doc(p(''), p('words')))
    select(e, 1)
    expect(cmd('insert.comment').enabled!()).toBe('Select text to comment on')
    select(e, posOf(e, 'words') + 1)
    expect(cmd('insert.comment').enabled!()).toBe(true)
    cmd('insert.comment').run()
    expect(ctx.insertComment).toHaveBeenCalled()
  })

  it('inserts tables by size, clamps the size and opens the dialog without one', () => {
    const { editor: e, cmd, ctx } = setup(doc(p('x')))
    select(e, 2)
    cmd('insert.table').run()
    expect(ctx.open).toHaveBeenCalledWith({ kind: 'table' })
    cmd('insert.table').run('99x0')
    const t = top(e).find((n) => n.type === 'table')!
    expect(t.content).toHaveLength(50)
    expect(t.content![0].content).toHaveLength(1)
    expect(t.content![0].content![0].type).toBe('tableHeader')
    // Inside a table: no nested tables.
    expect(cmd('insert.table').enabled!()).toBe('Tables can’t be nested')
  })

  it('inserts a table without a header row when it has one row', () => {
    const { editor: e, cmd } = setup(doc(p('x')))
    select(e, 2)
    expect(cmd('insert.table').enabled!()).toBe(true)
    cmd('insert.table').run('1x3')
    const t = top(e).find((n) => n.type === 'table')!
    expect(t.content![0].content!.map((c) => c.type)).toEqual(['tableCell', 'tableCell', 'tableCell'])
  })

  it('inserts lines, breaks, a table of contents, a bibliography and the date', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-04T12:00:00Z'))
    try {
      const { editor: e, cmd } = setup(doc(p('x')))
      const types = () => top(e).map((n) => n.type)
      select(e, 2)
      cmd('insert.hr').run()
      expect(types()).toContain('horizontalRule')
      cmd('insert.pageBreak').run()
      expect(types()).toContain('pageBreak')
      cmd('insert.sectionBreak.nextPage').run()
      cmd('insert.sectionBreak.continuous').run()
      expect(
        top(e)
          .filter((n) => n.type === 'sectionBreak')
          .map((n) => n.attrs?.kind),
      ).toEqual(['nextPage', 'continuous'])
      cmd('insert.toc').run()
      expect(top(e).find((n) => n.type === 'tableOfContents')?.attrs?.depth).toBe(3)
      cmd('insert.bibliography').run()
      expect(types()).toContain('bibliography')
      cmd('insert.date').run()
      const expected = new Date().toLocaleDateString(undefined, { dateStyle: 'long' })
      expect(e.state.doc.textContent).toContain(expected)
    } finally {
      vi.useRealTimers()
    }
  })

  it('inserts a footnote at the selection end and opens its dialog', () => {
    const { editor: e, cmd, ctx } = setup(doc(p('Hello')))
    selectText(e, 'Hello')
    const pos = e.state.selection.to
    cmd('insert.footnote').run()
    expect(ctx.open).toHaveBeenCalledWith({ kind: 'footnote', pos })
    const note = e.state.doc.nodeAt(pos)!
    expect(note.type.name).toBe('footnoteReference')
    expect(note.attrs.id).toMatch(/^f/)
  })

  it('adds document tabs up to the limit', () => {
    const { cmd, ctx } = setup(doc(p('x')))
    expect(cmd('insert.tab').enabled!()).toBe(true)
    cmd('insert.tab').run()
    expect(ctx.tabs.add).toHaveBeenCalled()
    ctx.model.tabs = Array.from({ length: 100 }, (_, i) => ({ id: 't' + i, title: 'T', doc: doc(p()) }))
    expect(cmd('insert.tab').enabled!()).toBe('Up to 100 tabs')
  })
})

describe('tables', () => {
  it('needs the caret in a table and runs table actions', () => {
    const { editor: e, cmd } = setup(
      doc(
        p('before'),
        table([
          ['a', 'b'],
          ['c', 'd'],
        ]),
      ),
    )
    select(e, 2)
    expect(cmd('table.addRowAfter').enabled!()).toBe('Place the cursor in a table')
    expect(cmd('table.fill').value!()).toBe('')
    expect(cmd('table.toggleHeaderRow').checked!()).toBe(false)
    select(e, posOf(e, 'a'))
    expect(cmd('table.addRowAfter').enabled!()).toBe(true)
    cmd('table.addRowAfter').run()
    cmd('table.addColumnAfter').run()
    const t = () => top(e)[1]
    expect(t().content).toHaveLength(3)
    expect(t().content![0].content).toHaveLength(3)
    // Merge needs a cell selection.
    expect(cmd('table.mergeCells').enabled!()).toBe('Not available for this selection')
    cmd('table.deleteColumn').run()
    cmd('table.deleteRow').run()
    expect(t().content).toHaveLength(2)
    expect(t().content![0].content).toHaveLength(2)
  })

  it('reports header rows and columns', () => {
    const { editor: e, cmd } = setup(
      doc(
        table(
          [
            ['a', 'b'],
            ['c', 'd'],
          ],
          true,
        ),
      ),
    )
    select(e, posOf(e, 'c'))
    expect(cmd('table.toggleHeaderRow').checked!()).toBe(true)
    expect(cmd('table.toggleHeaderColumn').checked!()).toBe(false)
    cmd('table.toggleHeaderRow').run()
    expect(cmd('table.toggleHeaderRow').checked!()).toBe(false)
    cmd('table.toggleHeaderColumn').run()
    expect(cmd('table.toggleHeaderColumn').checked!()).toBe(true)
    expect(cmd('table.addRowBefore').checked).toBeUndefined()
  })

  it('merges and splits cells, deletes the table', () => {
    const { editor: e, cmd } = setup(
      doc(
        table([
          ['a', 'b'],
          ['c', 'd'],
        ]),
        p('after'),
      ),
    )
    const pos = cellPositions(e)
    selectCells(e, pos[0], pos[1])
    expect(cmd('table.mergeCells').enabled!()).toBe(true)
    cmd('table.mergeCells').run()
    expect(top(e)[0].content![0].content![0].attrs?.colspan).toBe(2)
    select(e, posOf(e, 'a'))
    cmd('table.splitCell').run()
    expect(top(e)[0].content![0].content).toHaveLength(2)
    cmd('table.addColumnBefore').run()
    cmd('table.addRowBefore').run()
    cmd('table.deleteTable').run()
    expect(top(e).map((n) => n.type)).not.toContain('table')
  })

  it('sets the cell background and table borders', () => {
    const { editor: e, cmd } = setup(doc(table([['a', 'b']])))
    select(e, posOf(e, 'a'))
    expect(cmd('table.fill').value!()).toBe('none')
    cmd('table.fill').run('#abc')
    expect(cmd('table.fill').value!()).toBe('#aabbcc')
    cmd('table.fill').run('none')
    expect(cmd('table.fill').value!()).toBe('none')
    expect(cmd('table.borders').value!()).toBe('all')
    expect(cmd('table.borders').options!()).toHaveLength(4)
    cmd('table.borders').run('outer')
    expect(top(e)[0].attrs?.borders).toBe('outer')
    expect(cmd('table.borders').value!()).toBe('outer')
    cmd('table.borders').run('')
    expect(top(e)[0].attrs?.borders).toBe('outer')
    cmd('table.borders').run('all')
    expect(top(e)[0].attrs?.borders).toBeNull()
  })

  it('ignores the border command outside a table', () => {
    const { editor: e, cmd } = setup(doc(p('x')))
    select(e, 2)
    cmd('table.borders').run('none')
    expect(top(e)[0].type).toBe('paragraph')
    expect(cmd('table.borders').value!()).toBe('all')
  })
})

describe('images', () => {
  it('needs a selected image', () => {
    const { editor: e, cmd, ctx } = setup(doc(p('x'), img()))
    select(e, 2)
    expect(cmd('image.wrap').enabled!()).toBe('Select an image')
    expect(cmd('image.wrap').value!()).toBe('')
    expect(cmd('image.align').value!()).toBe('')
    expect(cmd('image.caption').checked!()).toBe(false)
    for (const id of ['image.wrap', 'image.align']) cmd(id).run('left')
    cmd('image.replace').run()
    cmd('image.resetSize').run()
    expect(ctx.open).not.toHaveBeenCalled()
    expect(top(e)[1].attrs).toMatchObject({ wrap: 'break', align: 'center' })
  })

  it('sets wrapping, alignment, size, alt text, caption and replacement', () => {
    const { editor: e, cmd, ctx } = setup(doc(p('x'), img({ width: 200, height: 100 })))
    const at = e.state.doc.child(0).nodeSize
    selectNode(e, at)
    expect(cmd('image.wrap').enabled!()).toBe(true)
    expect(cmd('image.wrap').value!()).toBe('break')
    expect(cmd('image.wrap').options!()).toHaveLength(3)
    cmd('image.wrap').run('left')
    cmd('image.wrap').run('')
    selectNode(e, at)
    expect(cmd('image.align').options!()).toHaveLength(3)
    cmd('image.align').run('right')
    cmd('image.align').run(undefined)
    selectNode(e, at)
    expect(top(e)[1].attrs).toMatchObject({ wrap: 'left', align: 'right' })
    cmd('image.resetSize').run()
    expect(top(e)[1].attrs).toMatchObject({ width: null, height: null })
    selectNode(e, at)
    cmd('image.alt').run()
    expect(ctx.open).toHaveBeenCalledWith({ kind: 'imageAlt' })
    cmd('image.replace').run()
    expect(ctx.open).toHaveBeenCalledWith({ kind: 'image', source: 'upload', replace: at })
    cmd('image.caption').run()
    expect(top(e)[1].type).toBe('figure')
    expect(cmd('image.caption').checked!()).toBe(true)
  })
})

describe('view, file and tools', () => {
  it('switches between pages and pageless through page operations', () => {
    const { cmd, ctx } = setup(doc(p('x')))
    ctx.model.page = { ...ctx.model.page, mode: 'paged' }
    expect(cmd('view.paged').checked!()).toBe(true)
    cmd('view.paged').run()
    expect(ctx.apply).toHaveBeenLastCalledWith(
      [{ t: 'set', p: ['page', 'mode'], v: 'pageless' }],
      'Switch to pageless',
    )
    ctx.model.page = { ...ctx.model.page, mode: 'pageless' }
    expect(cmd('view.paged').checked!()).toBe(false)
    cmd('view.paged').run()
    expect(ctx.apply).toHaveBeenLastCalledWith(
      [{ t: 'set', p: ['page', 'mode'], v: 'paged' }],
      'Switch to pages',
    )
  })

  it('toggles the ruler and opens panels', () => {
    const { cmd, ctx } = setup(doc(p('x')), { ruler: true })
    expect(cmd('view.ruler').checked!()).toBe(true)
    cmd('view.ruler').run()
    expect(ctx.setRuler).toHaveBeenCalledWith(false)
    cmd('view.outline').run()
    cmd('view.suggestions').run()
    expect(vi.mocked(ctx.openPanel).mock.calls).toEqual([['outline'], ['suggestions']])
    cmd('file.print').run()
    expect(ctx.print).toHaveBeenCalled()
  })

  it('toggles suggesting and decides all suggestions when there are some', () => {
    const { cmd, ctx } = setup(doc(p('plain')))
    expect(cmd('tools.suggest').enabled!()).toBe(true)
    expect(cmd('tools.suggest').checked!()).toBe(false)
    cmd('tools.suggest').run()
    expect(ctx.setSuggesting).toHaveBeenCalledWith(true)
    expect(cmd('tools.acceptAll').enabled!()).toBe('No suggestions')
    expect(cmd('tools.rejectAll').enabled!()).toBe('No suggestions')

    const s = setup(doc(p('added', 'a', [ins('s1')])), { suggesting: true })
    expect(s.cmd('tools.suggest').checked!()).toBe(true)
    s.cmd('tools.suggest').run()
    expect(s.ctx.setSuggesting).toHaveBeenCalledWith(false)
    expect(s.cmd('tools.acceptAll').enabled!()).toBe(true)
    expect(s.cmd('tools.rejectAll').enabled!()).toBe(true)
    s.cmd('tools.acceptAll').run()
    s.cmd('tools.rejectAll').run()
    expect(vi.mocked(s.ctx.decideAll).mock.calls).toEqual([['accept'], ['reject']])
  })
})

describe('edge cases', () => {
  it('falls back to the default size and spacing when a style leaves them unset', () => {
    const { editor: e, cmd, ctx } = setup(doc(p('Hello')))
    ctx.model.styles = { normal: { size: undefined, lineHeight: undefined } }
    selectText(e, 'Hello')
    expect(cmd('format.fontSize').value!()).toBe('11')
    expect(cmd('format.lineHeight').value!()).toBe('1.5')
    cmd('format.fontSize.increase').run()
    expect(marksOn(e, 'Hello')[0].attrs.fontSize).toBe('12pt')
  })

  it('shows a font size it cannot read as points unchanged', () => {
    const { editor: e, cmd } = setup(
      doc(p('Hello', 'a', [{ type: 'textStyle', attrs: { fontSize: 'large' } }])),
    )
    selectText(e, 'Hello')
    expect(cmd('format.fontSize').value!()).toBe('large')
  })

  it('reads code blocks with the normal style and skips no-op changes', () => {
    const { editor: e, cmd } = setup(
      doc({ type: 'codeBlock', content: [{ type: 'text', text: 'code' }] }, p('text')),
    )
    select(e, 2)
    // Code blocks follow the normal style's alignment.
    expect(cmd('format.align.left').checked!()).toBe(true)
    // Nothing to change: already left aligned, so no transaction (but still focuses the editor).
    const before = e.state.doc
    cmd('format.align.left').run()
    expect(e.state.doc).toBe(before)
  })

  it('aligns paragraphs inside containers such as quotes', () => {
    const { editor: e, cmd } = setup(doc({ type: 'blockquote', content: [p('quoted')] }))
    select(e, 0, e.state.doc.content.size)
    cmd('format.align.center').run()
    expect(top(e)[0].content![0].attrs?.textAlign).toBe('center')
  })

  it('does not update a style when the selection starts outside a textblock', () => {
    const { editor: e, cmd, ctx } = setup(doc(p('one'), p('two')))
    e.view.dispatch(e.state.tr.setSelection(new AllSelection(e.state.doc)))
    expect(cmd('format.style.update').enabled!()).toBe(true)
    cmd('format.style.update').run()
    expect(ctx.apply).not.toHaveBeenCalled()
  })

  it('enables page commands for editors', () => {
    const { cmd } = setup(doc(p('x')))
    expect(cmd('view.paged').enabled!()).toBe(true)
    expect(cmd('file.pageSetup').enabled!()).toBe(true)
  })
})
