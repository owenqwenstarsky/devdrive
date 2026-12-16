// Themes: preset fonts and colors, and a custom editor. Applying a theme only replaces file.theme;
// everything without explicit styling follows it, explicit overrides are untouched.
import { Check } from 'lucide-react'
import type { Op } from '../model/ops'
import { defaultTheme } from '../model/defaults'
import type { SlidesFile, Theme } from '../model/v2'
import { applyTheme } from './edits'
import { Row, Section } from './controls'

export const fontChoices: { label: string; value: string }[] = [
  { label: 'Geist', value: 'Geist, system-ui, sans-serif' },
  { label: 'System sans', value: 'system-ui, -apple-system, Segoe UI, sans-serif' },
  { label: 'Helvetica', value: 'Helvetica Neue, Helvetica, Arial, sans-serif' },
  { label: 'Avenir', value: 'Avenir Next, Avenir, Segoe UI, sans-serif' },
  { label: 'Georgia', value: 'Georgia, Times New Roman, serif' },
  { label: 'Palatino', value: 'Palatino, Iowan Old Style, Book Antiqua, serif' },
  { label: 'Monospace', value: 'Geist Mono, ui-monospace, Menlo, Consolas, monospace' },
]

export const themePresets = (): Theme[] => [
  defaultTheme(),
  {
    id: 'theme-midnight',
    name: 'Midnight',
    fonts: { heading: fontChoices[0].value, body: fontChoices[0].value },
    colors: {
      background: '#11131a',
      text: '#e6e8ef',
      heading: '#ffffff',
      accent: '#ff762f',
      accent2: '#7aa2ff',
      accent3: '#5ad1a0',
      muted: '#9aa0ad',
    },
  },
  {
    id: 'theme-ocean',
    name: 'Ocean',
    fonts: { heading: fontChoices[3].value, body: fontChoices[3].value },
    colors: {
      background: '#f3f8fb',
      text: '#18324a',
      heading: '#0b2540',
      accent: '#0e7c9b',
      accent2: '#2f6fdf',
      accent3: '#f0a202',
      muted: '#5f7488',
    },
  },
  {
    id: 'theme-forest',
    name: 'Forest',
    fonts: { heading: fontChoices[4].value, body: fontChoices[1].value },
    colors: {
      background: '#f7f5ee',
      text: '#22301f',
      heading: '#1b3a2a',
      accent: '#2f7d4f',
      accent2: '#c4762b',
      accent3: '#6b8f3a',
      muted: '#6a6f62',
    },
  },
  {
    id: 'theme-mono',
    name: 'Mono',
    fonts: { heading: fontChoices[2].value, body: fontChoices[2].value },
    colors: {
      background: '#ffffff',
      text: '#222222',
      heading: '#000000',
      accent: '#222222',
      accent2: '#666666',
      accent3: '#999999',
      muted: '#777777',
    },
  },
  {
    id: 'theme-sunset',
    name: 'Sunset',
    fonts: { heading: fontChoices[5].value, body: fontChoices[1].value },
    colors: {
      background: '#fff4ec',
      text: '#3b2420',
      heading: '#5a1e12',
      accent: '#e4572e',
      accent2: '#f3a712',
      accent3: '#a8c686',
      muted: '#8a6f68',
    },
  },
]

const colorKeys: { key: keyof Theme['colors']; label: string }[] = [
  { key: 'background', label: 'Background' },
  { key: 'heading', label: 'Headings' },
  { key: 'text', label: 'Text' },
  { key: 'muted', label: 'Muted text' },
  { key: 'accent', label: 'Accent 1' },
  { key: 'accent2', label: 'Accent 2' },
  { key: 'accent3', label: 'Accent 3' },
]

function Swatch({ theme }: { theme: Theme }) {
  return (
    <span className="sl-theme-swatch" style={{ background: theme.colors.background }}>
      <b style={{ color: theme.colors.heading, fontFamily: theme.fonts.heading }}>Aa</b>
      <span>
        {[theme.colors.accent, theme.colors.accent2, theme.colors.accent3].map((c, i) => (
          <i key={i} style={{ background: c }} />
        ))}
      </span>
    </span>
  )
}

export function ThemePanel({
  file,
  readOnly,
  commit,
}: {
  file: SlidesFile
  readOnly: boolean
  commit: (ops: Op[], label: string, group?: string) => void
}) {
  const theme = file.theme
  const update = (patch: Partial<Theme>, label: string, group?: string) =>
    commit(
      applyTheme(file, {
        ...theme,
        ...patch,
        id: theme.id.startsWith('theme-custom') ? theme.id : 'theme-custom',
        name: patch.name ?? (theme.name.endsWith('(custom)') ? theme.name : theme.name + ' (custom)'),
      }),
      label,
      group,
    )
  return (
    <div className="sl-panel">
      <Section title="Themes">
        <ul className="sl-theme-list" role="list">
          {themePresets().map((t) => {
            const on = JSON.stringify(t) === JSON.stringify(theme)
            return (
              <li key={t.id}>
                <button
                  type="button"
                  disabled={readOnly}
                  aria-pressed={on}
                  onClick={() => commit(applyTheme(file, t), 'Apply theme ' + t.name)}
                >
                  <Swatch theme={t} />
                  <span>{t.name}</span>
                  {on && <Check size={14} />}
                </button>
              </li>
            )
          })}
        </ul>
        <small>Text and shapes you colored or styled yourself keep their formatting.</small>
      </Section>
      <Section title="Fonts">
        <Row label="Headings">
          <select
            value={theme.fonts.heading}
            disabled={readOnly}
            onChange={(e) =>
              update({ fonts: { ...theme.fonts, heading: e.target.value } }, 'Heading font')
            }
          >
            {!fontChoices.some((f) => f.value === theme.fonts.heading) && (
              <option value={theme.fonts.heading}>{theme.fonts.heading.split(',')[0]}</option>
            )}
            {fontChoices.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </Row>
        <Row label="Body">
          <select
            value={theme.fonts.body}
            disabled={readOnly}
            onChange={(e) => update({ fonts: { ...theme.fonts, body: e.target.value } }, 'Body font')}
          >
            {!fontChoices.some((f) => f.value === theme.fonts.body) && (
              <option value={theme.fonts.body}>{theme.fonts.body.split(',')[0]}</option>
            )}
            {fontChoices.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </Row>
      </Section>
      <Section title="Colors">
        {colorKeys.map(({ key, label }) => (
          <Row key={key} label={label}>
            <input
              type="color"
              aria-label={label + ' color'}
              value={theme.colors[key].slice(0, 7)}
              disabled={readOnly}
              onChange={(e) =>
                update(
                  { colors: { ...theme.colors, [key]: e.target.value } },
                  'Theme color',
                  'theme-color-' + key,
                )
              }
            />
          </Row>
        ))}
      </Section>
    </div>
  )
}
