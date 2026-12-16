// 모델 칩에서 고르기: 체인의 특정 모델로 넘기기(지나간 모델로 되돌아가기 포함), 체인 고치기
import { describe, expect, it } from 'vitest'
import { makeHarness, MockProvider } from './testkit'

const cfg = (chain: string[]) => ({ flow: 'relay' as const, roles: { worker: { chain } } })

describe('모델 골라 넘기기', () => {
  it('세 번째 모델로 바로 넘기고, 이미 넘겨준 첫 모델로 되돌아갈 수 있다', async () => {
    const [a, b, c] = ['a', 'b', 'c'].map((id) => new MockProvider({ id }))
    const h = makeHarness([a, b, c])
    const t = h.engine.createTask({ goal: 'G', config: cfg(['a:m', 'b:m', 'c:m']) })
    await h.engine.submit(t.id, '하나')
    await h.engine.requestHandoff(t.id, 'worker', 2)
    expect(h.store.getTask(t.id)!.active.worker).toBe(2)
    expect(h.store.getTask(t.id)!.pending?.worker).toMatchObject({ from: 'a:m', to: 'c:m', reason: 'manual' })
    await h.engine.submit(t.id, '둘')
    expect(c.calls.length).toBeGreaterThan(0)
    expect(b.calls).toHaveLength(0)
    await h.engine.requestHandoff(t.id, 'worker', 0)
    expect(h.store.getTask(t.id)!.active.worker).toBe(0)
    const before = a.calls.length
    await h.engine.submit(t.id, '셋')
    expect(a.calls.length).toBeGreaterThan(before)
  })

  it('지금 모델이나 없는 위치는 무시·거부', async () => {
    const h = makeHarness([new MockProvider({ id: 'a' })])
    const t = h.engine.createTask({ goal: 'G', config: cfg(['a:m']) })
    await h.engine.requestHandoff(t.id, 'worker', 0)
    expect(h.store.listItems(t.id).filter((i) => i.kind === 'handoff')).toHaveLength(0)
    await expect(h.engine.requestHandoff(t.id, 'worker', 5)).rejects.toThrow('체인에 없는')
  })
})

describe('체인 고치기', () => {
  it('추가·빼기 해도 지금 모델 위치를 유지', () => {
    const h = makeHarness([])
    const t = h.engine.createTask({ goal: 'G', config: cfg(['a:m', 'b:m', 'c:m']) })
    h.store.updateTask(t.id, { active: { worker: 1 } })
    let nt = h.engine.setChain(t.id, 'worker', ['a:m', 'b:m', 'c:m', 'd:m'])
    expect(nt.active.worker).toBe(1)
    nt = h.engine.setChain(t.id, 'worker', ['b:m', 'c:m', 'd:m'])
    expect(nt.active.worker).toBe(0)
    expect(nt.config.roles.worker!.chain).toEqual(['b:m', 'c:m', 'd:m'])
    expect(() => h.engine.setChain(t.id, 'worker', [])).toThrow()
  })

  it('체인을 다 쓴 뒤 모델을 추가하면 그 모델이 이어받는다', () => {
    const h = makeHarness([])
    const t = h.engine.createTask({ goal: 'G', config: cfg(['a:m']) })
    h.store.updateTask(t.id, { active: { worker: 1 } })
    expect(h.engine.setChain(t.id, 'worker', ['a:m', 'z:m']).active.worker).toBe(1)
  })
})
