import { describe, expect, it } from 'vitest'
import { parseLedger } from './ledger'
import { makeHarness, MockProvider, relayConfig } from './testkit'

const handoffs = (h: ReturnType<typeof makeHarness>, taskId: string) => h.store.listItems(taskId).filter((i) => i.kind === 'handoff')

describe('Relay 흐름 + 자동 인계', () => {
  it('정상: 주 모델이 응답하고 Ledger가 갱신된다', async () => {
    const a = new MockProvider({ id: 'a' })
    const h = makeHarness([a])
    const t = h.engine.createTask({ goal: '보고서 작성', config: relayConfig(['a:m1']) })
    await h.engine.send(t.id, '시작해')
    const task = h.store.getTask(t.id)!
    expect(task.status).toBe('done')
    expect(a.calls).toHaveLength(1)
    expect(parseLedger(task.ledger)['완료']).toContain('mock 응답 #1')
    // 시스템 프롬프트에 목표와 Ledger 지침, 사용자 메시지에 Ledger가 들어감
    expect(a.calls[0].system).toContain('보고서 작성')
    expect(a.calls[0].messages[0].content).toContain('# Task Ledger')
    expect(h.store.listUsage({ taskId: t.id })).toHaveLength(1)
  })

  it('quota 에러 → 다음 모델이 요약(Ledger 갱신)부터 하고 인계 패킷과 함께 이어받는다', async () => {
    const a = new MockProvider({ id: 'a', failAt: [{ call: 2, kind: 'quota' }] })
    const b = new MockProvider({ id: 'b' })
    const h = makeHarness([a, b], { diffStat: ' src/x.ts | 3 ++-\n 1 file changed' })
    const t = h.engine.createTask({ goal: 'G', workdir: '/tmp/w', config: relayConfig(['a:m', 'b:m']) })
    await h.engine.send(t.id, '1단계')
    await h.engine.send(t.id, '2단계')

    expect(a.calls).toHaveLength(2) // 2번째 호출에서 quota
    expect(b.calls).toHaveLength(2) // 요약 1회 + 이어서 1회
    // 쿼터 소진된 모델에게는 Ledger 갱신을 요청하지 않는다
    expect(a.calls[1].messages[0].content).not.toContain('넘기기 직전')
    // 새 모델의 첫 호출 = 요약/ Ledger 갱신
    expect(b.calls[0].messages[0].content).toContain('Ledger를 갱신하지 못하고 중단')
    // 두 번째 호출 = 인계 패킷 + 원래 지시
    const cont = b.calls[1].messages[0].content
    expect(cont).toContain('# 인계 패킷')
    expect(cont).toContain('a:m → 새 담당: b:m')
    expect(cont).toContain('토큰/쿼터 소진')
    expect(cont).toContain('git diff --stat')
    expect(cont).toContain('src/x.ts')
    expect(cont).toContain('2단계')
    // 전체 대화가 아니라 Ledger + 최근 메시지만
    expect(cont).toContain('# Task Ledger')

    const hs = handoffs(h, t.id)
    expect(hs).toHaveLength(1)
    expect(hs[0].meta).toMatchObject({ from: 'a:m', to: 'b:m', reason: 'quota', ledgerUpdatedBy: 'to' })
    const task = h.store.getTask(t.id)!
    expect(task.status).toBe('done')
    expect(task.active.worker).toBe(1)
    expect(task.pending?.worker).toBeUndefined()

    // 이후 요청은 b가 계속 담당, 인계 패킷 없음
    await h.engine.send(t.id, '3단계')
    expect(a.calls).toHaveLength(2)
    expect(b.calls).toHaveLength(3)
    expect(b.calls[2].messages[0].content).not.toContain('# 인계 패킷')
  })

  it('rate_limit은 2회 재시도 후 인계 (재시도는 같은 모델)', async () => {
    const a = new MockProvider({ id: 'a', script: () => ({ error: 'rate_limit' }) })
    const b = new MockProvider({ id: 'b' })
    const h = makeHarness([a, b])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m', 'b:m']) })
    await h.engine.send(t.id, 'go')
    expect(a.calls).toHaveLength(3) // 최초 + 재시도 2
    expect(h.sleeps).toEqual([1000, 2000])
    expect(handoffs(h, t.id)[0].meta).toMatchObject({ reason: 'rate_limit' })
    expect(b.calls.length).toBeGreaterThanOrEqual(1)
    expect(h.store.getTask(t.id)!.status).toBe('done')
  })

  it('rate_limit 후 재시도에서 성공하면 인계하지 않는다', async () => {
    const a = new MockProvider({ id: 'a', failAt: [{ call: 1, kind: 'rate_limit' }] })
    const h = makeHarness([a, new MockProvider({ id: 'b' })])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m', 'b:m']) })
    await h.engine.send(t.id, 'go')
    expect(a.calls).toHaveLength(2)
    expect(handoffs(h, t.id)).toHaveLength(0)
  })

  it('context_overflow → 현재 모델이 축약 맥락으로 Ledger를 먼저 갱신하고 넘긴다', async () => {
    // a: 1번째 호출 context 초과, 2번째(Ledger 갱신 요청)는 성공
    const a = new MockProvider({
      id: 'a',
      script: (req, call) =>
        call === 1
          ? { error: 'context_overflow' }
          : { text: '정리함\n<ledger>\n## 완료\n- 1~3장 작성\n## 남은 일\n- 4장\n</ledger>' }
    })
    const b = new MockProvider({ id: 'b' })
    const h = makeHarness([a, b])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m', 'b:m']) })
    await h.engine.send(t.id, '4장 써줘')
    expect(a.calls).toHaveLength(2)
    expect(a.calls[1].messages[0].content).toContain('넘기기 직전')
    expect(b.calls).toHaveLength(1) // 요약 불필요 → 바로 이어서
    expect(b.calls[0].messages[0].content).toContain('- 4장')
    expect(handoffs(h, t.id)[0].meta).toMatchObject({ reason: 'context_overflow', ledgerUpdatedBy: 'from' })
  })

  it('체인 3개: A quota → B context → C 완료 (연쇄 인계)', async () => {
    const a = new MockProvider({ id: 'a', failAt: [{ call: 1, kind: 'quota' }] })
    const b = new MockProvider({ id: 'b', script: () => ({ error: 'context_overflow' }) })
    const c = new MockProvider({ id: 'c' })
    const h = makeHarness([a, b, c])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m', 'b:m', 'c:m']) })
    await h.engine.send(t.id, 'go')
    const hs = handoffs(h, t.id)
    expect(hs.map((x) => [x.meta!.from, x.meta!.to, x.meta!.reason])).toEqual([
      ['a:m', 'b:m', 'quota'],
      ['b:m', 'c:m', 'context_overflow']
    ])
    expect(h.store.getTask(t.id)!.status).toBe('done')
    expect(h.store.getTask(t.id)!.active.worker).toBe(2)
  })

  it('체인 소진 시 작업은 error 상태와 안내 이벤트', async () => {
    const a = new MockProvider({ id: 'a', script: () => ({ error: 'quota' }) })
    const h = makeHarness([a])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m']) })
    await h.engine.send(t.id, 'go')
    const task = h.store.getTask(t.id)!
    expect(task.status).toBe('error')
    const items = h.store.listItems(t.id)
    expect(items.some((i) => i.kind === 'handoff' && i.meta?.to === null)).toBe(true)
    expect(items.some((i) => i.kind === 'error' && /소진/.test(i.content))).toBe(true)
  })

  it('auth 에러는 인계하지 않고 실패로 표시', async () => {
    const a = new MockProvider({ id: 'a', script: () => ({ error: 'auth' }) })
    const b = new MockProvider({ id: 'b' })
    const h = makeHarness([a, b])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m', 'b:m']) })
    await h.engine.send(t.id, 'go')
    expect(b.calls).toHaveLength(0)
    expect(h.store.getTask(t.id)!.status).toBe('error')
  })

  it('수동 인계(대기 중): 현재 모델이 Ledger를 갱신하고 다음 요청부터 새 모델', async () => {
    const a = new MockProvider({ id: 'a' })
    const b = new MockProvider({ id: 'b' })
    const h = makeHarness([a, b])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m', 'b:m']) })
    await h.engine.send(t.id, 'one')
    await h.engine.requestHandoff(t.id)
    expect(a.calls).toHaveLength(2)
    expect(a.calls[1].messages[0].content).toContain('넘기기 직전')
    expect(handoffs(h, t.id)[0].meta).toMatchObject({ reason: 'manual', ledgerUpdatedBy: 'from' })
    await h.engine.send(t.id, 'two')
    expect(b.calls).toHaveLength(1)
    expect(b.calls[0].messages[0].content).toContain('# 인계 패킷')
    expect(b.calls[0].messages[0].content).toContain('사용자 수동 인계')
  })

  it('수동 인계(실행 중): 현재 호출을 끊고 다음 모델이 같은 요청을 이어받는다', async () => {
    let release!: () => void
    const a = new MockProvider({ id: 'a' })
    // a의 첫 호출은 abort 될 때까지 대기
    a.run = async (req, onEvent, signal) => {
      a.calls.push(req)
      if (a.calls.length === 1) {
        await new Promise<void>((r) => {
          release = r
          signal.addEventListener('abort', () => r())
        })
        return { text: '', usage: { input: 0, output: 0 }, stopReason: 'error', error: { kind: 'other', message: '사용자가 중지함' } }
      }
      return { text: '정리\n<ledger>\n## 남은 일\n- 마무리\n</ledger>', usage: { input: 1, output: 1 }, stopReason: 'end_turn' }
    }
    const b = new MockProvider({ id: 'b' })
    const h = makeHarness([a, b])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m', 'b:m']) })
    const p = h.engine.send(t.id, '긴 작업')
    await new Promise((r) => setTimeout(r, 5))
    expect(h.engine.isRunning(t.id)).toBe(true)
    await h.engine.requestHandoff(t.id)
    await p
    void release
    expect(handoffs(h, t.id)[0].meta).toMatchObject({ reason: 'manual' })
    expect(b.calls).toHaveLength(1)
    expect(b.calls[0].messages[0].content).toContain('긴 작업')
    expect(h.store.getTask(t.id)!.status).toBe('done')
  })

  it('중지: 실행 중 stop → stopped', async () => {
    const a = new MockProvider({ id: 'a', chunkDelayMs: 5 })
    const h = makeHarness([a])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m']) })
    const p = h.engine.send(t.id, 'go')
    await new Promise((r) => setTimeout(r, 3))
    h.engine.stop(t.id)
    await p
    expect(h.store.getTask(t.id)!.status).toBe('stopped')
  })

  it('모델별 예산 상한 도달 → budget 사유로 인계', async () => {
    const a = new MockProvider({ id: 'a', script: () => ({ text: 'ok', usage: { input: 600, output: 500 } }) })
    const b = new MockProvider({ id: 'b' })
    const h = makeHarness([a, b], { settings: { budget: { taskMaxTokens: 0, taskMaxUsd: 0, perModelMaxTokens: 1000 } } })
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m', 'b:m']) })
    await h.engine.send(t.id, 'one') // a 사용 1100 > 1000
    await h.engine.send(t.id, 'two')
    expect(handoffs(h, t.id)[0].meta).toMatchObject({ reason: 'budget', from: 'a:m', to: 'b:m' })
    expect(b.calls.length).toBeGreaterThanOrEqual(1)
  })

  it('작업 전체 토큰 예산 도달 → 작업 중지', async () => {
    const a = new MockProvider({ id: 'a', script: () => ({ text: 'ok', usage: { input: 900, output: 200 } }) })
    const h = makeHarness([a], { settings: { budget: { taskMaxTokens: 1000, taskMaxUsd: 0, perModelMaxTokens: 0 } } })
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m']) })
    await h.engine.send(t.id, 'one')
    await h.engine.send(t.id, 'two')
    expect(a.calls).toHaveLength(1)
    expect(h.store.getTask(t.id)!.status).toBe('stopped')
    expect(h.store.listItems(t.id).some((i) => /예산 상한/.test(i.content))).toBe(true)
  })

  it('최근 메시지는 N개로 제한된다', async () => {
    const a = new MockProvider({ id: 'a' })
    const h = makeHarness([a], { settings: { handoffRecentMessages: 2 } })
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m']) })
    for (const s of ['msg-A', 'msg-B', 'msg-C']) await h.engine.send(t.id, s)
    const last = a.calls[2].messages[0].content
    expect(last).not.toContain('msg-A')
    expect(last).toContain('msg-C')
  })

  it('타임라인 이벤트가 스트리밍 delta와 함께 발행된다', async () => {
    const h = makeHarness([new MockProvider({ id: 'a' })])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m']) })
    await h.engine.send(t.id, 'go')
    expect(h.events.some((e) => e.type === 'delta')).toBe(true)
    expect(h.events.filter((e) => e.type === 'item').length).toBeGreaterThanOrEqual(2)
  })
})
