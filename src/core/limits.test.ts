import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { expireWindows, parseAgyUsageLimits, parseClaudeRateLimitEvent, parseCodexRateLimits, tightestWindow, windowLabel } from './limits'
import { readCodexLimits } from './node/limits'
import { accountEnv, CONFIG_DIR_ENV } from './node/cli'

// 실제 관찰한 출력 형식 (값만 바꿈)
const CLAUDE_EVENT = {
  type: 'rate_limit_event',
  rate_limit_info: {
    status: 'allowed',
    resetsAt: 1797465600,
    rateLimitType: 'seven_day',
    overageStatus: 'rejected',
    isUsingOverage: false,
    unifiedWindows: { seven_day: { utilization: 0.44, resetsAt: 1797465600, status: 'allowed' }, five_hour: { utilization: 0.91, resetsAt: 1797300000, status: 'allowed_warning' } }
  },
  session_id: 'x'
}

const CODEX_RL = {
  limit_id: 'codex',
  primary: { used_percent: 24.0, window_minutes: 10080, resets_at: 1797655259 },
  secondary: { used_percent: 61.5, window_minutes: 300, resets_at: 1797300000 },
  credits: { has_credits: false, unlimited: false, balance: '0' },
  plan_type: 'prolite',
  rate_limit_reached_type: null
}

const AGY = JSON.stringify({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0, reset_time: '2026-12-15T00:37:18Z' },
            { id: 'gemini-5h', window: '5h', disabled: true, remaining_fraction: 0.968 }
          ]
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.9662, reset_time: '2026-12-21T02:48:26Z' },
            { id: '3p-5h', window: '5h', remaining_fraction: 0.9325, reset_time: '2026-12-14T07:48:26Z' }
          ]
        }
      ]
    }
  }
})

describe('잔여량 파서', () => {
  it('claude rate_limit_event → 5시간·주간 사용률과 초기화 시각', () => {
    const g = parseClaudeRateLimitEvent(CLAUDE_EVENT)!
    expect(g.windows.map((w) => [w.label, w.usedPct, w.status])).toEqual([
      ['5시간', 91, 'warn'],
      ['주간', 44, 'ok']
    ])
    expect(g.windows[1].resetsAt).toBe(1797465600_000)
    expect(parseClaudeRateLimitEvent({ type: 'assistant' })).toBeUndefined()
  })

  it('claude: unifiedWindows가 없는 버전은 대표 창의 상태만', () => {
    const g = parseClaudeRateLimitEvent({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1797300000 } })!
    expect(g.windows).toEqual([{ key: 'five_hour', label: '5시간', usedPct: undefined, resetsAt: 1797300000_000, status: 'out' }])
  })

  it('codex rate_limits → 창 길이(분)로 이름 붙이고 5시간이 먼저', () => {
    const r = parseCodexRateLimits(CODEX_RL)!
    expect(r.plan).toBe('prolite')
    expect(r.group.windows.map((w) => [w.label, w.usedPct])).toEqual([
      ['5시간', 61.5],
      ['주간', 24]
    ])
    expect(parseCodexRateLimits({ primary: null, secondary: null })).toBeUndefined()
  })

  it('agy usage --json → 모델군별, 남은 비율을 사용률로', () => {
    const groups = parseAgyUsageLimits('경고 줄\n' + AGY + '\n')
    expect(groups.map((g) => g.name)).toEqual(['Gemini Models', 'Claude and GPT models'])
    expect(groups[0].windows.map((w) => [w.label, w.usedPct, w.status, w.disabled])).toEqual([
      ['5시간', 3.2, 'ok', true],
      ['주간', 100, 'out', false]
    ])
    expect(groups[1].windows[0].usedPct).toBeCloseTo(6.8, 1)
    expect(parseAgyUsageLimits('not json')).toEqual([])
  })

  it('가장 빡빡한 창 · 초기화가 지난 창은 0%로', () => {
    const l = { providerId: 'agy', source: 'agy-usage' as const, groups: parseAgyUsageLimits(AGY), updatedAt: 0 }
    expect(tightestWindow(l)?.usedPct).toBe(100)
    const after = expireWindows(l, Date.parse('2026-12-16T00:00:00Z'))
    expect(after.groups[0].windows[1].usedPct).toBe(0)
    expect(windowLabel('x', 1440)).toBe('1일')
  })
})

