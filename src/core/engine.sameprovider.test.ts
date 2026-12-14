// 같은 프로바이더(회사) 안의 다른 모델끼리 조합 / 같은 모델을 여러 역할에 쓰는 경우
import { describe, expect, it } from 'vitest'
import { nextChainIndex, validateTaskConfig } from './engine'
import { makeHarness, MockProvider, relayConfig } from './testkit'
import type { ErrorKind, RunRequest, TaskConfig } from './types'

const lastUser = (r: RunRequest) => r.messages[r.messages.length - 1].content

/** 프로바이더 하나에 여러 모델. failModels에 있는 모델은 해당 에러를 낸다 */
function anthropic(failModels: Record<string, ErrorKind> = {}) {
  return new MockProvider({
    id: 'anthropic',
    script: (req) => {
      if (failModels[req.model]) return { error: failModels[req.model] }
      if (/REVIEWER/.test(req.system ?? '')) return { text: `VERDICT: PASS\n(${req.model} 리뷰)` }
      return { text: `${req.model}가 작성` }
    }
  })
}
const byModel = (p: MockProvider, model: string) => p.calls.filter((c) => c.model === model)
const handoffs = (h: ReturnType<typeof makeHarness>, id: string) => h.store.listItems(id).filter((i) => i.kind === 'handoff').map((i) => i.meta!)

