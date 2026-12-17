// @vitest-environment jsdom
// Images: resolving Drive assets, measuring and fitting, uploading, inserting and replacing, the image
// dialog (upload, Drive, URL), the alt text dialog and the floating image toolbar.
import { act, type ReactElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/react'
import { NodeSelection } from '@tiptap/pm/state'
import type { Item } from '../../../contracts/src/client'
import { snapshot, upload } from '../../../contracts/src/client'
import type { RichNode } from '../model/richtext'
import { SlotsContext, type PickAssetOptions, type PickedAsset, type ShellSlots } from '../shell/slots'
import { button, click, docFile, mountDocEditor, type, type Mounted } from './editor.test-utils'
import {
  fitImage,
  ImageAltDialog,
  ImageDialog,
  insertImages,
  isImageFile,
  isImageItem,
  makeResolver,
  MAX_IMAGE_BYTES,
  naturalSize,
  uploadImages,
} from './Media'
import {
  attachedEditor,
  dispose,
  nodePositions,
  render,
  submit,
  type Rendered,
} from './media.test-utils'
import { doc, p } from './testing'

vi.mock('../../../contracts/src/client', async (orig) => ({
  ...(await orig<typeof import('../../../contracts/src/client')>()),
  upload: vi.fn(),
  snapshot: vi.fn(),
}))
const uploadMock = vi.mocked(upload)
const snapshotMock = vi.mocked(snapshot)

/** jsdom never loads images: decide the outcome from the address. */
class FakeImage {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  naturalWidth = 0
  naturalHeight = 0
  set src(v: string) {
    if (v.includes('hang')) return
    queueMicrotask(() => {
      if (v.includes('broken')) return this.onerror?.()
      if (!v.includes('empty')) {
        this.naturalWidth = v.includes('small') ? 300 : 1248
        this.naturalHeight = v.includes('small') ? 200 : 600
      }
      this.onload?.()
    })
  }
}
const RealImage = window.Image
beforeAll(() => {
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
})
beforeEach(() => {
  window.Image = FakeImage as unknown as typeof window.Image
  uploadMock.mockReset()
  snapshotMock.mockReset()
})
afterEach(() => {
  window.Image = RealImage
})

const item = (id: string, name: string, extra: Partial<Item> = {}): Item =>
  ({
    id,
    name,
    parent: 'folder',
    kind: 'file',
    owner: 'u1',
    level: 2,
    head: 3,
    size: 10,
    updated: '2026-12-01',
    trashed: null,
    star: false,
    tags: [],
    ...extra,
  }) as Item
const file = (name: string, typeName = 'image/png', size = 10) => {
  const f = new File(['x'], name, { type: typeName })
  if (size !== 10) Object.defineProperty(f, 'size', { value: size })
  return f
}
const image = (attrs: Record<string, unknown>): RichNode => ({ type: 'image', attrs })
const imagesOf = (e: Editor) => nodePositions(e, 'image').map((pos) => e.state.doc.nodeAt(pos)!.attrs)

describe('asset helpers', () => {
  it('resolves Drive items to download URLs, refusing trashed ones', () => {
    const resolve = makeResolver([item('i1', 'a.png'), item('i2', 'b.png', { trashed: '2026-01-01' })])
    expect(resolve('i1')).toBe('/api/v1/download/i1?v=3')
    expect(resolve('i2')).toBeNull()
    // Unknown (for example not loaded yet): latest revision.
    expect(resolve('zz')).toBe('/api/v1/download/zz?v=0')
  })

  it('recognizes image files and Drive images', () => {
    expect(isImageFile(file('photo', 'image/jpeg'))).toBe(true)
    expect(isImageFile(file('photo.webp', ''))).toBe(true)
    expect(isImageFile(file('notes.txt', 'text/plain'))).toBe(false)
    expect(isImageItem(item('a', 'x.svg'))).toBe(true)
    expect(isImageItem(item('a', 'x.svg', { trashed: '2026-01-01' }))).toBe(false)
    expect(isImageItem(item('a', 'x.svg', { kind: 'doc' }))).toBe(false)
    expect(isImageItem(item('a', 'x.pdf'))).toBe(false)
  })

  it('fits images into the text column', () => {
    expect(fitImage(null, 600)).toEqual({ width: null, height: null })
    expect(fitImage({ width: 1200, height: 600 }, 600)).toEqual({ width: 600, height: 300 })
    expect(fitImage({ width: 300, height: 200 }, 600)).toEqual({ width: 300, height: 200 })
  })

  it('measures natural sizes, null on errors, empty images and timeouts', async () => {
    expect(await naturalSize('https://x/ok.png')).toEqual({ width: 1248, height: 600 })
    expect(await naturalSize('https://x/broken.png')).toBeNull()
    expect(await naturalSize('https://x/empty.png')).toBeNull()
    vi.useFakeTimers()
    try {
      const pending = naturalSize('https://x/hang.png', 1000)
      await vi.advanceTimersByTimeAsync(1000)
      expect(await pending).toBeNull()
    } finally {
      vi.useRealTimers()
    }
    window.Image = undefined as unknown as typeof window.Image
    expect(await naturalSize('https://x/ok.png')).toBeNull()
  })
})

describe('uploadImages', () => {
  it('uploads only images, reports progress and matches the new items by name', async () => {
    const progress = vi.fn<(d: number, t: number) => void>()
    uploadMock.mockImplementation(async (_f, _parent, onProgress) => {
      onProgress(0.5)
      onProgress(1)
      return undefined as never
    })
    snapshotMock.mockResolvedValue({
      items: [
        item('old', 'cat.png'),
        item('n1', 'cat.png'),
        item('n2', 'cat (1).png'),
        item('n3', 'dog.png'),
        item('other', 'dog.png', { parent: 'elsewhere' }),
        item('notimg', 'cat.txt'),
      ],
    } as never)
    const out = await uploadImages(
      [file('cat.png'), file('readme.txt', 'text/plain'), file('cat.png'), file('bird.png')],
      'folder',
      [item('old', 'cat.png')],
      progress,
    )
    expect(uploadMock).toHaveBeenCalledTimes(3)
    expect(uploadMock.mock.calls.map((c) => [c[0].name, c[1]])).toEqual([
      ['cat.png', 'folder'],
      ['cat.png', 'folder'],
      ['bird.png', 'folder'],
    ])
    expect(progress.mock.calls).toEqual([
      [0.5, 3],
      [1, 3],
      [1.5, 3],
      [2, 3],
      [2.5, 3],
      [3, 3],
    ])
    // The second cat.png gets the renamed copy; nothing matches bird.png.
    expect(out).toEqual([
      { item: 'n1', name: 'cat.png' },
      { item: 'n2', name: 'cat (1).png' },
    ])
  })

  it('refuses files over the size limit before uploading', async () => {
    await expect(
      uploadImages([file('big.png', 'image/png', MAX_IMAGE_BYTES + 1)], null, []),
    ).rejects.toThrow('big.png is larger than 25 MB')
    expect(uploadMock).not.toHaveBeenCalled()
  })

  it('uses a no-op progress callback by default', async () => {
    uploadMock.mockImplementation(async (_f, _p, onProgress) => void onProgress(1) as never)
    snapshotMock.mockResolvedValue({ items: [item('n1', 'a.png', { parent: null })] } as never)
    expect(await uploadImages([file('a.png')], null, [])).toEqual([{ item: 'n1', name: 'a.png' }])
  })
})

describe('insertImages', () => {
  let ed: Editor | null = null
  afterEach(() => {
    if (ed) dispose(ed)
    ed = null
  })

  it('inserts linked and Drive images at the selection, sized to the column', async () => {
    const e = (ed = attachedEditor(doc(p('One', 'p1'), p('Two', 'p2'))))
    e.commands.setTextSelection(4)
    const resolve = vi.fn((id: string) => (id === 'small' ? 'https://x/small.png' : null))
    await insertImages(e, [{ src: 'https://x/a.png', alt: 'A' }, { item: 'small' }, { item: 'gone' }], {
      resolve,
    })
    const imgs = imagesOf(e)
    expect(imgs.map((a) => [a.src, a.item, a.alt, a.width, a.height])).toEqual([
      ['https://x/a.png', null, 'A', 624, 300],
      [null, 'small', '', 300, 200],
      [null, 'gone', '', null, null],
    ])
    expect(new Set(imgs.map((a) => a.id)).size).toBe(3)
  })

  it('drops images at the nearest block boundary and at the document start', async () => {
    const e = (ed = attachedEditor(doc(p('One', 'p1'), p('Two', 'p2'))))
    await insertImages(e, [{ src: 'https://x/a.png' }, { src: 'https://x/b.png' }], { pos: 2 })
    expect(e.getJSON().content!.map((n) => n.type)).toEqual(['paragraph', 'image', 'image', 'paragraph'])
    await insertImages(e, [{ src: 'https://x/c.png' }], { pos: 0 })
    expect(e.getJSON().content![0].attrs!.src).toBe('https://x/c.png')
    // Positions past the end are clamped.
    await insertImages(e, [{ src: 'https://x/d.png' }], { pos: 10_000 })
    expect(e.getJSON().content!.at(-1)!.attrs!.src).toBe('https://x/d.png')
  })

  it('replaces an image keeping its ID and alt text (or taking the new alt when empty)', async () => {
    const e = (ed = attachedEditor(
      doc(
        image({ id: 'im1', src: 'https://x/old.png', alt: 'Old' }),
        image({ id: 'im2', src: 'https://x/o.png' }),
      ),
    ))
    const [a, b] = nodePositions(e, 'image')
    await insertImages(e, [{ src: 'https://x/small.png', alt: 'New' }], { replace: a })
    await insertImages(e, [{ src: 'https://x/small.png', alt: 'New' }], { replace: b })
    expect(imagesOf(e).map((x) => [x.id, x.src, x.alt, x.width])).toEqual([
      ['im1', 'https://x/small.png', 'Old', 300],
      ['im2', 'https://x/small.png', 'New', 300],
    ])
  })

  it('inserts at the selection when the image to replace is gone, and does nothing when empty or destroyed', async () => {
    const e = (ed = attachedEditor(doc(p('One', 'p1'))))
    e.commands.setTextSelection(4)
    await insertImages(e, [{ src: 'https://x/a.png' }], { replace: 0 })
    expect(imagesOf(e)).toHaveLength(1)
    const before = e.state.doc
    await insertImages(e, [])
    expect(e.state.doc).toBe(before)
    const pending = insertImages(e, [{ src: 'https://x/b.png' }])
    e.destroy()
    await pending
    expect(imagesOf(e)).toHaveLength(1)
  })
})

/* ───────────────────────── Dialogs ───────────────────────── */

let ed: Editor | null = null
let view: Rendered | null = null
afterEach(async () => {
  await view?.unmount()
  view = null
  if (ed) dispose(ed)
  ed = null
})
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const slotsWith = (pickAsset?: ShellSlots['pickAsset']): ShellSlots => ({
  setStatus: () => {},
  registerPanel: () => () => {},
  openPanel: () => {},
  activePanel: null,
  setFind: () => {},
  openFind: () => {},
  notify: () => {},
  ...(pickAsset ? { pickAsset } : {}),
})
const withSlots = (node: ReactElement, pickAsset?: ShellSlots['pickAsset']) => (
  <SlotsContext.Provider value={slotsWith(pickAsset)}>{node}</SlotsContext.Provider>
)
async function chooseFiles(input: HTMLInputElement, files: File[]) {
  Object.defineProperty(input, 'files', { value: files, configurable: true })
  await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
  await act(async () => new Promise((r) => setTimeout(r, 0)))
}

describe('ImageDialog', () => {
  const setup = async (
    props: Partial<Parameters<typeof ImageDialog>[0]> = {},
    pickAsset?: ShellSlots['pickAsset'],
  ) => {
    const e = (ed = attachedEditor(doc(p('Text', 'p1'))))
    e.commands.setTextSelection(5)
    const notify = vi.fn<(m: string) => void>()
    const onClose = vi.fn<() => void>()
    view = await render(
      withSlots(
        <ImageDialog
          editor={e}
          source="url"
          parent="folder"
          items={[]}
          resolve={(id) => 'https://x/' + id + '.png'}
          notify={notify}
          onClose={onClose}
          {...props}
        />,
        pickAsset,
      ),
    )
    return { e, notify, onClose }
  }

  it('validates the address and inserts a linked image with alt text', async () => {
    const { e, onClose } = await setup()
    expect(dialog()!.querySelector('h2')!.textContent).toBe('Insert image')
    const [address, alt] = [...dialog()!.querySelectorAll<HTMLInputElement>('form input')]
    const insert = button(dialog()!, 'Insert')!
    expect(insert.disabled).toBe(true)
    // Empty: no error shown yet.
    expect(dialog()!.querySelector('#doc-image-url-issue')).toBeNull()
    await type(address, 'ftp://x/a.png')
    expect(dialog()!.querySelector('#doc-image-url-issue')!.textContent).toMatch(
      /starts with https:\/\//,
    )
    expect(address.getAttribute('aria-invalid')).toBe('true')
    expect(address.getAttribute('aria-describedby')).toBe('doc-image-url-issue')
    await submit(dialog()!.querySelector('form'))
    expect(imagesOf(e)).toEqual([])
    await type(address, ' https://x/a.png ')
    await type(alt, 'A cat')
    expect(insert.disabled).toBe(false)
    await click(insert)
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(imagesOf(e).map((a) => [a.src, a.alt, a.width])).toEqual([['https://x/a.png', 'A cat', 624]])
    expect(onClose).toHaveBeenCalled()
  })

  it('cancels from the address form', async () => {
    const { e, onClose } = await setup()
    await click(button(dialog()!, 'Cancel'))
    expect(onClose).toHaveBeenCalled()
    expect(imagesOf(e)).toEqual([])
  })

  it('uploads chosen files, reports them and inserts them', async () => {
    let finish: () => void = () => {}
    uploadMock.mockImplementation(
      (_f, _p, onProgress) =>
        new Promise((resolve) => {
          onProgress(0.5)
          finish = () => resolve(undefined as never)
        }),
    )
    snapshotMock.mockResolvedValue({ items: [item('n1', 'cat.png')] } as never)
    const { e, notify, onClose } = await setup({ source: 'upload' })
    const input = dialog()!.querySelector<HTMLInputElement>('input[type=file]')!
    expect(input.multiple).toBe(true)
    // Choosing nothing does nothing.
    await chooseFiles(input, [])
    expect(uploadMock).not.toHaveBeenCalled()
    await chooseFiles(input, [file('cat.png')])
    expect(dialog()!.querySelector('.doc-file-pick')!.textContent).toContain('Uploading 50%')
    expect(input.disabled).toBe(true)
    await act(async () => finish())
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(notify).toHaveBeenCalledWith('Uploaded cat.png to Drive')
    expect(imagesOf(e).map((a) => [a.item, a.src])).toEqual([['n1', null]])
    expect(onClose).toHaveBeenCalled()
  })

  it('reports several uploads in one message', async () => {
    uploadMock.mockResolvedValue(undefined as never)
    snapshotMock.mockResolvedValue({ items: [item('n1', 'a.png'), item('n2', 'b.png')] } as never)
    const { e, notify } = await setup({ source: 'upload' })
    await chooseFiles(dialog()!.querySelector('input[type=file]')!, [file('a.png'), file('b.png')])
    expect(notify).toHaveBeenCalledWith('Uploaded 2 images to Drive')
    expect(imagesOf(e).map((a) => a.item)).toEqual(['n1', 'n2'])
  })

  it('shows upload failures and a missing upload as alerts', async () => {
    uploadMock.mockRejectedValueOnce(new Error('Quota exceeded'))
    const { e, onClose } = await setup({ source: 'upload' })
    const input = () => dialog()!.querySelector<HTMLInputElement>('input[type=file]')!
    await chooseFiles(input(), [file('a.png')])
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe('Quota exceeded')
    expect(input().disabled).toBe(false)
    uploadMock.mockRejectedValueOnce(new Error(''))
    await chooseFiles(input(), [file('a.png')])
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe('Upload failed')
    uploadMock.mockResolvedValue(undefined as never)
    snapshotMock.mockResolvedValue({ items: [] } as never)
    await chooseFiles(input(), [file('a.png')])
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe(
      'The upload finished but the image could not be found. Insert it from Drive.',
    )
    expect(imagesOf(e)).toEqual([])
    expect(onClose).not.toHaveBeenCalled()
  })

  it('uses the shell Drive picker when available', async () => {
    const pick = vi.fn<(o?: PickAssetOptions) => Promise<PickedAsset | null>>()
    pick.mockResolvedValue({ id: 'pic', name: 'pic.png', head: 1 })
    const { e, onClose } = await setup({ source: 'drive' }, pick)
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(pick).toHaveBeenCalledWith({ accept: 'image', title: 'Insert image from Drive' })
    expect(imagesOf(e).map((a) => a.item)).toEqual(['pic'])
    expect(onClose).toHaveBeenCalled()
  })

  it('falls back to the inline Drive list: search and choose an image', async () => {
    const pick = vi.fn<(o?: PickAssetOptions) => Promise<PickedAsset | null>>().mockResolvedValue(null)
    const items = [item('i1', 'Cat.png'), item('i2', 'dog.jpg'), item('i3', 'notes.txt')]
    const { e } = await setup({ source: 'upload', items }, pick)
    // Switch tabs: the picker opens once when Drive is first shown.
    const tabs = () => [...dialog()!.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false'])
    await click(tabs()[1])
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(pick).toHaveBeenCalledTimes(1)
    expect(dialog()!.className).toContain('wide')
    const names = () => [...dialog()!.querySelectorAll('[role="option"] span')].map((s) => s.textContent)
    expect(names()).toEqual(['Cat.png', 'dog.jpg'])
    await type(dialog()!.querySelector('input[type=search]'), 'CAT')
    expect(names()).toEqual(['Cat.png'])
    await type(dialog()!.querySelector('input[type=search]'), 'zebra')
    expect(dialog()!.textContent).toContain('No images found. Upload one first.')
    await click(tabs()[2])
    await click(tabs()[1])
    expect(pick).toHaveBeenCalledTimes(1)
    await type(dialog()!.querySelector('input[type=search]'), '')
    await click(dialog()!.querySelector('[role="option"] button'))
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(imagesOf(e).map((a) => a.item)).toEqual(['i1'])
  })

  it('replaces an image from upload or Drive', async () => {
    const e = (ed = attachedEditor(doc(image({ id: 'im1', src: 'https://x/old.png', alt: 'Kept' }))))
    const pick = vi.fn<(o?: PickAssetOptions) => Promise<PickedAsset | null>>()
    pick.mockResolvedValue({ id: 'small', name: 'small.png', head: 1 })
    view = await render(
      withSlots(
        <ImageDialog
          editor={e}
          source="upload"
          replace={0}
          parent={null}
          items={[]}
          resolve={(id) => 'https://x/' + id + '.png'}
          notify={() => {}}
          onClose={() => {}}
        />,
        pick,
      ),
    )
    expect(dialog()!.querySelector('h2')!.textContent).toBe('Replace image')
    expect(dialog()!.querySelector<HTMLInputElement>('input[type=file]')!.multiple).toBe(false)
    await click(dialog()!.querySelectorAll('[role="tab"]')[2])
    expect(button(dialog()!, 'Replace')).not.toBeNull()
    await click(dialog()!.querySelectorAll('[role="tab"]')[1])
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(pick).toHaveBeenCalledWith({ accept: 'image', title: 'Replace image' })
    expect(imagesOf(e).map((a) => [a.id, a.item, a.src, a.alt, a.width])).toEqual([
      ['im1', 'small', null, 'Kept', 300],
    ])
  })
})

describe('ImageAltDialog', () => {
  const selectImage = (e: Editor, pos = 0) =>
    e.view.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, pos)))

  it('renders nothing without a selected image', async () => {
    const e = (ed = attachedEditor(doc(p('x'))))
    view = await render(<ImageAltDialog editor={e} onClose={() => {}} />)
    expect(dialog()).toBeNull()
  })

  it('starts as decorative without alt text and saves a description and title', async () => {
    const e = (ed = attachedEditor(doc(image({ id: 'im1', src: 'https://x/a.png' }), p('x'))))
    selectImage(e)
    const onClose = vi.fn<() => void>()
    view = await render(<ImageAltDialog editor={e} onClose={onClose} />)
    const area = dialog()!.querySelector('textarea')!
    const check = dialog()!.querySelector<HTMLInputElement>('input[type=checkbox]')!
    expect(check.checked).toBe(true)
    expect(area.disabled).toBe(true)
    await click(check)
    expect(area.disabled).toBe(false)
    await type(area, '  A cat on a mat ')
    await type(dialog()!.querySelector('input[type=text]'), ' Tooltip ')
    await click(button(dialog()!, 'Save'))
    expect(imagesOf(e)[0]).toMatchObject({ alt: 'A cat on a mat', title: 'Tooltip' })
    expect(onClose).toHaveBeenCalled()
  })

  it('edits existing alt text, marks decorative, and clears an empty title', async () => {
    const e = (ed = attachedEditor(
      doc(image({ id: 'im1', src: 'https://x/a.png', alt: 'Old', title: 'T' })),
    ))
    selectImage(e)
    view = await render(<ImageAltDialog editor={e} onClose={() => {}} />)
    expect(dialog()!.querySelector('textarea')!.value).toBe('Old')
    expect(dialog()!.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false)
    await click(dialog()!.querySelector('input[type=checkbox]'))
    await type(dialog()!.querySelector('input[type=text]'), '   ')
    await submit(dialog()!.querySelector('form'))
    expect(imagesOf(e)[0]).toMatchObject({ alt: '', title: null })
  })

  it('only closes when the image is no longer selected, and cancels without changes', async () => {
    const e = (ed = attachedEditor(
      doc(image({ id: 'im1', src: 'https://x/a.png', alt: 'Old' }), p('x')),
    ))
    selectImage(e)
    const onClose = vi.fn<() => void>()
    view = await render(<ImageAltDialog editor={e} onClose={onClose} />)
    const save = button(dialog()!, 'Save')!
    const before = e.state.doc
    await act(async () => {
      e.commands.setTextSelection(e.state.doc.content.size - 1)
      save.click()
    })
    expect(e.state.doc).toBe(before)
    expect(onClose).toHaveBeenCalledTimes(1)
    await view.unmount()
    selectImage(e)
    view = await render(<ImageAltDialog editor={e} onClose={onClose} />)
    await click(button(dialog()!, 'Cancel'))
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(e.state.doc).toBe(before)
  })
})

