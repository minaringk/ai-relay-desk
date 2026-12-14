// 포인트색 (설정에서 바꿀 수 있음). 첫 화면에서 기본색이 번쩍이지 않도록 localStorage에도 기억해 둔다.
export const DEFAULT_ACCENT = '#ff6fae'

export const ACCENT_PRESETS: { name: string; color: string }[] = [
  { name: '핑크', color: '#ff6fae' },
  { name: '라임', color: '#c8f53a' },
  { name: '하늘', color: '#5cc8ff' },
  { name: '라벤더', color: '#b69cff' },
  { name: '주황', color: '#ff9a4d' },
  { name: '민트', color: '#4fe0b0' }
]

const KEY = 'relay.accent'

export function isHexColor(c: unknown): c is string {
  return typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c)
}

/** 포인트색 위 글자색: 밝은 색이면 짙은 잉크, 어두운 색이면 흰색 */
export function inkFor(hex: string): string {
  const n = parseInt(hex.slice(1), 16)
  const lin = (v: number) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
  return L > 0.35 ? '#111418' : '#ffffff'
}

export function applyAccent(color: string | undefined): void {
  const c = isHexColor(color) ? color : DEFAULT_ACCENT
  const root = document.documentElement.style
  root.setProperty('--accent', c)
  root.setProperty('--accent-ink', inkFor(c))
  try {
    localStorage.setItem(KEY, c)
  } catch {
    /* 저장 못 해도 동작에는 지장 없음 */
  }
}

/** 앱 시작 직후: 마지막으로 쓴 색을 먼저 칠해 둔다 (설정은 나중에 비동기로 읽힘) */
export function applyStoredAccent(): void {
  let c: string | null = null
  try {
    c = localStorage.getItem(KEY)
  } catch {
    /* 무시 */
  }
  applyAccent(c ?? undefined)
}
