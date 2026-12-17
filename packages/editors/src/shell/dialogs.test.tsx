// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Item } from '../../../contracts/src/client'
import type { AssetResult } from '../interop/assets'
import type { ConversionReport } from '../interop/report'
import { blankDoc } from '../model/defaults'
import type { Recovery, RecoveryCandidate } from '../session/recovery'
import { FindReplace } from './FindReplace'
import { ExportPreview, ImportPreview, ReportTable, download, lossy } from './ImportPreview'
import { AssetImage, InsertAsset } from './InsertAsset'
import { RecoveryDialog } from './Recovery'
import { TemplatePicker, TemplatesDialog, createFromTemplate, createWithBody } from './Templates'
import type { FindAdapter } from './slots'
import { cleanup, click, key, render, settle, submit, type } from './dom.test-utils'

const mocks = vi.hoisted(() => ({
  downloadBlob: vi.fn((_blob: Blob, _name: string) => true),
  importOffice: vi.fn(),
  exportOffice: vi.fn(),
  upload: vi.fn(),
  action: vi.fn(),
  resolveAsset: vi.fn(),
}))
vi.mock('../../../ui/src/platform', async (orig) => ({
  ...(await orig<object>()),
  downloadBlob: mocks.downloadBlob,
}))
vi.mock('../interop/office', () => ({
  importOffice: mocks.importOffice,
  exportOffice: mocks.exportOffice,
}))
vi.mock('../../../contracts/src/client', async (orig) => ({
  ...(await orig<object>()),
  upload: mocks.upload,
  action: mocks.action,
}))
vi.mock('../interop/assets', async (orig) => ({
  ...(await orig<object>()),
  resolveAsset: mocks.resolveAsset,
}))

const item = (over: Partial<Item> = {}): Item => ({
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'photo.png',
  parent: null,
  kind: 'file',
  owner: 'u1',
  level: 3,
  head: 2,
  size: 10,
  updated: '2026-12-01',
  trashed: null,
  star: false,
  tags: [],
  ...over,
})

beforeEach(() => {
  document.body.innerHTML = ''
  for (const m of Object.values(mocks)) m.mockReset()
  mocks.downloadBlob.mockReturnValue(true)
})
afterEach(cleanup)

/* ───────────── Find and replace ───────────── */

function fakeFind(over: Partial<FindAdapter> = {}) {
  let matches: string[] = []
  let at = -1
  const doc = ['apple', 'Apple', 'pineapple']
  const a = {
    search: vi.fn((q: string, o: { caseSensitive: boolean; wholeWord: boolean }) => {
      matches = doc.filter((w) =>
        o.wholeWord
          ? o.caseSensitive
            ? w === q
            : w.toLowerCase() === q.toLowerCase()
          : o.caseSensitive
            ? w.includes(q)
            : w.toLowerCase().includes(q.toLowerCase()),
      )
      at = matches.length ? 0 : -1
      return matches.length
    }),
    current: vi.fn(() => at),
    next: vi.fn(() => void (at = (at + 1) % matches.length)),
    previous: vi.fn(() => void (at = (at - 1 + matches.length) % matches.length)),
    replace: vi.fn((r: string) => {
      const i = doc.indexOf(matches[at])
      if (i >= 0) doc[i] = r
    }),
    replaceAll: vi.fn((r: string) => {
      for (const m of matches) doc[doc.indexOf(m)] = r
      return matches.length
    }),
    clear: vi.fn(),
    ...over,
  }
  return { a, doc }
}

