export const address = (c: number, r: number) => String.fromCharCode(65 + c) + (r + 1)
export function calculator(cells: Record<string, string>) {
  const cache = new Map<string, number>(),
    stack = new Set<string>()
  function evaluate(key: string): number {
    if (cache.has(key)) return cache.get(key)!
    if (stack.has(key) || stack.size > 120) throw Error('#CYCLE')
    stack.add(key)
    try {
      const value = cells[key] || ''
      const n = value.startsWith('=') ? parse(value.slice(1)) : Number(value)
      if (!Number.isFinite(n)) throw Error('#VALUE')
      cache.set(key, n)
      return n
    } finally {
      stack.delete(key)
    }
  }
  function parse(raw: string) {
    if (raw.length > 500) throw Error('#LIMIT')
    const tokens =
      raw
        .toUpperCase()
        .replace(/\s/g, '')
        .match(/[A-Z]+\d*|\d+\.?\d*|./g) || []
    let i = 0
    function match(t: string) {
      if (tokens[i] === t) {
        i++
        return true
      }
      return false
    }
    function expect(t: string) {
      if (!match(t)) throw Error('#ERROR')
    }
    function factor(): number {
      if (match('-')) return -factor()
      if (match('(')) {
        const n = sum()
        expect(')')
        return n
      }
      const t = tokens[i++]
      if (/^\d/.test(t)) return Number(t)
      if (/^[A-Z]\d+$/.test(t)) return evaluate(t)
      if (!['SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT'].includes(t)) throw Error('#ERROR')
      expect('(')
      const nums: number[] = []
      do {
        if (tokens[i + 1] === ':') {
          const a = tokens[i],
            b = tokens[i + 2]
          i += 3
          if (![a, b].every((v) => /^[A-Z][1-9]\d{0,2}$/.test(v))) throw Error('#REF')
          for (let c = a.charCodeAt(0); c <= b.charCodeAt(0); c++)
            for (let r = +a.slice(1); r <= +b.slice(1); r++) {
              const k = String.fromCharCode(c) + r
              if (cells[k] && (cells[k].startsWith('=') || Number.isFinite(+cells[k])))
                nums.push(evaluate(k))
            }
        } else nums.push(sum())
      } while (match(','))
      expect(')')
      const total = nums.reduce((a, b) => a + b, 0)
      return {
        SUM: total,
        AVERAGE: total / nums.length,
        MIN: Math.min(...nums),
        MAX: Math.max(...nums),
        COUNT: nums.length,
      }[t]!
    }
    function product() {
      let n = factor()
      while (i < tokens.length) {
        if (match('*')) n *= factor()
        else if (match('/')) n /= factor()
        else break
      }
      return n
    }
    function sum() {
      let n = product()
      while (i < tokens.length) {
        if (match('+')) n += product()
        else if (match('-')) n -= product()
        else break
      }
      return n
    }
    const n = sum()
    if (i !== tokens.length) throw Error('#ERROR')
    return n
  }
  return (key: string) => {
    if (!cells[key]?.startsWith('=')) return cells[key] || ''
    try {
      return String(evaluate(key))
    } catch (e) {
      return (e as Error).message
    }
  }
}
