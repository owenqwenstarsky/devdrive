// @vitest-environment jsdom
// The page setup dialog: every control becomes a minimal `set` operation, invalid margins block
// Apply, read-only people see a disabled form, and section header/footer overrides edit the break.
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import { defaultPage } from '../model/defaults'
import type { Op } from '../model/ops'
import type { PageSetup } from '../model/v2'
import { PageSetupDialog, pageSetupIssues } from './PageSetup'
import { button, click, setValue } from './editor.test-utils'
import { render, type Rendered } from './page.test-utils'
import { doc, makeEditor, p } from './testing'

let r: Rendered | null = null
let e: Editor | null = null
afterEach(async () => {
  await r?.unmount()
  r = null
  e?.destroy()
  e = null
})

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const field = (label: string) =>
  [...dialog().querySelectorAll('label')]
    .find(
      (l) =>
        l.firstChild?.textContent?.trim() === label ||
        (l.firstChild?.nodeName === 'INPUT' && l.textContent?.trim() === label),
    )!
    .querySelector<HTMLInputElement & HTMLSelectElement>('input, select')!
const change = (el: HTMLInputElement | HTMLSelectElement, v: string) => act(async () => setValue(el, v))
const issues = () => [...dialog().querySelectorAll('.doc-issues li')].map((li) => li.textContent)

async function open(page: PageSetup, canEdit = true, content = doc(p('Text', 'a'))) {
  e ??= makeEditor(content)
  const apply = vi.fn<(ops: Op[], label: string) => void>()
  const onClose = vi.fn()
  r = await render(
    <PageSetupDialog editor={e} page={page} canEdit={canEdit} apply={apply} onClose={onClose} />,
  )
  return { apply, onClose }
}