describe('FindReplace', () => {
  test('searches with options, steps through matches and closes with Escape', async () => {
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()
    const { a } = fakeFind()
    const onClose = vi.fn()
    const v = await render(<FindReplace adapter={a} replace={false} canEdit onClose={onClose} />)
    const input = v.$<HTMLInputElement>('input[aria-label=Find]')!
    expect(document.activeElement).toBe(input)
    expect(a.clear).toHaveBeenCalled() // empty query clears highlights
    expect(v.$('output')!.textContent).toBe('')
    expect(v.$<HTMLButtonElement>('[aria-label="Next match"]')!.disabled).toBe(true)
    await key(input, 'Enter') // nothing to step through
    expect(a.next).not.toHaveBeenCalled()
    await type(input, 'apple')
    expect(v.$('output')!.textContent).toBe('1 of 3')
    await key(input, 'Enter')
    expect(v.$('output')!.textContent).toBe('2 of 3')
    await key(input, 'Enter', { shiftKey: true })
    expect(v.$('output')!.textContent).toBe('1 of 3')
    await click(v.$('[aria-label="Previous match"]')!)
    expect(v.$('output')!.textContent).toBe('3 of 3')
    await click(v.$('[aria-label="Next match"]')!)
    expect(v.$('output')!.textContent).toBe('1 of 3')
    await click(v.$('[aria-label="Match case"]')!)
    expect(v.$('[aria-label="Match case"]')!.getAttribute('aria-pressed')).toBe('true')
    expect(v.$('output')!.textContent).toBe('1 of 2')
    await click(v.$('[aria-label="Whole words"]')!)
    expect(a.search).toHaveBeenLastCalledWith('apple', { caseSensitive: true, wholeWord: true })
    expect(v.$('output')!.textContent).toBe('1 of 1')
    await type(input, 'kiwi')
    expect(v.$('output')!.textContent).toBe('No results')
    await key(input, 'x')
    // Replace is hidden until asked for.
    expect(v.$('input[aria-label="Replace with"]')).toBeNull()
    vi.mocked(a.clear).mockClear()
    await key(input, 'Escape')
    expect(a.clear).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
    expect(document.activeElement).toBe(opener)
  })

  test('replace and replace all re-run the search; the toggle shows the replace row', async () => {
    const { a, doc } = fakeFind()
    const v = await render(<FindReplace adapter={a} replace canEdit onClose={() => {}} />)
    const input = v.$<HTMLInputElement>('input[aria-label=Find]')!
    const toggle = v.$('button[aria-label=Replace]')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await type(input, 'Apple')
    await click(v.$('[aria-label="Match case"]')!)
    expect(v.$('output')!.textContent).toBe('1 of 1')
    const field = v.$<HTMLInputElement>('input[aria-label="Replace with"]')!
    await type(field, 'Pear')
    await key(field, 'x')
    await key(field, 'Enter')
    expect(doc).toEqual(['apple', 'Pear', 'pineapple'])
    expect(v.$('output')!.textContent).toBe('No results')
    await click(v.$('[aria-label="Match case"]')!)
    await type(input, 'apple')
    await click(v.button('Replace', '.ed-find-row + .ed-find-row button'))
    expect(doc).toEqual(['Pear', 'Pear', 'pineapple'])
    await click(v.button('Replace all'))
    expect(doc).toEqual(['Pear', 'Pear', 'Pear'])
    expect(v.$('output')!.textContent).toBe('No results')
    await click(toggle)
    expect(v.$('input[aria-label="Replace with"]')).toBeNull()
    await click(v.$('[aria-label="Close find"]')!)
  })

  test('view-only people get no replace; a missing adapter says find is unavailable', async () => {
    const { a } = fakeFind({ replaceAll: undefined })
    const ro = await render(<FindReplace adapter={a} replace canEdit={false} onClose={() => {}} />)
    expect(ro.$('button[aria-label=Replace]')).toBeNull()
    expect(ro.$('input[aria-label="Replace with"]')).toBeNull()
    await ro.unmount()
    const noAll = await render(<FindReplace adapter={a} replace canEdit onClose={() => {}} />)
    expect(noAll.$$('button').some((b) => b.textContent === 'Replace all')).toBe(false)
    await noAll.unmount()
    const onClose = vi.fn()
    const none = await render(<FindReplace adapter={null} replace canEdit onClose={onClose} />)
    await type(none.$<HTMLInputElement>('input')!, 'x')
    expect(none.$('output')!.textContent).toBe('Find isn’t available here')
    await key(none.$('input')!, 'Enter')
    await click(none.$('[aria-label="Close find"]')!)
    expect(onClose).toHaveBeenCalled()
  })
})

/* ───────────── Recovery ───────────── */

const candidate = (over: Partial<RecoveryCandidate> = {}): RecoveryCandidate => ({
  id: 'c1',
  source: 'device',
  session: 's1',
  device: 'Laptop',
  base: 1,
  format: 2,
  updated: Date.UTC(2026, 11, 1),
  body: '{"v":1}',
  preview: 'Draft text',
  behind: false,
  valid: true,
  issues: [],
  ...over,
})

