// 받는 중인 답: 화면을 다시 열어도(listItems) 지금까지 온 글·진행 기록이 그대로 보이고, 끝나면 진행 기록이 남는다
import { describe, expect, it } from 'vitest'
import type { Provider, StreamEvent } from './types'
import { makeHarness, relayConfig } from './testkit'

class SlowProvider implements Provider {
  readonly kind = 'cli' as const
  readonly id = 'slow'
  readonly label = 'slow'
  emit?: (e: StreamEvent) => void
  finish?: (text?: string) => void
  async listModels() {
    return [{ id: 'm' }]
  }
  run(_req: unknown, onEvent: (e: StreamEvent) => void) {
    this.emit = onEvent
    return new Promise<{ text: string; usage: { input: number; output: number }; stopReason: 'end_turn' }>((r) => {
      this.finish = (text = '첫 줄\n끝') => r({ text, usage: { input: 1, output: 1 }, stopReason: 'end_turn' })
    })
  }
}

describe('받는 중인 답 복원', () => {
  it('저장 주기와 상관없이 최신 글·작업 과정을 돌려주고, 혼잣말은 작업 과정으로, 본문은 최종 답만', async () => {
    const p = new SlowProvider()
    const h = makeHarness([p])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['slow:m']) })
    const done = h.engine.submit(t.id, '시작')
    for (let i = 0; i < 50 && !p.emit; i++) await new Promise((r) => setTimeout(r, 2))
    p.emit!({ type: 'text', delta: '파일을 먼저 ' })
    p.emit!({ type: 'text', delta: '확인하겠습니다.' })
    p.emit!({ type: 'status', message: 'Read src/a.ts' })
    p.emit!({ type: 'text', delta: '첫 ' })
    p.emit!({ type: 'text', delta: '줄' })
    // 아직 도구를 쓰기 전: 받는 중인 글은 본문에
    let live = h.engine.listItems(t.id).find((i) => i.kind === 'assistant')!
    expect(live.content).toBe('첫 줄')
    p.emit!({ type: 'status', message: 'Bash npm test' })
    // 도구를 쓰기 시작하면 앞의 글은 작업 과정(혼잣말)으로 옮겨진다
    live = h.engine.listItems(t.id).find((i) => i.kind === 'assistant')!
    expect(live.content).toBe('')
    expect(live.meta).toMatchObject({
      streaming: true,
      status: 'Bash npm test',
      activity: [
        { k: 'say', t: '파일을 먼저 확인하겠습니다.' },
        { k: 'tool', t: 'Read src/a.ts' },
        { k: 'say', t: '첫 줄' },
        { k: 'tool', t: 'Bash npm test' }
      ]
    })
    const deltas = h.events.filter((e) => e.type === 'delta')
    expect(deltas.map((e) => (e.type === 'delta' ? e.offset : -1))).toEqual([0, 7, 0, 2])
    p.emit!({ type: 'text', delta: '테스트 통과. 끝' })
    p.finish!('중간 설명\n테스트 통과. 끝')
    await done
    // 본문은 마지막 도구 사용 뒤의 글(최종 답)만
    const final = h.engine.listItems(t.id).find((i) => i.kind === 'assistant')!
    expect(final.content).toBe('테스트 통과. 끝')
    expect(final.meta?.streaming).toBeUndefined()
    expect(final.meta?.activity).toHaveLength(4)
    expect(h.store.listItems(t.id).find((i) => i.kind === 'assistant')!.content).toBe('테스트 통과. 끝')
  })

  it('도구를 안 쓰면 받은 글 전체가 본문', async () => {
    const p = new SlowProvider()
    const h = makeHarness([p])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['slow:m']) })
    const done = h.engine.submit(t.id, '시작')
    for (let i = 0; i < 50 && !p.emit; i++) await new Promise((r) => setTimeout(r, 2))
    p.emit!({ type: 'text', delta: '답입니다' })
    p.finish!('답입니다')
    await done
    const final = h.engine.listItems(t.id).find((i) => i.kind === 'assistant')!
    expect(final.content).toBe('답입니다')
    expect(final.meta?.activity).toBeUndefined()
  })
})
