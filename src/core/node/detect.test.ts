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