describe('RecoveryDialog', () => {
  test('resume, copy, keep and confirmed discard call back with the candidate', async () => {
    let finish!: () => void
    const onChoose = vi.fn(
      (choice: string) =>
        new Promise<void>((resolve) => {
          finish = resolve
          if (choice !== 'resume') resolve()
        }),
    )
    const onDownload = vi.fn()
    const recovery: Recovery = {
      head: { head: 3, preview: 'Current text', updated: Date.UTC(2026, 11, 2), empty: false },
      candidates: [
        candidate(),
        candidate({ id: 'c2', source: 'server', behind: true, base: 2, format: null, updated: 0 }),
        candidate({ id: 'c3', source: 'both', valid: false, issues: ['Broken JSON'] }),
      ],
      redundant: { journal: [], server: [] },
    }
    const v = await render(
      <RecoveryDialog
        recovery={recovery}
        name="Budget"
        otherTabs={1}
        onChoose={onChoose}
        onDownload={onDownload}
      />,
    )
    expect(v.container.textContent).toContain('also open in another tab')
    expect(v.$('.current small')!.textContent).toMatch(/^Version 3 · /)
    const cards = v.$$('section[aria-label^="Unsaved work"]')
    expect(cards).toHaveLength(3)
    expect(cards[0].querySelector('h3')!.textContent).toContain('Unsaved work')
    expect(cards[1].querySelector('h3')!.textContent).toContain('Server draft')
    expect(cards[1].textContent).toContain('Someone saved newer versions since')
    expect(cards[1].querySelector('.primary')!.textContent).toBe('Save as copy')
    expect(cards[0].querySelector('small')!.textContent).toContain('· format 2')
    expect(cards[2].querySelector('[role=note]')!.textContent).toContain('Broken JSON')
    expect(cards[2].textContent).not.toContain('Resume')
    await click(cards[2].querySelector('button.flat')!) // Download
    expect(onDownload).toHaveBeenCalledWith('{"v":1}')
    // Discard needs confirmation; Cancel backs out.
    await click(v.button('Discard…', 'section[aria-label="Unsaved work 3"] button'))
    expect(v.$('[aria-label="Confirm discard"]')).not.toBeNull()
    await click(v.button('Cancel', '[aria-label="Confirm discard"] button'))
    expect(v.$('[aria-label="Confirm discard"]')).toBeNull()
    await click(v.button('Discard…', 'section[aria-label="Unsaved work 3"] button'))
    await click(v.button('Discard', '[aria-label="Confirm discard"] button'))
    expect(onChoose).toHaveBeenLastCalledWith('discard', 'c3')
    await click(v.button('Save as copy', 'section[aria-label="Unsaved work 2"] button'))
    expect(onChoose).toHaveBeenLastCalledWith('copy', 'c2')
    // Resume shows progress and disables the other choices until it finishes.
    await click(v.button('Resume', 'section[aria-label="Unsaved work 1"] button'))
    expect(onChoose).toHaveBeenLastCalledWith('resume', 'c1')
    expect(v.button('Opening…').disabled).toBe(true)
    expect(v.button('Keep current version').disabled).toBe(true)
    finish()
    await settle()
    expect(v.button('Keep current version').disabled).toBe(false)
    await click(v.button('Keep current version'))
    expect(onChoose).toHaveBeenLastCalledWith('keep', undefined)
    await key(v.$('[role=dialog]')!, 'Escape')
    expect(onChoose).toHaveBeenLastCalledWith('keep', undefined)
  })

  test('an empty head and a head without a time', async () => {
    const v = await render(
      <RecoveryDialog
        recovery={{
          head: { head: 0, preview: '', empty: true },
          candidates: [],
          redundant: { journal: [], server: [] },
        }}
        name="x"
        otherTabs={0}
        onChoose={() => {}}
        onDownload={() => {}}
      />,
    )
    expect(v.$('.current small')!.textContent).toBe('Empty file')
    expect(v.container.textContent).not.toContain('another tab')
    const w = await render(
      <RecoveryDialog
        recovery={{
          head: { head: 4, preview: '', empty: false },
          candidates: [],
          redundant: { journal: [], server: [] },
        }}
        name="x"
        otherTabs={0}
        onChoose={() => {}}
        onDownload={() => {}}
      />,
    )
    expect(w.$('.current small')!.textContent).toBe('Version 4')
  })
})

/* ───────────── Import and export ───────────── */

