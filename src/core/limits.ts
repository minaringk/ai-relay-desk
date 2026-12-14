// 구독 잔여량(사용 한도) — 순수 파서. 인증 파일·토큰은 읽지 않고 CLI가 스스로 내놓는 정보만 쓴다.
//  - claude: `-p --output-format stream-json` 출력의 rate_limit_event (실행할 때마다 갱신)
//  - codex: codex가 남기는 세션 기록(rollout-*.jsonl)의 token_count 이벤트 rate_limits
//  - agy: `agy usage --json` (쿼터를 쓰지 않는 조회)

export interface LimitWindow {
  /** 원본 키 (five_hour, seven_day, weekly, 5h …) */
  key: string
  /** 화면 표시용 (5시간, 주간 …) */
  label: string
  /** 사용률 0~100. 알 수 없으면 undefined */
  usedPct?: number
  /** 초기화 시각 (ms) */
  resetsAt?: number
  /** 한도 도달 여부 등 원본 상태 */
  status?: 'ok' | 'warn' | 'out'
  disabled?: boolean
}

export interface LimitGroup {
  /** 모델군 이름 (agy: "Gemini Models" 등). 하나뿐이면 비움 */
  name?: string
  windows: LimitWindow[]
}

export type LimitSource = 'claude-stream' | 'codex-session' | 'agy-usage' | 'copilot-api'

export interface AccountLimits {
  providerId: string
  source: LimitSource
  groups: LimitGroup[]
  plan?: string
  /** 이 정보가 관찰된 시각 (ms) */
  updatedAt: number
  error?: string
}

const pct = (v: number) => Math.max(0, Math.min(100, Math.round(v * 10) / 10))
const secToMs = (v: unknown) => (typeof v === 'number' && v > 0 ? (v < 1e12 ? v * 1000 : v) : undefined)

export function windowLabel(key: string, minutes?: number): string {
  const k = key.toLowerCase()
  if (minutes) {
    if (minutes === 300) return '5시간'
    if (minutes === 10080) return '주간'
    if (minutes % 1440 === 0) return `${minutes / 1440}일`
    if (minutes % 60 === 0) return `${minutes / 60}시간`
    return `${minutes}분`
  }
  if (/^(five_hour|5h)$/.test(k)) return '5시간'
  if (/^(seven_day|weekly|week)$/.test(k)) return '주간'
  if (k === 'seven_day_opus') return '주간 (Opus)'
  if (k === 'seven_day_sonnet') return '주간 (Sonnet)'
  if (k === 'daily' || k === 'one_day') return '일간'
  if (k === 'monthly') return '월간'
  return key
}

const statusOf = (s: unknown, usedPct?: number): LimitWindow['status'] => {
  const v = String(s ?? '').toLowerCase()
  if (v === 'rejected' || v === 'exceeded' || (usedPct !== undefined && usedPct >= 100)) return 'out'
  if (v.includes('warning') || (usedPct !== undefined && usedPct >= 80)) return 'warn'
  return 'ok'
}

const ORDER = ['five_hour', '5h', 'seven_day', 'weekly']
const sortWindows = (w: LimitWindow[]) =>
  w.sort((a, b) => (ORDER.indexOf(a.key) + 1 || 99) - (ORDER.indexOf(b.key) + 1 || 99))

/** claude stream-json의 {type:'rate_limit_event', rate_limit_info:{…, unifiedWindows:{seven_day:{utilization, resetsAt, status}}}} */
export function parseClaudeRateLimitEvent(o: Record<string, unknown>): LimitGroup | undefined {
  if (o.type !== 'rate_limit_event') return undefined
  const info = (o.rate_limit_info ?? {}) as Record<string, unknown>
  const windows: LimitWindow[] = []
  const uw = info.unifiedWindows as Record<string, Record<string, unknown>> | undefined
  if (uw && typeof uw === 'object') {
    for (const [key, w] of Object.entries(uw)) {
      if (!w || typeof w !== 'object') continue
      const u = typeof w.utilization === 'number' ? pct(w.utilization <= 1 ? w.utilization * 100 : w.utilization) : undefined
      windows.push({ key, label: windowLabel(key), usedPct: u, resetsAt: secToMs(w.resetsAt), status: statusOf(w.status, u) })
    }
  }
  // unifiedWindows가 없는 버전: 대표 창 하나의 상태만
  if (!windows.length && typeof info.rateLimitType === 'string') {
    const u = typeof info.utilization === 'number' ? pct(info.utilization <= 1 ? info.utilization * 100 : info.utilization) : undefined
    windows.push({ key: info.rateLimitType, label: windowLabel(info.rateLimitType), usedPct: u, resetsAt: secToMs(info.resetsAt), status: statusOf(info.status, u) })
  }
  return windows.length ? { windows: sortWindows(windows) } : undefined
}

/** codex 세션 기록의 rate_limits: {primary:{used_percent, window_minutes, resets_at}, secondary, plan_type} */
export function parseCodexRateLimits(rl: Record<string, unknown>): { group: LimitGroup; plan?: string } | undefined {
  const windows: LimitWindow[] = []
  for (const slot of ['primary', 'secondary'] as const) {
    const w = rl[slot] as Record<string, unknown> | null | undefined
    if (!w || typeof w.used_percent !== 'number') continue
    const minutes = typeof w.window_minutes === 'number' ? w.window_minutes : undefined
    const used = pct(w.used_percent)
    const key = minutes === 300 ? '5h' : minutes === 10080 ? 'weekly' : slot
    windows.push({ key, label: windowLabel(key, minutes), usedPct: used, resetsAt: secToMs(w.resets_at), status: statusOf(rl.rate_limit_reached_type ? 'rejected' : '', used) })
  }
  if (!windows.length) return undefined
  return { group: { windows: sortWindows(windows) }, plan: typeof rl.plan_type === 'string' ? rl.plan_type : undefined }
}