describe('같은 프로바이더의 다른 모델 조합', () => {
  it('Cross-check: Opus가 작업하고 Sonnet이 리뷰 (같은 프로바이더)', async () => {
    const a = anthropic()
    const h = makeHarness([a])
    const cfg: TaskConfig = { flow: 'crosscheck', roles: { worker: { chain: ['anthropic:opus'] }, reviewer: { chain: ['anthropic:sonnet'] } } }
    expect(validateTaskConfig(cfg, undefined)).toEqual({ errors: [], warnings: [] })
    const t = h.engine.createTask({ goal: 'G', config: cfg })
    await h.engine.send(t.id, 'go')
    expect(byModel(a, 'opus')).toHaveLength(1)
    expect(byModel(a, 'sonnet')).toHaveLength(1)
    expect(byModel(a, 'sonnet')[0].system).toContain('REVIEWER')
    expect(lastUser(byModel(a, 'sonnet')[0])).toContain('opus가 작성')
    const items = h.store.listItems(t.id).filter((i) => i.kind === 'assistant')
    expect(items.map((i) => [i.role, i.model])).toEqual([
      ['worker', 'anthropic:opus'],
      ['reviewer', 'anthropic:sonnet']
    ])
    expect(h.store.getTask(t.id)!.status).toBe('done')
  })

  it('Cross-check: 같은 모델을 Worker와 Reviewer로 동시에 사용', async () => {
    const a = anthropic()
    const h = makeHarness([a])
    const t = h.engine.createTask({ goal: 'G', config: { flow: 'crosscheck', roles: { worker: { chain: ['anthropic:opus'] }, reviewer: { chain: ['anthropic:opus'] } } } })
    await h.engine.send(t.id, 'go')
    expect(a.calls.map((c) => c.system?.includes('REVIEWER') ? 'R' : 'W')).toEqual(['W', 'R'])
    expect(h.store.getTask(t.id)!.status).toBe('done')
  })

  it('Panel: 같은 프로바이더의 여러 모델 + 같은 프로바이더 Judge', async () => {
    const a = anthropic()
    const h = makeHarness([a])
    const t = h.engine.createTask({ goal: 'Q', config: { flow: 'panel', panelModels: ['anthropic:opus', 'anthropic:sonnet', 'anthropic:haiku'], roles: { judge: { chain: ['anthropic:opus'] } } } })
    await h.engine.send(t.id, 'Q')
    const judge = a.calls.find((c) => c.system?.includes('JUDGE'))!
    expect(judge.model).toBe('opus')
    for (const m of ['opus', 'sonnet', 'haiku']) expect(lastUser(judge)).toContain(`model="anthropic:${m}"`)
  })

  it('폴백 Opus → Sonnet → GPT: 컨텍스트 초과면 같은 프로바이더의 Sonnet이 이어받는다', async () => {
    const a = anthropic({ opus: 'context_overflow' })
    const o = new MockProvider({ id: 'openai' })
    const h = makeHarness([a, o])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['anthropic:opus', 'anthropic:sonnet', 'openai:gpt-5']) })
    await h.engine.send(t.id, 'go')
    expect(handoffs(h, t.id)).toEqual([expect.objectContaining({ from: 'anthropic:opus', to: 'anthropic:sonnet', reason: 'context_overflow', skipped: [] })])
    expect(lastUser(byModel(a, 'sonnet').at(-1)!)).toContain('# 인계 패킷')
    expect(o.calls).toHaveLength(0)
    expect(h.store.getTask(t.id)!.active.worker).toBe(1)
  })

  it('레이트 리밋(재시도 후)도 같은 프로바이더의 다른 모델로 이어받는다 (건너뛰기 옵션과 무관)', async () => {
    const a = anthropic({ opus: 'rate_limit' })
    const h = makeHarness([a, new MockProvider({ id: 'openai' })], { settings: { skipSameProviderOnQuota: true } })
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['anthropic:opus', 'anthropic:sonnet', 'openai:gpt-5']) })
    await h.engine.send(t.id, 'go')
    expect(handoffs(h, t.id)[0]).toMatchObject({ to: 'anthropic:sonnet', reason: 'rate_limit' })
  })

  it('quota + 건너뛰기 끔: 같은 프로바이더의 Sonnet으로 이어받는다 (모델별 쿼터인 경우)', async () => {
    const a = anthropic({ opus: 'quota' })
    const o = new MockProvider({ id: 'openai' })
    const h = makeHarness([a, o], { settings: { skipSameProviderOnQuota: false } })
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['anthropic:opus', 'anthropic:sonnet', 'openai:gpt-5']) })
    await h.engine.send(t.id, 'go')
    expect(handoffs(h, t.id)).toEqual([expect.objectContaining({ from: 'anthropic:opus', to: 'anthropic:sonnet', reason: 'quota' })])
    expect(byModel(a, 'sonnet').length).toBeGreaterThan(0)
    expect(o.calls).toHaveLength(0)
  })

  it('quota + 건너뛰기 끔 + 계정 단위 쿼터: Sonnet도 quota → 다시 인계해서 GPT까지 (연쇄)', async () => {
    const a = anthropic({ opus: 'quota', sonnet: 'quota' })
    const o = new MockProvider({ id: 'openai' })
    const h = makeHarness([a, o], { settings: { skipSameProviderOnQuota: false } })
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['anthropic:opus', 'anthropic:sonnet', 'openai:gpt-5']) })
    await h.engine.send(t.id, 'go')
    expect(handoffs(h, t.id).map((x) => x.to)).toEqual(['anthropic:sonnet', 'openai:gpt-5'])
    expect(h.store.getTask(t.id)!.status).toBe('done')
  })

  it('quota + 건너뛰기 켬: 같은 프로바이더의 Sonnet을 건너뛰고 GPT가 바로 이어받는다', async () => {
    const a = anthropic({ opus: 'quota', sonnet: 'quota' })
    const o = new MockProvider({ id: 'openai' })
    const h = makeHarness([a, o], { settings: { skipSameProviderOnQuota: true } })
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['anthropic:opus', 'anthropic:sonnet', 'openai:gpt-5']) })
    await h.engine.send(t.id, 'go')
    expect(handoffs(h, t.id)).toEqual([
      expect.objectContaining({ from: 'anthropic:opus', to: 'openai:gpt-5', reason: 'quota', skipped: ['anthropic:sonnet'] })
    ])
    expect(byModel(a, 'sonnet')).toHaveLength(0) // 한 번도 호출하지 않음
    expect(lastUser(o.calls.at(-1)!)).toContain('# 인계 패킷')
    expect(h.store.getTask(t.id)!.active.worker).toBe(2)
    expect(h.store.listItems(t.id).find((i) => i.kind === 'handoff')!.content).toContain('건너뜀')
  })

  it('quota + 건너뛰기 켬: 건너뛴 뒤 다른 프로바이더가 나오면 그 다음 같은 프로바이더 모델은 다시 후보', () => {
    const chain = ['anthropic:opus', 'anthropic:sonnet', 'openai:gpt-5', 'anthropic:haiku']
    expect(nextChainIndex(chain, 0, 'quota', true)).toEqual({ next: 2, skipped: ['anthropic:sonnet'] })
    expect(nextChainIndex(chain, 0, 'context_overflow', true)).toEqual({ next: 1, skipped: [] })
    expect(nextChainIndex(chain, 0, 'quota', false)).toEqual({ next: 1, skipped: [] })
  })

  it('quota + 건너뛰기 켬: 남은 모델이 모두 같은 프로바이더면 체인 소진', async () => {
    const a = anthropic({ opus: 'quota' })
    const h = makeHarness([a], { settings: { skipSameProviderOnQuota: true } })
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['anthropic:opus', 'anthropic:sonnet']) })
    await h.engine.send(t.id, 'go')
    expect(byModel(a, 'sonnet')).toHaveLength(0)
    expect(h.store.getTask(t.id)!.status).toBe('error')
    expect(h.store.listItems(t.id).some((i) => i.kind === 'error' && /건너뜀/.test(i.content))).toBe(true)
  })

  it('여러 계정: 기본 계정 구독 한도 소진 → 같은 계정의 Sonnet은 건너뛰고 같은 회사의 다른 계정(claude-cli~work)이 이어받는다', async () => {
    const personal = new MockProvider({ id: 'claude-cli', script: () => ({ error: 'quota' }) })
    const work = new MockProvider({ id: 'claude-cli~work' })
    const h = makeHarness([personal, work], { settings: { skipSameProviderOnQuota: true } })
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['claude-cli:opus', 'claude-cli:sonnet', 'claude-cli~work:opus']) })
    await h.engine.send(t.id, 'go')
    expect(handoffs(h, t.id)[0]).toMatchObject({ from: 'claude-cli:opus', to: 'claude-cli~work:opus', skipped: ['claude-cli:sonnet'] })
    expect(personal.calls).toHaveLength(1)
    expect(work.calls.length).toBeGreaterThan(0)
    expect(h.store.getTask(t.id)!.status).not.toBe('error')
  })

  it('API와 CLI는 다른 프로바이더로 취급: anthropic API quota → claude-cli는 건너뛰지 않음', async () => {
    const api = anthropic({ opus: 'quota' })
    const cli = new MockProvider({ id: 'claude-cli' })
    const h = makeHarness([api, cli], { settings: { skipSameProviderOnQuota: true } })
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['anthropic:opus', 'claude-cli:sonnet']) })
    await h.engine.send(t.id, 'go')
    expect(handoffs(h, t.id)[0]).toMatchObject({ to: 'claude-cli:sonnet', skipped: [] })
  })

  it('수동 인계도 같은 프로바이더의 다음 모델로', async () => {
    const a = anthropic()
    const h = makeHarness([a])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['anthropic:opus', 'anthropic:sonnet']) })
    await h.engine.send(t.id, 'one')
    await h.engine.requestHandoff(t.id)
    await h.engine.send(t.id, 'two')
    expect(handoffs(h, t.id)[0]).toMatchObject({ from: 'anthropic:opus', to: 'anthropic:sonnet', reason: 'manual' })
    expect(lastUser(byModel(a, 'sonnet')[0])).toContain('two')
  })
})