const report = (items: ConversionReport['items']): ConversionReport => ({ items })
const doc = blankDoc()

describe('ReportTable and download', () => {
  test('summarizes by status and lists notes', async () => {
    const r = report([
      { feature: 'Tables', status: 'editable', count: 2 },
      { feature: 'Charts', status: 'unsupported', count: 1, note: 'Kept in the original' },
      { feature: 'Fonts', status: 'approximated', count: 3 },
      { feature: 'Macros', status: 'preserved', count: 1 },
    ])
    expect(lossy(r)).toBe(true)
    expect(lossy(report([{ feature: 'Tables', status: 'editable', count: 1 }]))).toBe(false)
    const v = await render(<ReportTable report={r} />)
    expect(v.$$('.ed-report-summary span').map((s) => s.textContent)).toEqual([
      'Not converted: 1',
      'Approximated: 3',
      'Kept, not editable: 1',
      'Editable: 2',
    ])
    expect(v.$('tbody small')!.textContent).toBe('Kept in the original')
    const empty = await render(<ReportTable report={report([])} />)
    expect(empty.container.textContent).toContain('converts as-is')
  })

  test('download wraps text and bytes in a typed blob', async () => {
    download('{"a":1}', 'a.json', 'application/json')
    download(new Uint8Array([1, 2]), 'b.bin')
    const [[textBlob, n1], [binBlob, n2]] = mocks.downloadBlob.mock.calls
    expect([n1, textBlob.type, await textBlob.text()]).toEqual(['a.json', 'application/json', '{"a":1}'])
    expect([n2, binBlob.type, binBlob.size]).toEqual(['b.bin', 'application/octet-stream', 2])
  })
})

function pickFile(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  input.dispatchEvent(new Event('change', { bubbles: true }))
}
const docx = () => new File([new Uint8Array([80, 75])], 'Plan.docx')

