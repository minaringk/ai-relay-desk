import { describe, expect, it } from 'vitest'
import { parseClaudeAuthStatus, parseCodexLoginStatus, suggestCliChain } from './detect'
import { withFaults } from '../providers/faults'
import { MockProvider } from '../providers/mock'

describe('CLI 로그인 감지', () => {
  it('claude auth status JSON', () => {
    expect(parseClaudeAuthStatus('{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","email":"x@y.z"}')).toEqual({ loggedIn: true, detail: 'claude.ai · max' })
    expect(parseClaudeAuthStatus('{"loggedIn":false}').loggedIn).toBe(false)
    expect(parseClaudeAuthStatus('garbage')).toEqual({})
  })
  it('codex login status', () => {
    expect(parseCodexLoginStatus('Logged in using ChatGPT\n', true)).toEqual({ loggedIn: true, detail: 'ChatGPT' })
    expect(parseCodexLoginStatus('Not logged in\n', false).loggedIn).toBe(false)
  })
})

describe('첫 실행 기본 체인 제안', () => {
  const clis = [
    { id: 'gemini-cli', type: 'cli-gemini', installed: true },
    { id: 'codex-cli', type: 'cli-codex', installed: true, loggedIn: true },
    { id: 'claude-cli', type: 'cli-claude', installed: true, loggedIn: true },
    { id: 'antigravity-cli', type: 'cli-antigravity', installed: false, loggedIn: true }
  ]
  it('API 키가 없으면 로그인 확인된 CLI만 claude → codex 순으로', () => {
    expect(suggestCliChain(clis, false)).toEqual(['claude-cli:default', 'codex-cli:default'])
  })
  it('API 키가 있으면 제안하지 않음', () => {
    expect(suggestCliChain(clis, true)).toEqual([])
  })
})

describe('장애 주입 훅', () => {
  it('지정한 모델에서 지정 횟수만큼만 에러, 실제 호출 안 함', async () => {
    const inner = new MockProvider({ id: 'claude-cli' })
    const rules = [{ ref: 'claude-cli:opus', kind: 'quota' as const, remaining: 1 }]
    const p = withFaults(inner, () => rules)
    const sig = new AbortController().signal
    const r1 = await p.run({ model: 'opus', messages: [{ role: 'user', content: 'x' }] }, () => {}, sig)
    expect(r1.error?.kind).toBe('quota')
    expect(inner.calls).toHaveLength(0)
    expect((await p.run({ model: 'sonnet', messages: [{ role: 'user', content: 'x' }] }, () => {}, sig)).error).toBeUndefined()
    expect((await p.run({ model: 'opus', messages: [{ role: 'user', content: 'x' }] }, () => {}, sig)).error).toBeUndefined()
    expect(inner.calls.map((c) => c.model)).toEqual(['sonnet', 'opus'])
  })
})

import { parseAgyUsage } from './detect'
import { parseModelLines } from './cli'
import { nextChainIndex } from '../engine'
import { quotaGroupOf } from '../quota'

describe('agy (Antigravity)', () => {
  // 실제 `agy usage --json` 형식 (값은 예시)
  const usage = JSON.stringify({
    status: 'SUCCESS',
    command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0, reset_time: '2026-12-15T00:37:18Z' }, { id: 'gemini-5h', window: 'five_hour', remaining_fraction: null }] },
      { name: 'Claude and GPT models', buckets: [{ window: 'weekly', remaining_fraction: 1 }, { window: 'five_hour', remaining_fraction: 0.8 }] }
    ] } }
  })
  it('usage → 로그인됨 + 모델군별 남은 한도', () => {
    const r = parseAgyUsage(usage)
    expect(r.loggedIn).toBe(true)
    expect(r.detail).toMatch(/^Gemini 0% \(.*초기화\) · Claude and GPT 80%$/)
    expect(parseAgyUsage('{"status":"ERROR"}').loggedIn).toBe(false)
  })
  it('agy models 출력 파싱', () => {
    expect(parseModelLines('Fetching available models...\ngemini-4-neon-low\tGemini 4 Neon (Low)\nclaude-sonnet-5-5-low\tClaude Sonnet\n')).toEqual([
      { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
      { id: 'claude-sonnet-5-5-low', label: 'Claude Sonnet' }
    ])
  })
  it('쿼터 그룹: agy는 모델군별 — Gemini 쿼터 소진 시 agy의 다른 Gemini는 건너뛰고 agy Claude는 후보로 남김', () => {
    const type = (ref: string): 'cli-antigravity' | 'cli-claude' => (ref.startsWith('antigravity-cli:') ? 'cli-antigravity' : 'cli-claude')
    const g = (ref: string) => quotaGroupOf(ref, type(ref))
    const chain = ['antigravity-cli:gemini-4-neon-low', 'antigravity-cli:gemini-4-carbon-low', 'antigravity-cli:claude-sonnet-5-5-low', 'claude-cli:opus']
    expect(nextChainIndex(chain, 0, 'quota', true, g)).toEqual({ next: 2, skipped: ['antigravity-cli:gemini-4-carbon-low'] })
    expect(g('antigravity-cli:default')).toBe('antigravity-cli#gemini')
    // 일반 프로바이더는 계정 단위 그대로
    expect(g('claude-cli:opus')).toBe('claude-cli')
  })
})

describe('Cursor 로그인 상태', () => {
  it('parseCursorStatus', async () => {
    const { parseCursorStatus } = await import('./detect')
    expect(parseCursorStatus('Not logged in')).toEqual({ loggedIn: false, detail: '로그인 안 됨 (cursor-agent login)' })
    expect(parseCursorStatus('\n ✓ Logged in as me@example.com\n')).toEqual({ loggedIn: true, detail: 'me@example.com' })
    expect(parseCursorStatus('')).toEqual({})
  })
})
