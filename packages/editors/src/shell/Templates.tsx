// Template picker and file creation shared by Drive ("New ▸ From template…") and the editor's
// File ▸ New from template. Instantiation regenerates IDs and starts without sharing, threads or
// history. Blank files keep their one-step shortcut.
import { FileText, Presentation, Sheet } from 'lucide-react'
import { useState } from 'react'
import { action, type Item } from '../../../contracts/src/client'
import { LATEST_FORMAT } from '../model/flags'
import { newId } from '../model/ids'
import { templateCatalog } from '../templates/catalog'
import { instantiateTemplate } from '../templates/instantiate'
import { Modal } from './Menu'

export const kindNames: Record<string, string> = {
  doc: 'Document',
  sheet: 'Spreadsheet',
  slides: 'Presentation',
}
export const kindIcons = { doc: FileText, sheet: Sheet, slides: Presentation }

type Create = (op: string, data: object) => Promise<unknown>
/** Catalog entry (templates/catalog.ts). */
export type TemplateInfo = { id: string; kind: string; name: string; description: string }
const catalog = (): TemplateInfo[] => templateCatalog

/** Create a native file, optionally with initial content written as its first version. */
export async function createWithBody(
  input: { name: string; kind: string; parent: string | null; body?: string },
  call: Create = (op, data) => action(op, data),
): Promise<Item> {
  const x = (await call('create', { name: input.name, kind: input.kind, parent: input.parent })) as Item
  if (!input.body) return x
  const saved = (await call('save', {
    id: x.id,
    // A new file in a mounted folder already exists on the host as version 1.
    base: x.head ?? 0,
    value: input.body,
    session: newId('s'),
    sequence: 1,
    writer: LATEST_FORMAT,
    request: newId('r'),
  })) as Item
  return { ...x, ...saved }
}

/** Create a file from a catalog template. */
export async function createFromTemplate(
  id: string,
  options: { name?: string; parent: string | null },
  call?: Create,
): Promise<Item> {
  const t = catalog().find((x) => x.id === id)
  const { kind, body }: { kind: string; body: string } = instantiateTemplate(id)
  return createWithBody(
    { name: options.name?.trim() || t?.name || 'Untitled', kind, parent: options.parent, body },
    call,
  )
}

export function TemplatePicker({
  kind,
  busy,
  onPick,
}: {
  kind?: string
  busy?: boolean
  /** Template ID, or `{ blank: kind }` for an empty file. */
  onPick: (choice: { template: string } | { blank: string }) => void
}) {
  const kinds = kind ? [kind] : ['doc', 'sheet', 'slides']
  return (
    <div className="ed-templates">
      {kinds.map((k) => {
        const Icon = kindIcons[k as keyof typeof kindIcons] ?? FileText
        const list = catalog().filter((t) => t.kind === k)
        return (
          <section key={k} aria-label={kindNames[k] + ' templates'}>
            <h3>{kindNames[k]}</h3>
            <div className="ed-template-grid">
              <button
                type="button"
                className="ed-template blank"
                disabled={busy}
                onClick={() => onPick({ blank: k })}
              >
                <Icon aria-hidden />
                <strong>Blank {kindNames[k]?.toLowerCase()}</strong>
                <small>Start from an empty file</small>
              </button>
              {list.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className="ed-template"
                  disabled={busy}
                  onClick={() => onPick({ template: t.id })}
                >
                  <Icon aria-hidden />
                  <strong>{t.name}</strong>
                  <small>{t.description}</small>
                </button>
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}

/** Dialog: pick a template (or blank), name the file, create it in `parent`. */
export function TemplatesDialog({
  parent,
  kind,
  onClose,
  onCreated,
  call,
}: {
  parent: string | null
  kind?: string
  onClose: () => void
  onCreated: (x: Item) => void
  call?: Create
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <Modal title="New from template" onClose={onClose} wide className="ed-templates-dialog">
      <TemplatePicker
        kind={kind}
        busy={busy}
        onPick={async (choice) => {
          setBusy(true)
          setError('')
          try {
            const x =
              'template' in choice
                ? await createFromTemplate(choice.template, { parent }, call)
                : await createWithBody(
                    {
                      name: 'Untitled ' + kindNames[choice.blank].toLowerCase(),
                      kind: choice.blank,
                      parent,
                    },
                    call,
                  )
            onCreated(x)
          } catch (e) {
            setError((e as Error).message || 'Couldn’t create the file')
          } finally {
            setBusy(false)
          }
        }}
      />
      {error && (
        <p role="alert" className="ed-note bad">
          {error}
        </p>
      )}
    </Modal>
  )
}