describe('ImportPreview', () => {
  const converted = (kind = 'doc', items: ConversionReport['items'] = []) => ({
    kind,
    file: doc,
    report: report(items),
  })

  test('creates a native copy after previewing the conversion', async () => {
    mocks.importOffice.mockResolvedValue(
      converted('doc', [{ feature: 'Charts', status: 'unsupported', count: 1 }]),
    )
    mocks.action.mockImplementation(async (op: string, data: { name?: string }) =>
      op === 'create' ? item({ id: 'new', name: data.name!, kind: 'doc', head: 0 }) : { head: 1 },
    )
    const onCreated = vi.fn()
    const v = await render(
      <ImportPreview parent="p1" account="u1" onCreated={onCreated} onClose={() => {}} />,
    )
    const input = v.$<HTMLInputElement>('input[type=file]')!
    await settle()
    pickFile(input, docx())
    await settle()
    expect(mocks.importOffice).toHaveBeenCalledWith('Plan.docx', expect.any(Uint8Array))
    expect(v.container.textContent).toContain('converts to a DevDrive document')
    expect(v.container.textContent).toContain('Some features change')
    // No current file: no replace option.
    expect(v.$$('button').some((b) => b.textContent?.startsWith('Replace'))).toBe(false)
    await click(v.button('Create native copy'))
    expect(mocks.action).toHaveBeenCalledWith('create', { name: 'Plan', kind: 'doc', parent: 'p1' })
    expect(mocks.action).toHaveBeenCalledWith('save', expect.objectContaining({ id: 'new', base: 0 }))
    expect(onCreated).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'new', head: 1 }),
      'Created “Plan”.',
    )
  })

  test('shows create and upload failures and lets people retry', async () => {
    mocks.importOffice.mockResolvedValue(converted('sheet'))
    mocks.action.mockRejectedValueOnce(new Error('Quota exceeded'))
    mocks.upload.mockRejectedValueOnce(new Error('Upload failed')).mockResolvedValueOnce(undefined)
    const onCreated = vi.fn()
    const onClose = vi.fn()
    const v = await render(
      <ImportPreview parent={null} account="u1" onCreated={onCreated} onClose={onClose} />,
    )
    pickFile(v.$<HTMLInputElement>('input[type=file]')!, new File(['x'], 'Numbers.xlsx'))
    await settle()
    expect(v.container.textContent).toContain('converts to a DevDrive spreadsheet.')
    expect(v.container.textContent).not.toContain('Some features change')
    await click(v.button('Create native copy'))
    expect(v.$('[role=alert]')!.textContent).toBe('Quota exceeded')
    await click(v.button('Keep original only'))
    expect(v.$('[role=alert]')!.textContent).toBe('Upload failed')
    await click(v.button('Keep original only'))
    expect(mocks.upload).toHaveBeenLastCalledWith(
      expect.any(File),
      null,
      expect.any(Function),
      undefined,
      'u1',
    )
    ;(mocks.upload.mock.calls[0][2] as (n: number) => void)(50)
    expect(onClose).toHaveBeenCalled()
    expect(onCreated).toHaveBeenCalledWith(null, 'Uploaded the original “Numbers.xlsx”.')
  })

  test('replacing the open file needs the same kind, edit access and confirmation', async () => {
    mocks.importOffice.mockResolvedValue(converted('slides'))
    const onReplace = vi.fn()
    const v = await render(
      <ImportPreview
        parent={null}
        account="u1"
        current={{ kind: 'slides', canReplace: true }}
        onReplace={onReplace}
        onCreated={() => {}}
        onClose={() => {}}
      />,
    )
    pickFile(v.$<HTMLInputElement>('input[type=file]')!, new File(['x'], '.pptx'))
    await settle()
    expect(v.container.textContent).toContain('converts to a DevDrive presentation')
    await click(v.button('Replace this file’s content…'))
    await click(v.button('Cancel', '[aria-label="Confirm replace"] button'))
    expect(v.$('[aria-label="Confirm replace"]')).toBeNull()
    await click(v.button('Replace this file’s content…'))
    await click(v.button('Replace content'))
    expect(onReplace).toHaveBeenCalledWith(doc)

    const ro = await render(
      <ImportPreview
        parent={null}
        account="u1"
        current={{ kind: 'slides', canReplace: false }}
        onCreated={() => {}}
        onClose={() => {}}
      />,
    )
    pickFile(ro.$<HTMLInputElement>('input[type=file]')!, new File(['x'], 'Deck.pptx'))
    await settle()
    expect(ro.$$('button').some((b) => b.textContent?.startsWith('Replace this'))).toBe(false)
    // Without onReplace the confirm button does nothing harmful.
    const noHandler = await render(
      <ImportPreview
        parent={null}
        account="u1"
        current={{ kind: 'slides', canReplace: true }}
        onCreated={() => {}}
        onClose={() => {}}
      />,
    )
    pickFile(noHandler.$<HTMLInputElement>('input[type=file]')!, new File(['x'], 'Deck.pptx'))
    await settle()
    await click(noHandler.button('Replace this file’s content…'))
    await click(noHandler.button('Replace content'))
  })

  test('conversion errors return to the picker; cancel ignores a late result', async () => {
    mocks.importOffice.mockRejectedValueOnce(new Error('Not an Office file'))
    const v = await render(
      <ImportPreview parent={null} account="u1" onCreated={() => {}} onClose={() => {}} />,
    )
    pickFile(v.$<HTMLInputElement>('input[type=file]')!, docx())
    await settle()
    expect(v.$('[role=alert]')!.textContent).toBe('Not an Office file')
    mocks.importOffice.mockRejectedValueOnce(new Error(''))
    pickFile(v.$<HTMLInputElement>('input[type=file]')!, docx())
    await settle()
    expect(v.$('[role=alert]')!.textContent).toBe('This file couldn’t be converted.')
    // An empty selection does nothing.
    const input = v.$<HTMLInputElement>('input[type=file]')!
    Object.defineProperty(input, 'files', { configurable: true, value: [] })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    // Cancel while converting: the late result (or error) is ignored.
    let finish!: (r: unknown) => void
    let fail!: (e: Error) => void
    mocks.importOffice.mockReturnValueOnce(new Promise((r) => (finish = r)))
    pickFile(v.$<HTMLInputElement>('input[type=file]')!, docx())
    await settle()
    expect(v.$('[role=status]')!.textContent).toContain('Checking what converts')
    await click(v.button('Cancel'))
    finish(converted())
    await settle()
    expect(v.$('input[type=file]')).not.toBeNull()
    expect(v.container.textContent).not.toContain('converts to a DevDrive')
    mocks.importOffice.mockReturnValueOnce(new Promise((_r, j) => (fail = j)))
    pickFile(v.$<HTMLInputElement>('input[type=file]')!, docx())
    await settle()
    await v.unmount() // closing the dialog also drops the pending conversion
    fail(new Error('late'))
    await settle()
  })
})

