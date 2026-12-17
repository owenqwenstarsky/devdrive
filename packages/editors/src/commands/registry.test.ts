import { describe, expect, test, vi } from 'vitest'
import { CommandRegistry, searchCommands, type Command } from './registry'

const c = (id: string, label: string, extra: Partial<Command> = {}): Command => ({
  id,
  label,
  scope: 'global',
  run: () => {},
  ...extra,
})

describe('command registry', () => {
  test('search finds commands by label, alias and menu, best matches first', () => {
    const list = [
      c('format.lineHeight', 'Line & paragraph spacing', {
        aliases: ['line spacing', 'leading'],
        menu: 'format',
      }),
      c('view.freeze', 'Freeze', { aliases: ['freeze rows', 'pin header'], menu: 'view' }),
      c('arrange.align', 'Align objects', { aliases: ['align left', 'align center'], menu: 'arrange' }),
      c('format.alignLeft', 'Align left', { menu: 'format' }),
      c('internal', 'Line hidden', { hidden: true }),
    ]
    expect(searchCommands(list, 'line spacing').map((x) => x.id)).toEqual(['format.lineHeight'])
    expect(searchCommands(list, 'freeze')[0].id).toBe('view.freeze')
    expect(searchCommands(list, 'align').map((x) => x.id)).toEqual(['format.alignLeft', 'arrange.align'])
    expect(searchCommands(list, 'line').map((x) => x.id)).toEqual(['format.lineHeight'])
    expect(searchCommands(list, '')).toHaveLength(4)
  })

  test('capabilities gate commands with a reason; viewers cannot run edit commands', async () => {
    const r = new CommandRegistry()
    const edit = vi.fn(),
      view = vi.fn()
    r.register([
      c('edit.x', 'Edit', { run: edit }),
      c('view.y', 'Find', { requires: 'view', run: view }),
    ])
    r.can = (need) => need === 'view'
    r.readOnlyReason = 'View only'
    expect(r.state(r.get('edit.x')!)).toBe('View only')
    expect(await r.run('edit.x')).toBe(false)
    expect(edit).not.toHaveBeenCalled()
    expect(await r.run('view.y')).toBe(true)
  })

  test('fallback commands yield to editor commands registered in any order', () => {
    const r = new CommandRegistry()
    const offEditor = r.register([c('edit.undo', 'Undo (editor)')])
    const offShell = r.register([c('edit.undo', 'Undo (shell)')], undefined, { fallback: true })
    expect(r.get('edit.undo')!.label).toBe('Undo (editor)')
    expect(r.all()).toHaveLength(1)
    offEditor()
    expect(r.get('edit.undo')!.label).toBe('Undo (shell)')
    offShell()
    expect(r.get('edit.undo')).toBeUndefined()
  })
})
