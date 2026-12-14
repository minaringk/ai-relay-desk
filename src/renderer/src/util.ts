import type { ProviderStatus } from './api'

// 회사 고유색 계열 (Anthropic 주황, OpenAI 초록, Google 파랑). 같은 회사 모델끼리는 명도·채도로 구분
const BRAND_HUES: Record<string, number> = { Anthropic: 16, OpenAI: 162, Google: 217, Cursor: 280, GitHub: 250 }

function hash(s: string): number {
  let x = 2166136261
  for (const c of s) x = Math.imul(x ^ c.charCodeAt(0), 16777619)
  return x >>> 0
}

/**
 * 모델 참조 → 배지 색. 같은 회사의 모델끼리 섞어 쓰는 경우(Opus 작업 + Sonnet 리뷰 등)를 위해
 * 브랜드 색조는 유지하고 모델마다 명도/채도를 다르게 한다. 그 밖의 프로바이더는 참조 전체로 색조를 정한다.
 */
export function modelColor(ref: string | undefined, providers: ProviderStatus[]): string {
  if (!ref) return '#8a8f98'
  const pid = ref.split(':')[0]
  const brand = providers.find((p) => p.id === pid)?.brand ?? ''
  const h = hash(ref)
  const hue = BRAND_HUES[brand]
  if (hue !== undefined) {
    // 프로바이더 모델 목록에서의 순서로 명도를 정해 같은 프로바이더 모델끼리 겹치지 않게
    const models = providers.find((p) => p.id === pid)?.models ?? []
    const i = models.indexOf(ref.slice(pid.length + 1))
    const step = i >= 0 ? i : h % 6
    const light = [36, 48, 26, 42, 52, 31][step % 6]
    const sat = [62, 48, 70, 40, 55, 66][step % 6]
    return `hsl(${hue + (step % 2 ? 8 : -4)} ${sat}% ${light}%)`
  }
  return `hsl(${Math.round((h % 997) * 137.508) % 360} 50% 40%)`
}

export function modelLabel(ref: string | undefined): string {
  if (!ref) return '?'
  const i = ref.indexOf(':')
  return i < 0 ? ref : `${ref.slice(i + 1)} · ${ref.slice(0, i)}`
}

/** 초기화까지 남은 시간: "3시간 12분 후", "2일 후" */
export function fmtUntil(ms: number | undefined, now = Date.now()): string {
  if (!ms) return ''
  const d = ms - now
  if (d <= 0) return '초기화됨'
  const m = Math.round(d / 60_000)
  if (m < 60) return `${m}분 후`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}시간 ${m % 60}분 후`
  return `${Math.floor(h / 24)}일 ${h % 24}시간 후`
}

/**
 * 입력창 Enter 처리: Enter = 전송, Shift+Enter = 줄바꿈.
 * 한글 조합 중(IME)에 누른 Enter는 글자 확정이므로 전송하지 않는다.
 */
export function enterToSend(e: { key: string; shiftKey: boolean; altKey: boolean; nativeEvent: KeyboardEvent; preventDefault(): void }, send: () => void): void {
  if (e.key !== 'Enter' || e.shiftKey || e.altKey) return
  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
  e.preventDefault()
  send()
}

export function uid(): string {
  return crypto.randomUUID()
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M'
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k'
  return String(n)
}
