import { describe, expect, it } from 'vitest'
import { validateTaskConfig } from './engine'
import { parseVerdict } from './prompts'
import { makeHarness, MockProvider } from './testkit'
import type { RunRequest, TaskConfig } from './types'

const lastUser = (r: RunRequest) => r.messages[r.messages.length - 1].content

function cc(worker: string[], reviewer: string[], maxRounds = 3): TaskConfig {
  return { flow: 'crosscheck', roles: { worker: { chain: worker }, reviewer: { chain: reviewer } }, maxRounds }
}

/** Reviewer: 지정한 회차에 PASS, 그 전엔 FAIL */
const reviewer = (id: string, passOn: number) =>
  new MockProvider({
    id,
    script: (_r, call) => ({ text: call >= passOn ? 'VERDICT: PASS\n좋음' : `VERDICT: FAIL\n- 지적사항 #${call}: 경계값 처리 누락` })
  })

describe('Cross-check 흐름', () => {
  it('작성 → 리뷰 FAIL → 수정 → 리뷰 PASS', async () => {
    const w = new MockProvider({ id: 'w', script: (_r, call) => ({ text: `초안 v${call}` }) })
    const r = reviewer('r', 2)
    const h = makeHarness([w, r])
    const t = h.engine.createTask({ goal: '함수 작성', config: cc(['w:m'], ['r:m']) })
    await h.engine.send(t.id, '정렬 함수 작성')

    expect(w.calls).toHaveLength(2)
    expect(r.calls).toHaveLength(2)
    // Reviewer는 Worker 결과물을 받고 REVIEWER 프롬프트로 동작
    expect(r.calls[0].system).toContain('REVIEWER')
    expect(lastUser(r.calls[0])).toContain('<worker_output>\n초안 v1')
    // Worker 수정 요청에 리뷰 내용 포함
    expect(lastUser(w.calls[1])).toContain('지적사항 #1: 경계값 처리 누락')
    expect(lastUser(r.calls[1])).toContain('초안 v2')

    const items = h.store.listItems(t.id)
    const verdicts = items.filter((i) => i.role === 'reviewer').map((i) => i.meta?.verdict)
    expect(verdicts).toEqual(['FAIL', 'PASS'])
    expect(items.some((i) => i.kind === 'system' && /PASS \(2회차\)/.test(i.content))).toBe(true)
    expect(h.store.getTask(t.id)!.status).toBe('done')
  })

  it('최대 K회까지 PASS 못 받으면 멈추고 안내', async () => {
    const w = new MockProvider({ id: 'w' })
    const r = reviewer('r', 99)
    const h = makeHarness([w, r])
    const t = h.engine.createTask({ goal: 'G', config: cc(['w:m'], ['r:m'], 2) })
    await h.engine.send(t.id, 'go')
    expect(r.calls).toHaveLength(2)
    expect(w.calls).toHaveLength(2) // 초안 + 수정 1회 (마지막 리뷰 후엔 수정 안 함)
    expect(h.store.listItems(t.id).some((i) => /최대 2회/.test(i.content))).toBe(true)
  })

  it('Reviewer 쿼터 소진 → Reviewer 폴백 체인으로 인계 (Worker는 그대로)', async () => {
    const w = new MockProvider({ id: 'w' })
    const r1 = new MockProvider({ id: 'r1', script: () => ({ error: 'quota' }) })
    const r2 = reviewer('r2', 1)
    const h = makeHarness([w, r1, r2])
    const t = h.engine.createTask({ goal: 'G', config: cc(['w:m'], ['r1:m', 'r2:m']) })
    await h.engine.send(t.id, 'go')
    const ho = h.store.listItems(t.id).filter((i) => i.kind === 'handoff')
    expect(ho).toHaveLength(1)
    expect(ho[0].meta).toMatchObject({ role: 'reviewer', from: 'r1:m', to: 'r2:m', reason: 'quota' })
    const task = h.store.getTask(t.id)!
    expect(task.active).toMatchObject({ reviewer: 1 })
    expect(task.active.worker ?? 0).toBe(0)
    // 새 Reviewer도 Worker 결과물을 받아 리뷰한다
    expect(r2.calls.some((c) => lastUser(c).includes('<worker_output>'))).toBe(true)
    expect(task.status).toBe('done')
  })

  it('수정 단계에서 Worker 컨텍스트 초과 → Worker 폴백이 리뷰 지시를 이어받는다', async () => {
    const w1 = new MockProvider({ id: 'w1', script: (_r, call) => (call === 2 ? { error: 'context_overflow' } : { text: '초안' }) })
    const w2 = new MockProvider({ id: 'w2', script: () => ({ text: '수정본' }) })
    const r = reviewer('r', 2)
    const h = makeHarness([w1, w2, r])
    const t = h.engine.createTask({ goal: 'G', config: cc(['w1:m', 'w2:m'], ['r:m']) })
    await h.engine.send(t.id, 'go')
    // w1: 초안, 수정 시도(초과), Ledger 정리(=3번째 호출, 성공)
    expect(w1.calls).toHaveLength(3)
    const cont = w2.calls.find((c) => lastUser(c).includes('# 인계 패킷'))!
    expect(lastUser(cont)).toContain('REVIEWER가 다음 피드백')
    expect(lastUser(r.calls[1])).toContain('수정본')
    expect(h.store.getTask(t.id)!.status).toBe('done')
  })

  it('Reviewer는 아무 모델이나 가능: 같은 프로바이더·같은 모델이어도 경고/오류 없음, 누락만 오류', () => {
    for (const [w, r] of [
      ['anthropic:claude-opus-5-5', 'anthropic:claude-sonnet-5-5'],
      ['anthropic:claude-opus-5-5', 'anthropic:claude-opus-5-5'],
      ['anthropic:claude-opus-5-5', 'claude-cli:sonnet'],
      ['anthropic:claude-opus-5-5', 'openai:gpt-5']
    ]) {
      expect(validateTaskConfig(cc([w], [r]), undefined)).toEqual({ errors: [], warnings: [] })
    }
    expect(validateTaskConfig(cc(['anthropic:x'], []), undefined).errors[0]).toMatch(/Reviewer/)
  })

  it('판정 파싱', () => {
    expect(parseVerdict('VERDICT: PASS\nok')).toBe('PASS')
    expect(parseVerdict('**VERDICT:** FAIL')).toBe('FAIL')
    expect(parseVerdict('verdict：pass')).toBe('PASS')
    expect(parseVerdict('좋아 보입니다')).toBe('FAIL')
  })
})