describe('ExportPreview', () => {
  test('lossless exports download directly and close', async () => {
    mocks.exportOffice.mockResolvedValue({
      bytes: new Uint8Array([1]),
      filename: 'Plan.docx',
      report: report([{ feature: 'Text', status: 'editable', count: 1 }]),
    })
    const onClose = vi.fn()
    const v = await render(<ExportPreview file={doc} name="Plan" onClose={onClose} />)
    expect(v.$('[role=status]')!.textContent).toContain('Preparing the file')
    await settle()
    expect(mocks.exportOffice).toHaveBeenCalledWith(doc, 'Plan')
    expect(mocks.downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'Plan.docx')
    expect(onClose).toHaveBeenCalled()
  })

  test('lossy exports preview the report first', async () => {
    mocks.exportOffice.mockResolvedValue({
      bytes: new Uint8Array([1]),
      filename: 'Plan.docx',
      report: report([{ feature: 'Comments', status: 'unsupported', count: 2 }]),
    })
    const onClose = vi.fn()
    const v = await render(<ExportPreview file={doc} name="Plan" onClose={onClose} />)
    await settle()
    expect(v.container.textContent).toContain('Some features change in Plan.docx')
    expect(mocks.downloadBlob).not.toHaveBeenCalled()
    await click(v.button('Cancel'))
    expect(onClose).toHaveBeenCalledTimes(1)
    await click(v.button('Download anyway'))
    expect(mocks.downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'Plan.docx')
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  test('errors show a message; a closed dialog ignores late results', async () => {
    mocks.exportOffice.mockRejectedValueOnce(new Error('Too big'))
    const v = await render(<ExportPreview file={doc} name="Plan" onClose={() => {}} />)
    await settle()
    expect(v.$('[role=alert]')!.textContent).toBe('Too big')
    mocks.exportOffice.mockRejectedValueOnce(new Error(''))
    const w = await render(<ExportPreview file={doc} name="Plan" onClose={() => {}} />)
    await settle()
    expect(w.$('[role=alert]')!.textContent).toBe('Export failed')
    let finish!: (r: unknown) => void
    mocks.exportOffice.mockReturnValueOnce(new Promise((r) => (finish = r)))
    const onClose = vi.fn()
    const late = await render(<ExportPreview file={doc} name="Plan" onClose={onClose} />)
    await settle()
    await late.unmount()
    finish({ bytes: new Uint8Array(), filename: 'x.docx', report: report([]) })
    await settle()
    expect(onClose).not.toHaveBeenCalled()
    expect(mocks.downloadBlob).not.toHaveBeenCalled()
  })
})

/* ───────────── Asset picker ───────────── */

describe('InsertAsset', () => {
  const items = [
    item(),
    item({ id: '00000000-0000-4000-8000-0000000000a2', name: 'notes.txt' }),
    item({ id: '00000000-0000-4000-8000-0000000000a3', name: 'old.png', trashed: '2026-01-01' }),
    item({ id: '00000000-0000-4000-8000-0000000000a4', name: 'Folder.png', kind: 'folder' }),
  ]

  test('lists images, filters by name and picks one', async () => {
    const onPick = vi.fn()
    const v = await render(<InsertAsset items={items} onPick={onPick} onClose={() => {}} />)
    expect(v.$('h2')!.textContent).toBe('Insert image from Drive')
    expect(v.$$('[role=listitem]').map((b) => b.textContent)).toEqual(['photo.png'])
    expect(v.$('[role=listitem] img')).not.toBeNull()
    await type(v.$<HTMLInputElement>('input[aria-label="Search images"]')!, 'zzz')
    expect(v.container.textContent).toContain('No matching images.')
    await type(v.$<HTMLInputElement>('input[aria-label="Search images"]')!, 'PHO')
    await click(v.$('[role=listitem]')!)
    expect(onPick).toHaveBeenCalledWith({ id: items[0].id, name: 'photo.png', head: 2, kind: 'file' })
  })

  test('accept any lists other files with a generic tile; empty Drive explains what to do', async () => {
    const v = await render(
      <InsertAsset
        items={items}
        options={{ accept: 'any', title: 'Attach a file' }}
        onPick={() => {}}
        onClose={() => {}}
      />,
    )
    expect(v.$('h2')!.textContent).toBe('Attach a file')
    expect(v.$$('[role=listitem]').map((b) => b.textContent)).toEqual(['photo.png', 'notes.txt'])
    expect(v.$$('.ed-asset-file')).toHaveLength(1)
    const empty = await render(<InsertAsset items={[]} onPick={() => {}} onClose={() => {}} />)
    expect(empty.container.textContent).toContain('No images in your Drive yet')
  })

  test('resolves a pasted link or ID, reporting missing, denied and failed lookups', async () => {
    const id = '00000000-0000-4000-8000-0000000000ff'
    const resolve = vi
      .fn<(id: string) => Promise<AssetResult>>()
      .mockResolvedValueOnce({
        status: 'denied',
        id,
        placeholder: { label: 'No access', message: 'You don’t have access to this file.' },
      } as AssetResult)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        status: 'ok',
        asset: { id, name: 'logo.svg', head: 4, kind: 'file' },
      } as AssetResult)
    const onPick = vi.fn()
    const v = await render(
      <InsertAsset items={[]} onPick={onPick} onClose={() => {}} resolve={resolve} />,
    )
    const form = v.$<HTMLFormElement>('form')!
    const link = v.$<HTMLInputElement>('form input')!
    expect(v.$<HTMLButtonElement>('form button')!.disabled).toBe(true)
    await type(link, 'not a link')
    await submit(form)
    expect(v.$('[role=alert]')!.textContent).toBe('Paste a DevDrive file link or ID.')
    expect(resolve).not.toHaveBeenCalled()
    await type(link, 'https://drive.test/preview/' + id)
    await submit(form)
    expect(resolve).toHaveBeenCalledWith(id)
    expect(v.$('[role=alert]')!.textContent).toBe('You don’t have access to this file.')
    await submit(form)
    expect(v.$('[role=alert]')!.textContent).toBe('Couldn’t check that file. Try again.')
    await submit(form)
    expect(onPick).toHaveBeenCalledWith({ id, name: 'logo.svg', head: 4, kind: 'file' })
    expect(v.$('[role=alert]')).toBeNull()
  })

  test('uses the shared resolver by default', async () => {
    const id = '00000000-0000-4000-8000-0000000000fe'
    mocks.resolveAsset.mockResolvedValue({ status: 'ok', asset: { id, name: 'a.png', head: 1 } })
    const onPick = vi.fn()
    const v = await render(<InsertAsset items={[]} onPick={onPick} onClose={() => {}} />)
    await type(v.$<HTMLInputElement>('form input')!, id)
    await submit(v.$<HTMLFormElement>('form')!)
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id, name: 'a.png' }))
  })
})

