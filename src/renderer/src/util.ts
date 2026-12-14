import type { ProviderStatus } from './api'

const BRAND_COLORS: Record<string, string> = {
  Anthropic: '#d97757',
  OpenAI: '#10a37f',
  Google: '#4285f4',
  '호환': '#9b6bdf',
  Mock: '#8a8f98'
}

/** 모델 참조 → 색 (브랜드 기반, 같은 브랜드 안에서는 모델명으로 명도 변화) */
export function modelColor(ref: string | undefined, providers: ProviderStatus[]): string {
  if (!ref) return '#8a8f98'
  const pid = ref.split(':')[0]
  const brand = providers.find((p) => p.id === pid)?.brand ?? 'Mock'
  const base = BRAND_COLORS[brand] ?? '#8a8f98'
  if (brand !== '호환' && brand !== 'Mock') return base
  let h = 0
  for (const c of ref) h = (h * 31 + c.charCodeAt(0)) % 360
  return `hsl(${h} 50% 40%)`
}

export function modelLabel(ref: string | undefined): string {
  if (!ref) return '?'
  const i = ref.indexOf(':')
  return i < 0 ? ref : `${ref.slice(i + 1)} · ${ref.slice(0, i)}`
}

export function uid(): string {
  return crypto.randomUUID()
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M'
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k'
  return String(n)
}