describe('Panel 흐름', () => {
  const panelCfg = (models: string[], judge: string[]): TaskConfig => ({ flow: 'panel', roles: { judge: { chain: judge } }, panelModels: models })

  it('N개 모델 병렬 → Judge가 번호 붙은 답변들을 근거 기반으로 통합', async () => {
    const order: string[] = []
    const mk = (id: string, delay: number) => {
      const p = new MockProvider({ id, script: () => ({ text: `${id}의 답: 근거 ${id}` }) })
      const run = p.run.bind(p)
      p.run = async (req, on, sig) => {
        order.push(`start:${id}`)
        await new Promise((r) => setTimeout(r, delay))
        order.push(`end:${id}`)
        return run(req, on, sig)
      }
      return p
    }
    const a = mk('a', 20)
    const b = mk('b', 5)
    const c = mk('c', 10)
    const j = new MockProvider({ id: 'j' })
    const h = makeHarness([a, b, c, j])
    const t = h.engine.createTask({ goal: '질문', config: panelCfg(['a:m', 'b:m', 'c:m'], ['j:m']) })
    await h.engine.send(t.id, 'Rust와 Go 중 무엇?')

    // 병렬: 모두 시작한 뒤에 끝난다
    expect(order.slice(0, 3).every((x) => x.startsWith('start:'))).toBe(true)
    expect(j.calls).toHaveLength(1)
    expect(j.calls[0].system).toContain('JUDGE')
    expect(j.calls[0].system).toContain('다수결로 정하지 말고')
    const msg = lastUser(j.calls[0])
    expect(msg).toContain('<answer id="1" model="a:m">')
    expect(msg).toContain('<answer id="3" model="c:m">')
    expect(msg).toContain('다수결 금지')
    expect(msg).toContain('b의 답: 근거 b')
    // 패널 멤버는 Ledger를 쓰지 않는다 (경합 방지)
    expect(a.calls[0].system).not.toContain('<ledger>')
    const items = h.store.listItems(t.id)
    expect(items.filter((i) => i.meta?.panel)).toHaveLength(3)
    expect(h.store.getTask(t.id)!.status).toBe('done')
  })

  it('일부 모델 실패 시 성공한 답변만 Judge에 전달', async () => {
    const a = new MockProvider({ id: 'a', script: () => ({ error: 'quota' }) })
    const b = new MockProvider({ id: 'b', script: () => ({ text: 'B답' }) })
    const c = new MockProvider({ id: 'c', script: () => ({ text: 'C답' }) })
    const j = new MockProvider({ id: 'j' })
    const h = makeHarness([a, b, c, j])
    const t = h.engine.createTask({ goal: 'Q', config: panelCfg(['a:m', 'b:m', 'c:m'], ['j:m']) })
    await h.engine.send(t.id, 'Q')
    const msg = lastUser(j.calls[0])
    expect(msg).not.toContain('model="a:m"')
    expect(msg).toContain('<answer id="1" model="b:m">')
    expect(h.store.listItems(t.id).some((i) => /3개 중 2개/.test(i.content))).toBe(true)
  })

  it('모두 실패하면 오류', async () => {
    const a = new MockProvider({ id: 'a', script: () => ({ error: 'quota' }) })
    const b = new MockProvider({ id: 'b', script: () => ({ error: 'auth' }) })
    const h = makeHarness([a, b, new MockProvider({ id: 'j' })])
    const t = h.engine.createTask({ goal: 'Q', config: panelCfg(['a:m', 'b:m'], ['j:m']) })
    await h.engine.send(t.id, 'Q')
    expect(h.store.getTask(t.id)!.status).toBe('error')
  })

  it('Judge 쿼터 소진 → Judge 폴백으로 인계', async () => {
    const j1 = new MockProvider({ id: 'j1', script: () => ({ error: 'quota' }) })
    const j2 = new MockProvider({ id: 'j2' })
    const h = makeHarness([new MockProvider({ id: 'a' }), new MockProvider({ id: 'b' }), j1, j2])
    const t = h.engine.createTask({ goal: 'Q', config: panelCfg(['a:m', 'b:m'], ['j1:m', 'j2:m']) })
    await h.engine.send(t.id, 'Q')
    expect(j2.calls.some((c) => lastUser(c).includes('<answer id="2"'))).toBe(true)
    expect(h.store.getTask(t.id)!.status).toBe('done')
  })
})