describe('AssetImage', () => {
  const id = '00000000-0000-4000-8000-0000000000b1'
  test('loads, then renders the image', async () => {
    let finish!: (r: AssetResult) => void
    mocks.resolveAsset.mockReturnValue(new Promise((r) => (finish = r)))
    const v = await render(<AssetImage id={id} alt="Logo" className="pic" onReplace={() => {}} />)
    expect(v.$('[role=img]')!.getAttribute('aria-label')).toBe('Logo')
    expect(v.$('strong')!.textContent).toBe('Loading image…')
    expect(v.$('button')).toBeNull()
    finish({ status: 'ok', asset: { id, name: 'a.png', head: 3 } } as AssetResult)
    await settle()
    const img = v.$<HTMLImageElement>('img')!
    expect(img.className).toBe('pic')
    expect(img.alt).toBe('Logo')
    expect(img.getAttribute('src')).toContain(id)
  })

  test('missing and failed images offer replacement', async () => {
    mocks.resolveAsset.mockResolvedValueOnce({
      status: 'missing',
      id,
      placeholder: { label: 'Image missing', message: 'It was deleted.' },
    })
    const onReplace = vi.fn()
    const v = await render(<AssetImage id={id} onReplace={onReplace} />)
    await settle()
    expect(v.$('[role=img]')!.getAttribute('aria-label')).toBe('Image missing')
    expect(v.$('small')!.textContent).toBe('It was deleted.')
    await click(v.button('Replace image'))
    expect(onReplace).toHaveBeenCalled()
    mocks.resolveAsset.mockRejectedValueOnce(new Error('offline'))
    const w = await render(<AssetImage id={id} />)
    await settle()
    expect(w.$('strong')!.textContent).toBe('Image unavailable')
    expect(w.$('small')!.textContent).toContain('Check your connection')
    expect(w.$('button')).toBeNull()
  })

  test('ignores results after unmounting or switching images', async () => {
    let first!: (r: AssetResult) => void
    let second!: (e: Error) => void
    mocks.resolveAsset
      .mockReturnValueOnce(new Promise((r) => (first = r)))
      .mockReturnValueOnce(new Promise((_r, j) => (second = j)))
    const v = await render(<AssetImage id={id} />)
    await v.rerender(<AssetImage id="00000000-0000-4000-8000-0000000000b2" />)
    first({ status: 'ok', asset: { id, name: 'a.png', head: 1 } } as AssetResult)
    await settle()
    expect(v.$('img')).toBeNull()
    await v.unmount()
    second(new Error('late'))
    await settle()
  })
})

