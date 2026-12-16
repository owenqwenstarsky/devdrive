// Protected ranges and tabs. The server enforces protection (protectedViolations) on every save; this
// panel manages the rules. Only the file owner and a rule's editors may change or remove it.
import { useState } from 'react'
import type { ProtectedRange } from '../model/v2'
import { newId } from '../model/ids'
import { rangeLabel, resolveRange, toRangeRef } from './addresses'
import { useSheet } from './context'
import { tabListOps } from './operations'
import { current } from './selection'
import { ReadOnlyNote } from './NamedRanges'

const parseEditors = (text: string) =>
  [
    ...new Set(
      text
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ].slice(0, 500)

type Draft = {
  id: string | null
  scope: 'range' | 'tab'
  description: string
  editors: string
  warningOnly: boolean
}

export function ProtectedPanel() {
  const ctx = useSheet()
  const { tab } = ctx
  const editable = !ctx.readOnly
  const sel = current(ctx.selection)
  const [draft, setDraft] = useState<Draft | null>(null)
  const canManage = (p: ProtectedRange) => ctx.owner || p.editors.includes(ctx.user)

  function save() {
    if (!draft) return
    const existing = draft.id ? tab.protected.find((p) => p.id === draft.id) : undefined
    const editors = parseEditors(draft.editors)
    // The person creating a rule can always keep editing it (the owner is always allowed anyway).
    if (!ctx.owner && !editors.includes(ctx.user)) editors.unshift(ctx.user)
    const id = draft.id ?? newId('pr')
    const value: ProtectedRange = {
      id,
      ...(draft.scope === 'range' ? { range: existing?.range ?? toRangeRef(tab, sel) } : {}),
      editors,
      description: draft.description.trim().slice(0, 500),
      ...(draft.warningOnly ? { warningOnly: true } : {}),
    }
    if (
      ctx.apply(
        tabListOps(ctx.file, tab.id, 'protected', id, value),
        existing ? 'Edit protection' : 'Protect range',
      )
    )
      setDraft(null)
  }

  return (
    <section className="sp" aria-labelledby="sp-pr-h">
      <h3 id="sp-pr-h" className="sp-h">
        Protected ranges
      </h3>
      {!editable && <ReadOnlyNote reason={ctx.readOnlyReason} />}
      <p className="sp-muted">
        Protected cells can be changed only by the file owner and the people listed. Changes by anyone
        else are rejected when saved.
      </p>
      {editable && !draft && (
        <button
          type="button"
          className="sp-btn sp-primary"
          onClick={() =>
            setDraft({ id: null, scope: 'range', description: '', editors: '', warningOnly: false })
          }
        >
          Add protection
        </button>
      )}
      {draft && (
        <form
          className="sp-stack"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          {!draft.id && (
            <fieldset className="sp-fieldset">
              <legend>Protect</legend>
              <label className="sp-check">
                <input
                  type="radio"
                  name="sp-pr-scope"
                  checked={draft.scope === 'range'}
                  onChange={() => setDraft({ ...draft, scope: 'range' })}
                />
                Selected range {rangeLabel(undefined, sel)}
              </label>
              <label className="sp-check">
                <input
                  type="radio"
                  name="sp-pr-scope"
                  checked={draft.scope === 'tab'}
                  onChange={() => setDraft({ ...draft, scope: 'tab' })}
                />
                Whole tab {tab.name}
              </label>
            </fieldset>
          )}
          <label className="sp-field">
            <span>Description</span>
            <input
              value={draft.description}
              placeholder="Tax rates — finance only"
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
          </label>
          <label className="sp-field">
            <span>Who else can edit (user IDs, comma separated)</span>
            <input
              value={draft.editors}
              spellCheck={false}
              onChange={(e) => setDraft({ ...draft, editors: e.target.value })}
            />
          </label>
          <label className="sp-check">
            <input
              type="checkbox"
              checked={draft.warningOnly}
              onChange={(e) => setDraft({ ...draft, warningOnly: e.target.checked })}
            />
            Only show a warning when editing (do not block)
          </label>
          <div className="sp-row">
            <span className="sp-grow" />
            <button type="button" className="sp-btn" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button type="submit" className="sp-btn sp-primary">
              {draft.id ? 'Save' : 'Protect'}
            </button>
          </div>
        </form>
      )}
      {tab.protected.length === 0 ? (
        <p className="sp-muted">Nothing on this tab is protected.</p>
      ) : (
        <ul className="sp-list" aria-label="Protected ranges">
          {tab.protected.map((p) => {
            const r = p.range ? resolveRange(tab, p.range) : null
            const label = p.range ? (r ? rangeLabel(undefined, r) : '#REF!') : 'Whole tab'
            const manage = editable && canManage(p)
            return (
              <li key={p.id} className="sp-item">
                <button
                  type="button"
                  className="sp-link sp-grow"
                  disabled={!!p.range && !r}
                  onClick={() => r && ctx.select(r)}
                >
                  <strong>{label}</strong>{' '}
                  <span className="sp-muted">{p.description || 'No description'}</span>
                  <span className="sp-muted">
                    {' · '}
                    {p.warningOnly
                      ? 'warning only'
                      : p.editors.length
                        ? 'editors: ' + p.editors.join(', ')
                        : 'owner only'}
                  </span>
                </button>
                {editable && (
                  <span className="sp-actions">
                    <button
                      type="button"
                      className="sp-btn"
                      disabled={!manage}
                      title={
                        manage ? undefined : 'Only the owner and this range’s editors can change it'
                      }
                      onClick={() =>
                        setDraft({
                          id: p.id,
                          scope: p.range ? 'range' : 'tab',
                          description: p.description,
                          editors: p.editors.join(', '),
                          warningOnly: !!p.warningOnly,
                        })
                      }
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="sp-btn"
                      disabled={!manage}
                      title={
                        manage ? undefined : 'Only the owner and this range’s editors can remove it'
                      }
                      onClick={() =>
                        ctx.apply(
                          tabListOps(ctx.file, tab.id, 'protected', p.id, undefined),
                          'Remove protection',
                        )
                      }
                    >
                      Remove
                    </button>
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
