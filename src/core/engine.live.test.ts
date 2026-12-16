// 받는 중인 답: 화면을 다시 열어도(listItems) 지금까지 온 글·진행 기록이 그대로 보이고, 끝나면 진행 기록이 남는다
import { describe, expect, it } from 'vitest'
import type { Provider, StreamEvent } from './types'
import { makeHarness, relayConfig } from './testkit'

class SlowProvider implements Provider {
  readonly kind = 'cli' as const
  readonly id = 'slow'
  readonly label = 'slow'
  emit?: (e: StreamEvent) => void
  finish?: () => void
  async listModels() {
    return [{ id: 'm' }]
  }
  run(_req: unknown, onEvent: (e: StreamEvent) => void) {
    this.emit = onEvent
    return new Promise<{ text: string; usage: { input: number; output: number }; stopReason: 'end_turn' }>((r) => {
      this.finish = () => r({ text: '첫 줄\n끝', usage: { input: 1, output: 1 }, stopReason: 'end_turn' })
    })
  }
}

describe('받는 중인 답 복원', () => {
  it('저장 주기와 상관없이 최신 글·진행 기록을 돌려주고, 끝나면 진행 기록을 남긴다', async () => {
    const p = new SlowProvider()
    const h = makeHarness([p])
    const t = h.engine.createTask({ goal: 'G', config: relayConfig(['slow:m']) })
    const done = h.engine.submit(t.id, '시작')
    for (let i = 0; i < 50 && !p.emit; i++) await new Promise((r) => setTimeout(r, 2))
    p.emit!({ type: 'status', message: 'Read src/a.ts' })
    p.emit!({ type: 'text', delta: '첫 ' })
    p.emit!({ type: 'text', delta: '줄' })
    p.emit!({ type: 'status', message: 'Bash npm test' })
    const live = h.engine.listItems(t.id).find((i) => i.kind === 'assistant')!
    expect(live.content).toBe('첫 줄')
    expect(live.meta).toMatchObject({ streaming: true, status: 'Bash npm test', activity: ['Read src/a.ts', 'Bash npm test'] })
    const deltas = h.events.filter((e) => e.type === 'delta')
    expect(deltas.map((e) => (e.type === 'delta' ? e.offset : -1))).toEqual([0, 2])
    p.finish!()
    await done
    const final = h.engine.listItems(t.id).find((i) => i.kind === 'assistant')!
    expect(final.content).toContain('첫 줄')
    expect(final.meta?.streaming).toBeUndefined()
    expect(final.meta?.activity).toEqual(['Read src/a.ts', 'Bash npm test'])
    expect(h.store.listItems(t.id).find((i) => i.kind === 'assistant')!.meta?.activity).toHaveLength(2)
  })
})