/* ───────────── Templates ───────────── */

describe('Templates', () => {
  test('createWithBody creates, then saves the first version only when there is a body', async () => {
    const call = vi.fn(async (op: string) =>
      op === 'create' ? item({ id: 'n1', name: 'New', kind: 'doc', head: 0 }) : { head: 1, size: 5 },
    )
    const empty = await createWithBody({ name: 'New', kind: 'doc', parent: null }, call)
    expect(empty.head).toBe(0)
    expect(call).toHaveBeenCalledTimes(1)
    const full = await createWithBody({ name: 'New', kind: 'doc', parent: 'p', body: '{}' }, call)
    expect(full).toMatchObject({ id: 'n1', head: 1, size: 5 })
    expect(call).toHaveBeenLastCalledWith(
      'save',
      expect.objectContaining({ id: 'n1', base: 0, value: '{}', sequence: 1 }),
    )
    // createFromTemplate names the file after the template unless a name is given.
    await createFromTemplate('brief', { parent: null }, call)
    expect(call).toHaveBeenCalledWith('create', { name: 'Project brief', kind: 'doc', parent: null })
    await createFromTemplate('brief', { parent: null, name: '  My brief ' }, call)
    expect(call).toHaveBeenCalledWith('create', { name: 'My brief', kind: 'doc', parent: null })
  })

  test('the picker lists blank files and templates per kind', async () => {
    const onPick = vi.fn()
    const v = await render(<TemplatePicker onPick={onPick} />)
    expect(v.$$('section h3').map((h) => h.textContent)).toEqual([
      'Document',
      'Spreadsheet',
      'Presentation',
    ])
    await click(v.button('Blank spreadsheet'))
    expect(onPick).toHaveBeenCalledWith({ blank: 'sheet' })
    await click(v.button('Project brief'))
    expect(onPick).toHaveBeenCalledWith({ template: 'brief' })
    const busy = await render(<TemplatePicker kind="doc" busy onPick={onPick} />)
    expect(busy.$$('section')).toHaveLength(1)
    expect(busy.$$<HTMLButtonElement>('button').every((b) => b.disabled)).toBe(true)
    const odd = await render(<TemplatePicker kind="other" onPick={onPick} />)
    expect(odd.$('section')).not.toBeNull()
  })

  test('the dialog creates from a template or blank and reports failures', async () => {
    const call = vi
      .fn()
      .mockRejectedValueOnce(new Error('No space'))
      .mockRejectedValueOnce(new Error(''))
      .mockImplementation(async (op: string, data: { name: string; kind: string }) =>
        op === 'create' ? item({ id: 'n2', name: data.name, kind: data.kind, head: 0 }) : { head: 1 },
      )
    const onCreated = vi.fn()
    const v = await render(
      <TemplatesDialog parent="p1" kind="sheet" onClose={() => {}} onCreated={onCreated} call={call} />,
    )
    await click(v.button('Budget'))
    expect(v.$('[role=alert]')!.textContent).toBe('No space')
    await click(v.button('Budget'))
    expect(v.$('[role=alert]')!.textContent).toBe('Couldn’t create the file')
    await click(v.button('Budget'))
    expect(v.$('[role=alert]')).toBeNull()
    expect(onCreated).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'n2', name: 'Budget', head: 1 }),
    )
    await click(v.button('Blank spreadsheet'))
    expect(onCreated).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'Untitled spreadsheet', kind: 'sheet', head: 0 }),
    )
  })
})