/* ───────────────────────── Toolbar ───────────────────────── */

describe('ImageToolbar', () => {
  let m: Mounted | null = null
  let spy: { mockRestore: () => void } | null = null
  let imgRect = new DOMRect(100, 400, 300, 200)
  afterEach(async () => {
    spy?.mockRestore()
    spy = null
    await m?.unmount()
    m = null
  })
  async function mount(
    attrs: Record<string, unknown>,
    caps?: Record<string, unknown>,
    readOnly = false,
  ) {
    imgRect = new DOMRect(100, 400, 300, 200)
    spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains('doc-scroll')) return new DOMRect(0, 120, 1000, 600)
      return this.tagName === 'IMG' || this.classList.contains('doc-image') ? imgRect : new DOMRect()
    })
    m = await mountDocEditor({
      file: docFile(doc(image({ id: 'im1', ...attrs }), p('after', 'p1'))),
      caps,
      readOnly,
    })
    const e = m.editor()
    await act(async () => e.view.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, 0))))
    return e
  }
  const bar = () => m!.container.querySelector<HTMLElement>('.doc-image-bar')

  it('wraps and aligns the selected image', async () => {
    const e = await mount({ src: 'https://x/a.png', alt: 'A' })
    expect(bar()!.style.top).toBe('356px')
    expect(bar()!.style.left).toBe('100px')
    expect(button(bar()!, 'In line with text')!.getAttribute('aria-pressed')).toBe('true')
    expect(button(bar()!, 'Align center')!.getAttribute('aria-pressed')).toBe('true')
    expect(bar()!.textContent).not.toContain('No alt text')
    expect(button(bar()!, 'Reset size')).toBeNull()
    await click(button(bar()!, 'Align right'))
    expect(imagesOf(e)[0].align).toBe('right')
    await click(button(bar()!, 'Wrap text, image left'))
    expect(imagesOf(e)[0].wrap).toBe('left')
    // Alignment applies only to images in line with text.
    expect(button(bar()!, 'Align right')).toBeNull()
    await click(button(bar()!, 'Wrap text, image right'))
    expect(imagesOf(e)[0].wrap).toBe('right')
    const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    bar()!.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
  })

  it('resets the size, adds a caption and flags missing alt text', async () => {
    const e = await mount({ src: 'https://x/a.png', width: 200, height: 100 })
    expect(bar()!.textContent).toContain('No alt text')
    await click(button(bar()!, 'Reset size'))
    expect(imagesOf(e)[0]).toMatchObject({ width: null, height: null })
    await click(button(bar()!, 'Caption'))
    expect(e.getJSON().content![0].type).toBe('figure')
  })

  it('opens the alt text and replace dialogs', async () => {
    await mount({ src: 'https://x/a.png' })
    await click(button(bar()!, 'Alt text'))
    expect(document.querySelector('[role="dialog"] h2')!.textContent).toBe('Alt text')
    await click(button(document.querySelector('[role="dialog"]')!, 'Cancel'))
    await click(button(bar()!, 'Replace'))
    expect(document.querySelector('[role="dialog"] h2')!.textContent).toBe('Replace image')
  })

  it('hides while the image is out of view and keeps away from the right edge', async () => {
    await mount({ src: 'https://x/a.png' })
    const scroller = m!.container.querySelector<HTMLElement>('.doc-scroll')!
    imgRect = new DOMRect(5000, -400, 300, 200)
    await act(async () => void scroller.dispatchEvent(new Event('scroll')))
    expect(bar()).toBeNull()
    imgRect = new DOMRect(900, 400, 300, 200)
    await act(async () => void scroller.dispatchEvent(new Event('scroll')))
    expect(bar()!.style.left).toBe(`${window.innerWidth - 420}px`)
  })

  it('shows no toolbar for text selections or viewers, and only layout buttons for suggesters', async () => {
    let e = await mount({ src: 'https://x/a.png' })
    await act(async () => e.commands.setTextSelection(e.state.doc.content.size - 1))
    expect(bar()).toBeNull()
    await act(async () =>
      e.view.dispatch(
        e.state.tr.setSelection(NodeSelection.create(e.state.doc, e.state.doc.child(0).nodeSize)),
      ),
    )
    expect(bar()).toBeNull()
    spy!.mockRestore()
    await m!.unmount()
    m = null
    e = await mount({ src: 'https://x/a.png' }, { edit: false, suggest: false, comment: false }, true)
    expect(bar()).toBeNull()
    spy!.mockRestore()
    await m!.unmount()
    m = null
    e = await mount({ src: 'https://x/a.png' }, { edit: false, suggest: true }, true)
    expect(bar()).not.toBeNull()
    expect(button(bar()!, 'Alt text')).toBeNull()
    expect(button(bar()!, 'Replace')).toBeNull()
  })
})
