// 실행 중에 미리 보낸 지시: 대기열에 쌓였다가 지금 차례가 정상으로 끝나면 순서대로 이어서 보내진다
import { describe, expect, it } from 'vitest'
import { makeHarness, MockProvider, relayConfig } from './testkit'

const userTexts = (h: ReturnType<typeof makeHarness>, taskId: string) =>
  h.store
    .listItems(taskId)
    .filter((i) => i.kind === 'user')
    .map((i) => i.content)

describe('미리 보내기 대기열', () => {
  it('실행 중에 보낸 지시는 대기열에 들어가고, 끝나면 순서대로 이어서 실행된다', async () => {
    const a = new MockProvider({ id: 'a' })
    const h = makeHarness([a])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m']) })
    const first = h.engine.submit(t.id, '하나')
    expect(h.engine.isRunning(t.id)).toBe(true)
    await h.engine.submit(t.id, '둘')
    await h.engine.submit(t.id, '셋')
    expect(h.engine.getQueue(t.id)).toEqual(['둘', '셋'])
    expect(h.events.some((e) => e.type === 'queue' && e.queue.length === 2)).toBe(true)

    await first
    expect(userTexts(h, t.id)).toEqual(['하나', '둘', '셋'])
    expect(a.calls).toHaveLength(3)
    expect(h.engine.getQueue(t.id)).toEqual([])
    expect(h.store.getTask(t.id)!.status).toBe('done')
  })

  it('중지되면 대기열은 그대로 남고, 내용 없이 보내면 남은 것부터 이어서 보낸다', async () => {
    const a = new MockProvider({ id: 'a', chunkDelayMs: 5 })
    const h = makeHarness([a])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m']) })
    const first = h.engine.submit(t.id, '하나')
    await h.engine.submit(t.id, '둘')
    h.engine.stop(t.id)
    await first
    expect(h.store.getTask(t.id)!.status).toBe('stopped')
    expect(h.engine.getQueue(t.id)).toEqual(['둘'])

    await h.engine.submit(t.id)
    expect(userTexts(h, t.id)).toEqual(['하나', '둘'])
    expect(h.engine.getQueue(t.id)).toEqual([])
  })

  it('실행 중이 아닐 때 새 지시를 보내면 남아 있던 대기열이 먼저 나간다 (순서 유지)', async () => {
    const a = new MockProvider({ id: 'a', chunkDelayMs: 5 })
    const h = makeHarness([a])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m']) })
    const first = h.engine.submit(t.id, '하나')
    await h.engine.submit(t.id, '둘')
    h.engine.stop(t.id)
    await first

    await h.engine.submit(t.id, '셋')
    expect(userTexts(h, t.id)).toEqual(['하나', '둘', '셋'])
  })

  it('대기열에서 빼기', async () => {
    const a = new MockProvider({ id: 'a' })
    const h = makeHarness([a])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m']) })
    const first = h.engine.submit(t.id, '하나')
    await h.engine.submit(t.id, '둘')
    await h.engine.submit(t.id, '셋')
    h.engine.removeQueued(t.id, 0)
    expect(h.engine.getQueue(t.id)).toEqual(['셋'])
    await first
    expect(userTexts(h, t.id)).toEqual(['하나', '셋'])
  })

  it('빈 지시는 대기열에 넣지 않는다', async () => {
    const h = makeHarness([new MockProvider({ id: 'a' })])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['a:m']) })
    await h.engine.submit(t.id, '   ')
    expect(userTexts(h, t.id)).toEqual([])
    expect(h.engine.getQueue(t.id)).toEqual([])
  })
})

describe('작업자 질문 감지', () => {
  it('마지막 줄의 QUESTION:/질문: → task.question, 코드 블록 안이나 본문 앞부분은 무시, 다음 메시지가 답', async () => {
    const { extractQuestion } = await import('./engine')
    expect(extractQuestion('작업 중\nQUESTION: A와 B 중 무엇?')).toBe('A와 B 중 무엇?')
    expect(extractQuestion('**질문**: 배포할까요?')).toBe('배포할까요?')
    expect(extractQuestion('```\nQUESTION: 예시\n```\n끝')).toBeUndefined()
    expect(extractQuestion(['QUESTION: 오래된 줄', ...Array(12).fill('본문')].join('\n'))).toBeUndefined()
    const { MockProvider } = await import('./providers/mock')
    const { makeHarness, relayConfig } = await import('./testkit')
    let n = 0
    const h = makeHarness([new MockProvider({ id: 'm', script: () => ({ text: ++n === 1 ? '진행 불가\nQUESTION: 어느 DB?' : 'Postgres로 완료' }) })])
    const t = h.engine.createTask({ goal: 'g', config: relayConfig(['m:x']) })
    await h.engine.send(t.id, 'go')
    expect(h.store.getTask(t.id)!.question?.text).toBe('어느 DB?')
    await h.engine.send(t.id, 'Postgres')
    expect(h.store.getTask(t.id)!.question).toBeUndefined()
  })
})

describe('작업 메모', () => {
  it('바뀐 메모는 다음 실행에 한 번만 붙고, NOTE 줄 추출', async () => {
    const { extractNotes } = await import('./engine')
    expect(extractNotes('끝\nNOTE: a 바꿈\n- 공유: b 추가\n```\nNOTE: 무시\n```')).toEqual(['a 바꿈', 'b 추가'])
    const { MockProvider } = await import('./providers/mock')
    const { makeHarness, relayConfig } = await import('./testkit')
    const seen: string[] = []
    const h = makeHarness([new MockProvider({ id: 'm', script: (req) => (seen.push(req.messages[req.messages.length - 1].content), { text: 'ok' }) })])
    const t = h.engine.createTask({ goal: 'g', config: relayConfig(['m:x']) })
    h.store.updateTask(t.id, { memo: { text: '한국어로 답해 주세요', updatedAt: 1 } })
    await h.engine.send(t.id, 'one')
    await h.engine.send(t.id, 'two')
    expect(seen[0]).toContain('# 사람이 남긴 작업 메모')
    expect(seen[0]).toContain('한국어로 답해 주세요')
    expect(seen[1]).not.toContain('작업 메모')
    expect(h.store.listItems(t.id).filter((i) => i.kind === 'user').map((i) => i.content)).toEqual(['one', 'two'])
  })
})
