import { describe, expect, it } from 'vitest'
import { buildImportTranscript } from './explorer/takeover'
import type { ExplorerItem } from './explorer/types'
import { parseLedger } from './ledger'
import { makeHarness, MockProvider, relayConfig } from './testkit'

const item: ExplorerItem = {
  id: 'claude:s1',
  source: 'claude',
  kind: 'session',
  nativeId: 's1',
  project: '/Users/dev/app',
  branch: 'feat',
  title: '로그인 작업',
  models: ['claude-opus-5-5']
}

describe('외부 세션 이어받기 (기존 인계 로직 재사용)', () => {
  it('가져온 기록을 새 모델이 요약해 Ledger를 만들고, 인계 패킷과 함께 이어서 작업', async () => {
    const w = new MockProvider({
      id: 'anthropic',
      script: (req, call) =>
        call === 1
          ? { text: '요약했습니다\n<ledger>\n## 완료\n- 로그인 폼 작성\n## 남은 일\n- 비밀번호 검증\n</ledger>' }
          : { text: `${req.model}: 비밀번호 검증 추가` }
    })
    const h = makeHarness([w])
    const transcript = buildImportTranscript(item, [
      { role: 'user', text: '로그인 폼 만들어줘' },
      { role: 'assistant', text: '폼을 만들었습니다', model: 'claude-opus-5-5' },
      { role: 'tool', text: '🔧 Edit(' + 'x'.repeat(500) + ')' }
    ])
    // 같은 회사의 다른 모델(Sonnet)로 이어받기
    const t = h.engine.importSession({ title: '↪ 로그인 작업', goal: '로그인 작업', workdir: '/Users/dev/app', config: relayConfig(['anthropic:claude-sonnet-5-5']), from: 'claude:s1', transcript })
    const items0 = h.store.listItems(t.id)
    expect(items0.map((i) => i.kind)).toEqual(['import', 'handoff'])
    expect(items0[1].meta).toMatchObject({ from: 'claude:s1', to: 'anthropic:claude-sonnet-5-5', reason: 'import' })
    expect(t.pending?.worker).toMatchObject({ reason: 'import', needsSummary: true })

    await h.engine.send(t.id, '남은 일 이어서 해줘')
    expect(w.calls).toHaveLength(2)
    // 1) 요약 호출: 가져온 기록이 맥락에 들어가고 Ledger 작성 지시
    const sum = w.calls[0].messages[0].content
    expect(w.calls[0].model).toBe('claude-sonnet-5-5')
    expect(sum).toContain('가져온 외부 세션 기록')
    expect(sum).toContain('로그인 폼 만들어줘')
    expect(sum).toContain('외부 에이전트 세션')
    // 2) 이어서: 인계 패킷 + 사용자 지시, 갱신된 Ledger
    const cont = w.calls[1].messages[0].content
    expect(cont).toContain('# 인계 패킷')
    expect(cont).toContain('외부 세션 가져오기')
    expect(cont).toContain('남은 일 이어서 해줘')
    expect(cont).toContain('- 비밀번호 검증')
    expect(w.calls[1].cwd).toBe('/Users/dev/app')
    const task = h.store.getTask(t.id)!
    expect(parseLedger(task.ledger)['완료']).toContain('로그인 폼 작성')
    expect(task.pending?.worker).toBeUndefined()
    expect(task.status).toBe('done')
  })

  it('이어받은 모델이 쿼터 소진이면 폴백 체인으로 다시 인계', async () => {
    const a = new MockProvider({ id: 'anthropic', script: () => ({ error: 'quota' }) })
    const o = new MockProvider({ id: 'openai' })
    const h = makeHarness([a, o])
    const t = h.engine.importSession({ goal: 'G', config: relayConfig(['anthropic:opus', 'openai:gpt-5']), from: 'codex:x', transcript: '[사용자]\n하던 일' })
    await h.engine.send(t.id, '계속')
    const hs = h.store.listItems(t.id).filter((i) => i.kind === 'handoff').map((i) => i.meta)
    expect(hs.map((m) => [m!.from, m!.to, m!.reason])).toEqual([
      ['codex:x', 'anthropic:opus', 'import'],
      ['anthropic:opus', 'openai:gpt-5', 'quota']
    ])
    expect(o.calls[0].messages[0].content).toContain('하던 일')
    expect(h.store.getTask(t.id)!.status).toBe('done')
  })

  it('기록 생성: 최근 메시지 우선으로 길이 제한, 도구 출력 축약, 비밀 값 가림', () => {
    const key = 'sk-ant-' + 'api03-' + 'Q'.repeat(30)
    const msgs = Array.from({ length: 50 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: `메시지${i} ` + 'z'.repeat(300) }))
    msgs.push({ role: 'user', text: `마지막 ${key}` })
    const tr = buildImportTranscript(item, msgs, 3000)
    expect(tr.length).toBeLessThan(3600)
    expect(tr).toContain('마지막')
    expect(tr).toMatch(/앞부분 메시지 \d+개 생략/)
    expect(tr).not.toContain('메시지0 ')
    expect(tr).not.toContain(key)
    expect(tr).toContain('출처: Claude 세션 s1')
  })
})
