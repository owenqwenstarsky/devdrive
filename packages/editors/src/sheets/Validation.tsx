// Data validation rules panel and the in-cell dropdown list.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Validation } from '../model/v2'
import { newId } from '../model/ids'
import { rangeLabel, resolveRange, toRangeRef } from './addresses'
import { useSheet } from './context'
import { tabListOps } from './operations'
import { describeRule, listOptions, validationAt } from './rules'
import { current } from './selection'
import { parseRangeInput, ReadOnlyNote } from './NamedRanges'

type Rule = Validation['rule']
type RuleType = Rule['type']
type Op = NonNullable<Rule['op']>

const TYPES: { value: RuleType; label: string }[] = [
  { value: 'list', label: 'Dropdown (list of items)' },
  { value: 'range', label: 'Dropdown (from a range)' },
  { value: 'number', label: 'Number' },
  { value: 'date', label: 'Date' },
  { value: 'text', label: 'Text' },
  { value: 'checkbox', label: 'Checkbox' },
  { value: 'custom', label: 'Custom formula is true' },
]
const COMPARE: { value: Op; label: string; n: number }[] = [
  { value: 'between', label: 'is between', n: 2 },
  { value: 'notBetween', label: 'is not between', n: 2 },
  { value: 'eq', label: 'is equal to', n: 1 },
  { value: 'ne', label: 'is not equal to', n: 1 },
  { value: 'gt', label: 'is greater than', n: 1 },
  { value: 'gte', label: 'is greater than or equal to', n: 1 },
  { value: 'lt', label: 'is less than', n: 1 },
  { value: 'lte', label: 'is less than or equal to', n: 1 },
]
const TEXT_OPS: { value: Op; label: string; n: number }[] = [
  { value: 'contains', label: 'contains', n: 1 },
  { value: 'eq', label: 'is exactly', n: 1 },
  { value: 'email', label: 'is a valid email', n: 0 },
  { value: 'url', label: 'is a valid URL', n: 0 },
]

type Draft = {
  id: string | null
  type: RuleType
  op: Op
  values: string[]
  list: string
  formula: string
  strict: boolean
  dropdown: boolean
  message: string
}
const blank = (): Draft => ({
  id: null,
  type: 'list',
  op: 'between',
  values: ['', ''],
  list: '',
  formula: '',
  strict: true,
  dropdown: true,
  message: '',
})

function toRule(d: Draft): { rule?: Rule; error?: string } {
  switch (d.type) {
    case 'list': {
      const values = d.list
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean)
      if (!values.length) return { error: 'Enter at least one item, separated by commas or new lines.' }
      return { rule: { type: 'list', values: [...new Set(values)].slice(0, 1000) } }
    }
    case 'range':
      if (!d.values[0]?.trim())
        return { error: 'Enter the range holding the items, for example Lists!A2:A20.' }
      return { rule: { type: 'range', values: [d.values[0].trim()] } }
    case 'number':
    case 'date': {
      const n = COMPARE.find((c) => c.value === d.op)?.n ?? 1
      const values = d.values.slice(0, n).map((v) => v.trim())
      if (values.some((v) => !v)) return { error: 'Enter ' + (n === 2 ? 'both values.' : 'a value.') }
      return { rule: { type: d.type, op: d.op, values } }
    }
    case 'text': {
      const op = TEXT_OPS.some((t) => t.value === d.op) ? d.op : 'contains'
      const n = TEXT_OPS.find((t) => t.value === op)?.n ?? 1
      const values = d.values.slice(0, n).map((v) => v.trim())
      if (values.some((v) => !v)) return { error: 'Enter the text to check.' }
      return { rule: { type: 'text', op, values } }
    }
    case 'checkbox':
      return { rule: { type: 'checkbox' } }
    case 'custom': {
      const f = d.formula.trim()
      if (!f) return { error: 'Enter a formula, for example =B2>0.' }
      return { rule: { type: 'custom', formula: f.startsWith('=') ? f : '=' + f } }
    }
  }
}

function fromValidation(v: Validation): Draft {
  return {
    id: v.id,
    type: v.rule.type,
    op: v.rule.op ?? (v.rule.type === 'text' ? 'contains' : 'between'),
    values: [...(v.rule.values ?? []), '', ''].slice(0, 2),
    list: v.rule.type === 'list' ? (v.rule.values ?? []).join(', ') : '',
    formula: v.rule.formula ?? '',
    strict: v.strict,
    dropdown: v.dropdown ?? false,
    message: v.message ?? '',
  }
}

