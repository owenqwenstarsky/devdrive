// Page setup: pageless or paged, paper size, orientation, margins, columns, header and footer text,
// page numbers, different first page and page colour. Changes become per-key `set` operations on
// ['page', …] so undo and simultaneous editing touch only what changed. Section breaks carry their
// own header/footer overrides, edited here when the caret is inside such a section.
import { useMemo, useState } from 'react'
import type { Editor } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Modal } from '../shell/Menu'
import type { Op } from '../model/ops'
import { set } from '../model/ops'
import type { PageSetup } from '../model/v2'
import { pageSizes } from '../model/v2'
import { defaultPage } from '../model/defaults'

type Side = 'top' | 'right' | 'bottom' | 'left'
const SIDES: Side[] = ['top', 'right', 'bottom', 'left']
const KEYS = [
  'mode',
  'size',
  'orientation',
  'columns',
  'header',
  'footer',
  'pageNumbers',
  'differentFirst',
  'background',
] as const

/** Minimal operations turning page setup `prev` into `next` (one `set` per changed key or margin). */
export function pageSetupOps(prev: PageSetup, next: PageSetup): Op[] {
  const ops: Op[] = []
  for (const k of KEYS) if (prev[k] !== next[k]) ops.push(set(['page', k], next[k]))
  for (const s of SIDES)
    if (prev.margins[s] !== next.margins[s]) ops.push(set(['page', 'margins', s], next.margins[s]))
  return ops
}

export type PageSetupIssue = { field: string; message: string }

/** Validation for a page setup: margins leave room for text, values stay in schema bounds. */
export function pageSetupIssues(p: PageSetup): PageSetupIssue[] {
  const out: PageSetupIssue[] = []
  const size = pageSizes[p.size] ?? pageSizes.letter
  const [w, h] = p.orientation === 'landscape' ? [size[1], size[0]] : [size[0], size[1]]
  for (const s of SIDES) {
    const v = p.margins[s]
    if (!Number.isFinite(v) || v < 0 || v > 300)
      out.push({ field: s, message: 'Margins must be between 0 and ' + fmtLen(300) })
  }
  if (w - p.margins.left - p.margins.right < 72)
    out.push({ field: 'left', message: 'Left and right margins leave less than 1 inch for text' })
  if (h - p.margins.top - p.margins.bottom < 72)
    out.push({ field: 'top', message: 'Top and bottom margins leave less than 1 inch for text' })
  if (p.header.length > 5000 || p.footer.length > 5000)
    out.push({ field: 'header', message: 'Header and footer are limited to 5000 characters' })
  return out
}

const fmtLen = (pt: number) => (pt / 72).toFixed(2).replace(/\.?0+$/, '') + ' in'

/** Section break governing the position, if any (the closest preceding top-level section break). */
export function sectionBreakBefore(doc: PMNode, pos: number): { pos: number; node: PMNode } | null {
  let found: { pos: number; node: PMNode } | null = null
  doc.forEach((node, offset) => {
    if (offset >= pos) return
    if (node.type.name === 'sectionBreak') found = { pos: offset, node }
  })
  return found
}

const SIZE_LABELS: Record<PageSetup['size'], string> = {
  letter: 'Letter (8.5 × 11 in)',
  legal: 'Legal (8.5 × 14 in)',
  a4: 'A4 (210 × 297 mm)',
  a5: 'A5 (148 × 210 mm)',
  tabloid: 'Tabloid (11 × 17 in)',
}

