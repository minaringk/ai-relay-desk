// 모델별 가격표 (USD / 1M tokens). 앱 설정에서 JSON으로 편집 가능. 키는 "providerId:model", "model", 또는 "접두사*".
export type PriceTable = Record<string, { input: number; output: number }>

/** 기본값은 참고용 추정치 — 실제 가격은 각 사 가격 페이지를 확인해 설정에서 수정할 것 */
export const DEFAULT_PRICES: PriceTable = {
  'claude-opus*': { input: 15, output: 75 },
  'claude-sonnet*': { input: 3, output: 15 },
  'claude-haiku*': { input: 1, output: 5 },
  'claude-fable*': { input: 5, output: 25 },
  'gpt-5-mini*': { input: 0.25, output: 2 },
  'gpt-5-nano*': { input: 0.05, output: 0.4 },
  'gpt-5*': { input: 1.25, output: 10 },
  'gpt-4o-mini*': { input: 0.15, output: 0.6 },
  'gpt-4o*': { input: 2.5, output: 10 },
  'gemini-*-pro*': { input: 1.25, output: 10 },
  'gemini-*-flash-lite*': { input: 0.1, output: 0.4 },
  'gemini-*-flash*': { input: 0.3, output: 2.5 },
  // CLI 에이전트는 구독 요금제 → 토큰당 비용 0 (원하면 실제 단가로 바꿔 추정 가능)
  'claude-cli:*': { input: 0, output: 0 },
  'codex-cli:*': { input: 0, output: 0 },
  'gemini-cli:*': { input: 0, output: 0 },
  'antigravity-cli:*': { input: 0, output: 0 },
  'mock*:*': { input: 1, output: 2 },
  'ollama:*': { input: 0, output: 0 },
  'lmstudio:*': { input: 0, output: 0 }
}

function globToRegex(g: string): RegExp {
  return new RegExp('^' + g.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')
}

/** ref = "providerId:model". 정확히 일치 → model 일치 → 와일드카드(구체적인 패턴 우선) 순으로 찾는다 */
export function findPrice(table: PriceTable, ref: string): { input: number; output: number } | undefined {
  if (table[ref]) return table[ref]
  const model = ref.slice(ref.indexOf(':') + 1)
  if (table[model]) return table[model]
  const globs = Object.keys(table)
    .filter((k) => k.includes('*'))
    .sort((a, b) => b.replace(/\*/g, '').length - a.replace(/\*/g, '').length)
  for (const g of globs) {
    const re = globToRegex(g)
    if (re.test(ref) || re.test(model)) return table[g]
  }
  return undefined
}

export function estimateCost(table: PriceTable, ref: string, input: number, output: number): number {
  const p = findPrice(table, ref)
  if (!p) return 0
  return (input * p.input + output * p.output) / 1_000_000
}