describe('codex 세션 기록에서 최근 한도 읽기 (읽기 전용)', () => {
  it('가장 최근 파일의 마지막 rate_limits', () => {
    const home = mkdtempSync(join(tmpdir(), 'codex-home-'))
    const d1 = join(home, 'sessions', '2026', '12', '13')
    const d2 = join(home, 'sessions', '2026', '12', '14')
    mkdirSync(d1, { recursive: true })
    mkdirSync(d2, { recursive: true })
    const ev = (used: number, ts: string) =>
      JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: { ...CODEX_RL, primary: { ...CODEX_RL.primary, used_percent: used }, secondary: null } } })
    writeFileSync(join(d1, 'rollout-a.jsonl'), ev(10, '2026-12-13T01:00:00Z') + '\n')
    writeFileSync(join(d2, 'rollout-b.jsonl'), [ev(20, '2026-12-14T01:00:00Z'), '{"type":"other"}', ev(24, '2026-12-14T02:00:00Z'), '{"broken'].join('\n'))
    utimesSync(join(d1, 'rollout-a.jsonl'), new Date('2026-12-13'), new Date('2026-12-13'))
    const l = readCodexLimits('codex-cli', home)!
    expect(l.groups[0].windows[0]).toMatchObject({ label: '주간', usedPct: 24 })
    expect(l.updatedAt).toBe(Date.parse('2026-12-14T02:00:00Z'))
    expect(readCodexLimits('x', join(home, 'none'))).toBeUndefined()
  })
})

describe('여러 계정: CLI별 설정 폴더 환경 변수', () => {
  it('계정 폴더가 있으면 해당 CLI의 변수로, 없으면 기본 위치', () => {
    expect(accountEnv('cli-claude', '/a')).toEqual({ CLAUDE_CONFIG_DIR: '/a' })
    expect(accountEnv('cli-codex', '/b')).toEqual({ CODEX_HOME: '/b' })
    expect(accountEnv('cli-claude')).toEqual({})
    expect(Object.keys(CONFIG_DIR_ENV)).toHaveLength(4)
    expect(accountEnv('cli-cursor', '/x')).toEqual({})
  })
})

describe('Copilot 월간 한도', () => {
  it('copilot_internal/user → Chat·Premium 월간 사용률, 무제한·0 한도·자동 완성은 뺌', async () => {
    const { parseCopilotUser } = await import('./limits')
    const r = parseCopilotUser({
      login: 'me',
      copilot_plan: 'individual',
      access_type_sku: 'free_limited_copilot',
      quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
      quota_snapshots: {
        chat: { entitlement: 200, remaining: 150, percent_remaining: 75, unlimited: false },
        completions: { entitlement: 2000, remaining: 1978, percent_remaining: 98.9, unlimited: false },
        premium_interactions: { entitlement: 0, remaining: 0, percent_remaining: 0, unlimited: false }
      }
    })
    expect(r.groups.map((g) => [g.name, g.windows[0].usedPct])).toEqual([
      ['Chat', 25],
      ['Completions', 1.1]
    ])
    expect(r.groups[0].windows[0]).toMatchObject({ key: 'monthly', label: '월간', resetsAt: Date.parse('2027-01-01T00:00:00Z'), status: 'ok' })
    expect(r.plan).toBe('Free')
    expect(r.login).toBe('me')
    expect(parseCopilotUser({ quota_snapshots: { chat: { unlimited: true, entitlement: 0 } } }).groups).toEqual([])
    const { copilotPlanLabel } = await import('./limits')
    expect(copilotPlanLabel('individual', 'monthly_subscriber')).toBe('Pro')
    expect(copilotPlanLabel('business', 'x')).toBe('Business')
  })
})