export function PageSetupDialog({
  editor,
  page,
  canEdit,
  apply,
  onClose,
}: {
  editor: Editor
  page: PageSetup
  canEdit: boolean
  apply: (ops: Op[], label: string) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState<PageSetup>(page)
  const [useCm, setUseCm] = useState(false)
  const section = useMemo(
    () => sectionBreakBefore(editor.state.doc, editor.state.selection.from),
    [editor],
  )
  const [sectionHeader, setSectionHeader] = useState<string>(
    (section?.node.attrs.header as string | null) ?? '',
  )
  const [sectionFooter, setSectionFooter] = useState<string>(
    (section?.node.attrs.footer as string | null) ?? '',
  )
  const [override, setOverride] = useState(
    section ? section.node.attrs.header !== null || section.node.attrs.footer !== null : false,
  )
  const issues = pageSetupIssues(draft)
  const unit = useCm ? 72 / 2.54 : 72
  const patch = (p: Partial<PageSetup>) => setDraft((d) => ({ ...d, ...p }))
  const margin = (s: Side, v: string) => {
    const n = parseFloat(v)
    setDraft((d) => ({
      ...d,
      margins: { ...d.margins, [s]: Number.isFinite(n) ? Math.round(n * unit * 10) / 10 : NaN },
    }))
  }
  const save = () => {
    if (issues.length) return
    const ops = pageSetupOps(page, draft)
    if (ops.length) apply(ops, 'Page setup')
    if (section) {
      const h = override ? sectionHeader : null
      const f = override ? sectionFooter : null
      if (h !== section.node.attrs.header || f !== section.node.attrs.footer)
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(section.pos, undefined, {
            ...section.node.attrs,
            header: h,
            footer: f,
          }),
        )
    }
    onClose()
  }
  const disabled = !canEdit
  return (
    <Modal title="Page setup" onClose={onClose} wide>
      <form
        className="doc-form doc-page-setup"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <fieldset className="doc-radios" disabled={disabled}>
          <legend>Layout</legend>
          <label>
            <input
              type="radio"
              name="mode"
              checked={draft.mode === 'paged'}
              onChange={() => patch({ mode: 'paged' })}
              data-autofocus={draft.mode === 'paged' || undefined}
            />
            Pages
          </label>
          <label>
            <input
              type="radio"
              name="mode"
              checked={draft.mode === 'pageless'}
              onChange={() => patch({ mode: 'pageless' })}
              data-autofocus={draft.mode === 'pageless' || undefined}
            />
            Pageless
          </label>
        </fieldset>
        <div className="doc-form-row">
          <label>
            Paper size
            <select
              value={draft.size}
              disabled={disabled}
              onChange={(e) => patch({ size: e.target.value as PageSetup['size'] })}
            >
              {(Object.keys(pageSizes) as PageSetup['size'][]).map((k) => (
                <option key={k} value={k}>
                  {SIZE_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Orientation
            <select
              value={draft.orientation}
              disabled={disabled}
              onChange={(e) => patch({ orientation: e.target.value as PageSetup['orientation'] })}
            >
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </select>
          </label>
          <label>
            Columns
            <select
              value={draft.columns}
              disabled={disabled}
              onChange={(e) => patch({ columns: Number(e.target.value) })}
            >
              {[1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
        <fieldset disabled={disabled}>
          <legend>
            Margins ({useCm ? 'cm' : 'in'}){' '}
            <button type="button" className="flat small" onClick={() => setUseCm(!useCm)}>
              Use {useCm ? 'inches' : 'centimeters'}
            </button>
          </legend>
          <div className="doc-form-row">
            {SIDES.map((s) => (
              <label key={s}>
                {s[0].toUpperCase() + s.slice(1)}
                <input
                  type="number"
                  step={useCm ? 0.1 : 0.05}
                  min={0}
                  value={Number.isFinite(draft.margins[s]) ? +(draft.margins[s] / unit).toFixed(2) : ''}
                  aria-invalid={issues.some((i) => i.field === s) || undefined}
                  onChange={(e) => margin(s, e.target.value)}
                />
              </label>
            ))}
          </div>
          <div className="doc-chips">
            {(
              [
                ['Normal', 72, 72],
                ['Narrow', 36, 36],
                ['Wide', 72, 144],
              ] as const
            ).map(([label, v, sides]) => (
              <button
                key={label}
                type="button"
                className="flat small"
                onClick={() => patch({ margins: { top: v, bottom: v, left: sides, right: sides } })}
              >
                {label}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset disabled={disabled}>
          <legend>Header and footer</legend>
          <p className="ed-note">
            Shown on paged documents and in print. Use {'{page}'} and {'{pages}'} for page numbers.
          </p>
          <label>
            Header
            <input
              type="text"
              value={draft.header}
              maxLength={5000}
              onChange={(e) => patch({ header: e.target.value })}
            />
          </label>
          <label>
            Footer
            <input
              type="text"
              value={draft.footer}
              maxLength={5000}
              onChange={(e) => patch({ footer: e.target.value })}
            />
          </label>
          <div className="doc-form-row">
            <label>
              Page numbers
              <select
                value={draft.pageNumbers}
                onChange={(e) => patch({ pageNumbers: e.target.value as PageSetup['pageNumbers'] })}
              >
                <option value="none">None</option>
                <option value="header">In header</option>
                <option value="footer">In footer</option>
              </select>
            </label>
            <label className="doc-check">
              <input
                type="checkbox"
                checked={draft.differentFirst}
                onChange={(e) => patch({ differentFirst: e.target.checked })}
              />
              Different first page
            </label>
          </div>
          {section && (
            <div className="doc-section-override">
              <label className="doc-check">
                <input
                  type="checkbox"
                  checked={override}
                  onChange={(e) => setOverride(e.target.checked)}
                />
                This section uses its own header and footer
              </label>
              {override && (
                <div className="doc-form-row">
                  <label>
                    Section header
                    <input
                      type="text"
                      value={sectionHeader}
                      maxLength={5000}
                      onChange={(e) => setSectionHeader(e.target.value)}
                    />
                  </label>
                  <label>
                    Section footer
                    <input
                      type="text"
                      value={sectionFooter}
                      maxLength={5000}
                      onChange={(e) => setSectionFooter(e.target.value)}
                    />
                  </label>
                </div>
              )}
            </div>
          )}
        </fieldset>
        <fieldset disabled={disabled}>
          <legend>Page colour</legend>
          <div className="doc-form-row">
            <label className="doc-check">
              <input
                type="checkbox"
                checked={!!draft.background}
                onChange={(e) => patch({ background: e.target.checked ? '#fffdf5' : undefined })}
              />
              Custom colour
            </label>
            {draft.background && (
              <input
                type="color"
                aria-label="Page colour"
                value={draft.background.slice(0, 7)}
                onChange={(e) => patch({ background: e.target.value })}
              />
            )}
          </div>
        </fieldset>
        {issues.length > 0 && (
          <ul className="doc-issues" role="alert">
            {issues.map((i, k) => (
              <li key={k}>{i.message}</li>
            ))}
          </ul>
        )}
        {disabled && <p className="ed-note">Only people who can edit can change page setup.</p>}
        <div className="dialog-actions">
          <button
            type="button"
            className="flat"
            disabled={disabled}
            onClick={() => setDraft({ ...defaultPage(draft.mode) })}
          >
            Reset
          </button>
          <span className="spacer" />
          <button type="button" className="flat" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={disabled || issues.length > 0}>
            Apply
          </button>
        </div>
      </form>
    </Modal>
  )
}