export function ValidationPanel() {
  const ctx = useSheet()
  const { tab } = ctx
  const editable = !ctx.readOnly
  const [draft, setDraft] = useState<Draft>(blank)
  const [error, setError] = useState('')
  const sel = current(ctx.selection)
  const editing = draft.id ? tab.validations.find((v) => v.id === draft.id) : undefined
  const target = editing ? resolveRange(tab, editing.range) : sel
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch })

  function save() {
    const { rule, error } = toRule(draft)
    if (!rule) return setError(error ?? 'Incomplete rule')
    if (rule.type === 'range') {
      const r = parseRangeInput(ctx.file, tab.id, rule.values![0])
      if ('error' in r) return setError(r.error)
    }
    setError('')
    const id = draft.id ?? newId('dv')
    const v: Validation = {
      id,
      range: editing ? editing.range : toRangeRef(tab, sel),
      rule,
      strict: draft.strict,
      ...(draft.type === 'list' || draft.type === 'range' ? { dropdown: draft.dropdown } : {}),
      ...(draft.message.trim() ? { message: draft.message.trim().slice(0, 1000) } : {}),
    }
    if (
      ctx.apply(
        tabListOps(ctx.file, tab.id, 'validations', id, v),
        editing ? 'Edit validation' : 'Add validation',
      )
    )
      setDraft(blank())
  }
  const compare = draft.type === 'text' ? TEXT_OPS : COMPARE
  const nValues =
    draft.type === 'number' || draft.type === 'date' || draft.type === 'text'
      ? (compare.find((c) => c.value === draft.op)?.n ?? 1)
      : 0

  return (
    <section className="sp" aria-labelledby="sp-dv-h">
      <h3 id="sp-dv-h" className="sp-h">
        Data validation
      </h3>
      {!editable && <ReadOnlyNote reason={ctx.readOnlyReason} />}
      {editable && (
        <form
          className="sp-stack"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <p className="sp-muted">
            {editing ? 'Editing rule for ' : 'New rule for '}
            {target ? rangeLabel(undefined, target) : '#REF!'}
          </p>
          <label className="sp-field">
            <span>Criteria</span>
            <select
              value={draft.type}
              onChange={(e) => {
                const type = e.target.value as RuleType
                set({ type, op: type === 'text' ? 'contains' : 'between' })
              }}
            >
              {TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          {draft.type === 'list' && (
            <label className="sp-field">
              <span>Items (comma or new line separated)</span>
              <textarea rows={3} value={draft.list} onChange={(e) => set({ list: e.target.value })} />
            </label>
          )}
          {draft.type === 'range' && (
            <label className="sp-field">
              <span>Range with items</span>
              <input
                value={draft.values[0]}
                placeholder="Lists!A2:A20"
                onChange={(e) => set({ values: [e.target.value, draft.values[1]] })}
              />
            </label>
          )}
          {(draft.type === 'number' || draft.type === 'date' || draft.type === 'text') && (
            <>
              <label className="sp-field">
                <span>Condition</span>
                <select value={draft.op} onChange={(e) => set({ op: e.target.value as Op })}>
                  {compare.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
              {Array.from({ length: nValues }, (_, i) => (
                <label key={i} className="sp-field">
                  <span>{i === 0 ? 'Value' : 'And'}</span>
                  <input
                    value={draft.values[i] ?? ''}
                    placeholder={draft.type === 'date' ? '2025-01-31' : ''}
                    onChange={(e) =>
                      set({ values: draft.values.map((v, j) => (j === i ? e.target.value : v)) })
                    }
                  />
                </label>
              ))}
            </>
          )}
          {draft.type === 'custom' && (
            <label className="sp-field">
              <span>Formula (relative to the top-left cell)</span>
              <input
                value={draft.formula}
                placeholder="=B2>0"
                spellCheck={false}
                onChange={(e) => set({ formula: e.target.value })}
              />
            </label>
          )}
          {(draft.type === 'list' || draft.type === 'range') && (
            <label className="sp-check">
              <input
                type="checkbox"
                checked={draft.dropdown}
                onChange={(e) => set({ dropdown: e.target.checked })}
              />
              Show dropdown in cells
            </label>
          )}
          <fieldset className="sp-fieldset">
            <legend>If the data is invalid</legend>
            <label className="sp-check">
              <input
                type="radio"
                name="sp-dv-strict"
                checked={draft.strict}
                onChange={() => set({ strict: true })}
              />
              Reject the input
            </label>
            <label className="sp-check">
              <input
                type="radio"
                name="sp-dv-strict"
                checked={!draft.strict}
                onChange={() => set({ strict: false })}
              />
              Show a warning
            </label>
          </fieldset>
          <label className="sp-field">
            <span>Help text shown for invalid input (optional)</span>
            <input value={draft.message} onChange={(e) => set({ message: e.target.value })} />
          </label>
          {error && (
            <p className="sp-error" role="alert">
              {error}
            </p>
          )}
          <div className="sp-row">
            <span className="sp-grow" />
            {draft.id && (
              <button type="button" className="sp-btn" onClick={() => setDraft(blank())}>
                Cancel
              </button>
            )}
            <button type="submit" className="sp-btn sp-primary">
              {draft.id ? 'Save rule' : 'Add rule'}
            </button>
          </div>
        </form>
      )}
      <h4 className="sp-h4">Rules on this tab</h4>
      {tab.validations.length === 0 ? (
        <p className="sp-muted">No validation rules.</p>
      ) : (
        <ul className="sp-list" aria-label="Validation rules">
          {tab.validations.map((v) => {
            const r = resolveRange(tab, v.range)
            let text: string
            try {
              text = describeRule(v.rule)
            } catch {
              text = v.rule.type
            }
            return (
              <li key={v.id} className="sp-item">
                <button
                  type="button"
                  className="sp-link sp-grow"
                  disabled={!r}
                  onClick={() => r && ctx.select(r)}
                >
                  <strong>{r ? rangeLabel(undefined, r) : '#REF!'}</strong>{' '}
                  <span className="sp-muted">{text}</span>
                  {!v.strict && <span className="sp-muted"> · warn</span>}
                </button>
                {editable && (
                  <span className="sp-actions">
                    <button type="button" className="sp-btn" onClick={() => setDraft(fromValidation(v))}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="sp-btn"
                      onClick={() =>
                        ctx.apply(
                          tabListOps(ctx.file, tab.id, 'validations', v.id, undefined),
                          'Remove validation',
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

/** In-cell dropdown for list and range validations. Arrow keys move, Enter picks, Escape closes. */
export function ListDropdown({
  r,
  c,
  onPick,
  onClose,
}: {
  r: number
  c: number
  onPick: (value: string) => void
  onClose: () => void
}) {
  const ctx = useSheet()
  const options = useMemo(() => {
    const rule = validationAt(ctx.file, ctx.tab.id, r, c)
    if (!rule) return []
    try {
      return listOptions(ctx.file, ctx.engine, ctx.tab.id, rule)
    } catch {
      return []
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.file, ctx.engine.generation, ctx.tab.id, r, c])
  const [active, setActive] = useState(0)
  const ref = useRef<HTMLUListElement>(null)
  const id = 'sp-dd-' + r + '-' + c
  useEffect(() => ref.current?.focus(), [])
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[data-active]')?.scrollIntoView?.({ block: 'nearest' })
  }, [active])
  return (
    <ul
      ref={ref}
      className="sp-dropdown"
      role="listbox"
      tabIndex={0}
      aria-label="Choose a value"
      aria-activedescendant={options.length ? id + '-' + active : undefined}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') setActive((a) => Math.min(options.length - 1, a + 1))
        else if (e.key === 'ArrowUp') setActive((a) => Math.max(0, a - 1))
        else if (e.key === 'Home') setActive(0)
        else if (e.key === 'End') setActive(options.length - 1)
        else if (e.key === 'Enter' && options[active] !== undefined) onPick(options[active])
        else if (e.key === 'Escape' || e.key === 'Tab') onClose()
        else return
        e.preventDefault()
        e.stopPropagation()
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onClose()
      }}
    >
      {options.length === 0 && (
        <li role="option" aria-selected={false} aria-disabled="true" className="sp-muted">
          No items
        </li>
      )}
      {options.map((o, i) => (
        <li
          key={o + i}
          id={id + '-' + i}
          role="option"
          aria-selected={i === active}
          data-active={i === active || undefined}
          onPointerEnter={() => setActive(i)}
          onPointerDown={(e) => {
            e.preventDefault()
            onPick(o)
          }}
        >
          {o || '(Blank)'}
        </li>
      ))}
    </ul>
  )
}