describe('page setup dialog', () => {
  it('turns each changed control into one operation on Apply', async () => {
    const { apply, onClose } = await open(defaultPage('paged'))
    const radios = dialog().querySelectorAll<HTMLInputElement>('input[name="mode"]')
    // The current layout option has focus.
    expect(document.activeElement).toBe(radios[0])
    await click(radios[1])
    await change(field('Paper size'), 'a4')
    await change(field('Orientation'), 'landscape')
    await change(field('Columns'), '2')
    await change(field('Left'), '0.5')
    await change(field('Header'), 'Report')
    await change(field('Footer'), 'Page {page}')
    await change(field('Page numbers'), 'footer')
    await click(field('Different first page'))
    await click(field('Custom colour'))
    await change(dialog().querySelector<HTMLInputElement>('input[type="color"]')!, '#112233')
    await click(button(dialog(), 'Apply'))
    expect(apply).toHaveBeenCalledTimes(1)
    const [ops, label] = apply.mock.calls[0]
    expect(label).toBe('Page setup')
    expect(ops).toEqual([
      { t: 'set', p: ['page', 'mode'], v: 'pageless' },
      { t: 'set', p: ['page', 'size'], v: 'a4' },
      { t: 'set', p: ['page', 'orientation'], v: 'landscape' },
      { t: 'set', p: ['page', 'columns'], v: 2 },
      { t: 'set', p: ['page', 'header'], v: 'Report' },
      { t: 'set', p: ['page', 'footer'], v: 'Page {page}' },
      { t: 'set', p: ['page', 'pageNumbers'], v: 'footer' },
      { t: 'set', p: ['page', 'differentFirst'], v: true },
      { t: 'set', p: ['page', 'background'], v: '#112233' },
      { t: 'set', p: ['page', 'margins', 'left'], v: 36 },
    ])
    expect(onClose).toHaveBeenCalled()
  })

  it('applies nothing when nothing changed, and Cancel closes without applying', async () => {
    const { apply, onClose } = await open({ ...defaultPage('pageless'), background: '#fffdf5' })
    const radios = dialog().querySelectorAll<HTMLInputElement>('input[name="mode"]')
    expect(document.activeElement).toBe(radios[1])
    // Switching to paged and back is no change.
    await click(radios[0])
    await click(radios[1])
    // Turning the custom colour off removes it.
    await click(field('Custom colour'))
    expect(dialog().querySelector('input[type="color"]')).toBeNull()
    await click(field('Custom colour'))
    await click(button(dialog(), 'Apply'))
    expect(apply).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
    await click(button(dialog(), 'Cancel'))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('edits margins in centimetres, applies presets and resets to the defaults', async () => {
    const { apply } = await open({ ...defaultPage('paged'), size: 'a5', columns: 3 })
    await click(button(dialog(), 'Use centimeters'))
    expect(dialog().textContent).toContain('Margins (cm)')
    // 72 pt = 2.54 cm.
    expect(field('Top').value).toBe('2.54')
    await change(field('Top'), '2')
    await click(button(dialog(), 'Use inches'))
    expect(field('Top').value).toBe('0.79')
    await click(button(dialog(), 'Narrow'))
    expect(['Top', 'Right', 'Bottom', 'Left'].map((s) => field(s).value)).toEqual([
      '0.5',
      '0.5',
      '0.5',
      '0.5',
    ])
    await click(button(dialog(), 'Wide'))
    expect(['Top', 'Right', 'Bottom', 'Left'].map((s) => field(s).value)).toEqual(['1', '2', '1', '2'])
    await click(button(dialog(), 'Reset'))
    // Reset keeps the chosen layout and restores the default paper and margins.
    expect(field('Paper size').value).toBe('letter')
    expect(field('Columns').value).toBe('1')
    expect(field('Left').value).toBe('1')
    await click(button(dialog(), 'Normal'))
    await click(button(dialog(), 'Apply'))
    expect(apply.mock.calls[0][0]).toEqual([
      { t: 'set', p: ['page', 'size'], v: 'letter' },
      { t: 'set', p: ['page', 'columns'], v: 1 },
    ])
  })

  it('blocks Apply while margins are invalid and shows why', async () => {
    const { apply, onClose } = await open(defaultPage('paged'))
    await change(field('Top'), '')
    expect(field('Top').value).toBe('')
    expect(field('Top').getAttribute('aria-invalid')).toBe('true')
    expect(issues()).toEqual(['Margins must be between 0 and 4.17 in'])
    expect(button(dialog(), 'Apply')!.disabled).toBe(true)
    await change(field('Top'), '1')
    await change(field('Left'), '4')
    await change(field('Right'), '4')
    expect(issues()).toEqual(['Left and right margins leave less than 1 inch for text'])
    // Submitting the form anyway (Enter) does nothing.
    await act(async () => {
      dialog()
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(apply).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('reports long headers and short pages', () => {
    const page = defaultPage('paged')
    expect(pageSetupIssues({ ...page, header: 'x'.repeat(5001) })).toEqual([
      { field: 'header', message: 'Header and footer are limited to 5000 characters' },
    ])
    expect(
      pageSetupIssues({
        ...page,
        orientation: 'landscape',
        margins: { ...page.margins, top: 280, bottom: 280 },
      }),
    ).toEqual([{ field: 'top', message: 'Top and bottom margins leave less than 1 inch for text' }])
  })

  it('is read-only for people who cannot edit', async () => {
    const { apply } = await open(defaultPage('paged'), false)
    expect(dialog().textContent).toContain('Only people who can edit can change page setup.')
    expect(button(dialog(), 'Apply')!.disabled).toBe(true)
    expect(button(dialog(), 'Reset')!.disabled).toBe(true)
    expect(field('Paper size').disabled).toBe(true)
    await click(button(dialog(), 'Apply'))
    expect(apply).not.toHaveBeenCalled()
  })

  it('edits the header and footer of the section the caret is in', async () => {
    e = makeEditor(doc(p('Intro', 'a'), { type: 'sectionBreak', attrs: { id: 's1' } }, p('Body', 'b')))
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 10)))
    const { apply } = await open(defaultPage('paged'))
    const override = field('This section uses its own header and footer')
    expect(override.checked).toBe(false)
    expect(dialog().textContent).not.toContain('Section header')
    await click(override)
    await change(field('Section header'), 'Chapter 2')
    await change(field('Section footer'), 'End')
    await click(button(dialog(), 'Apply'))
    // Only the section changed: no page operations.
    expect(apply).not.toHaveBeenCalled()
    expect(e.state.doc.child(1).attrs).toMatchObject({ header: 'Chapter 2', footer: 'End' })
  })

  it('removes a section override and leaves an unchanged one alone', async () => {
    e = makeEditor(
      doc(
        p('Intro', 'a'),
        { type: 'sectionBreak', attrs: { id: 's1', header: 'H', footer: 'F' } },
        p('Body', 'b'),
      ),
    )
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 10)))
    await open(defaultPage('paged'))
    expect(field('This section uses its own header and footer').checked).toBe(true)
    expect(field('Section header').value).toBe('H')
    expect(field('Section footer').value).toBe('F')
    // Unchanged override: Apply leaves the document untouched.
    const before = e.state.doc
    await click(button(dialog(), 'Apply'))
    expect(e.state.doc).toBe(before)
    await r!.unmount()
    r = null

    await open(defaultPage('paged'))
    await click(field('This section uses its own header and footer'))
    await click(button(dialog(), 'Apply'))
    expect(e.state.doc.child(1).attrs).toMatchObject({ header: null, footer: null })
  })
})
