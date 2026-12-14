import { describe, expect, it } from 'vitest'
import { validateTaskConfig } from './engine'
import { parseLedger } from './ledger'
import { makeHarness, MockProvider } from './testkit'
import type { TaskConfig } from './types'

const cfg = (extra: Partial<TaskConfig> = {}): TaskConfig => ({ flow: 'tester', roles: { worker: { chain: ['w:m'] } }, verifyCommand: 'npm test', maxRounds: 3, ...extra })

describe('Tester loop', () => {
  it('검증 실패 → 실패 로그를 Worker에 전달 → 재검증 통과', async () => {
    const w = new MockProvider({ id: 'w' })
    let n = 0
    const h = makeHarness([w], { runCommand: async () => (++n === 1 ? { code: 1, output: 'FAIL src/a.test.ts\nExpected 2, got 3' } : { code: 0, output: 'all passed' }) })
    const t = h.engine.createTask({ goal: 'G', workdir: '/tmp/proj', config: cfg() })
    await h.engine.send(t.id, '버그 고쳐')
    expect(h.approvals).toEqual([
      { taskId: t.id, command: 'npm test', cwd: '/tmp/proj' },
      { taskId: t.id, command: 'npm test', cwd: '/tmp/proj' }
    ])
    expect(h.commands.every((c) => c.cwd === '/tmp/proj')).toBe(true)
    expect(w.calls).toHaveLength(2)
    expect(w.calls[0].cwd).toBe('/tmp/proj')
    expect(w.calls[1].messages[0].content).toContain('Expected 2, got 3')
    const items = h.store.listItems(t.id)
    expect(items.filter((i) => i.kind === 'command').map((i) => i.meta?.code)).toEqual([1, 0])
    expect(items.some((i) => /검증 통과 \(2회차\)/.test(i.content))).toBe(true)
    expect(parseLedger(h.store.getTask(t.id)!.ledger)['완료']).toContain('검증 통과')
  })

  it('승인 거부 → 명령 실행 없이 중지', async () => {
    const h = makeHarness([new MockProvider({ id: 'w' })], { approve: false })
    const t = h.engine.createTask({ goal: 'G', workdir: '/tmp/p', config: cfg() })
    await h.engine.send(t.id, 'go')
    expect(h.commands).toHaveLength(0)
    expect(h.store.getTask(t.id)!.status).toBe('stopped')
  })

  it('자동 승인 설정이면 묻지 않는다', async () => {
    const h = makeHarness([new MockProvider({ id: 'w' })], { settings: { autoApproveCommands: true } })
    const t = h.engine.createTask({ goal: 'G', workdir: '/tmp/p', config: cfg() })
    await h.engine.send(t.id, 'go')
    expect(h.approvals).toHaveLength(0)
    expect(h.commands).toHaveLength(1)
  })

  it('K회 모두 실패 → 열린 이슈 기록 후 종료', async () => {
    const w = new MockProvider({ id: 'w' })
    const h = makeHarness([w], { runCommand: async () => ({ code: 2, output: 'nope' }) })
    const t = h.engine.createTask({ goal: 'G', workdir: '/tmp/p', config: cfg({ maxRounds: 2 }) })
    await h.engine.send(t.id, 'go')
    expect(h.commands).toHaveLength(2)
    expect(w.calls).toHaveLength(2)
    expect(parseLedger(h.store.getTask(t.id)!.ledger)['열린 이슈']).toContain('검증 실패 지속')
  })

  it('Tester 역할이 있으면 실패 로그 분석을 Worker 지시에 포함', async () => {
    const w = new MockProvider({ id: 'w' })
    const tester = new MockProvider({ id: 't', script: () => ({ text: '원인: off-by-one in sum()' }) })
    let n = 0
    const h = makeHarness([w, tester], { runCommand: async () => (++n === 1 ? { code: 1, output: 'boom' } : { code: 0, output: 'ok' }) })
    const t = h.engine.createTask({ goal: 'G', workdir: '/tmp/p', config: cfg({ roles: { worker: { chain: ['w:m'] }, tester: { chain: ['t:m'] } } }) })
    await h.engine.send(t.id, 'go')
    expect(tester.calls[0].system).toContain('TESTER')
    expect(w.calls[1].messages[0].content).toContain('off-by-one in sum()')
  })

  it('Worker 쿼터 소진 시 폴백이 수정 작업을 이어받는다', async () => {
    const w1 = new MockProvider({ id: 'w1', failAt: [{ call: 2, kind: 'quota' }] })
    const w2 = new MockProvider({ id: 'w2' })
    let n = 0
    const h = makeHarness([w1, w2], { runCommand: async () => (++n === 1 ? { code: 1, output: 'fail-log-XYZ' } : { code: 0, output: 'ok' }) })
    const t = h.engine.createTask({ goal: 'G', workdir: '/tmp/p', config: cfg({ roles: { worker: { chain: ['w1:m', 'w2:m'] } } }) })
    await h.engine.send(t.id, 'go')
    expect(w2.calls.some((c) => c.messages[0].content.includes('fail-log-XYZ') && c.messages[0].content.includes('# 인계 패킷'))).toBe(true)
    expect(h.store.getTask(t.id)!.status).toBe('done')
  })

  it('작업 폴더/검증 명령 누락은 검증 오류', () => {
    const v = validateTaskConfig(cfg({ verifyCommand: '' }), undefined)
    expect(v.errors.join()).toMatch(/작업 폴더/)
    expect(v.errors.join()).toMatch(/검증 명령/)
  })
})
