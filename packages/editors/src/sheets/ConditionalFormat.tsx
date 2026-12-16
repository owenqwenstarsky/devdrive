// Ordered conditional formatting rules for the current tab. Earlier rules win; "stop" ends evaluation.
import { useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import type { ConditionalRule } from '../model/v2'
import { newId } from '../model/ids'
import { rangeLabel, resolveRange, toRangeRef } from './addresses'
import { useSheet } from './context'
import { reorderRuleOps, tabListOps } from './operations'
import { current } from './selection'
import { parseRangeInput, ReadOnlyNote } from './NamedRanges'

type RuleType = ConditionalRule['rule']['type']
const TYPES: { value: RuleType; label: string; n: number }[] = [
  { value: 'gt', label: 'Greater than', n: 1 },
  { value: 'gte', label: 'Greater than or equal to', n: 1 },
  { value: 'lt', label: 'Less than', n: 1 },
  { value: 'lte', label: 'Less than or equal to', n: 1 },
  { value: 'eq', label: 'Is equal to', n: 1 },
  { value: 'ne', label: 'Is not equal to', n: 1 },
  { value: 'between', label: 'Is between', n: 2 },
  { value: 'contains', label: 'Text contains', n: 1 },
  { value: 'startsWith', label: 'Text starts with', n: 1 },
  { value: 'endsWith', label: 'Text ends with', n: 1 },
  { value: 'empty', label: 'Is empty', n: 0 },
  { value: 'notEmpty', label: 'Is not empty', n: 0 },
  { value: 'duplicate', label: 'Duplicate values', n: 0 },
  { value: 'unique', label: 'Unique values', n: 0 },
  { value: 'formula', label: 'Custom formula is true', n: 1 },
  { value: 'scale', label: 'Color scale', n: 0 },
]

export function describeConditional(rule: ConditionalRule) {
  const t = TYPES.find((x) => x.value === rule.rule.type)
  if (!t) return rule.rule.type
  if (rule.rule.type === 'scale') return 'Color scale (' + (rule.scale?.length ?? 2) + ' colors)'
  const vals = rule.rule.values.slice(0, t.n)
  return t.label + (vals.length ? ' ' + vals.join(' and ') : '')
}

type Draft = {
  id: string | null
  range: string
  type: RuleType
  values: string[]
  color: string
  fill: string
  useColor: boolean
  useFill: boolean
  bold: boolean
  italic: boolean
  strike: boolean
  scale: string[]
  stop: boolean
}

function blank(range: string): Draft {
  return {
    id: null,
    range,
    type: 'gt',
    values: ['', ''],
    color: '#1f1f1f',
    fill: '#ffe8a3',
    useColor: false,
    useFill: true,
    bold: false,
    italic: false,
    strike: false,
    scale: ['#f8696b', '#ffeb84', '#63be7b'],
    stop: false,
  }
}

export function ConditionalPanel() {
  const ctx = useSheet()
  const { tab } = ctx
  const editable = !ctx.readOnly
  const selLabel = rangeLabel(undefined, current(ctx.selection))
  const [draft, setDraft] = useState<Draft | null>(null)
  const [threeColors, setThreeColors] = useState(true)
  const [error, setError] = useState('')
  const set = (patch: Partial<Draft>) => draft && setDraft({ ...draft, ...patch })

  function edit(rule: ConditionalRule) {
    const r = resolveRange(tab, rule.range)
    setThreeColors((rule.scale?.length ?? 3) === 3)
    setDraft({
      ...blank(r ? rangeLabel(undefined, r) : ''),
      id: rule.id,
      type: rule.rule.type,
      values: [...rule.rule.values, '', ''].slice(0, 2),
      color: rule.style.color ?? '#1f1f1f',
      fill: rule.style.fill ?? '#ffe8a3',
      useColor: !!rule.style.color,
      useFill: !!rule.style.fill,
      bold: !!rule.style.bold,
      italic: !!rule.style.italic,
      strike: !!rule.style.strike,
      scale: rule.scale?.length ? [...rule.scale, '#63be7b', '#63be7b'].slice(0, 3) : blank('').scale,
      stop: !!rule.stop,
    })
  }
  function save() {
    if (!draft) return
    const r = parseRangeInput(ctx.file, tab.id, draft.range)
    if ('error' in r) return setError(r.error)
    if (r.tabId !== tab.id) return setError('Rules apply to cells on this tab.')
    const def = TYPES.find((t) => t.value === draft.type)!
    const values = draft.values.slice(0, def.n).map((v) => v.trim())
    if (values.some((v) => !v)) return setError(def.n === 2 ? 'Enter both values.' : 'Enter a value.')
    if (draft.type === 'formula' && !values[0].startsWith('=')) values[0] = '=' + values[0]
    const scale =
      draft.type === 'scale' ? (threeColors ? draft.scale : [draft.scale[0], draft.scale[2]]) : undefined
    const style: ConditionalRule['style'] = {}
    if (draft.type !== 'scale') {
      if (draft.useColor) style.color = draft.color
      if (draft.useFill) style.fill = draft.fill
      if (draft.bold) style.bold = true
      if (draft.italic) style.italic = true
      if (draft.strike) style.strike = true
      if (!Object.keys(style).length) return setError('Choose at least one format to apply.')
    }
    setError('')
    const id = draft.id ?? newId('cf')
    const rule: ConditionalRule = {
      id,
      range: toRangeRef(tab, r.rect),
      rule: { type: draft.type, values },
      style,
      ...(scale ? { scale } : {}),
      ...(draft.stop ? { stop: true } : {}),
    }
    if (
      ctx.apply(
        tabListOps(ctx.file, tab.id, 'conditional', id, rule),
        draft.id ? 'Edit conditional format' : 'Add conditional format',
      )
    )
      setDraft(null)
  }

  const def = draft ? TYPES.find((t) => t.value === draft.type) : undefined
  return (
    <section className="sp" aria-labelledby="sp-cf-h">
      <h3 id="sp-cf-h" className="sp-h">
        Conditional formatting
      </h3>
      {!editable && <ReadOnlyNote reason={ctx.readOnlyReason} />}
      {!draft && editable && (
        <button type="button" className="sp-btn sp-primary" onClick={() => setDraft(blank(selLabel))}>
          Add rule for {selLabel}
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
          <label className="sp-field">
            <span>Apply to range</span>
            <input
              value={draft.range}
              spellCheck={false}
              onChange={(e) => set({ range: e.target.value })}
            />
          </label>
          <label className="sp-field">
            <span>Format cells if</span>
            <select value={draft.type} onChange={(e) => set({ type: e.target.value as RuleType })}>
              {TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          {def &&
            Array.from({ length: def.n }, (_, i) => (
              <label key={i} className="sp-field">
                <span>
                  {draft.type === 'formula'
                    ? 'Formula (relative to the top-left cell)'
                    : i === 0
                      ? 'Value'
                      : 'And'}
                </span>
                <input
                  value={draft.values[i] ?? ''}
                  placeholder={draft.type === 'formula' ? '=B2>C2' : ''}
                  spellCheck={false}
                  onChange={(e) =>
                    set({ values: draft.values.map((v, j) => (j === i ? e.target.value : v)) })
                  }
                />
              </label>
            ))}
          {draft.type === 'scale' ? (
            <fieldset className="sp-fieldset">
              <legend>Colors (lowest to highest)</legend>
              <label className="sp-check">
                <input
                  type="checkbox"
                  checked={threeColors}
                  onChange={(e) => setThreeColors(e.target.checked)}
                />
                Use a midpoint color
              </label>
              {(threeColors ? [0, 1, 2] : [0, 2]).map((i) => (
                <label key={i} className="sp-color-row">
                  <input
                    type="color"
                    value={draft.scale[i]}
                    onChange={(e) =>
                      set({ scale: draft.scale.map((c, j) => (j === i ? e.target.value : c)) })
                    }
                  />
                  <span>{i === 0 ? 'Minimum' : i === 1 ? 'Midpoint' : 'Maximum'}</span>
                </label>
              ))}
            </fieldset>
          ) : (
            <fieldset className="sp-fieldset">
              <legend>Formatting style</legend>
              <div className="sp-color-row">
                <input
                  type="checkbox"
                  aria-label="Apply fill color"
                  checked={draft.useFill}
                  onChange={(e) => set({ useFill: e.target.checked })}
                />
                <input
                  type="color"
                  aria-label="Fill color"
                  value={draft.fill}
                  onChange={(e) => set({ fill: e.target.value, useFill: true })}
                />
                <span>Fill</span>
              </div>
              <div className="sp-color-row">
                <input
                  type="checkbox"
                  aria-label="Apply text color"
                  checked={draft.useColor}
                  onChange={(e) => set({ useColor: e.target.checked })}
                />
                <input
                  type="color"
                  aria-label="Text color"
                  value={draft.color}
                  onChange={(e) => set({ color: e.target.value, useColor: true })}
                />
                <span>Text</span>
              </div>
              <div className="sp-row">
                <label className="sp-check">
                  <input
                    type="checkbox"
                    checked={draft.bold}
                    onChange={(e) => set({ bold: e.target.checked })}
                  />
                  Bold
                </label>
                <label className="sp-check">
                  <input
                    type="checkbox"
                    checked={draft.italic}
                    onChange={(e) => set({ italic: e.target.checked })}
                  />
                  Italic
                </label>
                <label className="sp-check">
                  <input
                    type="checkbox"
                    checked={draft.strike}
                    onChange={(e) => set({ strike: e.target.checked })}
                  />
                  Strikethrough
                </label>
              </div>
              <div
                className="sp-cf-preview"
                style={{
                  color: draft.useColor ? draft.color : undefined,
                  background: draft.useFill ? draft.fill : undefined,
                  fontWeight: draft.bold ? 700 : undefined,
                  fontStyle: draft.italic ? 'italic' : undefined,
                  textDecoration: draft.strike ? 'line-through' : undefined,
                }}
              >
                Preview 1,234
              </div>
            </fieldset>
          )}
          <label className="sp-check">
            <input
              type="checkbox"
              checked={draft.stop}
              onChange={(e) => set({ stop: e.target.checked })}
            />
            Stop evaluating later rules when this one matches
          </label>
          {error && (
            <p className="sp-error" role="alert">
              {error}
            </p>
          )}
          <div className="sp-row">
            <span className="sp-grow" />
            <button type="button" className="sp-btn" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button type="submit" className="sp-btn sp-primary">
              {draft.id ? 'Save rule' : 'Add rule'}
            </button>
          </div>
        </form>
      )}
      <h4 className="sp-h4">Rules on this tab (first match wins)</h4>
      {tab.conditional.length === 0 ? (
        <p className="sp-muted">No conditional formatting rules.</p>
      ) : (
        <ol className="sp-list" aria-label="Conditional formatting rules">
          {tab.conditional.map((rule, i) => {
            const r = resolveRange(tab, rule.range)
            return (
              <li key={rule.id} className="sp-item">
                <span
                  className="sp-swatch"
                  aria-hidden="true"
                  style={{
                    background: rule.scale?.length
                      ? 'linear-gradient(90deg,' + rule.scale.join(',') + ')'
                      : (rule.style.fill ?? 'transparent'),
                    color: rule.style.color,
                  }}
                >
                  {rule.scale?.length ? '' : 'Aa'}
                </span>
                <button
                  type="button"
                  className="sp-link sp-grow"
                  disabled={!r}
                  onClick={() => r && ctx.select(r)}
                >
                  <strong>{r ? rangeLabel(undefined, r) : '#REF!'}</strong>{' '}
                  <span className="sp-muted">
                    {describeConditional(rule)}
                    {rule.stop ? ' · stop' : ''}
                  </span>
                </button>
                {editable && (
                  <span className="sp-actions">
                    <button
                      type="button"
                      className="sp-btn"
                      aria-label="Move rule up"
                      disabled={i === 0}
                      onClick={() =>
                        ctx.apply(reorderRuleOps(ctx.file, tab.id, rule.id, i - 1), 'Reorder rules')
                      }
                    >
                      <ArrowUp size={14} />
                    </button>
                    <button
                      type="button"
                      className="sp-btn"
                      aria-label="Move rule down"
                      disabled={i === tab.conditional.length - 1}
                      onClick={() =>
                        ctx.apply(reorderRuleOps(ctx.file, tab.id, rule.id, i + 1), 'Reorder rules')
                      }
                    >
                      <ArrowDown size={14} />
                    </button>
                    <button type="button" className="sp-btn" onClick={() => edit(rule)}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="sp-btn"
                      onClick={() =>
                        ctx.apply(
                          tabListOps(ctx.file, tab.id, 'conditional', rule.id, undefined),
                          'Remove conditional format',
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
        </ol>
      )}
    </section>
  )
}