/** jsonl 한 줄에서 rate_limits 객체를 찾는다 (codex 버전에 따라 위치가 달라서 재귀 탐색) */
export function findRateLimits(o: unknown, depth = 0): Record<string, unknown> | undefined {
  if (!o || typeof o !== 'object' || depth > 4) return undefined
  const rec = o as Record<string, unknown>
  if (rec.rate_limits && typeof rec.rate_limits === 'object') return rec.rate_limits as Record<string, unknown>
  for (const v of Object.values(rec)) {
    const hit = findRateLimits(v, depth + 1)
    if (hit) return hit
  }
  return undefined
}

/** `agy usage --json` → 모델군별 5시간·주간 남은 비율 */
export function parseAgyUsageLimits(text: string): LimitGroup[] {
  const line = text.split('\n').find((l) => l.trim().startsWith('{'))
  if (!line) return []
  try {
    const j = JSON.parse(line) as { command?: { data?: { groups?: { name?: string; buckets?: Record<string, unknown>[] }[] } } }
    return (j.command?.data?.groups ?? []).map((g) => ({
      name: g.name,
      windows: sortWindows(
        (g.buckets ?? []).map((b) => {
          const key = String(b.window ?? b.id ?? '')
          const used = typeof b.remaining_fraction === 'number' ? pct((1 - b.remaining_fraction) * 100) : undefined
          const reset = typeof b.reset_time === 'string' ? Date.parse(b.reset_time) : NaN
          return { key, label: windowLabel(key), usedPct: used, resetsAt: Number.isFinite(reset) ? reset : undefined, status: b.disabled ? 'ok' : statusOf('', used), disabled: !!b.disabled }
        })
      )
    }))
  } catch {
    return []
  }
}

/** 가장 빡빡한(사용률이 가장 높은) 창 — 사이드바 요약용 */
export function tightestWindow(l: AccountLimits): LimitWindow | undefined {
  let best: LimitWindow | undefined
  for (const g of l.groups) for (const w of g.windows) if (!w.disabled && w.usedPct !== undefined && (!best || w.usedPct > (best.usedPct ?? -1))) best = w
  return best
}

/** 초기화 시각이 지난 창은 사용률을 모른다고 본다 (오래된 관찰값) */
export function expireWindows(l: AccountLimits, now = Date.now()): AccountLimits {
  return {
    ...l,
    groups: l.groups.map((g) => ({ ...g, windows: g.windows.map((w) => (w.resetsAt && w.resetsAt <= now ? { ...w, usedPct: 0, status: 'ok' as const, resetsAt: undefined } : w)) }))
  }
}

/**
 * GitHub Copilot 계정 정보(`gh api copilot_internal/user`) → 월간 한도.
 * quota_snapshots: {chat|premium_interactions|completions: {entitlement, remaining, percent_remaining, unlimited}}, quota_reset_date_utc
 * 무제한이거나 한도가 0인 항목은 뺀다. 플랜은 Orca처럼 Free / Pro / Pro+ / Business / Enterprise로 표시.
 */
export function parseCopilotUser(j: unknown): { groups: LimitGroup[]; plan?: string; login?: string } {
  const o = (j ?? {}) as Record<string, any>
  const reset = typeof o.quota_reset_date_utc === 'string' ? Date.parse(o.quota_reset_date_utc) : typeof o.quota_reset_date === 'string' ? Date.parse(o.quota_reset_date) : NaN
  const NAMES: Record<string, string> = { chat: 'Chat', completions: 'Completions', premium_interactions: 'Premium' }
  const groups: LimitGroup[] = []
  for (const [key, name] of Object.entries(NAMES)) {
    const q = o.quota_snapshots?.[key]
    if (!q || q.unlimited || !(num(q.entitlement) > 0)) continue
    const remainingPct = typeof q.percent_remaining === 'number' ? q.percent_remaining : (num(q.remaining) / num(q.entitlement)) * 100
    const used = pct(100 - remainingPct)
    groups.push({ name, windows: [{ key: 'monthly', label: '월간', usedPct: used, resetsAt: Number.isFinite(reset) ? reset : undefined, status: statusOf('', used) }] })
  }
  const plan = copilotPlanLabel(o.copilot_plan, o.access_type_sku)
  return { groups, plan, login: typeof o.login === 'string' ? o.login : undefined }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** copilot_plan + access_type_sku → 화면용 플랜 이름 */
export function copilotPlanLabel(plan: unknown, sku: unknown): string | undefined {
  const p = String(plan ?? '').toLowerCase()
  const k = String(sku ?? '').toLowerCase()
  if (k.includes('free')) return 'Free'
  if (p === 'business') return 'Business'
  if (p === 'enterprise') return 'Enterprise'
  if (k.includes('plus') || k.includes('pro_plus')) return 'Pro+'
  if (p === 'individual' || k.includes('pro')) return 'Pro'
  return p ? p[0].toUpperCase() + p.slice(1) : undefined
}
