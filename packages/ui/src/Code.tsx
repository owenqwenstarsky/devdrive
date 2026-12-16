import { common, createLowlight } from 'lowlight'
import type { ReactNode } from 'react'
import { useMemo } from 'react'
const syntax = createLowlight(common)
type Token = { type: string; children?: Token[]; properties?: Record<string, unknown>; value?: string }
function render(token: Token, i: number): ReactNode {
  if (token.type === 'text') return token.value
  const names = token.properties?.className
  return (
    <span key={i} className={Array.isArray(names) ? names.join(' ') : undefined}>
      {token.children?.map(render)}
    </span>
  )
}
export function Code({ filename, text }: { filename: string; text: string }) {
  const lang = filename.toLowerCase().split('.').pop() || ''
  const content = useMemo(() => {
    if (!syntax.registered(lang) || text.length > 262144) return text
    return syntax.highlight(lang, text).children.map(render)
  }, [lang, text])
  return (
    <div className="code">
      <pre aria-hidden>
        {text
          .split('\n')
          .map((_, i) => i + 1)
          .join('\n')}
      </pre>
      <pre>{content}</pre>
    </div>
  )
}
